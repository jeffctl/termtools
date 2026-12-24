// Engine test for edgehash.html. It cuts the script between the ENGINE-BEGIN and ENGINE-END marks out of the page and
// runs those bytes under node, so it tests what ships. The decoder of the page is held against the Base64 and hex
// of node itself, on the real answers of the service and on generated values.
// Run: node tests/edgehash_engine.mjs
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ANSWERS, ERROR_400, CONTENT_ID, PROCESS_LINE, EVENT_TEXT, KNOWN } from "./edgehash_fixture.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HTML = path.join(HERE, "..", "edgehash.html");
const bytes = fs.readFileSync(HTML);
const md5 = crypto.createHash("md5").update(bytes).digest("hex");
const src = bytes.toString("utf8");
const from = src.indexOf("/* ENGINE-BEGIN */"), to = src.indexOf("/* ENGINE-END */");
const EH = new Function(src.slice(from, to) + "\nreturn EH;")();

let failed = 0, passed = 0;
function check(name, ok, detail = "") {
  if (ok) passed++; else failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`);
}
const J = (v) => JSON.stringify(v);
const same = (x, y) => J(x) === J(y);

// A small generator with a fixed start, so every run makes the same values.
function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const BASE = "https://msedge.api.cdp.microsoft.com/api/v2/contents/Browser/namespaces/Default/names/";
const URL_X64 = BASE + "msedge-stable-win-x64/versions/159.0.4402.78/files";
const URL_UPDATE = BASE + "msedgeupdate-stable-win-x86/versions/1.3.331.7/files";

// ---- 1. the name and the version from a text with a file name in it
{
  const cases = [
    ["a bare file name", "MicrosoftEdge_X64_159.0.4402.78.exe", { file: "MicrosoftEdge_X64_159.0.4402.78.exe", name: "msedge-stable-win-x64", version: "159.0.4402.78", second: "", known: true }],
    ["a process line with its path and switches", PROCESS_LINE, { file: "MicrosoftEdge_X64_159.0.4402.78.exe", name: "msedge-stable-win-x64", version: "159.0.4402.78", second: "", known: true }],
    ["an event with doubled backslashes and the name twice", EVENT_TEXT, { file: "MicrosoftEdgeUpdateSetup_X86_1.3.331.7.exe", name: "msedgeupdate-stable-win-x86", version: "1.3.331.7", second: "", known: true }],
    ["a name with a second version", "MicrosoftEdge_X64_159.0.4402.78_159.0.4402.72.exe", { file: "MicrosoftEdge_X64_159.0.4402.78_159.0.4402.72.exe", name: "msedge-stable-win-x64", version: "159.0.4402.78", second: "159.0.4402.72", known: true }],
    ["a name in lower case", "c:\\temp\\microsoftedge_x86_159.0.4402.78.exe", { file: "microsoftedge_x86_159.0.4402.78.exe", name: "msedge-stable-win-x86", version: "159.0.4402.78", second: "", known: true }],
    ["the ARM64 name", "MicrosoftEdge_ARM64_159.0.4402.78.exe", { file: "MicrosoftEdge_ARM64_159.0.4402.78.exe", name: "msedge-stable-win-arm64", version: "159.0.4402.78", second: "", known: true }],
    ["an updater name the service was not seen to answer", "MicrosoftEdgeUpdateSetup_X64_1.3.331.7.exe", { file: "MicrosoftEdgeUpdateSetup_X64_1.3.331.7.exe", name: "msedgeupdate-stable-win-x64", version: "1.3.331.7", second: "", known: false }],
  ];
  for (const [name, text, want] of cases) check("file name: " + name, same(EH.findFile(text), want), J(EH.findFile(text)));
  const none = ["", "   ", "msedge.exe", "MicrosoftEdgeUpdate.exe", "MicrosoftEdge_X64_159.0.4402.exe", "MicrosoftEdge_X64_159.0.4402.78.msi", "MicrosoftEdge_MIPS_159.0.4402.78.exe", "Edge_X64_159.0.4402.78.exe"];
  check("file name: text with none in it gives nothing", none.every((t) => EH.findFile(t) === null), J(none.filter((t) => EH.findFile(t) !== null)));
}

// ---- 2. the address
{
  check("address: the one for Edge 159.0.4402.78 on x64", same(EH.address("msedge-stable-win-x64", "159.0.4402.78"), { url: URL_X64 }), J(EH.address("msedge-stable-win-x64", "159.0.4402.78")));
  check("address: the one for the updater 1.3.331.7", same(EH.address("msedgeupdate-stable-win-x86", "1.3.331.7"), { url: URL_UPDATE }));
  check("address: the page holds the same base and the same origin as this test", EH.BASE === BASE && EH.ORIGIN === "https://msedge.api.cdp.microsoft.com" && BASE.startsWith(EH.ORIGIN + "/"), EH.BASE);
  const a = EH.findFile(PROCESS_LINE);
  check("address: a process line leads to the address of its file list", EH.address(a.name, a.version).url === URL_X64);
  const badNames = ["", " ", "a/b", "a b", "../x", "-x", ".x", "a%2fb", "a?b", "a#b", "a\\b", "a\nb", "msedge-stable-win-x64/versions/1.2.3.4/files?x", "x".repeat(81)];
  check("address: a name with anything but letters, digits, dots and hyphens gives no address", badNames.every((n) => same(EH.address(n, "1.2.3.4"), { error: "name" })), J(badNames.filter((n) => !same(EH.address(n, "1.2.3.4"), { error: "name" }))));
  const badVersions = ["", "latest", "159", "159.0.4402", "159.0.4402.78.1", "1.2.3.x", " 1.2.3.4", "1.2.3.4 ", "1..3.4", "1.2.3.4/files", "123456.1.1.1", "1.2.3.-4"];
  check("address: a version that is not four numbers with dots gives no address", badVersions.every((v) => same(EH.address("msedge-stable-win-x64", v), { error: "version" })), J(badVersions.filter((v) => !same(EH.address("msedge-stable-win-x64", v), { error: "version" }))));
  check("address: every name the page lists gives an address", EH.NAMES.length === 7 && EH.NAMES.every((n) => EH.address(n, "1.2.3.4").url === BASE + n + "/versions/1.2.3.4/files"));
  // Whatever is put in, the page either refuses or gives an address under the one base, with one name and one version in it.
  const r = rng(20261224), alphabet = "abcXYZ019._-/\\?#%&=:@ \n\t'\"<>{}";
  const pick = (n) => { let s = ""; for (let i = 0; i < n; i++) s += alphabet[Math.floor(r() * alphabet.length)]; return s; };
  const shape = /^https:\/\/msedge\.api\.cdp\.microsoft\.com\/api\/v2\/contents\/Browser\/namespaces\/Default\/names\/[A-Za-z0-9][A-Za-z0-9._-]*\/versions\/\d+\.\d+\.\d+\.\d+\/files$/;
  let made = 0, wrong = [];
  for (let i = 0; i < 20000; i++) {
    const name = r() < 0.3 ? "msedge-stable-win-x64" + pick(Math.floor(r() * 3)) : pick(1 + Math.floor(r() * 12));
    const version = r() < 0.5 ? [1, 2, 3, 4].map(() => Math.floor(r() * 500)).join(".") + pick(Math.floor(r() * 2)) : pick(1 + Math.floor(r() * 10));
    const got = EH.address(name, version);
    if (got.url) { made++; if (!shape.test(got.url)) wrong.push(got.url); } else if (got.error !== "name" && got.error !== "version") wrong.push(J(got));
  }
  check("address: 20,000 generated names and versions give an address of the one form or none", wrong.length === 0 && made > 500, `${made} addresses made, ${wrong.length} of another form${wrong.length ? ", first " + J(wrong[0]) : ""}`);
}

// ---- 3. Base64 to bytes to hex
{
  for (const k of KNOWN) {
    const d = EH.decodeHash(k.b64);
    check(`decode: the Sha256 of ${k.file}`, d.hex === k.hex && d.bytes === 32 && !d.error && Buffer.from(k.b64, "base64").toString("hex") === k.hex, d.hex);
  }
  const rfc = [["Zg==", "66"], ["Zm8=", "666f"], ["Zm9v", "666f6f"], ["Zm9vYg==", "666f6f62"], ["Zm9vYmE=", "666f6f6261"], ["Zm9vYmFy", "666f6f626172"]];
  check("decode: the test values of RFC 4648", rfc.every(([b, h]) => EH.toHex(EH.fromBase64(b)) === h), J(rfc.map(([b]) => EH.toHex(EH.fromBase64(b) || []))));
  let allBytes = true;
  for (let i = 0; i < 256; i++) if (EH.toHex([i]) !== Buffer.from([i]).toString("hex")) allBytes = false;
  check("decode: each of the 256 byte values is two lowercase hex characters", allBytes && EH.toHex([0, 1, 15, 16, 255]) === "00010f10ff");
  const r = rng(7);
  let bad = 0, first = "";
  for (let i = 0; i < 20000; i++) {
    const buf = Buffer.from(Array.from({ length: Math.floor(r() * 65) }, () => Math.floor(r() * 256)));
    const b64 = buf.toString("base64");
    const got = EH.fromBase64(b64);
    const ok = buf.length === 0 ? got === null : got !== null && got.length === buf.length && EH.toHex(got) === buf.toString("hex");
    if (!ok) { bad++; if (!first) first = b64; }
  }
  check("decode: 20,000 generated values of 0 to 64 bytes come out as node decodes them", bad === 0, bad ? `${bad} differ, first ${first}` : "");
  bad = 0;
  for (let i = 0; i < 5000; i++) {
    const buf = crypto.createHash("sha256").update("value " + i).digest();
    const d = EH.decodeHash(buf.toString("base64"));
    if (d.error || d.bytes !== 32 || d.hex !== buf.toString("hex") || !/^[0-9a-f]{64}$/.test(d.hex)) bad++;
  }
  check("decode: 5,000 real SHA256 values come out as 64 lowercase hex characters with nothing between them", bad === 0, bad ? bad + " differ" : "");
  const notB64 = ["", "abc", "ab=c", "a===", "=abc", "ab-_", "ab c", "ab\ncd", "ksJda9rTmt/6bI2SAop4RR+zyJFNbCSaZ6cyC09cu6w", "ksJda9rTmt/6bI2SAop4RR+zyJFNbCSaZ6cyC09cu6w=="];
  check("decode: text that is not whole standard Base64 is refused, never guessed at", notB64.every((s) => EH.fromBase64(s) === null && EH.decodeHash(s).error === "not Base64"), J(notB64.filter((s) => EH.fromBase64(s) !== null)));
  const sha1 = EH.decodeHash("gtZqX2QMVuTmm/YHp8+lELmvZkA=");
  check("decode: a value of 20 bytes is named as not a SHA256", sha1.error === "length" && sha1.bytes === 20 && sha1.hex === Buffer.from("gtZqX2QMVuTmm/YHp8+lELmvZkA=", "base64").toString("hex"), J(sha1));
  check("numbers: sizes are written with commas", EH.fmt(287353680) === "287,353,680" && EH.fmt(0) === "0" && EH.fmt(999) === "999" && EH.fmt(1000) === "1,000" && EH.count(1, "file", "files") === "1 file" && EH.count(7, "file", "files") === "7 files");
}

// ---- 4. the answer of the service
const want = (raw) => JSON.parse(raw).map((e) => ({ file: e.FileId, size: e.SizeInBytes, b64: e.Hashes.Sha256, hex: Buffer.from(e.Hashes.Sha256, "base64").toString("hex"), bytes: 32, error: "" }));
{
  const counts = { "msedge-stable-win-x64 159.0.4402.78": 7, "msedge-stable-win-arm64 159.0.4402.78": 11, "msedgeupdate-stable-win-x86 1.3.331.7": 1 };
  for (const [key, raw] of Object.entries(ANSWERS)) {
    const r = EH.readAnswer(raw), w = want(raw);
    check(`answer: ${key}, ${counts[key]} files, each name, size and hash`, r.kind === "files" && r.how === "json" && r.files.length === counts[key] && same(r.files, w), `${r.kind} ${r.how} ${r.files ? r.files.length : 0}`);
    const pretty = EH.readAnswer(JSON.stringify(JSON.parse(raw), null, 2));
    check(`answer: ${key}, the same when the browser shows it indented`, same(pretty.files, w) && pretty.how === "json");
    const wrapped = EH.readAnswer("\uFEFF\r\n  " + JSON.stringify(JSON.parse(raw), null, 4).replace(/\n/g, "\r\n") + "\r\n\r\n");
    check(`answer: ${key}, the same with a byte order mark, CRLF line ends and blank lines around it`, same(wrapped.files, w));
    const numbered = JSON.stringify(JSON.parse(raw), null, 2).split("\n").map((l, i) => String(i + 1).padStart(3, " ") + "  " + l).join("\n");
    const byLabel = EH.readAnswer(numbered);
    check(`answer: ${key}, a copy with a line number ahead of each line is read by its labels`, byLabel.kind === "files" && byLabel.how === "labels" && !!byLabel.why && same(byLabel.files, w), `${byLabel.kind} ${byLabel.how || ""}`);
  }
  const x64 = ANSWERS["msedge-stable-win-x64 159.0.4402.78"], x64Want = want(x64);
  const k0 = EH.readAnswer(x64).files.find((f) => f.file === KNOWN[0].file);
  check("answer: the Edge installer of the fixture carries the hash written out in this test", !!k0 && k0.hex === KNOWN[0].hex && k0.size === KNOWN[0].size && k0.b64 === KNOWN[0].b64);
  const k1 = EH.readAnswer(ANSWERS["msedgeupdate-stable-win-x86 1.3.331.7"]).files[0];
  check("answer: the updater of the fixture carries the hash written out in this test", k1.file === KNOWN[1].file && k1.hex === KNOWN[1].hex && k1.size === KNOWN[1].size);
  const arm = EH.readAnswer(ANSWERS["msedge-stable-win-arm64 159.0.4402.78"]).files;
  check("answer: in the ARM64 list the file with one version in its name is not the first", arm.findIndex((f) => f.file === "MicrosoftEdge_ARM64_159.0.4402.78.exe") > 0, String(arm.findIndex((f) => f.file === "MicrosoftEdge_ARM64_159.0.4402.78.exe")));
  const cutAt = x64.indexOf('"DeliveryOptimization"', x64.indexOf(x64Want[2].b64));
  const cut = EH.readAnswer(x64.slice(0, cutAt));
  check("answer: a copy cut short after the third hash gives the first three files", cut.kind === "files" && cut.how === "labels" && same(cut.files, x64Want.slice(0, 3)), `${cut.kind} ${cut.files ? cut.files.length : 0}`);
  for (const [name, text] of [["alone", KNOWN[0].b64], ["in quotes", '"' + KNOWN[0].b64 + '"'], ["with a line end after it", KNOWN[0].b64 + "\r\n"], ["with spaces around it", "  " + KNOWN[0].b64 + "  "]]) {
    const v = EH.readAnswer(text);
    check(`answer: one Sha256 value ${name}`, v.kind === "files" && v.how === "value" && v.files.length === 1 && v.files[0].hex === KNOWN[0].hex && v.files[0].file === "" && v.files[0].size === null, J(v).slice(0, 120));
  }
  check("answer: a hash that is already hex is named as that", same(EH.readAnswer(KNOWN[0].hex), { kind: "hex", hex: KNOWN[0].hex }) && EH.readAnswer(KNOWN[0].hex.toUpperCase() + "\n").kind === "hex");
  check("answer: the error the service gives for a bad version", same(EH.readAnswer(ERROR_400), { kind: "service", message: "Can't parse MajorVersion of the version parameter (Parameter 'version')" }), J(EH.readAnswer(ERROR_400)));
  check("answer: JSON with no hash in it", same(EH.readAnswer(CONTENT_ID), { kind: "nothing" }) && same(EH.readAnswer("[]"), { kind: "nothing" }) && same(EH.readAnswer("{}"), { kind: "nothing" }));
  check("answer: nothing pasted", same(EH.readAnswer(""), { kind: "empty" }) && same(EH.readAnswer(" \r\n\t "), { kind: "empty" }));
  const junk = ["hello world", "<html><body>404</body></html>", "This page can't be found", "{", "[{\"FileId\":\"a.exe\"", "Sha256: none"];
  check("answer: text that is neither JSON nor a value is refused", junk.every((t) => EH.readAnswer(t).kind === "unread"), J(junk.map((t) => EH.readAnswer(t).kind)));
  const alone = EH.readAnswer(J({ Sha256: KNOWN[1].b64 }));
  check("answer: an object that is only the hashes", alone.kind === "files" && alone.files.length === 1 && alone.files[0].hex === KNOWN[1].hex && alone.files[0].file === "");
  const mixed = EH.readAnswer(J([{ FileId: "good.exe", SizeInBytes: 5, Hashes: { Sha256: KNOWN[0].b64 } }, { FileId: "sha1.exe", SizeInBytes: 6, Hashes: { Sha256: "gtZqX2QMVuTmm/YHp8+lELmvZkA=" } }, { FileId: "junk.exe", Hashes: { Sha256: "not base64 at all" } }, { FileId: "none.exe", Hashes: { Sha1: "gtZqX2QMVuTmm/YHp8+lELmvZkA=" } }]));
  check("answer: a value that is not 32 bytes or not Base64 is marked, and an entry with no Sha256 is left out",
    mixed.files.length === 3 && mixed.files[0].error === "" && mixed.files[1].error === "length" && mixed.files[1].bytes === 20 && mixed.files[2].error === "not Base64" && mixed.files[2].hex === "" && mixed.files[2].size === null, J(mixed.files.map((f) => [f.file, f.error, f.bytes])));
  const markup = '<img src=x onerror="window.__hit=1">';
  const m = EH.readAnswer(J([{ FileId: markup, SizeInBytes: 1, Hashes: { Sha256: KNOWN[0].b64 } }]));
  check("answer: a file name is kept as the text it is", m.files[0].file === markup);
  let deep = { Hashes: { Sha256: KNOWN[0].b64 }, FileId: "deep.exe" };
  for (let i = 0; i < 40; i++) deep = { inner: [deep] };
  let threw = false, deepKind = "";
  try { deepKind = EH.readAnswer(J(deep)).kind; } catch { threw = true; }
  check("answer: JSON nested far deeper than the service nests is walked to a limit and does not fail", !threw && deepKind === "nothing", deepKind);
  const escaped = EH.readAnswer('[{"FileId":"a\\u002Bb.exe","SizeInBytes":12,"Hashes":{"Sha256":"' + KNOWN[0].b64.replace(/\+/g, "\\u002B").replace(/\//g, "\\/") + '"}}]');
  const escapedByLabel = EH.readAnswer('1 [{"FileId":"a\\u002Bb.exe","SizeInBytes":12,"Hashes":{"Sha256":"' + KNOWN[0].b64.replace(/\+/g, "\\u002B").replace(/\//g, "\\/") + '"}}]');
  check("answer: a plus sign or a slash written as a JSON escape decodes the same, as JSON and by labels",
    escaped.files[0].hex === KNOWN[0].hex && escaped.files[0].file === "a+b.exe" && escapedByLabel.how === "labels" && escapedByLabel.files[0].hex === KNOWN[0].hex && escapedByLabel.files[0].file === "a+b.exe" && escapedByLabel.files[0].size === 12);
}

// ---- 5. the path of a tab, the bookmark and the indented answer
{
  const lead = "/api/v2/contents/Browser/namespaces/Default/names/";
  check("path: the path of a file list gives its name and its version", same(EH.fromPath(lead + "msedge-stable-win-x64/versions/159.0.4402.78/files"), { name: "msedge-stable-win-x64", version: "159.0.4402.78" }), J(EH.fromPath(lead + "msedge-stable-win-x64/versions/159.0.4402.78/files")));
  const noPath = ["", "/", lead, lead + "msedge-stable-win-x64", lead + "msedge-stable-win-x64/versions/159.0.4402.78", lead + "msedge-stable-win-x64/versions/latest/files",
    lead + "a b/versions/1.2.3.4/files", lead + "x/versions/1.2.3.4/files/more", "/other" + lead + "x/versions/1.2.3.4/files", lead.toLowerCase() + "x/versions/1.2.3.4/files", lead + "x/versions/1.2.3.4/files?y"];
  check("path: any other path gives nothing", noPath.every((p) => EH.fromPath(p) === null), J(noPath.filter((p) => EH.fromPath(p) !== null)));
  check("path: every address the page builds reads back to the same name and version", EH.NAMES.every((n) => same(EH.fromPath(EH.address(n, "10.20.30.40").url.slice(EH.ORIGIN.length)), { name: n, version: "10.20.30.40" })));
  const mark = EH.bookmark("https://pages.test/termtools/edgehash.html");
  check("bookmark: the text for the address of a page", mark === "javascript:void fetch('https://pages.test/termtools/edgehash.html').then(function(answer){return answer.text()}).then(function(page){document.open(),document.write(page),document.close()})", mark);
  check("bookmark: it is one expression that parses, with no semicolon in it", (() => { try { new Function("return " + mark.slice("javascript:".length)); return !mark.includes(";"); } catch { return false; } })());
  const noMark = ["", "file:///C:/tools/edgehash.html", "http://pages.test/edgehash.html", "https://pages.test/a'b.html", "https://pages.test/x.html?a=1", "https://pages.test/x.html#y", "https://pages.test/x y.html", "https://pages.test/x.html');alert(1)//", "javascript:alert(1)", "https://pages.test"];
  check("bookmark: an address that is not the plain https address of a page gives no bookmark", noMark.every((p) => EH.bookmark(p) === ""), J(noMark.filter((p) => EH.bookmark(p) !== "")));
  const x64 = ANSWERS["msedge-stable-win-x64 159.0.4402.78"];
  check("pretty: JSON comes back indented and holds the same data", EH.pretty(x64) === JSON.stringify(JSON.parse(x64), null, 2) && same(JSON.parse(EH.pretty(x64)), JSON.parse(x64)) && EH.pretty(x64).split("\n").length > 50, String(EH.pretty(x64).split("\n").length));
  check("pretty: text that is not JSON comes back as it is", EH.pretty("not json {") === "not json {" && EH.pretty(KNOWN[0].b64) === KNOWN[0].b64 && EH.pretty("\uFEFF[1]") === "[\n  1\n]");
}

console.log(`\n${passed} passed, ${failed} failed. Ran on ${HTML}, md5 ${md5}, node ${process.version}.`);
process.exit(failed ? 1 : 0);
