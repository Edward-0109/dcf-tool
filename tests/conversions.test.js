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
