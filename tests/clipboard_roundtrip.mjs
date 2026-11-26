// Clipboard round trip. It presses the real copy buttons of pastediff.html with no stand-ins
// and reads back what landed on the clipboard of the headless test browser.
// Run: node tests/clipboard_roundtrip.mjs <scratch folder>
//
// Safety. The headless test browser keeps a clipboard of its own. Before any write this script
// shows that on the binary in use: the system clipboard must hold plain text, and the browser must
// see an empty clipboard. If that is not shown, nothing is written and the exit code is 2.
// Of the system clipboard it reads the change count and the type names only, never the content.
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { launch, newPage, close } from "./cdp.mjs";
import { decodePng, hex } from "./png.mjs";
import { BEFORE, AFTER } from "./fixture.mjs";
import { GOLDEN } from "./golden.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HTML = path.join(HERE, "..", "pastediff.html");
const URL_ = pathToFileURL(HTML).href;
const SCRATCH = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), "pastediff-clipboard-"));
const PROFILE = path.join(SCRATCH, "clip-profile");
fs.mkdirSync(SCRATCH, { recursive: true });
const md5 = crypto.createHash("md5").update(fs.readFileSync(HTML)).digest("hex");
const GRANT = { permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"] };
const J = (v) => JSON.stringify(v);

let passed = 0, failed = 0;
function check(name, ok, detail = "") {
  if (ok) passed++; else failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`);
}
function note(text) { console.log("NOTE  " + text); }

// The system clipboard of this Mac: how often it changed and which kinds of data it holds. No content.
function systemClipboard() {
  if (process.platform !== "darwin") return null;
  const js = 'ObjC.import("AppKit"); var pb = $.NSPasteboard.generalPasteboard, t = pb.types, n = []; ' +
    'if (!t.isNil()) { for (var i = 0; i < t.count; i++) n.push(ObjC.unwrap(t.objectAtIndex(i))); } ' +
    'JSON.stringify({ count: Number(pb.changeCount), types: n })';
  const r = spawnSync("osascript", ["-l", "JavaScript", "-e", js], { encoding: "utf8" });
  if (r.status !== 0) return null;
  try { return JSON.parse(r.stdout.trim()); } catch { return null; }
}

const READ_TYPES = `navigator.clipboard.read().then(
  (items) => ({ ok: true, items: items.map((it) => Array.from(it.types)) }),
  (e) => ({ ok: false, name: e.name, message: e.message }))`;
const READ_TEXT = `navigator.clipboard.readText().then((t) => ({ ok: true, t }), (e) => ({ ok: false, name: e.name, message: e.message }))`;
const READ_PNG = `(async () => {
  try {
    const items = await navigator.clipboard.read();
    for (const it of items) {
      if (!it.types.includes("image/png")) continue;
      const blob = await it.getType("image/png");
      const u8 = new Uint8Array(await blob.arrayBuffer());
      let s = "";
      for (let i = 0; i < u8.length; i += 8192) s += String.fromCharCode.apply(null, u8.subarray(i, i + 8192));
      return { ok: true, types: Array.from(it.types), size: blob.size, b64: btoa(s) };
    }
    return { ok: false, name: "no image/png on the clipboard", types: items.map((it) => Array.from(it.types)) };
  } catch (e) { return { ok: false, name: e.name, message: e.message }; }
})()`;
const status = `document.getElementById("status").textContent`;

async function setText(page, id, value) {
  await page.eval(`(() => { const t = document.getElementById(${J(id)}); t.focus(); t.select(); })()`);
  await page.send("Input.insertText", { text: value });
}
async function compare(page) {
  const before = await page.eval(`document.getElementById("result").dataset.run || "0"`);
  await page.click(`document.getElementById("compare")`);
  await page.waitFor(`(document.getElementById("result").dataset.run || "0") !== ${J(before)}`, 60000, "a finished comparison");
}
// A real mouse click on one of the copy buttons, then the status line the page writes.
async function press(page, id) {
  await page.eval(`document.getElementById("status").textContent = ""`);
  await page.click(`document.getElementById(${J(id)})`);
  await page.waitFor(`${status} !== ""`, 20000, "a status line after " + id);
  return page.eval(status);
}

async function run(b) {
  const page = await newPage(b);
  await page.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  await page.goto(URL_);
  console.log(`Page ${HTML}, md5 ${md5}, opened from a file URL in ${b.version}.`);

  // 1. Can this browser see the system clipboard? Reading needs the permission, so the test gives it here.
  const sys0 = systemClipboard();
  await b.browser.send("Browser.grantPermissions", GRANT);
  const seen = await page.eval(READ_TYPES);
  const sysHasText = !!sys0 && sys0.types.includes("public.utf8-plain-text");
  const browserEmpty = seen.ok && seen.items.every((t) => t.length === 0);
  note(`system clipboard: change count ${sys0 ? sys0.count : "not readable"}, ${sys0 ? sys0.types.length : 0} kinds of data, plain text among them: ${sysHasText}`);
  note(`the test browser sees: ${J(seen)}`);
  if (!sysHasText) {
    note("NOT RUN. The system clipboard holds no plain text right now, so an empty answer from the browser would prove nothing. Nothing was written.");
    return 2;
  }
  if (!browserEmpty) {
    note("NOT RUN. The test browser did not show an empty clipboard of its own, so a write could land on the system clipboard. Nothing was written.");
    return 2;
  }
  check("isolation: the system clipboard holds plain text and the test browser sees an empty clipboard, so its clipboard is its own", true);

  // 2. The page as a person uses it, with no permission given by the test.
  await b.browser.send("Browser.resetPermissions");
  await setText(page, "textA", BEFORE);
  await setText(page, "textB", AFTER);
  await compare(page);
  const s1 = await press(page, "copyImage");
  await b.browser.send("Browser.grantPermissions", GRANT);
  const after1 = await page.eval(READ_TYPES);
  const landed1 = after1.ok && after1.items.some((t) => t.includes("image/png"));
  note(`no permission given by the test, Copy image status: ${s1}`);
  check("default: the status line says copied exactly when a PNG is on the clipboard", s1.startsWith("Picture copied to the clipboard") === landed1,
    `clipboard after the click: ${J(after1.ok ? after1.items : after1)}`);

  // 3. The three text copies, read back.
  for (const [id, kind, label] of [["copyMd", "markdown", "Markdown"], ["copyJira", "jira", "Jira wiki markup"], ["copyPlain", "plain", "Plain text"]]) {
    const s = await press(page, id);
    const got = await page.eval(READ_TEXT);
    check(`text: ${label} read back from the clipboard equals the golden text`,
      got.ok && got.t === GOLDEN[kind] && s.startsWith(`${label} copied to the clipboard`),
      got.ok ? `${got.t.length} characters. Status: ${s}` : `read failed: ${J(got)}. Status: ${s}`);
  }

  // 4. The picture, read back and decoded outside the browser.
  const s2 = await press(page, "copyImage");
  const back = await page.eval(READ_PNG);
  const pic = await page.eval("PD.lastPicture");
  check("picture: the status line says it was copied", s2.startsWith("Picture copied to the clipboard"), s2);
  if (!back.ok) check("picture: a PNG came back from the clipboard", false, J(back));
  else {
    const png = decodePng(Buffer.from(back.b64, "base64"));
    const sc = pic.scale, c = pic.cols, eq = (p, q) => p[0] === q[0] && p[1] === q[1] && p[2] === q[2];
    const at = (x, y) => png.at(Math.round(x * sc), Math.round(y * sc));
    const box = (x0, r, rgb) => png.count(Math.round(x0 * sc), Math.round(r.y * sc), Math.round((x0 + c.textW) * sc), Math.round((r.y + r.h) * sc), rgb);
    const rem = pic.rows.find((r) => r.t === 2), add = pic.rows.find((r) => r.t === 3), chg = pic.rows.find((r) => r.t === 1);
    check("picture: the PNG read back has the size the page drew", png.width === pic.pixelW && png.height === pic.pixelH,
      `${png.width} by ${png.height} pixels read back, ${pic.pixelW} by ${pic.pixelH} drawn, ${back.size} bytes`);
    check("picture: a removed row is red on the left and an added row is green on the right",
      !!rem && !!add && eq(at(c.textA + c.textW - 6, rem.y + rem.h / 2), hex("#fdecec")) && eq(at(c.textB + c.textW - 6, add.y + add.h / 2), hex("#e8f5ea")),
      rem && add ? `left ${J(at(c.textA + c.textW - 6, rem.y + rem.h / 2))}, right ${J(at(c.textB + c.textW - 6, add.y + add.h / 2))}` : "rows not found");
    const dl = chg ? box(c.textA, chg, hex("#f4b4b4")) : 0, dr = chg ? box(c.textB, chg, hex("#a3dbb0")) : 0;
    check("picture: the first changed row has the darker shade on both sides", dl > 0 && dr > 0, `${dl} dark red pixels on the left, ${dr} dark green on the right`);
  }

  // 5. The system clipboard, after every write above.
  const sys1 = systemClipboard();
  check("the system clipboard was not touched: its change count is the same before and after", !!sys1 && sys1.count === sys0.count,
    `${sys0.count} before, ${sys1 ? sys1.count : "not readable"} after`);
  return failed ? 1 : 0;
}

const b = await launch(PROFILE);
let code = 1;
try { code = await run(b); }
catch (e) { console.log("FAIL  the run stopped: " + (e && e.message ? e.message : e)); failed++; code = 1; }
finally { await close(b); }
const left = spawnSync("pgrep", ["-f", PROFILE], { encoding: "utf8" }).stdout.trim();
check("leftovers: no browser process is left running", left === "", left);
console.log(`\n${passed} passed, ${failed} failed${code === 2 ? ", the clipboard part was not run" : ""}. Ran on ${HTML}, md5 ${md5}.`);
process.exit(failed ? 1 : code);
