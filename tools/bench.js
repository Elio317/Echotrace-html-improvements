// 用 Chrome DevTools Protocol 测量巨型单文件 HTML 的加载耗时
const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");

const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const PORT = 9333;
const PROFILE = path.join(__dirname, "..", "bench", "profile");

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function waitPort() {
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json/version`);
      if (r.ok) return await r.json();
    } catch (e) {}
    await sleep(100);
  }
  throw new Error("devtools port not ready");
}

async function main() {
  const file = process.argv[2];
  const fileUrl = "file:///" + file.replace(/\\/g, "/").replace(/^\//, "");
  fs.mkdirSync(PROFILE, { recursive: true });
  const chrome = spawn(CHROME, [
    "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
    "--window-size=1280,900", "about:blank",
  ], { stdio: "ignore" });
  try {
    const ver = await waitPort();
    const tgt = await (await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: "PUT" })).json();
    const ws = new WebSocket(tgt.webSocketDebuggerUrl);
    let id = 0;
    const pending = new Map();
    const send = (method, params = {}) => new Promise((res, rej) => {
      const mid = ++id;
      pending.set(mid, { res, rej });
      ws.send(JSON.stringify({ id: mid, method, params }));
    });
    const events = [];
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) {
        const p = pending.get(m.id); pending.delete(m.id);
        if (m.error) p.rej(new Error(JSON.stringify(m.error))); else p.res(m.result);
      } else if (m.method) events.push({ method: m.method, params: m.params, t: Date.now() });
    };
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    await send("Page.enable");
    const t0 = Date.now();
    await send("Page.navigate", { url: fileUrl });
    // 等 loadEventFired（最多 120s）
    for (;;) {
      if (events.some(e => e.method === "Page.loadEventFired")) break;
      if (Date.now() - t0 > 120000) throw new Error("timeout waiting load");
      await sleep(50);
    }
    const tLoad = Date.now() - t0;
    await sleep(300);
    const evalRes = await send("Runtime.evaluate", { expression: "document.title", returnByValue: true });
    const evalRes2 = await send("Runtime.evaluate", {
      expression: "JSON.stringify({memMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize/1048576) : -1, dom: document.getElementsByTagName('*').length})",
      returnByValue: true,
    });
    console.log(JSON.stringify({
      file, fileMB: +(fs.statSync(file).size / 1048576).toFixed(1),
      navToLoadMs: tLoad,
      pageTitle: evalRes.result.value,
      extra: evalRes2.result.value,
      chrome: ver.Browser,
    }, null, 1));
  } finally {
    try { chrome.kill(); } catch (e) {}
    await sleep(500);
  }
}
main().catch(e => { console.error("ERR", e.message); process.exit(1); });
