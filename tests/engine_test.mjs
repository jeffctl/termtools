// Engine test. It pulls the engine out of pastediff.html by its marker comments and runs those bytes under node,
// so what is tested is what ships.
// Run: node tests/engine_test.mjs <scratch folder> [before file] [after file]
// The two optional files are a real pair to compare against git.
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { BEFORE, AFTER, BEFORE_LINES, AFTER_LINES, EXPECT } from "./fixture.mjs";
import { GOLDEN } from "./golden.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HTML = path.join(HERE, "..", "pastediff.html");
const SCRATCH = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), "pastediff-engine-"));
const REAL_A = process.argv[3], REAL_B = process.argv[4];
fs.mkdirSync(SCRATCH, { recursive: true });

const bytes = fs.readFileSync(HTML);
const md5 = crypto.createHash("md5").update(bytes).digest("hex");
const src = bytes.toString("utf8");
const cut = src.match(/\/\* ENGINE-BEGIN \*\/([\s\S]*?)\/\* ENGINE-END \*\//);
if (!cut) throw new Error("engine markers not found in " + HTML);
const ctx = vm.createContext({ TextDecoder });
vm.runInContext(cut[1], ctx, { filename: "pastediff.html#engine" });
const PD = ctx.PD;

const results = [];
let failed = 0;
function check(name, ok, detail = "") {
  results.push({ name, ok: !!ok, detail });
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`);
}
const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
const text = (lines) => (lines.length ? lines.join("\n") + "\n" : "");

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Reads a result as an edit script and runs it on Before. Lines called the same are taken from Before,
// so a wrong "same" shows up as a wrong output.
function applyRows(model) {
  const out = [];
  let ia = 0, ib = 0, order = true;
  for (const r of model.rows) {
    if (r.t === PD.SAME) { if (r.a !== ia || r.b !== ib) order = false; out.push(model.a.lines[r.a]); ia++; ib++; }
    else if (r.t === PD.CHANGED) { out.push(model.b.lines[r.b]); }
    else if (r.t === PD.ADDED) { out.push(model.b.lines[r.b]); }
  }
  // Every line of each side must appear exactly once, in order.
  const seenA = model.rows.filter((r) => r.a >= 0).map((r) => r.a);
  const seenB = model.rows.filter((r) => r.b >= 0).map((r) => r.b);
  const inOrder = (xs, n) => xs.length === n && xs.every((v, i) => v === i);
  return { out, order: order !== null && inOrder(seenA, model.a.lines.length) && inOrder(seenB, model.b.lines.length) };
}
const editCount = (model) => model.counts.removed + model.counts.added + 2 * model.counts.changed;

function lcsLength(a, b) {
  const n = a.length, m = b.length;
  let prev = new Int32Array(m + 1), cur = new Int32Array(m + 1);
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
    [prev, cur] = [cur, prev];
  }
  return prev[m];
}

function mutate(a, rand, alphabet, rate) {
  const b = [];
  for (const line of a) {
    const r = rand();
    if (r < rate / 3) continue;
    if (r < (2 * rate) / 3) { b.push(alphabet[Math.floor(rand() * alphabet.length)]); continue; }
    b.push(line);
    if (r > 1 - rate / 3) b.push(alphabet[Math.floor(rand() * alphabet.length)]);
  }
  return b;
}

// ---------------------------------------------------------------- 1. random pairs against a plain table of the longest common part
{
  const rand = rng(20261125);
  const N = 3000;
  let badApply = 0, badOrder = 0, badMin = 0, firstBad = "";
  for (let t = 0; t < N; t++) {
    const k = 2 + Math.floor(rand() * 6);
    const alphabet = Array.from({ length: k }, (_, i) => "line " + String.fromCharCode(97 + i));
    const a = Array.from({ length: Math.floor(rand() * 45) }, () => alphabet[Math.floor(rand() * k)]);
    const b = t % 3 === 0 ? Array.from({ length: Math.floor(rand() * 45) }, () => alphabet[Math.floor(rand() * k)]) : mutate(a, rand, alphabet, 0.1 + rand() * 0.7);
    const model = PD.compare(text(a), text(b), {});
    const ap = applyRows(model);
    if (!same(ap.out, b)) { badApply++; firstBad ||= JSON.stringify({ a, b }); }
    if (!ap.order) { badOrder++; firstBad ||= JSON.stringify({ a, b }); }
    if (editCount(model) !== a.length + b.length - 2 * lcsLength(a, b)) { badMin++; firstBad ||= JSON.stringify({ a, b }); }
  }
  check(`random pairs: the result applied to Before gives After (${N} pairs)`, badApply === 0, badApply ? `${badApply} wrong, first ${firstBad}` : "");
  check(`random pairs: every line of both sides appears once and in order (${N} pairs)`, badOrder === 0, badOrder ? `${badOrder} wrong` : "");
  check(`random pairs: removed plus added equals the smallest possible, from a plain table (${N} pairs)`, badMin === 0, badMin ? `${badMin} not minimal, first ${firstBad}` : "");
}

// ---------------------------------------------------------------- 1b. random pairs made of awkward lines
{
  // Empty lines, lines of spaces, a tab, the same word in two cases, an accent, an emoji, one and two spaces, lone brackets.
  const words = ["index=main", "| stats count", "| eval x=1", "", "  ", "\tfoo", "foo", "Foo", "| where a>b", "caf\u{E9}", "\u{1F600} ok", "a b", "a  b", "<x/>", "}", "{", "end"];
  let bad = 0, first = "", pairs = 0, edits = 0, falseChange = 0;
  for (const seed of [1, 2, 3]) {
    const rand = rng(seed * 7919);
    for (let t = 0; t < 4000; t++) {
      const k = 1 + Math.floor(rand() * 9), max = [6, 20, 60, 130][t % 4];
      const pick = () => words[Math.floor(rand() * Math.min(k, words.length))] + (rand() < 0.2 ? String(Math.floor(rand() * 3)) : "");
      const a = Array.from({ length: Math.floor(rand() * max) }, pick);
      const b = t % 3 === 0 ? Array.from({ length: Math.floor(rand() * max) }, pick) : mutate(a, rand, words.slice(0, k), rand());
      const model = PD.compare(text(a), text(b), {});
      const ap = applyRows(model), D = editCount(model);
      const blocksAdd = model.blocks.reduce((s, x) => s + (x.a1 - x.a0) + (x.b1 - x.b0), 0) === D && model.blocks.every((x) => x.r1 > x.r0);
      falseChange += model.rows.filter((r) => r.t === PD.CHANGED && model.a.lines[r.a] === model.b.lines[r.b]).length;
      // the text forms, the layout and the marks must take every one of these without throwing
      PD.textReport(model, "L", "R", "jira"); PD.textReport(model, "L", "R", "markdown"); PD.textReport(model, "L", "R", "plain"); PD.layout(model, 2, false);
      for (const r of model.rows) if (r.t === PD.CHANGED) { const k2 = PD.markPair(model.a.lines[r.a], model.b.lines[r.b]); PD.buildSegments(model.a.lines[r.a], k2.ra, k2.whole ? 2 : 1); PD.buildSegments(model.b.lines[r.b], k2.rb, k2.whole ? 2 : 1); }
      pairs++; edits += D;
      if (!same(ap.out, b) || !ap.order || D !== a.length + b.length - 2 * lcsLength(a, b) || model.approx || !blocksAdd) { bad++; first ||= JSON.stringify({ a, b }); }
    }
  }
  check(`awkward lines: applies, shortest, and every change block adds up (${pairs} pairs, ${edits} edits in all)`, bad === 0, bad ? `${bad} wrong, first ${first}` : "");
  check("awkward lines: no row is called changed when its two lines are equal", falseChange === 0, String(falseChange));
}

// ---------------------------------------------------------------- 2. larger pairs against git
function gitNumstat(fa, fb) {
  const r = spawnSync("git", ["-c", "core.autocrlf=false", "-c", "diff.algorithm=myers", "diff", "--no-index", "--no-ext-diff", "--minimal", "--numstat", fa, fb],
    { encoding: "utf8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } });
  if (r.status !== 0 && r.status !== 1) throw new Error("git diff failed: " + r.stderr);
  if (!r.stdout.trim()) return { added: 0, deleted: 0 };
  const [added, deleted] = r.stdout.trim().split("\t");
  return { added: Number(added), deleted: Number(deleted) };
}
{
  const rand = rng(7);
  const N = 120, dir = path.join(SCRATCH, "git_pairs");
  fs.mkdirSync(dir, { recursive: true });
  let bad = 0, badApply = 0, first = "", lines = 0;
  for (let t = 0; t < N; t++) {
    const k = 20 + Math.floor(rand() * 400);
    const alphabet = Array.from({ length: k }, (_, i) => `| eval field_${i}=${(i * 7919) % 1000}`);
    const a = Array.from({ length: 200 + Math.floor(rand() * 2800) }, () => alphabet[Math.floor(rand() * k)]);
    const b = t % 5 === 0 ? Array.from({ length: 200 + Math.floor(rand() * 1500) }, () => alphabet[Math.floor(rand() * k)]) : mutate(a, rand, alphabet, 0.02 + rand() * 0.4);
    const fa = path.join(dir, "a.txt"), fb = path.join(dir, "b.txt");
    fs.writeFileSync(fa, text(a)); fs.writeFileSync(fb, text(b));
    const g = gitNumstat(fa, fb);
    const model = PD.compare(text(a), text(b), {});
    const ins = model.counts.added + model.counts.changed, del = model.counts.removed + model.counts.changed;
    lines += a.length + b.length;
    if (model.approx) { bad++; first ||= `pair ${t} hit the work budget`; }
    if (ins !== g.added || del !== g.deleted) { bad++; first ||= `pair ${t}: engine +${ins} -${del}, git +${g.added} -${g.deleted}`; }
    if (!same(applyRows(model).out, b)) badApply++;
  }
  fs.rmSync(dir, { recursive: true, force: true });
  check(`larger pairs: added and removed counts equal git diff --minimal --numstat (${N} pairs, ${lines} lines in all)`, bad === 0, bad ? `${bad} differ, first: ${first}` : "");
  check(`larger pairs: the result applied to Before gives After (${N} pairs)`, badApply === 0);
}

// ---------------------------------------------------------------- 3. a real pair of files against git
if (REAL_A && REAL_B) {
  const ta = fs.readFileSync(REAL_A, "utf8"), tb = fs.readFileSync(REAL_B, "utf8");
  const g = gitNumstat(REAL_A, REAL_B);
  const t0 = performance.now();
  const model = PD.compare(ta, tb, {});
  const ms = performance.now() - t0;
  const ins = model.counts.added + model.counts.changed, del = model.counts.removed + model.counts.changed;
  const md = (f) => crypto.createHash("md5").update(fs.readFileSync(f)).digest("hex");
  check("real pair: added and removed counts equal git's", ins === g.added && del === g.deleted,
    `engine +${ins} -${del}, git +${g.added} -${g.deleted}, ${model.a.lines.length} and ${model.b.lines.length} lines, ${ms.toFixed(1)} ms, md5 ${md(REAL_A)} and ${md(REAL_B)}`);
  check("real pair: the result applied to Before gives After", same(applyRows(model).out, model.b.lines) && !model.approx);
  const d = PD.describe(model, "HEAD", "Working copy");
  console.log("      real pair summary: " + d.sentence);
  fs.writeFileSync(path.join(SCRATCH, "real_pair_plain.txt"), PD.textReport(model, "HEAD", "Working copy", "plain") + "\n");
}

// ---------------------------------------------------------------- 4. lines and line endings
{
  const s = (t) => { const r = PD.splitLines(t); return [r.lines, r.lf, r.crlf, r.cr, r.finalBreak]; };
  check("lines: empty text has no lines", same(s(""), [[], 0, 0, 0, false]));
  check("lines: a final line break makes no extra line", same(s("a\nb\n"), [["a", "b"], 2, 0, 0, true]));
  check("lines: no final line break", same(s("a\nb"), [["a", "b"], 1, 0, 0, false]));
  check("lines: CRLF, LF and CR all end a line", same(s("a\r\nb\rc\nd"), [["a", "b", "c", "d"], 1, 1, 1, false]));
  check("lines: one line break alone is one empty line", same(s("\n"), [[""], 1, 0, 0, true]));
  check("lines: blank lines at the end are kept", same(s("a\n\n\n"), [["a", "", ""], 3, 0, 0, true]));

  let m = PD.compare("a\r\nb\r\n", "a\nb\n", { eolA: true, eolB: true });
  let d = PD.describe(m, "Before", "After");
  check("line endings: CRLF against LF gives no changed lines", m.blocks.length === 0 && m.counts.same === 2);
  check("line endings: and the summary does not call the sides the same", d.sentence === "No lines differ (2 lines), but the two sides are not identical."
    && same(d.notes, ["Line endings differ and are not shown as changed lines: Before has Windows line endings (CRLF), After has Unix line endings (LF)."]), JSON.stringify(d));
  m = PD.compare("a\r\nb\r\n", "a\nb\n", { eolA: true, eolB: false });
  d = PD.describe(m, "Before", "After");
  check("line endings: no note when one side was pasted, since a paste carries no line endings", d.notes.length === 0 && d.sentence === "No differences: the two sides are the same (2 lines).", JSON.stringify(d));
  m = PD.compare("a\nb\n", "a\nb", {});
  d = PD.describe(m, "Before", "After");
  check("final line break: a missing one is a note, not a changed line", m.blocks.length === 0
    && d.sentence === "No lines differ (2 lines), but the two sides are not identical." && same(d.notes, ["Before ends with a line break and After does not."]), JSON.stringify(d));
  m = PD.compare("a\r\nb\nc\n", "a\nb\nc\n", { eolA: true, eolB: true });
  d = PD.describe(m, "L", "R");
  check("line endings: mixed endings are counted", same(d.notes, ["Line endings differ and are not shown as changed lines: L has mixed line endings (1 CRLF, 2 LF), R has Unix line endings (LF)."]), JSON.stringify(d.notes));
  m = PD.compare("x\n", "x\n", { fileA: { encoding: "utf-8", bom: true }, fileB: { encoding: "utf-8", bom: false }, eolA: true, eolB: true });
  d = PD.describe(m, "Before", "After");
  check("files: a byte order mark on one side only is a note", same(d.notes, ["Before starts with a byte order mark and After does not."]) && /not identical/.test(d.sentence), JSON.stringify(d));
  m = PD.compare("x\n", "x\n", { fileA: { encoding: "utf-16le", bom: true }, fileB: { encoding: "utf-8", bom: false } });
  d = PD.describe(m, "Before", "After");
  check("files: different encodings are a note", same(d.notes, ["The two files are stored in different encodings: Before as UTF-16 little endian, After as UTF-8."]), JSON.stringify(d.notes));
}

// ---------------------------------------------------------------- 5. the summary sentence
{
  const sentence = (a, b, o) => PD.describe(PD.compare(a, b, o || {}), "Before", "After").sentence;
  check("summary: the same text", sentence("a\nb\nc\n", "a\nb\nc\n") === "No differences: the two sides are the same (3 lines).");
  check("summary: one line the same text", sentence("a\n", "a\n") === "No differences: the two sides are the same (1 line).");
  check("summary: both empty", sentence("", "") === "Both sides are empty.");
  check("summary: one changed line", sentence("a\nfoo bar\nc\n", "a\nfoo baz\nc\n") === "1 change: 1 line changed. 2 lines are the same.", sentence("a\nfoo bar\nc\n", "a\nfoo baz\nc\n"));
  check("summary: a change of letter case alone is a changed line", sentence("a\ntrue\nc\n", "a\nTrue\nc\n") === "1 change: 1 line changed. 2 lines are the same.", sentence("a\ntrue\nc\n", "a\nTrue\nc\n"));
  check("summary: everything added", sentence("", "a\nb\n") === "1 change: 2 lines added. No lines are the same.");
  check("summary: one same line", sentence("a\nzz\n", "a\nqq top\n") === "1 change: 1 line added, 1 line removed. 1 line is the same.", sentence("a\nzz\n", "a\nqq top\n"));
  check("summary: the fixture", sentence(BEFORE, AFTER) === EXPECT.sentence, sentence(BEFORE, AFTER));
  check("summary: thousands are grouped", PD.fmt(1234567) === "1,234,567" && PD.fmt(999) === "999" && PD.fmt(1000) === "1,000");
}

// ---------------------------------------------------------------- 6. the options
{
  const A = "  index=main  \n| stats count\nSEARCH foo\n", B = "index=main\n|  stats  count\nsearch foo\n";
  let m = PD.compare(A, B, {});
  check("options: exact sees all three lines as changed", m.counts.changed === 3 && m.counts.same === 0, JSON.stringify(m.counts));
  m = PD.compare(A, B, { space: "ends" });
  let d = PD.describe(m, "Before", "After");
  check("options: ignoring spacing at the start and end of lines", m.counts.same === 1 && m.counts.changed === 2 && m.counts.ignoredOnly === 1
    && d.notes[0] === "Compared ignoring spacing at the start and end of lines. 1 line differs only in that way and is counted as the same.", JSON.stringify([m.counts, d.notes]));
  m = PD.compare(A, B, { space: "all" });
  check("options: ignoring all spacing", m.counts.same === 2 && m.counts.changed === 1 && m.counts.ignoredOnly === 2, JSON.stringify(m.counts));
  m = PD.compare(A, B, { space: "all", ignoreCase: true });
  d = PD.describe(m, "Before", "After");
  check("options: ignoring all spacing and case leaves no differences, and says how it compared", m.blocks.length === 0
    && d.sentence === "No differences with the options chosen (3 lines)."
    && d.notes[0] === "Compared ignoring all spacing and upper and lower case. 3 lines differ only in that way and are counted as the same.", JSON.stringify(d));
  m = PD.compare("a\u{A0}b\n", "a b\n", { space: "all" });
  check("options: a no-break space counts as spacing", m.blocks.length === 0);
}

// ---------------------------------------------------------------- 7. pairing inside a block
{
  const rowsOf = (a, b) => PD.compare(text(a), text(b), {}).rows.map((r) => [["same", "changed", "removed", "added"][r.t], r.a, r.b]);
  let got = rowsOf(["alpha = 1", "beta = 2", "gamma = 3"], ["alpha = 10", "a new line that matches nothing", "beta = 20", "gamma = 30"]);
  check("pairing: a line added among edited lines does not shift the pairs",
    same(got, [["changed", 0, 0], ["added", -1, 1], ["changed", 1, 2], ["changed", 2, 3]]), JSON.stringify(got));
  got = rowsOf(["keep", "one two three four", "drop me entirely now", "five six seven eight", "keep"], ["keep", "one two three FOUR", "five six seven EIGHT", "keep"]);
  check("pairing: a line removed among edited lines does not shift the pairs",
    same(got, [["same", 0, 0], ["changed", 1, 1], ["removed", 2, -1], ["changed", 3, 2], ["same", 4, 3]]), JSON.stringify(got));
  got = rowsOf(["apples and pears"], ["zebra crossing ahead"]);
  check("pairing: lines with nothing in common are a removed line and an added line", same(got, [["removed", 0, -1], ["added", -1, 0]]), JSON.stringify(got));
  got = rowsOf(["web01", "web02"], ["web01", "web03"]);
  check("pairing: one word lines that differ at the end are paired", same(got, [["same", 0, 0], ["changed", 1, 1]]), JSON.stringify(got));
  got = rowsOf(["    <title>Failed Logins</title>"], ["<title>Failed Logons</title>"]);
  check("pairing: indentation does not stop a pair", same(got, [["changed", 0, 0]]), JSON.stringify(got));
  // a big block must still come back, paired or not, and stay correct
  const rand = rng(99);
  const a = Array.from({ length: 900 }, (_, i) => `row ${i} value ${Math.floor(rand() * 1e6)} tail`);
  const b = a.map((l, i) => l.replace("tail", "TAIL" + (i % 7)));
  const t0 = performance.now();
  const m = PD.compare(text(a), text(b), {});
  const ms = performance.now() - t0;
  const paired = m.rows.filter((r) => r.t === PD.CHANGED && r.a === r.b).length;
  check("pairing: a block of 900 edited lines pairs each line with its new version", paired === 900 && same(applyRows(m).out, b), `${paired} of 900 paired, ${ms.toFixed(0)} ms`);
}

// ---------------------------------------------------------------- 8. the exact characters marked in a changed line
{
  const marked = (s, ranges) => ranges.map(([x, y]) => s.slice(x, y));
  const mk = (a, b) => { const r = PD.markPair(a, b); return [marked(a, r.ra), marked(b, r.rb), r.whole, r.note]; };
  check("marks: one word", same(mk("index=main sourcetype=foo", "index=edr sourcetype=foo"), [["main"], ["edr"], false, ""]), JSON.stringify(mk("index=main sourcetype=foo", "index=edr sourcetype=foo")));
  check("marks: two separate words", same(mk("index=main sourcetype=foo", "index=edr sourcetype=bar"), [["main", "foo"], ["edr", "bar"], false, ""]));
  check("marks: neighbors joined across a space", same(mk("alpha beta one two gamma delta", "alpha beta uno dos gamma delta"), [["one two"], ["uno dos"], false, ""]), JSON.stringify(mk("alpha beta one two gamma delta", "alpha beta uno dos gamma delta")));
  check("marks: a change of letter case marks the word", same(mk("SEARCH foo", "search foo"), [["SEARCH"], ["search"], false, ""]), JSON.stringify(mk("SEARCH foo", "search foo")));
  check("marks: text added at the end", same(mk("| stats count by host", "| stats count by host, source"), [[], [", source"], false, ""]), JSON.stringify(mk("| stats count by host", "| stats count by host, source")));
  check("marks: an underscore splits a name", same(mk("review_board_v13", "review_board_v14"), [["v13"], ["v14"], false, ""]));
  const e1 = "a\u{1F600}b", e2 = "a\u{1F601}b";
  let r = PD.markPair(e1, e2);
  check("marks: an emoji is marked whole, never half of it", same(r.ra, [[1, 3]]) && same(r.rb, [[1, 3]]), JSON.stringify(r));
  r = PD.markPair("web0\u{1F600}", "web0\u{1F601}");
  check("marks: the shared start never ends inside an emoji", same(r.ra, [[4, 6]]) && same(r.rb, [[4, 6]]), JSON.stringify(r));
  check("marks: too little in common marks the whole line", same(mk("apples and pears", "zebra crossing ahead"), [[], [], true, ""]));
  check("marks: one word lines mark the part that differs", same(mk("web01", "web02"), [["1"], ["2"], false, ""]), JSON.stringify(mk("web01", "web02")));
  check("marks: spacing only is said in words", same(mk("| rename a as b", "| rename a  as b"), [[" "], ["  "], false, "spacing"]));
  check("marks: a no-break space for a space is spacing only", mk("a b", "a\u{A0}b")[3] === "spacing");
  check("marks: a zero width space is hidden characters only", same(mk("ab", "a\u{200B}b"), [[], ["\u{200B}"], false, "hidden"]), JSON.stringify(mk("ab", "a\u{200B}b")));
  check("marks: a real change is not called spacing", mk("a b", "a c")[3] === "");

  const seg = (t, ranges, mode) => PD.buildSegments(t, ranges, mode).map((s) => [s.s, s.m, s.g]);
  r = PD.markPair("a b", "a\u{A0}b");
  check("tags: a no-break space inside a changed span is drawn as [NBSP]", same(seg("a\u{A0}b", r.rb, 1), [["a", 0, 0], ["[NBSP]", 1, 1], ["b", 0, 0]]), JSON.stringify(seg("a\u{A0}b", r.rb, 1)));
  r = PD.markPair("\tfoo", "    foo");
  check("tags: a tab inside a changed span is drawn as [TAB]", same(seg("\tfoo", r.ra, 1), [["[TAB]", 1, 1], ["foo", 0, 0]]) && same(seg("    foo", r.rb, 1), [["    ", 1, 0], ["foo", 0, 0]]));
  check("tags: a tab outside a changed span keeps its width", same(seg("a\tb x", [[4, 5]], 1), [["a\tb ", 0, 0], ["x", 1, 0]]));
  check("tags: named and numbered tags", same(seg("\u{FEFF}a\u{200B}b\u001Bc\u{202E}d\u{AD}e", null, 2),
    [["[BOM]", 1, 1], ["a", 1, 0], ["[ZWSP]", 1, 1], ["b", 1, 0], ["[U+001B]", 1, 1], ["c", 1, 0], ["[U+202E]", 1, 1], ["d", 1, 0], ["[SHY]", 1, 1], ["e", 1, 0]]),
    JSON.stringify(seg("\u{FEFF}a\u{200B}b\u001Bc\u{202E}d\u{AD}e", null, 2)));
  check("tags: an added line shows its hidden characters and keeps its tabs", same(seg("\ta\u{200B}b", null, 3), [["\ta", 0, 0], ["[ZWSP]", 0, 1], ["b", 0, 0]]));
  check("tags: an unchanged line is left alone", same(seg("\ta\u{200B}b", null, 0), [["\ta\u{200B}b", 0, 0]]));
  check("tags: an emoji stays one piece", same(seg("x\u{1F600}y", [[1, 3]], 1), [["x", 0, 0], ["\u{1F600}", 1, 0], ["y", 0, 0]]));
}

// ---------------------------------------------------------------- 9. what is shown and what is left out
{
  const m = PD.compare(BEFORE, AFTER, {});
  const items = PD.layout(m, 3, false);
  const shown = items.map((it) => {
    if (it < 0) return ["gap", -it];
    const r = m.rows[it], mkp = r.t === PD.CHANGED ? PD.markPair(m.a.lines[r.a], m.b.lines[r.b]) : null;
    return [["", "changed", "removed", "added"][r.t], r.a >= 0 ? r.a + 1 : null, r.b >= 0 ? r.b + 1 : null, mkp && mkp.note ? mkp.note + " only" : ""];
  });
  check("fixture: the rows shown with 3 lines of context", same(shown, EXPECT.rows), JSON.stringify(shown));
  const marks = m.rows.filter((r) => r.t === PD.CHANGED).map((r) => {
    const a = m.a.lines[r.a], b = m.b.lines[r.b], k = PD.markPair(a, b);
    const pick = (t, ranges) => PD.buildSegments(t, ranges, k.whole ? 2 : 1).filter((s) => s.m).map((s) => s.s);
    return [r.a + 1, pick(a, k.ra), pick(b, k.rb)];
  });
  check("fixture: the exact characters marked on each changed row", same(marks, EXPECT.marks), JSON.stringify(marks));
  check("layout: show every line", PD.layout(m, 3, true).length === m.rows.length);
  check("layout: no context leaves only the changed rows and the gaps", same(PD.layout(m, 0, false), [0, 1, -4, 6, -10, 17, 18, 19, 20, 21, -2, 24, 25]), JSON.stringify(PD.layout(m, 0, false)));
  const big = PD.compare(text(Array.from({ length: 50 }, (_, i) => "line number " + i)), text(Array.from({ length: 50 }, (_, i) => "line number " + i + (i === 25 ? " changed" : ""))), {});
  check("layout: gaps before and after", same(PD.layout(big, 2, false), [-23, 23, 24, 25, 26, 27, -22]), JSON.stringify(PD.layout(big, 2, false)));
}

// ---------------------------------------------------------------- 10. the three text forms
{
  const m = PD.compare(BEFORE, AFTER, {});
  for (const kind of ["plain", "markdown", "jira"]) {
    const got = PD.textReport(m, "Before", "After", kind);
    fs.writeFileSync(path.join(SCRATCH, `fixture_${kind}.txt`), got + "\n");
    check(`text: the ${kind} form of the fixture equals the golden text`, got === GOLDEN[kind], got === GOLDEN[kind] ? "" : `see ${path.join(SCRATCH, `fixture_${kind}.txt`)}`);
  }
  const same3 = PD.compare("a\nb\n", "a\nb\n", {});
  check("text: no differences in plain text", PD.textReport(same3, "Before", "After", "plain") === "Comparison of Before and After\nNo differences: the two sides are the same (2 lines).");
  const tick = PD.compare("x\n", "a ``` b and ````` c\n", {});
  const md = PD.textReport(tick, "Before", "After", "markdown");
  check("text: the Markdown fence is longer than any run of backticks in the text", md.split("\n").filter((l) => /^`+$/.test(l)).every((l) => l === "``````") && md.includes("\n``````\na ``` b and ````` c\n``````"), md);
  const nf = PD.compare("a\n", "has {noformat} inside\n", {});
  const jira = PD.textReport(nf, "Before", "After", "jira");
  check("text: a Jira block marker inside the text is called out", jira.includes("This text holds the Jira block marker itself"), jira);
  const titles = (a, b) => PD.textReport(PD.compare(text(a), text(b), {}), "Before", "After", "plain").split("\n").filter((l) => l.startsWith("Change "));
  check("text: titles in words", same(titles(["a", "b", "c", "d", "e"], ["new 1", "new 2", "a", "c", "d", "e", "end"]),
    ["Change 1 of 3: 2 lines added at the top", "Change 2 of 3: line 2 removed", "Change 3 of 3: 1 line added after line 5"]), JSON.stringify(titles(["a", "b", "c", "d", "e"], ["new 1", "new 2", "a", "c", "d", "e", "end"])));
  check("text: a block of unlike lines is called replaced", same(titles(["k", "apples and pears", "red green blue", "k"], ["k", "zebra crossing ahead", "k"]),
    ["Change 1 of 1: lines 2 to 3 replaced by line 2"]), JSON.stringify(titles(["k", "apples and pears", "red green blue", "k"], ["k", "zebra crossing ahead", "k"])));
  check("text: a change in spacing only says so in the title", same(titles(["a b", "x"], ["a  b", "x"]), ["Change 1 of 1: line 1 changed, spacing only"]));
  check("text: a change in hidden characters only says so in the title", same(titles(["ab"], ["a\u{200B}b"]), ["Change 1 of 1: line 1 changed, hidden characters only"]));
}

// ---------------------------------------------------------------- 11. reading the bytes of a file
{
  const dec = (arr) => { const r = PD.decodeBytes(Uint8Array.from(arr)); return r.error ? r.error : [r.text, r.encoding, r.bom]; };
  check("files: plain UTF-8", same(dec([0x61, 0xC3, 0xA9]), ["a\u{E9}", "utf-8", false]));
  check("files: UTF-8 with a byte order mark", same(dec([0xEF, 0xBB, 0xBF, 0x61]), ["a", "utf-8", true]));
  check("files: UTF-16 little endian", same(dec([0xFF, 0xFE, 0x61, 0x00, 0x0A, 0x00]), ["a\n", "utf-16le", true]));
  check("files: UTF-16 big endian", same(dec([0xFE, 0xFF, 0x00, 0x61, 0x00, 0x0A]), ["a\n", "utf-16be", true]));
  check("files: bytes that are not UTF-8 are read as Windows-1252", same(dec([0x93, 0x68, 0x69, 0x94]), ["\u{201C}hi\u{201D}", "windows-1252", false]));
  check("files: NUL bytes are refused", dec([0x61, 0x00, 0x62]) === "nul");
  check("files: UTF-16 with no byte order mark is refused, since it reads as NUL bytes", dec([0x61, 0x00, 0x62, 0x00]) === "nul");
}

// ---------------------------------------------------------------- 12. the work budget and speed
{
  const a = Array.from({ length: 400 }, (_, i) => "left only " + i), b = Array.from({ length: 400 }, (_, i) => "right only " + i);
  const mixA = ["top"].concat(a, ["bottom"]), mixB = ["top"].concat(b, ["bottom"]);
  const m = PD.compare(text(mixA), text(mixB), { budget: 50 });
  const d = PD.describe(m, "Before", "After");
  check("budget: past the budget the rest is taken as one block, the result is still correct and the summary says so",
    m.approx === true && same(applyRows(m).out, mixB) && m.blocks.length === 1 && m.rows[0].t === PD.SAME && m.rows[m.rows.length - 1].t === PD.SAME
    && d.notes.some((n) => n.startsWith("The two texts differ too much to line up in full.")), JSON.stringify([m.approx, m.blocks.length, d.notes]));
  const keepA = ["top"], keepB = ["top"];
  for (let i = 0; i < 300; i++) {
    if (i % 2) { keepA.push("shared line " + i); keepB.push("shared line " + i); }
    else { keepA.push("left side only " + i * 7); keepB.push("right hand text " + i * 13 + " zz"); }
  }
  const rough = PD.compare(text(keepA), text(keepB), { budget: 50 });
  const falseChange = rough.rows.filter((r) => r.t === PD.CHANGED && rough.a.lines[r.a] === rough.b.lines[r.b]).length;
  check("budget: in the rougher match, lines that read the same are shown as the same, never as changed",
    rough.approx === true && falseChange === 0 && rough.counts.same === 151 && same(applyRows(rough).out, keepB), JSON.stringify([rough.approx, falseChange, rough.counts]));
  const exact = PD.compare(text(mixA), text(mixB), {});
  check("budget: the same pair inside the budget is exact", exact.approx === false && same(applyRows(exact).out, mixB));

  const rand = rng(5);
  const base = Array.from({ length: 20000 }, (_, i) => `| eval f${i}=coalesce(a${i % 97}, b${i % 89}, "${i}")`);
  const edited = base.slice();
  const picks = new Set();
  while (picks.size < 200) picks.add(Math.floor(rand() * 20000));
  for (const i of picks) edited[i] = edited[i].replace("coalesce", "if");
  const ta = text(base), tb = text(edited);
  let t0 = performance.now();
  const big = PD.compare(ta, tb, {});
  let ms = performance.now() - t0;
  check("speed: 20,000 lines a side with 200 changed lines", big.counts.changed === 200 && big.counts.same === 19800 && !big.approx, `${ms.toFixed(0)} ms under node ${process.version}`);

  const u1 = text(Array.from({ length: 20000 }, (_, i) => "alpha " + i)), u2 = text(Array.from({ length: 20000 }, (_, i) => "omega " + i));
  t0 = performance.now();
  const worst = PD.compare(u1, u2, {});
  ms = performance.now() - t0;
  check("speed: 20,000 lines a side with nothing in common stops at the budget", worst.approx === true && worst.blocks.length === 1 && same(applyRows(worst).out, worst.b.lines), `${ms.toFixed(0)} ms`);

  const long1 = "x".repeat(4000) + " = " + Array.from({ length: 1200 }, (_, i) => "v" + i).join(", ");
  const long2 = long1.replace("v600,", "v60O,");
  t0 = performance.now();
  const lm = PD.markPair(long1, long2);
  ms = performance.now() - t0;
  check("speed: one long line with one word changed", same(lm.ra.map(([x, y]) => long1.slice(x, y)), ["v600"]) && same(lm.rb.map(([x, y]) => long2.slice(x, y)), ["v60O"]), `${long1.length} characters, ${ms.toFixed(1)} ms`);
}

// ---------------------------------------------------------------- 13. comments left out of the comparison
{
  const T = "`".repeat(3);
  const NOTE = "Comments are not compared and not shown: ";
  const SPLW = "Splunk comments, which are text between three backticks and the comment macro.";
  const NUMS = " Line numbers are those of the pasted text.";
  // What one side keeps: each kept line with its number in the pasted text, the count of whole lines left out, the count of lines cut.
  const kept = (lines, kind) => { const m = PD.compare(text(lines), "", { comments: kind }); return [m.a.lines.map((l, i) => [PD.lineNo(m.a, i), l]), m.a.whole || 0, m.a.part || 0]; };
  const rowsOf = (m) => m.rows.map((r) => [["same", "changed", "removed", "added"][r.t], r.a >= 0 ? PD.lineNo(m.a, r.a) : null, r.b >= 0 ? PD.lineNo(m.b, r.b) : null]);
  const A = [T + " Base search, v1.", "    Counts closures. " + T, "index=main sourcetype=foo", T + " old filter " + T, "| search action=blocked",
    "| stats count by src " + T + "count per source" + T, "| eval a=1 " + T + "note" + T + " | eval b=2", "| sort - count"];
  const B = [T + " Base search, v2.", "    Counts closures.", "    A third line. " + T, "index=main sourcetype=foo", T + " new filter, see the review " + T, T + " second comment " + T,
    "| search action=allowed", "| stats count by src " + T + "count per source ip" + T, "| eval a=1 | eval b=2", "| sort - count"];
  let m = PD.compare(text(A), text(B), {});
  check("comments: they are compared unless asked otherwise, so a changed comment is a changed line", m.counts.changed === 6 && m.counts.added === 2 && m.counts.same === 2 && m.a.nums === undefined && PD.lineNo(m.a, 4) === 5, JSON.stringify(m.counts));
  m = PD.compare(text(A), text(B), { comments: "spl" });
  let d = PD.describe(m, "Before", "After");
  check("comments: Splunk comments are left out where they fill a line, end a line, sit inside a line or run over several lines",
    same(m.a.lines, ["index=main sourcetype=foo", "| search action=blocked", "| stats count by src", "| eval a=1 | eval b=2", "| sort - count"])
    && same(m.b.lines, ["index=main sourcetype=foo", "| search action=allowed", "| stats count by src", "| eval a=1 | eval b=2", "| sort - count"])
    && same(rowsOf(m), [["same", 3, 4], ["changed", 5, 7], ["same", 6, 8], ["same", 7, 9], ["same", 8, 10]]) && d.sentence === "1 change: 1 line changed. 4 lines are the same.",
    JSON.stringify([rowsOf(m), d.sentence]));
  check("comments: the note says what was left out of each side and that the line numbers are those of the pasted text",
    same(d.notes, [NOTE + SPLW + " Left out of Before: 3 whole lines and the comments in 2 other lines. Left out of After: 5 whole lines and the comments in 1 other line." + NUMS]), JSON.stringify(d.notes));
  const rep = PD.textReport(m, "Before", "After", "plain");
  check("comments: the text copy carries the note and names lines by their numbers in the pasted text",
    rep.startsWith("Comparison of Before and After\n1 change: 1 line changed. 4 lines are the same.\n" + NOTE) && rep.endsWith("\nChange 1 of 1: line 5 changed\nBefore, line 5:\n    | search action=blocked\nAfter, line 7:\n    | search action=allowed"), rep);
  const titles = (a, b, kind) => PD.textReport(PD.compare(text(a), text(b), { comments: kind }), "Before", "After", "plain").split("\n").filter((l) => l.startsWith("Change ") || / lines? \d/.test(l));
  check("comments: an added line is placed after the pasted line number ahead of it", same(titles(["a", T + "c" + T, "b"], ["a", "b", "new one here"], "spl"), ["Change 1 of 1: 1 line added after line 3", "After, line 3:"]),
    JSON.stringify(titles(["a", T + "c" + T, "b"], ["a", "b", "new one here"], "spl")));
  check("comments: a range of lines runs from the first to the last pasted line number", same(titles(["k", T + "c" + T, "apples and pears", T + "d" + T, "red green blue", "k"], ["k", "zebra crossing ahead", "k"], "spl"),
    ["Change 1 of 1: lines 3 to 5 replaced by line 2", "Before, lines 3 to 5:", "After, line 2:"]), JSON.stringify(titles(["k", T + "c" + T, "apples and pears", T + "d" + T, "red green blue", "k"], ["k", "zebra crossing ahead", "k"], "spl")));

  // Splunk, as its Search Manual page Add comments to searches describes it
  check("comments: a Splunk comment stands for a space, so the words on its two sides stay apart", same(kept(["...| stats" + T + "Let's use 'stats' to count this" + T + "count"], "spl"), [[[1, "...| stats count"]], 0, 1]));
  check("comments: three backticks inside a quoted string are text", same(kept(['| eval x="' + T + "kept" + T + '" ' + T + "cut" + T], "spl"), [[[1, '| eval x="' + T + "kept" + T + '"']], 0, 1]),
    JSON.stringify(kept(['| eval x="' + T + "kept" + T + '" ' + T + "cut" + T], "spl")));
  check("comments: a quoted string that runs over lines keeps its three backticks", same(kept(['| eval x="first', T + "in a string" + T, 'last" ' + T + "cut" + T], "spl"), [[[1, '| eval x="first'], [2, T + "in a string" + T], [3, 'last"']], 0, 1]));
  check("comments: a quote that is never closed does not hide the comments after it", same(kept(['size 5" pipe ' + T + "c" + T, "next " + T + "d" + T], "spl"), [[[1, 'size 5" pipe'], [2, "next"]], 0, 2]));
  check("comments: a backslash does not stop a comment", same(kept(["\\" + T + "This is still a comment. It is not escaped." + T], "spl"), [[[1, "\\"]], 0, 1]));
  check("comments: one and two backticks inside a comment belong to it", same(kept(["a " + T + "has a ` inside. `` " + T + " b"], "spl"), [[[1, "a b"]], 0, 1]));
  check("comments: three backticks that are never closed stay as text", same(kept(["index=main " + T + " no close", "| stats count"], "spl"), [[[1, "index=main " + T + " no close"], [2, "| stats count"]], 0, 0])
    && same(kept([T + "one" + T + " x " + T + "open", "| stats count"], "spl"), [[[1, "x " + T + "open"], [2, "| stats count"]], 0, 1]));
  check("comments: the comment macro is left out, on one line or over two, and other macros stay",
    same(kept(['`comment("Exclusion review, weekly")`', "index=main"], "spl"), [[[2, "index=main"]], 1, 0])
    && same(kept(['index=main `comment("x")` | stats count', '`get_index("x")` | head 1'], "spl"), [[[1, "index=main | stats count"], [2, '`get_index("x")` | head 1']], 0, 1])
    && same(kept(['`comment("first line', 'second \\"line\\" here")` | stats count'], "spl"), [[[2, "| stats count"]], 1, 1]));
  check("comments: the Splunk choice leaves the marks of an XML comment alone", same(kept(['| rex "<!--(?<c>.*?)-->"', "<!-- not a comment here -->"], "spl"), [[[1, '| rex "<!--(?<c>.*?)-->"'], [2, "<!-- not a comment here -->"]], 0, 0]));

  // dashboards
  check("comments: the XML choice leaves out XML comments and the Splunk comments inside a query",
    same(kept(["<form>", "  <!-- ====", "       INIT", "       ==== -->", "  <init>", "  <query>index=main <!-- c --> | stats count " + T + "n" + T + "</query>", "<a><!--x--><b>"], "xml"),
      [[[1, "<form>"], [5, "  <init>"], [6, "  <query>index=main | stats count </query>"], [7, "<a><b>"]], 3, 2]),
    JSON.stringify(kept(["<form>", "  <!-- ====", "       INIT", "       ==== -->", "  <init>", "  <query>index=main <!-- c --> | stats count " + T + "n" + T + "</query>", "<a><!--x--><b>"], "xml")));

  // lines that start with a mark
  check("comments: the # choice leaves out lines that start with # and PowerShell blocks, and keeps a # that follows other text",
    same(kept(["# top", "  # indented", "$x = 1 # trailing", "<#", ".SYNOPSIS", "#> $y = 2", "color: #fff", "<# a #> $z = 3 <# b #>", "#"], "hash"),
      [[[3, "$x = 1 # trailing"], [6, "$y = 2"], [7, "color: #fff"], [8, "$z = 3"]], 5, 2])
    && same(kept(["# use <# to open", "$a = 1", "<# real #>", "$b = 2"], "hash"), [[[2, "$a = 1"], [4, "$b = 2"]], 2, 0]),
    JSON.stringify(kept(["# top", "  # indented", "$x = 1 # trailing", "<#", ".SYNOPSIS", "#> $y = 2", "color: #fff", "<# a #> $z = 3 <# b #>", "#"], "hash")));
  check("comments: the // choice leaves out lines that start with // and blocks that open a line, and keeps an address, a file pattern and a comment after other text",
    same(kept(["// c", 'var u = "https://example.invalid/a"; // t', "/* block", " * more", " */ var z = 1;", 'include: ["src/**/*.js"]', "x = 1; /* trailing */", "  /** doc */", "y = 2;"], "slash"),
      [[[2, 'var u = "https://example.invalid/a"; // t'], [5, "var z = 1;"], [6, 'include: ["src/**/*.js"]'], [7, "x = 1; /* trailing */"], [9, "y = 2;"]], 4, 1]),
    JSON.stringify(kept(["// c", 'var u = "https://example.invalid/a"; // t', "/* block", " * more", " */ var z = 1;", 'include: ["src/**/*.js"]', "x = 1; /* trailing */", "  /** doc */", "y = 2;"], "slash")));

  // the summary sentence
  const sentence = (a, b, kind) => PD.describe(PD.compare(text(a), text(b), { comments: kind }), "Before", "After");
  d = sentence([T + "one" + T, "a", "b " + T + "x" + T], ["a", T + "two", "more" + T, "b"], "spl");
  check("comments: two texts that differ in their comments alone have no differences with the options chosen", d.sentence === "No differences with the options chosen (2 lines).", JSON.stringify(d));
  d = sentence([T + "c" + T, "a"], [T + "c" + T, "a"], "spl");
  check("comments: two equal texts are still called the same", d.sentence === "No differences: the two sides are the same (1 line).", JSON.stringify(d));
  d = sentence(["a", "b"], ["a", "b"], "hash");
  check("comments: when no comment is found the note says so", same(d.notes, [NOTE + "lines that start with # and PowerShell comment blocks. None was found on either side."]), JSON.stringify(d.notes));
  d = sentence([T + "only" + T], [], "spl");
  check("comments: a side that held nothing but a comment is not called empty", d.sentence === "No differences with the options chosen (0 lines)."
    && same(d.notes, [NOTE + SPLW + " Left out of Before: 1 whole line. Nothing was left out of After." + NUMS]), JSON.stringify(d));
  m = PD.compare(text([T + "c" + T, "a"]), text(["a"]), { comments: "nope" });
  check("comments: a choice the engine does not know is the same as none", m.a.nums === undefined && m.counts.removed === 1);

  // where no comment mark is in the text, every choice must give what no choice gives
  {
    const words = ["index=main", "| stats count", "| eval x=1", "", "  ", "\tfoo", "foo", "Foo", "| where a>b", "caf\u{E9}", "\u{1F600} ok", "a b", "a  b", "<x/>", "}", "{", "end"];
    const rand = rng(31337);
    let bad = 0, pairs = 0, first = "";
    for (let t = 0; t < 400; t++) {
      const k = 1 + Math.floor(rand() * 9);
      const pick = () => words[Math.floor(rand() * Math.min(k, words.length))] + (rand() < 0.2 ? String(Math.floor(rand() * 3)) : "");
      const a = Array.from({ length: Math.floor(rand() * 40) }, pick), b = mutate(a, rand, words.slice(0, k), rand());
      const base = PD.compare(text(a), text(b), {});
      for (const kind of ["spl", "xml", "hash", "slash"]) {
        const got = PD.compare(text(a), text(b), { comments: kind });
        pairs++;
        if (!same(got.rows, base.rows) || !same(got.a.lines, base.a.lines) || !same(got.b.lines, base.b.lines) || got.a.whole + got.a.part + got.b.whole + got.b.part !== 0
          || PD.textReport(got, "L", "R", "plain").split("\n").filter((l) => !l.startsWith(NOTE)).join("\n") !== PD.textReport(base, "L", "R", "plain")) { bad++; first ||= JSON.stringify({ kind, a, b }); }
      }
    }
    check(`comments: on text with no comment mark every choice gives the rows and the text copy of no choice (${pairs} runs)`, bad === 0, bad ? `${bad} differ, first ${first}` : "");
  }

  const big = text(Array.from({ length: 20000 }, (_, i) => (i % 2 ? `| eval f${i}="v${i}" ${T}note ${i}${T}` : `${T} comment line ${i} ${T}`)));
  let t0 = performance.now();
  m = PD.compare(big, big.replace("note 7" + T, "note seven" + T).replace('f9="v9"', 'f9="v9 edited"'), { comments: "spl" });
  let ms = performance.now() - t0;
  check("comments: 20,000 lines with a comment on every one", m.counts.changed === 1 && m.counts.same === 9999 && m.a.whole === 10000 && m.a.part === 10000 && PD.lineNo(m.a, m.rows.find((r) => r.t === PD.CHANGED).a) === 10, `${ms.toFixed(0)} ms`);
  const longLine = Array.from({ length: 5000 }, (_, i) => `"s${i}" ${T}c${T}`).join(" ");
  t0 = performance.now();
  m = PD.compare(longLine + "\n", "", { comments: "spl" });
  ms = performance.now() - t0;
  check("comments: one line with 5,000 strings and 5,000 comments", m.a.lines[0] === Array.from({ length: 5000 }, (_, i) => `"s${i}"`).join(" "), `${longLine.length} characters, ${ms.toFixed(0)} ms`);
}

// ---------------------------------------------------------------- 14. the rows as they are drawn
{
  const kinds = ["same", "changed", "removed", "added", "both"];
  const shown = (m, ctx, all) => PD.view(m, ctx, all).map((r) => (typeof r === "number" ? ["gap", -r] : [kinds[r.t], r.a >= 0 ? r.a + 1 : null, r.b >= 0 ? r.b + 1 : null]));
  const viewOf = (a, b, ctx = 3, all = false) => shown(PD.compare(text(a), text(b), {}), ctx, all);
  const OLD = ["alpha one", "the quick brown fox jumps over the lazy dog", "pack my box with five dozen liquor jugs", "| stats count by host", "omega end"];
  const NEW = ["alpha one", "0123456789 9876543210", "zzz yyy xxx www", "ttt sss rrr qqq", "| stats count by host, user", "omega end"];
  check("view: removed and added lines with no partner share a row, and the line one side has more of stands alone",
    PD.BOTH === 4 && same(viewOf(OLD, NEW), [["same", 1, 1], ["both", 2, 2], ["both", 3, 3], ["added", null, 4], ["changed", 4, 5], ["same", 5, 6]]), JSON.stringify(viewOf(OLD, NEW)));
  check("view: with more removed than added lines the rest stands alone on the left",
    same(viewOf(["k", "apples and pears", "red green blue", "k"], ["k", "zebra crossing ahead", "k"]), [["same", 1, 1], ["both", 2, 2], ["removed", 3, null], ["same", 4, 3]]),
    JSON.stringify(viewOf(["k", "apples and pears", "red green blue", "k"], ["k", "zebra crossing ahead", "k"])));
  check("view: a line removed in one place and a line added in another do not share a row",
    same(viewOf(["a", "drop this line", "b", "c"], ["a", "b", "c", "a new line here"]), [["same", 1, 1], ["removed", 2, null], ["same", 3, 2], ["same", 4, 3], ["added", null, 4]]),
    JSON.stringify(viewOf(["a", "drop this line", "b", "c"], ["a", "b", "c", "a new line here"])));
  const fx = PD.compare(BEFORE, AFTER, {});
  check("view: the fixture has no replaced lines, so its drawn rows are the rows of the layout, gaps and all",
    same(PD.view(fx, 3, false).map((r) => (typeof r === "number" ? r : fx.rows.indexOf(r))), PD.layout(fx, 3, false)) && same(PD.view(fx, 0, false).map((r) => (typeof r === "number" ? r : fx.rows.indexOf(r))), PD.layout(fx, 0, false)));
  // On random pairs: every line of each side is drawn once and in order, no row is empty, and no removed line is left standing ahead of an added one.
  const words = ["index=main", "| stats count", "| eval x=1", "", "  ", "\tfoo", "foo", "Foo", "| where a>b", "caf\u{E9}", "\u{1F600} ok", "a b", "a  b", "<x/>", "}", "{", "end",
    "the quick brown fox jumps over the lazy dog", "pack my box with five dozen liquor jugs", "0123456789 9876543210", "zzz yyy xxx www"];
  const rand = rng(8675309);
  let bad = 0, first = "", pairs = 0, shared = 0, drawn = 0;
  for (let t = 0; t < 6000; t++) {
    const k = 1 + Math.floor(rand() * words.length), max = [6, 20, 60, 130][t % 4];
    const pick = () => words[Math.floor(rand() * k)] + (rand() < 0.2 ? String(Math.floor(rand() * 3)) : "");
    const a = Array.from({ length: Math.floor(rand() * max) }, pick);
    const b = t % 3 === 0 ? Array.from({ length: Math.floor(rand() * max) }, pick) : mutate(a, rand, words.slice(0, k), rand());
    const m = PD.compare(text(a), text(b), {});
    const v = PD.view(m, 3, true), ctx = Math.floor(rand() * 4), part = PD.view(m, ctx, false);
    const inOrder = (xs, n) => xs.length === n && xs.every((x, i) => x === i);
    let ok = v.every((r) => typeof r !== "number" && (r.a >= 0 || r.b >= 0)
      && (r.t === PD.BOTH ? r.a >= 0 && r.b >= 0 : r.t === PD.REMOVED ? r.b < 0 : r.t === PD.ADDED ? r.a < 0 : r.a >= 0 && r.b >= 0));
    ok = ok && inOrder(v.filter((r) => r.a >= 0).map((r) => r.a), a.length) && inOrder(v.filter((r) => r.b >= 0).map((r) => r.b), b.length);
    const both = v.filter((r) => r.t === PD.BOTH).length;
    ok = ok && v.length === m.rows.length - both && !v.some((r, i) => r.t === PD.REMOVED && i + 1 < v.length && v[i + 1].t === PD.ADDED);
    // with unchanged lines left out, the gaps are those of the layout and the lines shown still rise on both sides
    const lay = PD.layout(m, ctx, false);
    ok = ok && same(part.filter((r) => typeof r === "number"), lay.filter((x) => x < 0));
    let la = -1, lb = -1;
    for (const r of part) { if (typeof r === "number") continue; if (r.a >= 0) { if (r.a <= la) ok = false; la = r.a; } if (r.b >= 0) { if (r.b <= lb) ok = false; lb = r.b; } }
    pairs++; shared += both; drawn += v.length;
    if (!ok) { bad++; first ||= JSON.stringify({ a, b }); }
  }
  check(`view: on random pairs every line of both sides is drawn once and in order, no row is empty, and no removed line stands ahead of an added one (${pairs} pairs, ${drawn} rows, ${shared} shared)`, bad === 0, bad ? `${bad} wrong, first ${first}` : "");
}

// ---------------------------------------------------------------- 15. comments put into generated text must come out again
{
  const T = "`".repeat(3);
  // Text with no comment mark in it. Comments are then put in at random places, in every form a choice knows, and the result
  // with the choice on must be the result of the bare text with no choice: the same kept lines, the same rows, the right line numbers.
  const CODE = ["index=main sourcetype=foo", "| stats count by host", "| eval x=1", "| where a>b", "$limit = 100", "print(limit)", "  indented call(a, b)", "", "x = y + 2", "| sort - count", "<label>One</label>", "}"];
  const SAY = ["note", "old filter", "see the review", "count per source", "a b c", "threshold raised", "it has a ` in it"];
  const FORMS = {
    spl: { line: (c) => T + " " + c + " " + T, block: (c) => [T + " " + c, "   more of it", "", "   the end " + T], trail: (c) => " " + T + c + T, beside: true },
    xml: { line: (c) => "<!-- " + c + " -->", block: (c) => ["<!-- " + c, "     more of it", "", "     the end -->"], trail: (c) => " <!-- " + c + " -->", beside: true },
    hash: { line: (c) => "# " + c, block: (c) => ["<#", " " + c, "", "#>"], beside: false },
    slash: { line: (c) => "// " + c, block: (c) => ["/* " + c, " * more of it", "", " */"], beside: false },
  };
  function decorate(plain, form, rand) {
    const out = [], nums = [];
    let whole = 0, part = 0;
    const say = () => SAY[Math.floor(rand() * SAY.length)];
    const between = () => {
      const r = rand();
      if (r < 0.15) { out.push((rand() < 0.5 ? "  " : "") + form.line(say())); whole++; }
      else if (r < 0.22) for (const l of form.block(say())) { out.push(l); whole++; }
    };
    for (const line of plain) {
      between();
      let l = line;
      if (form.beside && line.trim() !== "") {
        const r = rand(), start = line.search(/\S/), gap = line.indexOf(" ", start);
        if (r < 0.15) l = line + form.trail(say());
        else if (r < 0.25 && gap > 0) l = line.slice(0, gap) + form.trail(say()) + line.slice(gap);
        else if (r < 0.32 && start === 0) l = form.trail(say()).trim() + " " + line;
      }
      if (l !== line) part++;
      out.push(l); nums.push(out.length);
    }
    between();
    return { lines: out, nums, whole, part };
  }
  const rand = rng(1986);
  for (const kind of ["spl", "xml", "hash", "slash"]) {
    let bad = 0, first = "", pairs = 0, put = 0;
    for (let t = 0; t < 500; t++) {
      const a0 = Array.from({ length: Math.floor(rand() * 30) }, () => CODE[Math.floor(rand() * CODE.length)]);
      const b0 = t % 4 === 0 ? Array.from({ length: Math.floor(rand() * 30) }, () => CODE[Math.floor(rand() * CODE.length)]) : mutate(a0, rand, CODE, rand());
      const a1 = decorate(a0, FORMS[kind], rand), b1 = decorate(b0, FORMS[kind], rand);
      const base = PD.compare(text(a0), text(b0), {}), got = PD.compare(text(a1.lines), text(b1.lines), { comments: kind });
      pairs++; put += a1.whole + a1.part + b1.whole + b1.part;
      const ok = same(got.a.lines, a0) && same(got.b.lines, b0) && same(got.rows, base.rows) && same(got.counts, base.counts)
        && same(Array.from(got.a.nums), a1.nums) && same(Array.from(got.b.nums), b1.nums)
        && got.a.whole === a1.whole && got.a.part === a1.part && got.b.whole === b1.whole && got.b.part === b1.part;
      if (!ok) { bad++; first ||= JSON.stringify({ a: a1.lines, b: b1.lines }); }
    }
    check(`comments put in and taken out again, ${kind}: the kept lines, the rows, the counts and the line numbers are those of the bare text (${pairs} pairs, ${put} comments put in)`, bad === 0, bad ? `${bad} wrong, first ${first}` : "");
  }
}

const out = { file: HTML, md5, bytes: bytes.length, lines: src.split("\n").length - 1, node: process.version, passed: results.length - failed, failed, results };
fs.writeFileSync(path.join(SCRATCH, "engine_results.json"), JSON.stringify(out, null, 1));
console.log(`\n${results.length - failed} passed, ${failed} failed. Ran on ${HTML}, ${out.lines} lines, md5 ${md5}.`);
process.exit(failed ? 1 : 0);
