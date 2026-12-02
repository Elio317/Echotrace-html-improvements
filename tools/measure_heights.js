// 在无头 Chrome 里测量每条消息的真实渲染高度（构建期离线精算）
// 用法: node tools/measure_heights.js <单文件html> <输出json>
// 输出: {ok:true, heights:[int...], sum, total, ms}
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const htmlFile = process.argv[2];
const outFile = process.argv[3];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function toFileUrl(p) {
  const abs = path.resolve(p).replace(/\\/g, "/");
  const parts = abs.split("/");
  return "file:///" + [parts[0]].concat(parts.slice(1).map(encodeURIComponent)).join("/");
}

async function main() {
  if (!htmlFile || !fs.existsSync(htmlFile)) { console.error("usage: node measure_heights.js <html> <out.json>"); process.exit(2); }
  const port = 9900 + Math.floor(Math.random() * 90);
  const profile = path.join(__dirname, "..", "tmp", "measure" + Date.now());
  const chrome = spawn(CHROME, [
    "--headless=new", "--disable-gpu", "--remote-debugging-port=" + port,
    "--user-data-dir=" + profile, "--no-first-run", "--no-default-browser-check",
    "--disable-extensions", "--allow-file-access-from-files", "--window-size=1280,900",
    "about:blank",
  ], { stdio: "ignore" });
  let ws = null;
  try {
    let targets = null;
    for (let i = 0; i < 200; i++) {
      try {
        const r = await fetch("http://127.0.0.1:" + port + "/json/list");
        targets = await r.json();
        if (targets && targets.some((t) => t.type === "page")) break;
      } catch (e) { }
      await sleep(150);
    }
    if (!targets) throw new Error("chrome not ready");
    const page = targets.find((t) => t.type === "page");
    ws = new WebSocket(page.webSocketDebuggerUrl);
    let id = 0;
    const pending = new Map();
    const events = [];
    const send = (method, params = {}, timeoutMs = 20000) => new Promise((res, rej) => {
      const mid = ++id; pending.set(mid, { res, rej });
      ws.send(JSON.stringify({ id: mid, method, params }));
      setTimeout(() => { if (pending.has(mid)) { pending.delete(mid); rej(new Error("timeout " + method)); } }, timeoutMs);
    });
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) {
        const p = pending.get(m.id); pending.delete(m.id);
        if (m.error) p.rej(new Error(JSON.stringify(m.error))); else p.res(m.result);
      } else if (m.method) events.push(m);
    };
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    await send("Page.enable");
    await send("Runtime.enable");
    const t0 = Date.now();
    await send("Page.navigate", { url: toFileUrl(htmlFile) });
    for (let i = 0; i < 1800; i++) {
      if (events.some((e) => e.method === "Page.loadEventFired")) break;
      if (Date.now() - t0 > 180000) break;
      if (i % 5 === 0) {
        try {
          const rs = await send("Runtime.evaluate", { expression: "document.readyState", returnByValue: true });
          if (rs.result && rs.result.value === "complete") break;
        } catch (e) { }
      }
      await sleep(100);
    }
    await sleep(300);
    const loadMs = Date.now() - t0;

    const expr = `(async () => {
      const cont = document.getElementById('messages-container');
      const win = document.getElementById('v-window');
      const TOTAL = messagesData.length;
      const BATCH = 400;
      // 保留 .messages 的 max-height 与 overflow:auto，让滚动条占位与真实运行时一致（宽度影响换行）
      const padTop = parseFloat(getComputedStyle(cont).paddingTop) || 0;
      const heights = new Int32Array(TOTAL);
      let measured = 0;
      const t0 = performance.now();
      for (let s = 0; s < TOTAL; s += BATCH) {
        const end = Math.min(TOTAL, s + BATCH);
        const R = Math.min(TOTAL, end + 1);       // 多渲染一条，才能测出本批最后一条的块高
        win.innerHTML = windowHtml(s, R);
        // 强制同步布局，拿到正确的 offsetTop
        void win.offsetHeight;
        const items = [];
        const starts = [];
        let prev = null;
        for (const ch of win.children) {
          if (ch.classList && ch.classList.contains('message-item')) {
            const blockStart = (prev && prev.classList && prev.classList.contains('date-divider')) ? prev.offsetTop : ch.offsetTop;
            items.push(ch);
            starts.push(blockStart);
          }
          prev = ch;
        }
        const lim = Math.min(items.length - 1, end - s);  // 可计算的块高度个数上限（需要有后继块）
        for (let k = 0; k < lim; k++) {
          heights[s + k] = Math.max(0, Math.round(starts[k + 1] - starts[k]));
          measured++;
        }
        await new Promise(r => setTimeout(r, 0));
      }
      // 最后一条没有后继块：单独渲染尾部两条，用“最后一条内容底边 - 最后一块起点”得到块高
      win.innerHTML = windowHtml(Math.max(0, TOTAL - 2), TOTAL);
      void win.offsetHeight;
      const lastEl = win.querySelector('.message-item');
      if (lastEl) {
        const kids = Array.from(win.children);
        let lastStart = lastEl.offsetTop;
        const prev = lastEl.previousElementSibling;
        if (prev && prev.classList.contains('date-divider')) lastStart = prev.offsetTop;
        const cs = getComputedStyle(lastEl);
        const mb = parseFloat(cs.marginBottom) || 0;
        heights[TOTAL - 1] = Math.max(1, Math.round(lastEl.offsetTop + lastEl.getBoundingClientRect().height + mb - lastStart));
        measured++;
      }
      let sum = 0;
      for (let i = 0; i < TOTAL; i++) sum += heights[i];
      return JSON.stringify({ ok: true, heights: Array.from(heights), sum: sum, total: TOTAL,
        measured: measured, ms: Math.round(performance.now() - t0) });
    })()`;
    const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }, 600000);
    if (r.exceptionDetails) throw new Error("measure eval: " + JSON.stringify((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text));
    const data = JSON.parse(r.result.value);
    data.loadMs = loadMs;
    fs.writeFileSync(outFile, JSON.stringify(data), "utf-8");
    console.log(JSON.stringify({ ok: true, heights: data.heights.length, sum: data.sum, total: data.total, ms: data.ms, loadMs: loadMs }));
  } finally {
    try { if (ws) ws.close(); } catch (e) { }
    try { chrome.kill(); } catch (e) { }
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error("MEASURE ERROR:", e && e.stack || e); process.exit(1); });
