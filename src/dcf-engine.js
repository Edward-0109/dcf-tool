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
//
// Stage 6 added three optional choices. Leave any of them out and the engine
// works exactly as it did before:
//   - fcfMargins:     five yearly margins, in place of one fcfMargin for every year.
//   - midYear:        true to treat each year's cash as arriving halfway through
//                     the year, rather than on its last day.
//   - terminalMethod: how the value after year 5 is worked out.
//                     "growth" (the default): year-5 cash flow growing forever at
//                       terminalGrowthRate.
//                     "exitMultiple": the business is sold at the end of year 5 for
//                       exitMultiple times its year-5 free cash flow.

(function () {
  "use strict";

  const FORECAST_YEARS = 5;

  const GROWTH_METHOD = "growth";
  const EXIT_MULTIPLE_METHOD = "exitMultiple";

  // Sensitivity table settings. Edit these to change the table's default shape.
  const DEFAULT_DISCOUNT_RATE_STEP = 0.01;    // 1 percentage point between rows
  const DEFAULT_TERMINAL_GROWTH_STEP = 0.005; // 0.5 percentage point between columns
  const DEFAULT_EXIT_MULTIPLE_STEP = 1;       // 1× between columns, when an exit multiple is used
  const UNRELIABLE_GAP = 0.01;                // discount rate less than 1 point above terminal growth: "unreliable"

  const TERMINAL_GROWTH_MESSAGE =
    "The terminal growth rate must be lower than the discount rate. " +
    "If cash flows grow forever as fast as, or faster than, the rate used to " +
    "discount them, the terminal value becomes infinite, so the valuation " +
    "can't be calculated.";

  const SHARES_MESSAGE =
    "Shares outstanding must be above zero. Value per share is equity value " +
    "divided by the number of shares, so it can't be calculated with zero " +
    "or fewer shares.";

  const DISCOUNT_RATE_MESSAGE =
    "The discount rate must be above −100%. At −100% or below, discounting " +
    "would divide by zero or by a negative number, so the valuation can't be calculated.";

  const EXIT_MULTIPLE_MESSAGE =
    "The exit multiple must be above zero. It's the price the business is sold " +
    "for at the end of year 5, as a multiple of its year-5 free cash flow, so " +
    "zero or less doesn't make sense.";

  const BOTH_MARGINS_MESSAGE =
    "Give either one free cash flow margin for every year or five yearly margins, not both.";

  const MID_YEAR_MESSAGE =
    "Mid-year discounting must be either on (true) or off (false).";

  const METHOD_MESSAGE =
    "The terminal value method must be either \"growth\" (a growing perpetuity) " +
    "or \"exitMultiple\" (an exit multiple).";

  // True for real numbers like 12 or -0.5. False for text ("12"), missing
  // values, NaN and Infinity.
  function isRealNumber(value) {
    return Number.isFinite(value);
  }

  // The terminal value method, with the default filled in when it's left out.
  function methodOf(values) {
    return values.terminalMethod === undefined ? GROWTH_METHOD : values.terminalMethod;
  }

  // How many years from today each forecast year's cash is discounted.
  // At the end of each year: 1, 2, 3, 4, 5. Mid-year: 0.5, 1.5, 2.5, 3.5, 4.5.
  function discountYearOf(year, midYear) {
    return midYear ? year - 0.5 : year;
  }

  // What a single cash flow received `years` from today is worth today.
  function discount(cashFlow, discountRate, years) {
    return cashFlow / Math.pow(1 + discountRate, years);
  }

  // Total present value of a list of cash flows. The first item is year 1,
  // the second is year 2, and so on. Each is received at the end of its year,
  // or halfway through it if `midYear` is true.
  function presentValue(cashFlows, discountRate, midYear) {
    let total = 0;
    for (let i = 0; i < cashFlows.length; i++) {
      total += discount(cashFlows[i], discountRate, discountYearOf(i + 1, midYear === true));
    }
    return total;
  }

  // Checks a list that needs one number for each forecast year, such as the
  // revenue growth rates. `name` starts each message; `items` names what's
  // in the list ("rates" or "margins").
  function checkYearlyList(list, name, items, errors) {
    if (!Array.isArray(list)) {
      errors.push(
        name + " needs a list of exactly " + FORECAST_YEARS +
        " yearly " + items + ", one for each forecast year."
      );
      return;
    }
    if (list.length !== FORECAST_YEARS) {
      const given = list.length === 1 ? "1 was given" : list.length + " were given";
      errors.push(
        name + " needs exactly " + FORECAST_YEARS +
        " yearly " + items + ", one for each forecast year, but " + given + "."
      );
    }
    // A plain loop (not forEach) so gaps like [0.1, , 0.2] are caught too.
    for (let i = 0; i < list.length; i++) {
      if (!isRealNumber(list[i])) {
        errors.push(name + " for year " + (i + 1) + " must be a number.");
      }
    }
  }

  // Checks every input before any maths happens. Returns a list of
  // plain-English messages; an empty list means everything is fine.
  function validateInputs(inputs) {
    const values = inputs || {};
    const errors = [];
    const method = methodOf(values);
    const oneMargin = values.fcfMargins === undefined;

    // Inputs that should be a single number, in the order they appear on the
    // page, each with a plain-English name for its message. Terminal growth and
    // the exit multiple are only needed by their own method.
    const numberInputs = [
      { key: "currentRevenue", label: "Current revenue" },
      oneMargin ? { key: "fcfMargin", label: "Free cash flow margin" } : null,
      { key: "discountRate", label: "Discount rate" },
      method === GROWTH_METHOD ? { key: "terminalGrowthRate", label: "Terminal growth rate" } : null,
      method === EXIT_MULTIPLE_METHOD ? { key: "exitMultiple", label: "Exit multiple" } : null,
      { key: "netDebt", label: "Net debt" },
      { key: "sharesOutstanding", label: "Shares outstanding" },
    ];
    numberInputs.forEach(function (input) {
      if (input && !isRealNumber(values[input.key])) {
        errors.push(input.label + " must be a number.");
      }
    });

    checkYearlyList(values.revenueGrowthRates, "Revenue growth", "rates", errors);
    if (!oneMargin) {
      checkYearlyList(values.fcfMargins, "Free cash flow margin", "margins", errors);
      if (values.fcfMargin !== undefined) {
        errors.push(BOTH_MARGINS_MESSAGE);
      }
    }

    if (values.midYear !== undefined && typeof values.midYear !== "boolean") {
      errors.push(MID_YEAR_MESSAGE);
    }
    if (method !== GROWTH_METHOD && method !== EXIT_MULTIPLE_METHOD) {
      errors.push(METHOD_MESSAGE);
    }

    // The rules below are only checked when their numbers are real numbers;
    // otherwise the "must be a number" messages above already explain the problem.
    if (isRealNumber(values.discountRate) && values.discountRate <= -1) {
      errors.push(DISCOUNT_RATE_MESSAGE);
    }

    // Rule 1.
    if (
      method === GROWTH_METHOD &&
      isRealNumber(values.discountRate) &&
      isRealNumber(values.terminalGrowthRate) &&
      values.terminalGrowthRate >= values.discountRate
    ) {
      errors.push(TERMINAL_GROWTH_MESSAGE);
    }

    if (
      method === EXIT_MULTIPLE_METHOD &&
      isRealNumber(values.exitMultiple) &&
      values.exitMultiple <= 0
    ) {
      errors.push(EXIT_MULTIPLE_MESSAGE);
    }

    // Rule 2.
    if (isRealNumber(values.sharesOutstanding) && values.sharesOutstanding <= 0) {
      errors.push(SHARES_MESSAGE);
    }

    return errors;
  }

  // Runs the full valuation.
  // If any check fails:   { ok: false, errors: [...messages] } and no numbers.
  // If everything passes: { ok: true, revenues, fcfMargins, freeCashFlows,
  //                          discountYears, discountFactors, presentValues, ... }
  function calculateDcf(inputs) {
    const errors = validateInputs(inputs);
    if (errors.length > 0) {
      return { ok: false, errors: errors };
    }

    const discountRate = inputs.discountRate;
    const midYear = inputs.midYear === true;
    const method = methodOf(inputs);

    // One margin for every year, or one for each year.
    const fcfMargins = inputs.fcfMargins === undefined
      ? Array(FORECAST_YEARS).fill(inputs.fcfMargin)
      : inputs.fcfMargins.slice();

    // Grow revenue year by year, then take that year's margin to get free cash flow.
    const revenues = [];
    const freeCashFlows = [];
    let revenue = inputs.currentRevenue;
    for (let i = 0; i < FORECAST_YEARS; i++) {
      revenue = revenue * (1 + inputs.revenueGrowthRates[i]);
      revenues.push(revenue);
      freeCashFlows.push(revenue * fcfMargins[i]);
    }

    // How far from today each year's cash is discounted, and what 1 received
    // then is worth today.
    const discountYears = [];
    const discountFactors = [];
    for (let year = 1; year <= FORECAST_YEARS; year++) {
      const years = discountYearOf(year, midYear);
      discountYears.push(years);
      discountFactors.push(discount(1, discountRate, years));
    }

    const presentValues = freeCashFlows.map(function (cashFlow, index) {
      return discount(cashFlow, discountRate, discountYears[index]);
    });

    // Terminal value: everything after year 5, as a single amount, then
    // discounted back to today.
    //
    // With a growing perpetuity, it's a stream of cash flows that arrive the same
    // way as the forecast years' do. So it's valued at the end of year 5, or at
    // year 4.5 with mid-year discounting (the stream's first payment then arrives
    // at year 5.5, half a year sooner).
    //
    // With an exit multiple, it's a sale price received on the last day of year 5,
    // so it's always valued at year 5.
    //
    // Each method also gives the other's equivalent, as a cross-check: the exit
    // multiple, or the terminal growth rate, that would give the same value.
    const finalYearCashFlow = freeCashFlows[FORECAST_YEARS - 1];
    const growthDiscountYear = midYear ? FORECAST_YEARS - 0.5 : FORECAST_YEARS;
    // The half-year's head start a growing perpetuity has over a year-5 sale, as a
    // multiplier: 1 without mid-year discounting.
    const headStart = Math.pow(1 + discountRate, FORECAST_YEARS - growthDiscountYear);

    let terminalValue;
    let terminalDiscountYear;
    let impliedExitMultiple = null;
    let impliedTerminalGrowthRate = null;
    if (method === GROWTH_METHOD) {
      const terminalGrowthRate = inputs.terminalGrowthRate;
      terminalValue =
        (finalYearCashFlow * (1 + terminalGrowthRate)) /
        (discountRate - terminalGrowthRate);
      terminalDiscountYear = growthDiscountYear;
      impliedExitMultiple =
        ((1 + terminalGrowthRate) / (discountRate - terminalGrowthRate)) * headStart;
    } else {
      const exitMultiple = inputs.exitMultiple;
      terminalValue = finalYearCashFlow * exitMultiple;
      terminalDiscountYear = FORECAST_YEARS;
      // Solving exitMultiple = (1 + g) ÷ (discount rate − g) × headStart for g.
      const perpetuityMultiple = exitMultiple / headStart;
      impliedTerminalGrowthRate =
        (perpetuityMultiple * discountRate - 1) / (perpetuityMultiple + 1);
    }
    const presentValueOfTerminalValue =
      discount(terminalValue, discountRate, terminalDiscountYear);

    const enterpriseValue =
      presentValue(freeCashFlows, discountRate, midYear) + presentValueOfTerminalValue;
    const equityValue = enterpriseValue - inputs.netDebt;
    const valuePerShare = equityValue / inputs.sharesOutstanding;

    return {
      ok: true,
      midYear: midYear,
      terminalMethod: method,
      revenues: revenues,
      fcfMargins: fcfMargins,
      freeCashFlows: freeCashFlows,
      discountYears: discountYears,
      discountFactors: discountFactors,
      presentValues: presentValues,
      terminalValue: terminalValue,
      terminalDiscountYear: terminalDiscountYear,
      presentValueOfTerminalValue: presentValueOfTerminalValue,
      impliedExitMultiple: impliedExitMultiple,             // growing perpetuity only; otherwise null
      impliedTerminalGrowthRate: impliedTerminalGrowthRate, // exit multiple only; otherwise null
      enterpriseValue: enterpriseValue,
      equityValue: equityValue,
      valuePerShare: valuePerShare,
    };
  }

  // Rounds to 10 decimal places. Used only for the sensitivity table's rates,
  // multiples and gaps, to clear away tiny computer rounding errors: for example,
  // 0.03 - 0.01 comes out as 0.019999999999999997 rather than 0.02.
  function roundTo10Places(value) {
    return Math.round(value * 1e10) / 1e10;
  }

  // Value per share for 25 combinations of discount rate and a terminal value
  // input. Discount rates run down the side (rows). Across the top (columns) are
  // terminal growth rates, or exit multiples when that method is chosen. Each is
  // the input, plus and minus 1 and 2 steps.
  //
  // Every cell runs calculateDcf on a copy of the inputs with only those two
  // values swapped in, and gets a status:
  //   "invalid":    calculateDcf refused the pair; valuePerShare is null.
  //   "unreliable": growing perpetuity only: valid, but the discount rate is less
  //                 than UNRELIABLE_GAP above terminal growth, so the answer
  //                 swings wildly.
  //   "ok":         everything else.
  //
  // Returns { terminalMethod, discountRates: [5 rates],
  //           terminalGrowthRates: [5 rates]  (growing perpetuity)
  //           or exitMultiples: [5 multiples] (exit multiple),
  //           grid: [5 rows of 5 cells] }, where grid[row][column] is
  //           { status, valuePerShare }. The centre cell is grid[2][2].
  function sensitivityTable(inputs, discountRateStep, terminalGrowthStep, exitMultipleStep) {
    const values = inputs || {};
    const useExitMultiple = methodOf(values) === EXIT_MULTIPLE_METHOD;
    const rateStep =
      discountRateStep === undefined ? DEFAULT_DISCOUNT_RATE_STEP : discountRateStep;
    let columnStep;
    if (useExitMultiple) {
      columnStep = exitMultipleStep === undefined ? DEFAULT_EXIT_MULTIPLE_STEP : exitMultipleStep;
    } else {
      columnStep = terminalGrowthStep === undefined ? DEFAULT_TERMINAL_GROWTH_STEP : terminalGrowthStep;
    }
    const columnKey = useExitMultiple ? "exitMultiple" : "terminalGrowthRate";

    const stepsFromInput = [-2, -1, 0, 1, 2];
    const discountRates = stepsFromInput.map(function (steps) {
      return roundTo10Places(values.discountRate + steps * rateStep);
    });
    const columnValues = stepsFromInput.map(function (steps) {
      return roundTo10Places(values[columnKey] + steps * columnStep);
    });

    const grid = discountRates.map(function (discountRate) {
      return columnValues.map(function (columnValue) {
        // A copy of the inputs with only the two values changed. The original is left alone.
        const changes = { discountRate: discountRate };
        changes[columnKey] = columnValue;
        const result = calculateDcf(Object.assign({}, values, changes));

        if (!result.ok) {
          return { status: "invalid", valuePerShare: null };
        }
        const unreliable =
          !useExitMultiple && roundTo10Places(discountRate - columnValue) < UNRELIABLE_GAP;
        return {
          status: unreliable ? "unreliable" : "ok",
          valuePerShare: result.valuePerShare,
        };
      });
    });

    const table = {
      terminalMethod: useExitMultiple ? EXIT_MULTIPLE_METHOD : GROWTH_METHOD,
      discountRates: discountRates,
    };
    table[useExitMultiple ? "exitMultiples" : "terminalGrowthRates"] = columnValues;
    table.grid = grid;
    return table;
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
