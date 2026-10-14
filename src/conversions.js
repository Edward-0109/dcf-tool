// Conversions between the page and the engine.
//
// Kept apart from the page code (app.js) so they can be tested without a browser.
// They work in two directions:
//   - Form text -> numbers the engine expects. Percentages become decimals: "8" -> 0.08.
//   - Engine numbers -> text for display: currency symbol, thousands separators,
//     and a set number of decimal places.
//
// Loads the same way as the engine: require() in Node, a <script> tag in a page.

(function () {
  "use strict";

  // One number formatter per number of decimal places, made the first time it's needed.
  const formatters = {};
  function numberFormatter(decimals) {
    if (!formatters[decimals]) {
      formatters[decimals] = new Intl.NumberFormat("en-GB", {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals,
      });
    }
    return formatters[decimals];
  }

  // True when formatted digits are all zeros, e.g. "0.00" or "0".
  function isZero(digits) {
    return /^[0.,]+$/.test(digits);
  }

  // Turns what someone typed into a number. Commas, spaces, currency symbols
  // and "%" are ignored, so "1,250.5", "$1,250.5" and "8%" all work. Anything else,
  // including an empty box, becomes NaN (not a number), which the engine
  // then reports in plain English, e.g. "Current revenue must be a number."
  function parseNumber(text) {
    const cleaned = String(text).replace(/[,\s$£€%]/g, "");
    if (cleaned === "") {
      return NaN;
    }
    return Number(cleaned);
  }

  // "8" (meaning 8%) -> 0.08
  function parsePercent(text) {
    return parseNumber(text) / 100;
  }

  // Takes the text from every box on the form and returns the inputs object
  // the engine's calculateDcf() expects.
  function toEngineInputs(form) {
    return {
      currentRevenue: parseNumber(form.currentRevenue),
      revenueGrowthRates: form.revenueGrowthRates.map(parsePercent),
      fcfMargin: parsePercent(form.fcfMargin),
      discountRate: parsePercent(form.discountRate),
      terminalGrowthRate: parsePercent(form.terminalGrowthRate),
      netDebt: parseNumber(form.netDebt),
      sharesOutstanding: parseNumber(form.sharesOutstanding),
    };
  }

  // An amount with thousands separators, 2 decimal places unless told otherwise.
  //   formatAmount(2335.722)          -> "2,335.72"
  //   formatAmount(2335.722, "$", 0)  -> "$2,336"
  //   formatAmount(-350, "$", 0)      -> "($350)"
  // Negative numbers go in brackets, the usual finance convention. A tiny
  // negative that rounds to zero is shown as plain zero, not (0.00).
  function formatAmount(value, symbol, decimals) {
    const places = decimals === undefined ? 2 : decimals;
    const digits = numberFormatter(places).format(Math.abs(value));
    const text = (symbol || "") + digits;
    return value < 0 && !isZero(digits) ? "(" + text + ")" : text;
  }

  // A per-share value: always 2 decimal places, currency symbol in front.
  //   formatPerShare(42.714, "$") -> "$42.71"
  // With no symbol given it uses £, which is what it showed before the
  // currency choice existed (and what the existing tests check).
  function formatPerShare(value, symbol) {
    return formatAmount(value, symbol === undefined ? "£" : symbol, 2);
  }

  // A rate as a percentage, 1 decimal place unless told otherwise.
  //   formatPercent(0.09) -> "9.0%"     formatPercent(0.734, 0) -> "73%"
  // Negatives get a minus sign, not brackets: a negative growth rate is a
  // normal input, not a deduction.
  function formatPercent(rate, decimals) {
    const places = decimals === undefined ? 1 : decimals;
    const digits = numberFormatter(places).format(Math.abs(rate * 100));
    return (rate < 0 && !isZero(digits) ? "−" : "") + digits + "%";
  }

  const DcfConversions = {
    parseNumber: parseNumber,
    parsePercent: parsePercent,
    toEngineInputs: toEngineInputs,
    formatAmount: formatAmount,
    formatPerShare: formatPerShare,
    formatPercent: formatPercent,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = DcfConversions;
  } else {
    globalThis.DcfConversions = DcfConversions;
  }
})();
