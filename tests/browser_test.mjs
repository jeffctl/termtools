// Browser test. It opens pastediff.html from disk in a headless browser and uses it the way a person would:
// real clicks, typed text, Ctrl+Enter, the file picker, a dropped file, every copy button.
// Run: node tests/browser_test.mjs <scratch folder>
// The clipboard calls of the page are replaced with stand-ins before the page loads, so the system clipboard is never touched.
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { launch, newPage, closePage, close, sleep } from "./cdp.mjs";
import { decodePng, hex } from "./png.mjs";
import { BEFORE, AFTER, BEFORE_LINES, AFTER_LINES, EXPECT } from "./fixture.mjs";
import { GOLDEN } from "./golden.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HTML = path.join(HERE, "..", "pastediff.html");
const URL_ = pathToFileURL(HTML).href;
const SCRATCH = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), "pastediff-browser-"));
const DL = path.join(SCRATCH, "downloads"), FILES = path.join(SCRATCH, "files"), PROFILE = path.join(SCRATCH, "profile");
for (const d of [SCRATCH, DL, FILES]) fs.mkdirSync(d, { recursive: true });
for (const f of fs.readdirSync(DL)) fs.rmSync(path.join(DL, f));

const bytes = fs.readFileSync(HTML);
const md5 = crypto.createHash("md5").update(bytes).digest("hex");
const CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; base-uri 'none'; form-action 'none'";
const COLOR = { white: hex("#ffffff"), head: hex("#f0f2f4"), none: hex("#f7f8f9"), delTint: hex("#fdecec"), delMark: hex("#f4b4b4"), insTint: hex("#e8f5ea"), insMark: hex("#a3dbb0") };

const results = [], facts = {};
let failed = 0;
function check(name, ok, detail = "") {
  results.push({ name, ok: !!ok, detail });
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`);
}
const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
const J = (v) => JSON.stringify(v);

// Stand-ins for the clipboard. They keep what the page hands them and can be told to refuse.
const STUBS = `(() => {
  const clip = window.__clip = { images: [], texts: [], execs: [], imageMode: "ok", textMode: "ok", execMode: "ok" };
  const refuse = () => Promise.reject(new DOMException("refused by the test stand-in", "NotAllowedError"));
  const stub = {
    write(items) {
      if (clip.imageMode !== "ok") return refuse();
      return Promise.all(items.map(async (it) => {
        const blob = await it.getType("image/png");
        const u8 = new Uint8Array(await blob.arrayBuffer());
        let s = "";
        for (let i = 0; i < u8.length; i += 8192) s += String.fromCharCode.apply(null, u8.subarray(i, i + 8192));
        clip.images.push({ types: Array.from(it.types), type: blob.type, size: blob.size, b64: btoa(s) });
      })).then(() => undefined);
    },
    writeText(t) { if (clip.textMode !== "ok") return refuse(); clip.texts.push(t); return Promise.resolve(); },
  };
  Object.defineProperty(navigator, "clipboard", { configurable: true, get() { return stub; } });
  document.execCommand = function (cmd) {
    const el = document.activeElement;
    clip.execs.push({ cmd, selected: el && typeof el.value === "string" ? el.value.substring(el.selectionStart, el.selectionEnd) : "" });
    return clip.execMode === "ok";
  };
})();`;

const READ_ROWS = `(() => [...document.querySelectorAll("#rows tr")].map((tr) => {
  if (tr.classList.contains("gap")) return ["gap", Number(tr.textContent.replace(/[^0-9]/g, ""))];
  if (tr.classList.contains("more")) return ["more", tr.textContent];
  const td = tr.children, word = td[0].querySelector(".word"), why = td[0].querySelector(".why");
  return [word ? word.textContent : "", td[1].textContent ? Number(td[1].textContent) : null, td[3].textContent ? Number(td[3].textContent) : null, why ? why.textContent : ""];
}))()`;
const READ_MARKS = `(() => [...document.querySelectorAll("#rows tr.r-changed")].map((tr) => [Number(tr.children[1].textContent),
  [...tr.children[2].querySelectorAll(".mk")].map((s) => s.textContent), [...tr.children[4].querySelectorAll(".mk")].map((s) => s.textContent)]))()`;
const READ_TEXTS = `(() => [...document.querySelectorAll("#rows tr")].filter((tr) => !tr.classList.contains("gap")).map((tr) => [tr.children[2].textContent, tr.children[4].textContent]))()`;
const text = (id) => `document.getElementById(${J(id)}).textContent`;
const vis = (id) => `!document.getElementById(${J(id)}).hidden`;

function watch(page, log) {
  page.on((method, p) => {
    if (method === "Runtime.consoleAPICalled" && (p.type === "error" || p.type === "warning" || p.type === "assert")) log.console.push(p.type + ": " + p.args.map((a) => a.value ?? a.description ?? "").join(" "));
    else if (method === "Runtime.exceptionThrown") log.console.push("exception: " + (p.exceptionDetails.exception?.description || p.exceptionDetails.text));
    else if (method === "Log.entryAdded" && (p.entry.level === "error" || p.entry.level === "warning")) log.console.push(p.entry.level + " (" + p.entry.source + "): " + p.entry.text);
    else if (method === "Network.requestWillBeSent") { log.requests.push(p.request.url); log.ids.push(p.requestId); }
    else if (method === "Network.loadingFailed") log.failed.push({ id: p.requestId, why: p.blockedReason || p.errorText || "failed" });
    else if (method === "Page.javascriptDialogOpening") { log.dialogs.push(p.type + ": " + p.message); page.send("Page.handleJavaScriptDialog", { accept: false }).catch(() => {}); }
    else if (method === "Page.fileChooserOpened") log.choosers.push(p);
  });
}

async function setText(page, id, value) {
  // The whole box is replaced the way a paste over a selection does it, and the page hears an input event.
  await page.eval(`(() => { const t = document.getElementById(${J(id)}); t.focus(); t.select(); })()`);
  if (value.length > 200000) await page.eval(`(() => { const t = document.getElementById(${J(id)}); t.value = ${J(value)}; t.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  else if (value.length) await page.send("Input.insertText", { text: value });
  else await page.eval(`(() => { const t = document.getElementById(${J(id)}); t.value = ""; t.dispatchEvent(new Event("input", { bubbles: true })); })()`);
}
async function compare(page, how = "click") {
  const before = await page.eval(`document.getElementById("result").dataset.run || "0"`);
  const t0 = Date.now();
  if (how === "key") await page.key("Enter", "Enter", 13, 2);
  else await page.click(`document.getElementById("compare")`);
  await page.waitFor(`(document.getElementById("result").dataset.run || "0") !== ${J(before)}`, 60000, "a finished comparison");
  return Date.now() - t0;
}
async function fullShot(page, file) {
  const m = await page.send("Page.getLayoutMetrics");
  const s = m.cssContentSize || m.contentSize;
  const r = await page.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { x: 0, y: 0, width: Math.ceil(s.width), height: Math.ceil(s.height), scale: 1 } });
  fs.writeFileSync(file, Buffer.from(r.data, "base64"));
  return file;
}
async function pickFile(page, log, side, file) {
  // Click Open file, which raises the file picker, and answer the picker with a file.
  const n = log.choosers.length;
  await page.click(`document.getElementById("open${side}")`);
  for (let i = 0; i < 100 && log.choosers.length === n; i++) await sleep(50);
  if (log.choosers.length === n) throw new Error("the file picker did not open for side " + side);
  await page.send("DOM.setFileInputFiles", { files: [file], backendNodeId: log.choosers[log.choosers.length - 1].backendNodeId });
}

const visibleApps = () => (process.platform === "darwin" ? (spawnSync("lsappinfo", ["visibleProcessList"], { encoding: "utf8" }).stdout.match(/"[^"]+"/g) || []).sort().join(" ") : "");
const visibleBefore = visibleApps();
const b = await launch(PROFILE);
facts.browser = b.version; facts.binary = b.bin; facts.userAgent = b.userAgent;
let exitCode = 1;
try {
  await b.browser.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: DL, eventsEnabled: true });
  const downloads = [];
  b.browser.on((method, p) => { if (method === "Browser.downloadWillBegin") downloads.push(p.suggestedFilename); });

  // ================================================================ the main run
  const log = { console: [], requests: [], ids: [], failed: [], dialogs: [], choosers: [] };
  const page = await newPage(b);
  watch(page, log);
  await page.send("Page.addScriptToEvaluateOnNewDocument", { source: STUBS });
  await page.send("Page.setInterceptFileChooserDialog", { enabled: true });
  await page.goto(URL_);

  facts.isSecureContext = await page.eval("window.isSecureContext");
  facts.compatMode = await page.eval("document.compatMode");
  check("page: opens from a file URL in standards mode", facts.compatMode === "CSS1Compat" && (await page.eval("document.title")) === "Paste Diff", `isSecureContext ${facts.isSecureContext}, ${URL_}`);
  check("page: the policy tag is the one asked for", (await page.eval(`document.querySelector('meta[http-equiv="Content-Security-Policy"]').content`)) === CSP);
  check("page: a text box hands back LF only, so a paste carries no line endings", (await page.eval(`(() => { const t = document.createElement("textarea"); t.value = "a\\r\\nb\\rc"; return t.value; })()`)) === "a\nb\nc");
  check("page: nothing in browser storage", await page.eval(`localStorage.length === 0 && sessionStorage.length === 0 && document.cookie === ""`));
  check("page: before a comparison there is no result on the page, both boxes say Empty, and the first box is ready for a paste",
    !(await page.eval(vis("result"))) && (await page.eval(text("capA"))) === "Empty" && (await page.eval(text("capB"))) === "Empty" && (await page.eval(`document.activeElement.id`)) === "textA");
  await fullShot(page, path.join(SCRATCH, "screen_start.png"));

  // ---- the fixture, typed in and compared with Ctrl+Enter
  await page.click(`document.getElementById("textA")`);
  await setText(page, "textA", BEFORE);
  await page.click(`document.getElementById("textB")`);
  await setText(page, "textB", AFTER);
  check("input: the two boxes hold the fixture", (await page.eval(`document.getElementById("textA").value`)) === BEFORE && (await page.eval(`document.getElementById("textB").value`)) === AFTER);
  await sleep(350);
  check("input: the captions count the lines", (await page.eval(text("capA"))) === "25 lines" && (await page.eval(text("capB"))) === "25 lines", await page.eval(text("capA")));
  await compare(page, "key");
  check("compare: Ctrl+Enter runs it and the summary is in plain words", (await page.eval(text("summary"))) === EXPECT.sentence, await page.eval(text("summary")));
  check("compare: the title and the column headings carry the two names", (await page.eval(text("resTitle"))) === "Comparison of Before and After"
    && same(await page.eval(`[...document.querySelectorAll("#diff th")].map((t) => t.textContent)`), ["Change", "Line", "Before", "Line", "After"]));
  const rows = await page.eval(READ_ROWS);
  check("compare: the rows, their labels and their line numbers", same(rows, EXPECT.rows), J(rows));
  const marks = await page.eval(READ_MARKS);
  check("compare: the exact characters marked on each changed row", same(marks, EXPECT.marks), J(marks));
  check("compare: the tab that changed is drawn as a tag", (await page.eval(`[...document.querySelectorAll("#rows .tg")].map((s) => s.textContent)`)).join() === "[TAB]");
  const rowPairs = EXPECT.rows.filter((x) => x[0] !== "gap").map((r) => [r[1] ? BEFORE_LINES[r[1] - 1] : "", r[2] ? AFTER_LINES[r[2] - 1] : ""]);
  const wantTexts = rowPairs.map(([l, r]) => [l.startsWith("\t") && r.startsWith("    ") ? l.replace("\t", "[TAB]") : l, r]);
  const gotTexts = await page.eval(READ_TEXTS);
  check("compare: every cell shows its line as text, character for character", same(gotTexts, wantTexts), J(gotTexts.filter((g, i) => !same(g, wantTexts[i])).slice(0, 3)));
  check("markup: the img and script lines are text, no element was made and no script ran",
    (await page.eval(`document.querySelectorAll("#rows img, #rows script, #rows iframe, #rows svg").length`)) === 0
    && (await page.eval(`document.images.length`)) === 1 && (await page.eval("document.title")) === "Paste Diff" && log.dialogs.length === 0
    && gotTexts.some((g) => g[0] === '<img src=x onerror="alert(1)">' && g[1] === '<img src=x onerror="alert(2)">')
    && gotTexts.some((g) => g[0] === '<script>document.title="pwned"</script>'), `images in the page: ${await page.eval("document.images.length")} (the empty picture holder)`);
  check("legend: three lines of plain words", same(await page.eval(`[...document.querySelectorAll("#legend .item")].map((s) => s.textContent)`),
    ["Red, left side: text that was taken out or replaced", "Green, right side: text that was added or put in its place", "Darker shade: the exact characters that differ"]));
  await fullShot(page, path.join(SCRATCH, "screen_fixture_light.png"));

  // ---- the three text forms, through the copy buttons
  for (const [btn, kind, label] of [["copyJira", "jira", "Jira wiki markup"], ["copyMd", "markdown", "Markdown"], ["copyPlain", "plain", "Plain text"]]) {
    const n = await page.eval("__clip.texts.length");
    await page.click(`document.getElementById(${J(btn)})`);
    await page.waitFor(`__clip.texts.length > ${n}`, 5000, "text handed to the clipboard stand-in");
    const got = await page.eval("__clip.texts[__clip.texts.length - 1]");
    fs.writeFileSync(path.join(SCRATCH, `browser_${kind}.txt`), got + "\n");
    const status = await page.eval(text("status"));
    check(`copy: ${label} handed to the clipboard equals the golden text`, got === GOLDEN[kind] && status === `${label} copied to the clipboard, ${got.length.toLocaleString("en-US")} characters.`, status);
  }
  await page.eval(`__clip.textMode = "refuse"`);
  await page.click(`document.getElementById("copyPlain")`);
  await page.waitFor("__clip.execs.length === 1", 5000, "the older copy command");
  let status = await page.eval(text("status"));
  check("copy: when the clipboard refuses text, the older copy command gets the same text and the status says so",
    same(await page.eval("__clip.execs[0]"), { cmd: "copy", selected: GOLDEN.plain }) && /^Plain text copied with the older copy command, /.test(status) && !(await page.eval(vis("textBox"))), status);
  await page.eval(`__clip.execMode = "fail"`);
  await page.click(`document.getElementById("copyJira")`);
  await page.waitFor("__clip.execs.length === 2", 5000, "the older copy command, refused");
  status = await page.eval(text("status"));
  check("copy: when both refuse, the text is shown selected in a box and the status says to press Ctrl+C",
    (await page.eval(vis("textBox"))) && (await page.eval(`(() => { const t = document.getElementById("textOut"); return t.value.substring(t.selectionStart, t.selectionEnd); })()`)) === GOLDEN.jira
    && /^The browser did not allow the copy\. Jira wiki markup is selected in the box below, .* press Ctrl\+C\.$/.test(status), status);
  await page.eval(`__clip.textMode = "ok"; __clip.execMode = "ok"`);

  // ---- the picture
  await page.click(`document.getElementById("copyImage")`);
  await page.waitFor("__clip.images.length === 1", 15000, "a picture handed to the clipboard stand-in");
  const img = await page.eval("__clip.images[0]");
  const pic = await page.eval("PD.lastPicture");
  const png = Buffer.from(img.b64, "base64");
  fs.writeFileSync(path.join(SCRATCH, "picture_fixture.png"), png);
  const dec = decodePng(png);
  status = await page.eval(text("status"));
  check("picture: the clipboard got one PNG, and the status says so", same(img.types, ["image/png"]) && img.type === "image/png" && img.size === png.length
    && status === `Picture copied to the clipboard, ${pic.pixelW.toLocaleString("en-US")} by ${pic.pixelH.toLocaleString("en-US")} pixels. Paste it into the ticket.` && !(await page.eval(vis("imgBox"))), status);
  check("picture: the PNG decodes at the size the page reported, drawn at double size", dec.width === pic.pixelW && dec.height === pic.pixelH && pic.scale === 2
    && pic.pixelW === Math.round(pic.w * 2) && pic.pixelH === Math.round(pic.h * 2), `${dec.width} by ${dec.height} pixels, ${png.length} bytes`);
  const types = { "-1": "gap", 0: "same", 1: "changed", 2: "removed", 3: "added" };
  const wantType = EXPECT.rows.map((r) => (r[0] === "gap" ? "gap" : r[0] || "same"));
  check("picture: it holds the same rows as the screen", same(pic.rows.map((r) => types[r.t]), wantType), J(pic.rows.map((r) => types[r.t])));
  {
    const S = pic.scale, c = pic.cols, bad = [];
    const wantLeft = { same: "white", changed: "delTint", removed: "delTint", added: "none", gap: "head" };
    const wantRight = { same: "white", changed: "insTint", removed: "none", added: "insTint", gap: "head" };
    for (const r of pic.rows) {
      const y = Math.round((r.y + r.h / 2) * S), kind = types[r.t];
      // A row of left out lines is one band with its words in the middle, so it is sampled near its two ends.
      const l = dec.at(Math.round((kind === "gap" ? c.change + 5 : c.textA + c.textW - 3) * S), y), rr = dec.at(Math.round((c.textB + c.textW - 4) * S), y);
      if (!same(l, COLOR[wantLeft[kind]])) bad.push(`${kind} row at y ${r.y}: left is ${l}, wanted ${wantLeft[kind]}`);
      if (!same(rr, COLOR[wantRight[kind]])) bad.push(`${kind} row at y ${r.y}: right is ${rr}, wanted ${wantRight[kind]}`);
    }
    check("picture: red tint on the left of changed and removed rows, green tint on the right of changed and added rows, gray where a side has no line", bad.length === 0, bad.slice(0, 4).join(" | "));
    const first = pic.rows.find((r) => r.t === 1);
    const box = (x) => [Math.round(x * S), Math.round(first.y * S), Math.round((x + c.textW) * S), Math.round((first.y + first.h) * S)];
    const dm = dec.count(...box(c.textA), COLOR.delMark), im = dec.count(...box(c.textB), COLOR.insMark);
    const wrongSide = dec.count(...box(c.textA), COLOR.insMark) + dec.count(...box(c.textB), COLOR.delMark);
    check("picture: the darker shade sits on the changed word, red on the left and green on the right", dm > 400 && im > 300 && wrongSide === 0, `line 2: ${dm} dark red pixels on the left, ${im} dark green on the right`);
    facts.picture = { cssWidth: pic.w, cssHeight: pic.h, pixels: [dec.width, dec.height], bytes: png.length, rows: pic.rows.length };
  }
  await page.eval(`__clip.imageMode = "refuse"`);
  await page.click(`document.getElementById("copyImage")`);
  await page.waitFor(vis("imgBox"), 15000, "the picture shown on the page");
  await page.waitFor(`document.getElementById("imgOut").complete && document.getElementById("imgOut").naturalWidth > 0`, 15000, "the picture to load");
  status = await page.eval(text("status"));
  check("picture: when the clipboard refuses it, the picture is shown on the page and the status says to right-click it",
    (await page.eval(`document.getElementById("imgOut").src.startsWith("blob:")`)) && (await page.eval(`document.getElementById("imgOut").naturalWidth`)) === pic.pixelW
    && /^The browser did not put the picture on the clipboard \(NotAllowedError\)\. It is shown below, .*: right-click it and choose Copy image\.$/.test(status)
    && (await page.eval(`document.querySelector("#imgBox p").textContent`)) === "Right-click the picture and choose Copy image, then paste it into the ticket.", status);
  await page.eval(`__clip.imageMode = "ok"`);
  {
    // An older browser cannot take a picture that is still being made. The page must then hand over the finished one.
    await page.eval(`(() => { const Real = window.ClipboardItem; window.__RealItem = Real;
      window.ClipboardItem = function (o) { for (const k in o) if (o[k] instanceof Promise) throw new TypeError("a finished picture is wanted"); return new Real(o); }; })()`);
    const n = await page.eval("__clip.images.length");
    await page.click(`document.getElementById("copyImage")`);
    await page.waitFor(`__clip.images.length > ${n}`, 15000, "the picture handed over finished");
    const again = Buffer.from(await page.eval("__clip.images[__clip.images.length - 1].b64"), "base64");
    check("picture: a browser that wants the picture finished first gets the same PNG", again.equals(png) && (await page.eval(text("status"))).startsWith("Picture copied to the clipboard, ") && !(await page.eval(vis("imgBox"))));
    await page.eval(`window.ClipboardItem = window.__RealItem`);
  }
  await page.click(`document.getElementById("saveImage")`);
  for (let i = 0; i < 100 && !fs.readdirSync(DL).some((f) => f.endsWith(".png")); i++) await sleep(100);
  await sleep(300);
  {
    const files = fs.readdirSync(DL).filter((f) => f.endsWith(".png"));
    status = await page.eval(text("status"));
    const now = new Date(), p2 = (n) => String(n).padStart(2, "0"), day = `${now.getFullYear()}-${p2(now.getMonth() + 1)}-${p2(now.getDate())}`;
    const okName = files.length === 1 && new RegExp(`^Before_vs_After_${day}_\\d{4}\\.png$`).test(files[0]);
    const saved = files.length ? fs.readFileSync(path.join(DL, files[0])) : Buffer.alloc(0);
    check("picture: Save image downloads the same PNG, named from both names and the local date and time", okName && saved.equals(png) && status.startsWith(`Picture download started: ${files[0]}, `) && same(downloads, files),
      `${files[0]}, ${saved.length} bytes, same bytes as the copied picture: ${saved.equals(png)}`);
    facts.savedName = files[0];
  }

  // ---- the options
  await page.eval(`(() => { const c = document.getElementById("optContext"); c.focus(); c.select(); })()`);
  await page.send("Input.insertText", { text: "0" });
  let r2 = await page.eval(READ_ROWS);
  check("options: no unchanged lines around a change", same(r2.map((r) => (r[0] === "gap" ? "gap " + r[1] : r[0] || "same")),
    ["same", "changed", "gap 4", "removed", "gap 10", "changed", "changed", "changed", "changed", "changed", "gap 2", "added", "same"]), J(r2.map((r) => (r[0] === "gap" ? "gap " + r[1] : r[0] || "same"))));
  await page.click(`document.getElementById("optAll")`);
  r2 = await page.eval(READ_ROWS);
  check("options: show every line", r2.length === 26 && r2.every((r) => r[0] !== "gap") && (await page.eval(`document.getElementById("optContext").disabled`)));
  await page.click(`document.getElementById("optAll")`);
  await page.eval(`(() => { const c = document.getElementById("optContext"); c.focus(); c.select(); })()`);
  await page.send("Input.insertText", { text: "3" });
  check("options: back to 3 lines around each change", same(await page.eval(READ_ROWS), EXPECT.rows));
  const pickSpace = async (v) => {
    const before = await page.eval(`document.getElementById("result").dataset.run`);
    await page.eval(`(() => { const s = document.getElementById("optSpace"); s.value = ${J(v)}; s.dispatchEvent(new Event("change", { bubbles: true })); })()`);
    await page.waitFor(`document.getElementById("result").dataset.run !== ${J(before)}`, 10000, "the comparison to run again");
  };
  await pickSpace("ends");
  check("options: ignoring spacing at the start and end of lines compares again by itself and says how it compared",
    (await page.eval(text("summary"))) === "5 changes: 5 lines changed, 1 line added, 1 line removed. 19 lines are the same."
    && same(await page.eval(`[...document.querySelectorAll("#notes .note")].map((p) => p.textContent)`), ["Compared ignoring spacing at the start and end of lines. 1 line differs only in that way and is counted as the same."]),
    await page.eval(text("summary")));
  await pickSpace("all");
  check("options: ignoring all spacing", (await page.eval(text("summary"))) === "5 changes: 4 lines changed, 1 line added, 1 line removed. 20 lines are the same.", await page.eval(text("summary")));
  await pickSpace("exact");
  check("options: exact again", (await page.eval(text("summary"))) === EXPECT.sentence);

  // ---- names, swap, stale notice, clear
  const typeName = async (id, v) => { await page.eval(`(() => { const t = document.getElementById(${J(id)}); t.focus(); t.select(); })()`); await page.send("Input.insertText", { text: v }); };
  await typeName("nameA", "Prod copy");
  await typeName("nameB", '<img src=x onerror="alert(3)">');
  check("names: the headings follow the names as they are typed, and a name made of markup stays text",
    (await page.eval(text("resTitle"))) === 'Comparison of Prod copy and <img src=x onerror="alert(3)">' && (await page.eval(text("headA"))) === "Prod copy"
    && (await page.eval(text("headB"))) === '<img src=x onerror="alert(3)">' && (await page.eval("document.images.length")) === 1 && log.dialogs.length === 0);
  await typeName("nameB", "Prod copy");
  check("names: two sides with the same name are told apart", (await page.eval(text("headA"))) === "Prod copy (left)" && (await page.eval(text("headB"))) === "Prod copy (right)"
    && (await page.eval(text("resTitle"))) === "Comparison of Prod copy (left) and Prod copy (right)");
  await typeName("nameB", "My edit");
  {
    const n = await page.eval("__clip.texts.length");
    await page.click(`document.getElementById("copyPlain")`);
    await page.waitFor(`__clip.texts.length > ${n}`, 5000, "text with the new names");
    const got = await page.eval("__clip.texts[__clip.texts.length - 1]");
    check("names: the text copy carries them", got.startsWith("Comparison of Prod copy and My edit\n") && got.includes("\nProd copy, line 2:\n") && got.includes("\nMy edit, line 2:\n"), got.slice(0, 80));
  }
  {
    const before = await page.eval(`document.getElementById("result").dataset.run`);
    await page.click(`document.getElementById("swap")`);
    await page.waitFor(`document.getElementById("result").dataset.run !== ${J(before)}`, 10000, "the comparison after the swap");
    const m2 = await page.eval(READ_MARKS);
    check("swap: the two texts and their names change sides and the comparison runs again",
      (await page.eval(`document.getElementById("textA").value`)) === AFTER && (await page.eval(`document.getElementById("textB").value`)) === BEFORE
      && (await page.eval(`document.getElementById("nameA").value`)) === "My edit" && (await page.eval(`document.getElementById("nameB").value`)) === "Prod copy"
      && same(m2[0], [2, ["edr"], ["main"]]) && (await page.eval(text("summary"))) === EXPECT.sentence, J(m2[0]));
  }
  await page.click(`document.getElementById("textA")`);
  await page.send("Input.insertText", { text: "x" });
  check("stale: editing a box after a comparison raises the notice", await page.eval(vis("stale")));
  await compare(page);
  check("stale: comparing again clears it", !(await page.eval(vis("stale"))));
  await page.click(`document.getElementById("clearA")`);
  check("clear: the box is emptied and the caption says so", (await page.eval(`document.getElementById("textA").value`)) === "" && (await page.eval(text("capA"))) === "Empty" && (await page.eval(vis("stale"))));
  await page.click(`document.getElementById("clearB")`);
  await page.click(`document.getElementById("compare")`);
  await sleep(200);
  check("empty: comparing two empty boxes gives a plain message and no result", (await page.eval(text("message"))) === "Both sides are empty. Paste or open some text first." && !(await page.eval(vis("result"))));
  await typeName("nameA", "Before");
  await typeName("nameB", "After");

  // ---- files: the picker, line endings, encodings, a binary file, a dropped file
  const fw = (name, buf) => { const f = path.join(FILES, name); fs.writeFileSync(f, buf); return f; };
  const fCrlf = fw("windows.conf", Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from("[stanza]\r\nkey = value\r\nother = 1\r\n")]));
  const fLf = fw("unix.conf", Buffer.from("[stanza]\nkey = value\nother = 1\n"));
  const fU16 = fw("utf16.txt", Buffer.concat([Buffer.from([0xFF, 0xFE]), Buffer.from("[stanza]\r\nkey = value\r\nother = 2\r\n", "utf16le")]));
  const f1252 = fw("latin.txt", Buffer.from([0x93, 0x71, 0x75, 0x6F, 0x74, 0x65, 0x94, 0x0A]));
  const fBin = fw("binary.dat", Buffer.from([0x4D, 0x5A, 0x00, 0x01, 0x02, 0x00, 0x0A]));
  await pickFile(page, log, "A", fCrlf);
  await page.waitFor(`${text("capA")}.startsWith("windows.conf")`, 5000, "the first file to load");
  await pickFile(page, log, "B", fLf);
  await page.waitFor(`${text("capB")}.startsWith("unix.conf")`, 5000, "the second file to load");
  check("files: Open file loads through the file picker and the caption names the encoding and the line endings",
    (await page.eval(text("capA"))) === "windows.conf: 3 lines, UTF-8 with a byte order mark, Windows line endings (CRLF)" && (await page.eval(text("capB"))) === "unix.conf: 3 lines, UTF-8, Unix line endings (LF)",
    (await page.eval(text("capA"))) + " | " + (await page.eval(text("capB"))));
  await compare(page);
  {
    const notes = await page.eval(`[...document.querySelectorAll("#notes .note")].map((p) => p.textContent)`);
    check("files: CRLF against LF with a byte order mark on one side shows no changed lines and is not called the same",
      (await page.eval(text("summary"))) === "No lines differ (3 lines), but the two sides are not identical."
      && same(notes, ["Line endings differ and are not shown as changed lines: Before has Windows line endings (CRLF), After has Unix line endings (LF).", "Before starts with a byte order mark and After does not."])
      && !(await page.eval(vis("tableWrap"))), J(notes));
  }
  await pickFile(page, log, "A", fU16);
  await page.waitFor(`${text("capA")}.startsWith("utf16.txt")`, 5000, "the UTF-16 file to load");
  await compare(page);
  check("files: a UTF-16 file is read by its byte order mark and compared as text",
    (await page.eval(text("capA"))) === "utf16.txt: 3 lines, UTF-16 little endian with a byte order mark, Windows line endings (CRLF)"
    && (await page.eval(text("summary"))) === "1 change: 1 line changed. 2 lines are the same." && same(await page.eval(READ_MARKS), [[3, ["2"], ["1"]]]), await page.eval(text("capA")));
  await pickFile(page, log, "A", f1252);
  await page.waitFor(`${text("capA")}.startsWith("latin.txt")`, 5000, "the Windows-1252 file to load");
  check("files: bytes that are not UTF-8 are read as Windows-1252", (await page.eval(text("capA"))) === "latin.txt: 1 line, Windows-1252, Unix line endings (LF)"
    && (await page.eval(`document.getElementById("textA").value`)) === "\u{201C}quote\u{201D}\n", await page.eval(text("capA")));
  await pickFile(page, log, "A", fBin);
  await page.waitFor(`${text("capA")}.startsWith("binary.dat")`, 5000, "the binary file to be refused");
  check("files: a file with NUL bytes is refused in plain words and the box keeps what it had",
    (await page.eval(text("capA"))) === "binary.dat was not loaded: it holds NUL bytes, so it is a binary file or text in an encoding this page cannot tell."
    && (await page.eval(`document.getElementById("textA").value`)) === "\u{201C}quote\u{201D}\n", await page.eval(text("capA")));
  {
    // A file over the size limit is turned away by its size alone, before it is read.
    const bigFile = fw("big.log", Buffer.alloc(26 * 1024 * 1024, 0x61));
    await pickFile(page, log, "A", bigFile);
    await page.waitFor(`${text("capA")}.startsWith("big.log")`, 10000, "the large file to be turned away");
    check("files: a file over 25 MB is turned away in plain words", (await page.eval(text("capA"))) === "big.log was not loaded: it is 26 MB and this page takes files up to 25 MB.", await page.eval(text("capA")));
    fs.rmSync(bigFile);
  }
  {
    // A file whose name is markup. The name goes into the caption and must stay text.
    const odd = fw('<img src=x onerror=alert(4)>.txt', Buffer.from("odd name\n"));
    await pickFile(page, log, "A", odd);
    await page.waitFor(`${text("capA")}.startsWith("<img")`, 5000, "the file with markup in its name");
    check("files: a file name made of markup is shown as text", (await page.eval(text("capA"))) === "<img src=x onerror=alert(4)>.txt: 1 line, UTF-8, Unix line endings (LF)"
      && (await page.eval("document.images.length")) === 1 && log.dialogs.length === 0, await page.eval(text("capA")));
  }
  {
    const r = await page.eval(`(() => {
      const dt = new DataTransfer();
      dt.items.add(new File(["dropped line 1\\ndropped line 2\\n"], "dropped.spl", { type: "text/plain" }));
      const pane = document.getElementById("paneB");
      const over = pane.dispatchEvent(new DragEvent("dragover", { dataTransfer: dt, bubbles: true, cancelable: true }));
      const lit = pane.classList.contains("drop");
      const drop = pane.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }));
      const outside = document.body.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }));
      return { over, lit, drop, outside };
    })()`);
    await page.waitFor(`${text("capB")}.startsWith("dropped.spl")`, 5000, "the dropped file to load");
    check("files: a file dropped on a box loads into it, and a file dropped elsewhere does not make the browser leave the page",
      r.over === false && r.lit === true && r.drop === false && r.outside === false && (await page.eval(`document.getElementById("textB").value`)) === "dropped line 1\ndropped line 2\n"
      && (await page.eval(text("capB"))) === "dropped.spl: 2 lines, UTF-8, Unix line endings (LF)" && !(await page.eval(`document.getElementById("paneB").classList.contains("drop")`)), J(r));
  }

  // ---- the same text on both sides
  await setText(page, "textA", "one\ntwo\nthree\n");
  await setText(page, "textB", "one\ntwo\nthree\n");
  await compare(page);
  check("same: two equal texts are called the same, with the line count, and no table is drawn",
    (await page.eval(text("summary"))) === "No differences: the two sides are the same (3 lines)." && !(await page.eval(vis("tableWrap"))) && !(await page.eval(vis("legend"))));
  {
    const n = await page.eval("__clip.images.length");
    await page.click(`document.getElementById("copyImage")`);
    await page.waitFor(`__clip.images.length > ${n}`, 15000, "the picture of an equal pair");
    const p3 = Buffer.from(await page.eval("__clip.images[__clip.images.length - 1].b64"), "base64"), d3 = decodePng(p3);
    fs.writeFileSync(path.join(SCRATCH, "picture_same.png"), p3);
    check("same: the picture of an equal pair is the heading and the sentence alone", d3.height < 240 && (await page.eval("PD.lastPicture.rows.length")) === 0, `${d3.width} by ${d3.height} pixels`);
    await page.click(`document.getElementById("optAll")`);
    check("same: with Show every line the equal lines are listed", same(await page.eval(READ_ROWS), [["", 1, 1, ""], ["", 2, 2, ""], ["", 3, 3, ""]]) && (await page.eval(vis("tableWrap"))));
    await page.click(`document.getElementById("optAll")`);
  }

  // ---- size: 20,000 lines a side with 200 changed lines
  {
    const baseL = Array.from({ length: 20000 }, (_, i) => `| eval f${i}=coalesce(a${i % 97}, b${i % 89}, "${i}")`);
    const editL = baseL.map((l, i) => (i % 100 === 50 ? l.replace("coalesce", "if") : l));
    await setText(page, "textA", baseL.join("\n") + "\n");
    await setText(page, "textB", editL.join("\n") + "\n");
    const wall = await compare(page);
    const run = await page.eval("PD.lastRun");
    const shown = await page.eval(`document.querySelectorAll("#rows tr").length`);
    check("size: 20,000 lines a side with 200 changed lines", (await page.eval(text("summary"))) === "200 changes: 200 lines changed. 19,800 lines are the same.",
      `compare ${run.compareMs.toFixed(0)} ms, draw ${run.renderMs.toFixed(0)} ms, ${wall} ms from the click to the result, ${shown} table rows`);
    facts.big = { compareMs: Math.round(run.compareMs), renderMs: Math.round(run.renderMs), wallMs: wall, tableRows: shown };
    let n = await page.eval("__clip.images.length");
    await page.click(`document.getElementById("copyImage")`);
    await page.waitFor(`${text("status")}.startsWith("No picture was made")`, 20000, "the too long message");
    status = await page.eval(text("status"));
    check("size: a result too long for one picture says so with the row count and what to do",
      status === "No picture was made: 1,400 rows are more than one image can hold. Show fewer unchanged lines around each change, or use one of the text copies." && (await page.eval("__clip.images.length")) === n, status);
    await page.eval(`(() => { const c = document.getElementById("optContext"); c.focus(); c.select(); })()`);
    await page.send("Input.insertText", { text: "1" });
    await page.click(`document.getElementById("copyImage")`);
    await page.waitFor(`__clip.images.length > ${n}`, 30000, "the long picture at normal size");
    const p1 = Buffer.from(await page.eval("__clip.images[__clip.images.length - 1].b64"), "base64"), d1 = decodePng(p1), lp = await page.eval("PD.lastPicture");
    status = await page.eval(text("status"));
    check("size: a long result is drawn at normal size and the status says so", lp.scale === 1 && d1.width === lp.pixelW && d1.height === lp.pixelH && d1.height <= 20000
      && status === `Picture copied to the clipboard, ${lp.pixelW.toLocaleString("en-US")} by ${lp.pixelH.toLocaleString("en-US")} pixels, drawn at normal size and not double because the result is long. Paste it into the ticket.`,
      `${lp.shown} rows, ${d1.width} by ${d1.height} pixels, ${p1.length} bytes`);
    facts.longPicture = { rows: lp.shown, pixels: [d1.width, d1.height], bytes: p1.length };
    n = await page.eval("__clip.texts.length");
    await page.click(`document.getElementById("copyPlain")`);
    await page.waitFor(`__clip.texts.length > ${n}`, 10000, "the long text copy");
    const long = await page.eval("__clip.texts[__clip.texts.length - 1]");
    check("size: the text copy holds every one of the 200 changes", long.split("\n").filter((l) => /^Change \d+ of 200: line \d+ changed$/.test(l)).length === 200);
    await page.eval(`(() => { const c = document.getElementById("optContext"); c.focus(); c.select(); })()`);
    await page.send("Input.insertText", { text: "3" });
  }

  // ---- size: more rows than the page draws
  {
    await setText(page, "textA", Array.from({ length: 5000 }, (_, i) => `row ${i} of the old list, value ${i * 3}`).join("\n") + "\n");
    await setText(page, "textB", Array.from({ length: 5000 }, (_, i) => `row ${i} of the new list, value ${i * 3}`).join("\n") + "\n");
    const wall = await compare(page);
    const run = await page.eval("PD.lastRun");
    const last = await page.eval(`document.querySelector("#rows tr:last-child").textContent`);
    check("size: 5,000 changed lines. The page draws the first 4,000 rows and says so", (await page.eval(text("summary"))) === "1 change: 5,000 lines changed. No lines are the same."
      && (await page.eval(`document.querySelectorAll("#rows tr").length`)) === 4001 && last === "The first 4,000 rows are shown here, out of 5,000. The text copies hold every change.",
      `compare ${run.compareMs.toFixed(0)} ms, draw ${run.renderMs.toFixed(0)} ms, ${wall} ms from the click to the result`);
    facts.manyRows = { compareMs: Math.round(run.compareMs), renderMs: Math.round(run.renderMs), wallMs: wall };
  }

  // ---- size: one 10,000 character line with one character changed
  {
    const long1 = Array.from({ length: 1500 }, (_, i) => "v" + String(i).padStart(4, "0") + ", ").join("").slice(0, 10000);
    const long2 = long1.slice(0, 5001) + "X" + long1.slice(5002);
    await setText(page, "textA", long1 + "\n");
    await setText(page, "textB", long2 + "\n");
    const wall = await compare(page);
    const run = await page.eval("PD.lastRun");
    const m3 = await page.eval(READ_MARKS);
    check("size: one 10,000 character line with one character changed does not hang, and the one word is marked", long1.length === 10000 && long1 !== long2
      && (await page.eval(text("summary"))) === "1 change: 1 line changed. No lines are the same." && m3.length === 1 && m3[0][1].length === 1 && m3[0][2].length === 1 && m3[0][2][0].includes("X") && wall < 5000,
      `compare ${run.compareMs.toFixed(0)} ms, draw ${run.renderMs.toFixed(0)} ms, ${wall} ms from the click to the result, marked ${J(m3[0][1])} and ${J(m3[0][2])}`);
    facts.longLine = { compareMs: Math.round(run.compareMs), renderMs: Math.round(run.renderMs), wallMs: wall };
    const n = await page.eval("__clip.images.length");
    await page.click(`document.getElementById("copyImage")`);
    await page.waitFor(`__clip.images.length > ${n}`, 30000, "the picture of the long line");
    const p4 = Buffer.from(await page.eval("__clip.images[__clip.images.length - 1].b64"), "base64"), d4 = decodePng(p4);
    fs.writeFileSync(path.join(SCRATCH, "picture_long_line.png"), p4);
    check("size: the long line wraps inside its cell in the picture", d4.width === (await page.eval("PD.lastPicture.pixelW")) && d4.height > 4000 && d4.width < 3200, `${d4.width} by ${d4.height} pixels`);
  }

  // ---- a reload must not bring the text back, since nothing is kept
  {
    await setText(page, "textA", "text that must not come back\n");
    await typeName("nameA", "Kept name");
    await page.send("Page.reload");
    await sleep(300);
    await page.waitFor("document.readyState === 'complete' && !!window.PD", 15000, "the page after a reload");
    check("reload: after a reload both boxes are empty and the names are back to Before and After",
      (await page.eval(`document.getElementById("textA").value`)) === "" && (await page.eval(`document.getElementById("textB").value`)) === ""
      && (await page.eval(`document.getElementById("nameA").value`)) === "Before" && !(await page.eval(vis("result"))), J(await page.eval(`[document.getElementById("textA").value, document.getElementById("nameA").value]`)));
  }

  if (process.platform === "darwin") {
    // What macOS itself says about the test browser while it runs: its kind, and whether the list of visible apps changed.
    const blocks = spawnSync("lsappinfo", ["list"], { encoding: "utf8" }).stdout.split(/\n(?=\s*\d+\) )/).filter((x) => x.includes(b.bin));
    const kinds = blocks.map((x) => (x.match(/type="([^"]+)"/) || [])[1]);
    facts.appKind = kinds;
    check("leftovers: while it runs the test browser is not a visible app. macOS lists it as a UIElement, which has no window and no Dock icon",
      kinds.length >= 1 && kinds.every((k) => k === "UIElement" || k === "BackgroundOnly") && visibleApps() === visibleBefore, `kind ${J(kinds)}, the list of visible apps is unchanged`);
  }

  await sleep(300);
  const outside = log.requests.filter((u) => u !== URL_ && !u.startsWith("blob:") && !u.startsWith("data:"));
  check("whole run: no console error or warning, no exception, no dialog", log.console.length === 0 && log.dialogs.length === 0, J(log.console.slice(0, 5).concat(log.dialogs)));
  check("whole run: the only thing loaded is the file itself", outside.length === 0 && log.requests.filter((u) => u === URL_).length === 2,
    `${log.requests.length} requests: 2 for the file (the first load and the reload), ${log.requests.filter((u) => u.startsWith("blob:")).length} for a blob: address made by the page itself, ${outside.length} to anywhere else`);
  check("whole run: still nothing in browser storage", await page.eval(`localStorage.length === 0 && sessionStorage.length === 0 && document.cookie === ""`));
  facts.requests = log.requests.map((u) => (u === URL_ ? "the file" : u.split(":")[0] + ":"));

  // ================================================================ the policy, on a page of its own, since blocked calls log errors
  {
    const log2 = { console: [], requests: [], ids: [], failed: [], dialogs: [], choosers: [] };
    const p2 = await newPage(b);
    watch(p2, log2);
    await p2.goto(URL_);
    const got = await p2.eval(`(async () => {
      const seen = [];
      document.addEventListener("securitypolicyviolation", (e) => seen.push(e.effectiveDirective + " " + e.blockedURI));
      const out = {};
      const T = "http://127.0.0.1:9/";
      try { await fetch(T + "f"); out.fetch = "went out"; } catch (e) { out.fetch = "blocked"; }
      // Code run through the debugger is let past the policy for eval, so the try runs from a timer, as page code.
      out.eval = await new Promise((res) => setTimeout(() => { try { new Function("return 1")(); res("ran"); } catch (e) { res("blocked " + e.name); } }, 0));
      try { const x = new XMLHttpRequest(); x.open("GET", T + "x"); x.send(); out.xhr = "sent"; } catch (e) { out.xhr = "blocked " + e.name; }
      try { new WebSocket("ws://127.0.0.1:9/w"); out.ws = "opened"; } catch (e) { out.ws = "blocked " + e.name; }
      try { out.beacon = navigator.sendBeacon(T + "b", "x") ? "queued" : "refused"; } catch (e) { out.beacon = "blocked " + e.name; }
      const add = (tag, attrs) => { const n = document.createElement(tag); for (const k in attrs) n.setAttribute(k, attrs[k]); document.body.appendChild(n); return n; };
      add("img", { src: T + "i.png" }); add("script", { src: T + "s.js" }); add("iframe", { src: T + "frame" });
      add("link", { rel: "stylesheet", href: T + "c.css" }); add("object", { data: T + "o" });
      const base = document.createElement("base"); base.href = T; document.head.appendChild(base); base.remove();
      const form = add("form", { action: T + "post", method: "post" }); form.submit();
      await new Promise((r) => setTimeout(r, 800));
      out.seen = [...new Set(seen)].sort();
      out.stillHere = location.href;
      return out;
    })()`);
    // One entry for every call made above: the rule that stopped it and the address it was stopped on.
    const T = "http://127.0.0.1:9";
    const want = [`connect-src ${T}/f`, `connect-src ${T}/x`, "connect-src ws://127.0.0.1:9/w", `connect-src ${T}/b`, "script-src eval", `img-src ${T}/i.png`,
      `script-src-elem ${T}/s.js`, `frame-src ${T}`, `style-src-elem ${T}/c.css`, `object-src ${T}`, `base-uri ${T}/`, `form-action ${T}/post`];
    const missing = want.filter((d) => !got.seen.includes(d));
    check("policy: in force. Fetch, XHR, WebSocket, beacon, eval, outside images, scripts, frames, styles, objects, a base tag and a form post are all refused",
      got.fetch === "blocked" && got.eval === "blocked EvalError" && got.stillHere === URL_ && missing.length === 0, missing.length ? "not stopped: " + J(missing) + " " + J(got) : `${want.length} calls, each stopped by its own rule`);
    const started = log2.requests.map((u, i) => ({ url: u, id: log2.ids[i] })).filter((r) => r.url !== URL_);
    const notCsp = started.filter((r) => !log2.failed.some((x) => x.id === r.id && x.why === "csp"));
    check("policy: none of those calls put anything on the network", notCsp.length === 0,
      `${started.length} requests were started by the browser and ${started.length - notCsp.length} of them were stopped with the reason csp. Every target was 127.0.0.1 port 9, so nothing could leave this Mac either way`);
    facts.policy = got;
    await closePage(b, p2);
  }

  // ================================================================ a browser that gives the page no clipboard at all
  {
    const log4 = { console: [], requests: [], ids: [], failed: [], dialogs: [], choosers: [] };
    const p4 = await newPage(b);
    watch(p4, log4);
    await p4.send("Page.addScriptToEvaluateOnNewDocument", { source: `(() => {
      window.__execs = [];
      Object.defineProperty(navigator, "clipboard", { configurable: true, get() { return undefined; } });
      document.execCommand = function (cmd) { const el = document.activeElement; window.__execs.push([cmd, el && typeof el.value === "string" ? el.value.substring(el.selectionStart, el.selectionEnd) : ""]); return false; };
    })();` });
    await p4.goto(URL_);
    await p4.click(`document.getElementById("textA")`);
    await setText(p4, "textA", BEFORE);
    await p4.click(`document.getElementById("textB")`);
    await setText(p4, "textB", AFTER);
    await compare(p4);
    await p4.click(`document.getElementById("copyImage")`);
    await p4.waitFor(vis("imgBox"), 15000, "the picture shown on the page");
    await p4.waitFor(`document.getElementById("imgOut").complete && document.getElementById("imgOut").naturalWidth > 0`, 15000, "the picture to load");
    const s1 = await p4.eval(text("status"));
    await p4.click(`document.getElementById("copyMd")`);
    await p4.waitFor("window.__execs.length === 1", 5000, "the older copy command");
    const s2 = await p4.eval(text("status"));
    check("no clipboard: with no clipboard for the page, Copy image shows the picture to right-click and a text copy ends as selected text, each said in the status",
      s1.startsWith("The browser did not put the picture on the clipboard (this page has no picture clipboard here). It is shown below, ") && s1.endsWith(": right-click it and choose Copy image.")
      && same(await p4.eval("window.__execs[0]"), ["copy", GOLDEN.markdown]) && s2.startsWith("The browser did not allow the copy. Markdown is selected in the box below, ") && (await p4.eval(vis("textBox")))
      && !(await p4.eval(vis("imgBox"))) && log4.console.length === 0, s1 + " | " + s2 + " | " + J(log4.console.slice(0, 2)));
    await closePage(b, p4);
  }

  // ================================================================ the dark variant of the page, for a look
  {
    const p3 = await newPage(b);
    await p3.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
    await p3.send("Page.addScriptToEvaluateOnNewDocument", { source: STUBS });
    await p3.goto(URL_);
    await p3.click(`document.getElementById("textA")`);
    await setText(p3, "textA", BEFORE);
    await p3.click(`document.getElementById("textB")`);
    await setText(p3, "textB", AFTER);
    await compare(p3);
    await fullShot(p3, path.join(SCRATCH, "screen_fixture_dark.png"));
    await p3.click(`document.getElementById("copyImage")`);
    await p3.waitFor("__clip.images.length === 1", 15000, "the picture from the dark page");
    const pd = decodePng(Buffer.from(await p3.eval("__clip.images[0].b64"), "base64"));
    const lightPng = decodePng(fs.readFileSync(path.join(SCRATCH, "picture_fixture.png")));
    const lp3 = await p3.eval("PD.lastPicture");
    // The line with the time of the comparison can differ by a minute, so the table is compared, from its heading row down.
    let differ = pd.width !== lightPng.width || pd.height !== lightPng.height ? -1 : 0;
    if (differ === 0) {
      for (let y = Math.round((lp3.rows[0].y - 26) * lp3.scale); y < pd.height; y++)
        for (let x = 0; x < pd.width; x++) { const a = pd.at(x, y), c = lightPng.at(x, y); if (a[0] !== c[0] || a[1] !== c[1] || a[2] !== c[2]) differ++; }
    }
    check("dark page: the page follows the dark setting and its picture has the same light table, pixel for pixel",
      (await p3.eval(`getComputedStyle(document.body).backgroundColor`)) === "rgb(28, 31, 35)" && differ === 0, `${pd.width} by ${pd.height} pixels, ${differ} pixels differ`);
    await closePage(b, p3);
  }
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
fs.writeFileSync(path.join(SCRATCH, "browser_results.json"), JSON.stringify(out, null, 1));
console.log(`\n${results.length - failed} passed, ${failed} failed. Ran on ${HTML}, md5 ${md5}, in ${facts.browser}.`);
process.exit(exitCode);
