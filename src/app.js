// The page script. It connects the form to the engine and draws the results.
//
// When "Calculate valuation" is pressed it:
//   1. reads the text in every box,
//   2. converts it into the numbers the engine expects (conversions.js),
//   3. runs the valuation (dcf-engine.js),
//   4. fills in the headline, tables and charts, or shows the engine's
//      messages if something is wrong.
//
// It also connects the Scenario dropdown and buttons to the scenario store
// (scenarios.js), fills the scenario comparison table, and handles the
// Excel download, printing, and scenario backups (exports.js).
//
// No valuation maths happens here. This file only reads from and draws on the page.

(function () {
  "use strict";

  const YEARS = 5;
  const EXIT_MULTIPLE = "exitMultiple"; // the engine's name for the exit-multiple method
  const SVG_NS = "http://www.w3.org/2000/svg";
  const PHONE_LAYOUT = "(max-width: 900px)"; // same width as the breakpoint in styles.css

  // ---------- Page elements ----------

  const form = document.getElementById("dcf-form");
  const currencySelect = document.getElementById("currency");
  const resetButton = document.getElementById("reset-example");
  const resultsPanel = document.getElementById("results");
  const resultsBody = document.getElementById("results-body");
  const errorBox = document.getElementById("errors");
  const errorList = document.getElementById("error-list");
  const staleNotice = document.getElementById("stale-notice");
  const status = document.getElementById("status");
  const forecastRows = document.getElementById("forecast-rows");
  const cashFlowChart = document.getElementById("cash-flow-chart");
  const cashFlowSvg = document.getElementById("cash-flow-svg");
  const cashFlowTooltip = document.getElementById("cash-flow-tooltip");
  const splitChart = document.getElementById("split-chart");
  const splitUnavailable = document.getElementById("split-unavailable");
  const excelButton = document.getElementById("export-excel");
  const printButton = document.getElementById("export-print");

  const formatAmount = DcfConversions.formatAmount;
  const formatPercent = DcfConversions.formatPercent;

  // The valuation currently on screen, kept so that switching currency or
  // resizing the window can redraw it. Empty (null) while an error is showing.
  let shown = null;

  // ---------- Reading the form ----------

  // The text in the five boxes of a row, such as growth1 to growth5.
  function yearBoxes(prefix) {
    return [1, 2, 3, 4, 5].map(function (year) {
      return form.elements[prefix + year].value;
    });
  }

  // The text in every box, plus the tick box and the method choice, arranged
  // in the same shape as the engine's inputs. Both terminal value boxes are
  // read, even the hidden one, so a scenario remembers what was typed in each.
  function readForm() {
    const fields = form.elements;
    return {
      currentRevenue: fields.currentRevenue.value,
      revenueGrowthRates: yearBoxes("growth"),
      fcfMargins: yearBoxes("margin"),
      discountRate: fields.discountRate.value,
      midYear: fields.midYear.checked,
      terminalMethod: fields.terminalMethod.value, // the chosen round button
      terminalGrowthRate: fields.terminalGrowthRate.value,
      exitMultiple: fields.exitMultiple.value,
      netDebt: fields.netDebt.value,
      sharesOutstanding: fields.sharesOutstanding.value,
    };
  }

  // Shows the box the chosen terminal value method uses, and hides the other.
  // The hidden one keeps its text, so switching back loses nothing.
  function showMethodBox() {
    const exit = form.elements.terminalMethod.value === EXIT_MULTIPLE;
    document.getElementById("terminal-growth-field").hidden = exit;
    document.getElementById("exit-multiple-field").hidden = !exit;
  }

  // ---------- Formatting in the chosen currency ----------

  function symbol() {
    return currencySelect.value;
  }

  function money(value) {
    return formatAmount(value, symbol(), 0); // $2,604
  }

  function perShare(value) {
    return DcfConversions.formatPerShare(value, symbol()); // $18.78
  }

  function factor(value) {
    return formatAmount(value, "", 4); // 0.9174
  }

  function millions(value) {
    return formatAmount(value, "", 1) + "m"; // 120.0m
  }

  // 1 decimal place (2.5%), or 2 if any rate needs it (2.25%), so no rate
  // ever looks wrongly rounded.
  function rateDecimals(rates) {
    const needsTwo = rates.some(function (rate) {
      const tenthsOfAPercent = rate * 1000;
      return Math.abs(tenthsOfAPercent - Math.round(tenthsOfAPercent)) > 1e-6;
    });
    return needsTwo ? 2 : 1;
  }

  function percent(value) {
    return formatPercent(value, rateDecimals([value])); // 9.0%, or 2.25%
  }

  // The same for multiples: 1 decimal place (14.5×), or 2 if any needs it (14.25×).
  function multipleDecimals(multiples) {
    const needsTwo = multiples.some(function (value) {
      const tenths = value * 10;
      return Math.abs(tenths - Math.round(tenths)) > 1e-6;
    });
    return needsTwo ? 2 : 1;
  }

  function multiple(value) {
    return DcfConversions.formatMultiple(value, multipleDecimals([value])); // 14.5×
  }

  // "a 9.0%" but "an 8.0%", "an 11.0%" and "an 18.0%": numbers said starting
  // with a vowel sound (eight, eleven, eighteen, eighty) take "an".
  function withArticle(text) {
    return (/^(8|11(?!\d)|18(?!\d))/.test(text) ? "an " : "a ") + text;
  }

  // The "$m" boxes on the money inputs follow the currency dropdown.
  function updateCurrencyLabels() {
    document.querySelectorAll("[data-money-unit]").forEach(function (unit) {
      unit.textContent = symbol() + "m";
    });
  }

  // ---------- Small helpers ----------

  function setText(id, text) {
    document.getElementById(id).textContent = text;
  }

  function sum(values) {
    return values.reduce(function (total, value) {
      return total + value;
    }, 0);
  }

  // Reads a size such as "24px" from the variables at the top of styles.css.
  function cssSize(name) {
    return parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name));
  }

  // ---------- Headline and tables ----------

  // "At a 9.0% discount rate and 2.0% terminal growth.", or with an exit
  // multiple and mid-year discounting, "At a 9.0% discount rate and a 14.5×
  // exit multiple, discounting mid-year."
  function fillHeadline(result, inputs) {
    setText("headline-value", perShare(result.valuePerShare));
    const terminal = result.terminalMethod === EXIT_MULTIPLE
      ? withArticle(multiple(inputs.exitMultiple)) + " exit multiple"
      : percent(inputs.terminalGrowthRate) + " terminal growth";
    setText(
      "headline-context",
      "At " + withArticle(percent(inputs.discountRate)) + " discount rate and " + terminal +
        (result.midYear ? ", discounting mid-year." : ".")
    );
  }

  function fillForecastTable(result) {
    for (let i = 0; i < YEARS; i++) {
      const cells = forecastRows.rows[i].cells; // cell 0 is the year number
      const margin = percent(result.fcfMargins[i]);
      cells[1].textContent = money(result.revenues[i]);
      cells[2].textContent = margin;

      // On the smallest phones the margin column is hidden and the margin shows here instead.
      const inline = document.createElement("span");
      inline.className = "margin-inline";
      inline.append(screenReaderText("Margin "), margin);
      cells[3].replaceChildren(money(result.freeCashFlows[i]), inline);

      cells[4].textContent = factor(result.discountFactors[i]);
      cells[5].textContent = money(result.presentValues[i]);
    }
  }

  function fillValueTable(result, inputs) {
    setText("value-pv-forecast", money(sum(result.presentValues)));
    // A growing perpetuity with mid-year discounting is valued at year 4.5.
    setText(
      "value-terminal-label",
      result.terminalDiscountYear === YEARS
        ? "Terminal value at end of year " + YEARS
        : "Terminal value at year " + result.terminalDiscountYear
    );
    setText("value-terminal", money(result.terminalValue));
    // The other method's equivalent, as a cross-check.
    if (result.terminalMethod === EXIT_MULTIPLE) {
      setText("value-implied-label", "Implied terminal growth rate");
      setText("value-implied", formatPercent(result.impliedTerminalGrowthRate, 2));
    } else {
      setText("value-implied-label", "Implied exit multiple");
      setText("value-implied", DcfConversions.formatMultiple(result.impliedExitMultiple));
    }
    setText("value-pv-terminal", money(result.presentValueOfTerminalValue));
    setText("value-ev", money(result.enterpriseValue));
    // Net debt is taken away; net cash (a negative number) is added.
    setText("value-net-debt-label", inputs.netDebt < 0 ? "Add: net cash" : "Less: net debt");
    setText("value-net-debt", money(-inputs.netDebt));
    setText("value-equity", money(result.equityValue));
    setText("value-shares", millions(inputs.sharesOutstanding));
    setText("value-per-share", perShare(result.valuePerShare));
  }

  // ---------- Sensitivity table ----------

  // A piece of text only screen readers hear.
  function screenReaderText(text) {
    const span = document.createElement("span");
    span.className = "visually-hidden";
    span.textContent = text;
    return span;
  }

  // One cell of the grid: the value, a dash if it can't be calculated, and a
  // † if it's unreliable. Every cell keeps room for the † so the digits line up.
  // The screen-reader words go before the value, so they can never poke out
  // past the table's right edge.
  function fillSensitivityCell(td, cell, isBase) {
    td.className = "is-" + cell.status + (isBase ? " is-base" : "");
    td.replaceChildren();

    if (cell.status === "invalid") {
      const dash = document.createElement("span");
      dash.setAttribute("aria-hidden", "true");
      dash.textContent = "–";
      td.append(screenReaderText("Can't be calculated"), dash);
    } else {
      if (cell.status === "unreliable") {
        td.append(screenReaderText("Unreliable: "));
      }
      td.append(formatAmount(cell.valuePerShare, "", 2));
    }

    const mark = document.createElement("span");
    mark.className = "sensitivity-mark";
    mark.setAttribute("aria-hidden", "true");
    mark.textContent = cell.status === "unreliable" ? "†" : "";
    td.append(mark);
  }

  // The 5 x 5 grid. All 25 values come from the engine; this only lays them out,
  // with the base case (your inputs) in the centre. The columns are terminal
  // growth rates, or exit multiples when that method is chosen.
  function fillSensitivityTable(inputs) {
    const table = DcfEngine.sensitivityTable(inputs);
    const exit = table.terminalMethod === EXIT_MULTIPLE;
    const centre = 2;
    setText("sensitivity-unit", "(" + symbol() + ")");

    const columns = exit ? table.exitMultiples : table.terminalGrowthRates;
    const columnText = exit
      ? function (value) {
        return DcfConversions.formatMultiple(value, multipleDecimals(columns));
      }
      : function (value) {
        return formatPercent(value, rateDecimals(columns));
      };
    setText("sensitivity-axis-label", exit ? "Exit multiple" : "Terminal growth rate");
    const columnHeaders = document.getElementById("sensitivity-column-values").cells;
    columns.forEach(function (value, column) {
      columnHeaders[column].textContent = columnText(value);
      columnHeaders[column].classList.toggle("is-base", column === centre);
    });

    // The † warning is about growth being close to the discount rate, so it
    // never appears with exit multiples, and the table keeps no room for it.
    document.getElementById("sensitivity-note-unreliable").hidden = exit;
    document.getElementById("sensitivity-rows").closest("table").classList.toggle("is-exit-multiple", exit);
    setText(
      "sensitivity-note-invalid",
      exit
        ? "– Can't be calculated: an exit multiple of zero or below."
        : "– Can't be calculated: terminal growth is at or above the discount rate."
    );

    const discountDecimals = rateDecimals(table.discountRates);
    const rows = document.getElementById("sensitivity-rows").rows;
    table.grid.forEach(function (cells, row) {
      const rowHeader = rows[row].cells[0];
      rowHeader.textContent = formatPercent(table.discountRates[row], discountDecimals);
      rowHeader.classList.toggle("is-base", row === centre);

      cells.forEach(function (cell, column) {
        fillSensitivityCell(rows[row].cells[column + 1], cell, row === centre && column === centre);
      });
    });
  }

  // ---------- Chart 1: free cash flow and its present value, by year ----------

  function svgElement(tag, attributes) {
    const element = document.createElementNS(SVG_NS, tag);
    Object.keys(attributes).forEach(function (name) {
      element.setAttribute(name, attributes[name]);
    });
    return element;
  }

  // A tidy gap between axis labels: 1, 2, 2.5 or 5 times a power of ten.
  function niceStep(roughStep) {
    const power = Math.pow(10, Math.floor(Math.log10(roughStep)));
    const multiples = [1, 2, 2.5, 5, 10];
    for (let i = 0; i < multiples.length; i++) {
      if (roughStep <= multiples[i] * power) {
        return multiples[i] * power;
      }
    }
    return 10 * power;
  }

  // The outline of one bar from the zero line to its value: rounded at the
  // value end, square where it meets the zero line.
  function barPath(x, width, zeroY, valueY, radius) {
    const r = Math.min(radius, width / 2, Math.abs(zeroY - valueY));
    const right = x + width;
    if (valueY <= zeroY) {
      // Positive value: the bar grows upwards.
      return `M${x},${zeroY} V${valueY + r} A${r},${r} 0 0 1 ${x + r},${valueY} ` +
        `H${right - r} A${r},${r} 0 0 1 ${right},${valueY + r} V${zeroY} Z`;
    }
    // Negative value: the bar grows downwards.
    return `M${x},${zeroY} V${valueY - r} A${r},${r} 0 0 0 ${x + r},${valueY} ` +
      `H${right - r} A${r},${r} 0 0 0 ${right},${valueY - r} V${zeroY} Z`;
  }

  function drawCashFlowChart(result) {
    hideCashFlowTooltip();
    cashFlowSvg.replaceChildren();

    const width = cashFlowChart.clientWidth;
    const height = cashFlowChart.clientHeight;
    if (width === 0) {
      return; // not on screen yet; the resize watcher will draw it when it is
    }
    cashFlowSvg.setAttribute("width", width);
    cashFlowSvg.setAttribute("height", height);
    cashFlowSvg.setAttribute("viewBox", "0 0 " + width + " " + height); // lets it shrink to fit paper

    const barMaxWidth = cssSize("--chart-bar-max-width");
    const barGap = cssSize("--chart-bar-gap");
    const barRadius = cssSize("--chart-bar-radius");
    const labelGap = cssSize("--chart-label-gap");
    const top = cssSize("--chart-padding-top");
    const bottom = height - cssSize("--chart-axis-height"); // year labels go below this line

    // Vertical scale: covers every value, always includes zero, and ends on tidy numbers.
    const values = result.freeCashFlows.concat(result.presentValues);
    const low = Math.min(0, Math.min.apply(null, values));
    let high = Math.max(0, Math.max.apply(null, values));
    if (high === low) {
      high = low + 1; // every value is zero: give the scale some height anyway
    }
    const step = niceStep((high - low) / 4);
    const axisMin = Math.floor(low / step) * step;
    const axisMax = Math.ceil(high / step) * step;
    const ticks = [];
    for (let i = 0; i <= Math.round((axisMax - axisMin) / step); i++) {
      ticks.push(axisMin + i * step);
    }
    function yFor(value) {
      return top + ((axisMax - value) / (axisMax - axisMin)) * (bottom - top);
    }

    // Axis labels first, so we know how much room they need on the left.
    const axisLabels = ticks.map(function (tick) {
      const label = svgElement("text", {
        class: "chart-axis-label", "text-anchor": "end", dy: "0.32em", y: yFor(tick),
      });
      label.textContent = money(tick);
      cashFlowSvg.appendChild(label);
      return label;
    });
    const labelWidth = Math.max.apply(null, axisLabels.map(function (label) {
      return label.getComputedTextLength();
    }));
    const left = Math.ceil(labelWidth) + labelGap;
    axisLabels.forEach(function (label) {
      label.setAttribute("x", left - labelGap);
    });

    // Faint gridlines, with a darker line at zero.
    ticks.forEach(function (tick) {
      const y = Math.round(yFor(tick)) + 0.5; // the half pixel keeps a 1px line sharp
      const isZeroLine = Math.abs(tick) < step / 1000;
      cashFlowSvg.appendChild(svgElement("line", {
        class: isZeroLine ? "chart-zero" : "chart-grid", x1: left, x2: width, y1: y, y2: y,
      }));
    });

    // One pair of bars per year, centred in an equal slice of the width.
    const slice = (width - left) / YEARS;
    const barWidth = Math.min(barMaxWidth, (slice * 0.6 - barGap) / 2);
    const zeroY = yFor(0);

    for (let i = 0; i < YEARS; i++) {
      const sliceX = left + i * slice;
      const pairX = sliceX + (slice - (barWidth * 2 + barGap)) / 2;
      const cashFlowY = yFor(result.freeCashFlows[i]);
      const presentY = yFor(result.presentValues[i]);

      const year = svgElement("g", { class: "chart-year" });
      year.appendChild(svgElement("path", {
        class: "bar-light", d: barPath(pairX, barWidth, zeroY, cashFlowY, barRadius),
      }));
      year.appendChild(svgElement("path", {
        class: "bar-accent", d: barPath(pairX + barWidth + barGap, barWidth, zeroY, presentY, barRadius),
      }));

      // An invisible strip covering the whole year, so it's easy to hover or tap.
      const hitArea = svgElement("rect", {
        class: "chart-hit", x: sliceX, y: top, width: slice, height: bottom - top,
      });
      year.appendChild(hitArea);
      cashFlowSvg.appendChild(year);

      const yearLabel = svgElement("text", {
        class: "chart-axis-label", "text-anchor": "middle", x: sliceX + slice / 2, y: height - labelGap,
      });
      yearLabel.textContent = (slice < 48 ? "Y" : "Year ") + (i + 1);
      cashFlowSvg.appendChild(yearLabel);

      const tipX = sliceX + slice / 2;
      const tipY = Math.min(cashFlowY, presentY, zeroY);
      hitArea.addEventListener("pointerenter", function () {
        showCashFlowTooltip(year, i, tipX, tipY);
      });
      hitArea.addEventListener("pointerleave", function (event) {
        // On a touchscreen the finger "leaves" as soon as it lifts, so keep the
        // tooltip until the next tap instead.
        if (event.pointerType === "mouse") {
          hideCashFlowTooltip();
        }
      });
    }
  }

  // One line of the tooltip: a short line in the bar colour, the value, then its name.
  function tooltipRow(keyClass, value, name) {
    const row = document.createElement("div");
    row.className = "tooltip-row";
    const key = document.createElement("span");
    key.className = "tooltip-key " + keyClass;
    const amount = document.createElement("strong");
    amount.textContent = value;
    const label = document.createElement("span");
    label.textContent = name;
    row.append(key, amount, label);
    return row;
  }

  function showCashFlowTooltip(yearGroup, index, x, y) {
    const title = document.createElement("div");
    title.className = "tooltip-title";
    title.textContent = "Year " + (index + 1);
    cashFlowTooltip.replaceChildren(
      title,
      tooltipRow("swatch-light", money(shown.result.freeCashFlows[index]), "Free cash flow"),
      tooltipRow("swatch-accent", money(shown.result.presentValues[index]), "Present value")
    );
    cashFlowTooltip.hidden = false;

    // Centre it above the year, but keep it inside the chart's edges.
    const half = cashFlowTooltip.offsetWidth / 2;
    const left = Math.min(Math.max(x, half), cashFlowChart.clientWidth - half);
    cashFlowTooltip.style.left = left + "px";
    cashFlowTooltip.style.top = y + "px";

    cashFlowSvg.querySelectorAll(".chart-year").forEach(function (group) {
      group.classList.toggle("is-active", group === yearGroup);
    });
    cashFlowSvg.classList.add("has-active");
  }

  function hideCashFlowTooltip() {
    cashFlowTooltip.hidden = true;
    cashFlowSvg.classList.remove("has-active");
  }

  // ---------- Chart 2: how enterprise value splits ----------

  function drawValueSplit(result) {
    const forecastPart = sum(result.presentValues);
    const terminalPart = result.presentValueOfTerminalValue;

    // A bar of two parts only makes sense when both parts are positive.
    const canDraw = forecastPart > 0 && terminalPart > 0;
    splitChart.hidden = !canDraw;
    splitUnavailable.hidden = canDraw;
    if (!canDraw) {
      return;
    }

    const forecastShare = forecastPart / (forecastPart + terminalPart);
    const terminalShare = 1 - forecastShare;

    // Each segment's width is in proportion to its share.
    document.getElementById("split-forecast").style.flexGrow = forecastShare;
    document.getElementById("split-terminal").style.flexGrow = terminalShare;

    setText("split-summary", "Terminal value makes up " + formatPercent(terminalShare, 0) + " of enterprise value.");
    setText("split-forecast-figure", money(forecastPart) + " · " + formatPercent(forecastShare, 0));
    setText("split-terminal-figure", money(terminalPart) + " · " + formatPercent(terminalShare, 0));
    document.getElementById("split-bar").setAttribute(
      "aria-label",
      "Present value of years 1 to 5 is " + formatPercent(forecastShare, 0) +
        " of enterprise value; present value of terminal value is " + formatPercent(terminalShare, 0) + "."
    );
  }

  // ---------- Notes under the results ----------

  // The first three notes describe the timing and terminal value method actually used.
  function fillNotes(result, inputs) {
    setText(
      "note-timing",
      result.midYear
        ? "Cash flows are discounted from the middle of each year (mid-year discounting): 0.5 years for year 1, up to 4.5 years for year 5."
        : "Cash flows are discounted from the end of each year."
    );
    if (result.terminalMethod === EXIT_MULTIPLE) {
      setText(
        "note-terminal",
        "Terminal value assumes the business is sold at the end of year 5 for " +
          multiple(inputs.exitMultiple) + " its year-5 free cash flow."
      );
      setText("note-implied", "Implied terminal growth rate: the growth rate forever that would give the same value, as a cross-check.");
    } else {
      setText(
        "note-terminal",
        "Terminal value uses the growing-perpetuity method on year 5 free cash flow" +
          (result.midYear ? ", valued at year 4.5 because its cash also arrives mid-year." : ".")
      );
      setText("note-implied", "Implied exit multiple: the exit multiple that would give the same value, as a cross-check.");
    }
  }

  // ---------- Showing results or messages ----------

  function showResults(result, inputs) {
    shown = { result: result, inputs: inputs };
    errorBox.hidden = true;
    resultsBody.hidden = false; // before drawing, so the chart can measure its width
    excelButton.disabled = false;
    printButton.disabled = false;

    fillHeadline(result, inputs);
    fillForecastTable(result);
    fillValueTable(result, inputs);
    fillSensitivityTable(inputs);
    drawCashFlowChart(result);
    drawValueSplit(result);
    fillNotes(result, inputs);

    status.textContent = "Valuation updated. Value per share " + perShare(result.valuePerShare) + ".";
  }

  function showErrors(messages) {
    shown = null;
    hideCashFlowTooltip();

    errorList.replaceChildren();
    messages.forEach(function (message) {
      const item = document.createElement("li");
      item.textContent = message;
      errorList.appendChild(item);
    });

    // Hide every old figure so it can't be mistaken for a current valuation.
    resultsBody.hidden = true;
    errorBox.hidden = false;
    excelButton.disabled = true; // nothing to export until the inputs are fixed
    printButton.disabled = true;
    status.textContent = "";
  }

  // Fades the results while they no longer match what's in the form.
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

  // On a phone the results sit below the form, so bring them into view.
  function scrollToResultsOnPhone() {
    if (!window.matchMedia(PHONE_LAYOUT).matches) {
      return;
    }
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    resultsPanel.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
  }

  // ---------- Scenarios ----------
  //
  // Saved sets of inputs. The store (scenarios.js) decides what can be saved
  // and remembers it; this section only connects the store to the dropdown,
  // the buttons and the comparison table.

  const scenarioBar = document.getElementById("scenario-bar");
  const scenarioSelect = document.getElementById("scenario-select");
  const unsavedMarker = document.getElementById("scenario-unsaved");
  const saveNewButton = document.getElementById("scenario-save-new");
  const updateButton = document.getElementById("scenario-update");
  const renameButton = document.getElementById("scenario-rename");
  const deleteButton = document.getElementById("scenario-delete");
  const nameForm = document.getElementById("scenario-name-form");
  const nameInput = document.getElementById("scenario-name");
  const deleteConfirm = document.getElementById("scenario-delete-confirm");
  const switchConfirm = document.getElementById("scenario-switch-confirm");
  const scenarioMessage = document.getElementById("scenario-message");
  const comparisonRows = document.getElementById("comparison-rows");
  const comparisonContent = document.getElementById("comparison-content");
  const comparisonEmpty = document.getElementById("comparison-empty");

  // The single text boxes, by name. (The year boxes are growth1 to growth5 and
  // margin1 to margin5; the tick box and method choice are filled separately.)
  const TEXT_BOXES = [
    "currentRevenue", "discountRate", "terminalGrowthRate", "exitMultiple", "netDebt", "sharesOutstanding",
  ];
  const UNAVAILABLE_NOTE =
    "Saving scenarios isn't available in this browser (for example in some " +
    "private-browsing windows). Everything else still works.";

  // The browser's storage box. A browser with storage blocked can refuse
  // even to hand it over, which shows up as an error here.
  function browserStorage() {
    try {
      return window.localStorage;
    } catch (error) {
      return null;
    }
  }

  const store = DcfScenarios.createStore(browserStorage());

  // Everything a scenario remembers: the text in every box, and the currency.
  function currentContents() {
    return { inputs: readForm(), currency: symbol() };
  }

  // The built-in example is whatever is written into index.html.
  form.reset();
  showMethodBox();
  const example = currentContents();

  // A scenario's inputs with every box the page has. Scenarios saved before
  // stage 6 get their one margin in all five years, the growing perpetuity,
  // year-end discounting, and the example's exit multiple (unused by the growing
  // perpetuity), so they mean exactly what they did when saved.
  function completeInputs(inputs) {
    return DcfConversions.completeForm(inputs, { exitMultiple: example.inputs.exitMultiple });
  }

  // What's loaded into the boxes: the built-in example ("example"), one of your
  // saved scenarios ("saved", with its name), or neither ("none", which happens
  // after deleting the scenario on screen).
  let loaded = { kind: "example" };
  // The boxes and currency as they were when loaded, to spot unsaved changes.
  let baseline = example;
  // Where to go if the answer to "discard and switch?" is yes.
  let pendingSwitch = null;
  // Whether the name box is naming a new scenario ("new") or renaming one ("rename").
  let nameFormMode = "new";
  // The control that opened the question on screen, so focus can go back to it.
  let promptOpener = null;

  function sameName(a, b) {
    return a.toLowerCase() === b.toLowerCase(); // the store ignores capitals, so we do too
  }

  // Compares two sets of boxes by writing each out as one line of text. Both are
  // completed first, so the boxes always come in the same order.
  function sameContents(a, b) {
    return (
      a.currency === b.currency &&
      JSON.stringify(completeInputs(a.inputs)) === JSON.stringify(completeInputs(b.inputs))
    );
  }

  function hasUnsavedChanges() {
    return !sameContents(currentContents(), baseline);
  }

  // True if `target` is what's already loaded.
  function isLoaded(target) {
    return (
      target.kind === loaded.kind &&
      (target.kind !== "saved" || sameName(target.name, loaded.name))
    );
  }

  // Puts a scenario's text back into the boxes, exactly as it was typed, and
  // sets the tick box and method choice.
  function fillForm(contents) {
    const inputs = completeInputs(contents.inputs);
    const fields = form.elements;
    TEXT_BOXES.forEach(function (key) {
      fields[key].value = inputs[key];
    });
    inputs.revenueGrowthRates.forEach(function (text, i) {
      fields["growth" + (i + 1)].value = text;
    });
    inputs.fcfMargins.forEach(function (text, i) {
      fields["margin" + (i + 1)].value = text;
    });
    fields.midYear.checked = inputs.midYear;
    fields.terminalMethod.value = inputs.terminalMethod;
    showMethodBox();
    currencySelect.value = contents.currency;
    updateCurrencyLabels();
  }

  // ----- Messages under the buttons -----

  function showScenarioMessage(messages, isError) {
    scenarioMessage.replaceChildren();
    messages.forEach(function (message) {
      const line = document.createElement("p");
      line.textContent = message;
      scenarioMessage.appendChild(line);
    });
    scenarioMessage.classList.toggle("is-error", isError);
  }

  function clearScenarioMessage() {
    scenarioMessage.replaceChildren();
  }

  // ----- The dropdown -----

  // Each dropdown choice has a value: "example", "none", or "saved:" plus the name.
  function selectValue(target) {
    return target.kind === "saved" ? "saved:" + target.name : target.kind;
  }

  function targetFromSelect() {
    const value = scenarioSelect.value;
    return value.indexOf("saved:") === 0
      ? { kind: "saved", name: value.slice("saved:".length) }
      : { kind: value };
  }

  function newOption(value, text) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = text;
    return option;
  }

  function fillScenarioSelect(scenarios) {
    scenarioSelect.replaceChildren();
    if (loaded.kind === "none") {
      scenarioSelect.appendChild(newOption("none", "Unsaved inputs"));
    }
    scenarioSelect.appendChild(newOption("example", "Example Industrials plc (built-in)"));
    if (scenarios.length > 0) {
      const group = document.createElement("optgroup");
      group.label = "Saved scenarios";
      scenarios.forEach(function (scenario) {
        group.appendChild(newOption(selectValue({ kind: "saved", name: scenario.name }), scenario.name));
      });
      scenarioSelect.appendChild(group);
    }
    scenarioSelect.value = selectValue(loaded);
  }

  // Switches buttons on or off, and shows the "unsaved changes" marker when needed.
  function updateScenarioControls() {
    const available = store.isAvailable();
    const onSavedScenario = available && loaded.kind === "saved";
    saveNewButton.disabled = !available;
    updateButton.disabled = !onSavedScenario; // the built-in example can't be changed
    renameButton.disabled = !onSavedScenario;
    deleteButton.disabled = !onSavedScenario;
    unsavedMarker.hidden = loaded.kind === "none" || !hasUnsavedChanges();
  }

  // ----- The comparison table -----

  function comparisonCell(text, className) {
    const cell = document.createElement("td");
    if (className) {
      cell.className = className;
    }
    cell.textContent = text;
    return cell;
  }

  // One row: a saved scenario valued by the engine, shown in its own currency.
  function comparisonRow(scenario) {
    const inputs = DcfConversions.toEngineInputs(scenario.inputs);
    const result = DcfEngine.calculateDcf(inputs);
    const isCurrent = loaded.kind === "saved" && sameName(loaded.name, scenario.name);

    // Saved scenarios are always valid, so the dashes are only a safety net
    // for saved data that was edited by hand.
    const dash = "–";
    const exit = result.ok && result.terminalMethod === EXIT_MULTIPLE;
    const midYear = result.ok && result.midYear;
    const discountRate = result.ok ? percent(inputs.discountRate) : dash;
    let terminal = dash;       // in its column: "2.0% growth" or "14.5× exit"
    let terminalInline = dash; // under the name on a phone: "growth 2.0%" or "exit 14.5×"
    if (exit) {
      terminal = multiple(inputs.exitMultiple) + " exit";
      terminalInline = "exit " + multiple(inputs.exitMultiple);
    } else if (result.ok) {
      terminal = percent(inputs.terminalGrowthRate) + " growth";
      terminalInline = "growth " + percent(inputs.terminalGrowthRate);
    }

    // The name is a button, so it can be clicked or reached with the keyboard.
    const name = document.createElement("button");
    name.type = "button";
    name.className = "link-button";
    name.textContent = scenario.name;
    if (isCurrent) {
      name.setAttribute("aria-current", "true");
    }
    name.addEventListener("click", function () {
      requestSwitch({ kind: "saved", name: scenario.name }, name);
    });

    // On a phone the two rate columns are hidden and shown under the name instead.
    const rates = document.createElement("span");
    rates.className = "comparison-rates-inline";
    // Each rate stays in one piece, so a line can only break between the two.
    // Each piece stays on one line, but the line can break between pieces.
    const pieces = ["WACC " + discountRate];
    if (midYear) {
      pieces.push("mid-year");
    }
    pieces.push(terminalInline);
    pieces.forEach(function (text, i) {
      const piece = document.createElement("span");
      piece.textContent = text;
      rates.append(i === 0 ? "" : " · ", piece);
    });

    const header = document.createElement("th");
    header.scope = "row";
    header.append(name, rates);

    // The discount rate, with "mid-year" under it when that's used.
    const discountCell = comparisonCell(discountRate, "comparison-rate");
    if (midYear) {
      const detail = document.createElement("span");
      detail.className = "comparison-detail";
      detail.textContent = "mid-year";
      discountCell.append(detail);
    }

    const row = document.createElement("tr");
    row.classList.toggle("is-current", isCurrent);
    row.append(
      header,
      discountCell,
      comparisonCell(terminal, "comparison-rate"),
      comparisonCell(result.ok ? formatAmount(result.enterpriseValue, scenario.currency, 0) : dash),
      comparisonCell(result.ok ? formatAmount(result.equityValue, scenario.currency, 0) : dash),
      comparisonCell(result.ok ? DcfConversions.formatPerShare(result.valuePerShare, scenario.currency) : dash)
    );
    return row;
  }

  function fillComparisonTable(scenarios) {
    comparisonRows.replaceChildren(...scenarios.map(comparisonRow));
    comparisonContent.hidden = scenarios.length === 0;
    comparisonEmpty.hidden = scenarios.length > 0;
  }

  // Redraws everything that depends on the saved scenarios.
  function renderScenarios() {
    const scenarios = store.list();

    // If the loaded scenario has gone (say, deleted in another tab), keep the
    // boxes as they are and call them unsaved.
    const stillSaved = scenarios.some(function (scenario) {
      return loaded.kind === "saved" && sameName(scenario.name, loaded.name);
    });
    if (loaded.kind === "saved" && !stillSaved) {
      loaded = { kind: "none" };
      baseline = currentContents();
    }

    fillScenarioSelect(scenarios);
    fillComparisonTable(scenarios);
    document.getElementById("scenario-backup").disabled = scenarios.length === 0;
    document.getElementById("scenario-restore").disabled = !store.isAvailable();
    updateScenarioControls();

    // The store's note if saved data was unreadable and had to be set aside.
    const problem = store.problem();
    document.getElementById("scenario-problem").hidden = !problem;
    setText("scenario-problem", problem || "");
  }

  // ----- The questions asked on the page: name, delete, discard -----

  // Hides any open question and forgets an unanswered "switch?".
  function closePrompts() {
    nameForm.hidden = true;
    deleteConfirm.hidden = true;
    switchConfirm.hidden = true;
    pendingSwitch = null;
    scenarioSelect.value = selectValue(loaded);
  }

  function openPrompt(prompt, opener, focusTarget) {
    closePrompts();
    clearScenarioMessage();
    prompt.hidden = false;
    promptOpener = opener;
    focusTarget.focus(); // also scrolls the question into view
  }

  // Puts the keyboard back on the control that opened the question, if it's still usable.
  function returnFocus() {
    const usable = promptOpener && promptOpener.isConnected && !promptOpener.disabled;
    (usable ? promptOpener : scenarioSelect).focus();
  }

  function cancelPrompt() {
    closePrompts();
    returnFocus();
  }

  // Tidies up after a save, update, rename or delete that worked.
  function finishAction(message, recalculate) {
    closePrompts();
    if (recalculate) {
      runValuation(); // so the results on screen match what was just saved
    }
    renderScenarios();
    showScenarioMessage([message], false);
    returnFocus();
  }

  // ----- Loading and switching -----

  function loadScenario(target) {
    let contents = example;
    if (target.kind === "saved") {
      const scenario = store.get(target.name);
      if (!scenario) {
        closePrompts();
        renderScenarios();
        showScenarioMessage(["There's no saved scenario called \"" + target.name + "\"."], true);
        return;
      }
      contents = scenario;
      target = { kind: "saved", name: scenario.name };
    }

    closePrompts();
    clearScenarioMessage();
    fillForm(contents);
    loaded = target;
    baseline = currentContents();
    runValuation();
    renderScenarios();
  }

  // Loads `target`, but asks first if that would throw away unsaved changes.
  function requestSwitch(target, opener) {
    if (!hasUnsavedChanges()) {
      loadScenario(target);
      return;
    }

    let summary = "The inputs on screen aren't saved.";
    if (loaded.kind === "saved") {
      summary = "You have unsaved changes to \"" + loaded.name + "\".";
    } else if (loaded.kind === "example") {
      summary = "You have unsaved changes to the example.";
    }
    setText("scenario-switch-text", summary);
    openPrompt(switchConfirm, opener, document.getElementById("scenario-switch-keep"));
    pendingSwitch = target;
    scenarioSelect.value = selectValue(target); // may not match any choice; then nothing shows as picked
  }

  // ----- Save as new, update, rename, delete -----

  function saveAsNew(typedName) {
    const contents = currentContents();
    const result = store.saveNew(typedName, contents.inputs, contents.currency);
    if (!result.ok) {
      showScenarioMessage(result.errors, true);
      return;
    }
    loaded = { kind: "saved", name: store.get(typedName).name };
    baseline = contents;
    finishAction("Saved \"" + loaded.name + "\".", true);
  }

  function renameLoaded(typedName) {
    const result = store.rename(loaded.name, typedName);
    if (!result.ok) {
      showScenarioMessage(result.errors, true);
      return;
    }
    loaded = { kind: "saved", name: store.get(typedName).name };
    finishAction("Renamed to \"" + loaded.name + "\".", false);
  }

  function updateLoaded() {
    closePrompts();
    const contents = currentContents();
    const result = store.update(loaded.name, contents.inputs, contents.currency);
    if (!result.ok) {
      renderScenarios();
      showScenarioMessage(result.errors, true);
      return;
    }
    baseline = contents;
    promptOpener = updateButton;
    finishAction("Updated \"" + loaded.name + "\".", true);
  }

  function deleteLoaded() {
    const name = loaded.name;
    const result = store.remove(name);
    if (!result.ok) {
      closePrompts();
      renderScenarios();
      showScenarioMessage(result.errors, true);
      return;
    }
    // The boxes stay as they are; they just no longer belong to a saved scenario.
    loaded = { kind: "none" };
    baseline = currentContents();
    finishAction("Deleted \"" + name + "\".", false);
  }

  function openNameForm(mode, opener) {
    nameFormMode = mode;
    const renaming = mode === "rename";
    setText("scenario-name-label", renaming ? "New name for \"" + loaded.name + "\"" : "Name for the new scenario");
    setText("scenario-name-submit", renaming ? "Rename" : "Save");
    nameInput.value = renaming ? loaded.name : "";
    openPrompt(nameForm, opener, nameInput);
    nameInput.select();
  }

  // ----- Scenario events -----

  scenarioSelect.addEventListener("change", function () {
    const target = targetFromSelect();
    if (isLoaded(target)) {
      closePrompts(); // picked the loaded one again: nothing to switch to
      return;
    }
    requestSwitch(target, scenarioSelect);
  });

  saveNewButton.addEventListener("click", function () {
    openNameForm("new", saveNewButton);
  });

  renameButton.addEventListener("click", function () {
    openNameForm("rename", renameButton);
  });

  updateButton.addEventListener("click", updateLoaded);

  deleteButton.addEventListener("click", function () {
    setText("scenario-delete-text", "Delete \"" + loaded.name + "\"? This can't be undone.");
    openPrompt(deleteConfirm, deleteButton, document.getElementById("scenario-delete-cancel"));
  });

  nameForm.addEventListener("submit", function (event) {
    event.preventDefault(); // stop the browser from reloading the page
    if (nameFormMode === "rename") {
      renameLoaded(nameInput.value);
    } else {
      saveAsNew(nameInput.value);
    }
  });

  // Typing a different name clears the message about the last one.
  nameInput.addEventListener("input", clearScenarioMessage);

  document.getElementById("scenario-delete-yes").addEventListener("click", deleteLoaded);

  document.getElementById("scenario-switch-discard").addEventListener("click", function () {
    loadScenario(pendingSwitch);
    scenarioSelect.focus();
  });

  ["scenario-name-cancel", "scenario-delete-cancel", "scenario-switch-keep"].forEach(function (id) {
    document.getElementById(id).addEventListener("click", cancelPrompt);
  });

  // Escape closes whichever question is open.
  scenarioBar.addEventListener("keydown", function (event) {
    const promptIsOpen = !nameForm.hidden || !deleteConfirm.hidden || !switchConfirm.hidden;
    if (event.key === "Escape" && promptIsOpen) {
      cancelPrompt();
    }
  });

  // "Compare scenarios": jump down to the comparison table in the results.
  document.getElementById("scenario-compare-link").addEventListener("click", function (event) {
    event.preventDefault();
    if (resultsBody.hidden) {
      showScenarioMessage(["Fix the inputs shown in the results first. The comparison appears with the results."], true);
      return;
    }
    const heading = document.getElementById("comparison-title");
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    heading.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
    heading.focus({ preventScroll: true }); // so keyboard and screen-reader users land there too
  });

  // If scenarios change in another tab of this page, catch up.
  window.addEventListener("storage", renderScenarios);

  if (!store.isAvailable()) {
    setText("scenario-note", UNAVAILABLE_NOTE);
    setText("comparison-empty", "Saving scenarios isn't available in this browser, so there are none to compare.");
  }

  // ---------- Exports: Excel, printing and scenario backups ----------
  //
  // The files themselves are built by exports.js; this section only gathers
  // what goes in them and hands the result to the browser.

  const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

  // What a file calls the inputs on screen, e.g. "Base case", or
  // "Base case (edited)" once the boxes no longer match what was saved.
  function scenarioLabel() {
    const edited = hasUnsavedChanges();
    if (loaded.kind === "saved") {
      return loaded.name + (edited ? " (edited)" : "");
    }
    if (loaded.kind === "example") {
      return "Example Industrials plc" + (edited ? " (edited)" : " (built-in)");
    }
    return null; // shown as "Unsaved inputs"
  }

  // Hands a file to the browser, which saves it (usually into Downloads).
  function downloadFile(contents, fileName, type) {
    const url = URL.createObjectURL(new Blob([contents], { type: type }));
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    link.hidden = true;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(function () {
      URL.revokeObjectURL(url); // tidy up once the browser has taken the file
    }, 10000);
  }

  // If the boxes have changed since the last Calculate, recalculate first, so
  // a file can never show out-of-date numbers. True if there's a valuation to export.
  function bringResultsUpToDate() {
    if (resultsPanel.classList.contains("is-stale")) {
      runValuation();
    }
    return shown !== null;
  }

  excelButton.addEventListener("click", function () {
    if (!bringResultsUpToDate()) {
      return; // the error box already explains what to fix
    }
    const contents = currentContents();
    const workbook = DcfExports.buildValuationWorkbook(contents.inputs, contents.currency, {
      scenarioName: scenarioLabel(),
      savedScenarios: store.list(),
    });
    if (workbook.ok) {
      downloadFile(workbook.bytes, workbook.fileName, XLSX_TYPE);
      status.textContent = "Downloaded " + workbook.fileName + ".";
    }
  });

  // The assumptions table and heading that only appear on paper, from the
  // inputs behind the results on screen.
  function fillPrintSheet() {
    if (!shown) {
      return;
    }
    const inputs = shown.inputs;
    const result = shown.result;
    const today = new Date().toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
    setText("print-heading", (scenarioLabel() || "Unsaved inputs") + " · printed " + today);

    const terminal = result.terminalMethod === EXIT_MULTIPLE
      ? ["Terminal value", "Exit multiple: " + multiple(inputs.exitMultiple) + " year-5 free cash flow"]
      : ["Terminal value", "Growing perpetuity: " + percent(inputs.terminalGrowthRate) + " growth"];
    const lines = [
      ["Current revenue", formatAmount(inputs.currentRevenue, symbol(), 1) + "m"],
      ["Revenue growth, years 1–5", inputs.revenueGrowthRates.map(percent).join("  ·  ")],
      ["Free cash flow margin, years 1–5", result.fcfMargins.map(percent).join("  ·  ")],
      ["Discount rate (WACC)", percent(inputs.discountRate)],
      ["Cash flow timing", result.midYear ? "Mid-year" : "End of year"],
      terminal,
      ["Net debt", formatAmount(inputs.netDebt, symbol(), 1) + "m"],
      ["Shares outstanding", millions(inputs.sharesOutstanding)],
    ];
    document.getElementById("print-assumptions").replaceChildren(...lines.map(function (line) {
      const label = document.createElement("th");
      label.scope = "row";
      label.textContent = line[0];
      const value = document.createElement("td");
      value.textContent = line[1];
      const row = document.createElement("tr");
      row.append(label, value);
      return row;
    }));
  }

  printButton.addEventListener("click", function () {
    if (bringResultsUpToDate()) {
      window.print(); // the print layout in styles.css takes over from here
    }
  });

  // Printing from the browser's own menu (or Cmd+P) gets the same sheet.
  window.addEventListener("beforeprint", fillPrintSheet);

  document.getElementById("scenario-backup").addEventListener("click", function () {
    closePrompts();
    const scenarios = store.list();
    const backup = DcfExports.buildScenarioBackup(scenarios);
    downloadFile(backup.text, backup.fileName, "application/json");
    showScenarioMessage([
      "Backed up " + scenarios.length + " scenario" + (scenarios.length === 1 ? "" : "s") +
        " to " + backup.fileName + ". Keep it somewhere safe.",
    ], false);
  });

  // Restore: open the file picker, then read the chosen file.
  const restoreFile = document.getElementById("scenario-restore-file");

  document.getElementById("scenario-restore").addEventListener("click", function () {
    closePrompts();
    clearScenarioMessage();
    restoreFile.value = ""; // so choosing the same file again still counts as a change
    restoreFile.click();
  });

  restoreFile.addEventListener("change", function () {
    const file = restoreFile.files[0];
    if (!file) {
      return; // the picker was cancelled
    }
    file.text().then(function (text) {
      const result = DcfExports.restoreScenarioBackup(store, text);
      renderScenarios();
      showScenarioMessage(result.ok ? [result.message] : result.errors, !result.ok);
    }).catch(function () {
      showScenarioMessage(["That file couldn't be read. Choose a scenario backup file (.json)."], true);
    });
  });

  // ---------- Events ----------

  form.addEventListener("submit", function (event) {
    event.preventDefault(); // stop the browser from reloading the page
    runValuation();
    scrollToResultsOnPhone();
  });

  // Typing in any box makes the results out of date. Changing currency doesn't.
  // Either one can mean the loaded scenario now has unsaved changes.
  form.addEventListener("input", function (event) {
    if (event.target !== currencySelect) {
      setStale(true);
    }
    clearScenarioMessage();
    updateScenarioControls();
  });

  // Choosing a terminal value method swaps which of its two boxes is shown.
  // (Like typing, it also makes the results out of date: see "input" above.)
  form.elements.terminalMethod.forEach(function (button) {
    button.addEventListener("change", showMethodBox);
  });

  // Currency changes the symbol only, so redraw what's on screen with the new one.
  currencySelect.addEventListener("change", function () {
    updateCurrencyLabels();
    if (shown) {
      showResults(shown.result, shown.inputs);
    }
    updateScenarioControls();
  });

  // Puts every box (and the currency) back to what's written in index.html.
  resetButton.addEventListener("click", function () {
    loadScenario({ kind: "example" });
  });

  // Redraw the bar chart whenever its width changes, e.g. when a phone is rotated.
  new ResizeObserver(function () {
    if (shown) {
      drawCashFlowChart(shown.result);
    }
  }).observe(cashFlowChart);

  // On a touchscreen, tapping anywhere outside the bars closes the tooltip.
  document.addEventListener("pointerdown", function (event) {
    if (!(event.target instanceof Element && event.target.closest(".chart-hit"))) {
      hideCashFlowTooltip();
    }
  });

  // Show the example company's valuation, and any saved scenarios, as soon as the page opens.
  updateCurrencyLabels();
  runValuation();
  renderScenarios();
})();
