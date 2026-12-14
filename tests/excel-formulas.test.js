// Tests for stage 7: live formulas in the Excel export. Run with:  npm test
//
// There's no Excel here, so these tests include a small calculator that works
// out the workbook's formulas the way Excel does (only the few kinds of
// formula the workbook uses). Then they check that:
//   - every formula gives the engine's own answer, and
//   - typing new inputs into an old workbook gives the same answers as a fresh
//     download with those inputs: the workbook really is live.

const test = require("node:test");
const assert = require("node:assert/strict");
const zlib = require("node:zlib");

const DcfEngine = require("../src/dcf-engine.js");
const DcfConversions = require("../src/conversions.js");
const DcfXlsx = require("../src/xlsx-writer.js");
const DcfExports = require("../src/exports.js");

const DATE = new Date(2026, 11, 12); // 12 December 2026
const BLUE = "0000FF";

// The boxes' text when the page first opens, before stage 6 (one margin).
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

// The boxes' text with every option added in stage 6.
function stage6Form(changes) {
  return {
    currentRevenue: "1,250.0",
    revenueGrowthRates: ["8.0", "7.0", "6.0", "5.0", "4.0"],
    fcfMargins: ["11.0", "11.5", "12.0", "12.5", "13.0"],
    discountRate: "9.0",
    midYear: true,
    terminalMethod: "exitMultiple",
    terminalGrowthRate: "2.0",
    exitMultiple: "14.5",
    netDebt: "350.0",
    sharesOutstanding: "120.0",
    ...changes,
  };
}

// ---------- Reading the workbook back ----------

function unzip(bytes) {
  const buf = Buffer.from(bytes);
  let end = buf.length - 22;
  while (buf.readUInt32LE(end) !== 0x06054b50) {
    end--;
  }
  const files = {};
  let p = buf.readUInt32LE(end + 16);
  for (let n = 0; n < buf.readUInt16LE(end + 10); n++) {
    const size = buf.readUInt32LE(p + 20);
    const nameLength = buf.readUInt16LE(p + 28);
    const offset = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLength);
    const start = offset + 30 + buf.readUInt16LE(offset + 26) + buf.readUInt16LE(offset + 28);
    const data = buf.subarray(start, start + size);
    assert.equal(zlib.crc32(data), buf.readUInt32LE(p + 16), `checksum of ${name}`);
    files[name] = data.toString("utf8");
    p += 46 + nameLength + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  return files;
}

function unescapeXml(text) {
  return text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&amp;/g, "&");
}

// Each cell style's font colour, from styles.xml.
function fontColors(stylesXml) {
  const fonts = [...stylesXml.match(/<fonts[^>]*>(.*?)<\/fonts>/)[1].matchAll(/<font>(.*?)<\/font>/g)]
    .map((m) => m[1].match(/<color rgb="FF(\w+)"/)[1]);
  return stylesXml.match(/<cellXfs[^>]*>(.*?)<\/cellXfs>/)[1].match(/<xf [^>]*?(\/>|>.*?<\/xf>)/g)
    .map((xf) => fonts[Number((xf.match(/fontId="(\d+)"/) || [])[1] || 0)]);
}

// The DCF sheet: every cell's value, formula and font colour, plus its
// conditional formatting rules and the looks they use.
function readDcfSheet(bytes) {
  const files = unzip(bytes);
  const colors = fontColors(files["xl/styles.xml"]);
  const xml = files["xl/worksheets/sheet1.xml"];
  const cells = {};
  for (const m of xml.matchAll(/<c r="([A-Z]+\d+)"(?: s="(\d+)")?(?: t="(inlineStr|str)")?(?:\/>|>(.*?)<\/c>)/g)) {
    const inner = m[4] || "";
    const typed = inner.match(/<t[^>]*>(.*?)<\/t>/);
    const stored = inner.match(/<v>(.*?)<\/v>/);
    const formula = inner.match(/<f>(.*?)<\/f>/);
    let value;
    if (typed) {
      value = unescapeXml(typed[1]);
    } else if (stored) {
      value = m[3] === "str" ? unescapeXml(stored[1]) : Number(stored[1]);
    }
    cells[m[1]] = { value, formula: formula ? unescapeXml(formula[1]) : null, color: colors[Number(m[2] || 0)] };
  }
  const looks = [...(files["xl/styles.xml"].match(/<dxfs[^>]*>(.*?)<\/dxfs>/) || ["", ""])[1].matchAll(/<dxf>(.*?)<\/dxf>/g)]
    .map((m) => ({
      italic: (m[1].match(/<i val="(\d)"\/>/) || [])[1] === "1",
      color: (m[1].match(/<color rgb="FF(\w+)"/) || [])[1] || null,
    }));
  const conditional = [...xml.matchAll(/<conditionalFormatting sqref="([A-Z0-9:]+)">(.*?)<\/conditionalFormatting>/g)]
    .map((m) => ({
      range: m[1],
      rules: [...m[2].matchAll(/<cfRule type="expression" dxfId="(\d+)" priority="(\d+)"(?: stopIfTrue="1")?><formula>(.*?)<\/formula><\/cfRule>/g)]
        .map((r) => ({ look: looks[Number(r[1])], formula: unescapeXml(r[3]) })),
    }));
  return { files, xml, cells, conditional };
}

function download(form, currency) {
  const result = DcfExports.buildValuationWorkbook(form, currency || "$", { date: DATE });
  assert.equal(result.ok, true);
  return readDcfSheet(result.bytes);
}

// The row whose column A says `label` (the last one, if it appears twice).
function rowOf(sheet, label) {
  const rows = Object.keys(sheet.cells)
    .filter((ref) => /^A\d+$/.test(ref) && sheet.cells[ref].value === label)
    .map((ref) => Number(ref.slice(1)));
  assert.ok(rows.length > 0, `no row labelled "${label}"`);
  return rows[rows.length - 1];
}

// The first row labelled `label`: the assumptions' row, for labels used twice.
function firstRowOf(sheet, label) {
  const rows = Object.keys(sheet.cells)
    .filter((ref) => /^A\d+$/.test(ref) && sheet.cells[ref].value === label)
    .map((ref) => Number(ref.slice(1)))
    .sort((a, b) => a - b);
  assert.ok(rows.length > 0, `no row labelled "${label}"`);
  return rows[0];
}

// ---------- A small calculator for the workbook's formulas ----------
//
// Understands numbers, "text", cell references such as B12 or $B$12, ranges
// such as B20:F20, + - * / ^ & = <> < > <= >=, brackets, and the functions
// SUM, IF, OR, ROUND and ISTEXT. Empty cells count as 0, as in Excel.

const FUNCTIONS = ["SUM", "IF", "OR", "ROUND", "ISTEXT"];

function tokenize(formula) {
  const pattern = /\s*(?:(\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+)|("(?:[^"]|"")*")|(\$?[A-Z]+\$?\d+(?::\$?[A-Z]+\$?\d+)?)|([A-Z]+)(?=\()|(TRUE|FALSE)|(<=|>=|<>|[-+*/^&=<>(),]))/y;
  const tokens = [];
  let at = 0;
  while (at < formula.length) {
    pattern.lastIndex = at;
    const m = pattern.exec(formula);
    assert.ok(m, `can't read the formula ${formula} from: ${formula.slice(at)}`);
    if (m[1] !== undefined) tokens.push({ kind: "number", value: Number(m[1]) });
    else if (m[2] !== undefined) tokens.push({ kind: "text", value: m[2].slice(1, -1).replace(/""/g, "\"") });
    else if (m[3] !== undefined) tokens.push({ kind: "ref", value: m[3] });
    else if (m[4] !== undefined) tokens.push({ kind: "function", value: m[4] });
    else if (m[5] !== undefined) tokens.push({ kind: "boolean", value: m[5] === "TRUE" });
    else tokens.push({ kind: "op", value: m[6] });
    at = pattern.lastIndex;
  }
  return tokens;
}

function columnNumber(letters) {
  return [...letters].reduce((n, letter) => n * 26 + letter.charCodeAt(0) - 64, 0);
}

function columnLetters(n) {
  let letters = "";
  for (; n > 0; n = Math.floor((n - 1) / 26)) {
    letters = String.fromCharCode(65 + ((n - 1) % 26)) + letters;
  }
  return letters;
}

// A reference moved as Excel moves it when the formula is used `down` rows and
// `across` columns away (conditional formatting): "$" parts stay put.
function shifted(ref, down, across) {
  const m = ref.match(/^(\$?)([A-Z]+)(\$?)(\d+)$/);
  const column = m[1] ? m[2] : columnLetters(columnNumber(m[2]) + across);
  const row = m[3] ? Number(m[4]) : Number(m[4]) + down;
  return column + row;
}

function asNumber(value) {
  if (value === undefined || value === "") return 0;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "number") return value;
  return NaN; // text in a sum: Excel's #VALUE!
}

function compare(a, b) {
  if (typeof a === "string" && typeof b === "string") {
    const x = a.toLowerCase();
    const y = b.toLowerCase(); // Excel compares text ignoring case
    return x < y ? -1 : x > y ? 1 : 0;
  }
  return asNumber(a) - asNumber(b);
}

function excelRound(value, places) {
  const scale = Math.pow(10, places);
  return Math.sign(value) * Math.round(Math.abs(value) * scale) / scale;
}

function createCalculator(sheet) {
  const typedOver = {}; // cells given a new value, as if typed in Excel
  let known = new Map();

  function valueOf(ref) {
    const plain = ref.replace(/\$/g, "");
    if (plain in typedOver) return typedOver[plain];
    if (known.has(plain)) return known.get(plain);
    const cell = sheet.cells[plain];
    const value = !cell ? undefined : cell.formula ? evaluate(cell.formula) : cell.value;
    known.set(plain, value);
    return value;
  }

  function rangeValues(range, down, across) {
    const [from, to] = range.split(":").map((ref) => shifted(ref, down, across).match(/^([A-Z]+)(\d+)$/));
    const values = [];
    for (let row = Number(from[2]); row <= Number(to[2]); row++) {
      for (let c = columnNumber(from[1]); c <= columnNumber(to[1]); c++) {
        values.push(valueOf(columnLetters(c) + row));
      }
    }
    return values;
  }

  // Works out a formula, as if it sat `down` rows and `across` columns from
  // where it was written.
  function evaluate(formula, down = 0, across = 0) {
    const tokens = tokenize(formula);
    let i = 0;
    const peek = () => tokens[i];
    const isOp = (...ops) => peek() && peek().kind === "op" && ops.includes(peek().value);
    const expect = (op) => {
      assert.ok(isOp(op), `expected ${op} in ${formula}`);
      i++;
    };

    function comparison() {
      let left = concatenation();
      while (isOp("=", "<>", "<", ">", "<=", ">=")) {
        const op = tokens[i++].value;
        const order = compare(left, concatenation());
        left = { "=": order === 0, "<>": order !== 0, "<": order < 0, ">": order > 0, "<=": order <= 0, ">=": order >= 0 }[op];
      }
      return left;
    }
    function concatenation() {
      let left = sum();
      while (isOp("&")) {
        i++;
        const right = sum();
        left = String(left === undefined ? "" : left) + String(right === undefined ? "" : right);
      }
      return left;
    }
    function sum() {
      let left = product();
      while (isOp("+", "-")) {
        const op = tokens[i++].value;
        const right = product();
        left = op === "+" ? asNumber(left) + asNumber(right) : asNumber(left) - asNumber(right);
      }
      return left;
    }
    function product() {
      let left = power();
      while (isOp("*", "/")) {
        const op = tokens[i++].value;
        const right = power();
        left = op === "*" ? asNumber(left) * asNumber(right) : asNumber(left) / asNumber(right);
      }
      return left;
    }
    function power() {
      let left = sign();
      while (isOp("^")) {
        i++;
        left = Math.pow(asNumber(left), asNumber(sign()));
      }
      return left;
    }
    function sign() {
      // In Excel a leading minus comes before ^: -2^2 is 4.
      if (isOp("-")) {
        i++;
        return -asNumber(sign());
      }
      if (isOp("+")) {
        i++;
        return asNumber(sign());
      }
      return single();
    }
    function single() {
      const token = tokens[i++];
      assert.ok(token, `formula ended early: ${formula}`);
      if (token.kind === "number" || token.kind === "text" || token.kind === "boolean") return token.value;
      if (token.kind === "ref") {
        assert.ok(!token.value.includes(":"), "a range is only used inside SUM");
        return valueOf(shifted(token.value, down, across));
      }
      if (token.kind === "function") return call(token.value);
      assert.equal(token.value, "(", `unexpected ${token.value} in ${formula}`);
      const inside = comparison();
      expect(")");
      return inside;
    }
    function call(name) {
      assert.ok(FUNCTIONS.includes(name), `the workbook uses ${name}, which these tests don't know`);
      expect("(");
      const args = [];
      while (!isOp(")")) {
        if (name === "SUM" && peek().kind === "ref" && peek().value.includes(":")) {
          args.push(rangeValues(tokens[i++].value, down, across));
        } else {
          args.push(comparison());
        }
        if (isOp(",")) i++;
      }
      expect(")");
      switch (name) {
        case "SUM": return args.flat().reduce((total, v) => total + (typeof v === "number" ? v : 0), 0);
        case "IF": return args[0] ? args[1] : args[2];
        case "OR": return args.some(Boolean);
        case "ROUND": return excelRound(asNumber(args[0]), asNumber(args[1]));
        case "ISTEXT": return typeof args[0] === "string";
      }
    }

    const answer = comparison();
    assert.equal(i, tokens.length, `couldn't read all of ${formula}`);
    return answer;
  }

  return {
    valueOf,
    evaluate,
    typeOver(ref, value) {
      typedOver[ref] = value;
      known = new Map(); // everything is worked out again, as in Excel
    },
  };
}

// The same number, give or take the last few digits of floating-point
// arithmetic, which Excel and JavaScript may do in a slightly different order.
function assertSame(actual, expected, where) {
  if (typeof expected === "number") {
    assert.equal(typeof actual, "number", `${where}: expected a number, got ${actual}`);
    assert.ok(Math.abs(actual - expected) <= 1e-9 * Math.max(1, Math.abs(expected)),
      `${where}: worked out ${actual}, expected ${expected}`);
  } else {
    assert.equal(actual, expected, where);
  }
}

// Workbooks covering each combination of options, and the awkward cases.
const FORMS = {
  "the example (one margin, growing perpetuity, end of year)": exampleForm(),
  "net cash instead of net debt": exampleForm({ netDebt: "-50" }),
  "a grid with impossible and unreliable cells": exampleForm({ discountRate: "5.0", terminalGrowthRate: "3.5" }),
  "yearly margins, exit multiple, mid-year": stage6Form(),
  "yearly margins, exit multiple, end of year": stage6Form({ midYear: false }),
  "yearly margins, growing perpetuity, mid-year": stage6Form({ terminalMethod: "growth" }),
  "an exit multiple low enough for impossible grid cells": stage6Form({ exitMultiple: "1.5" }),
};

// ---------- The Excel writer ----------

test("F1. The writer stores a formula with its answer, marks text answers, and asks Excel to recalculate", () => {
  const bytes = DcfXlsx.buildWorkbook({
    sheets: [{
      name: "Test",
      rows: [[
        { value: 2 },
        { formula: "A1*2", value: 4 },
        { formula: "IF(A1>1,\"big\",\"small\")", value: "big" },
        { formula: "A1+1" },
        { value: "=1+1" },
      ]],
    }],
  });
  const files = unzip(bytes);
  const xml = files["xl/worksheets/sheet1.xml"];
  assert.match(xml, /<c r="B1"><f>A1\*2<\/f><v>4<\/v><\/c>/);
  assert.match(xml, /<c r="C1" t="str"><f>IF\(A1&gt;1,&quot;big&quot;,&quot;small&quot;\)<\/f><v>big<\/v><\/c>/);
  assert.match(xml, /<c r="D1"><f>A1\+1<\/f><\/c>/, "a formula with no answer stored");
  assert.match(xml, /<c r="E1" t="inlineStr"><is><t xml:space="preserve">=1\+1<\/t><\/is><\/c>/, "typed text stays text");
  assert.match(files["xl/workbook.xml"], /<\/sheets><calcPr fullCalcOnLoad="1"\/><\/workbook>/);
});

test("F2. The writer adds conditional formatting, in the place Excel expects, with its own looks", () => {
  const bytes = DcfXlsx.buildWorkbook({
    sheets: [{
      name: "Test",
      rows: [[{ value: 1 }, { value: "n.m." }]],
      conditionalFormats: [{
        range: "A1:B1",
        rules: [
          { formula: "ISTEXT(A1)", style: { italic: false, color: "7F7F7F" }, stopIfTrue: true },
          { formula: "TRUE", style: { italic: true, bold: false, color: "000000" } },
        ],
      }],
    }],
  });
  const files = unzip(bytes);
  const xml = files["xl/worksheets/sheet1.xml"];
  assert.match(xml, /<\/sheetData><conditionalFormatting sqref="A1:B1">.*<\/conditionalFormatting><pageMargins/);
  assert.match(xml, /<cfRule type="expression" dxfId="0" priority="1" stopIfTrue="1"><formula>ISTEXT\(A1\)<\/formula><\/cfRule>/);
  assert.match(xml, /<cfRule type="expression" dxfId="1" priority="2"><formula>TRUE<\/formula><\/cfRule>/);
  assert.match(files["xl/styles.xml"],
    /<\/cellStyles><dxfs count="2"><dxf><font><i val="0"\/><color rgb="FF7F7F7F"\/><\/font><\/dxf><dxf><font><b val="0"\/><i val="1"\/><color rgb="FF000000"\/><\/font><\/dxf><\/dxfs><\/styleSheet>/);

  // A workbook without any keeps its styles as before.
  const plain = unzip(DcfXlsx.buildWorkbook({ sheets: [{ name: "Test", rows: [[{ value: 1 }]] }] }));
  assert.doesNotMatch(plain["xl/styles.xml"], /dxfs/);
  assert.doesNotMatch(plain["xl/worksheets/sheet1.xml"], /conditionalFormatting/);
});

// ---------- The DCF sheet ----------

test("F3. Every figure the tool works out is a formula; everything typed in is a plain blue value", () => {
  for (const [name, form] of Object.entries(FORMS)) {
    const sheet = download(form);
    let formulas = 0;
    for (const [ref, cell] of Object.entries(sheet.cells)) {
      if (cell.color === BLUE) {
        assert.equal(cell.formula, null, `${name}: ${ref} is typed in, so it's a value, not a formula`);
      } else if (typeof cell.value === "number") {
        assert.ok(cell.formula, `${name}: ${ref} (${cell.value}) is worked out, so it should be a formula`);
      }
      if (cell.formula) formulas++;
    }
    assert.ok(formulas > 60, `${name}: only ${formulas} formulas`);
  }
});

test("F4. Worked out from scratch, every formula gives the engine's own answer", () => {
  for (const [name, form] of Object.entries(FORMS)) {
    const sheet = download(form);
    const calculator = createCalculator(sheet);
    for (const [ref, cell] of Object.entries(sheet.cells)) {
      if (cell.formula) {
        assertSame(calculator.evaluate(cell.formula), cell.value, `${name}, ${ref} =${cell.formula}`);
      }
    }
    // And the stored answers are the engine's, so previews show the right numbers.
    const result = DcfEngine.calculateDcf(DcfConversions.toEngineInputs(form));
    assert.equal(sheet.cells["B" + rowOf(sheet, "Value per share")].value, result.valuePerShare, name);
  }
});

test("F5. The workbook is live: typing new inputs into it gives the same answers as a fresh download", () => {
  // Each pair has the same options, so the same layout; only numbers change.
  const pairs = [
    [exampleForm(), exampleForm({
      currentRevenue: "980", revenueGrowthRates: ["10", "6", "3.5", "-2", "1"], fcfMargin: "9.5",
      discountRate: "10.25", terminalGrowthRate: "2.75", netDebt: "-40", sharesOutstanding: "75",
    })],
    [stage6Form(), stage6Form({
      fcfMargins: ["8", "9", "10", "11", "15"], discountRate: "7.5", exitMultiple: "11.25", netDebt: "0",
    })],
    [stage6Form({ terminalMethod: "growth" }), stage6Form({
      terminalMethod: "growth", discountRate: "6.0", terminalGrowthRate: "5.5", sharesOutstanding: "200",
    })],
    [exampleForm(), exampleForm({ discountRate: "5.0", terminalGrowthRate: "3.5" })],
  ];
  for (const [before, after] of pairs) {
    const old = download(before);
    const fresh = download(after);
    const calculator = createCalculator(old);

    // Type every input of the fresh download into the old workbook.
    let typed = 0;
    for (const [ref, cell] of Object.entries(old.cells)) {
      if (cell.color === BLUE && typeof cell.value === "number") {
        assert.equal(fresh.cells[ref].color, BLUE, `${ref} is an input in both`);
        calculator.typeOver(ref, fresh.cells[ref].value);
        typed++;
      }
    }
    // At least revenue, five growth rates, a margin, the discount rate, the
    // terminal growth rate or exit multiple, net debt and shares.
    assert.ok(typed >= 11, `only ${typed} inputs typed`);

    for (const [ref, cell] of Object.entries(old.cells)) {
      if (cell.formula) {
        assertSame(calculator.valueOf(ref), fresh.cells[ref].value, `${ref} =${cell.formula}`);
      }
    }
  }
});

test("F6. The sensitivity grid's grey and grey italics follow edits, matching the engine", () => {
  const old = download(exampleForm());
  const after = exampleForm({ discountRate: "5.0", terminalGrowthRate: "3.5" });
  const fresh = download(after);
  const table = DcfEngine.sensitivityTable(DcfConversions.toEngineInputs(after));
  const calculator = createCalculator(old);
  for (const [ref, cell] of Object.entries(old.cells)) {
    if (cell.color === BLUE && typeof cell.value === "number") {
      calculator.typeOver(ref, fresh.cells[ref].value);
    }
  }

  assert.equal(old.conditional.length, 1);
  const { range, rules } = old.conditional[0];
  const [, firstColumn, firstRow] = range.match(/^([A-Z]+)(\d+):/);
  assert.deepEqual(rules.map((rule) => rule.look), [
    { italic: false, color: "7F7F7F" }, // n.m.
    { italic: true, color: "7F7F7F" },  // unreliable
    { italic: false, color: "000000" }, // everything else
  ]);
  const lookFor = { invalid: rules[0].look, unreliable: rules[1].look, ok: rules[2].look };

  let seen = new Set();
  table.grid.forEach((cells, r) => {
    cells.forEach((gridCell, c) => {
      // The first rule that's true for this cell decides its look.
      const rule = rules.find((candidate) => calculator.evaluate(candidate.formula, r, c));
      assert.deepEqual(rule.look, lookFor[gridCell.status], `row ${r + 1}, column ${c + 1} is ${gridCell.status}`);
      seen.add(gridCell.status);
      const ref = columnLetters(columnNumber(firstColumn) + c) + (Number(firstRow) + r);
      assertSame(calculator.valueOf(ref), gridCell.status === "invalid" ? "n.m." : gridCell.valuePerShare, ref);
    });
  });
  assert.deepEqual([...seen].sort(), ["invalid", "ok", "unreliable"], "every kind of cell was checked");

  // With an exit multiple there's no unreliable rule.
  const exitRules = download(stage6Form()).conditional[0].rules;
  assert.equal(exitRules.length, 2);
});

test("F7. A check line stays empty, and says what to fix if an edit in Excel makes the inputs impossible", () => {
  for (const [form, change, message] of [
    [exampleForm(), ["Terminal growth rate", 0.09], "Check: the terminal growth rate must be lower than the discount rate."],
    [exampleForm(), ["Discount rate (WACC)", -1], "Check: the discount rate must be above −100%."],
    [exampleForm(), ["Shares outstanding (millions)", 0], "Check: shares outstanding must be above zero."],
    [stage6Form(), ["Exit multiple (× year-5 FCF)", 0], "Check: the exit multiple must be above zero."],
  ]) {
    const sheet = download(form);
    // The check line is right under the assumptions, after shares outstanding.
    const check = "A" + (firstRowOf(sheet, "Shares outstanding (millions)") + 1);
    assert.ok(sheet.cells[check].formula, "the check line is a formula");
    assert.equal(sheet.cells[check].value, "", "empty when downloaded");

    const calculator = createCalculator(sheet);
    calculator.typeOver("B" + firstRowOf(sheet, change[0]), change[1]);
    assert.equal(calculator.valueOf(check), message);
  }
});

test("F8. Formulas use only common functions, and never contain anything typed on the page", () => {
  const result = DcfExports.buildValuationWorkbook(stage6Form(), "$", {
    date: DATE, scenarioName: "=HYPERLINK(\"http://example.com\")",
  });
  const sheet = readDcfSheet(result.bytes);
  assert.equal(sheet.cells.A2.value, "=HYPERLINK(\"http://example.com\")");
  assert.equal(sheet.cells.A2.formula, null, "the scenario name stays text");

  for (const [ref, cell] of Object.entries(sheet.cells)) {
    if (cell.formula) {
      assert.doesNotMatch(cell.formula, /HYPERLINK|example/, ref);
      for (const name of cell.formula.match(/[A-Z]+(?=\()/g) || []) {
        assert.ok(FUNCTIONS.includes(name), `${ref} uses ${name}`);
      }
    }
  }
  // The Scenarios sheet is each scenario as saved: plain values, no formulas.
  assert.doesNotMatch(sheet.files["xl/worksheets/sheet2.xml"], /<f>/);
});
