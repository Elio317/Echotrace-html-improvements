// 滚动稳定性测试：给交付的单文件 HTML 输入滚轮事件，记录 scrollTop / 窗口 / 锚点抖动
// 用法: node tools/wheel_test.js "<html路径>" [vw] [vh]
// 注意: 页面内用裸标识符访问 app.js 的顶层 let/const（不能通过 window.xxx 访问）
"use strict";
const { spawn } = require("child_process");
const http = require("http");
const fs = require("fs");

const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const file = process.argv[2];
const VW = parseInt(process.argv[3] || "1280", 10);
const VH = parseInt(process.argv[4] || "900", 10);
if (!file) { console.error("usage: node wheel_test.js <html> [vw] [vh]"); process.exit(2); }

function fileUrl(p) {
  const parts = p.replace(/\\/g, "/").split("/");
  const drive = parts[0].replace(/:$/, "");
  return "file:///" + drive + ":" + parts.slice(1).map(encodeURIComponent).join("/");
}
function cdpGet(port, path) {
  return new Promise((res, rej) => {
    const req = http.get({ host: "127.0.0.1", port, path }, (r) => {
      let b = ""; r.setEncoding("utf8"); r.on("data", (d) => (b += d)); r.on("end", () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } });
    });
    req.on("error", rej); req.setTimeout(5000, () => req.destroy(new Error("http timeout")));
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function withTimeout(p, ms, label) {
  return Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error("TIMEOUT " + label)), ms))]);
}

(async () => {
  const port = 9500 + Math.floor(Math.random() * 300);
  const chrome = spawn(CHROME, [
    "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    "--disable-extensions", "--user-data-dir=" + path.join(__dirname, "..", "tmp", "up_" + port),
    "--window-size=" + VW + "," + VH, "--remote-debugging-port=" + port, "about:blank",
  ], { stdio: ["ignore", "ignore", "ignore"] });
  const out = { file, viewport: [VW, VH], events: [], checks: {} };
  let ws = null;
  try {
    const deadline = Date.now() + 25000;
    let ver = null;
    while (Date.now() < deadline) {
      try { ver = await cdpGet(port, "/json/version"); break; } catch (e) { await sleep(200); }
    }
    if (!ver) throw new Error("chrome devtools not reachable");
    const pages = await cdpGet(port, "/json/list");
    const target = pages.find((t) => t.type === "page");
    if (!target) throw new Error("no page target");
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error("ws error")); });
    let id = 0; const pend = new Map();
    ws.onmessage = (ev) => {
      const j = JSON.parse(ev.data);
      if (j.id && pend.has(j.id)) { const p = pend.get(j.id); pend.delete(j.id); j.error ? p.rej(new Error(JSON.stringify(j.error))) : p.res(j.result); }
    };
    const send = (method, params) => new Promise((res, rej) => {
      const mid = ++id; pend.set(mid, { res, rej });
      try { ws.send(JSON.stringify({ id: mid, method, params: params || {} })); } catch (e) { rej(e); }
      setTimeout(() => { if (pend.has(mid)) { pend.delete(mid); rej(new Error("TIMEOUT " + method)); } }, 90000);
    });
    const evaluate = async (expr, timeoutMs) => {
      const r = await withTimeout(send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }), timeoutMs || 60000, "evaluate");
      if (r.exceptionDetails) throw new Error("JS exception: " + ((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || JSON.stringify(r.exceptionDetails)).slice(0, 800));
      return r.result.value;
    };
    await send("Page.enable"); await send("Runtime.enable");

    const url = fileUrl(file);
    console.log("NAV", url);
    const navStart = Date.now();
    await send("Page.navigate", { url });
    const t0 = Date.now();
    while (Date.now() - t0 < 180000) {
      const st = await evaluate("document.readyState", 20000).catch(() => "?");
      if (st === "complete") break;
      await sleep(300);
    }
    out.loadMs = Date.now() - navStart;
    await sleep(900);

    out.checks.layout = await evaluate(`(function(){
      const c=document.getElementById('messages-container');
      const cs=getComputedStyle(c);
      const body=document.body;
      return {
        scrollH: c.scrollHeight, clientH: c.clientHeight, clientW: c.clientWidth,
        scrollbarW: c.offsetWidth - c.clientWidth,
        bodyScrollH: body.scrollHeight, winH: window.innerHeight,
        docScrollable: document.documentElement.scrollHeight > window.innerHeight + 1,
        msgWidth: c.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight),
        vWinH: document.getElementById('v-window').offsetHeight,
        winStart, winEnd, total: TOTAL,
        offTotal: offsets ? offsets[TOTAL] : null,
        hasHeights: Array.isArray(HEIGHTS_DATA)
      };
    })()`, 30000);

    const anchorExpr = `(function(){
      const c=document.getElementById('messages-container');
      const cr=c.getBoundingClientRect();
      const mid=cr.top+c.clientHeight/2;
      const items=c.querySelectorAll('#v-window .message-item');
      let best=null, bd=1e9;
      for (const el of items){ const r=el.getBoundingClientRect(); const d=r.top+r.height/2-mid; if(Math.abs(d)<bd){bd=Math.abs(d);best=el;} }
      return best? {id:best.id, d:Math.round(bd)} : null;
    })()`;

    const rect = await evaluate(`(function(){const c=document.getElementById('messages-container');const r=c.getBoundingClientRect();return {x:Math.round(r.left+r.width/2), y:Math.round(r.top+r.height/2), top:r.top};})()`, 30000);
    out.mouseAt = rect;

    if (process.argv[5] === "noanchor") {
      await evaluate(`(function(){var st=document.createElement('style');st.id='noanchor-test';st.textContent='#messages-container{overflow-anchor:none!important;}';document.head.appendChild(st);return true;})()`, 30000);
      out.anchorDisabled = true;
    }
    await evaluate(`(function(){window.__wheelCount=0;document.getElementById('messages-container').addEventListener('wheel',function(){window.__wheelCount++;});return true;})()`, 30000);

    const step = async (label, dy, n, x, y) => {
      const rows = [];
      for (let k = 0; k < n; k++) {
        const before = await evaluate(`({st:document.getElementById('messages-container').scrollTop, ws:winStart, we:winEnd})`, 30000);
        await send("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: 0, deltaY: dy, pointerType: "mouse" });
        await sleep(140);
        const after = await evaluate(`({st:document.getElementById('messages-container').scrollTop, ws:winStart, we:winEnd, sh:document.getElementById('messages-container').scrollHeight, wc:window.__wheelCount, sb:stickBottom, sup:suppressScrollRebuild})`, 30000);
        const anchor = await evaluate(`(function(){
          const c=document.getElementById('messages-container');
          const cr=c.getBoundingClientRect();
          const items=document.querySelectorAll('#v-window .message-item');
          for (const el of items){ const r=el.getBoundingClientRect(); if (r.bottom>cr.top+1) return {id:el.id, top:Math.round(r.top*10)/10}; }
          return null;
        })()`, 30000);
        rows.push({ k, beforeSt: Math.round(before.st), afterSt: Math.round(after.st), jump: Math.round(after.st - before.st), ws: after.ws, we: after.we, sh: after.sh, wc: after.wc, sb: after.sb, sup: after.sup, winChanged: after.ws !== before.ws || after.we !== before.we, anchor });
      }
      out.events.push({ label, rows });
      return rows;
    };

    await step("top-down-20", 120, 20, rect.x, rect.y);
    await sleep(300);
    await step("up-10", -120, 10, rect.x, rect.y);
    await sleep(300);

    const fastRows = [];
    for (let k = 0; k < 8; k++) await send("Input.dispatchMouseEvent", { type: "mouseWheel", x: rect.x, y: rect.y, deltaX: 0, deltaY: 120, pointerType: "mouse" });
    for (let k = 0; k < 8; k++) { await sleep(120); const s = await evaluate(`({st:document.getElementById('messages-container').scrollTop, ws:winStart, we:winEnd, sh:document.getElementById('messages-container').scrollHeight})`, 30000); fastRows.push({ k, st: Math.round(s.st), ws: s.ws, we: s.we, sh: s.sh }); }
    out.events.push({ label: "fast-8", rows: fastRows });

    await evaluate(`(function(){const c=document.getElementById('messages-container'); c.scrollTop=Math.round(offsets[Math.floor(TOTAL*0.4)]); })()`, 30000);
    await sleep(500);
    const anchorRows = [];
    for (let k = 0; k < 12; k++) {
      const a0 = await evaluate(anchorExpr, 30000);
      await evaluate(`(function(){const c=document.getElementById('messages-container'); c.scrollTop += 260;})()`, 30000);
      await sleep(150);
      const a1 = await evaluate(anchorExpr, 30000);
      anchorRows.push({ k, a0, a1, sameId: a0 && a1 && a0.id === a1.id, dDelta: a0 && a1 ? a1.d - a0.d : null });
    }
    out.events.push({ label: "anchor-cross-boundary", rows: anchorRows });

    await evaluate(`document.getElementById('messages-container').scrollTop = 1e9`, 30000);
    await sleep(700);
    out.checks.bottom = await evaluate(`(function(){const c=document.getElementById('messages-container');return {st:c.scrollTop,sh:c.scrollHeight,ch:c.clientHeight,gap:c.scrollHeight-c.scrollTop-c.clientHeight, ws:winStart, we:winEnd};})()`, 30000);
    await evaluate(`document.getElementById('messages-container').scrollTop = 0`, 30000);
    await sleep(700);
    out.checks.top = await evaluate(`(function(){const c=document.getElementById('messages-container');return {st:c.scrollTop,sh:c.scrollHeight, ws:winStart, we:winEnd};})()`, 30000);

    out.checks.heightMismatch = await evaluate(`(function(){
      const c=document.getElementById('messages-container');
      const ws=winStart, we=winEnd;
      let sum=0; for(let i=ws;i<we;i++) sum+=HEIGHTS_DATA[i];
      const top=document.getElementById('v-top').offsetHeight, bot=document.getElementById('v-bottom').offsetHeight;
      const win=document.getElementById('v-window').offsetHeight;
      return {winStart:ws, winEnd:we, sumHeights:sum, domTotal:top+win+bot, top, win, bot, offTotal:offsets[TOTAL], sh:c.scrollHeight, errDomVsOff: top+win+bot - offsets[TOTAL], errWinVsSum: win-sum, padTop:getComputedStyle(c).paddingTop};
    })()`, 30000);

    console.log(JSON.stringify(out, null, 1));
    try { fs.writeFileSync(path.join(__dirname, "..", "logs", "wheel_test.json"), JSON.stringify(out, null, 1)); } catch (e) {}
    await sleep(100);
  } catch (e) {
    console.error("ERROR", (e && e.stack) || e);
    out.error = String((e && e.message) || e);
  } finally {
    try { if (ws) await ws.close(); } catch (e) {}
    try { chrome.kill(); } catch (e) {}
    await sleep(300);
    process.exit(0);
  }
})();
