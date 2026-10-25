// DCF calculation engine.
//
// This file only does maths. It has no HTML, buttons or display code, so the
// interface (a later stage) can change without touching anything here.
//
// It works in two places without any changes:
//   - In Node (the tests):  const DcfEngine = require("../src/dcf-engine.js");
//   - In a web page:        <script src="src/dcf-engine.js"></script>
//                           then use DcfEngine.calculateDcf(...)
//
// Rates are decimals: 10% is written 0.10.
// Numbers are kept at full precision. Rounding is left to whatever displays them.

(function () {
  "use strict";

  const FORECAST_YEARS = 5;

  // Sensitivity table settings. Edit these to change the table's default shape.
  const DEFAULT_DISCOUNT_RATE_STEP = 0.01;    // 1 percentage point between rows
  const DEFAULT_TERMINAL_GROWTH_STEP = 0.005; // 0.5 percentage point between columns
  const UNRELIABLE_GAP = 0.01;                // discount rate less than 1 point above terminal growth: "unreliable"

  // Every input that should be a single number, with a plain-English name
  // to use in error messages.
  const NUMBER_INPUTS = [
    { key: "currentRevenue", label: "Current revenue" },
    { key: "fcfMargin", label: "Free cash flow margin" },
    { key: "discountRate", label: "Discount rate" },
    { key: "terminalGrowthRate", label: "Terminal growth rate" },
    { key: "netDebt", label: "Net debt" },
    { key: "sharesOutstanding", label: "Shares outstanding" },
  ];

  const TERMINAL_GROWTH_MESSAGE =
    "The terminal growth rate must be lower than the discount rate. " +
    "If cash flows grow forever as fast as, or faster than, the rate used to " +
    "discount them, the terminal value becomes infinite, so the valuation " +
    "can't be calculated.";

  const SHARES_MESSAGE =
    "Shares outstanding must be above zero. Value per share is equity value " +
    "divided by the number of shares, so it can't be calculated with zero " +
    "or fewer shares.";

  // True for real numbers like 12 or -0.5. False for text ("12"), missing
  // values, NaN and Infinity.
  function isRealNumber(value) {
    return Number.isFinite(value);
  }

  // What a single cash flow received at the end of `year` is worth today.
  function discount(cashFlow, discountRate, year) {
    return cashFlow / Math.pow(1 + discountRate, year);
  }

  // Total present value of a list of cash flows. The first item is year 1,
  // the second is year 2, and so on.
  function presentValue(cashFlows, discountRate) {
    let total = 0;
    for (let i = 0; i < cashFlows.length; i++) {
      total += discount(cashFlows[i], discountRate, i + 1);
    }
    return total;
  }

  // Checks every input before any maths happens. Returns a list of
  // plain-English messages; an empty list means everything is fine.
  function validateInputs(inputs) {
    const values = inputs || {};
    const errors = [];

    NUMBER_INPUTS.forEach(function (input) {
      if (!isRealNumber(values[input.key])) {
        errors.push(input.label + " must be a number.");
      }
    });

    const growthRates = values.revenueGrowthRates;
    if (!Array.isArray(growthRates)) {
      errors.push(
        "Revenue growth needs a list of exactly " + FORECAST_YEARS +
        " yearly rates, one for each forecast year."
      );
    } else {
      if (growthRates.length !== FORECAST_YEARS) {
        const given = growthRates.length === 1
          ? "1 was given"
          : growthRates.length + " were given";
        errors.push(
          "Revenue growth needs exactly " + FORECAST_YEARS +
          " yearly rates, one for each forecast year, but " + given + "."
        );
      }
      // A plain loop (not forEach) so gaps like [0.1, , 0.2] are caught too.
      for (let i = 0; i < growthRates.length; i++) {
        if (!isRealNumber(growthRates[i])) {
          errors.push("Revenue growth for year " + (i + 1) + " must be a number.");
        }
      }
    }

    // Rule 1. Only compared when both are numbers; otherwise the
    // "must be a number" messages above already explain the problem.
    if (
      isRealNumber(values.discountRate) &&
      isRealNumber(values.terminalGrowthRate) &&
      values.terminalGrowthRate >= values.discountRate
    ) {
      errors.push(TERMINAL_GROWTH_MESSAGE);
    }

    // Rule 2.
    if (isRealNumber(values.sharesOutstanding) && values.sharesOutstanding <= 0) {
      errors.push(SHARES_MESSAGE);
    }

    return errors;
  }

  // Runs the full valuation.
  // If any check fails:   { ok: false, errors: [...messages] } and no numbers.
  // If everything passes: { ok: true, revenues, freeCashFlows, discountFactors,
  //                          presentValues, ... }
  function calculateDcf(inputs) {
    const errors = validateInputs(inputs);
    if (errors.length > 0) {
      return { ok: false, errors: errors };
    }

    const discountRate = inputs.discountRate;
    const terminalGrowthRate = inputs.terminalGrowthRate;

    // Grow revenue year by year, then take the margin to get free cash flow.
    const revenues = [];
    const freeCashFlows = [];
    let revenue = inputs.currentRevenue;
    for (let i = 0; i < FORECAST_YEARS; i++) {
      revenue = revenue * (1 + inputs.revenueGrowthRates[i]);
      revenues.push(revenue);
      freeCashFlows.push(revenue * inputs.fcfMargin);
    }

    // What 1 received at the end of each year is worth today.
    const discountFactors = [];
    for (let year = 1; year <= FORECAST_YEARS; year++) {
      discountFactors.push(discount(1, discountRate, year));
    }

    const presentValues = freeCashFlows.map(function (cashFlow, index) {
      return discount(cashFlow, discountRate, index + 1);
    });

    // Terminal value: everything after year 5, as a single amount valued at
    // the end of year 5. Then discounted back to today like any year-5 cash flow.
    const finalYearCashFlow = freeCashFlows[FORECAST_YEARS - 1];
    const terminalValue =
      (finalYearCashFlow * (1 + terminalGrowthRate)) /
      (discountRate - terminalGrowthRate);
    const presentValueOfTerminalValue =
      discount(terminalValue, discountRate, FORECAST_YEARS);

    const enterpriseValue =
      presentValue(freeCashFlows, discountRate) + presentValueOfTerminalValue;
    const equityValue = enterpriseValue - inputs.netDebt;
    const valuePerShare = equityValue / inputs.sharesOutstanding;

    return {
      ok: true,
      revenues: revenues,
      freeCashFlows: freeCashFlows,
      discountFactors: discountFactors,
      presentValues: presentValues,
      terminalValue: terminalValue,
      presentValueOfTerminalValue: presentValueOfTerminalValue,
      enterpriseValue: enterpriseValue,
      equityValue: equityValue,
      valuePerShare: valuePerShare,
    };
  }

  // Rounds to 10 decimal places. Used only for the sensitivity table's rates
  // and gaps, to clear away tiny computer rounding errors: for example,
  // 0.03 - 0.01 comes out as 0.019999999999999997 rather than 0.02.
  function roundTo10Places(value) {
    return Math.round(value * 1e10) / 1e10;
  }

  // Value per share for 25 combinations of discount rate and terminal growth.
  // Discount rates run down the side (rows) and terminal growth rates across
  // the top (columns). Each is the input rate, plus and minus 1 and 2 steps.
  //
  // Every cell runs calculateDcf on a copy of the inputs with only those two
  // rates swapped in, and gets a status:
  //   "invalid":    calculateDcf refused the pair; valuePerShare is null.
  //   "unreliable": valid, but the discount rate is less than UNRELIABLE_GAP
  //                 above terminal growth, so the answer swings wildly.
  //   "ok":         everything else.
  //
  // Returns { discountRates: [5 rates], terminalGrowthRates: [5 rates],
  //           grid: [5 rows of 5 cells] }, where grid[row][column] is
  //           { status, valuePerShare }. The centre cell is grid[2][2].
  function sensitivityTable(inputs, discountRateStep, terminalGrowthStep) {
    const values = inputs || {};
    const rateStep =
      discountRateStep === undefined ? DEFAULT_DISCOUNT_RATE_STEP : discountRateStep;
    const growthStep =
      terminalGrowthStep === undefined ? DEFAULT_TERMINAL_GROWTH_STEP : terminalGrowthStep;

    const stepsFromInput = [-2, -1, 0, 1, 2];
    const discountRates = stepsFromInput.map(function (steps) {
      return roundTo10Places(values.discountRate + steps * rateStep);
    });
    const terminalGrowthRates = stepsFromInput.map(function (steps) {
      return roundTo10Places(values.terminalGrowthRate + steps * growthStep);
    });

    const grid = discountRates.map(function (discountRate) {
      return terminalGrowthRates.map(function (terminalGrowthRate) {
        // A copy of the inputs with only the two rates changed. The original is left alone.
        const result = calculateDcf(Object.assign({}, values, {
          discountRate: discountRate,
          terminalGrowthRate: terminalGrowthRate,
        }));

        if (!result.ok) {
          return { status: "invalid", valuePerShare: null };
        }
        const gap = roundTo10Places(discountRate - terminalGrowthRate);
        return {
          status: gap < UNRELIABLE_GAP ? "unreliable" : "ok",
          valuePerShare: result.valuePerShare,
        };
      });
    });

    return {
      discountRates: discountRates,
      terminalGrowthRates: terminalGrowthRates,
      grid: grid,
    };
  }

  const DcfEngine = {
    presentValue: presentValue,
    validateInputs: validateInputs,
    calculateDcf: calculateDcf,
    sensitivityTable: sensitivityTable,
  };

  // Node has `module`, so hand the engine to whoever require()s this file.
  // A browser script tag has no `module`, so put it on the page as `DcfEngine`.
  if (typeof module !== "undefined" && module.exports) {
    module.exports = DcfEngine;
  } else {
    globalThis.DcfEngine = DcfEngine;
  }
})();
