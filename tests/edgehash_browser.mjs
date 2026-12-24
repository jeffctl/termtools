// Browser test for edgehash.html. It opens the page from disk in a headless browser and uses it the way a person would:
// typed and pasted text, real clicks, Ctrl+Enter, the Tab key. It also measures the layout at four window widths and
// takes a picture of the page at each.
// Run: node tests/edgehash_browser.mjs [scratch folder]
// The test browser is started so that it can find no outside host, so the tab the page opens goes nowhere. The clipboard
// calls of the page are replaced with stand-ins before the page loads, so the system clipboard is never touched.
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { launch, newPage, closePage, close, sleep } from "./cdp.mjs";
import { ANSWERS, ERROR_400, CONTENT_ID, PROCESS_LINE, EVENT_TEXT, KNOWN } from "./edgehash_fixture.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HTML = path.join(HERE, "..", "edgehash.html");
const URL_ = pathToFileURL(HTML).href;
const SCRATCH = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), "edgehash-browser-"));
const PROFILE = path.join(SCRATCH, "profile");
fs.mkdirSync(SCRATCH, { recursive: true });

const bytes = fs.readFileSync(HTML);
const md5 = crypto.createHash("md5").update(bytes).digest("hex");
const CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
const BASE = "https://msedge.api.cdp.microsoft.com/api/v2/contents/Browser/namespaces/Default/names/";
const URL_X64 = BASE + "msedge-stable-win-x64/versions/159.0.4402.78/files";
const URL_UPDATE = BASE + "msedgeupdate-stable-win-x86/versions/1.3.331.7/files";
const X64 = ANSWERS["msedge-stable-win-x64 159.0.4402.78"], ARM = ANSWERS["msedge-stable-win-arm64 159.0.4402.78"], UPDATE = ANSWERS["msedgeupdate-stable-win-x86 1.3.331.7"];
const SUMMARY = "Each Sha256 is decoded from Base64 to its 32 bytes and written as 64 hex characters, lowercase, with nothing between them.";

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
// What the rows must hold, worked out here with the Base64 and hex of node, not with the code of the page.
const want = (raw) => JSON.parse(raw).map((e) => ({ file: e.FileId, bytes: commas(e.SizeInBytes), hex: Buffer.from(e.Hashes.Sha256, "base64").toString("hex") }));

// Stand-ins for the clipboard, and a note of every link the page presses.
const STUBS = `(() => {
  const clip = window.__clip = { texts: [], execs: [], textMode: "ok", execMode: "ok" };
  const refuse = () => Promise.reject(new DOMException("refused by the test stand-in", "NotAllowedError"));
  const stub = { writeText(t) { if (clip.textMode !== "ok") return refuse(); clip.texts.push(t); return Promise.resolve(); } };
  Object.defineProperty(navigator, "clipboard", { configurable: true, get() { return stub; } });
  document.execCommand = function (cmd) { clip.execs.push({ cmd, selected: String(window.getSelection()) }); return clip.execMode === "ok"; };
  window.__links = [];
  document.addEventListener("click", (e) => {
    const a = e.target;
    if (a && a.tagName === "A") window.__links.push({ href: a.href, target: a.target, rel: a.rel });
  }, true);
})();`;

const READ_ROWS = `(() => [...document.querySelectorAll("#rows tr")].map((tr) => ({
  file: tr.children[0].firstChild ? tr.children[0].firstChild.textContent : "", why: tr.querySelector(".why") ? tr.querySelector(".why").textContent : "",
  bytes: tr.children[1].textContent, hex: tr.querySelector(".hx").textContent, named: tr.classList.contains("named"),
  bad: tr.children[2].classList.contains("bad"), button: !!tr.querySelector("button") })))()`;
const text = (id) => `document.getElementById(${J(id)}).textContent`;
const value = (id) => `document.getElementById(${J(id)}).value`;
const vis = (id) => `!document.getElementById(${J(id)}).hidden`;
const plain = (rows) => rows.map((r) => ({ file: r.file, bytes: r.bytes, hex: r.hex }));

function watch(page, log) {
  page.on((method, p) => {
    if (method === "Runtime.consoleAPICalled" && (p.type === "error" || p.type === "warning" || p.type === "assert")) log.console.push(p.type + ": " + p.args.map((a) => a.value ?? a.description ?? "").join(" "));
    else if (method === "Runtime.exceptionThrown") log.console.push("exception: " + (p.exceptionDetails.exception?.description || p.exceptionDetails.text));
    else if (method === "Log.entryAdded" && (p.entry.level === "error" || p.entry.level === "warning")) log.console.push(p.entry.level + " (" + p.entry.source + "): " + p.entry.text);
    else if (method === "Network.requestWillBeSent") log.requests.push(p.request.url);
    else if (method === "Page.javascriptDialogOpening") { log.dialogs.push(p.type + ": " + p.message); page.send("Page.handleJavaScriptDialog", { accept: false }).catch(() => {}); }
  });
}

// The whole field is replaced the way a paste over a selection does it, and the page hears an input event.
async function setText(page, id, value_) {
  await page.eval(`(() => { const t = document.getElementById(${J(id)}); t.focus(); t.select(); })()`);
  if (value_.length) await page.send("Input.insertText", { text: value_ });
  else await page.eval(`(() => { const t = document.getElementById(${J(id)}); t.value = ""; t.dispatchEvent(new Event("input", { bubbles: true })); })()`);
}
async function pagesNow(b) { return (await (await fetch(`http://127.0.0.1:${b.port}/json/list`)).json()).filter((t) => t.type === "page"); }
// The tabs that were not there before, with the address each was sent to. Each is closed again.
async function newTabs(b, before, seen) {
  let fresh = [];
  for (let i = 0; i < 60 && !fresh.length; i++) { await sleep(50); fresh = (await pagesNow(b)).filter((t) => !before.has(t.id)); }
  await sleep(400);
  const now = (await pagesNow(b)).filter((t) => !before.has(t.id));
  const urls = now.map((t) => t.url).concat(seen.filter((s) => now.some((t) => t.id === s.id)).map((s) => s.url));
  for (const t of now) { try { await fetch(`http://127.0.0.1:${b.port}/json/close/${t.id}`); } catch { /* gone */ } }
  await sleep(150);
  return { count: now.length, urls };
}
async function fullShot(page, file) {
  const m = await page.send("Page.getLayoutMetrics");
  const s = m.cssContentSize || m.contentSize;
  const r = await page.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { x: 0, y: 0, width: Math.ceil(s.width), height: Math.ceil(s.height), scale: 1 } });
  fs.writeFileSync(file, Buffer.from(r.data, "base64"));
  return file;
}

let exitCode = 1;
const b = await launch(PROFILE, "1500,1100", ["--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1"]);
try {
  facts.browser = b.version;
  const seen = [];
  b.browser.on((method, p) => { if (method === "Target.targetCreated" || method === "Target.targetInfoChanged") seen.push({ id: p.targetInfo.targetId, url: p.targetInfo.url }); });
  await b.browser.send("Target.setDiscoverTargets", { discover: true });

  const page = await newPage(b);
  const log = { console: [], requests: [], dialogs: [] };
  watch(page, log);
  await page.send("Page.addScriptToEvaluateOnNewDocument", { source: STUBS });
  await page.send("Emulation.setDeviceMetricsOverride", { width: 1500, height: 1100, deviceScaleFactor: 1, mobile: false });
  await page.goto(URL_);

  // ---- 1. the page as it opens
  {
    const heading = bytes.toString("utf8").split("\n")[1].match(/^<!-- Edge Hash v(\d+\.\d+), /);
    check("opens: the top line carries the name and the version of the heading", (await page.eval(`document.querySelector("h1").textContent`)) === "edgehash " + (heading ? heading[1] : "?"), await page.eval(`document.querySelector("h1").textContent`));
    check("opens: the policy tag is the one asked for", (await page.eval(`document.querySelector('meta[http-equiv="Content-Security-Policy"]').content`)) === CSP);
    const names = await page.eval(`[...document.getElementById("optName").options].map((o) => o.value)`);
    check("opens: the name list holds the seven names and other, with Edge on x64 chosen", names.length === 8 && names[0] === "msedge-stable-win-x64" && names[7] === "other" && (await page.eval(value("optName"))) === "msedge-stable-win-x64", J(names));
    check("opens: the cursor is in the box for the text of the alert", (await page.eval("document.activeElement.id")) === "alertText");
    check("opens: with no version there is no address, the line says what is missing and Open is off",
      (await page.eval(text("address"))) === "Set the version to get the address." && (await page.eval(`document.getElementById("open").disabled && document.getElementById("copyUrl").disabled`)) === true, await page.eval(text("address")));
    check("opens: no result and no message are shown", !(await page.eval(vis("result"))) && !(await page.eval(vis("message"))) && (await page.eval(text("capAlert"))) === "Empty" && (await page.eval(text("capAnswer"))) === "Empty");
    facts.font = await page.eval(`(() => { const want = getComputedStyle(document.body).fontFamily.split(",").map((s) => s.trim().replace(/^"|"$/g, "")); return want.find((f) => document.fonts.check("15px " + JSON.stringify(f))) || "none of the list"; })()`);
  }

  // ---- 2. the text of the alert sets the name and the version
  {
    await setText(page, "alertText", PROCESS_LINE);
    check("alert: a process line sets the name and the version", (await page.eval(value("optName"))) === "msedge-stable-win-x64" && (await page.eval(value("optVersion"))) === "159.0.4402.78", (await page.eval(value("optName"))) + " " + (await page.eval(value("optVersion"))));
    check("alert: the caption under the box says what was read", (await page.eval(text("capAlert"))) === "Read MicrosoftEdge_X64_159.0.4402.78.exe: name msedge-stable-win-x64, version 159.0.4402.78", await page.eval(text("capAlert")));
    check("alert: the address line shows the address of the file list", (await page.eval(text("url"))) === URL_X64 && (await page.eval(text("address"))) === "address " + URL_X64, await page.eval(text("address")));
    check("alert: Open and Copy address are on", (await page.eval(`!document.getElementById("open").disabled && !document.getElementById("copyUrl").disabled`)) === true);
  }

  // ---- 3. the address can be copied
  {
    await page.click(`document.getElementById("copyUrl")`);
    await page.waitFor(`document.getElementById("urlStatus").textContent !== ""`, 5000, "the status after Copy address");
    check("copy address: the clipboard gets the address", same(await page.eval("window.__clip.texts"), [URL_X64]) && (await page.eval(text("urlStatus"))) === `The address copied to the clipboard, ${URL_X64.length} characters.`, await page.eval(text("urlStatus")));
    await page.eval(`window.__clip.textMode = "refuse"`);
    await page.click(`document.getElementById("copyUrl")`);
    await page.waitFor(`document.getElementById("urlStatus").textContent.includes("older")`, 5000, "the status after the older copy");
    const ex = await page.eval("window.__clip.execs");
    check("copy address: when the clipboard refuses, the address is selected and the older copy command is used", ex.length === 1 && ex[0].cmd === "copy" && ex[0].selected === URL_X64, J(ex));
    await page.eval(`window.__clip.execMode = "refuse"`);
    await page.click(`document.getElementById("copyUrl")`);
    await page.waitFor(`document.getElementById("urlStatus").textContent.includes("press Ctrl+C")`, 5000, "the status after both refusals");
    check("copy address: when both refuse, the address stays selected and the line says to press Ctrl+C",
      (await page.eval("String(window.getSelection())")) === URL_X64 && (await page.eval(text("urlStatus"))) === `The browser did not allow the copy. The address is selected, ${URL_X64.length} characters: press Ctrl+C.`, await page.eval(text("urlStatus")));
    await page.eval(`(() => { window.__clip.textMode = "ok"; window.__clip.execMode = "ok"; window.__clip.texts = []; window.__clip.execs = []; })()`);
  }

  // ---- 4. Open sends a tab to the address and leaves the page ready for the paste
  {
    let before = new Set((await pagesNow(b)).map((t) => t.id));
    await page.click(`document.getElementById("open")`);
    let tabs = await newTabs(b, before, seen);
    const links = await page.eval("window.__links");
    check("open: one new tab, sent to the address on the address line", tabs.count === 1 && tabs.urls.includes(URL_X64), J(tabs));
    check("open: the link is opened in a tab of its own with no way back to this page and no referrer", links.length === 1 && links[0].href === URL_X64 && links[0].target === "_blank" && links[0].rel === "noopener noreferrer", J(links));
    check("open: the link is gone from the page after it is pressed", (await page.eval(`document.querySelectorAll("a").length`)) === 0);
    check("open: the cursor waits in the answer box, and the line under the address says what to do next",
      (await page.eval("document.activeElement.id")) === "answerText" && (await page.eval(text("urlStatus"))).startsWith("Opened in a new tab. There: Ctrl+A, Ctrl+C, then close the tab. Here: Ctrl+V."), await page.eval(text("urlStatus")));
    before = new Set((await pagesNow(b)).map((t) => t.id));
    await page.send("Page.bringToFront");
    await page.eval(`document.getElementById("optVersion").focus()`);
    await page.key("Enter", "Enter", 13, 2);
    tabs = await newTabs(b, before, seen);
    check("open: Ctrl+Enter opens the same address", tabs.count === 1 && tabs.urls.includes(URL_X64) && (await page.eval("window.__links.length")) === 2, J(tabs));
    await page.send("Page.bringToFront");
  }

  // ---- 5. the pasted answer is decoded
  {
    await setText(page, "answerText", X64);
    await page.waitFor(vis("result"), 5000, "the result of the first answer");
    const rows = await page.eval(READ_ROWS), w = want(X64);
    check("answer: 7 rows, each with the name, the size and the hash node gives for the same Base64", same(plain(rows), w), J(plain(rows).slice(0, 1)));
    check("answer: every hash is 64 lowercase hex characters with nothing else in the cell", rows.every((r) => /^[0-9a-f]{64}$/.test(r.hex) && !r.bad && r.button));
    const k = rows.find((r) => r.file === KNOWN[0].file);
    check("answer: the Edge installer shows the hash written out in the fixture", !!k && k.hex === KNOWN[0].hex && k.bytes === "287,353,680", k ? k.hex : "row not found");
    check("answer: the file of the alert, and no other, is marked", rows.filter((r) => r.named).length === 1 && !!k && k.named && k.why === "the file in the alert", J(rows.filter((r) => r.named).map((r) => r.file)));
    check("answer: the title, the caption and the line on how the hash is written",
      (await page.eval(text("resTitle"))) === "7 files in the answer" && (await page.eval(text("capAnswer"))) === "7 files" && (await page.eval(text("summary"))) === SUMMARY && (await page.eval(text("notes"))) === "",
      (await page.eval(text("resTitle"))) + " | " + (await page.eval(text("capAnswer"))));
    check("answer: the box still holds the answer as it was pasted, character for character", (await page.eval(value("answerText"))) === X64);
    const at = rows.findIndex((r) => r.file === KNOWN[0].file);
    await page.click(`document.querySelectorAll("#rows tr")[${at}].querySelector("button")`);
    await page.waitFor(`document.getElementById("status").textContent !== ""`, 5000, "the status after Copy on a row");
    check("answer: Copy on a row puts its hash on the clipboard", same(await page.eval("window.__clip.texts"), [KNOWN[0].hex]) && (await page.eval(text("status"))) === `The hash of ${KNOWN[0].file} copied to the clipboard, 64 characters.`, await page.eval(text("status")));
    await page.click(`document.querySelectorAll("#rows tr")[3].querySelector("button")`);
    await page.waitFor(`window.__clip.texts.length === 2`, 5000, "the clipboard after Copy on the fourth row");
    check("answer: Copy on another row puts the hash of that row on the clipboard, not that of the first", same(await page.eval("window.__clip.texts"), [KNOWN[0].hex, w[3].hex]) && w[3].hex !== w[0].hex
      && (await page.eval(text("status"))) === `The hash of ${w[3].file} copied to the clipboard, 64 characters.`, J(await page.eval("window.__clip.texts")));
    await page.eval(`window.__clip.textMode = "refuse"`);
    await page.click(`document.querySelectorAll("#rows tr")[1].querySelector("button")`);
    await page.waitFor(`document.getElementById("status").textContent.includes("older")`, 5000, "the status after the older copy on a row");
    const ex = await page.eval("window.__clip.execs");
    check("answer: when the clipboard refuses, the hash of that row is selected and the older copy command is used", ex.length === 1 && ex[0].selected === w[1].hex, J(ex));
    await page.eval(`(() => { window.__clip.textMode = "ok"; window.__clip.texts = []; window.__clip.execs = []; })()`);
  }

  // ---- 6. the layout at four widths, with this answer on the page
  for (const width of [1920, 1366, 1024, 700]) {
    await page.send("Emulation.setDeviceMetricsOverride", { width, height: 1000, deviceScaleFactor: 1, mobile: false });
    await sleep(150);
    const m = await page.eval(`(() => {
      const wide = [...document.querySelectorAll("body *")].filter((e) => e.getClientRects().length && e.getBoundingClientRect().right > window.innerWidth + 0.5).map((e) => e.tagName + "#" + e.id + "." + e.className);
      const lh = parseFloat(getComputedStyle(document.body).lineHeight);
      return { inner: window.innerWidth, scroll: document.documentElement.scrollWidth, wide: wide.slice(0, 5), lh,
        hexLines: [...document.querySelectorAll("#rows td.hex .hx")].map((td) => { const r = document.createRange(); r.selectNodeContents(td); return new Set([...r.getClientRects()].map((q) => Math.round(q.top))).size; }),
        alertScroll: document.getElementById("alertText").scrollWidth - document.getElementById("alertText").clientWidth,
        answerScroll: document.getElementById("answerText").scrollWidth - document.getElementById("answerText").clientWidth,
        url: document.getElementById("url").getBoundingClientRect().right };
    })()`);
    check(`layout at ${width}: the page does not scroll sideways and nothing reaches past the window`, m.scroll <= m.inner && m.wide.length === 0 && m.url <= m.inner, J(m));
    check(`layout at ${width}: the two boxes wrap their text and do not scroll sideways`, m.alertScroll <= 0 && m.answerScroll <= 0, `${m.alertScroll} ${m.answerScroll}`);
    if (width >= 1366) check(`layout at ${width}: each hash stands on one line`, m.hexLines.length === 7 && m.hexLines.every((n) => n === 1), J(m.hexLines));
    facts["shot" + width] = await fullShot(page, path.join(SCRATCH, `edgehash_${width}.png`));
  }
  await page.send("Emulation.setDeviceMetricsOverride", { width: 1500, height: 1100, deviceScaleFactor: 1, mobile: false });

  // ---- 7. the keyboard
  {
    const ORDER = ["alertText", "open", "optName", "optVersion", "copyUrl", "clearAnswer", "answerText"];
    await page.eval(`document.getElementById("clearAlert").focus()`);
    const walk = [];
    for (const id of ORDER) {
      await page.key("Tab", "Tab", 9);
      walk.push({ want: id, at: await page.eval("document.activeElement.id"), marked: await page.eval(`document.activeElement.matches(":focus-visible")`) });
    }
    await page.key("Tab", "Tab", 9);
    const afterBox = await page.eval(`document.activeElement.tagName + " " + document.activeElement.textContent + " " + !!document.activeElement.closest("#rows tr")`);
    check("keyboard: the Tab key reaches the controls in the order they are read, each with a focus mark, then the first Copy of the table",
      walk.every((x) => x.at === x.want && x.marked) && afterBox === "BUTTON copy true", walk.map((x) => x.at).join(" ") + " | " + afterBox);
  }

  // ---- 8. the updater of the day before, from an event with doubled backslashes
  {
    await setText(page, "alertText", EVENT_TEXT);
    check("updater: the event sets the name and the version, and the address is the one of its file list",
      (await page.eval(value("optName"))) === "msedgeupdate-stable-win-x86" && (await page.eval(value("optVersion"))) === "1.3.331.7" && (await page.eval(text("url"))) === URL_UPDATE, await page.eval(text("address")));
    check("updater: the answer still on the page is for another file, and a note says the file of the alert is not in it",
      (await page.eval(READ_ROWS)).every((r) => !r.named) && (await page.eval(text("notes"))) === "The file in the alert, MicrosoftEdgeUpdateSetup_X86_1.3.331.7.exe, is not in this list.", await page.eval(text("notes")));
    await setText(page, "answerText", UPDATE);
    const rows = await page.eval(READ_ROWS);
    check("updater: one row, marked, with the hash written out in the fixture", rows.length === 1 && rows[0].named && rows[0].file === KNOWN[1].file && rows[0].hex === KNOWN[1].hex && rows[0].bytes === "1,995,656" && (await page.eval(text("resTitle"))) === "1 file in the answer" && (await page.eval(text("notes"))) === "", J(rows));
  }

  // ---- 9. a list where the file of the alert is not the first
  {
    await setText(page, "alertText", "MicrosoftEdge_ARM64_159.0.4402.78.exe");
    await setText(page, "answerText", ARM);
    const rows = await page.eval(READ_ROWS), w = want(ARM), at = w.findIndex((r) => r.file === "MicrosoftEdge_ARM64_159.0.4402.78.exe");
    check("arm64: 11 rows as node decodes them, and the one marked row is the file of the alert, not the first row",
      same(plain(rows), w) && at > 0 && rows.filter((r) => r.named).length === 1 && rows[at].named && (await page.eval(value("optName"))) === "msedge-stable-win-arm64", `marked ${J(rows.map((r, i) => r.named ? i : -1).filter((i) => i >= 0))}, the file is row ${at}`);
  }

  // ---- 10. other things that get pasted, with no text from the alert on the page
  {
    await setText(page, "alertText", "");
    await setText(page, "answerText", KNOWN[0].b64);
    let rows = await page.eval(READ_ROWS);
    check("one value: a Sha256 pasted alone is decoded", rows.length === 1 && rows[0].hex === KNOWN[0].hex && rows[0].file === "the value pasted" && rows[0].bytes === "" && (await page.eval(text("resTitle"))) === "one value" && (await page.eval(text("capAnswer"))) === "One value", J(rows));
    await page.click(`document.querySelector("#rows button")`);
    await page.waitFor(`document.getElementById("status").textContent !== ""`, 5000, "the status after Copy on the one value");
    check("one value: Copy puts its hex on the clipboard", same(await page.eval("window.__clip.texts"), [KNOWN[0].hex]) && (await page.eval(text("status"))) === "The hash of the value pasted copied to the clipboard, 64 characters.", await page.eval(text("status")));

    const numbered = JSON.stringify(JSON.parse(X64), null, 2).split("\n").map((l, i) => String(i + 1).padStart(3, " ") + "  " + l).join("\n");
    await setText(page, "answerText", numbered);
    rows = await page.eval(READ_ROWS);
    check("labels: a copy with line numbers in it gives the same rows, and a note says how they were read",
      same(plain(rows), want(X64)) && (await page.eval(text("capAnswer"))) === "7 files, read by their labels" && (await page.eval(text("notes"))).startsWith("The text is not whole JSON (") && (await page.eval(text("notes"))).endsWith("so the values were found by their labels."), await page.eval(text("notes")));

    const sha1 = "gtZqX2QMVuTmm/YHp8+lELmvZkA=";
    await setText(page, "answerText", J([{ FileId: "good.exe", SizeInBytes: 5, Hashes: { Sha256: KNOWN[0].b64 } }, { FileId: "short.exe", SizeInBytes: 6, Hashes: { Sha256: sha1 } }, { FileId: "junk.exe", SizeInBytes: 7, Hashes: { Sha256: "!!" } }]));
    rows = await page.eval(READ_ROWS);
    check("bad values: a value of another length or one that is not Base64 is said to be so, in yellow, with no Copy",
      rows.length === 3 && !rows[0].bad && rows[0].button && rows[1].bad && !rows[1].button && rows[1].hex === Buffer.from(sha1, "base64").toString("hex") + " is 20 bytes, a SHA256 is 32" && rows[2].bad && !rows[2].button && rows[2].hex === "not Base64: !!"
      && (await page.eval(text("notes"))) === "2 values are not a SHA256. See the yellow rows.", J(rows.map((r) => [r.hex, r.bad, r.button])) + " | " + (await page.eval(text("notes"))));

    const markup = '<img src=x onerror="window.__hit=1"><b>bold</b>';
    await setText(page, "answerText", J([{ FileId: markup, SizeInBytes: 1, Hashes: { Sha256: KNOWN[0].b64 } }]));
    await sleep(200);
    rows = await page.eval(READ_ROWS);
    check("markup: a file name that is markup is shown as the text it is and makes no element", rows.length === 1 && rows[0].file === markup && (await page.eval(`document.querySelectorAll("#rows img, #rows b").length`)) === 0 && (await page.eval("window.__hit === undefined")) === true, J(rows));

    for (const [name, pasted, cap, message] of [
      ["hex", KNOWN[0].hex, "A hash in hex", "That is a SHA256 already in hex, 64 characters. The service gives the value in Base64, and Base64 is what this box decodes."],
      ["the error of the service", ERROR_400, "An error from the service", "The service answered with an error: Can't parse MajorVersion of the version parameter (Parameter 'version')"],
      ["JSON with no hash", CONTENT_ID, "JSON with no Sha256 in it", "This is JSON, but it holds no Sha256 value. The file list is at the address that ends in /files."],
      ["text that is neither", "This page can't be found", "Not read", "This text is not JSON and holds no Sha256 value. Copy the whole answer from the tab: Ctrl+A, then Ctrl+C."],
    ]) {
      await setText(page, "answerText", X64);
      await page.waitFor(vis("result"), 5000, "a result ahead of " + name);
      await setText(page, "answerText", pasted);
      check(`refused: ${name} gives a message, and the result of the answer before it is gone`,
        !(await page.eval(vis("result"))) && (await page.eval(vis("message"))) && (await page.eval(text("message"))) === message && (await page.eval(text("capAnswer"))) === cap, (await page.eval(text("message"))) + " | " + (await page.eval(text("capAnswer"))));
    }
  }

  // ---- 11. the name and the version set by hand, and the two clear buttons
  {
    await setText(page, "alertText", "MicrosoftEdge_ARM64_159.0.4402.78.exe");
    await page.click(`document.getElementById("clearAlert")`);
    check("clear: the alert box is emptied and keeps the cursor, and the name and the version stay as they were",
      (await page.eval(value("alertText"))) === "" && (await page.eval(text("capAlert"))) === "Empty" && (await page.eval("document.activeElement.id")) === "alertText" && (await page.eval(value("optVersion"))) === "159.0.4402.78" && (await page.eval(value("optName"))) === "msedge-stable-win-arm64");
    await setText(page, "answerText", X64);
    check("clear: with no text from the alert, no row is marked and no note is shown", (await page.eval(READ_ROWS)).every((r) => !r.named) && (await page.eval(text("notes"))) === "");
    await page.click(`document.getElementById("clearAnswer")`);
    check("clear: the answer box is emptied and the result is gone", (await page.eval(value("answerText"))) === "" && !(await page.eval(vis("result"))) && !(await page.eval(vis("message"))) && (await page.eval(text("capAnswer"))) === "Empty" && (await page.eval("document.activeElement.id")) === "answerText");

    await page.eval(`(() => { const s = document.getElementById("optName"); s.value = "msedgewebview-stable-win-x64"; s.dispatchEvent(new Event("change", { bubbles: true })); })()`);
    await setText(page, "optVersion", "160.0.1.2");
    check("by hand: a name from the list and a typed version give their address", (await page.eval(text("url"))) === BASE + "msedgewebview-stable-win-x64/versions/160.0.1.2/files", await page.eval(text("address")));
    await page.eval(`(() => { const s = document.getElementById("optName"); s.value = "other"; s.dispatchEvent(new Event("change", { bubbles: true })); })()`);
    check("by hand: other shows a field for the name, and with it empty there is no address", (await page.eval(vis("otherWrap"))) && (await page.eval("document.activeElement.id")) === "optOther" && (await page.eval(text("address"))) === "The name takes letters, digits, dots and hyphens, such as msedge-stable-win-x64." && (await page.eval(`document.getElementById("open").disabled`)) === true, await page.eval(text("address")));
    await setText(page, "optOther", "msedge-beta-win-x64");
    check("by hand: a typed name gives its address", (await page.eval(text("url"))) === BASE + "msedge-beta-win-x64/versions/160.0.1.2/files", await page.eval(text("address")));
    await setText(page, "optOther", "msedge-beta-win-x64/versions/1.2.3.4/files?x=");
    const linksBefore = await page.eval("window.__links.length"), before = new Set((await pagesNow(b)).map((t) => t.id));
    await page.key("Enter", "Enter", 13, 2);
    await sleep(400);
    check("by hand: a name with a slash in it gives no address, and Ctrl+Enter opens nothing and says why",
      (await page.eval(`document.getElementById("url")`)) === null && (await page.eval("window.__links.length")) === linksBefore && (await pagesNow(b)).every((t) => before.has(t.id))
      && (await page.eval(text("urlStatus"))) === "The name takes letters, digits, dots and hyphens, such as msedge-stable-win-x64.", await page.eval(text("urlStatus")));
    await setText(page, "optOther", "msedge-beta-win-x64");
    await setText(page, "optVersion", "160.0.1");
    check("by hand: a version of three numbers gives no address and the line says what a version is",
      (await page.eval(text("address"))) === "The version is four numbers with dots between them, such as 159.0.4402.78." && (await page.eval(`document.getElementById("open").disabled`)) === true, await page.eval(text("address")));
    await setText(page, "alertText", "MicrosoftEdgeUpdateSetup_X64_1.3.331.7.exe");
    check("by hand: a file name that leads to a name outside the list fills the other field and says the name was not tested",
      (await page.eval(value("optName"))) === "other" && (await page.eval(value("optOther"))) === "msedgeupdate-stable-win-x64" && (await page.eval(text("capAlert"))).endsWith("This name is not one of the tested ones") && (await page.eval(text("url"))) === BASE + "msedgeupdate-stable-win-x64/versions/1.3.331.7/files", await page.eval(text("capAlert")));
    await setText(page, "alertText", PROCESS_LINE);
    check("by hand: a file name that leads to a name in the list hides the other field again", (await page.eval(value("optName"))) === "msedge-stable-win-x64" && !(await page.eval(vis("otherWrap"))) && (await page.eval(text("url"))) === URL_X64);
    await setText(page, "alertText", "nothing here names a file");
    check("by hand: text with no Edge file name says so and leaves the name and the version alone",
      (await page.eval(text("capAlert"))) === "No Edge file name in this text. Set the name and the version by hand" && (await page.eval(text("url"))) === URL_X64, await page.eval(text("capAlert")));
  }

  // ---- 12. what the page did on its own
  {
    check("quiet: the page asked for nothing but its own file", log.requests.length === 1 && log.requests[0] === URL_, J(log.requests.slice(0, 4)));
    check("quiet: no error, no warning and no dialog came from the page", log.console.length === 0 && log.dialogs.length === 0, J(log.console.slice(0, 3)) + J(log.dialogs.slice(0, 2)));
    check("quiet: nothing is kept in the browser", (await page.eval(`(() => { try { return localStorage.length + sessionStorage.length + document.cookie.length; } catch (e) { return 0; } })()`)) === 0);
  }
  await closePage(b, page);
  exitCode = failed ? 1 : 0;
} catch (e) {
  check("the test ran to the end", false, e.stack || String(e));
} finally {
  await close(b);
}

await sleep(300);
const left = spawnSync("pgrep", ["-f", PROFILE], { encoding: "utf8" }).stdout.trim().split("\n").filter(Boolean);
check("leftovers: no browser process is left running", left.length === 0, left.length ? "pids " + left.join(", ") : "");
fs.rmSync(PROFILE, { recursive: true, force: true });
if (failed) exitCode = 1;

const out = { file: HTML, md5, bytes: bytes.length, lines: bytes.toString("utf8").split("\n").length - 1, facts, passed: results.length - failed, failed, results };
fs.writeFileSync(path.join(SCRATCH, "edgehash_browser_results.json"), JSON.stringify(out, null, 1));
console.log(`\n${results.length - failed} passed, ${failed} failed. Ran on ${HTML}, md5 ${md5}, in ${facts.browser}. Font: ${facts.font}.`);
process.exit(exitCode);
