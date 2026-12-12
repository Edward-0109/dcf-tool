// Tests for exports: the Excel (.xlsx) workbook and scenario backups. Run with:  npm test

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const zlib = require("node:zlib");

const DcfEngine = require("../src/dcf-engine.js");
const DcfConversions = require("../src/conversions.js");
const DcfScenarios = require("../src/scenarios.js");
const DcfExports = require("../src/exports.js");

const DATE = new Date(2026, 11, 12); // 12 December 2026

// The boxes' text when the page first opens (the example company), exactly as typed.
function exampleForm(changes) {
  return {
    currentRevenue: "1,250.0",
    revenueGrowthRates: ["8.0", "7.0", "6.0", "5.0", "4.0"],
    fcfMargin: "12.0",
    discountRate: "9.0",
    terminalGrowthRate: "2.0",
    netDebt: "350.0",
    sharesOutstanding: "120.0",
    ...changes,
  };
}

function newStore() {
  return DcfScenarios.createStore(DcfScenarios.createMemoryStorage());
}

// ---------- Reading the workbook back, the way Excel would ----------

// The files inside the .xlsx (a zip), checking each one's checksum.
function unzip(bytes) {
  const buf = Buffer.from(bytes);
  let end = buf.length - 22;
  while (buf.readUInt32LE(end) !== 0x06054b50) {
    end--;
  }
  const files = {};
  let p = buf.readUInt32LE(end + 16);
  for (let n = 0; n < buf.readUInt16LE(end + 10); n++) {
    const crc = buf.readUInt32LE(p + 16);
    const size = buf.readUInt32LE(p + 20);
    const nameLength = buf.readUInt16LE(p + 28);
    const offset = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLength);
    const start = offset + 30 + buf.readUInt16LE(offset + 26) + buf.readUInt16LE(offset + 28);
    const data = buf.subarray(start, start + size);
    assert.equal(zlib.crc32(data), crc, `checksum of ${name}`);
    files[name] = data.toString("utf8");
    p += 46 + nameLength + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  return files;
}

function unescapeXml(text) {
  return text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&amp;/g, "&");
}

// Every cell style: its number format, font, fill and borders.
function readStyles(xml) {
  const formats = {};
  for (const m of xml.matchAll(/<numFmt numFmtId="(\d+)" formatCode="([^"]*)"\/>/g)) {
    formats[m[1]] = unescapeXml(m[2]);
  }
  const fonts = [...xml.match(/<fonts[^>]*>(.*?)<\/fonts>/)[1].matchAll(/<font>(.*?)<\/font>/g)].map((m) => ({
    bold: m[1].includes("<b/>"),
    italic: m[1].includes("<i/>"),
    color: m[1].match(/<color rgb="FF(\w+)"/)[1],
    size: Number(m[1].match(/<sz val="([\d.]+)"/)[1]),
  }));
  const fills = [...xml.match(/<fills[^>]*>(.*?)<\/fills>/)[1].matchAll(/<fill>(.*?)<\/fill>/g)].map((m) => {
    const color = m[1].match(/<fgColor rgb="FF(\w+)"/);
    return color ? color[1] : null;
  });
  const borders = [...xml.match(/<borders[^>]*>(.*?)<\/borders>/)[1].matchAll(/<border>(.*?)<\/border>/g)].map((m) => ({
    top: (m[1].match(/<top style="(\w+)"/) || [])[1] || null,
    bottom: (m[1].match(/<bottom style="(\w+)"/) || [])[1] || null,
  }));
  const xfs = xml.match(/<cellXfs[^>]*>(.*?)<\/cellXfs>/)[1].match(/<xf [^>]*?(\/>|>.*?<\/xf>)/g);
  return xfs.map((xf) => {
    const attr = (name) => Number((xf.match(new RegExp(`${name}="(\\d+)"`)) || [])[1] || 0);
    return {
      numFmt: formats[attr("numFmtId")] || null,
      ...fonts[attr("fontId")],
      fill: fills[attr("fillId")],
      ...borders[attr("borderId")],
      align: (xf.match(/horizontal="(\w+)"/) || [])[1] || null,
    };
  });
}

// One sheet as { "B12": { value, style } }, plus helpers to find things in it.
function readSheet(files, number) {
  const styles = readStyles(files["xl/styles.xml"]);
  const xml = files[`xl/worksheets/sheet${number}.xml`];
  const cells = {};
  for (const m of xml.matchAll(/<c r="([A-Z]+\d+)"(?: s="(\d+)")?(?: t="inlineStr")?(?:\/>|>(.*?)<\/c>)/g)) {
    const inner = m[3] || "";
    const textMatch = inner.match(/<t[^>]*>(.*?)<\/t>/);
    const numberMatch = inner.match(/<v>(.*?)<\/v>/);
    cells[m[1]] = {
      value: textMatch ? unescapeXml(textMatch[1]) : numberMatch ? Number(numberMatch[1]) : undefined,
      raw: numberMatch ? numberMatch[1] : null,
      style: styles[Number(m[2] || 0)],
    };
  }
  const widths = {};
  for (const m of xml.matchAll(/<col min="(\d+)" max="\d+" width="([\d.]+)"/g)) {
    widths[Number(m[1])] = Number(m[2]);
  }
  return {
    xml,
    cells,
    widths,
    cell: (ref) => cells[ref] || { value: undefined, style: styles[0] },
    // The row whose column A says `label`.
    rowOf(label) {
      const found = Object.keys(cells).find((ref) => /^A\d+$/.test(ref) && cells[ref].value === label);
      assert.ok(found, `no row labelled "${label}"`);
      return Number(found.slice(1));
    },
  };
}

function workbookFor(form, options, currency) {
  const result = DcfExports.buildValuationWorkbook(form || exampleForm(), currency || "$", { date: DATE, ...options });
  assert.equal(result.ok, true);
  const files = unzip(result.bytes);
  return { ...result, files, dcf: readSheet(files, 1), scenarios: readSheet(files, 2) };
}

const COLUMNS = ["B", "C", "D", "E", "F"];

test("E1. The file is a genuine Excel workbook with a DCF sheet and a Scenarios sheet", () => {
  const { files, dcf } = workbookFor();
  assert.deepEqual(Object.keys(files).sort(), [
    "[Content_Types].xml", "_rels/.rels", "xl/_rels/workbook.xml.rels", "xl/styles.xml",
    "xl/workbook.xml", "xl/worksheets/sheet1.xml", "xl/worksheets/sheet2.xml",
  ]);
  assert.match(files["xl/workbook.xml"], /<sheet name="DCF" sheetId="1"[^>]*\/><sheet name="Scenarios" sheetId="2"/);
  assert.match(files["[Content_Types].xml"], /spreadsheetml\.sheet\.main\+xml/);
  assert.match(dcf.xml, /showGridLines="0"/);
  assert.match(dcf.xml, /<pane ySplit="3"[^>]*state="frozen"/);
  assert.equal(dcf.cell("A1").value, "DCF valuation");
  assert.equal(dcf.cell("A1").style.bold, true);
  assert.equal(dcf.cell("A1").style.size, 14);
  assert.equal(dcf.cell("A3").value, "$ in millions, except per-share values and rates. Prepared 12 December 2026.");
});

test("E2. Assumptions are stored exactly, in blue, with tidy number formats", () => {
  const { dcf } = workbookFor(exampleForm({ terminalGrowthRate: "2.25" }));
  const expect = {
    "Current revenue": [1250, "#,##0.0_);(#,##0.0)"],
    "Free cash flow margin": [0.12, "0.0%_);(0.0%)"],
    "Discount rate (WACC)": [0.09, "0.0%_);(0.0%)"],
    "Terminal growth rate": [0.0225, "0.00%_);(0.00%)"],
    "Net debt": [350, "#,##0.0_);(#,##0.0)"],
  };
  for (const [label, [value, format]] of Object.entries(expect)) {
    const cell = dcf.cell("B" + dcf.rowOf(label));
    assert.equal(cell.value, value, label);
    assert.equal(cell.style.numFmt, format, label);
    assert.equal(cell.style.color, "0000FF", `${label} should be blue (typed in)`);
  }
  assert.equal(dcf.cell("A" + dcf.rowOf("Assumptions")).style.fill, "1D4F91");
});

test("E3. The forecast runs across the years and matches the engine exactly, at full precision", () => {
  const { dcf } = workbookFor();
  const result = DcfEngine.calculateDcf(DcfConversions.toEngineInputs(exampleForm()));
  const header = dcf.rowOf("Revenue growth") - 1;
  assert.deepEqual(COLUMNS.map((c) => dcf.cell(c + header).value), ["Year 1", "Year 2", "Year 3", "Year 4", "Year 5"]);

  const lines = {
    "Revenue": [result.revenues, "#,##0.0_);(#,##0.0)"],
    "Free cash flow": [result.freeCashFlows, "#,##0.0_);(#,##0.0)"],
    "Discount factor": [result.discountFactors, "0.0000"],
    "Present value of free cash flow": [result.presentValues, "#,##0.0_);(#,##0.0)"],
  };
  for (const [label, [values, format]] of Object.entries(lines)) {
    const r = dcf.rowOf(label);
    COLUMNS.forEach((c, i) => {
      assert.equal(dcf.cell(c + r).value, values[i], `${label}, year ${i + 1}`);
      assert.equal(dcf.cell(c + r).style.numFmt, format);
      assert.equal(dcf.cell(c + r).style.color, "000000", `${label} is calculated, so black`);
    });
  }
  const growth = dcf.rowOf("Revenue growth");
  assert.equal(dcf.cell("B" + growth).value, 0.08);
  assert.equal(dcf.cell("B" + growth).style.color, "0000FF");
});

test("E4. The valuation adds down, with net debt negative, totals ruled and value per share double-underlined", () => {
  const { dcf } = workbookFor();
  const result = DcfEngine.calculateDcf(DcfConversions.toEngineInputs(exampleForm()));
  const at = (label) => dcf.cell("B" + dcf.rowOf(label));

  assert.equal(at("Present value of years 1-5").value + at("Present value of terminal value").value, at("Enterprise value").value);
  assert.equal(at("Less: net debt").value, -350);
  assert.equal(at("Enterprise value").value + at("Less: net debt").value, at("Equity value").value);
  assert.equal(at("Value per share").value, result.valuePerShare);
  assert.match(at("Value per share").raw, /^18\.78059488946/); // full precision underneath

  assert.equal(at("Value per share").style.numFmt, "\"$\"#,##0.00_);(\"$\"#,##0.00)");
  assert.equal(at("Value per share").style.bottom, "double");
  assert.equal(at("Enterprise value").style.top, "thin");
  assert.equal(at("Enterprise value").style.bold, true);

  const inPounds = workbookFor(exampleForm({ netDebt: "-50" }), {}, "£").dcf;
  assert.equal(inPounds.cell("B" + inPounds.rowOf("Add: net cash")).value, 50);
  assert.equal(inPounds.cell("B" + inPounds.rowOf("Value per share")).style.numFmt, "\"£\"#,##0.00_);(\"£\"#,##0.00)");
});

test("E5. The sensitivity grid matches the engine, with the base case shaded and problem cells marked", () => {
  const form = exampleForm({ discountRate: "5.0", terminalGrowthRate: "3.5" });
  const { dcf } = workbookFor(form);
  const table = DcfEngine.sensitivityTable(DcfConversions.toEngineInputs(form));
  // "Discount rate (WACC)" labels both an assumption and the grid's corner; the grid's is the later one.
  const headerRow = Object.keys(dcf.cells)
    .filter((ref) => /^A\d+$/.test(ref) && dcf.cells[ref].value === "Discount rate (WACC)")
    .map((ref) => Number(ref.slice(1)))
    .pop();

  assert.deepEqual(COLUMNS.map((c) => dcf.cell(c + headerRow).value), table.terminalGrowthRates);
  table.grid.forEach((cells, r) => {
    const rowNumber = headerRow + 1 + r;
    assert.equal(dcf.cell("A" + rowNumber).value, table.discountRates[r]);
    cells.forEach((cell, c) => {
      const written = dcf.cell(COLUMNS[c] + rowNumber);
      if (cell.status === "invalid") {
        assert.equal(written.value, "n.m.");
      } else {
        assert.equal(written.value, cell.valuePerShare);
      }
      if (cell.status === "unreliable") {
        assert.equal(written.style.italic, true);
        assert.equal(written.style.color, "7F7F7F");
      }
    });
  });
  const centre = dcf.cell("D" + (headerRow + 3));
  assert.equal(centre.value, table.grid[2][2].valuePerShare);
  assert.equal(centre.style.fill, "E8EFF8");
  assert.equal(centre.style.bold, true);
});

test("E6. The Scenarios sheet has one row per saved scenario, in its own currency, with the current one highlighted", () => {
  const store = newStore();
  store.saveNew("Base case", exampleForm(), "$");
  store.saveNew("Upside", exampleForm({ discountRate: "8.5", terminalGrowthRate: "2.5" }), "£");
  const { scenarios } = workbookFor(exampleForm(), { savedScenarios: store.list(), scenarioName: "Upside" });

  const header = scenarios.rowOf("Scenario");
  assert.deepEqual(["A", "B", "C", "D", "E", "F", "G"].map((c) => scenarios.cell(c + header).value), [
    "Scenario", "Currency", "Discount rate", "Terminal growth", "Enterprise value", "Equity value", "Value per share",
  ]);
  const upsideRow = scenarios.rowOf("Upside");
  const result = DcfEngine.calculateDcf(
    DcfConversions.toEngineInputs(exampleForm({ discountRate: "8.5", terminalGrowthRate: "2.5" }))
  );
  assert.equal(scenarios.cell("B" + upsideRow).value, "£");
  assert.equal(scenarios.cell("C" + upsideRow).value, 0.085);
  assert.equal(scenarios.cell("E" + upsideRow).value, result.enterpriseValue);
  assert.equal(scenarios.cell("G" + upsideRow).value, result.valuePerShare);
  assert.equal(scenarios.cell("G" + upsideRow).style.numFmt, "\"£\"#,##0.00_);(\"£\"#,##0.00)");
  assert.equal(scenarios.cell("A" + upsideRow).style.fill, "E8EFF8");
  assert.equal(scenarios.cell("A" + scenarios.rowOf("Base case")).style.fill, null);

  const empty = workbookFor().scenarios;
  assert.ok(empty.rowOf("No saved scenarios yet."));
});

test("E7. Names with commas, quotes, symbols or a leading = are kept exactly as text, never as formulas", () => {
  const store = newStore();
  const names = ["Upside, 10% \"bull\" case", "=HYPERLINK(\"x\")", "R&D <heavy>"];
  names.forEach((name) => store.saveNew(name, exampleForm(), "$"));
  const { scenarios } = workbookFor(exampleForm(), { savedScenarios: store.list() });

  names.forEach((name) => assert.ok(scenarios.rowOf(name), name));
  assert.doesNotMatch(scenarios.xml, /<f>/); // no formulas anywhere
  assert.match(scenarios.xml, /R&amp;D &lt;heavy&gt;/);
});

test("E8. Invalid inputs produce no file, only the engine's messages", () => {
  const result = DcfExports.buildValuationWorkbook(exampleForm({ sharesOutstanding: "0" }), "$", { date: DATE });
  assert.equal(result.ok, false);
  assert.equal(result.bytes, undefined);
  assert.match(result.errors[0], /shares outstanding must be above zero/i);
});

test("E9. Columns are wide enough for their labels, and file names are tidy", () => {
  const { dcf, scenarios } = workbookFor();
  const longest = Math.max(...Object.keys(dcf.cells)
    .filter((ref) => /^A\d+$/.test(ref) && typeof dcf.cells[ref].value === "string" && !dcf.cells[ref].style.fill)
    .filter((ref) => Number(ref.slice(1)) > 3 && !/^(Shaded|Grey|n\.m\.)/.test(dcf.cells[ref].value))
    .map((ref) => dcf.cells[ref].value.length));
  assert.ok(dcf.widths[1] >= longest, `column A is ${dcf.widths[1]} wide but needs ${longest}`);
  assert.ok(scenarios.widths[5] >= "Enterprise value".length);

  assert.equal(workbookFor(exampleForm(), { scenarioName: "Upside: 10% growth" }).fileName, "dcf-Upside-10-growth-2026-12-12.xlsx");
  assert.equal(workbookFor(exampleForm(), { scenarioName: "Example Industrials plc (built-in)" }).fileName, "dcf-Example-Industrials-plc-2026-12-12.xlsx");
  assert.equal(workbookFor(exampleForm(), { scenarioName: null }).fileName, "dcf-valuation-2026-12-12.xlsx");
  assert.equal(workbookFor().dcf.cell("A2").value, "Unsaved inputs");
  assert.equal(DcfExports.buildScenarioBackup([], DATE).fileName, "dcf-scenarios-backup-2026-12-12.json");
});

test("E10. A backup reads back to exactly the same scenarios", () => {
  const store = newStore();
  store.saveNew("Base case", exampleForm(), "$");
  store.saveNew("Upside", exampleForm({ discountRate: "8.5" }), "€");

  const backup = DcfExports.buildScenarioBackup(store.list(), DATE);
  const read = DcfExports.readScenarioBackup(backup.text);
  assert.equal(read.ok, true);
  assert.deepEqual(read.scenarios, store.list());

  const saved = JSON.parse(backup.text);
  assert.equal(saved.app, "dcf-tool");
  assert.equal(saved.kind, "scenario-backup");
  assert.equal(saved.version, 1);
  assert.equal(saved.createdOn, "2026-12-12");
});

test("E11. Unreadable, wrong-kind, newer-version and too-big files are refused in plain English", () => {
  const refusal = (text) => DcfExports.readScenarioBackup(text).errors[0];
  const good = { app: "dcf-tool", kind: "scenario-backup", version: 1, scenarios: [] };

  assert.match(refusal("not a backup {"), /couldn't be read as a scenario backup/);
  assert.match(refusal(JSON.stringify({ hello: "world" })), /isn't a DCF tool scenario backup/);
  assert.match(refusal(JSON.stringify([1, 2, 3])), /isn't a DCF tool scenario backup/);
  assert.match(refusal(JSON.stringify({ ...good, scenarios: "nope" })), /isn't a DCF tool scenario backup/);
  assert.match(refusal(JSON.stringify({ ...good, version: 2 })), /newer version of the tool/);
  assert.match(refusal("x".repeat(1000001)), /too large/);
  assert.equal(DcfExports.readScenarioBackup(JSON.stringify(good)).ok, true);
});

test("E12. Damaged entries in a good backup are skipped and counted", () => {
  const store = newStore();
  const text = JSON.stringify({
    app: "dcf-tool", kind: "scenario-backup", version: 1,
    scenarios: [
      { name: "Good", currency: "$", inputs: exampleForm() },
      { name: "No boxes", currency: "$" },
      42,
    ],
  });
  const result = DcfExports.restoreScenarioBackup(store, text);
  assert.equal(result.ok, true);
  assert.deepEqual(result.restored, ["Good"]);
  assert.equal(result.skipped.length, 2);
  assert.equal(result.skipped[0].label, "\"No boxes\"");
  assert.equal(result.skipped[1].label, "Entry 3");
  assert.match(result.message, /^Restored 1 scenario\. Skipped 2: "No boxes" couldn't be restored/);
});

test("E13. Restoring adds new scenarios, skips existing names and invalid ones, and never overwrites", () => {
  const store = newStore();
  store.saveNew("Base case", exampleForm({ fcfMargin: "15.0" }), "$");

  const backupStore = newStore();
  backupStore.saveNew("Base case", exampleForm(), "$");
  backupStore.saveNew("Upside", exampleForm({ discountRate: "8.5" }), "$");
  backupStore.saveNew("Downside", exampleForm({ discountRate: "10.0" }), "£");
  const scenarios = backupStore.list();
  scenarios.push({ name: "Broken", currency: "$", inputs: exampleForm({ sharesOutstanding: "0" }) });
  const backup = DcfExports.buildScenarioBackup(scenarios, DATE);

  const result = DcfExports.restoreScenarioBackup(store, backup.text);
  assert.equal(result.ok, true);
  assert.deepEqual(result.restored, ["Upside", "Downside"]);
  assert.equal(
    result.message,
    "Restored 2 scenarios. Skipped 2: \"Base case\" already exists; \"Broken\" couldn't be restored " +
      "(Shares outstanding must be above zero. Value per share is equity value divided by the number " +
      "of shares, so it can't be calculated with zero or fewer shares.)."
  );
  assert.equal(store.get("Base case").inputs.fcfMargin, "15.0"); // not overwritten
  assert.deepEqual(store.list().map((s) => s.name), ["Base case", "Upside", "Downside"]);

  // A bad file changes nothing, and blocked storage is explained.
  assert.equal(DcfExports.restoreScenarioBackup(store, "{").ok, false);
  assert.equal(store.list().length, 3);
  const blocked = DcfExports.restoreScenarioBackup(DcfScenarios.createStore(null), backup.text);
  assert.match(blocked.errors[0], /isn't available in this browser/);
  const empty = DcfExports.buildScenarioBackup([], DATE).text;
  assert.equal(DcfExports.restoreScenarioBackup(store, empty).message, "The backup file has no scenarios in it.");
});

test("E14. Exports work when loaded like plain <script> tags, after the engine, conversions and writer", () => {
  const page = {};
  vm.createContext(page);
  page.TextEncoder = TextEncoder; // browsers have this built in
  for (const file of ["dcf-engine.js", "conversions.js", "xlsx-writer.js", "exports.js"]) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "src", file), "utf8"), page);
  }
  const result = page.DcfExports.buildValuationWorkbook(exampleForm(), "$", { date: DATE });
  assert.equal(result.ok, true);
  assert.equal(result.fileName, "dcf-valuation-2026-12-12.xlsx");
  assert.ok(unzip(result.bytes)["xl/worksheets/sheet1.xml"]);
});
