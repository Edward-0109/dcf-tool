// Exports: getting work out of the tool, and scenario backups back in.
//
//   - buildValuationWorkbook: the valuation on screen as an Excel (.xlsx) file.
//   - buildScenarioBackup:   every saved scenario in one backup file.
//   - readScenarioBackup:    checks a backup file and returns its scenarios.
//   - restoreScenarioBackup: adds a backup's scenarios to a scenario store.
//
// This file only builds and reads file contents. It has no buttons and never
// touches the page; stage 5b connects it. All valuation figures come from the
// engine, and restored scenarios go through the store's own checks.
//
// Works in two places without changes: require() in Node, a <script> tag in a
// page (after dcf-engine.js, conversions.js and xlsx-writer.js).

(function () {
  "use strict";

  const IN_NODE = typeof module !== "undefined" && module.exports;
  const DcfEngine = IN_NODE ? require("./dcf-engine.js") : globalThis.DcfEngine;
  const DcfConversions = IN_NODE ? require("./conversions.js") : globalThis.DcfConversions;
  const DcfXlsx = IN_NODE ? require("./xlsx-writer.js") : globalThis.DcfXlsx;
  if (!DcfEngine || !DcfConversions || !DcfXlsx) {
    throw new Error("Load dcf-engine.js, conversions.js and xlsx-writer.js before exports.js.");
  }

  const YEARS = 5;
  const BACKUP_APP = "dcf-tool";
  const BACKUP_KIND = "scenario-backup";
  const BACKUP_VERSION = 1;
  const MAX_BACKUP_CHARACTERS = 1000000; // about 1 MB: far more than any real set of scenarios

  // ---------- Small helpers ----------

  // 2026-12-12, using the computer's own clock and time zone.
  function isoDate(date) {
    const pad = function (n) {
      return String(n).padStart(2, "0");
    };
    return date.getFullYear() + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate());
  }

  // A name made safe for a file name: "Upside: 10% growth" -> "Upside-10-growth".
  // Anything in brackets is dropped, e.g. "(built-in)".
  function fileSafe(name) {
    const cleaned = String(name || "")
      .replace(/\([^)]*\)/g, " ")
      .replace(/[^A-Za-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40)
      .replace(/-+$/, "");
    return cleaned || "valuation";
  }

  function sum(values) {
    return values.reduce(function (total, value) {
      return total + value;
    }, 0);
  }

  // ---------- How the workbook looks ----------
  // Colours and number formats in one place, like the variables in styles.css.

  const COLOR = {
    input: "0000FF",      // blue: numbers someone typed in (the banking convention)
    text: "000000",       // black: figures worked out by formulas
    muted: "7F7F7F",      // grey: notes, memo lines and unreliable figures
    error: "A11D1D",      // red: the check line, if an edit in Excel makes the inputs impossible
    header: "1D4F91",     // section heading bars (the tool's accent blue)
    headerText: "FFFFFF", // text on those bars
    highlight: "E8EFF8",  // pale blue: the base case and the scenario on screen
  };

  const FORMAT = {
    millions: "#,##0.0_);(#,##0.0)",  // 2,603.7 and (350.0) for negatives
    factor: "0.0000",                 // 0.9174
    years: "0.0",                     // 4.5
    percent1: "0.0%_);(0.0%)",        // 9.0%
    percent2: "0.00%_);(0.00%)",      // 2.25%
    multiple: "0.0\"×\"_);(0.0\"×\")", // 14.5×
  };

  const EXIT_MULTIPLE = "exitMultiple"; // the engine's name for the exit-multiple method
  const EXIT_MULTIPLE_LABEL = "Exit multiple (× year-5 FCF)";

  const LAST_COLUMN = 6; // the DCF sheet runs from column A to column G

  // "$" -> "$"#,##0.00_);("$"#,##0.00), so value per share shows as $18.78.
  function perShareFormat(symbol) {
    const sign = "\"" + symbol + "\"";
    return sign + "#,##0.00_);(" + sign + "#,##0.00)";
  }

  // 1 decimal place for a percentage (9.0%), or 2 if the rate needs it (2.25%).
  function percentFormat(rate) {
    const tenthsOfAPercent = rate * 1000;
    return Math.abs(tenthsOfAPercent - Math.round(tenthsOfAPercent)) > 1e-6 ? FORMAT.percent2 : FORMAT.percent1;
  }

  // 12 December 2026
  function longDate(date) {
    const months = ["January", "February", "March", "April", "May", "June", "July",
      "August", "September", "October", "November", "December"];
    return date.getDate() + " " + months[date.getMonth()] + " " + date.getFullYear();
  }

  // ---------- Cells ----------

  function text(value, style) {
    return { value: value, style: style || null };
  }

  // Long text that may run across the empty cells to its right.
  function spill(value, style) {
    return { value: value, style: style || null, spill: true };
  }

  function input(value, numFmt) {
    return { value: value, style: { color: COLOR.input, numFmt: numFmt } };
  }

  // A choice made in the inputs, such as "Mid-year": blue like typed numbers.
  // It may run into the empty cells on its right, so it doesn't widen the year columns.
  function choice(value) {
    return spill(value, { color: COLOR.input });
  }

  function figure(value, numFmt, extra) {
    return { value: value, style: Object.assign({ numFmt: numFmt }, extra) };
  }

  // A shaded heading bar across the whole width of the sheet.
  function sectionBar(title, width) {
    const style = { bold: true, color: COLOR.headerText, fill: COLOR.header };
    const cells = [spill(title, style)];
    for (let c = 1; c <= width; c++) {
      cells.push({ style: style });
    }
    return cells;
  }

  function titleBlock(title, subtitle, note) {
    return [
      [text(title, { bold: true, size: 14 })],
      [spill(subtitle, { bold: true })],
      [spill(note, { italic: true, color: COLOR.muted })],
      [],
    ];
  }

  // ---------- The DCF sheet ----------
  //
  // Every figure the tool works out is an Excel formula, so changing an input
  // in Excel updates everything that depends on it. Each formula also carries
  // the engine's own answer, which previews show before anything recalculates.
  //
  // Formulas refer to cells by position, so the sheet is built top to bottom and
  // each row's number is noted as it's added. "$" fixes a column or row, so the
  // reference stays put when Excel shifts a formula (in conditional formatting).
  //
  // The two choices (cash flow timing and terminal value method) are fixed for
  // each download: to change one, change it on the page and download again.

  const LETTERS = "ABCDEFG";
  const YEAR_COLUMN = 1; // year 1 is in column B, year 5 in column F

  function at(column, row) {
    return LETTERS[column] + row; // B12
  }

  function fixed(column, row) {
    return "$" + LETTERS[column] + "$" + row; // $B$12
  }

  // Text inside a formula: "Mid-year", with any " doubled as Excel requires.
  function quoted(value) {
    return "\"" + String(value).replace(/"/g, "\"\"") + "\"";
  }

  // A worked-out cell: its formula, and the engine's answer to it.
  function calculated(formula, value, numFmt, extra) {
    return { formula: formula, value: value, style: Object.assign({ numFmt: numFmt }, extra) };
  }

  // A label that changes with the inputs, such as "Less: net debt" / "Add: net cash".
  function calculatedLabel(formula, value, style) {
    return { formula: formula, value: value, style: style };
  }

  // Rounds like the engine's sensitivity table does, to 10 decimal places.
  function round10(value) {
    return Math.round(value * 1e10) / 1e10;
  }

  // Empty while the assumptions can be valued; otherwise says, in red, what to
  // fix, as the page would. The page has already checked the downloaded
  // inputs, so this only speaks up after an edit in Excel.
  function checkCell(cell, exit) {
    const checks = [[cell.discountRate + "<=-1", "Check: the discount rate must be above −100%."]];
    if (exit) {
      checks.push([cell.exitMultiple + "<=0", "Check: the exit multiple must be above zero."]);
    } else {
      checks.push([
        cell.terminalGrowthRate + ">=" + cell.discountRate,
        "Check: the terminal growth rate must be lower than the discount rate.",
      ]);
    }
    checks.push([cell.sharesOutstanding + "<=0", "Check: shares outstanding must be above zero."]);
    const formula = checks.reduceRight(function (otherwise, check) {
      return "IF(" + check[0] + "," + quoted(check[1]) + "," + otherwise + ")";
    }, "\"\"");
    return { formula: formula, value: "", style: { bold: true, color: COLOR.error }, spill: true };
  }

  // The whole DCF sheet: { rows, conditionalFormats }.
  function dcfSheet(inputs, result, currency, heading, units) {
    const exit = result.terminalMethod === EXIT_MULTIPLE;
    const rows = titleBlock("DCF valuation", heading, units);
    function add(row) {
      rows.push(row);
      return rows.length; // the row's number in Excel
    }
    function next() {
      return rows.length + 1;
    }
    function line(label, cells) {
      return [text(label, { indent: 1 })].concat(cells);
    }
    function eachYear(makeCell) {
      const cells = [];
      for (let i = 0; i < YEARS; i++) {
        cells.push(makeCell(i, YEAR_COLUMN + i));
      }
      return cells;
    }

    // ----- Assumptions: typed in, so plain blue numbers -----
    // One margin for every year is listed here; five yearly margins go in the
    // forecast instead. Only the terminal value input the method uses is shown.
    const cell = {}; // where each input is, such as cell.discountRate = "$B$9"
    add(sectionBar("Assumptions", LAST_COLUMN));
    function numberRow(key, label, numFmt) {
      cell[key] = fixed(1, add(line(label, [input(inputs[key], numFmt)])));
    }
    function choiceRow(key, label, value) {
      cell[key] = fixed(1, add(line(label, [choice(value)])));
    }
    numberRow("currentRevenue", "Current revenue", FORMAT.millions);
    if (inputs.fcfMargins === undefined) {
      numberRow("fcfMargin", "Free cash flow margin", percentFormat(inputs.fcfMargin));
    }
    numberRow("discountRate", "Discount rate (WACC)", percentFormat(inputs.discountRate));
    choiceRow("timing", "Cash flow timing", result.midYear ? "Mid-year" : "End of year");
    choiceRow("method", "Terminal value method", exit ? "Exit multiple" : "Growing perpetuity");
    if (exit) {
      numberRow("exitMultiple", EXIT_MULTIPLE_LABEL, FORMAT.multiple);
    } else {
      numberRow("terminalGrowthRate", "Terminal growth rate", percentFormat(inputs.terminalGrowthRate));
    }
    numberRow("netDebt", "Net debt", FORMAT.millions);
    numberRow("sharesOutstanding", "Shares outstanding (millions)", FORMAT.millions);
    add([checkCell(cell, exit)]);
    add([]);

    // ----- Five-year forecast: years run across the top, as in an analyst's model -----
    add(sectionBar("Five-year forecast", LAST_COLUMN));
    add([text("", { borderBottom: "thin" })].concat(eachYear(function (i) {
      return text("Year " + (i + 1), { bold: true, align: "right", borderBottom: "thin" });
    })));
    const r = cell.discountRate;

    const growthRow = add(line("Revenue growth", eachYear(function (i) {
      return input(inputs.revenueGrowthRates[i], percentFormat(inputs.revenueGrowthRates[i]));
    })));
    // Each year's revenue is the year before's, grown by that year's rate.
    const revenueRow = next();
    add(line("Revenue", eachYear(function (i, column) {
      const before = i === 0 ? cell.currentRevenue : at(column - 1, revenueRow);
      return calculated(before + "*(1+" + at(column, growthRow) + ")", result.revenues[i], FORMAT.millions);
    })));
    let marginOf = function () {
      return cell.fcfMargin;
    };
    if (inputs.fcfMargins !== undefined) {
      const marginRow = add(line("Free cash flow margin", eachYear(function (i) {
        return input(inputs.fcfMargins[i], percentFormat(inputs.fcfMargins[i]));
      })));
      marginOf = function (column) {
        return at(column, marginRow);
      };
    }
    const fcfRow = add(line("Free cash flow", eachYear(function (i, column) {
      return calculated(at(column, revenueRow) + "*" + marginOf(column), result.freeCashFlows[i], FORMAT.millions);
    })));
    // 1 to 5 at the end of each year; 0.5 to 4.5 with mid-year discounting.
    const periodRow = next();
    add(line("Discount period (years)", eachYear(function (i, column) {
      const formula = i === 0
        ? "IF(" + cell.timing + "=" + quoted("Mid-year") + ",0.5,1)"
        : at(column - 1, periodRow) + "+1";
      return calculated(formula, result.discountYears[i], FORMAT.years);
    })));
    const factorRow = add(line("Discount factor", eachYear(function (i, column) {
      return calculated("1/(1+" + r + ")^" + at(column, periodRow), result.discountFactors[i], FORMAT.factor);
    })));
    const pvRow = add(line("Present value of free cash flow", eachYear(function (i, column) {
      return calculated(at(column, fcfRow) + "*" + at(column, factorRow), result.presentValues[i], FORMAT.millions, { bold: true });
    })));
    add([]);

    // ----- Valuation: laid out to add down; net debt is negative, net cash positive -----
    const lastFcf = fixed(YEAR_COLUMN + YEARS - 1, fcfRow);       // year-5 free cash flow
    const lastPeriod = fixed(YEAR_COLUMN + YEARS - 1, periodRow); // 5, or 4.5 mid-year
    const g = cell.terminalGrowthRate;
    const m = cell.exitMultiple;

    // Row numbers first: present value of terminal value refers down to the
    // terminal value, in the memo lines underneath.
    const start = next();
    const row = {
      pvYears: start + 1, pvTerminal: start + 2, enterprise: start + 3, netDebt: start + 4,
      equity: start + 5, shares: start + 6, perShare: start + 7, terminal: start + 9,
    };
    const total = { bold: true, borderTop: "thin" };
    const memo = { italic: true, color: COLOR.muted };
    const memoLabel = Object.assign({ indent: 1 }, memo);
    const enterprise = result.enterpriseValue;

    // A growing perpetuity is valued at the last discount period (year 4.5 with
    // mid-year discounting); a sale at an exit multiple always at year 5.
    const terminalYear = exit ? String(YEARS) : lastPeriod;
    const terminalLabel = result.terminalDiscountYear === YEARS
      ? "Terminal value at end of year " + YEARS
      : "Terminal value at year " + result.terminalDiscountYear;
    const terminalLabelCell = exit
      ? text(terminalLabel, memoLabel)
      : calculatedLabel(
        "IF(" + lastPeriod + "=" + YEARS + "," + quoted("Terminal value at end of year " + YEARS) + "," +
          quoted("Terminal value at year ") + "&" + lastPeriod + ")",
        terminalLabel, memoLabel
      );
    const terminalCell = exit
      ? calculated(lastFcf + "*" + m, result.terminalValue, FORMAT.millions, memo)
      : calculated(lastFcf + "*(1+" + g + ")/(" + r + "-" + g + ")", result.terminalValue, FORMAT.millions, memo);
    // The other method's equivalent, as a cross-check. "Head start": a growing
    // perpetuity valued half a year before a year-5 sale, with mid-year discounting.
    const headStart = "(1+" + r + ")^(" + YEARS + "-" + lastPeriod + ")";
    const crossCheck = exit
      ? [
        text("Implied terminal growth rate", memoLabel),
        calculated(
          "(" + m + "/" + headStart + "*" + r + "-1)/(" + m + "/" + headStart + "+1)",
          result.impliedTerminalGrowthRate, FORMAT.percent2, memo
        ),
      ]
      : [
        text("Implied exit multiple (× year-5 FCF)", memoLabel),
        calculated("(1+" + g + ")/(" + r + "-" + g + ")*" + headStart, result.impliedExitMultiple, FORMAT.multiple, memo),
      ];

    add(sectionBar("Valuation", LAST_COLUMN));
    add([
      text("Present value of years 1-5", { indent: 1 }),
      calculated("SUM(" + at(YEAR_COLUMN, pvRow) + ":" + at(YEAR_COLUMN + YEARS - 1, pvRow) + ")",
        sum(result.presentValues), FORMAT.millions),
    ]);
    add([
      text("Present value of terminal value", { indent: 1 }),
      calculated("B" + row.terminal + "/(1+" + r + ")^" + terminalYear, result.presentValueOfTerminalValue, FORMAT.millions),
    ]);
    add([text("Enterprise value", total),
      calculated("B" + row.pvYears + "+B" + row.pvTerminal, enterprise, FORMAT.millions, total)]);
    add([
      calculatedLabel(
        "IF(" + cell.netDebt + "<0," + quoted("Add: net cash") + "," + quoted("Less: net debt") + ")",
        inputs.netDebt < 0 ? "Add: net cash" : "Less: net debt", { indent: 1 }
      ),
      calculated("-" + cell.netDebt, -inputs.netDebt, FORMAT.millions),
    ]);
    add([text("Equity value", total),
      calculated("B" + row.enterprise + "+B" + row.netDebt, result.equityValue, FORMAT.millions, total)]);
    add([text("Shares outstanding (millions)", { indent: 1 }),
      calculated(cell.sharesOutstanding, inputs.sharesOutstanding, FORMAT.millions)]);
    const perShareStyle = { bold: true, borderTop: "thin", borderBottom: "double" };
    add([text("Value per share", perShareStyle),
      calculated("B" + row.equity + "/B" + row.shares, result.valuePerShare, perShareFormat(currency), perShareStyle)]);
    add([]);
    add([terminalLabelCell, terminalCell]);
    add([
      text("Terminal value as % of enterprise value", memoLabel),
      calculated(
        "IF(B" + row.enterprise + ">0,B" + row.pvTerminal + "/B" + row.enterprise + "," + quoted("n.m.") + ")",
        enterprise > 0 ? result.presentValueOfTerminalValue / enterprise : "n.m.", FORMAT.percent1,
        Object.assign({ align: "right" }, memo)
      ),
    ]);
    add(crossCheck);
    add([]);

    // ----- Sensitivity: value per share for each pair of discount rate (rows)
    // and terminal growth rate or exit multiple (columns) -----
    const table = DcfEngine.sensitivityTable(inputs);
    const columns = exit ? table.exitMultiples : table.terminalGrowthRates;
    const centre = 2;
    const perShare = perShareFormat(currency);
    // The steps between rows and columns, as the engine used them.
    const rateStep = round10(table.discountRates[3] - table.discountRates[2]);
    const columnStep = round10(columns[3] - columns[2]);
    // The centre is your input; the others step away from it.
    function stepFrom(base, steps, step) {
      if (steps === 0) {
        return base;
      }
      return "ROUND(" + base + (steps < 0 ? "-" : "+") + String(round10(Math.abs(steps * step))) + ",10)";
    }

    add(sectionBar("Sensitivity: value per share", LAST_COLUMN));
    add([text(""), spill(exit ? EXIT_MULTIPLE_LABEL : "Terminal growth rate", { italic: true, color: COLOR.muted })]);
    const headerRow = add([text("Discount rate (WACC)", { bold: true, borderBottom: "thin" })].concat(
      columns.map(function (value, c) {
        return calculated(stepFrom(exit ? m : g, c - centre, columnStep), value,
          exit ? FORMAT.multiple : percentFormat(value),
          { bold: true, align: "right", borderBottom: "thin", fill: c === centre ? COLOR.highlight : undefined });
      })
    ));
    const firstGridRow = next();
    table.grid.forEach(function (cells, rowIndex) {
      const gridRow = firstGridRow + rowIndex;
      const rate = "$A" + gridRow;
      const discountRate = table.discountRates[rowIndex];
      const gridLine = [calculated(stepFrom(r, rowIndex - centre, rateStep), discountRate, percentFormat(discountRate), {
        bold: true, align: "left", indent: 1, fill: rowIndex === centre ? COLOR.highlight : undefined,
      })];
      cells.forEach(function (gridCell, c) {
        const column = LETTERS[YEAR_COLUMN + c] + "$" + headerRow;
        // The whole valuation again, with this row's rate and this column's growth or multiple.
        let presentValues = "";
        for (let year = 0; year < YEARS; year++) {
          presentValues += (year === 0 ? "" : "+") + fixed(YEAR_COLUMN + year, fcfRow) + "/(1+" + rate + ")^" +
            fixed(YEAR_COLUMN + year, periodRow);
        }
        const terminal = exit
          ? lastFcf + "*" + column + "/(1+" + rate + ")^" + YEARS
          : lastFcf + "*(1+" + column + ")/(" + rate + "-" + column + ")/(1+" + rate + ")^" + lastPeriod;
        const impossible = exit
          ? "OR(" + rate + "<=-1," + column + "<=0," + cell.sharesOutstanding + "<=0)"
          : "OR(" + rate + "<=-1," + column + ">=" + rate + "," + cell.sharesOutstanding + "<=0)";
        const formula = "IF(" + impossible + "," + quoted("n.m.") + ",(" + presentValues + "+" + terminal + "-" +
          cell.netDebt + ")/" + cell.sharesOutstanding + ")";

        // How it looks when downloaded; the conditional formatting below keeps
        // it right after edits in Excel.
        let look = { align: "right" };
        if (gridCell.status === "invalid") {
          look = { align: "right", color: COLOR.muted };
        } else if (rowIndex === centre && c === centre) {
          look = { align: "right", bold: true, fill: COLOR.highlight };
        } else if (gridCell.status === "unreliable") {
          look = { align: "right", italic: true, color: COLOR.muted };
        }
        gridLine.push(calculated(formula, gridCell.status === "invalid" ? "n.m." : gridCell.valuePerShare, perShare, look));
      });
      add(gridLine);
    });

    // Grey for "n.m."; grey italics when the discount rate is less than 1 point
    // above terminal growth (the engine's "unreliable"); otherwise plain.
    const topLeft = at(YEAR_COLUMN, firstGridRow);
    const rules = [{ formula: "ISTEXT(" + topLeft + ")", style: { italic: false, color: COLOR.muted }, stopIfTrue: true }];
    if (!exit) {
      rules.push({
        formula: "ROUND($A" + firstGridRow + "-" + LETTERS[YEAR_COLUMN] + "$" + headerRow + ",10)<0.01",
        style: { italic: true, color: COLOR.muted },
        stopIfTrue: true,
      });
    }
    rules.push({ formula: "TRUE", style: { italic: false, color: COLOR.text } });
    const gridRange = topLeft + ":" + at(YEAR_COLUMN + YEARS - 1, firstGridRow + YEARS - 1);

    const note = { italic: true, color: COLOR.muted };
    add([spill("Shaded: the base case, using the assumptions above.", note)]);
    if (exit) {
      // No grey italics here: those are about growth being close to the discount rate.
      add([spill("n.m. = not meaningful: an exit multiple of zero or below.", note)]);
    } else {
      add([spill("Grey italics: discount rate less than 1 point above terminal growth, so the value swings wildly.", note)]);
      add([spill("n.m. = not meaningful: terminal growth is at or above the discount rate.", note)]);
    }

    return { rows: rows, conditionalFormats: [{ range: gridRange, rules: rules }] };
  }

  // ---------- The Scenarios sheet ----------

  // One row per saved scenario. The columns added in stage 6 (exit multiple and
  // cash flow timing) go on the right, so the earlier columns stay where they were.
  function scenarioRows(savedScenarios, currentName) {
    const headings = ["Scenario", "Currency", "Discount rate", "Terminal growth", "Enterprise value", "Equity value",
      "Value per share", "Exit multiple", "Cash flow timing"];
    const header = headings.map(function (heading, c) {
      return text(heading, { bold: true, align: c === 0 ? "left" : "right", borderBottom: "thin" });
    });
    if (savedScenarios.length === 0) {
      return [header, [spill("No saved scenarios yet.", { italic: true, color: COLOR.muted })]];
    }

    const rows = [header];
    savedScenarios.forEach(function (scenario) {
      const inputs = DcfConversions.toEngineInputs(scenario.inputs);
      const result = DcfEngine.calculateDcf(inputs);
      const isCurrent = typeof currentName === "string" &&
        scenario.name.toLowerCase() === currentName.trim().toLowerCase();
      const mark = isCurrent ? { bold: true, fill: COLOR.highlight } : {};
      const value = function (number, numFmt) {
        return result.ok ? figure(number, numFmt, mark) : text("n.m.", Object.assign({ align: "right", color: COLOR.muted }, mark));
      };
      const typed = function (number, numFmt) {
        return { value: number, style: Object.assign({ color: COLOR.input, numFmt: numFmt }, mark) };
      };
      // A dash for the terminal value input the scenario's method doesn't use.
      const notUsed = text("–", Object.assign({ align: "right", color: COLOR.muted }, mark));
      const exit = inputs.terminalMethod === EXIT_MULTIPLE;
      rows.push([
        text(scenario.name, mark),
        text(scenario.currency, Object.assign({ align: "right" }, mark)),
        typed(inputs.discountRate, percentFormat(inputs.discountRate)),
        exit ? notUsed : typed(inputs.terminalGrowthRate, percentFormat(inputs.terminalGrowthRate)),
        value(result.enterpriseValue, FORMAT.millions),
        value(result.equityValue, FORMAT.millions),
        value(result.valuePerShare, perShareFormat(scenario.currency)),
        exit ? typed(inputs.exitMultiple, FORMAT.multiple) : notUsed,
        text(inputs.midYear === true ? "Mid-year" : "End of year", Object.assign({ align: "right", color: COLOR.input }, mark)),
      ]);
    });
    return rows;
  }

  // ---------- The workbook ----------

  // The valuation as an Excel workbook, formatted like an analyst's model.
  //   form:     the text in every box, exactly as typed (as app.js reads it),
  //             with or without the boxes added in stage 6
  //   currency: "$", "£" or "€"
  //   options:  { scenarioName, savedScenarios, date }
  //             scenarioName may be null when the inputs aren't a saved scenario.
  // Every figure the tool works out is a live formula on the DCF sheet, with the
  // engine's full-precision answer stored alongside; the formatting only changes
  // how it displays. The Scenarios sheet holds each scenario's figures as saved.
  // Returns { ok: true, bytes, fileName }, or { ok: false, errors } if the
  // engine can't value the inputs (the same messages the page shows).
  function buildValuationWorkbook(form, currency, options) {
    const settings = options || {};
    const inputs = DcfConversions.toEngineInputs(form);
    const result = DcfEngine.calculateDcf(inputs);
    if (!result.ok) {
      return { ok: false, errors: result.errors };
    }

    const date = settings.date || new Date();
    const name = settings.scenarioName || null;
    const units = currency + " in millions, except per-share values and rates. Prepared " + longDate(date) + ".";

    const dcf = dcfSheet(inputs, result, currency, name || "Unsaved inputs", units);
    const scenarioSheetRows = titleBlock(
      "Scenario comparison",
      "Each saved scenario, valued as saved, in its own currency",
      "Millions, except per-share values and rates. Prepared " + longDate(date) + "."
    ).concat(scenarioRows(settings.savedScenarios || [], name));

    const bytes = DcfXlsx.buildWorkbook({
      sheets: [
        { name: "DCF", rows: dcf.rows, conditionalFormats: dcf.conditionalFormats,
          columns: [{ minWidth: 36 }, { minWidth: 12 }, { minWidth: 12 }, { minWidth: 12 }, { minWidth: 12 },
            { minWidth: 12 }, { minWidth: 4 }], freezeRows: 3, landscape: true },
        { name: "Scenarios", rows: scenarioSheetRows, columns: [{ minWidth: 24 }], freezeRows: 4, landscape: true },
      ],
    });

    return {
      ok: true,
      bytes: bytes,
      fileName: "dcf-" + fileSafe(name) + "-" + isoDate(date) + ".xlsx",
    };
  }

  // ---------- Scenario backups ----------

  // Every saved scenario in one file, labelled so it can be recognised later.
  function buildScenarioBackup(scenarios, date) {
    const day = isoDate(date || new Date());
    const backup = {
      app: BACKUP_APP,
      kind: BACKUP_KIND,
      version: BACKUP_VERSION,
      createdOn: day,
      scenarios: scenarios,
    };
    return {
      text: JSON.stringify(backup, null, 2) + "\n",
      fileName: "dcf-scenarios-backup-" + day + ".json",
    };
  }

  function refused(message) {
    return { ok: false, errors: [message] };
  }

  // Checks a backup file's text before anything in it is used.
  // Returns { ok: true, scenarios } or { ok: false, errors: [message] }.
  // Each scenario is checked properly when it's restored (by the store).
  function readScenarioBackup(text) {
    if (typeof text !== "string") {
      return refused("This file couldn't be read as a scenario backup.");
    }
    if (text.length > MAX_BACKUP_CHARACTERS) {
      return refused("This file is too large to be a scenario backup.");
    }

    let backup = null;
    try {
      backup = JSON.parse(text);
    } catch (error) {
      return refused("This file couldn't be read as a scenario backup.");
    }

    const looksRight =
      backup !== null &&
      typeof backup === "object" &&
      backup.app === BACKUP_APP &&
      backup.kind === BACKUP_KIND;
    if (!looksRight) {
      return refused("This isn't a DCF tool scenario backup.");
    }
    if (typeof backup.version === "number" && backup.version > BACKUP_VERSION) {
      return refused("This backup was made by a newer version of the tool, so it can't be restored here.");
    }
    if (backup.version !== BACKUP_VERSION || !Array.isArray(backup.scenarios)) {
      return refused("This isn't a DCF tool scenario backup.");
    }
    return { ok: true, scenarios: backup.scenarios };
  }

  // "Base case", or "Entry 3" for an entry without a usable name.
  function entryLabel(entry, index) {
    const hasName = entry !== null && typeof entry === "object" &&
      typeof entry.name === "string" && entry.name.trim() !== "";
    return hasName ? "\"" + entry.name.trim() + "\"" : "Entry " + (index + 1);
  }

  function countOf(n, word) {
    return n + " " + word + (n === 1 ? "" : "s");
  }

  // Adds a backup's scenarios to `store` (a scenario store from scenarios.js).
  // A name that already exists is skipped, so nothing is ever overwritten.
  // Returns { ok: true, restored: [names], skipped: [{ label, reason }], message }
  // or { ok: false, errors } if the file itself can't be used.
  function restoreScenarioBackup(store, text) {
    const backup = readScenarioBackup(text);
    if (!backup.ok) {
      return backup;
    }
    if (!store.isAvailable()) {
      return refused("Saving scenarios isn't available in this browser, so the backup can't be restored.");
    }
    if (backup.scenarios.length === 0) {
      return { ok: true, restored: [], skipped: [], message: "The backup file has no scenarios in it." };
    }

    const restored = [];
    const skipped = [];
    backup.scenarios.forEach(function (entry, index) {
      const label = entryLabel(entry, index);
      const scenario = entry !== null && typeof entry === "object" ? entry : {};

      if (typeof scenario.name === "string" && store.get(scenario.name)) {
        skipped.push({ label: label, reason: "already exists" });
        return;
      }
      const result = store.saveNew(scenario.name, scenario.inputs, scenario.currency);
      if (result.ok) {
        restored.push(store.get(scenario.name).name);
      } else {
        skipped.push({ label: label, reason: "couldn't be restored (" + result.errors.join(" ") + ")" });
      }
    });

    let message = "Restored " + countOf(restored.length, "scenario") + ".";
    if (skipped.length > 0) {
      message += " Skipped " + skipped.length + ": " + skipped.map(function (skip) {
        return skip.label + " " + skip.reason;
      }).join("; ") + ".";
    }
    return { ok: true, restored: restored, skipped: skipped, message: message };
  }

  const DcfExports = {
    buildValuationWorkbook: buildValuationWorkbook,
    buildScenarioBackup: buildScenarioBackup,
    readScenarioBackup: readScenarioBackup,
    restoreScenarioBackup: restoreScenarioBackup,
  };

  if (IN_NODE) {
    module.exports = DcfExports;
  } else {
    globalThis.DcfExports = DcfExports;
  }
})();
