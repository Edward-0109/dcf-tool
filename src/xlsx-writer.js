// A small Excel (.xlsx) writer, with no outside library.
//
// An .xlsx file is a zip folder of XML text files: one for the workbook, one
// per sheet, and one listing the cell styles. This file builds those XML files
// and packs them into a zip. It knows nothing about valuations; exports.js
// decides what goes in each cell.
//
// buildWorkbook({ sheets }) returns the file's bytes (a Uint8Array). Each sheet:
//   {
//     name: "DCF",
//     rows: [ [cell, cell, ...], ... ],   one array per row; null = empty cell
//     columns: [{ minWidth: 10 }, ...],   optional, per column
//     freezeRows: 3,                      optional: rows kept in view when scrolling
//     landscape: true,                    optional: print sideways, fitted to one page wide
//     conditionalFormats: [...],          optional: see below
//   }
// and each cell: { value, formula, style, spill }
//   value:   a number or text (leave it out for a cell that only has a style)
//   formula: optional Excel formula, without the leading "=", such as "B5*(1+C4)".
//            `value` is then the formula's answer, shown by anything that
//            doesn't recalculate (previews); Excel works it out again on opening.
//            Only code writes formulas: typed text always goes in `value`, and
//            is stored as text even if it starts with "=".
//   style:   { bold, italic, size, color, fill, numFmt, align, indent, borderTop, borderBottom }
//            colours are hex like "1D4F91"; borders are "thin" or "double"
//   spill:   true for long text that may run into the empty cells on its right
//            (it doesn't widen its column)
//
// Conditional formatting changes how cells look depending on their values, and
// keeps doing so as the spreadsheet recalculates. Each entry:
//   { range: "B40:F44", rules: [{ formula, style, stopIfTrue }, ...] }
//   formula: true/false for the range's top-left cell, such as "ISTEXT(B40)";
//            Excel shifts it for every other cell, as when a formula is copied
//   style:   { bold, italic, color }: true or false for bold and italic, so a
//            rule can also turn them off
//   rules are tried in order; stopIfTrue skips the later rules for that cell
//
// Works in two places without changes: require() in Node, a <script> tag in a page.

(function () {
  "use strict";

  const encoder = new TextEncoder();
  const DEFAULT_FONT = { size: 11, color: "000000" };
  const BORDER_COLOR = "000000";

  // ---------- Text ----------

  // Makes text safe inside XML. Control characters that XML forbids are removed.
  function xmlText(text) {
    return String(text)
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  // Column 0 -> "A", 25 -> "Z", 26 -> "AA".
  function columnName(index) {
    let name = "";
    for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
      name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
    }
    return name;
  }

  // A number in full: the shortest text that turns back into exactly the same number.
  function numberText(value) {
    return value === 0 ? "0" : String(value); // "0" rather than "-0"
  }

  // ---------- Styles ----------
  // Excel stores each distinct font, fill, border and number format once, and
  // each cell points at a combination of them. This collects those as cells use them.

  function createStyleBook() {
    const numFmts = [];                         // custom number formats, from id 164
    const fonts = [fontXml({})];                // the default font comes first
    const fills = [
      "<fill><patternFill patternType=\"none\"/></fill>",
      "<fill><patternFill patternType=\"gray125\"/></fill>", // Excel requires these two
    ];
    const borders = ["<border><left/><right/><top/><bottom/><diagonal/></border>"];
    const xfs = ["<xf numFmtId=\"0\" fontId=\"0\" fillId=\"0\" borderId=\"0\" xfId=\"0\"/>"];
    const known = new Map();                    // style already seen -> its number
    const dxfs = [];                            // looks used by conditional formatting

    function indexOf(list, xml) {
      let index = list.indexOf(xml);
      if (index === -1) {
        list.push(xml);
        index = list.length - 1;
      }
      return index;
    }

    function fontXml(style) {
      return "<font>" +
        (style.bold ? "<b/>" : "") +
        (style.italic ? "<i/>" : "") +
        "<sz val=\"" + (style.size || DEFAULT_FONT.size) + "\"/>" +
        "<color rgb=\"FF" + (style.color || DEFAULT_FONT.color) + "\"/>" +
        "<name val=\"Calibri\"/><family val=\"2\"/></font>";
    }

    function borderSide(side, kind) {
      return kind
        ? "<" + side + " style=\"" + kind + "\"><color rgb=\"FF" + BORDER_COLOR + "\"/></" + side + ">"
        : "<" + side + "/>";
    }

    // The style number for a cell, adding the style to the book if it's new.
    function id(style) {
      if (!style) {
        return 0;
      }
      const key = JSON.stringify(style);
      if (known.has(key)) {
        return known.get(key);
      }

      let numFmtId = 0;
      if (style.numFmt) {
        let entry = numFmts.find(function (f) {
          return f.code === style.numFmt;
        });
        if (!entry) {
          entry = { id: 164 + numFmts.length, code: style.numFmt };
          numFmts.push(entry);
        }
        numFmtId = entry.id;
      }
      const fontId = indexOf(fonts, fontXml(style));
      const fillId = style.fill
        ? indexOf(fills, "<fill><patternFill patternType=\"solid\"><fgColor rgb=\"FF" + style.fill +
            "\"/><bgColor indexed=\"64\"/></patternFill></fill>")
        : 0;
      const borderId = indexOf(borders, "<border><left/><right/>" +
        borderSide("top", style.borderTop) + borderSide("bottom", style.borderBottom) + "<diagonal/></border>");

      const alignment = style.align || style.indent
        ? "<alignment" +
          (style.align ? " horizontal=\"" + style.align + "\"" : "") +
          (style.indent ? " indent=\"" + style.indent + "\"" : "") + "/>"
        : "";
      xfs.push(
        "<xf numFmtId=\"" + numFmtId + "\" fontId=\"" + fontId + "\" fillId=\"" + fillId +
          "\" borderId=\"" + borderId + "\" xfId=\"0\" applyNumberFormat=\"1\" applyFont=\"1\"" +
          " applyFill=\"1\" applyBorder=\"1\" applyAlignment=\"1\">" + alignment + "</xf>"
      );
      known.set(key, xfs.length - 1);
      return xfs.length - 1;
    }

    // The number of a conditional formatting look, adding it if it's new.
    // Only what's given changes: bold and italic can be turned on or off.
    function conditionalId(style) {
      const font =
        (style.bold === undefined ? "" : "<b val=\"" + (style.bold ? 1 : 0) + "\"/>") +
        (style.italic === undefined ? "" : "<i val=\"" + (style.italic ? 1 : 0) + "\"/>") +
        (style.color ? "<color rgb=\"FF" + style.color + "\"/>" : "");
      return indexOf(dxfs, "<dxf><font>" + font + "</font></dxf>");
    }

    function xml() {
      const formats = numFmts.length === 0 ? "" :
        "<numFmts count=\"" + numFmts.length + "\">" + numFmts.map(function (f) {
          return "<numFmt numFmtId=\"" + f.id + "\" formatCode=\"" + xmlText(f.code) + "\"/>";
        }).join("") + "</numFmts>";
      return "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n" +
        "<styleSheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\">" +
        formats +
        "<fonts count=\"" + fonts.length + "\">" + fonts.join("") + "</fonts>" +
        "<fills count=\"" + fills.length + "\">" + fills.join("") + "</fills>" +
        "<borders count=\"" + borders.length + "\">" + borders.join("") + "</borders>" +
        "<cellStyleXfs count=\"1\"><xf numFmtId=\"0\" fontId=\"0\" fillId=\"0\" borderId=\"0\"/></cellStyleXfs>" +
        "<cellXfs count=\"" + xfs.length + "\">" + xfs.join("") + "</cellXfs>" +
        "<cellStyles count=\"1\"><cellStyle name=\"Normal\" xfId=\"0\" builtinId=\"0\"/></cellStyles>" +
        (dxfs.length === 0 ? "" : "<dxfs count=\"" + dxfs.length + "\">" + dxfs.join("") + "</dxfs>") +
        "</styleSheet>";
    }

    return { id: id, conditionalId: conditionalId, xml: xml };
  }

  // ---------- Sheets ----------

  // Roughly how many characters wide a cell's content is, to size its column.
  function contentWidth(cell) {
    if (cell.value === undefined || cell.value === null || cell.spill) {
      return 0;
    }
    if (typeof cell.value === "number") {
      // Digits before the point, plus separators, decimals, brackets and a symbol.
      const whole = String(Math.round(Math.abs(cell.value))).length;
      return whole + Math.floor((whole - 1) / 3) + 6;
    }
    const scale = (cell.style && cell.style.bold ? 1.1 : 1) *
      ((cell.style && cell.style.size) || DEFAULT_FONT.size) / DEFAULT_FONT.size;
    return String(cell.value).length * scale;
  }

  function columnWidths(sheet) {
    const count = sheet.rows.reduce(function (most, row) {
      return Math.max(most, row.length);
    }, (sheet.columns || []).length);
    const widths = [];
    for (let c = 0; c < count; c++) {
      let widest = 0;
      sheet.rows.forEach(function (row) {
        if (row[c]) {
          widest = Math.max(widest, contentWidth(row[c]));
        }
      });
      const minimum = ((sheet.columns || [])[c] || {}).minWidth || 8;
      widths.push(Math.max(minimum, Math.ceil(widest + 2))); // a little breathing room
    }
    return widths;
  }

  function cellXml(cell, reference, styles) {
    const styleId = styles.id(cell.style);
    const s = styleId ? " s=\"" + styleId + "\"" : "";
    if (cell.formula !== undefined) {
      return formulaXml(cell, reference, s);
    }
    if (cell.value === undefined || cell.value === null) {
      return "<c r=\"" + reference + "\"" + s + "/>";
    }
    if (typeof cell.value === "number") {
      return Number.isFinite(cell.value)
        ? "<c r=\"" + reference + "\"" + s + "><v>" + numberText(cell.value) + "</v></c>"
        : "<c r=\"" + reference + "\"" + s + "/>";
    }
    // Text is stored as text, never as a formula, even if it starts with "=".
    return "<c r=\"" + reference + "\"" + s + " t=\"inlineStr\"><is><t xml:space=\"preserve\">" +
      xmlText(cell.value) + "</t></is></c>";
  }

  // A formula, with its answer: t="str" marks an answer that is text.
  function formulaXml(cell, reference, s) {
    const formula = "<f>" + xmlText(cell.formula) + "</f>";
    if (typeof cell.value === "number" && Number.isFinite(cell.value)) {
      return "<c r=\"" + reference + "\"" + s + ">" + formula + "<v>" + numberText(cell.value) + "</v></c>";
    }
    if (typeof cell.value === "string") {
      return "<c r=\"" + reference + "\"" + s + " t=\"str\">" + formula + "<v>" + xmlText(cell.value) + "</v></c>";
    }
    return "<c r=\"" + reference + "\"" + s + ">" + formula + "</c>"; // no answer stored
  }

  // Each rule needs a different priority across the sheet: 1 is tried first.
  function conditionalFormattingXml(sheet, styles) {
    let priority = 0;
    return (sheet.conditionalFormats || []).map(function (format) {
      return "<conditionalFormatting sqref=\"" + format.range + "\">" + format.rules.map(function (rule) {
        priority += 1;
        return "<cfRule type=\"expression\" dxfId=\"" + styles.conditionalId(rule.style) +
          "\" priority=\"" + priority + "\"" + (rule.stopIfTrue ? " stopIfTrue=\"1\"" : "") + ">" +
          "<formula>" + xmlText(rule.formula) + "</formula></cfRule>";
      }).join("") + "</conditionalFormatting>";
    }).join("");
  }

  function sheetXml(sheet, styles) {
    const freeze = sheet.freezeRows
      ? "<pane ySplit=\"" + sheet.freezeRows + "\" topLeftCell=\"A" + (sheet.freezeRows + 1) +
        "\" activePane=\"bottomLeft\" state=\"frozen\"/>" +
        "<selection pane=\"bottomLeft\" activeCell=\"A" + (sheet.freezeRows + 1) +
        "\" sqref=\"A" + (sheet.freezeRows + 1) + "\"/>"
      : "";
    const cols = columnWidths(sheet).map(function (width, c) {
      return "<col min=\"" + (c + 1) + "\" max=\"" + (c + 1) + "\" width=\"" + width + "\" customWidth=\"1\"/>";
    }).join("");
    const rows = sheet.rows.map(function (row, r) {
      const cells = row.map(function (cell, c) {
        return cell ? cellXml(cell, columnName(c) + (r + 1), styles) : "";
      }).join("");
      return cells ? "<row r=\"" + (r + 1) + "\">" + cells + "</row>" : "";
    }).join("");

    return "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n" +
      "<worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"" +
      " xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\">" +
      (sheet.landscape ? "<sheetPr><pageSetUpPr fitToPage=\"1\"/></sheetPr>" : "") +
      "<sheetViews><sheetView showGridLines=\"0\" workbookViewId=\"0\">" + freeze + "</sheetView></sheetViews>" +
      "<sheetFormatPr defaultRowHeight=\"15\"/>" +
      (cols ? "<cols>" + cols + "</cols>" : "") +
      "<sheetData>" + rows + "</sheetData>" +
      conditionalFormattingXml(sheet, styles) +
      "<pageMargins left=\"0.5\" right=\"0.5\" top=\"0.75\" bottom=\"0.75\" header=\"0.3\" footer=\"0.3\"/>" +
      (sheet.landscape ? "<pageSetup orientation=\"landscape\" fitToWidth=\"1\" fitToHeight=\"0\"/>" : "") +
      "</worksheet>";
  }

  // ---------- Zip ----------
  // The files are stored as they are (not compressed), which every zip reader,
  // Excel included, accepts.

  const CRC_TABLE = (function () {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      table[n] = c >>> 0;
    }
    return table;
  })();

  // A checksum zip readers use to confirm each file arrived intact.
  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  }

  const DOS_DATE = 33;      // 1 January 1980, the earliest date a zip can hold
  const UTF8_NAMES = 0x0800;

  function zip(files) {
    const pieces = [];
    const directory = [];
    let offset = 0;

    files.forEach(function (file) {
      const name = encoder.encode(file.name);
      const data = encoder.encode(file.text);
      const crc = crc32(data);

      const local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034b50, true); // "local file" marker
      local.setUint16(4, 20, true);         // zip version needed
      local.setUint16(6, UTF8_NAMES, true);
      local.setUint16(8, 0, true);          // stored, not compressed
      local.setUint16(10, 0, true);         // time
      local.setUint16(12, DOS_DATE, true);
      local.setUint32(14, crc, true);
      local.setUint32(18, data.length, true);
      local.setUint32(22, data.length, true);
      local.setUint16(26, name.length, true);
      local.setUint16(28, 0, true);
      pieces.push(new Uint8Array(local.buffer), name, data);

      const entry = new DataView(new ArrayBuffer(46));
      entry.setUint32(0, 0x02014b50, true); // "directory entry" marker
      entry.setUint16(4, 20, true);
      entry.setUint16(6, 20, true);
      entry.setUint16(8, UTF8_NAMES, true);
      entry.setUint16(10, 0, true);
      entry.setUint16(12, 0, true);
      entry.setUint16(14, DOS_DATE, true);
      entry.setUint32(16, crc, true);
      entry.setUint32(20, data.length, true);
      entry.setUint32(24, data.length, true);
      entry.setUint16(28, name.length, true);
      entry.setUint32(42, offset, true);    // where this file starts
      directory.push(new Uint8Array(entry.buffer), name);

      offset += 30 + name.length + data.length;
    });

    const directorySize = directory.reduce(function (total, piece) {
      return total + piece.length;
    }, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);     // "end of zip" marker
    end.setUint16(8, files.length, true);
    end.setUint16(10, files.length, true);
    end.setUint32(12, directorySize, true);
    end.setUint32(16, offset, true);

    const all = pieces.concat(directory, [new Uint8Array(end.buffer)]);
    const bytes = new Uint8Array(offset + directorySize + 22);
    let at = 0;
    all.forEach(function (piece) {
      bytes.set(piece, at);
      at += piece.length;
    });
    return bytes;
  }

  // ---------- The workbook ----------

  const XML_HEAD = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n";
  const SPREADSHEET = "application/vnd.openxmlformats-officedocument.spreadsheetml.";

  function buildWorkbook(workbook) {
    const styles = createStyleBook();
    const sheets = workbook.sheets.map(function (sheet) {
      return sheetXml(sheet, styles); // fills the style book as it goes
    });

    const files = [
      {
        name: "[Content_Types].xml",
        text: XML_HEAD +
          "<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\">" +
          "<Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/>" +
          "<Default Extension=\"xml\" ContentType=\"application/xml\"/>" +
          "<Override PartName=\"/xl/workbook.xml\" ContentType=\"" + SPREADSHEET + "sheet.main+xml\"/>" +
          "<Override PartName=\"/xl/styles.xml\" ContentType=\"" + SPREADSHEET + "styles+xml\"/>" +
          sheets.map(function (_, i) {
            return "<Override PartName=\"/xl/worksheets/sheet" + (i + 1) + ".xml\" ContentType=\"" +
              SPREADSHEET + "worksheet+xml\"/>";
          }).join("") +
          "</Types>",
      },
      {
        name: "_rels/.rels",
        text: XML_HEAD +
          "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">" +
          "<Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"xl/workbook.xml\"/>" +
          "</Relationships>",
      },
      {
        name: "xl/workbook.xml",
        text: XML_HEAD +
          "<workbook xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"" +
          " xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\">" +
          "<bookViews><workbookView/></bookViews><sheets>" +
          workbook.sheets.map(function (sheet, i) {
            return "<sheet name=\"" + xmlText(sheet.name) + "\" sheetId=\"" + (i + 1) + "\" r:id=\"rId" + (i + 1) + "\"/>";
          }).join("") +
          // Excel works every formula out again when it opens the file.
          "</sheets><calcPr fullCalcOnLoad=\"1\"/></workbook>",
      },
      {
        name: "xl/_rels/workbook.xml.rels",
        text: XML_HEAD +
          "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">" +
          sheets.map(function (_, i) {
            return "<Relationship Id=\"rId" + (i + 1) + "\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet\" Target=\"worksheets/sheet" + (i + 1) + ".xml\"/>";
          }).join("") +
          "<Relationship Id=\"rId" + (sheets.length + 1) + "\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles\" Target=\"styles.xml\"/>" +
          "</Relationships>",
      },
      { name: "xl/styles.xml", text: styles.xml() },
    ].concat(sheets.map(function (text, i) {
      return { name: "xl/worksheets/sheet" + (i + 1) + ".xml", text: text };
    }));

    return zip(files);
  }

  const DcfXlsx = { buildWorkbook: buildWorkbook };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = DcfXlsx;
  } else {
    globalThis.DcfXlsx = DcfXlsx;
  }
})();
