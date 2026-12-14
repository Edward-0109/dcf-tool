# DCF valuation tool

A discounted cash flow (DCF) model that runs in the browser. Enter a five-year
forecast and it values the business and works out a value per share, with a
sensitivity table, saved scenarios and an Excel export whose formulas stay live.

**Use it here: https://edward-0109.github.io/dcf-tool/**

It opens with an illustrative example company, Example Industrials plc. Replace
its figures with your own.

## What it does

- **Five-year forecast:** revenue growth and free cash flow margin for each
  year, then each year's free cash flow and its present value.
- **Discounting:** at a discount rate (WACC), from the end of each year or
  mid-year.
- **Terminal value:** a growing perpetuity or an exit multiple of year-5 free
  cash flow, each with the other method's equivalent shown as a cross-check.
- **From enterprise value to value per share:** less net debt (or plus net
  cash), divided by shares outstanding.
- **Sensitivity table:** value per share for 25 combinations of discount rate
  and terminal growth rate (or exit multiple), flagging combinations that
  can't be calculated or swing wildly.
- **Charts:** free cash flow against its present value, year by year, and how
  much of the value comes from the terminal value.
- **Scenarios:** save sets of assumptions, compare them side by side, and back
  them up to a file. They stay in your own browser; nothing is sent anywhere.
- **Excel export:** the valuation as a workbook built like an analyst's model:
  typed inputs in blue, and every worked-out figure a live formula, so
  changing an assumption in Excel updates everything.
- **Print and phone layouts:** prints as a clean report (or PDF), and works on
  screens down to 320px wide.

## How it's built

- Plain HTML, CSS and JavaScript: no framework, no libraries, no build step and
  no server. Opening `index.html` straight from the folder works offline.
- The valuation maths lives in one file, `src/dcf-engine.js`, kept separate from
  the page, and checks every input with plain-English messages.
- Calculations use full precision; figures are rounded only for display.
- 100 tests use Node.js's built-in test runner, with expected values worked out
  by hand. The Excel tests work out every formula in the exported workbook and
  check it against the engine.
- Built in stages, each planned first and then tested, with AI assistance
  (Claude). The commit history shows each stage.

| File | Job |
|---|---|
| `index.html` | The page's structure |
| `src/styles.css` | How it looks, including the phone and print layouts |
| `src/dcf-engine.js` | The valuation maths and input checks |
| `src/conversions.js` | Typed text to numbers, and display formatting |
| `src/scenarios.js` | Saved scenarios in the browser |
| `src/xlsx-writer.js` | A small Excel (.xlsx) file writer |
| `src/exports.js` | The Excel workbook, and scenario backups |
| `src/app.js` | Connects everything to the page |
| `tests/` | The tests |

## Running it yourself

Download or clone the repository and open `index.html` in a browser.

To run the tests (needs Node.js 22 or later):

```bash
npm test
```

## Disclaimer

For learning and illustration only; not investment advice. A DCF's answer
depends entirely on its assumptions.
