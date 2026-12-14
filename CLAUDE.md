# DCF valuation tool

A discounted cash flow (DCF) valuation web page, built in stages as a learning
project. It's public, as part of the owner's portfolio, and live at
https://edward-0109.github.io/dcf-tool/.

## How to work on this project

- **Plan first.** Before writing any code for a stage, explain the plan in plain
  English (what's added, which files change and why), then **wait for approval**.
  Flag anything that changes an earlier decision and offer a recommendation.
- **Big stages split in two:** "a" is logic with tests and no page changes; "b"
  connects it to the page.
- **After building:** run the tests, check the page in a browser (desktop, 375px
  and 320px phone widths, and opened straight from the file), then give a short
  **hand test** the owner can do themselves.
- **Save only when asked**, as one commit named like `Stage 6a: ...`, then push.
- Explain things plainly; avoid unexplained jargon.

## Rules

- **Ask before changing `src/dcf-engine.js`** or any existing test.
- **Never change a hand-checked expected value in a test.** If a test fails,
  fix the code.
- **Plain HTML, CSS and JavaScript.** No framework, no build step, no outside
  libraries: the page must work offline when `index.html` is opened as a local file.
- **Classic `<script>` tags, not modules** (browsers block modules on `file://`).
  Each file in `src/` works both ways: `module.exports` in Node, a global such as
  `DcfEngine` in the browser. Script order in `index.html` matters.
- **Full precision inside; round only for display.** The Excel export stores
  full-precision numbers and formats them.
- **Messages are plain English**, shown on the page, never in pop-ups.
- **Every colour, font size and spacing value is a variable** at the top of
  `src/styles.css`. The charts and the Excel file's colours follow the same idea.

## Files

| File | Job |
|---|---|
| `index.html` | The page's structure |
| `src/styles.css` | How it looks, including the phone and print layouts |
| `src/dcf-engine.js` | All the valuation maths and input checks (`calculateDcf`, `sensitivityTable`) |
| `src/conversions.js` | Typed text ↔ numbers, and display formatting |
| `src/scenarios.js` | Saved scenarios in the browser's localStorage |
| `src/xlsx-writer.js` | A small Excel (.xlsx) file writer |
| `src/exports.js` | The Excel workbook, and scenario backup and restore |
| `src/app.js` | Connects everything to the page; no maths |
| `tests/*.test.js` | Node tests for every file above except `app.js` |
| `README.md` | What visitors to the repository see first: keep it up to date |

## Commands

```bash
npm test          # all tests (Node's built-in test runner)
open index.html   # open the tool in the default browser
```

## Checking in a browser

- The preview server (`static-preview` in the parent folder's `.claude/launch.json`)
  serves `~/Claude`, so the page is at `http://localhost:8934/dcf-tool/index.html`.
  It caches old files: refresh them with `fetch(url, { cache: "reload" })`, then reload.
- To check the page as a local file, or print it to PDF, use headless Google
  Chrome. It only runs outside the Bash sandbox.

## Git and GitHub

- Public repository: `github.com/Edward-0109/dcf-tool`, branch `main`.
- Pushing uses a token saved in the macOS keychain. Push with
  `GIT_TERMINAL_PROMPT=0 git push`, and never ask for or handle the token.
- **Every push to `main` goes live.** GitHub Pages serves the `main` branch's
  root folder, and updates the site a minute or two after each push. So only
  push work that has passed its tests and browser checks, then check the live
  site too.
- Repository settings (visibility, Pages) are the owner's to change on github.com.
- `.claude/` (local preview settings) is kept out of git by `.git/info/exclude`.

## Where things stand

Done: stages 1 (engine), 2 (page and visuals), 3 (sensitivity table),
4 (scenarios), 5 (Excel export, print layout, scenario backups),
6a (yearly margins, mid-year discounting and an exit-multiple terminal value,
in the engine, conversions, scenarios and Excel export, with tests),
6b (the same on the page: margin row, mid-year tick box, terminal value method
choice, and the tables, notes, comparison and print layout that follow them),
7 (live formulas in the Excel export),
8 (published on GitHub Pages, with a README and a not-investment-advice footer).

Stage 7 decisions: on the DCF sheet every worked-out figure is a formula that
stores the engine's answer too (for previews), and Excel recalculates on
opening. Formulas are built only from cell positions, never from typed text.
Cash flow timing and terminal value method stay fixed for each download; the
sensitivity grid is live (with conditional formatting for its greys); the
Scenarios sheet keeps fixed numbers. `tests/excel-formulas.test.js` has a small
formula calculator that checks every formula against the engine.

Stage 6 rule: every new input is optional, and leaving it out gives exactly the
old result. That keeps the original tests, saved scenarios and backup files
(still version 1) working unchanged. The exit multiple is a multiple of year-5
free cash flow. The page opens scenarios saved before stage 6 through
`DcfConversions.completeForm`.

Possible next steps: more valuation models, each in its own public repository
with its own site, and later a portfolio page at `edward-0109.github.io` that
links to them all.
