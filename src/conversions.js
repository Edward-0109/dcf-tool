// Conversions between the page and the engine.
//
// Kept apart from the page code (app.js) so they can be tested without a browser.
// They work in two directions:
//   - Form text -> numbers the engine expects. Percentages become decimals: "8" -> 0.08.
//   - Engine numbers -> text for display, rounded to 2 decimal places as agreed in stage 1.
//
// Loads the same way as the engine: require() in Node, a <script> tag in a page.

(function () {
  "use strict";

  const TWO_DECIMALS = new Intl.NumberFormat("en-GB", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

  // Turns what someone typed into a number. Commas, spaces, "£" and "%" are
  // ignored, so "1,250.5", "£1,250.5" and "8%" all work. Anything else,
  // including an empty box, becomes NaN (not a number), which the engine
  // then reports in plain English, e.g. "Current revenue must be a number."
  function parseNumber(text) {
    const cleaned = String(text).replace(/[,\s£%]/g, "");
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

  // 2335.722 -> "2,335.72"    -200 -> "(200.00)"
  // Negative numbers go in brackets, the usual finance convention. A tiny
  // negative that rounds to 0.00 is shown as plain 0.00, not (0.00).
  function formatAmount(value, prefix) {
    const digits = TWO_DECIMALS.format(Math.abs(value));
    const text = (prefix || "") + digits;
    return value < 0 && digits !== "0.00" ? "(" + text + ")" : text;
  }

  // 42.714 -> "£42.71"
  function formatPerShare(value) {
    return formatAmount(value, "£");
  }

  const DcfConversions = {
    parseNumber: parseNumber,
    parsePercent: parsePercent,
    toEngineInputs: toEngineInputs,
    formatAmount: formatAmount,
    formatPerShare: formatPerShare,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = DcfConversions;
  } else {
    globalThis.DcfConversions = DcfConversions;
  }
})();
