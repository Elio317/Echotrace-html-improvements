// 通用截图：node tools/shot.js <html文件> <页面内JS表达式> <输出png>
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const file = process.argv[2];
const expr = process.argv[3] || "true";
const outPng = process.argv[4] || path.join(__dirname, "..", "logs", "shot.png");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function toFileUrl(p) {
  const abs = path.resolve(p).replace(/\\/g, "/");
  const parts = abs.split("/");
  return "file:///" + [parts[0]].concat(parts.slice(1).map(encodeURIComponent)).join("/");
}

(async () => {
  const port = 9400 + Math.floor(Math.random() * 300);
  const profile = path.join(__dirname, "..", "tmp", "shot" + Date.now());
  const chrome = spawn(CHROME, [
    "--headless=new", "--disable-gpu", "--remote-debugging-port=" + port,
    "--user-data-dir=" + profile, "--no-first-run", "--no-default-browser-check",
    "--window-size=1280,900", "--allow-file-access-from-files", "about:blank",
  ], { stdio: "ignore" });
  let ws = null;
  try {
    let targets = null;
    for (let i = 0; i < 120; i++) {
      try {
        const r = await fetch("http://127.0.0.1:" + port + "/json/list");
        targets = await r.json();
        if (targets && targets.some((t) => t.type === "page")) break;
      } catch (e) {}
      await sleep(150);
    }
    const page = targets.find((t) => t.type === "page");
    ws = new WebSocket(page.webSocketDebuggerUrl);
    let id = 0;
    const pending = new Map();
    const send = (m, params = {}) => new Promise((res, rej) => {
      const mid = ++id; pending.set(mid, { res, rej });
      ws.send(JSON.stringify({ id: mid, method: m, params }));
      setTimeout(() => { if (pending.has(mid)) { pending.delete(mid); rej(new Error("timeout " + m)); } }, 60000);
    });
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); if (m.error) p.rej(new Error(JSON.stringify(m.error))); else p.res(m.result); }
    };
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    await send("Page.enable"); await send("Runtime.enable");
    await send("Page.navigate", { url: toFileUrl(file) });
    for (let i = 0; i < 600; i++) {
      try {
        const rs = await send("Runtime.evaluate", { expression: "document.readyState", returnByValue: true });
        if (rs.result && rs.result.value === "complete") break;
      } catch (e) {}
      await sleep(100);
    }
    await sleep(600);
    const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) console.error("EVAL ERR", JSON.stringify(r.exceptionDetails).slice(0, 500));
    else console.error("EVAL", JSON.stringify(r.result.value).slice(0, 500));
    await sleep(1200);
    const shot = await send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(outPng, Buffer.from(shot.data, "base64"));
    console.log("WROTE", outPng);
    try { ws.close(); } catch (e) {}
  } finally {
    try { if (ws) ws.close(); } catch (e) {}
    try { chrome.kill(); } catch (e) {}
  }
  process.exit(0);
})().catch((e) => { console.error("ERR", e.stack || e.message); process.exit(1); });
