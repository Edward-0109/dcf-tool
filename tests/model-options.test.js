// Tests for the stage 6 model options: yearly margins, mid-year discounting
// and the exit-multiple terminal value. Run them with:  npm test
//
// Expected values marked "hand-checked" were worked out with a calculator.
// If a test fails, fix the engine, not the expected value.
//
// Most tests use a company whose free cash flow is a flat 100 a year forever
// (revenue 100, no growth, 100% margin), at a 10% discount rate. With year-end
// discounting that's worth 100 ÷ 10% = 1,000, which makes the answers easy to check.

const test = require("node:test");
const assert = require("node:assert/strict");

const DcfEngine = require("../src/dcf-engine.js");

function flatInputs(changes) {
  return {
    currentRevenue: 100,
    revenueGrowthRates: [0, 0, 0, 0, 0],
    fcfMargin: 1,
    discountRate: 0.1,
    terminalGrowthRate: 0,
    netDebt: 0,
    sharesOutstanding: 1,
    ...changes,
  };
}

// The example company's inputs, as the page starts.
function exampleInputs(changes) {
  return {
    currentRevenue: 1250,
    revenueGrowthRates: [0.08, 0.07, 0.06, 0.05, 0.04],
    fcfMargin: 0.12,
    discountRate: 0.09,
    terminalGrowthRate: 0.02,
    netDebt: 350,
    sharesOutstanding: 120,
    ...changes,
  };
}

function roundTo2(value) {
  return Math.round(value * 100) / 100;
}

function roundTo4(value) {
  return Math.round(value * 10000) / 10000;
}

// True if two numbers agree to within a billionth of their size: the same
// answer, allowing for the computer's tiny rounding differences.
function assertClose(actual, expected, message) {
  assert.ok(
    Math.abs(actual - expected) <= 1e-9 * Math.max(1, Math.abs(expected)),
    `${message}: ${actual} should equal ${expected}`
  );
}

function assertNoNumbers(result) {
  assert.equal(result.ok, false);
  assert.deepEqual(Object.keys(result).sort(), ["errors", "ok"]);
}

// ---------- Leaving the new options out ----------

test("M1. Leaving out every new option gives exactly the same result as choosing the old behaviour", () => {
  const before = DcfEngine.calculateDcf(exampleInputs());
  const spelledOut = DcfEngine.calculateDcf(exampleInputs({
    fcfMargin: undefined,
    fcfMargins: [0.12, 0.12, 0.12, 0.12, 0.12],
    midYear: false,
    terminalMethod: "growth",
  }));
  assert.deepEqual(spelledOut, before);
  assert.equal(before.midYear, false);
  assert.equal(before.terminalMethod, "growth");
  assert.deepEqual(before.discountYears, [1, 2, 3, 4, 5]);
  assert.equal(before.terminalDiscountYear, 5);
  assert.equal(roundTo2(before.valuePerShare), 18.78);
});

// ---------- Yearly margins ----------

test("M2. Hand-checked: revenue of 100 with margins of 10%, 20%, 30%, 40% and 50% gives cash flows of 10, 20, 30, 40, 50", () => {
  const result = DcfEngine.calculateDcf(flatInputs({
    fcfMargin: undefined,
    fcfMargins: [0.1, 0.2, 0.3, 0.4, 0.5],
  }));
  assert.equal(result.ok, true);
  assert.deepEqual(result.freeCashFlows.map(roundTo2), [10, 20, 30, 40, 50]);
  assert.deepEqual(result.fcfMargins, [0.1, 0.2, 0.3, 0.4, 0.5]);
});

test("M3. One margin is reported back as the same margin for all five years", () => {
  const result = DcfEngine.calculateDcf(exampleInputs());
  assert.deepEqual(result.fcfMargins, [0.12, 0.12, 0.12, 0.12, 0.12]);
});

test("M4. Yearly margins need exactly five numbers, and can't be given alongside a single margin", () => {
  const margins = (fcfMargins, changes) =>
    DcfEngine.calculateDcf(exampleInputs({ fcfMargin: undefined, fcfMargins, ...changes }));

  const tooFew = margins([0.1, 0.1, 0.1, 0.1]);
  assertNoNumbers(tooFew);
  assert.deepEqual(tooFew.errors, [
    "Free cash flow margin needs exactly 5 yearly margins, one for each forecast year, but 4 were given.",
  ]);

  const notAList = margins("12%");
  assertNoNumbers(notAList);
  assert.deepEqual(notAList.errors, [
    "Free cash flow margin needs a list of exactly 5 yearly margins, one for each forecast year.",
  ]);

  const textYear = margins([0.1, 0.1, "0.1", 0.1, 0.1]);
  assertNoNumbers(textYear);
  assert.deepEqual(textYear.errors, ["Free cash flow margin for year 3 must be a number."]);

  const both = margins([0.1, 0.1, 0.1, 0.1, 0.1], { fcfMargin: 0.12 });
  assertNoNumbers(both);
  assert.deepEqual(both.errors, [
    "Give either one free cash flow margin for every year or five yearly margins, not both.",
  ]);

  // Negative margins are allowed: a business can burn cash for a few years.
  assert.equal(margins([-0.05, 0, 0.05, 0.1, 0.12]).ok, true);
});

// ---------- Mid-year discounting ----------

test("M5. Hand-checked: 100 in year 1 and 110 in year 2, received mid-year at 10%, are worth 190.69", () => {
  // Each arrives half a year sooner than at the year end: 181.82 × √1.1.
  assert.equal(roundTo2(DcfEngine.presentValue([100, 110], 0.1, true)), 190.69);
  // Without mid-year it's still the original 181.82.
  assert.equal(roundTo2(DcfEngine.presentValue([100, 110], 0.1)), 181.82);
});

test("M6. Hand-checked: mid-year discounts from years 0.5 to 4.5, and a flat 100 forever is worth 1,048.81", () => {
  const result = DcfEngine.calculateDcf(flatInputs({ midYear: true }));
  assert.equal(result.midYear, true);
  assert.deepEqual(result.discountYears, [0.5, 1.5, 2.5, 3.5, 4.5]);
  assert.deepEqual(result.discountFactors.map(roundTo4), [0.9535, 0.8668, 0.788, 0.7164, 0.6512]);
  result.discountFactors.forEach((factor, i) => {
    assertClose(result.freeCashFlows[i] * factor, result.presentValues[i], `year ${i + 1} present value`);
  });

  // The terminal value is 100 ÷ 10% = 1,000, valued at year 4.5 because its
  // payments also arrive mid-year.
  assert.equal(roundTo2(result.terminalValue), 1000);
  assert.equal(result.terminalDiscountYear, 4.5);
  assert.equal(roundTo2(result.presentValueOfTerminalValue), 651.23);

  // 397.58 for years 1-5 plus 651.23 = 1,048.81, which is 1,000 × √1.1.
  assert.equal(roundTo2(DcfEngine.presentValue(result.freeCashFlows, 0.1, true)), 397.58);
  assert.equal(roundTo2(result.enterpriseValue), 1048.81);
});

test("M7. Mid-year discounting must be on (true) or off (false)", () => {
  for (const badValue of ["yes", 1, null]) {
    const result = DcfEngine.calculateDcf(flatInputs({ midYear: badValue }));
    assertNoNumbers(result);
    assert.deepEqual(result.errors, ["Mid-year discounting must be either on (true) or off (false)."]);
  }
});

// ---------- Exit multiple ----------

test("M8. Hand-checked: a 10× exit multiple at a 10% discount rate is worth 1,000.00, the same as no growth forever", () => {
  const result = DcfEngine.calculateDcf(flatInputs({
    terminalMethod: "exitMultiple",
    exitMultiple: 10,
  }));
  assert.equal(result.terminalMethod, "exitMultiple");
  assert.equal(roundTo2(result.terminalValue), 1000);           // 10 × 100
  assert.equal(result.terminalDiscountYear, 5);
  assert.equal(roundTo2(result.presentValueOfTerminalValue), 620.92);
  assert.equal(roundTo2(result.enterpriseValue), 1000);         // 379.08 + 620.92
  assert.equal(roundTo4(result.impliedTerminalGrowthRate), 0);  // no growth
  assert.equal(result.impliedExitMultiple, null);
});

test("M9. Hand-checked: with mid-year on, a 10× exit multiple is worth 1,018.50, still valued at year 5", () => {
  const result = DcfEngine.calculateDcf(flatInputs({
    terminalMethod: "exitMultiple",
    exitMultiple: 10,
    midYear: true,
  }));
  // The years arrive mid-year (397.58), but the sale is on the last day of year 5 (620.92).
  assert.equal(result.terminalDiscountYear, 5);
  assert.equal(roundTo2(result.presentValueOfTerminalValue), 620.92);
  assert.equal(roundTo2(result.enterpriseValue), 1018.5);
});

test("M10. Hand-checked: the example's 2% growth at a 9% discount rate is the same as a 14.57× exit multiple", () => {
  const result = DcfEngine.calculateDcf(exampleInputs());
  // 1.02 ÷ (0.09 − 0.02) = 14.5714...
  assert.equal(roundTo2(result.impliedExitMultiple), 14.57);
  assert.equal(result.impliedTerminalGrowthRate, null);
});

test("M11. Each method's cross-check, fed into the other method, gives the same value", () => {
  for (const midYear of [false, true]) {
    const growth = DcfEngine.calculateDcf(exampleInputs({ midYear }));
    const asMultiple = DcfEngine.calculateDcf(exampleInputs({
      midYear,
      terminalMethod: "exitMultiple",
      exitMultiple: growth.impliedExitMultiple,
    }));
    assertClose(asMultiple.enterpriseValue, growth.enterpriseValue, `growth → multiple, mid-year ${midYear}`);

    const multiple = DcfEngine.calculateDcf(exampleInputs({
      midYear,
      terminalMethod: "exitMultiple",
      exitMultiple: 14.5,
    }));
    const asGrowth = DcfEngine.calculateDcf(exampleInputs({
      midYear,
      terminalGrowthRate: multiple.impliedTerminalGrowthRate,
    }));
    assertClose(asGrowth.enterpriseValue, multiple.enterpriseValue, `multiple → growth, mid-year ${midYear}`);
    assert.ok(multiple.impliedTerminalGrowthRate < 0.09, "implied growth is always below the discount rate");
  }
});

test("M12. With an exit multiple, terminal growth isn't needed or checked", () => {
  const withoutGrowth = DcfEngine.calculateDcf(exampleInputs({
    terminalMethod: "exitMultiple",
    exitMultiple: 14.5,
    terminalGrowthRate: undefined,
  }));
  assert.equal(withoutGrowth.ok, true);

  // Growth at or above the discount rate only matters to the growth method.
  const highGrowth = DcfEngine.calculateDcf(exampleInputs({
    terminalMethod: "exitMultiple",
    exitMultiple: 14.5,
    terminalGrowthRate: 0.2,
  }));
  assert.equal(highGrowth.ok, true);
  assert.equal(highGrowth.valuePerShare, withoutGrowth.valuePerShare);

  // And with the growth method, the exit multiple isn't needed either.
  assert.equal(DcfEngine.calculateDcf(exampleInputs({ exitMultiple: "not used" })).ok, true);
});

test("M13. The exit multiple must be a number above zero", () => {
  const exit = (exitMultiple) =>
    DcfEngine.calculateDcf(exampleInputs({ terminalMethod: "exitMultiple", exitMultiple }));

  for (const badValue of [undefined, "14.5", NaN, Infinity]) {
    const result = exit(badValue);
    assertNoNumbers(result);
    assert.deepEqual(result.errors, ["Exit multiple must be a number."], String(badValue));
  }
  for (const tooLow of [0, -3]) {
    const result = exit(tooLow);
    assertNoNumbers(result);
    assert.equal(result.errors.length, 1);
    assert.match(result.errors[0], /exit multiple must be above zero/i);
  }
  assert.equal(exit(0.5).ok, true);
});

test("M14. The terminal value method must be \"growth\" or \"exitMultiple\"", () => {
  const result = DcfEngine.calculateDcf(exampleInputs({ terminalMethod: "multiple" }));
  assertNoNumbers(result);
  assert.deepEqual(result.errors, [
    "The terminal value method must be either \"growth\" (a growing perpetuity) or \"exitMultiple\" (an exit multiple).",
  ]);
});

// ---------- Discount rate ----------

test("M15. A discount rate of −100% or below is rejected; just above it is accepted", () => {
  for (const discountRate of [-1, -1.5]) {
    const result = DcfEngine.calculateDcf(flatInputs({ discountRate, terminalGrowthRate: -2 }));
    assertNoNumbers(result);
    assert.equal(result.errors.length, 1);
    assert.match(result.errors[0], /discount rate must be above −100%/i);
  }
  const justAbove = DcfEngine.calculateDcf(flatInputs({
    discountRate: -0.99, terminalMethod: "exitMultiple", exitMultiple: 10, midYear: true,
  }));
  assert.equal(justAbove.ok, true);
  assert.ok(Number.isFinite(justAbove.valuePerShare));
});

// ---------- Sensitivity table ----------

test("M16. Hand-checked: with an exit multiple, the table's columns are multiples (10% and 10× give 1,000.00)", () => {
  const table = DcfEngine.sensitivityTable(flatInputs({ terminalMethod: "exitMultiple", exitMultiple: 10 }));
  assert.equal(table.terminalMethod, "exitMultiple");
  assert.deepEqual(table.discountRates, [0.08, 0.09, 0.1, 0.11, 0.12]);
  assert.deepEqual(table.exitMultiples, [8, 9, 10, 11, 12]);
  assert.equal(table.terminalGrowthRates, undefined);

  assert.equal(roundTo2(table.grid[2][2].valuePerShare), 1000);    // 10% and 10×
  assert.equal(roundTo2(table.grid[2][4].valuePerShare), 1124.18); // 10% and 12×: 379.08 + 1,200 ÷ 1.1⁵
  assert.equal(roundTo2(table.grid[0][2].valuePerShare), 1079.85); // 8% and 10×: 399.27 + 1,000 ÷ 1.08⁵

  // No "unreliable" warnings: they're about growth being close to the discount rate.
  table.grid.flat().forEach((cell) => assert.equal(cell.status, "ok"));
});

test("M17. Exit-multiple columns can use another step, and multiples of zero or below are invalid", () => {
  const inputs = flatInputs({ terminalMethod: "exitMultiple", exitMultiple: 1.5 });
  const table = DcfEngine.sensitivityTable(inputs, 0.01, 0.005, 1);
  assert.deepEqual(table.exitMultiples, [-0.5, 0.5, 1.5, 2.5, 3.5]);
  table.grid.forEach((row) => {
    assert.deepEqual(row[0], { status: "invalid", valuePerShare: null });
    assert.equal(row[1].status, "ok");
  });
  assert.equal(table.grid[2][2].valuePerShare, DcfEngine.calculateDcf(inputs).valuePerShare);

  const halfSteps = DcfEngine.sensitivityTable(flatInputs({ terminalMethod: "exitMultiple", exitMultiple: 10 }), 0.01, 0.005, 0.5);
  assert.deepEqual(halfSteps.exitMultiples, [9, 9.5, 10, 10.5, 11]);
});

test("M18. The table follows mid-year discounting and yearly margins, and leaves the inputs unchanged", () => {
  const inputs = exampleInputs({ midYear: true, fcfMargin: undefined, fcfMargins: [0.1, 0.11, 0.12, 0.13, 0.14] });
  const before = structuredClone(inputs);
  const table = DcfEngine.sensitivityTable(inputs);
  assert.equal(table.terminalMethod, "growth");
  assert.equal(table.grid[2][2].valuePerShare, DcfEngine.calculateDcf(inputs).valuePerShare);
  assert.deepEqual(inputs, before);

  const exitInputs = { ...inputs, terminalMethod: "exitMultiple", exitMultiple: 14.5 };
  const exitTable = DcfEngine.sensitivityTable(exitInputs);
  assert.equal(exitTable.grid[2][2].valuePerShare, DcfEngine.calculateDcf(exitInputs).valuePerShare);
});
