// Tests for the scenario store. Run them with:  npm test
//
// They use a pretend storage box (createMemoryStorage) instead of the
// browser's, so they run in Node without a browser.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const DcfScenarios = require("../src/scenarios.js");

const STORAGE_KEY = "dcf-tool.scenarios";
const DAMAGED_KEY = "dcf-tool.scenarios.damaged";

// The boxes' text when the page first opens (the example company), exactly as typed.
function exampleForm(changes) {
  return {
    currentRevenue: "1,250.0",
    revenueGrowthRates: ["8.0", "7.0", "6.0", "5.0", "4.0"],
    fcfMargin: "12.0",
    discountRate: "9.0",
    terminalGrowthRate: "2.0",
    netDebt: "350.0",
    sharesOutstanding: "120.0",
    ...changes,
  };
}

function newStore() {
  const storage = DcfScenarios.createMemoryStorage();
  return { storage: storage, store: DcfScenarios.createStore(storage) };
}

function names(store) {
  return store.list().map((scenario) => scenario.name);
}

test("SC1. A valid scenario saves and loads back exactly as typed, with its currency, and nothing else", () => {
  const { storage, store } = newStore();
  const withExtra = { ...exampleForm(), notes: "not one of the boxes" };
  assert.deepEqual(store.saveNew("Base case", withExtra, "£"), { ok: true });

  assert.deepEqual(store.get("Base case"), {
    name: "Base case",
    currency: "£",
    inputs: exampleForm(),
  });
  // Only the eleven boxes go into storage.
  assert.doesNotMatch(storage.getItem(STORAGE_KEY), /notes/);
});

test("SC2. Invalid inputs aren't saved, and the engine's own messages come back", () => {
  const { store } = newStore();
  const result = store.saveNew("Broken", exampleForm({ sharesOutstanding: "0", currentRevenue: "" }), "$");

  assert.equal(result.ok, false);
  assert.deepEqual(result.errors[0], "Current revenue must be a number.");
  assert.match(result.errors[1], /shares outstanding must be above zero/i);
  assert.deepEqual(store.list(), []);
});

test("SC3. Names: blank, too long and duplicate (ignoring capitals) are refused; spaces are trimmed", () => {
  const { store } = newStore();

  assert.deepEqual(store.saveNew("   ", exampleForm(), "$").errors, ["Give the scenario a name."]);
  assert.deepEqual(store.saveNew("x".repeat(61), exampleForm(), "$").errors, [
    "Scenario names can be up to 60 characters long.",
  ]);
  assert.equal(store.saveNew("x".repeat(60), exampleForm(), "$").ok, true);

  assert.equal(store.saveNew("  Base case  ", exampleForm(), "$").ok, true);
  assert.equal(store.get("Base case").name, "Base case");

  const duplicate = store.saveNew("BASE CASE", exampleForm(), "$");
  assert.equal(duplicate.ok, false);
  assert.match(duplicate.errors[0], /a scenario called "Base case" already exists/i);

  // A bad name and bad inputs together: both problems are reported.
  assert.equal(store.saveNew("", exampleForm({ sharesOutstanding: "0" }), "$").errors.length, 2);
});

test("SC4. Update replaces the inputs and currency and keeps its place; unknown names are refused", () => {
  const { store } = newStore();
  store.saveNew("Base case", exampleForm(), "$");
  store.saveNew("Upside", exampleForm({ discountRate: "8.5" }), "$");

  assert.deepEqual(store.update("base case", exampleForm({ fcfMargin: "15.0" }), "€"), { ok: true });
  const updated = store.get("Base case");
  assert.equal(updated.inputs.fcfMargin, "15.0");
  assert.equal(updated.currency, "€");
  assert.deepEqual(names(store), ["Base case", "Upside"]);

  // Update follows the same "only valid" rule as saving.
  assert.equal(store.update("Base case", exampleForm({ sharesOutstanding: "0" }), "$").ok, false);
  assert.equal(store.get("Base case").inputs.fcfMargin, "15.0");

  assert.deepEqual(store.update("Downside", exampleForm(), "$").errors, [
    "There's no saved scenario called \"Downside\".",
  ]);
});

test("SC5. Rename keeps its place; another scenario's name is refused; changing only capitals is fine", () => {
  const { store } = newStore();
  store.saveNew("Base case", exampleForm(), "$");
  store.saveNew("Upside", exampleForm(), "$");
  store.saveNew("Downside", exampleForm(), "$");

  assert.deepEqual(store.rename("Upside", "Bull case"), { ok: true });
  assert.deepEqual(names(store), ["Base case", "Bull case", "Downside"]);

  assert.match(store.rename("Bull case", "downside").errors[0], /"Downside" already exists/);
  assert.deepEqual(store.rename("Base case", "BASE CASE"), { ok: true });
  assert.deepEqual(names(store), ["BASE CASE", "Bull case", "Downside"]);

  assert.equal(store.rename("Nothing", "Something").ok, false);
});

test("SC6. Delete removes a scenario; deleting one that doesn't exist is refused", () => {
  const { store } = newStore();
  store.saveNew("Base case", exampleForm(), "$");
  store.saveNew("Upside", exampleForm(), "$");

  assert.deepEqual(store.remove("base case"), { ok: true });
  assert.deepEqual(names(store), ["Upside"]);
  assert.equal(store.get("Base case"), null);

  assert.deepEqual(store.remove("Base case").errors, ["There's no saved scenario called \"Base case\"."]);
});

test("SC7. Scenarios are listed in the order they were created", () => {
  const { store } = newStore();
  ["Base case", "Upside", "Downside"].forEach((name) => store.saveNew(name, exampleForm(), "$"));
  assert.deepEqual(names(store), ["Base case", "Upside", "Downside"]);
});

test("SC8. Saved scenarios survive a reload: a brand-new store on the same storage sees them", () => {
  const { storage, store } = newStore();
  store.saveNew("Base case", exampleForm(), "$");

  const afterReload = DcfScenarios.createStore(storage);
  assert.deepEqual(afterReload.get("Base case").inputs, exampleForm());
});

test("SC9. Damaged saved data is moved aside, not deleted, with a message; saving still works", () => {
  const { storage } = newStore();
  storage.setItem(STORAGE_KEY, "this is not readable {");

  const store = DcfScenarios.createStore(storage);
  assert.deepEqual(store.list(), []);
  assert.match(store.problem(), /couldn't be read, so they've been set aside/);
  assert.equal(storage.getItem(DAMAGED_KEY), "this is not readable {");
  assert.equal(storage.getItem(STORAGE_KEY), null);

  assert.equal(store.saveNew("Base case", exampleForm(), "$").ok, true);
  assert.deepEqual(names(store), ["Base case"]);

  // Readable but the wrong shape counts as damaged too, and an earlier backup is kept.
  storage.setItem(STORAGE_KEY, JSON.stringify({ version: 1, scenarios: [{ name: "No boxes" }] }));
  assert.deepEqual(DcfScenarios.createStore(storage).list(), []);
  assert.equal(storage.getItem(DAMAGED_KEY), "this is not readable {");
  assert.match(storage.getItem(DAMAGED_KEY + ".2"), /No boxes/);
});

test("SC10. Blocked storage: nothing crashes, and saving says it isn't available", () => {
  const throwing = () => {
    throw new Error("SecurityError");
  };
  const blocked = { getItem: throwing, setItem: throwing, removeItem: throwing };

  for (const storage of [null, blocked]) {
    const store = DcfScenarios.createStore(storage);
    assert.equal(store.isAvailable(), false);
    assert.deepEqual(store.list(), []);
    assert.equal(store.get("Base case"), null);
    const result = store.saveNew("Base case", exampleForm(), "$");
    assert.equal(result.ok, false);
    assert.match(result.errors[0], /isn't available in this browser/);
  }
});

test("SC11. Full storage: saving reports it, and existing scenarios are untouched", () => {
  const { storage, store } = newStore();
  store.saveNew("Base case", exampleForm(), "$");

  // The same storage, but refusing every new write, as a full one does.
  const full = {
    getItem: (key) => storage.getItem(key),
    setItem: () => {
      throw new Error("QuotaExceededError");
    },
    removeItem: (key) => storage.removeItem(key),
  };
  const fullStore = DcfScenarios.createStore(full);

  const result = fullStore.saveNew("Upside", exampleForm(), "$");
  assert.equal(result.ok, false);
  assert.match(result.errors[0], /storage is full or turned off/);
  assert.deepEqual(names(fullStore), ["Base case"]);
});

test("SC12. Saved scenarios can't be changed by accident from outside the store", () => {
  const { store } = newStore();
  const form = exampleForm();
  store.saveNew("Base case", form, "$");

  form.currentRevenue = "999";
  form.revenueGrowthRates[0] = "50";
  assert.deepEqual(store.get("Base case").inputs, exampleForm());

  const loaded = store.get("Base case");
  loaded.inputs.fcfMargin = "99";
  loaded.inputs.revenueGrowthRates[1] = "60";
  assert.deepEqual(store.get("Base case").inputs, exampleForm());
});

test("SC13. Only $, £ or € are accepted as the currency", () => {
  const { store } = newStore();
  for (const currency of ["$", "£", "€"]) {
    assert.equal(store.saveNew("In " + currency, exampleForm(), currency).ok, true);
  }
  assert.deepEqual(store.saveNew("In yen", exampleForm(), "¥").errors, ["Currency must be $, £ or €."]);
  assert.equal(store.update("In $", exampleForm(), "").ok, false);
});

test("SC14. The store works when loaded like plain <script> tags, after the engine and conversions", () => {
  const page = {};
  vm.createContext(page);
  for (const file of ["dcf-engine.js", "conversions.js", "scenarios.js"]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "src", file), "utf8"), page);
  }

  const store = page.DcfScenarios.createStore(page.DcfScenarios.createMemoryStorage());
  assert.equal(store.saveNew("Base case", exampleForm(), "$").ok, true);
  assert.equal(store.list().length, 1);
});

// ---------- Stage 6: yearly margins, exit multiple, mid-year ----------

// The boxes' text with every box added in stage 6.
function stage6Form(changes) {
  return {
    currentRevenue: "1,250.0",
    revenueGrowthRates: ["8.0", "7.0", "6.0", "5.0", "4.0"],
    fcfMargins: ["11.0", "11.5", "12.0", "12.5", "13.0"],
    discountRate: "9.0",
    midYear: true,
    terminalMethod: "exitMultiple",
    terminalGrowthRate: "2.0",
    exitMultiple: "14.5",
    netDebt: "350.0",
    sharesOutstanding: "120.0",
    ...changes,
  };
}

test("SC15. A scenario with yearly margins, an exit multiple and mid-year on saves and loads back exactly", () => {
  const { storage, store } = newStore();
  assert.deepEqual(store.saveNew("Exit case", { ...stage6Form(), notes: "not a box" }, "€"), { ok: true });
  assert.deepEqual(store.get("Exit case"), { name: "Exit case", currency: "€", inputs: stage6Form() });
  assert.doesNotMatch(storage.getItem(STORAGE_KEY), /notes/);

  // Survives a reload, and can't be changed from outside.
  const loaded = DcfScenarios.createStore(storage).get("Exit case");
  assert.deepEqual(loaded.inputs, stage6Form());
  loaded.inputs.fcfMargins[0] = "99";
  assert.deepEqual(store.get("Exit case").inputs, stage6Form());
});

test("SC16. Scenarios saved before stage 6 still open exactly as they were, next to newer ones", () => {
  const { storage } = newStore();
  // Written the way the tool saved scenarios before stage 6.
  storage.setItem(STORAGE_KEY, JSON.stringify({
    version: 1,
    scenarios: [{ name: "Old base case", currency: "$", inputs: exampleForm() }],
  }));

  const store = DcfScenarios.createStore(storage);
  assert.deepEqual(store.list(), [{ name: "Old base case", currency: "$", inputs: exampleForm() }]);
  assert.equal(store.problem(), null);

  assert.equal(store.saveNew("New exit case", stage6Form(), "$").ok, true);
  assert.deepEqual(names(DcfScenarios.createStore(storage)), ["Old base case", "New exit case"]);
  assert.deepEqual(store.get("Old base case").inputs, exampleForm());
});

test("SC17. Stage 6 boxes holding the wrong kind of thing are refused; invalid values get the engine's messages", () => {
  const { store } = newStore();
  const missingBoxes = ["Every input box needs to be included in a scenario."];

  assert.deepEqual(store.saveNew("A", stage6Form({ midYear: "yes" }), "$").errors, missingBoxes);
  assert.deepEqual(store.saveNew("B", stage6Form({ fcfMargins: ["11.0", "11.5"] }), "$").errors, missingBoxes);
  assert.deepEqual(store.saveNew("C", stage6Form({ exitMultiple: 14.5 }), "$").errors, missingBoxes);
  assert.deepEqual(store.saveNew("D", stage6Form({ fcfMargins: undefined }), "$").errors, missingBoxes);

  const zeroMultiple = store.saveNew("E", stage6Form({ exitMultiple: "0" }), "$");
  assert.equal(zeroMultiple.ok, false);
  assert.match(zeroMultiple.errors[0], /exit multiple must be above zero/i);

  const both = store.saveNew("F", stage6Form({ fcfMargin: "12.0" }), "$");
  assert.deepEqual(both.errors, [
    "Give either one free cash flow margin for every year or five yearly margins, not both.",
  ]);
  assert.deepEqual(store.list(), []);
});
