// The page script. It connects the form to the engine and draws the results.
//
// When "Calculate valuation" is pressed it:
//   1. reads the text in every box,
//   2. converts it into the numbers the engine expects (conversions.js),
//   3. runs the valuation (dcf-engine.js),
//   4. fills in the headline, tables and charts, or shows the engine's
//      messages if something is wrong.
//
// No valuation maths happens here. This file only reads from and draws on the page.

(function () {
  "use strict";

  const YEARS = 5;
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

  const formatAmount = DcfConversions.formatAmount;
  const formatPercent = DcfConversions.formatPercent;

  // The valuation currently on screen, kept so that switching currency or
  // resizing the window can redraw it. Empty (null) while an error is showing.
  let shown = null;

  // ---------- Reading the form ----------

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

  function fillHeadline(result, inputs) {
    setText("headline-value", perShare(result.valuePerShare));
    setText(
      "headline-context",
      "At " + withArticle(percent(inputs.discountRate)) + " discount rate and " +
        percent(inputs.terminalGrowthRate) + " terminal growth."
    );
  }

  function fillForecastTable(result) {
    for (let i = 0; i < YEARS; i++) {
      const cells = forecastRows.rows[i].cells; // cell 0 is the year number
      cells[1].textContent = money(result.revenues[i]);
      cells[2].textContent = money(result.freeCashFlows[i]);
      cells[3].textContent = factor(result.discountFactors[i]);
      cells[4].textContent = money(result.presentValues[i]);
    }
  }

  function fillValueTable(result, inputs) {
    setText("value-pv-forecast", money(sum(result.presentValues)));
    setText("value-terminal", money(result.terminalValue));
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
  // with the base case (your inputs) in the centre.
  function fillSensitivityTable(inputs) {
    const table = DcfEngine.sensitivityTable(inputs);
    const centre = 2;
    setText("sensitivity-unit", "(" + symbol() + ")");

    const growthDecimals = rateDecimals(table.terminalGrowthRates);
    const growthHeaders = document.getElementById("sensitivity-growth-rates").cells;
    table.terminalGrowthRates.forEach(function (rate, column) {
      growthHeaders[column].textContent = formatPercent(rate, growthDecimals);
      growthHeaders[column].classList.toggle("is-base", column === centre);
    });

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

  // ---------- Showing results or messages ----------

  function showResults(result, inputs) {
    shown = { result: result, inputs: inputs };
    errorBox.hidden = true;
    resultsBody.hidden = false; // before drawing, so the chart can measure its width

    fillHeadline(result, inputs);
    fillForecastTable(result);
    fillValueTable(result, inputs);
    fillSensitivityTable(inputs);
    drawCashFlowChart(result);
    drawValueSplit(result);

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

  // ---------- Events ----------

  form.addEventListener("submit", function (event) {
    event.preventDefault(); // stop the browser from reloading the page
    runValuation();
    scrollToResultsOnPhone();
  });

  // Typing in any box makes the results out of date. Changing currency doesn't.
  form.addEventListener("input", function (event) {
    if (event.target !== currencySelect) {
      setStale(true);
    }
  });

  // Currency changes the symbol only, so redraw what's on screen with the new one.
  currencySelect.addEventListener("change", function () {
    updateCurrencyLabels();
    if (shown) {
      showResults(shown.result, shown.inputs);
    }
  });

  resetButton.addEventListener("click", function () {
    form.reset(); // puts every box (and the currency) back to what's written in index.html
    updateCurrencyLabels();
    runValuation();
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

  // Show the example company's valuation as soon as the page opens.
  updateCurrencyLabels();
  runValuation();
})();
