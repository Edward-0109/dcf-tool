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
    muted: "7F7F7F",      // grey: notes, memo lines and unreliable figures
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

  // The inputs, top to bottom. One margin for every year is listed here; five
  // yearly margins go in the forecast instead, across the years. Only the
  // terminal value input the chosen method uses is shown.
  function assumptionRows(inputs, result) {
    const exit = result.terminalMethod === EXIT_MULTIPLE;
    const rows = [sectionBar("Assumptions", LAST_COLUMN)];
    function numberRow(label, value, numFmt) {
      rows.push([text(label, { indent: 1 }), input(value, numFmt)]);
    }
    function choiceRow(label, value) {
      rows.push([text(label, { indent: 1 }), choice(value)]);
    }

    numberRow("Current revenue", inputs.currentRevenue, FORMAT.millions);
    if (inputs.fcfMargins === undefined) {
      numberRow("Free cash flow margin", inputs.fcfMargin, percentFormat(inputs.fcfMargin));
    }
    numberRow("Discount rate (WACC)", inputs.discountRate, percentFormat(inputs.discountRate));
    choiceRow("Cash flow timing", result.midYear ? "Mid-year" : "End of year");
    choiceRow("Terminal value method", exit ? "Exit multiple" : "Growing perpetuity");
    if (exit) {
      numberRow(EXIT_MULTIPLE_LABEL, inputs.exitMultiple, FORMAT.multiple);
    } else {
      numberRow("Terminal growth rate", inputs.terminalGrowthRate, percentFormat(inputs.terminalGrowthRate));
    }
    numberRow("Net debt", inputs.netDebt, FORMAT.millions);
    numberRow("Shares outstanding (millions)", inputs.sharesOutstanding, FORMAT.millions);
    return rows;
  }

  // Years run across the top, as in an analyst's model.
  function forecastRows(inputs, result) {
    const header = [text("", { borderBottom: "thin" })];
    for (let i = 0; i < YEARS; i++) {
      header.push(text("Year " + (i + 1), { bold: true, align: "right", borderBottom: "thin" }));
    }

    function line(label, values, makeCell) {
      return [text(label, { indent: 1 })].concat(values.map(makeCell));
    }
    function typedPercent(value) {
      return input(value, percentFormat(value));
    }

    const rows = [
      sectionBar("Five-year forecast", LAST_COLUMN),
      header,
      line("Revenue growth", inputs.revenueGrowthRates, typedPercent),
      line("Revenue", result.revenues, function (value) {
        return figure(value, FORMAT.millions);
      }),
    ];
    if (inputs.fcfMargins !== undefined) {
      rows.push(line("Free cash flow margin", inputs.fcfMargins, typedPercent));
    }
    return rows.concat([
      line("Free cash flow", result.freeCashFlows, function (value) {
        return figure(value, FORMAT.millions);
      }),
      // 1 to 5 at the end of each year; 0.5 to 4.5 with mid-year discounting.
      line("Discount period (years)", result.discountYears, function (value) {
        return figure(value, FORMAT.years);
      }),
      line("Discount factor", result.discountFactors, function (value) {
        return figure(value, FORMAT.factor);
      }),
      line("Present value of free cash flow", result.presentValues, function (value) {
        return figure(value, FORMAT.millions, { bold: true });
      }),
    ]);
  }

  // Laid out to add down: net debt is negative, net cash positive.
  function valuationRows(result, inputs, currency) {
    const total = { bold: true, borderTop: "thin" };
    const memo = { italic: true, color: COLOR.muted };
    const memoLabel = Object.assign({ indent: 1 }, memo);
    const enterprise = result.enterpriseValue;

    // A growing perpetuity with mid-year discounting is valued at year 4.5.
    const terminalLabel = result.terminalDiscountYear === YEARS
      ? "Terminal value at end of year " + YEARS
      : "Terminal value at year " + result.terminalDiscountYear;
    // The other method's equivalent, as a cross-check.
    const crossCheck = result.terminalMethod === EXIT_MULTIPLE
      ? [text("Implied terminal growth rate", memoLabel), figure(result.impliedTerminalGrowthRate, FORMAT.percent2, memo)]
      : [text("Implied exit multiple (× year-5 FCF)", memoLabel), figure(result.impliedExitMultiple, FORMAT.multiple, memo)];

    return [
      sectionBar("Valuation", LAST_COLUMN),
      [text("Present value of years 1-5", { indent: 1 }), figure(sum(result.presentValues), FORMAT.millions)],
      [text("Present value of terminal value", { indent: 1 }), figure(result.presentValueOfTerminalValue, FORMAT.millions)],
      [text("Enterprise value", total), figure(enterprise, FORMAT.millions, total)],
      [
        text(inputs.netDebt < 0 ? "Add: net cash" : "Less: net debt", { indent: 1 }),
        figure(-inputs.netDebt, FORMAT.millions),
      ],
      [text("Equity value", total), figure(result.equityValue, FORMAT.millions, total)],
      [text("Shares outstanding (millions)", { indent: 1 }), figure(inputs.sharesOutstanding, FORMAT.millions)],
      [
        text("Value per share", { bold: true, borderTop: "thin", borderBottom: "double" }),
        figure(result.valuePerShare, perShareFormat(currency), { bold: true, borderTop: "thin", borderBottom: "double" }),
      ],
      [],
      [text(terminalLabel, memoLabel), figure(result.terminalValue, FORMAT.millions, memo)],
      [
        text("Terminal value as % of enterprise value", memoLabel),
        figure(enterprise > 0 ? result.presentValueOfTerminalValue / enterprise : null, FORMAT.percent1, memo),
      ],
      crossCheck,
    ];
  }

  // Value per share for each pair of discount rate (rows) and terminal growth
  // rate or exit multiple (columns). The base case (centre) is shaded;
  // unreliable values are grey italics; impossible ones show "n.m.".
  function sensitivityRows(inputs, currency) {
    const table = DcfEngine.sensitivityTable(inputs);
    const exit = table.terminalMethod === EXIT_MULTIPLE;
    const columns = exit ? table.exitMultiples : table.terminalGrowthRates;
    const centre = 2;
    const perShare = perShareFormat(currency);

    const axis = [text("")];
    axis.push(spill(exit ? EXIT_MULTIPLE_LABEL : "Terminal growth rate", { italic: true, color: COLOR.muted }));
    const header = [text("Discount rate (WACC)", { bold: true, borderBottom: "thin" })];
    columns.forEach(function (value, column) {
      header.push(figure(value, exit ? FORMAT.multiple : percentFormat(value), {
        bold: true, align: "right", borderBottom: "thin", fill: column === centre ? COLOR.highlight : undefined,
      }));
    });

    const rows = [sectionBar("Sensitivity: value per share", LAST_COLUMN), axis, header];
    table.grid.forEach(function (cells, r) {
      const rate = table.discountRates[r];
      const line = [figure(rate, percentFormat(rate), {
        bold: true, align: "left", indent: 1, fill: r === centre ? COLOR.highlight : undefined,
      })];
      cells.forEach(function (cell, c) {
        if (cell.status === "invalid") {
          line.push(text("n.m.", { align: "right", color: COLOR.muted }));
        } else if (r === centre && c === centre) {
          line.push(figure(cell.valuePerShare, perShare, { bold: true, fill: COLOR.highlight }));
        } else if (cell.status === "unreliable") {
          line.push(figure(cell.valuePerShare, perShare, { italic: true, color: COLOR.muted }));
        } else {
          line.push(figure(cell.valuePerShare, perShare));
        }
      });
      rows.push(line);
    });

    const note = { italic: true, color: COLOR.muted };
    if (exit) {
      // No grey italics here: those are about growth being close to the discount rate.
      return rows.concat([
        [spill("Shaded: the base case, using the assumptions above.", note)],
        [spill("n.m. = not meaningful: an exit multiple of zero or below.", note)],
      ]);
    }
    return rows.concat([
      [spill("Shaded: the base case, using the assumptions above.", note)],
      [spill("Grey italics: discount rate less than 1 point above terminal growth, so the value swings wildly.", note)],
      [spill("n.m. = not meaningful: terminal growth is at or above the discount rate.", note)],
    ]);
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
  // Every figure is stored at full precision; the formatting only changes how it displays.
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

    const dcfRows = titleBlock("DCF valuation", name || "Unsaved inputs", units).concat(
      assumptionRows(inputs, result), [[]],
      forecastRows(inputs, result), [[]],
      valuationRows(result, inputs, currency), [[]],
      sensitivityRows(inputs, currency)
    );
    const scenarioSheetRows = titleBlock(
      "Scenario comparison",
      "Each saved scenario, valued as saved, in its own currency",
      "Millions, except per-share values and rates. Prepared " + longDate(date) + "."
    ).concat(scenarioRows(settings.savedScenarios || [], name));

    const bytes = DcfXlsx.buildWorkbook({
      sheets: [
        { name: "DCF", rows: dcfRows, columns: [{ minWidth: 36 }, { minWidth: 12 }, { minWidth: 12 },
          { minWidth: 12 }, { minWidth: 12 }, { minWidth: 12 }, { minWidth: 4 }], freezeRows: 3, landscape: true },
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
