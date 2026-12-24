// Small Chrome DevTools Protocol driver for the browser test. Node built ins only, no packages.
// It starts the headless test browser that is already in the Puppeteer cache on this Mac.
// It never starts or touches the Google Chrome app in /Applications.
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function findBrowser() {
  const root = path.join(os.homedir(), ".cache", "puppeteer", "chrome-headless-shell");
  const found = [];
  if (fs.existsSync(root)) {
    for (const ver of fs.readdirSync(root).sort()) {
      const verDir = path.join(root, ver);
      if (!fs.statSync(verDir).isDirectory()) continue;
      for (const sub of fs.readdirSync(verDir)) {
        const bin = path.join(verDir, sub, "chrome-headless-shell");
        if (fs.existsSync(bin)) found.push(bin);
      }
    }
  }
  if (!found.length) throw new Error("no chrome-headless-shell under " + root);
  return found[found.length - 1];
}

function freePort() {
  return new Promise((res, rej) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => res(p)); });
    s.on("error", rej);
  });
}

// extra: more switches for the test browser, such as one that keeps every outside host from being found.
export async function launch(profileDir, size = "1500,1100", extra = []) {
  const bin = findBrowser();
  const port = await freePort();
  fs.mkdirSync(profileDir, { recursive: true });
  const proc = spawn(bin, [`--remote-debugging-port=${port}`, `--user-data-dir=${profileDir}`,
    `--window-size=${size}`, "--no-first-run", "--no-default-browser-check", "--hide-scrollbars", "--use-mock-keychain", ...extra, "about:blank"], { stdio: "ignore" });
  let ver = null;
  for (let i = 0; i < 100 && !ver; i++) {
    try { ver = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json(); } catch { await sleep(100); }
  }
  if (!ver) { proc.kill("SIGKILL"); throw new Error("the test browser did not open its debugging port"); }
  const browser = await Conn.open(ver.webSocketDebuggerUrl);
  return { proc, port, bin, version: ver.Browser, userAgent: ver["User-Agent"], browser };
}

export async function newPage(b) {
  const target = await (await fetch(`http://127.0.0.1:${b.port}/json/new?about:blank`, { method: "PUT" })).json();
  const page = await Conn.open(target.webSocketDebuggerUrl);
  page.targetId = target.id;
  await page.send("Page.enable");
  await page.send("Runtime.enable");
  await page.send("Log.enable");
  await page.send("Network.enable");
  return page;
}

// Closes one page through the browser, so nothing waits on an answer from a page that is going away.
export async function closePage(b, page) {
  try { await fetch(`http://127.0.0.1:${b.port}/json/close/${page.targetId}`); } catch { /* the browser is gone */ }
  await sleep(100);
}

export async function close(b) {
  try { await b.browser.send("Browser.close"); } catch { /* already gone */ }
  await new Promise((res) => {
    if (b.proc.exitCode !== null) return res();
    const t = setTimeout(() => { try { b.proc.kill("SIGKILL"); } catch { /* gone */ } res(); }, 5000);
    b.proc.on("exit", () => { clearTimeout(t); res(); });
  });
}

export class Conn {
  static open(url) {
    return new Promise((res, rej) => {
      const ws = new WebSocket(url);
      const c = new Conn(ws);
      ws.addEventListener("open", () => res(c));
      ws.addEventListener("error", (e) => rej(new Error("CDP socket error " + (e.message || ""))));
    });
  }
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map(); this.handlers = [];
    ws.addEventListener("message", (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && this.pending.has(m.id)) {
        const { res, rej } = this.pending.get(m.id); this.pending.delete(m.id);
        m.error ? rej(new Error(m.error.message)) : res(m.result);
      } else if (m.method) for (const h of this.handlers) h(m.method, m.params);
    });
    ws.addEventListener("close", () => {
      for (const { rej } of this.pending.values()) rej(new Error("the connection to the page closed"));
      this.pending.clear();
    });
  }
  on(fn) { this.handlers.push(fn); }
  // Every call gives up after a minute, so a test can fail but never hang.
  send(method, params = {}, timeoutMs = 60000) {
    return new Promise((res, rej) => {
      const id = ++this.id;
      const timer = setTimeout(() => { this.pending.delete(id); rej(new Error(`no answer to ${method} in ${timeoutMs} ms`)); }, timeoutMs);
      this.pending.set(id, { res: (v) => { clearTimeout(timer); res(v); }, rej: (e) => { clearTimeout(timer); rej(e); } });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const r = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error("page eval failed: " + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
    return r.result.value;
  }
  async waitFor(expression, timeoutMs = 30000, what = expression, every = 50) {
    const t0 = Date.now(); let last;
    while (Date.now() - t0 < timeoutMs) {
      try { last = await this.eval(expression); if (last) return last; } catch (e) { last = String(e.message); }
      await sleep(every);
    }
    throw new Error(`timed out after ${timeoutMs} ms waiting for ${what} (last value: ${JSON.stringify(last)})`);
  }
  async goto(url) {
    await this.send("Page.navigate", { url });
    await this.waitFor("document.readyState === 'complete'", 30000, "page load of " + url);
  }
  // A real mouse click in the middle of the element the page expression returns.
  async click(elExpr, what = elExpr) {
    const box = await this.eval(`(() => { const el = ${elExpr}; if (!el) return null; el.scrollIntoView({block: "center", inline: "center"});
      const r = el.getBoundingClientRect(); return {x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height}; })()`);
    if (!box || !box.w || !box.h) throw new Error("nothing clickable for " + what);
    for (const type of ["mouseMoved", "mousePressed", "mouseReleased"])
      await this.send("Input.dispatchMouseEvent", { type, x: box.x, y: box.y, button: type === "mouseMoved" ? "none" : "left", clickCount: type === "mouseMoved" ? 0 : 1 });
  }
  async key(key, code, vk, modifiers = 0) {
    for (const type of ["keyDown", "keyUp"])
      await this.send("Input.dispatchKeyEvent", { type, key, code, modifiers, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
  }
  async screenshot(file) {
    const r = await this.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
    fs.writeFileSync(file, Buffer.from(r.data, "base64"));
    return file;
  }
}
