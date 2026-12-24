// Shows that the tests of edgehash.html catch what they are for. It makes copies of the page in a scratch folder, breaks
// each copy in one known way, and runs the matching test on it. Every broken copy must fail its test. The page in this
// folder is never touched.
// Run: node tests/edgehash_broken.mjs <scratch folder>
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
  ["hex_upper", "engine", "the hash is written in capital letters", "bytes[i].toString(16);", "bytes[i].toString(16).toUpperCase();"],
  ["hex_spaces", "engine", "a space stands between each pair of hex characters", "out += (bytes[i] < 16 ? '0' : '')", "out += (i ? ' ' : '') + (bytes[i] < 16 ? '0' : '')"],
  ["hex_no_zero", "engine", "a byte under 16 is written as one character", "out += (bytes[i] < 16 ? '0' : '')", "out += ''"],
  ["base64_alphabet", "engine", "the last two characters of the alphabet are those of the URL form", "0123456789+/';", "0123456789-_';"],
  ["base64_padding", "engine", "the bytes that stand for padding are kept", "    out.length -= pad;\n", ""],
  ["base64_loose", "engine", "text of a length that is not whole Base64 is decoded anyway", "if (n === 0 || n % 4 !== 0 || ", "if (n === 0 || "],
  ["length_any", "engine", "a value of any length is passed as a SHA256", "if (bytes.length !== 32) return", "if (bytes.length === 0) return"],
  ["version_second", "engine", "the second version of a file name is taken as the version", "version: m[3], second: m[4] || ''", "version: m[4] || m[3], second: m[4] || ''"],
  ["address_path", "engine", "the address stops at the version and so does not ask for the file list", "'/versions/' + version + '/files'", "'/versions/' + version"],
  ["address_name", "engine", "any text is taken as a name, a slash included", "var NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;", "var NAME = /^[^]+$/;"],
  ["address_host", "engine", "the address points at another host", "https://msedge.api.cdp.microsoft.com/api/v2/", "https://msedge.api.cdp.example.com/api/v2/"],
  ["labels_off", "engine", "text that is not whole JSON is no longer read by its labels", "      out.push({ file: name, size: z ? Number(z[1]) : null, b64: value });\n", ""],
  ["labels_mixed", "engine", "by labels, a hash takes the first file name of the text, not its own", "      seg = text.slice(from, m.index);", "      seg = text.slice(0, m.index).slice(0, text.indexOf('\"SizeInBytes\"') + 40);"],
  ["page_named", "browser", "the first row is marked as the file of the alert, whatever its name",
    "function isNamed(f) { return !!alertRead && !!f.file && f.file.toLowerCase() === alertRead.file.toLowerCase(); }", "function isNamed(f) { return !!alertRead && cur.files[0] === f; }"],
  ["page_markup", "browser", "a file name is put into the page as markup",
    "cell[0].appendChild(document.createTextNode(f.file || (cur.how === 'value' ? 'the value pasted' : 'no file name')));", "cell[0].insertAdjacentHTML('beforeend', f.file || 'no file name');"],
  ["page_calls_out", "browser", "the page asks the service itself when Open is pressed", "    link = document.createElement('a');", "    new Image().src = a.url;\n    link = document.createElement('a');"],
  ["page_storage", "browser", "the page keeps the pasted answer in browser storage", "    cur = r;\n    showMessage('');", "    cur = r;\n    localStorage.setItem('last', $('answerText').value);\n    showMessage('');"],
  ["page_opener", "browser", "the tab that is opened can reach back to this page and is told where it came from", "    link.rel = 'noopener noreferrer';\n", ""],
  ["page_same_tab", "browser", "the address replaces this page in place of opening a tab", "    link.target = '_blank';\n", ""],
  ["page_stale", "browser", "a refused paste leaves the result of the answer before it on the page", "    cur = null;\n    $('result').hidden = true;\n    showMessage(text);", "    cur = null;\n    showMessage(text);"],
  ["page_copy_row", "browser", "every Copy button copies the hash of the first row", "button.addEventListener('click', function () { copy(f.hex, label, 'status', hx); });", "button.addEventListener('click', function () { copy(cur.files[0].hex, label, 'status', hx); });"],
  ["page_alert_off", "browser", "the text of the alert no longer sets the version", "      $('optVersion').value = r.version;\n", ""],
  ["page_wide", "browser", "the table no longer wraps, so a narrow window scrolls sideways", "table.files { width: 100%; border-collapse: collapse; }", "table.files { width: 100%; border-collapse: collapse; white-space: nowrap; }"],
  ["page_focus", "browser", "Open stays on with no version set", "    $('open').disabled = !a.url;\n", ""],
  ["static_tells", "static", "an emoji, a long dash, a semicolon in a sentence and a second address are added to the page",
    "sends nothing itself and saves nothing: you open the address", "sends nothing itself \u{1F680} \u{2014} saves nothing; see https://example.com/help: you open the address"],
  ["static_library", "static", "one color inside the WebTUI block is edited", "--background0: #fff;", "--background0: #ffe;"],
  ["static_shell", "static", "one size inside the shared look is edited", "  --font-size: 15px;", "  --font-size: 16px;"],
  ["static_theme", "static", "the page asks for the plain dark theme of the library", 'data-webtui-theme="catppuccin-mocha"', 'data-webtui-theme="dark"'],
  ["static_policy", "static", "the policy lets the page ask the service itself", "default-src 'none'; script-src 'unsafe-inline';", "default-src 'none'; connect-src https://msedge.api.cdp.microsoft.com; script-src 'unsafe-inline';"],
  ["static_fetch", "static", "the script asks the service itself", "    link = document.createElement('a');", "    fetch(a.url);\n    link = document.createElement('a');"],
];
const TEST = { engine: "edgehash_engine.mjs", browser: "edgehash_browser.mjs", static: "edgehash_static.mjs" };

let missed = 0;
for (const [name, kind, what, find, put] of BREAKS) {
  const dir = path.join(SCRATCH, name);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, "tests"), { recursive: true });
  for (const f of fs.readdirSync(HERE)) if (f.endsWith(".mjs")) fs.copyFileSync(path.join(HERE, f), path.join(dir, "tests", f));
  for (const f of ["THIRD_PARTY_NOTICES.md", "pastediff.html"]) fs.copyFileSync(path.join(ROOT, f), path.join(dir, f));
  const src = fs.readFileSync(path.join(ROOT, "edgehash.html"), "utf8");
  if (!src.includes(find)) { console.log(`MISSED  ${name}: the line to break was not found`); missed++; continue; }
  fs.writeFileSync(path.join(dir, "edgehash.html"), src.replace(find, put));
  const args = [path.join(dir, "tests", TEST[kind])].concat(kind === "browser" ? [path.join(dir, "out")] : []);
  const r = spawnSync("node", args, { encoding: "utf8", timeout: 240000, cwd: dir });
  const fails = (r.stdout.match(/^FAIL .*$/gm) || []);
  const caught = r.status !== 0 && fails.length > 0;
  if (!caught) missed++;
  console.log(`${caught ? "CAUGHT" : "MISSED"}  ${name}: ${what}. ${TEST[kind]} exit ${r.status}, ${fails.length} checks failed${fails.length ? ", first: " + fails[0].slice(6, 150) : ""}`);
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log(`\n${BREAKS.length - missed} of ${BREAKS.length} broken copies were caught.`);
process.exit(missed ? 1 : 0);
