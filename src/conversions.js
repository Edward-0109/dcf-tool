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

  // A multiple, which may be written with an x or × at the end:
  // "14.5", "14.5x" and "14.5×" all become 14.5.
  function parseMultiple(text) {
    return parseNumber(String(text).trim().replace(/[x×]$/i, ""));
  }

  // Takes the text from every box on the form and returns the inputs object
  // the engine's calculateDcf() expects.
  //
  // The boxes added in stage 6 are only passed on when the form has them, so a
  // scenario saved before then reaches the engine exactly as it always did:
  //   fcfMargins:     five yearly margins (text), in place of one fcfMargin
  //   exitMultiple:   text, such as "14.5"
  //   terminalMethod: "growth" or "exitMultiple" (a choice, not typed)
  //   midYear:        true or false (a tick box, not typed)
  function toEngineInputs(form) {
    const inputs = {
      currentRevenue: parseNumber(form.currentRevenue),
      revenueGrowthRates: form.revenueGrowthRates.map(parsePercent),
    };
    if (form.fcfMargin !== undefined) {
      inputs.fcfMargin = parsePercent(form.fcfMargin);
    }
    if (form.fcfMargins !== undefined) {
      // Anything that isn't a list goes to the engine as it is, to be explained there.
      inputs.fcfMargins = Array.isArray(form.fcfMargins) ? form.fcfMargins.map(parsePercent) : form.fcfMargins;
    }
    inputs.discountRate = parsePercent(form.discountRate);
    inputs.terminalGrowthRate = parsePercent(form.terminalGrowthRate);
    if (form.exitMultiple !== undefined) {
      inputs.exitMultiple = parseMultiple(form.exitMultiple);
    }
    if (form.terminalMethod !== undefined) {
      inputs.terminalMethod = form.terminalMethod;
    }
    if (form.midYear !== undefined) {
      inputs.midYear = form.midYear;
    }
    inputs.netDebt = parseNumber(form.netDebt);
    inputs.sharesOutstanding = parseNumber(form.sharesOutstanding);
    return inputs;
  }

  // Scenarios saved before stage 6 have one margin box, no exit multiple, and
  // no settings for mid-year discounting or the terminal value method. This
  // returns a copy of a form with every box the page now has, meaning exactly
  // the same as before:
  //   - one margin becomes that margin in all five years
  //   - no mid-year setting means off, and no method means the growing perpetuity
  //   - a missing exit multiple is taken from `defaults.exitMultiple`. The growing
  //     perpetuity doesn't use it, so it doesn't change the value.
  // A form that already has every box comes back as an unchanged copy.
  function completeForm(form, defaults) {
    const fallback = defaults || {};
    const margins = Array.isArray(form.fcfMargins)
      ? form.fcfMargins.slice()
      : Array(form.revenueGrowthRates.length).fill(form.fcfMargin);
    return {
      currentRevenue: form.currentRevenue,
      revenueGrowthRates: form.revenueGrowthRates.slice(),
      fcfMargins: margins,
      discountRate: form.discountRate,
      midYear: form.midYear === undefined ? false : form.midYear,
      terminalMethod: form.terminalMethod === undefined ? "growth" : form.terminalMethod,
      terminalGrowthRate: form.terminalGrowthRate,
      exitMultiple: form.exitMultiple === undefined ? fallback.exitMultiple : form.exitMultiple,
      netDebt: form.netDebt,
      sharesOutstanding: form.sharesOutstanding,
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

  // A multiple, 1 decimal place unless told otherwise.
  //   formatMultiple(14.5714) -> "14.6×"     formatMultiple(10, 0) -> "10×"
  function formatMultiple(value, decimals) {
    const places = decimals === undefined ? 1 : decimals;
    const digits = numberFormatter(places).format(Math.abs(value));
    return (value < 0 && !isZero(digits) ? "−" : "") + digits + "×";
  }

  const DcfConversions = {
    parseNumber: parseNumber,
    parsePercent: parsePercent,
    parseMultiple: parseMultiple,
    toEngineInputs: toEngineInputs,
    completeForm: completeForm,
    formatAmount: formatAmount,
    formatPerShare: formatPerShare,
    formatPercent: formatPercent,
    formatMultiple: formatMultiple,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = DcfConversions;
  } else {
    globalThis.DcfConversions = DcfConversions;
  }
})();
