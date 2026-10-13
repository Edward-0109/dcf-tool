// The page script. It connects the form to the engine.
//
// When "Calculate valuation" is pressed it:
//   1. reads the text in every box,
//   2. converts it into the numbers the engine expects (conversions.js),
//   3. runs the valuation (dcf-engine.js),
//   4. fills the results tables, or shows the engine's messages if something is wrong.
//
// No maths happens here. This file only reads from and writes to the page.

(function () {
  "use strict";

  const form = document.getElementById("dcf-form");
  const resetButton = document.getElementById("reset-example");
  const resultsPanel = document.getElementById("results");
  const resultsBody = document.getElementById("results-body");
  const errorBox = document.getElementById("errors");
  const errorList = document.getElementById("error-list");
  const staleNotice = document.getElementById("stale-notice");
  const status = document.getElementById("status");

  const formatAmount = DcfConversions.formatAmount;
  const formatPerShare = DcfConversions.formatPerShare;

  // The text in every box, arranged in the same shape as the engine's inputs.
  function readForm() {
    const fields = form.elements;
    return {
      currentRevenue: fields.currentRevenue.value,
      revenueGrowthRates: [1, 2, 3, 4, 5].map(function (year) {
        return fields["growth" + year].value;
      }),
      fcfMargin: fields.fcfMargin.value,
      discountRate: fields.discountRate.value,
      terminalGrowthRate: fields.terminalGrowthRate.value,
      netDebt: fields.netDebt.value,
      sharesOutstanding: fields.sharesOutstanding.value,
    };
  }

  function setText(id, text) {
    document.getElementById(id).textContent = text;
  }

  // Fills one row of the cash flow table: years 1 to 5, then the terminal column.
  function fillRow(rowId, yearlyValues, terminalColumnValue) {
    const cells = document.querySelectorAll("#" + rowId + " td");
    yearlyValues.concat(terminalColumnValue).forEach(function (value, i) {
      cells[i].textContent = formatAmount(value);
    });
  }

  function showResults(result, inputs) {
    setText("kpi-per-share", formatPerShare(result.valuePerShare));
    setText("kpi-equity", formatAmount(result.equityValue));
    setText("kpi-ev", formatAmount(result.enterpriseValue));

    fillRow("row-fcf", result.freeCashFlows, result.terminalValue);
    fillRow("row-pv", result.presentValues, result.presentValueOfTerminalValue);

    // Adding up the engine's yearly present values so the bridge reads top to bottom.
    const forecastTotal = result.presentValues.reduce(function (sum, value) {
      return sum + value;
    }, 0);
    setText("bridge-pv-forecast", formatAmount(forecastTotal));
    setText("bridge-pv-terminal", formatAmount(result.presentValueOfTerminalValue));
    setText("bridge-ev", formatAmount(result.enterpriseValue));
    // Net debt is taken away from enterprise value; net cash (a negative number) is added.
    setText("bridge-net-debt-label", inputs.netDebt < 0 ? "Add: net cash" : "Less: net debt");
    setText("bridge-net-debt", formatAmount(-inputs.netDebt));
    setText("bridge-equity", formatAmount(result.equityValue));
    setText("bridge-shares", formatAmount(inputs.sharesOutstanding));
    setText("bridge-per-share", formatAmount(result.valuePerShare));

    errorBox.hidden = true;
    resultsBody.hidden = false;
    status.textContent = "Valuation updated. Value per share " + formatPerShare(result.valuePerShare) + ".";
  }

  function showErrors(messages) {
    errorList.replaceChildren();
    messages.forEach(function (message) {
      const item = document.createElement("li");
      item.textContent = message;
      errorList.appendChild(item);
    });

    resultsBody.hidden = true;
    errorBox.hidden = false;
    status.textContent = "";
  }

  // Dims the results while they no longer match what's in the form.
  function setStale(isStale) {
    staleNotice.hidden = !isStale;
    resultsPanel.classList.toggle("is-stale", isStale);
  }

  function runValuation() {
    const inputs = DcfConversions.toEngineInputs(readForm());
    const result = DcfEngine.calculateDcf(inputs);

    if (result.ok) {
      showResults(result, inputs);
    } else {
      showErrors(result.errors);
    }
    setStale(false);
  }

  form.addEventListener("submit", function (event) {
    event.preventDefault(); // stop the browser from reloading the page
    runValuation();
  });

  form.addEventListener("input", function () {
    setStale(true);
  });

  resetButton.addEventListener("click", function () {
    form.reset(); // puts every box back to the example values written in index.html
    runValuation();
  });

  // Show the example company's valuation as soon as the page opens.
  runValuation();
})();
