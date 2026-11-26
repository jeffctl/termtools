// File drop. It drops two real files from disk on the boxes through the drag input of the browser itself,
// so the page gets the files the way it does from a file manager, not from a drop event built inside the page.
// Run: node tests/file_drop.mjs <scratch folder>
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { launch, newPage, close } from "./cdp.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HTML = path.join(HERE, "..", "pastediff.html");
const URL_ = pathToFileURL(HTML).href;
const SCRATCH = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), "pastediff-drop-"));
const PROFILE = path.join(SCRATCH, "drop-profile"), FILES = path.join(SCRATCH, "drop-files");
fs.mkdirSync(FILES, { recursive: true });
const md5 = crypto.createHash("md5").update(fs.readFileSync(HTML)).digest("hex");
const J = (v) => JSON.stringify(v);

// The first file is what a Windows tool writes: a byte order mark and CRLF. The second is plain LF.
const fileA = path.join(FILES, "prod_copy.spl"), fileB = path.join(FILES, "my_copy.spl");
fs.writeFileSync(fileA, Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from("index=main\r\n| stats count by host\r\n", "utf8")]));
fs.writeFileSync(fileB, Buffer.from("index=edr\n| stats count by host\n", "utf8"));

let passed = 0, failed = 0;
function check(name, ok, detail = "") {
  if (ok) passed++; else failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`);
}

async function drop(page, paneId, file) {
  const p = await page.eval(`(() => { const el = document.getElementById(${J(paneId)}); el.scrollIntoView({ block: "center" });
    const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  const data = { items: [], files: [file], dragOperationsMask: 1 };
  for (const type of ["dragEnter", "dragOver", "drop"]) await page.send("Input.dispatchDragEvent", { type, x: p.x, y: p.y, data });
}

async function run(b) {
  const page = await newPage(b);
  await page.goto(URL_);
  console.log(`Page ${HTML}, md5 ${md5}, opened from a file URL in ${b.version}.`);

  await drop(page, "paneA", fileA);
  await page.waitFor(`document.getElementById("capA").textContent.startsWith("prod_copy.spl")`, 10000, "the first dropped file to load");
  const capA = await page.eval(`document.getElementById("capA").textContent`);
  const valA = await page.eval(`document.getElementById("textA").value`);
  check("drop: a file with a byte order mark and CRLF lands in the first box, and the caption says what it is",
    valA === "index=main\n| stats count by host\n" && capA === "prod_copy.spl: 2 lines, UTF-8 with a byte order mark, Windows line endings (CRLF)", capA);

  await drop(page, "paneB", fileB);
  await page.waitFor(`document.getElementById("capB").textContent.startsWith("my_copy.spl")`, 10000, "the second dropped file to load");
  const capB = await page.eval(`document.getElementById("capB").textContent`);
  const valB = await page.eval(`document.getElementById("textB").value`);
  check("drop: a plain file lands in the second box, and the caption says what it is",
    valB === "index=edr\n| stats count by host\n" && capB === "my_copy.spl: 2 lines, UTF-8, Unix line endings (LF)", capB);
  check("drop: the browser stayed on the page", (await page.eval("location.href")) === URL_);

  await page.click(`document.getElementById("compare")`);
  await page.waitFor(`document.getElementById("result").dataset.run === "1"`, 20000, "a finished comparison");
  const summary = await page.eval(`document.getElementById("summary").textContent`);
  const notes = await page.eval(`[...document.querySelectorAll("#notes .note")].map((n) => n.textContent)`);
  check("drop: the two dropped files compare as one changed line", summary === "1 change: 1 line changed. 1 line is the same.", summary);
  check("drop: the notes name the line endings and the byte order mark, and neither counts as a changed line",
    notes.length === 2
      && notes[0] === "Line endings differ and are not shown as changed lines: Before has Windows line endings (CRLF), After has Unix line endings (LF)."
      && notes[1] === "Before starts with a byte order mark and After does not.", J(notes));
  return failed ? 1 : 0;
}

const b = await launch(PROFILE);
let code = 1;
try { code = await run(b); }
catch (e) { console.log("FAIL  the run stopped: " + (e && e.message ? e.message : e)); failed++; code = 1; }
finally { await close(b); }
const left = spawnSync("pgrep", ["-f", PROFILE], { encoding: "utf8" }).stdout.trim();
check("leftovers: no browser process is left running", left === "", left);
console.log(`\n${passed} passed, ${failed} failed. Ran on ${HTML}, md5 ${md5}.`);
process.exit(failed ? 1 : code);
