// Live test for edgehash.html: the page loaded by its bookmark into a tab of the service, where it asks the service itself.
// A stand-in on 127.0.0.1 plays two hosts. One is the service, with the answers kept in edgehash_fixture and only the
// headers the service sends. The other is a web host that serves the page the way a static site does. The test browser
// is started so that those two host names lead to the stand-in and no other host can be found, and it is told to accept
// the throwaway certificate this test makes with openssl. No request leaves this Mac.
// Run: node tests/edgehash_live.mjs [scratch folder]
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launch, newPage, closePage, close, sleep, Conn } from "./cdp.mjs";
import { ANSWERS, ERROR_400, PROCESS_LINE, EVENT_TEXT, KNOWN } from "./edgehash_fixture.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HTML = path.join(HERE, "..", "edgehash.html");
const SCRATCH = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), "edgehash-live-"));
const PROFILE = path.join(SCRATCH, "profile");
fs.mkdirSync(SCRATCH, { recursive: true });

const bytes = fs.readFileSync(HTML);
const md5 = crypto.createHash("md5").update(bytes).digest("hex");
const SERVICE = "msedge.api.cdp.microsoft.com", SITE = "pages.test";
const ORIGIN = "https://" + SERVICE;
const LEAD = "/api/v2/contents/Browser/namespaces/Default/names/";
const BASE = ORIGIN + LEAD;
const URL_X64 = BASE + "msedge-stable-win-x64/versions/159.0.4402.78/files";
const URL_UPDATE = BASE + "msedgeupdate-stable-win-x86/versions/1.3.331.7/files";
const URL_ARM = BASE + "msedge-stable-win-arm64/versions/159.0.4402.78/files";
const PAGE = "https://" + SITE + "/termtools/edgehash.html";
const MARK = "javascript:void fetch('" + PAGE + "').then(function(answer){return answer.text()}).then(function(page){document.open(),document.write(page),document.close()})";
const X64 = ANSWERS["msedge-stable-win-x64 159.0.4402.78"], ARM = ANSWERS["msedge-stable-win-arm64 159.0.4402.78"], UPDATE = ANSWERS["msedgeupdate-stable-win-x86 1.3.331.7"];
const READ = / read \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC\.$/;

const results = [], facts = {};
let failed = 0;
function check(name, ok, detail = "") {
  results.push({ name, ok: !!ok, detail });
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`);
}
const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
const J = (v) => JSON.stringify(v);
const commas = (n) => String(n).replace(/\B(?=(\d{3})+$)/g, ",");
const want = (raw) => JSON.parse(raw).map((e) => ({ file: e.FileId, bytes: commas(e.SizeInBytes), hex: Buffer.from(e.Hashes.Sha256, "base64").toString("hex") }));
const plain = (rows) => rows.map((r) => ({ file: r.file, bytes: r.bytes, hex: r.hex }));
const text = (id) => `document.getElementById(${J(id)}).textContent`;
const value = (id) => `document.getElementById(${J(id)}).value`;
const shown = (id) => `(() => { const e = document.getElementById(${J(id)}); return !e.hidden && getComputedStyle(e).display !== "none"; })()`;
const READ_ROWS = `(() => [...document.querySelectorAll("#rows tr")].map((tr) => ({
  file: tr.children[0].firstChild ? tr.children[0].firstChild.textContent : "", why: tr.querySelector(".why") ? tr.querySelector(".why").textContent : "",
  bytes: tr.children[1].textContent, hex: tr.querySelector(".hx").textContent, named: tr.classList.contains("named") })))()`;
const CLIP = `(() => {
  const clip = window.__clip = { texts: [] };
  const stub = { writeText(t) { clip.texts.push(t); return Promise.resolve(); } };
  Object.defineProperty(navigator, "clipboard", { configurable: true, get() { return stub; } });
})()`;

// ---- the stand-in
const made = spawnSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=edgehash-test",
  "-keyout", path.join(SCRATCH, "key.pem"), "-out", path.join(SCRATCH, "cert.pem")], { encoding: "utf8" });
if (made.status !== 0) { console.log("FAIL  openssl made no certificate  " + (made.stderr || "").slice(0, 200)); process.exit(1); }
const seen = [];
const server = https.createServer({ key: fs.readFileSync(path.join(SCRATCH, "key.pem")), cert: fs.readFileSync(path.join(SCRATCH, "cert.pem")) }, (req, res) => {
  const host = (req.headers.host || "").split(":")[0];
  seen.push({ host, method: req.method, url: req.url, cookie: req.headers.cookie || "", referer: req.headers.referer || "", mode: req.headers["sec-fetch-mode"] || "" });
  const send = (status, headers, body) => { res.writeHead(status, { ...headers, "content-length": Buffer.byteLength(body) }); res.end(body); };
  if (host === SITE && req.url === "/termtools/edgehash.html") return send(200, { "content-type": "text/html; charset=utf-8", "access-control-allow-origin": "*", "cache-control": "max-age=600" }, bytes);
  if (host === SERVICE) {
    const m = req.url.startsWith(LEAD) ? /^([^/]+)\/versions\/([^/]+)\/files$/.exec(req.url.slice(LEAD.length)) : null;
    const body = m ? ANSWERS[m[1] + " " + m[2]] : undefined;
    if (body) return send(200, { "content-type": "application/json; charset=utf-8" }, body);
    if (m && m[2] === "9.9.9.9") return send(400, { "content-type": "application/json; charset=utf-8" }, ERROR_400);
  }
  send(404, {}, "");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const PORT = server.address().port;

async function pagesNow(b) { return (await (await fetch(`http://127.0.0.1:${b.port}/json/list`)).json()).filter((t) => t.type === "page"); }
async function setText(page, id, value_) {
  await page.eval(`(() => { const t = document.getElementById(${J(id)}); t.focus(); t.select(); })()`);
  if (value_.length) await page.send("Input.insertText", { text: value_ });
  else await page.eval(`(() => { const t = document.getElementById(${J(id)}); t.value = ""; t.dispatchEvent(new Event("input", { bubbles: true })); })()`);
}
async function fullShot(page, file) {
  const m = await page.send("Page.getLayoutMetrics");
  const z = m.cssContentSize || m.contentSize;
  const r = await page.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { x: 0, y: 0, width: Math.ceil(z.width), height: Math.ceil(z.height), scale: 1 } });
  fs.writeFileSync(file, Buffer.from(r.data, "base64"));
  return file;
}
// Waits for the line under the address to tell of a new answer, then gives that line back.
async function answered(page, before) {
  await page.waitFor(`(() => { const s = document.getElementById("urlStatus").textContent; return s !== ${J(before)} && s.includes(" read "); })()`, 15000, "an answer of the service");
  return page.eval(text("urlStatus"));
}

let exitCode = 1;
const b = await launch(PROFILE, "1500,1100", [`--host-resolver-rules=MAP ${SERVICE} 127.0.0.1:${PORT}, MAP ${SITE} 127.0.0.1:${PORT}, MAP * ~NOTFOUND , EXCLUDE 127.0.0.1`, "--ignore-certificate-errors"]);
try {
  facts.browser = b.version;

  // ---- 1. the page from its web address: not live, and the bookmark it hands out
  const first = await newPage(b);
  await first.goto(PAGE);
  await first.eval(CLIP);
  check("web page: opened from a web address it is not live. It shows Open, the answer box and Copy bookmark",
    (await first.eval(`document.body.classList.contains("live")`)) === false && (await first.eval(text("open"))) === "open" && (await first.eval(shown("paneAnswer"))) && (await first.eval(shown("copyMark"))));
  await setText(first, "fileText", PROCESS_LINE);
  await first.click(`document.getElementById("copyMark")`);
  await first.waitFor(`window.__clip.texts.length === 1`, 5000, "the bookmark on the clipboard");
  check("web page: Copy bookmark gives the bookmark that loads this same page, and shows it with how to use it",
    same(await first.eval("window.__clip.texts"), [MARK]) && (await first.eval(text("markText"))) === MARK && (await first.eval(shown("markBox")))
    && (await first.eval(text("urlStatus"))) === `The bookmark copied to the clipboard, ${MARK.length} characters.`, (await first.eval(text("markText"))).slice(0, 200));
  await first.send("Emulation.setDeviceMetricsOverride", { width: 1500, height: 1000, deviceScaleFactor: 1, mobile: false });
  facts.shotMark = await fullShot(first, path.join(SCRATCH, "edgehash_bookmark.png"));
  check("web page: the bookmark is one line with no semicolon and no quote but the two around the address", !MARK.includes(";") && !MARK.includes('"') && MARK.split("'").length === 3 && !/\s{2}|\n/.test(MARK));

  // ---- 2. Open, then the bookmark pressed in the tab that Open made
  const before = new Set((await pagesNow(b)).map((t) => t.id));
  await first.click(`document.getElementById("open")`);
  let made_ = [];
  for (let i = 0; i < 100 && !made_.length; i++) { await sleep(50); made_ = (await pagesNow(b)).filter((t) => !before.has(t.id)); }
  check("open: one new tab, at the address of the file list with the file name after a # sign", made_.length === 1 && made_[0].url === URL_X64 + "#MicrosoftEdge_X64_159.0.4402.78.exe", J(made_.map((t) => t.url)));
  const tab = await Conn.open(made_[0].webSocketDebuggerUrl);
  tab.targetId = made_[0].id;
  const log = { console: [], requests: [] };
  tab.on((method, p) => {
    if (method === "Runtime.exceptionThrown") log.console.push("exception: " + (p.exceptionDetails.exception?.description || p.exceptionDetails.text));
    else if (method === "Log.entryAdded" && (p.entry.level === "error" || p.entry.level === "warning")) log.console.push(p.entry.level + ": " + p.entry.text);
    else if (method === "Network.requestWillBeSent") log.requests.push(p.request.method + " " + p.request.url);
  });
  for (const d of ["Page.enable", "Runtime.enable", "Log.enable", "Network.enable"]) await tab.send(d);
  await tab.waitFor(`document.readyState === "complete"`, 15000, "the tab with the answer");
  const raw = await tab.eval(`({ origin: location.origin, type: document.contentType, body: document.body.innerText.trim() })`);
  check("open: the tab shows the answer of the service as it came, on the origin of the service", raw.origin === ORIGIN && raw.type === "application/json" && raw.body === X64, J({ origin: raw.origin, type: raw.type, length: raw.body.length }));
  await tab.eval(`document.cookie = "probe=1; path=/"`);
  const mark0 = seen.length;
  await tab.eval(`(() => { location.href = ${J(MARK)}; })()`);
  await tab.waitFor(`document.title === "Edge Hash" && !!document.getElementById("urlStatus") && document.getElementById("urlStatus").textContent.includes(" read ")`, 20000, "the page loaded by the bookmark, with its first answer");
  await tab.eval(CLIP);
  let status = await tab.eval(text("urlStatus"));
  let rows = await tab.eval(READ_ROWS);
  check("bookmark: the tab turns into the page, live, still on the origin of the service",
    (await tab.eval(`document.body.classList.contains("live")`)) === true && (await tab.eval("location.origin")) === ORIGIN && (await tab.eval(`document.querySelector("h1").textContent`)).startsWith("edgehash ")
    && (await tab.eval(text("about"))) === "live in a tab of the service: it asks the service itself and saves nothing");
  check("bookmark: live, the button reads Get, and the answer box and Copy bookmark are gone",
    (await tab.eval(text("open"))) === "get" && !(await tab.eval(shown("paneAnswer"))) && !(await tab.eval(shown("copyMark"))) && !(await tab.eval(shown("markBox"))));
  check("bookmark: the name and the version come from the address of the tab, and the page asks at once with no paste",
    (await tab.eval(value("optName"))) === "msedge-stable-win-x64" && (await tab.eval(value("optVersion"))) === "159.0.4402.78" && (await tab.eval(text("url"))) === URL_X64
    && /^HTTP 200, 7 files, read /.test(status) && READ.test(status), status);
  check("bookmark: 7 rows, each with the name, the size and the hash node gives for the same Base64", same(plain(rows), want(X64)), J(plain(rows).slice(0, 1)));
  check("bookmark: the file name after the # sign is put in the first box, and its row is marked",
    (await tab.eval(value("fileText"))) === "MicrosoftEdge_X64_159.0.4402.78.exe" && rows.filter((r) => r.named).length === 1 && rows.find((r) => r.named).file === KNOWN[0].file && rows.find((r) => r.named).hex === KNOWN[0].hex
    && rows.find((r) => r.named).why === "the file named above", J(rows.filter((r) => r.named)));
  check("bookmark: the address of the tab is the address that was asked, with nothing after it", (await tab.eval("location.href")) === URL_X64, await tab.eval("location.href"));

  // ---- 3. the raw answer under the table
  {
    check("raw: hidden until asked for", !(await tab.eval(shown("raw"))) && (await tab.eval(text("rawToggle"))) === "show raw");
    await tab.send("Emulation.setDeviceMetricsOverride", { width: 1500, height: 1000, deviceScaleFactor: 1, mobile: false });
    facts.shot = await fullShot(tab, path.join(SCRATCH, "edgehash_live.png"));
    await tab.click(`document.getElementById("rawToggle")`);
    facts.shotRaw = await fullShot(tab, path.join(SCRATCH, "edgehash_live_raw.png"));
    check("raw: Show raw gives the answer indented, the same data as it came", (await tab.eval(shown("raw"))) && (await tab.eval(text("raw"))) === JSON.stringify(JSON.parse(X64), null, 2) && (await tab.eval(text("rawToggle"))) === "hide raw", J((await tab.eval(text("raw"))).slice(0, 40)));
    await tab.click(`document.getElementById("copyRaw")`);
    await tab.waitFor(`window.__clip.texts.length === 1`, 5000, "the raw answer on the clipboard");
    check("raw: Copy raw gives the answer character for character as the service sent it", same(await tab.eval("window.__clip.texts"), [X64]) && (await tab.eval(text("status"))) === `The answer as it came copied to the clipboard, ${commas(X64.length)} characters.`, await tab.eval(text("status")));
    await tab.click(`document.getElementById("rawToggle")`);
    check("raw: Hide raw takes it off the page again", !(await tab.eval(shown("raw"))) && (await tab.eval(text("raw"))) === "" && (await tab.eval(text("rawToggle"))) === "show raw");
  }

  // ---- 4. the next questions, asked from the live tab
  {
    await setText(tab, "fileText", EVENT_TEXT);
    await tab.click(`document.getElementById("open")`);
    status = await answered(tab, status);
    rows = await tab.eval(READ_ROWS);
    check("live: a new file name and Get give the updater, one row, marked, with the hash written out in the fixture",
      /^HTTP 200, 1 file, read /.test(status) && rows.length === 1 && rows[0].named && rows[0].file === KNOWN[1].file && rows[0].hex === KNOWN[1].hex && rows[0].bytes === "1,995,656" && (await tab.eval("location.href")) === URL_UPDATE, status + " " + J(rows));
    await setText(tab, "fileText", "MicrosoftEdge_ARM64_159.0.4402.78.exe");
    await tab.key("Enter", "Enter", 13, 2);
    status = await answered(tab, status);
    rows = await tab.eval(READ_ROWS);
    const armWant = want(ARM), at = armWant.findIndex((r) => r.file === "MicrosoftEdge_ARM64_159.0.4402.78.exe");
    check("live: Ctrl+Enter asks too. The ARM64 list gives 11 rows and marks the named file, which is not the first",
      /^HTTP 200, 11 files, read /.test(status) && same(plain(rows), armWant) && at > 0 && rows[at].named && rows.filter((r) => r.named).length === 1 && (await tab.eval("location.href")) === URL_ARM, status);
    await setText(tab, "optVersion", "1.2.3.4");
    await tab.click(`document.getElementById("open")`);
    status = await answered(tab, status);
    check("live: a version the service does not have gives its 404 in words, and the result before it is gone",
      /^HTTP 404, read /.test(status) && READ.test(status) && (await tab.eval(text("message"))) === "HTTP 404. The service has no such name or version." && !(await tab.eval(shown("result"))), status + " | " + (await tab.eval(text("message"))));
    await setText(tab, "optVersion", "9.9.9.9");
    await tab.click(`document.getElementById("open")`);
    status = await answered(tab, status);
    check("live: an error the service words itself is shown in its words",
      /^HTTP 400, an error from the service, read /.test(status) && (await tab.eval(text("message"))) === "The service answered with an error: Can't parse MajorVersion of the version parameter (Parameter 'version')" && !(await tab.eval(shown("result"))), status + " | " + (await tab.eval(text("message"))));
    await setText(tab, "optVersion", "159.0");
    const n = seen.length;
    await tab.click(`document.getElementById("open")`).catch(() => {});
    await tab.key("Enter", "Enter", 13, 2);
    await sleep(400);
    check("live: with a version that is not four numbers, nothing is asked", seen.length === n && (await tab.eval(text("urlStatus"))) === "The version is four numbers with dots between them, such as 159.0.4402.78.", await tab.eval(text("urlStatus")));
  }

  // ---- 5. what went over the wire
  {
    const after = seen.slice(mark0);
    const toService = after.filter((r) => r.host === SERVICE), toSite = after.filter((r) => r.host === SITE);
    check("wire: after the bookmark, the page was fetched once from its web address and the service got five plain GETs of file lists",
      toSite.length === 1 && toSite[0].method === "GET" && toSite[0].url === "/termtools/edgehash.html" && toService.length === 5 && toService.every((r) => r.method === "GET" && /^\/api\/v2\/contents\/Browser\/namespaces\/Default\/names\/[^/]+\/versions\/[^/]+\/files$/.test(r.url)), J(after.map((r) => r.host + " " + r.method + " " + r.url.slice(-60))));
    check("wire: a cookie was set for the service before the bookmark, and no question of the page carried it or a referrer",
      (await tab.eval("document.cookie")).includes("probe=1") && toService.every((r) => r.cookie === "" && r.referer === ""), J(toService.map((r) => [r.cookie, r.referer])));
    check("wire: every host the two tabs asked was one of the two the stand-in plays", seen.every((r) => r.host === SERVICE || r.host === SITE) && log.requests.every((u) => u.includes("//" + SERVICE + "/") || u.includes("//" + SITE + "/")), J(log.requests.slice(0, 3)));
    check("quiet: no error and no warning came from the live tab but the two failed answers the test asked for",
      log.console.every((l) => /status of 40[04]/.test(l)) && log.console.length <= 2, J(log.console.slice(0, 4)));
  }

  // ---- 6. the bookmark pressed on a page that is not the service
  {
    await first.eval(`(() => { location.href = ${J(MARK)}; })()`);
    await sleep(800);
    await first.waitFor(`document.title === "Edge Hash" && !!document.getElementById("open")`, 10000, "the page loaded over itself");
    check("elsewhere: pressed on another site, the bookmark loads the page not live, so it asks nothing",
      (await first.eval(`document.body.classList.contains("live")`)) === false && (await first.eval(text("open"))) === "open" && (await first.eval("location.origin")) === "https://" + SITE);
  }
  try { await fetch(`http://127.0.0.1:${b.port}/json/close/${tab.targetId}`); } catch { /* gone */ }
  await closePage(b, first);
  exitCode = failed ? 1 : 0;
} catch (e) {
  check("the test ran to the end", false, e.stack || String(e));
} finally {
  await close(b);
  server.close();
}

await sleep(300);
const left = spawnSync("pgrep", ["-f", PROFILE], { encoding: "utf8" }).stdout.trim().split("\n").filter(Boolean);
check("leftovers: no browser process is left running", left.length === 0, left.length ? "pids " + left.join(", ") : "");
fs.rmSync(PROFILE, { recursive: true, force: true });
for (const f of ["key.pem", "cert.pem"]) fs.rmSync(path.join(SCRATCH, f), { force: true });
if (failed) exitCode = 1;

console.log(`\n${results.length - failed} passed, ${failed} failed. Ran on ${HTML}, md5 ${md5}, in ${facts.browser}.`);
process.exit(exitCode);
