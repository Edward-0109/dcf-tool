// Tests for the conversions between the form and the engine. Run with:  npm test

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const DcfEngine = require("../src/dcf-engine.js");
const DcfConversions = require("../src/conversions.js");

const CONVERSIONS_PATH = path.join(__dirname, "..", "src", "conversions.js");

// The form's text when the page first opens (the example company).
// Each test changes only the boxes it is testing.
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

function runFromForm(changes) {
  return DcfEngine.calculateDcf(DcfConversions.toEngineInputs(exampleForm(changes)));
}

test("C1. Typed numbers are read, with commas, spaces and £ ignored", () => {
  assert.equal(DcfConversions.parseNumber("1250"), 1250);
  assert.equal(DcfConversions.parseNumber("1,250.5"), 1250.5);
  assert.equal(DcfConversions.parseNumber("  42 "), 42);
  assert.equal(DcfConversions.parseNumber("£1,000"), 1000);
  assert.equal(DcfConversions.parseNumber("-50"), -50);
});

test("C2. Empty boxes and text become 'not a number', never 0", () => {
  for (const text of ["", "   ", "abc", "12abc"]) {
    assert.ok(Number.isNaN(DcfConversions.parseNumber(text)), `"${text}" should not be a number`);
  }
});

test("C3. Percentages are converted to decimals", () => {
  assert.equal(DcfConversions.parsePercent("10"), 0.1);
  assert.equal(DcfConversions.parsePercent("8%"), 0.08);
  assert.equal(DcfConversions.parsePercent("9.9"), 0.099);
  assert.ok(Number.isNaN(DcfConversions.parsePercent("")));
});

test("C4. The example form converts into exactly the inputs the engine expects", () => {
  assert.deepEqual(DcfConversions.toEngineInputs(exampleForm()), {
    currentRevenue: 1250,
    revenueGrowthRates: [0.08, 0.07, 0.06, 0.05, 0.04],
    fcfMargin: 0.12,
    discountRate: 0.09,
    terminalGrowthRate: 0.02,
    netDebt: 350,
    sharesOutstanding: 120,
  });
  assert.equal(runFromForm().ok, true);
});

test("C5. The 10% vs 10% and 10% vs 9.9% boundary still holds after converting from the form", () => {
  const equal = runFromForm({ discountRate: "10", terminalGrowthRate: "10" });
  assert.equal(equal.ok, false);
  assert.match(equal.errors[0], /terminal growth rate must be lower than the discount rate/i);

  const justBelow = runFromForm({ discountRate: "10", terminalGrowthRate: "9.9" });
  assert.equal(justBelow.ok, true);
});

test("C6. Empty or mistyped boxes reach the engine and get its plain-English message", () => {
  assert.deepEqual(runFromForm({ currentRevenue: "" }).errors, [
    "Current revenue must be a number.",
  ]);
  assert.deepEqual(
    runFromForm({ revenueGrowthRates: ["8.0", "7.0", "abc", "5.0", "4.0"] }).errors,
    ["Revenue growth for year 3 must be a number."]
  );
  const zeroShares = runFromForm({ sharesOutstanding: "0" }).errors;
  assert.equal(zeroShares.length, 1);
  assert.match(zeroShares[0], /shares outstanding must be above zero/i);
});

test("C7. Amounts are shown to 2 decimal places, with thousands separators", () => {
  assert.equal(DcfConversions.formatAmount(181.8181818), "181.82");
  assert.equal(DcfConversions.formatAmount(176.977), "176.98");
  assert.equal(DcfConversions.formatAmount(2335.7220135), "2,335.72");
  assert.equal(DcfConversions.formatAmount(1234567.891), "1,234,567.89");
  assert.equal(DcfConversions.formatAmount(5), "5.00");
  assert.equal(DcfConversions.formatAmount(0), "0.00");
});

test("C8. Negative amounts are shown in brackets", () => {
  assert.equal(DcfConversions.formatAmount(-200), "(200.00)");
  assert.equal(DcfConversions.formatAmount(-0.001), "0.00");
  assert.equal(DcfConversions.formatPerShare(-3.456), "(£3.46)");
});

test("C9. Value per share is shown in pounds to 2 decimal places", () => {
  assert.equal(DcfConversions.formatPerShare(42.71444027), "£42.71");
});

test("C10. Conversions work when loaded like a plain <script> tag (no require)", () => {
  const fakeWindow = {};
  vm.runInNewContext(fs.readFileSync(CONVERSIONS_PATH, "utf8"), fakeWindow);
  assert.equal(fakeWindow.DcfConversions.formatAmount(181.8181818), "181.82");
  assert.equal(fakeWindow.DcfConversions.parsePercent("10"), 0.1);
});

// ---------- Stage 6: yearly margins, exit multiple, mid-year ----------

// The form's text with every box added in stage 6. Each test changes only what it tests.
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

test("C11. A form with the stage 6 boxes converts into exactly the inputs the engine expects", () => {
  assert.deepEqual(DcfConversions.toEngineInputs(stage6Form()), {
    currentRevenue: 1250,
    revenueGrowthRates: [0.08, 0.07, 0.06, 0.05, 0.04],
    fcfMargins: [0.11, 0.115, 0.12, 0.125, 0.13],
    discountRate: 0.09,
    midYear: true,
    terminalMethod: "exitMultiple",
    terminalGrowthRate: 0.02,
    exitMultiple: 14.5,
    netDebt: 350,
    sharesOutstanding: 120,
  });
  assert.equal(DcfEngine.calculateDcf(DcfConversions.toEngineInputs(stage6Form())).ok, true);
});

test("C12. Multiples can be typed with or without an x or × at the end", () => {
  for (const text of ["14.5", "14.5x", "14.5X", "14.5×", " 14.5 x "]) {
    assert.equal(DcfConversions.parseMultiple(text), 14.5, `"${text}"`);
  }
  assert.equal(DcfConversions.parseMultiple("1,000x"), 1000);
  for (const text of ["", "x", "abc", "14.5xx"]) {
    assert.ok(Number.isNaN(DcfConversions.parseMultiple(text)), `"${text}" should not be a number`);
  }
});

test("C13. Mistyped stage 6 boxes reach the engine and get its plain-English message", () => {
  const run = (changes) => DcfEngine.calculateDcf(DcfConversions.toEngineInputs(stage6Form(changes)));
  assert.deepEqual(run({ fcfMargins: ["11.0", "abc", "12.0", "12.5", "13.0"] }).errors, [
    "Free cash flow margin for year 2 must be a number.",
  ]);
  assert.deepEqual(run({ exitMultiple: "" }).errors, ["Exit multiple must be a number."]);
  assert.match(run({ exitMultiple: "0" }).errors[0], /exit multiple must be above zero/i);
  // With the growth method, an empty exit multiple box doesn't matter.
  assert.equal(run({ terminalMethod: "growth", exitMultiple: "" }).ok, true);
});

test("C14. An older form is completed with every current box, and still means exactly the same", () => {
  const older = exampleForm();
  const completed = DcfConversions.completeForm(older, { exitMultiple: "14.5" });
  assert.deepEqual(completed, {
    currentRevenue: "1,250.0",
    revenueGrowthRates: ["8.0", "7.0", "6.0", "5.0", "4.0"],
    fcfMargins: ["12.0", "12.0", "12.0", "12.0", "12.0"],
    discountRate: "9.0",
    midYear: false,
    terminalMethod: "growth",
    terminalGrowthRate: "2.0",
    exitMultiple: "14.5",
    netDebt: "350.0",
    sharesOutstanding: "120.0",
  });
  assert.deepEqual(older, exampleForm(), "the original is left alone");
  assert.equal(
    DcfEngine.calculateDcf(DcfConversions.toEngineInputs(completed)).valuePerShare,
    DcfEngine.calculateDcf(DcfConversions.toEngineInputs(older)).valuePerShare
  );

  // A form that already has every box comes back as an equal copy, whatever the default.
  const current = stage6Form();
  const copy = DcfConversions.completeForm(current, { exitMultiple: "99" });
  assert.deepEqual(copy, current);
  assert.notEqual(copy.fcfMargins, current.fcfMargins, "a copy, not the same list");
});

test("C15. Multiples are shown to 1 decimal place with a × sign", () => {
  assert.equal(DcfConversions.formatMultiple(14.5714), "14.6×");
  assert.equal(DcfConversions.formatMultiple(10), "10.0×");
  assert.equal(DcfConversions.formatMultiple(10, 0), "10×");
  assert.equal(DcfConversions.formatMultiple(1234.5), "1,234.5×");
  assert.equal(DcfConversions.formatMultiple(-2), "−2.0×");
});
