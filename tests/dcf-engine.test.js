// Tests for the DCF engine. Run them with:  npm test
//
// Expected values in tests 1 to 4 are hand-checked. If a test fails,
// fix the engine, not the expected value.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const DcfEngine = require("../src/dcf-engine.js");

const ENGINE_PATH = path.join(__dirname, "..", "src", "dcf-engine.js");

// A complete, valid set of inputs. Each test changes only the values it is
// testing, so any failure can only come from those values.
function validInputs(changes) {
  return {
    currentRevenue: 1000,
    revenueGrowthRates: [0.1, 0.08, 0.06, 0.05, 0.04],
    fcfMargin: 0.15,
    discountRate: 0.1,
    terminalGrowthRate: 0.02,
    netDebt: 200,
    sharesOutstanding: 50,
    ...changes,
  };
}

// The engine keeps full precision; we round only here, to compare.
function roundTo2(value) {
  return Math.round(value * 100) / 100;
}

// A rejected result must contain only `ok` and `errors`, with no numbers.
function assertNoNumbers(result) {
  assert.equal(result.ok, false);
  assert.deepEqual(Object.keys(result).sort(), ["errors", "ok"]);
}

test("0. The sample inputs used in these tests are valid", () => {
  const result = DcfEngine.calculateDcf(validInputs());
  assert.equal(result.ok, true);
  assert.ok(Number.isFinite(result.valuePerShare));
});

test("1a. PV of 100 (year 1) and 110 (year 2) at a 10% discount rate is 181.82", () => {
  assert.equal(roundTo2(DcfEngine.presentValue([100, 110], 0.1)), 181.82);
});

test("1b. PV of 100 (year 1) and 110 (year 2) at a 12% discount rate is 176.98", () => {
  assert.equal(roundTo2(DcfEngine.presentValue([100, 110], 0.12)), 176.98);
});

test("2a. Terminal growth equal to the discount rate (10% vs 10%) is rejected", () => {
  const result = DcfEngine.calculateDcf(
    validInputs({ discountRate: 0.1, terminalGrowthRate: 0.1 })
  );
  assertNoNumbers(result);
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0], /terminal growth rate must be lower than the discount rate/i);
});

test("2b. Terminal growth above the discount rate (12% vs 10%) is rejected", () => {
  const result = DcfEngine.calculateDcf(
    validInputs({ discountRate: 0.1, terminalGrowthRate: 0.12 })
  );
  assertNoNumbers(result);
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0], /terminal growth rate must be lower than the discount rate/i);
});

test("3. Terminal growth just below the discount rate (9.9% vs 10%) is accepted", () => {
  const result = DcfEngine.calculateDcf(
    validInputs({ discountRate: 0.1, terminalGrowthRate: 0.099 })
  );
  assert.equal(result.ok, true);
  assert.ok(Number.isFinite(result.valuePerShare));
});

test("4. Zero shares outstanding is rejected, with no value per share", () => {
  const result = DcfEngine.calculateDcf(validInputs({ sharesOutstanding: 0 }));
  assertNoNumbers(result);
  assert.equal(result.valuePerShare, undefined);
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0], /shares outstanding must be above zero/i);
});

test("5. When both rules fail at once, both messages are returned", () => {
  const result = DcfEngine.calculateDcf(
    validInputs({ discountRate: 0.1, terminalGrowthRate: 0.1, sharesOutstanding: 0 })
  );
  assertNoNumbers(result);
  assert.equal(result.errors.length, 2);
  assert.match(result.errors[0], /terminal growth rate must be lower than the discount rate/i);
  assert.match(result.errors[1], /shares outstanding must be above zero/i);
});

test("6a. Exactly five revenue growth rates are required", () => {
  const tooFew = DcfEngine.calculateDcf(
    validInputs({ revenueGrowthRates: [0.1, 0.08, 0.06, 0.05] })
  );
  assertNoNumbers(tooFew);
  assert.equal(tooFew.errors.length, 1);
  assert.match(tooFew.errors[0], /exactly 5 yearly rates.*but 4 were given/i);

  const tooMany = DcfEngine.calculateDcf(
    validInputs({ revenueGrowthRates: [0.1, 0.08, 0.06, 0.05, 0.04, 0.03] })
  );
  assertNoNumbers(tooMany);
  assert.equal(tooMany.errors.length, 1);
  assert.match(tooMany.errors[0], /exactly 5 yearly rates.*but 6 were given/i);

  const missing = DcfEngine.calculateDcf(validInputs({ revenueGrowthRates: undefined }));
  assertNoNumbers(missing);
  assert.equal(missing.errors.length, 1);
  assert.match(missing.errors[0], /exactly 5 yearly rates/i);
});

test("6b. Every revenue growth rate must be a number", () => {
  const textRate = DcfEngine.calculateDcf(
    validInputs({ revenueGrowthRates: [0.1, "0.08", 0.06, 0.05, 0.04] })
  );
  assertNoNumbers(textRate);
  assert.deepEqual(textRate.errors, ["Revenue growth for year 2 must be a number."]);

  // A gap in the list, e.g. [0.1, , 0.06, ...], must not slip through.
  const gap = DcfEngine.calculateDcf(
    validInputs({ revenueGrowthRates: [0.1, , 0.06, 0.05, 0.04] })
  );
  assertNoNumbers(gap);
  assert.deepEqual(gap.errors, ["Revenue growth for year 2 must be a number."]);
});

test("6c. Every single-value input must be a number", () => {
  const inputNames = {
    currentRevenue: "Current revenue",
    fcfMargin: "Free cash flow margin",
    discountRate: "Discount rate",
    terminalGrowthRate: "Terminal growth rate",
    netDebt: "Net debt",
    sharesOutstanding: "Shares outstanding",
  };
  const notNumbers = ["1000", "", undefined, null, NaN, Infinity, true];

  for (const [key, label] of Object.entries(inputNames)) {
    for (const badValue of notNumbers) {
      const result = DcfEngine.calculateDcf(validInputs({ [key]: badValue }));
      assertNoNumbers(result);
      assert.deepEqual(
        result.errors,
        [label + " must be a number."],
        `${key} = ${String(badValue)} should give exactly one "must be a number" message`
      );
    }
  }
});

test("7. The engine works when loaded like a plain <script> tag (no require)", () => {
  // Run the file the way a browser does: no `module`, no `require`, just a
  // global object (like `window`) that the engine attaches itself to.
  const fakeWindow = {};
  vm.runInNewContext(fs.readFileSync(ENGINE_PATH, "utf8"), fakeWindow);

  assert.equal(typeof fakeWindow.DcfEngine, "object");
  assert.equal(roundTo2(fakeWindow.DcfEngine.presentValue([100, 110], 0.1)), 181.82);
  assert.equal(fakeWindow.DcfEngine.calculateDcf(validInputs()).ok, true);
});

test("8. Revenue grows by each year's rate, and free cash flow is revenue × margin", () => {
  // 1,000 grown by 10%, 8%, 6%, 5%, 4% in turn; margin 15%.
  const result = DcfEngine.calculateDcf(validInputs());
  assert.deepEqual(result.revenues.map(roundTo2), [1100, 1188, 1259.28, 1322.24, 1375.13]);
  result.revenues.forEach((revenue, i) => {
    assert.ok(Math.abs(result.freeCashFlows[i] - revenue * 0.15) < 1e-9);
  });
});

test("9. Discount factors are 1 ÷ (1 + rate)^year, and cash flow × factor = present value", () => {
  // At 10%: 1/1.1, 1/1.21, 1/1.331, 1/1.4641, 1/1.61051, to 4 decimal places.
  const result = DcfEngine.calculateDcf(validInputs({ discountRate: 0.1 }));
  const toFourPlaces = (value) => Math.round(value * 10000) / 10000;
  assert.deepEqual(result.discountFactors.map(toFourPlaces), [0.9091, 0.8264, 0.7513, 0.683, 0.6209]);
  result.discountFactors.forEach((factor, i) => {
    assert.ok(Math.abs(result.freeCashFlows[i] * factor - result.presentValues[i]) < 1e-9);
  });
});
