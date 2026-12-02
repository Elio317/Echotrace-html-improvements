// 快速判断单文件 HTML 是否卡在加载：CDP 导航后采样 readyState，4s 无响应记为 EVAL_TIMEOUT
const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");
const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const file = process.argv[2];
  const port = 9800 + Math.floor(Math.random() * 150);
  const profile = path.join(__dirname, "..", "logs", "lt_" + port);
  fs.mkdirSync(profile, { recursive: true });
  const rel = file.replace(/\\/g, "/").replace(/^\//, "");
  const parts = rel.split("/");
  const url = "file:///" + parts.map((s, i) => (i === 0 ? s : encodeURIComponent(s))).join("/");
  const chrome = spawn(CHROME, ["--headless=new", "--disable-gpu", "--no-first-run",
    `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--window-size=1400,1000", "about:blank"], { stdio: "ignore" });
  const out = { file: path.basename(file), sizeMB: +(fs.statSync(file).size / 1048576).toFixed(1) };
  try {
    let ver = null;
    for (let i = 0; i < 100; i++) { try { const r = await fetch(`http://127.0.0.1:${port}/json/version`); if (r.ok) { ver = await r.json(); break; } } catch (e) {} await sleep(100); }
    if (!ver) throw new Error("no devtools");
    const tgt = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" })).json();
    const ws = new WebSocket(tgt.webSocketDebuggerUrl);
    let id = 0; const pending = new Map();
    const sendRaw = (method, params = {}) => new Promise((res, rej) => { const mid = ++id; pending.set(mid, { res, rej }); ws.send(JSON.stringify({ id: mid, method, params })); });
    const send = (m, p) => Promise.race([sendRaw(m, p), new Promise((_, rej) => setTimeout(() => rej(new Error("send timeout: " + m)), 5000))]);
    ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); if (m.error) p.rej(new Error(JSON.stringify(m.error))); else p.res(m.result); } };
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    await send("Page.enable"); await send("Runtime.enable");
    const t0 = Date.now();
    const nav = await send("Page.navigate", { url });
    out.navError = nav && nav.errorText || "";
    const samples = [];
    for (let i = 0; i < 200; i++) {
      await sleep(100);
      const el = Date.now() - t0;
      try {
        const r = await send("Runtime.evaluate", { expression: "document.readyState + '|' + document.title + '|' + document.getElementsByTagName('*').length", returnByValue: true });
        samples.push(el + ":" + r.result.value);
        if (r.result.value.startsWith("complete")) break;
      } catch (e) { samples.push(el + ":EVAL_TIMEOUT"); }
      if (el > 20000) break;
    }
    out.totalMs = Date.now() - t0;
    out.samples = samples.filter((s, i) => i < 3 || i > samples.length - 3);
  } finally {
    try { chrome.kill(); } catch (e) {}
    await sleep(300);
    console.log(JSON.stringify(out));
    process.exit(0);
  }
}
main().catch((e) => { console.error("ERR", e.message); process.exit(1); });
