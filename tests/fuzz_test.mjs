// Fuzz test. It pushes random pairs of text with random options through the real page in the headless test browser,
// to find an input that makes the page throw, lose a line or draw its rows out of order.
// The pairs come from a seeded generator, so a failure can be run again.
// Run: node tests/fuzz_test.mjs <scratch folder> [pairs] [seed]
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { launch, newPage, close, sleep } from "./cdp.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HTML = path.join(HERE, "..", "pastediff.html");
const SCRATCH = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), "pastediff-fuzz-"));
const PAIRS = Number(process.argv[3] || 600), SEED = Number(process.argv[4] || 7);
const PROFILE = path.join(SCRATCH, "fuzz-profile");
fs.mkdirSync(SCRATCH, { recursive: true });
const md5 = crypto.createHash("md5").update(fs.readFileSync(HTML)).digest("hex");

let failed = 0;
function check(name, ok, detail = "") {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`);
}

// Stand-ins for the clipboard, so the system clipboard is never touched, and a list of every error the page raises.
const STUBS = `(() => {
  window.__err = [];
  window.addEventListener("error", (e) => window.__err.push("error: " + (e.message || e)));
  window.addEventListener("unhandledrejection", (e) => window.__err.push("rejection: " + ((e.reason && e.reason.message) || e.reason)));
  const clip = window.__clip = { images: 0, texts: 0 };
  const stub = { write(items) { return Promise.all(items.map((it) => it.getType("image/png"))).then(() => { clip.images++; }); }, writeText() { clip.texts++; return Promise.resolve(); } };
  Object.defineProperty(navigator, "clipboard", { configurable: true, get() { return stub; } });
})();`;

// Runs inside the page. Each failure is filed under the check it belongs to.
const FUZZ = `(async (N, SEED) => {
  let a = SEED >>> 0;
  const rand = () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const pick = (xs) => xs[Math.floor(rand() * xs.length)];
  const T = "\`".repeat(3);
  const prose = (n) => Array.from({ length: n }, () => pick(["the", "rule", "joins", "on", "tenant", "message", "id", "risk", "score", "of", "a", "click", "is", "not", "counted", "twice,", "so", "it"])).join(" ");
  // Short lines of a search, long lines of prose, comments in every form the page knows, quotes, marks that are never closed,
  // a tab, characters outside ASCII, characters that cannot be seen, and one long line with no space in it.
  const pool = ["index=main sourcetype=foo", "| stats count by host", "| eval x=1", "", "  ", "\\tindented with a tab", "| where a>b", "caf\\u{E9} \\u{1F600} ok", "a b", "a  b", "<form>", "</form>", "}", "{",
    T + " a comment " + T, "| eval y=2 " + T + "note" + T, T + " opens here", "and closes here " + T, '| eval s="a ' + T + ' b"', '\`comment("old note")\`', "<!-- xml note -->", "<!-- opens", "closes -->",
    "# hash note", "$x = 1 # trailing", "<# block", "#>", "// slash note", "/* block", " */ var z = 1;", 'u = "https://example.invalid/a/b"', "x".repeat(300), "\\u{6F22}\\u{5B57}".repeat(40),
    "a\\u{A0}b", "a\\u{200B}b", "size 5\\" pipe", "it's fine", "| rename a as \\"A b\\""];
  const line = () => { const r = rand(); return r < 0.12 ? prose(20 + Math.floor(rand() * 90)) : r < 0.2 ? pick(pool) + " " + Math.floor(rand() * 4) : pick(pool); };
  const mutate = (xs) => { const b = [], rate = rand(); for (const l of xs) { const r = rand(); if (r < rate / 3) continue; if (r < 2 * rate / 3) { b.push(rand() < 0.5 ? line() : l + " edited"); continue; } b.push(l); if (r > 1 - rate / 3) b.push(line()); } return b; };
  const $ = (id) => document.getElementById(id);
  const set = (id, v) => { $(id).value = v; $(id).dispatchEvent(new Event("input", { bubbles: true })); };
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
  const bad = { ran: [], rows: [], every: [], picture: [], boxes: [] };
  const stats = { compared: 0, empty: 0, rows: 0, shared: 0, withComments: 0, everyLine: 0, pictures: 0, tooLong: 0, copies: 0 };
  for (let t = 0; t < N; t++) {
    const A = Array.from({ length: Math.floor(rand() * (t % 9 === 0 ? 120 : 30)) }, line), B = t % 5 === 0 ? Array.from({ length: Math.floor(rand() * 30) }, line) : mutate(A);
    const ta = A.length ? A.join("\\n") + (rand() < 0.8 ? "\\n" : "") : "", tb = B.length ? B.join("\\n") + (rand() < 0.8 ? "\\n" : "") : "";
    const opt = { space: pick(["exact", "exact", "ends", "all"]), cas: rand() < 0.2, comments: pick(["keep", "keep", "spl", "xml", "hash", "slash"]), context: String(Math.floor(rand() * 4)), all: rand() < 0.25 };
    $("optSpace").value = opt.space; $("optCase").checked = opt.cas; $("optComments").value = opt.comments; $("optContext").value = opt.context; $("optAll").checked = opt.all;
    set("textA", ta); set("textB", tb);
    const before = $("result").dataset.run || "0", errs = window.__err.length, where = "pair " + t + " " + JSON.stringify(opt);
    $("compare").click();
    await tick();
    if (window.__err.length > errs) { bad.ran.push(where + ": " + window.__err.slice(errs).join(" | ")); continue; }
    if (!ta.length && !tb.length) { stats.empty++; if ($("message").hidden) bad.ran.push(where + ": two empty sides gave no message"); continue; }
    if (($("result").dataset.run || "0") === before) { bad.ran.push(where + ": no result. Message: " + $("message").textContent); continue; }
    stats.compared++; if (opt.comments !== "keep") stats.withComments++;
    if (!$("summary").textContent) bad.ran.push(where + ": no summary");
    if ($("textA").value !== ta || $("textB").value !== tb) bad.boxes.push(where);
    const trs = [...document.querySelectorAll("#rows tr")], left = [], right = [];
    let la = 0, lb = 0;
    for (const tr of trs) {
      if (tr.classList.contains("gap") || tr.classList.contains("more")) continue;
      const na = tr.children[1].textContent, nb = tr.children[3].textContent;
      stats.rows++; if (tr.classList.contains("r-both")) stats.shared++;
      if (!na && !nb) bad.rows.push(where + ": a row with no line on either side");
      if (na) { if (Number(na) <= la) bad.rows.push(where + ": left numbers fall at " + na); la = Number(na); left.push(la); }
      if (nb) { if (Number(nb) <= lb) bad.rows.push(where + ": right numbers fall at " + nb); lb = Number(nb); right.push(lb); }
      if (tr.classList.contains("r-both") && (!na || !nb)) bad.rows.push(where + ": a shared row with one side empty");
      if ((tr.classList.contains("r-removed") && nb) || (tr.classList.contains("r-added") && na)) bad.rows.push(where + ": a one sided row with two numbers");
      if ((tr.classList.contains("r-same") || tr.classList.contains("r-changed")) && (!na || !nb)) bad.rows.push(where + ": a two sided row with one number");
    }
    if (opt.all) {
      // With every line shown, each side must list every line the comparison kept, once and in order.
      const m = PD.compare(ta, tb, { space: opt.space, ignoreCase: opt.cas, comments: opt.comments });
      const want = (S) => S.lines.map((l, i) => PD.lineNo(S, i));
      stats.everyLine++;
      if (!same(left, want(m.a)) || !same(right, want(m.b))) bad.every.push(where + ": left " + left.length + " of " + m.a.lines.length + ", right " + right.length + " of " + m.b.lines.length);
    }
    if (t % 4 === 0 && !$("tableWrap").hidden) {
      const n0 = window.__clip.images, s0 = $("status").textContent;
      $("copyImage").click();
      for (let w = 0; w < 500 && window.__clip.images === n0 && $("status").textContent === s0; w++) await new Promise((r) => setTimeout(r, 10));
      if (window.__err.length > errs) bad.picture.push(where + ": " + window.__err.slice(errs).join(" | "));
      else if (window.__clip.images === n0) { if (/^No picture was made/.test($("status").textContent)) stats.tooLong++; else bad.picture.push(where + ": no picture. Status: " + $("status").textContent); }
      else { stats.pictures++; if (PD.lastPicture.rows.length !== trs.length) bad.picture.push(where + ": the picture has " + PD.lastPicture.rows.length + " rows, the table " + trs.length); }
    }
    if (t % 6 === 0) {
      for (const id of ["copyMd", "copyJira", "copyPlain"]) $(id).click();
      await tick(); stats.copies += 3;
      if (window.__err.length > errs) bad.ran.push(where + " text copy: " + window.__err.slice(errs).join(" | "));
    }
    if (t % 25 === 0) { $("swap").click(); await tick(); if (window.__err.length > errs) bad.ran.push(where + " swap: " + window.__err.slice(errs).join(" | ")); }
  }
  const out = { stats, version: PD.version, counts: {}, first: {} };
  for (const k in bad) { out.counts[k] = bad[k].length; out.first[k] = bad[k].slice(0, 3).join(" || ").slice(0, 600); }
  return out;
})`;

const b = await launch(PROFILE);
let r = null;
const thrown = [];
try {
  const page = await newPage(b);
  page.on((m, p) => { if (m === "Runtime.exceptionThrown") thrown.push(p.exceptionDetails.exception?.description || p.exceptionDetails.text); });
  await page.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 1080, deviceScaleFactor: 1, mobile: false });
  await page.send("Page.addScriptToEvaluateOnNewDocument", { source: STUBS });
  await page.goto(pathToFileURL(HTML).href);
  const t0 = Date.now();
  const res = await page.send("Runtime.evaluate", { expression: `${FUZZ}(${PAIRS}, ${SEED})`, returnByValue: true, awaitPromise: true }, 540000);
  if (res.exceptionDetails) check("the fuzz ran to the end", false, res.exceptionDetails.exception?.description || res.exceptionDetails.text);
  else {
    r = res.result.value;
    const s = r.stats, ms = Date.now() - t0;
    check(`fuzz: ${PAIRS} random pairs with random options, seed ${SEED}. Every comparison ends in a result or a plain message, and nothing throws`,
      r.counts.ran === 0 && thrown.length === 0 && s.compared + s.empty === PAIRS,
      r.counts.ran || thrown.length ? `${r.counts.ran} failed, ${thrown.length} exceptions. ${r.first.ran} ${thrown.slice(0, 2).join(" | ").slice(0, 300)}` : `${s.compared} compared, ${s.empty} with two empty sides, ${s.withComments} with comments left out, ${s.copies} text copies, ${ms} ms`);
    check("fuzz: every row holds a line, a shared row holds two, and the line numbers rise on both sides", r.counts.rows === 0 && s.rows > 0, r.counts.rows ? `${r.counts.rows} wrong. ${r.first.rows}` : `${s.rows} rows read, ${s.shared} shared`);
    check("fuzz: with every line shown, each side lists every line the comparison kept, once and in order", r.counts.every === 0 && s.everyLine > 0, r.counts.every ? `${r.counts.every} wrong. ${r.first.every}` : `${s.everyLine} comparisons`);
    check("fuzz: the picture holds as many rows as the table", r.counts.picture === 0 && s.pictures > 0, r.counts.picture ? `${r.counts.picture} wrong. ${r.first.picture}` : `${s.pictures} pictures, ${s.tooLong} too long for one picture`);
    check("fuzz: both boxes hold their text after every comparison", r.counts.boxes === 0, r.counts.boxes ? `${r.counts.boxes} wrong. ${r.first.boxes}` : "");
  }
} catch (e) {
  check("the fuzz ran to the end", false, e.stack || String(e));
} finally {
  await close(b);
}
await sleep(300);
const left = spawnSync("pgrep", ["-f", PROFILE], { encoding: "utf8" }).stdout.trim().split("\n").filter(Boolean);
check("leftovers: no browser process is left running", left.length === 0, left.length ? "pids " + left.join(", ") : "");
fs.rmSync(PROFILE, { recursive: true, force: true });
console.log(`\n${failed ? failed + " failed" : "all passed"}. Ran on ${HTML}, md5 ${md5}, page version ${r ? r.version : "unknown"}.`);
process.exit(failed ? 1 : 0);
