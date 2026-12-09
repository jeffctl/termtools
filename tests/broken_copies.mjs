// Shows that the tests catch what they are for. It makes copies of the page in a scratch folder, breaks each copy in one known way,
// and runs the matching test on it. Every broken copy must fail its test. The page in this folder is never touched.
// Run: node tests/broken_copies.mjs <scratch folder>
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, "..");
const SCRATCH = process.argv[2];
if (!SCRATCH) { console.log("give a scratch folder"); process.exit(2); }

// name, which test, what is broken, the text to find, the text put in its place
const BREAKS = [
  ["engine_overlap", "engine", "the search for the middle stops one step early, so the answer is no longer the shortest",
    "if (t >= 0 && x + t >= N) return [xs, xs - k, x, y]; }", "if (t >= 0 && x + t >= N - 1) return [xs, xs - k, x, y]; }"],
  ["engine_pairing", "engine", "any two lines are paired, alike or not", "var PAIR_MIN = 0.5;", "var PAIR_MIN = 0;"],
  ["engine_lastline", "engine", "a final line break makes one more line", "if (start < len) lines.push(text.substring(start));", "lines.push(text.substring(start));"],
  ["engine_same_as_changed", "engine", "after the work budget runs out, equal lines are called changed",
    "rows.push({ t: ia[pa] === ib[pb] ? SAME : CHANGED, a: pa, b: pb });", "rows.push({ t: CHANGED, a: pa, b: pb });"],
  ["engine_comment_numbers", "engine", "with comments left out, a line is numbered by its place among the kept lines",
    "function numOf(S, i) { return S.nums ? S.nums[i] : i + 1; }", "function numOf(S, i) { return i + 1; }"],
  ["engine_comment_quotes", "engine", "three backticks inside a quoted string are cut out as a comment", "spl: { blocks: [TICKS, MACRO], quotes: true,", "spl: { blocks: [TICKS, MACRO], quotes: false,"],
  ["engine_comment_span", "engine", "a comment that runs over several lines is cut on its first line only", "          if (!hit) { p = L.length; break; }", "          if (!hit) { p = L.length; blk = null; break; }"],
  ["page_markup", "browser", "pasted text is put into the page as markup",
    "if (!sg.m && !sg.g) txt.appendChild(document.createTextNode(sg.s));", "if (!sg.m && !sg.g) txt.insertAdjacentHTML('beforeend', sg.s);"],
  ["page_beacon", "browser", "the page calls out when it compares", "    showMessage('');\n    function run() {", "    showMessage('');\n    new Image().src = 'http://127.0.0.1:9/seen.png';\n    function run() {"],
  ["page_storage", "browser", "the page keeps the first text in browser storage", "    showMessage('');\n    function run() {", "    showMessage('');\n    localStorage.setItem('last', ta);\n    function run() {"],
  ["page_tint", "browser", "the picture tints the wrong side",
    "g.fillStyle = tint === 'del' ? C.delTint : tint === 'ins' ? C.insTint : C.none;", "g.fillStyle = tint === 'del' ? C.insTint : tint === 'ins' ? C.delTint : C.none;"],
  ["page_layout", "browser", "the two boxes are stacked at every width", ".inputs { display: grid; grid-template-columns: 1fr 1fr; }", ".inputs { display: grid; grid-template-columns: 1fr; }"],
  ["page_borders", "browser", "the first box no longer puts its name and its caption on the border", 'id="paneA" box-="square" shear-="both"', 'id="paneA" box-="square"'],
  ["page_focus", "browser", "the fields on the command line show no focus mark",
    'input[type="text"]:focus-visible, input[type="number"]:focus-visible, select:focus-visible { background-color: var(--background2); box-shadow: inset 0 -2px 0 var(--accent); }', ""],
  ["page_scroll", "browser", "Compare no longer scrolls to the result", "      $('result').scrollIntoView({ block: 'start' });\n", ""],
  ["page_filled", "browser", "Swap is drawn as a second filled button", 'id="swap" class="tb" size-="small" variant-="background0"', 'id="swap" size-="small" variant-="foreground0"'],
  ["engine_gaps", "engine", "removed and added lines are drawn one to a row again, each beside an empty half", "      if (!is(i, REMOVED)) {", "      if (true) {"],
  ["page_guard", "browser", "a failure while a result is drawn is no longer caught", "      try { render(); } catch (e) { failed(drawError(e)); return; }", "      render();"],
  ["fuzz_extra_line", "fuzz", "in a replaced run, the line one side has more of is not drawn", "        else out.push(rows[items[i + p < j ? i + p : j + p]]);", ""],
  ["page_comments", "browser", "the page does not hand the comments choice to the comparison", " comments: $('optComments').value,", ""],
  ["page_wrap", "browser", "the two boxes no longer wrap a long line",
    "background-color: transparent; white-space: pre-wrap; overflow-wrap: anywhere; box-shadow: none; }", "background-color: transparent; white-space: pre; box-shadow: none; }"],
  ["static_tells", "static", "an emoji, a long dash, a semicolon in a sentence and an outside address are added to the page",
    "runs in this page only: nothing is sent, nothing is saved", "runs in this page only \u{1F680} \u{2014} nothing is sent; see https://example.com/help"],
  ["static_library", "static", "one color inside the WebTUI block is edited", "--background0: #fff;", "--background0: #ffe;"],
  ["static_theme", "static", "the page asks for the plain dark theme of the library", 'data-webtui-theme="catppuccin-mocha"', 'data-webtui-theme="dark"'],
];
const TEST = { engine: "engine_test.mjs", browser: "browser_test.mjs", fuzz: "fuzz_test.mjs", static: "static_check.mjs" };

let missed = 0;
for (const [name, kind, what, find, put] of BREAKS) {
  const dir = path.join(SCRATCH, name);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, "tests"), { recursive: true });
  for (const f of fs.readdirSync(HERE)) if (f.endsWith(".mjs")) fs.copyFileSync(path.join(HERE, f), path.join(dir, "tests", f));
  fs.copyFileSync(path.join(ROOT, "THIRD_PARTY_NOTICES.md"), path.join(dir, "THIRD_PARTY_NOTICES.md"));
  const src = fs.readFileSync(path.join(ROOT, "pastediff.html"), "utf8");
  if (!src.includes(find)) { console.log(`MISSED  ${name}: the line to break was not found`); missed++; continue; }
  fs.writeFileSync(path.join(dir, "pastediff.html"), src.replace(find, put));
  const args = [path.join(dir, "tests", TEST[kind])].concat(kind === "static" ? [] : [path.join(dir, "out")]);
  const r = spawnSync("node", args, { encoding: "utf8", timeout: 240000, cwd: dir });
  const fails = (r.stdout.match(/^FAIL .*$/gm) || []);
  const caught = r.status !== 0 && fails.length > 0;
  if (!caught) missed++;
  console.log(`${caught ? "CAUGHT" : "MISSED"}  ${name}: ${what}. ${TEST[kind]} exit ${r.status}, ${fails.length} checks failed${fails.length ? ", first: " + fails[0].slice(6, 150) : ""}`);
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log(`\n${BREAKS.length - missed} of ${BREAKS.length} broken copies were caught.`);
process.exit(missed ? 1 : 0);
