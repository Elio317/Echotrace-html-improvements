// 巨型单文件加载极限测试：长时间采样 readyState/title/元素数/堆内存；检测渲染进程崩溃
const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const file = process.argv[2];
  const maxSec = +(process.argv[3] || 300);
  const port = 9500 + Math.floor(Math.random() * 400);
  const profile = path.join(__dirname, "..", "logs", "bt_" + port);
  fs.mkdirSync(profile, { recursive: true });
  const rel = file.replace(/\\/g, "/").replace(/^\//, "");
  const parts = rel.split("/");
  const url = "file:///" + parts.map((s, i) => (i === 0 ? s : encodeURIComponent(s))).join("/");
  const chrome = spawn(CHROME, ["--headless=new", "--disable-gpu", "--no-first-run",
    "--disable-dev-shm-usage",
    `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--window-size=1400,1000", "about:blank"], { stdio: "ignore" });
  const out = { file: path.basename(file), sizeMB: +(fs.statSync(file).size / 1048576).toFixed(1), samples: [], crash: false };
  try {
    let ver = null;
    for (let i = 0; i < 100; i++) { try { const r = await fetch(`http://127.0.0.1:${port}/json/version`); if (r.ok) { ver = await r.json(); break; } } catch (e) {} await sleep(100); }
    if (!ver) throw new Error("no devtools");
    const tgt = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" })).json();
    const ws = new WebSocket(tgt.webSocketDebuggerUrl);
    let id = 0; const pending = new Map();
    const send = (method, params = {}) => new Promise((res, rej) => {
      const mid = ++id; pending.set(mid, { res, rej }); ws.send(JSON.stringify({ id: mid, method, params }));
    });
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); if (m.error) p.rej(new Error(JSON.stringify(m.error))); else p.res(m.result); }
      if (m.method === "Inspector.targetCrashed") { out.crash = true; }
    };
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    await send("Page.enable");
    await send("Runtime.enable");
    await send("Inspector.enable");
    const t0 = Date.now();
    await send("Page.navigate", { url });
    let last = "";
    while (Date.now() - t0 < maxSec * 1000) {
      await sleep(2000);
      const el = Date.now() - t0;
      try {
        const r = await Promise.race([
          send("Runtime.evaluate", {
            expression: "document.readyState+'|'+document.title+'|'+document.getElementsByTagName('*').length+'|'+(performance.memory?Math.round(performance.memory.usedJSHeapSize/1048576):-1)",
            returnByValue: true,
          }),
          new Promise((_, rej) => setTimeout(() => rej(new Error("eval-timeout")), 15000)),
        ]);
        const v = r.result && r.result.value;
        out.samples.push(Math.round(el / 1000) + "s:" + v);
        if (v && v.startsWith("complete") && out.samples.length > 3) { last = "COMPLETE"; break; }
      } catch (e) {
        out.samples.push(Math.round(el / 1000) + "s:EVAL-ERR " + String(e.message).slice(0, 120));
        if (String(e.message).indexOf("Cannot find context") >= 0 || String(e.message).indexOf("Inspected target navigated or closed") >= 0) { out.crash = true; break; }
      }
    }
    out.result = last || "TIMEOUT";
    out.totalMs = Date.now() - t0;
  } finally {
    try { chrome.kill(); } catch (e) {}
    await sleep(300);
    console.log(JSON.stringify(out, null, 1));
    process.exit(0);
  }
}
main().catch((e) => { console.error("ERR", e.message); process.exit(1); });
