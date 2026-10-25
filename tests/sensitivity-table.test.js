// Tests for sensitivityTable. Run them with:  npm test
//
// Expected values in S1 are hand-checked. If a test fails, fix the engine,
// not the expected value.

const test = require("node:test");
const assert = require("node:assert/strict");

const DcfEngine = require("../src/dcf-engine.js");

// The inputs for S1 and S2. With 0% growth and a 100% margin, free cash flow
// is a flat 100 every year forever, which is worth 100 ÷ discount rate.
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

// The inputs for S3 to S5: the same, but a 4% discount rate and 3% terminal growth.
// That puts the grid's rates at 2%–6% (discount) and 2%–4% (growth).
function tightInputs() {
  return flatInputs({ discountRate: 0.04, terminalGrowthRate: 0.03 });
}

function roundTo2(value) {
  return Math.round(value * 100) / 100;
}

// The cell for a given discount rate (its row) and terminal growth rate (its column).
function cellAt(table, discountRate, terminalGrowthRate) {
  const row = table.discountRates.indexOf(discountRate);
  const column = table.terminalGrowthRates.indexOf(terminalGrowthRate);
  assert.notEqual(row, -1, `the table has no row for a ${discountRate} discount rate`);
  assert.notEqual(column, -1, `the table has no column for ${terminalGrowthRate} terminal growth`);
  return table.grid[row][column];
}

const INVALID = { status: "invalid", valuePerShare: null };

test("S1. Hand-checked: centre 1000.00; in the 0% growth column, 8% gives 1250.00 and 12% gives 833.33", () => {
  const table = DcfEngine.sensitivityTable(flatInputs());

  const centre = table.grid[2][2];
  assert.equal(centre, cellAt(table, 0.1, 0));
  assert.equal(roundTo2(centre.valuePerShare), 1000);

  assert.equal(roundTo2(cellAt(table, 0.08, 0).valuePerShare), 1250);
  assert.equal(roundTo2(cellAt(table, 0.12, 0).valuePerShare), 833.33);
});

test("S2. The centre cell equals calculateDcf's value per share on the same inputs", () => {
  const inputs = flatInputs();
  const table = DcfEngine.sensitivityTable(inputs);
  assert.equal(table.grid[2][2].valuePerShare, DcfEngine.calculateDcf(inputs).valuePerShare);
});

test("S3. Pairs where terminal growth is at or above the discount rate are invalid, with no number", () => {
  const table = DcfEngine.sensitivityTable(tightInputs());

  assert.deepEqual(cellAt(table, 0.02, 0.02), INVALID);

  table.discountRates.forEach((discountRate, row) => {
    table.terminalGrowthRates.forEach((terminalGrowthRate, column) => {
      if (terminalGrowthRate >= discountRate) {
        assert.deepEqual(
          table.grid[row][column],
          INVALID,
          `${terminalGrowthRate} growth with a ${discountRate} discount rate should be invalid`
        );
      }
    });
  });
});

test("S4. Boundary: a gap of exactly 1 point (3% discount rate, 2% growth) is ok", () => {
  const cell = cellAt(DcfEngine.sensitivityTable(tightInputs()), 0.03, 0.02);
  assert.equal(cell.status, "ok");
  assert.ok(Number.isFinite(cell.valuePerShare));
});

test("S5. A gap under 1 point (3% discount rate, 2.5% growth) is unreliable but still has calculateDcf's value", () => {
  const inputs = tightInputs();
  const cell = cellAt(DcfEngine.sensitivityTable(inputs), 0.03, 0.025);
  assert.equal(cell.status, "unreliable");

  const direct = DcfEngine.calculateDcf({ ...inputs, discountRate: 0.03, terminalGrowthRate: 0.025 });
  assert.equal(cell.valuePerShare, direct.valuePerShare);
});

test("S6. Building the table leaves the original inputs unchanged", () => {
  const inputs = tightInputs();
  const before = structuredClone(inputs);
  DcfEngine.sensitivityTable(inputs);
  assert.deepEqual(inputs, before);
});

test("S7. The default steps give ±1 and ±2 points (discount) and ±0.5 and ±1 point (growth); other steps can be passed in", () => {
  const defaults = DcfEngine.sensitivityTable(flatInputs());
  assert.deepEqual(defaults.discountRates, [0.08, 0.09, 0.1, 0.11, 0.12]);
  assert.deepEqual(defaults.terminalGrowthRates, [-0.01, -0.005, 0, 0.005, 0.01]);

  const wider = DcfEngine.sensitivityTable(flatInputs(), 0.02, 0.01);
  assert.deepEqual(wider.discountRates, [0.06, 0.08, 0.1, 0.12, 0.14]);
  assert.deepEqual(wider.terminalGrowthRates, [-0.02, -0.01, 0, 0.01, 0.02]);

  assert.equal(wider.grid.length, 5);
  wider.grid.forEach((row) => assert.equal(row.length, 5));
});
