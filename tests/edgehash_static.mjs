// Static check of edgehash.html, read as text. It looks for what must not be in the file: pictographs, long dashes,
// semicolons in comments or in text a person reads, any address but the one of the service, calls that store or send
// anything, and calls that turn text into page markup. It also checks that the WebTUI block is the one
// THIRD_PARTY_NOTICES.md names, untouched, and that the shared look is the one pastediff.html carries.
// Run: node tests/edgehash_static.mjs [record file]
// With a record file, it also checks that the record uses hyphen lists only and carries the md5 of the page.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HTML = path.join(HERE, "..", "edgehash.html");
const bytes = fs.readFileSync(HTML);
const md5 = crypto.createHash("md5").update(bytes).digest("hex");
const src = bytes.toString("utf8");
const ORIGIN = "https://msedge.api.cdp.microsoft.com";
const CSP = `default-src 'none'; connect-src ${ORIGIN}; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'`;
// The text of the bookmark as the script builds it. It holds the words fetch and document.write, which the page itself must not use.
const MARK = `"javascript:void fetch('" + page + "').then(function(answer){return answer.text()}).then(function(page){document.open(),document.write(page),document.close()})"`;

let failed = 0;
function check(name, ok, detail = "") {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`);
}
const lineOf = (i) => src.slice(0, i).split("\n").length;

// ---- the parts of the file
const styleM = src.match(/<style>([\s\S]*?)<\/style>/), scriptM = src.match(/<script>([\s\S]*?)<\/script>/);
const css = styleM[1], js = scriptM[1];
const markup = src.replace(styleM[0], "<style></style>").replace(scriptM[0], "<script></script>");

// Comments and string literals of the script. Regular expression literals are stepped over, so a quote inside one is not read as a string.
function scanJs(code) {
  const comments = [], strings = [], regexes = [];
  let i = 0, prev = "";
  const startsRegex = () => prev === "" || "(,=:[!&|?{};+-*%<>~^".includes(prev) || /(?:^|[^A-Za-z0-9_$.])(?:return|typeof|case|in|of|delete|void|throw)$/.test(code.slice(Math.max(0, i - 12), i).trimEnd());
  while (i < code.length) {
    const c = code[i], d = code[i + 1];
    if (c === "/" && d === "/") { const e = code.indexOf("\n", i); const end = e < 0 ? code.length : e; comments.push(code.slice(i + 2, end)); i = end; continue; }
    if (c === "/" && d === "*") { const e = code.indexOf("*/", i + 2); comments.push(code.slice(i + 2, e)); i = e + 2; continue; }
    if (c === "'" || c === '"' || c === "`") {
      let j = i + 1;
      while (j < code.length && code[j] !== c) { if (code[j] === "\\") j++; j++; }
      strings.push(code.slice(i + 1, j)); i = j + 1; prev = c; continue;
    }
    if (c === "/" && startsRegex()) {
      let j = i + 1, inClass = false;
      while (j < code.length && (inClass || code[j] !== "/")) { if (code[j] === "\\") j++; else if (code[j] === "[") inClass = true; else if (code[j] === "]") inClass = false; j++; }
      regexes.push(code.slice(i, j + 1)); i = j + 1; prev = "/"; continue;
    }
    if (!/\s/.test(c)) prev = c;
    i++;
  }
  return { comments, strings, regexes };
}
const J = scanJs(js);
const htmlComments = [...markup.matchAll(/<!--([\s\S]*?)-->/g)].map((m) => m[1]);
const cssComments = [...css.matchAll(/\/\*([\s\S]*?)\*\//g)].map((m) => m[1]);
const noComments = markup.replace(/<!--[\s\S]*?-->/g, "");
const textNodes = [...noComments.matchAll(/>([^<>]+)</g)].map((m) => m[1].trim()).filter(Boolean);
const attrs = [...noComments.matchAll(/\s(placeholder|aria-label|alt|value|title|content|lang)="([^"]*)"/g)].map((m) => ({ name: m[1], value: m[2] }));
const readAttrs = attrs.filter((a) => a.value !== CSP);

// ---- 1. the heading of the file
const lines = src.split("\n");
const head = lines[1].match(/^<!-- Edge Hash v(\d+\.\d+), (\d{4}-\d{2}-\d{2})\. .* -->$/);
const ver = js.match(/EH\.version = '([0-9.]+)'/), engineVer = js.match(/\n    version: '([0-9.]+)', ORIGIN: ORIGIN,/);
check("heading: line 1 is the doctype and line 2 carries the version and the date", lines[0] === "<!DOCTYPE html>" && !!head, lines[1]);
check("heading: the version in the script, in both places, is the version in the heading", !!head && !!ver && !!engineVer && head[1] === ver[1] && head[1] === engineVer[1], head && ver ? `v${head[1]}, ${head[2]}` : "");

// ---- 1b. the library, the shared look and the theme
const blockM = css.match(/\/\* WEBTUI-BEGIN[\s\S]*?\*\/\n([\s\S]*?)\n\/\* WEBTUI-END \*\//);
const NOTICES = path.join(HERE, "..", "THIRD_PARTY_NOTICES.md");
const noticeMd5 = fs.existsSync(NOTICES) ? (fs.readFileSync(NOTICES, "utf8").match(/md5 of the two lines as they sit in the file: ([0-9a-f]{32})/) || [])[1] : null;
const blockMd5 = blockM ? crypto.createHash("md5").update(blockM[1] + "\n").digest("hex") : "";
check("library: the WebTUI block sits between its two marks and is the one the notices file names by md5", !!blockM && !!noticeMd5 && blockMd5 === noticeMd5,
  blockM ? `block md5 ${blockMd5}, notices file ${noticeMd5 || "gives none"}` : "no block found");
check("library: its copyright line and license text sit in the file, ahead of the block",
  /WEBTUI-BEGIN[\s\S]*Copyright \(c\) 2025 WebTUI[\s\S]*Permission is hereby granted, free of charge[\s\S]*\*\/\n@layer base,utils,components;/.test(css));
const shellOf = (text) => { const a = text.indexOf("/* SHELL-BEGIN"), b = text.indexOf("/* SHELL-END */"); return a > 0 && b > a ? text.slice(a, b + "/* SHELL-END */".length) : null; };
const FIRST = path.join(HERE, "..", "pastediff.html");
const shell = shellOf(css), firstShell = fs.existsSync(FIRST) ? shellOf(fs.readFileSync(FIRST, "utf8")) : null;
check("shared look: the SHELL block sits between its two marks, after the library", !!shell && css.indexOf("/* SHELL-BEGIN") > css.indexOf("/* WEBTUI-END */"));
check("shared look: the SHELL block is the one pastediff.html carries, character for character", !!shell && !!firstShell && shell === firstShell,
  shell && firstShell ? `${shell.length} characters here, ${firstShell.length} there` : "one of the two was not found");
check("theme: the page asks for Catppuccin Mocha and the dark setting, and no rule follows the setting of the system",
  src.includes('<html lang="en" translate="no" data-webtui-theme="catppuccin-mocha">') && src.includes('<meta name="color-scheme" content="dark">') && !src.includes("prefers-color-scheme"));

// ---- 2. characters
const nonAscii = [...src].filter((ch) => ch.codePointAt(0) > 126);
const controls = [...src].filter((ch) => ch.codePointAt(0) < 32 && ch !== "\n");
check("characters: the file is plain ASCII, so it holds no pictograph, no long dash and no curly quote", nonAscii.length === 0, nonAscii.length ? `${nonAscii.length} found, first on line ${lineOf(src.indexOf(nonAscii[0]))}` : `${src.length} characters read`);
check("characters: no pictograph", (src.match(/\p{Extended_Pictographic}/gu) || []).filter((ch) => !/[0-9#*]/.test(ch)).length === 0);
check("characters: no em dash and no en dash", !/[\u{2012}-\u{2015}]/u.test(src));
check("characters: no tab and no other control character", controls.length === 0, controls.length ? `${controls.length} found` : "");

// ---- 3. semicolons where a person reads
const worded = [
  ["HTML comments", htmlComments], ["CSS comments", cssComments], ["script comments", J.comments], ["script strings", J.strings],
  ["text of the page", textNodes], ["attributes a person reads", readAttrs.map((a) => a.value)],
];
for (const [name, list] of worded) {
  const bad = list.filter((s) => s.includes(";"));
  check(`semicolons: none in ${name}`, bad.length === 0, bad.length ? JSON.stringify(bad.slice(0, 3)) : `${list.length} read`);
}
check("semicolons: the one attribute left out of that check is the policy tag, where they separate the rules", attrs.filter((a) => a.value === CSP).length === 1);

// ---- 4. the policy and outside hosts
const metaAt = src.indexOf('<meta http-equiv="Content-Security-Policy"');
check("policy: the tag holds the rules asked for and sits ahead of the style and the script", src.includes(`<meta http-equiv="Content-Security-Policy" content="${CSP}">`) && metaAt > 0 && metaAt < src.indexOf("<style>") && metaAt < src.indexOf("<script>"));
check("policy: the one host the rules name is the service, and only as a place the page may ask", (CSP.match(/https?:[^\s;']*/g) || []).length === 1 && CSP.includes(`connect-src ${ORIGIN};`) && !/\*|frame-src|img-src|data:|blob:/.test(CSP));
check("policy: the page asks the browser to send no referrer", src.includes('<meta name="referrer" content="no-referrer">'));
const urlRe = /\b(?:https?|wss?|ftp|file):\/\/[^\s'"<>);]*|[^:/\s]\/\/[A-Za-z0-9]|\bwww\./g;
const urls = src.match(urlRe) || [];
check("outside hosts: one host in the whole file, the Microsoft Edge update service, once in the policy and once in the script",
  urls.length === 2 && urls.every((u) => u === ORIGIN) && js.includes(`var ORIGIN = '${ORIGIN}';`) && js.includes("var BASE = ORIGIN + '/api/v2/contents/Browser/namespaces/Default/names/';"), JSON.stringify(urls.slice(0, 5)));
const tags = (noComments.match(/<(script|link|img|iframe|object|embed|form|a|base|video|audio|source)\b[^>]*>/gi) || []);
check("outside hosts: the markup loads nothing and links to nothing. One script tag with no src", tags.length === 1 && tags[0] === "<script>", JSON.stringify(tags));

// ---- 5. nothing stored, nothing sent by the page, no text turned into markup
const withMark = js.replace(/\/\/[^\n]*/g, "");
check("the bookmark: its text is made in one place, as one expression with no statement in it", withMark.split(MARK).length === 2 && !MARK.includes(";"));
const codeOnly = withMark.replace(MARK, '""');
for (const [name, words] of [
  ["storage", ["localStorage", "sessionStorage", "indexedDB", "cookie", "openDatabase", "caches", "showSaveFilePicker"]],
  ["sending", ["XMLHttpRequest", "WebSocket", "sendBeacon", "EventSource", "importScripts", "serviceWorker", "Worker(", "RTCPeerConnection", "postMessage", "window.open", "location.href", "location.assign", "new Image", ".src ="]],
  ["markup from text", ["innerHTML", "outerHTML", "insertAdjacentHTML", "document.write", "DOMParser", "createContextualFragment", "srcdoc", "eval(", "new Function", "setAttribute("]],
]) {
  const hit = words.filter((w) => codeOnly.includes(w));
  check(`calls: none for ${name}`, hit.length === 0, hit.length ? hit.join(", ") : words.length + " names looked for");
}
check("asking: the page asks in one place, only when it is live on the origin of the service, with no cookie and no copy kept",
  (codeOnly.match(/fetch\(/g) || []).length === 1 && codeOnly.includes("fetch(a.url, { credentials: 'omit', cache: 'no-store' })") && codeOnly.includes("var LIVE = location.origin === EH.ORIGIN;")
  && codeOnly.includes("function go() { if (LIVE) getNow(); else openNow(); }") && codeOnly.includes("if (LIVE && startLive()) { findNow(); getNow(); }") && (codeOnly.match(/getNow\(\)/g) || []).length === 3);
const links = codeOnly.match(/createElement\('a'\)/g) || [];
check("the one link: made in one place, opened in a tab of its own, with no way back to this page and no referrer",
  links.length === 1 && codeOnly.includes("link.target = '_blank';") && codeOnly.includes("link.rel = 'noopener noreferrer';") && (codeOnly.match(/\.href = /g) || []).length === 1 && codeOnly.includes("link.href = a.url + (named && EH.address(named.name, named.version).url === a.url ? '#' + named.file : '');"));
const timers = [...codeOnly.matchAll(/set(?:Timeout|Interval)\(([^,]{0,20})/g)].map((m) => m[1]);
check("calls: every timer, if there is one, runs a function, never a string", timers.every((t) => t.startsWith("function")), JSON.stringify(timers));
check("script: it parses", (() => { try { new Function(js); return true; } catch (e) { return false; } })());

// ---- 6. the record, when one is given
if (process.argv[2]) {
  const rec = fs.readFileSync(process.argv[2], "utf8");
  check("record: lists use hyphens only", !/^\s*[*+] /m.test(rec));
  check("record: no long dash, no pictograph and no semicolon outside code", !/[\u{2012}-\u{2015}]/u.test(rec) && !/\p{Extended_Pictographic}/u.test(rec.replace(/[0-9#*]/g, ""))
    && !rec.split("\n").filter((l) => !l.startsWith("    ") && !l.startsWith("|")).join("\n").replace(/`[^`]*`/g, "").includes(";"));
  check("record: it names the md5 of the page it was written for", rec.includes(md5), md5);
}

console.log(`\n${failed ? failed + " failed" : "all passed"}. Read ${HTML}, ${lines.length - 1} lines, ${bytes.length} bytes, md5 ${md5}.`);
process.exit(failed ? 1 : 0);
