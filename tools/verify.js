// 单文件聊天记录冒烟测试：无头 Chrome 加载 → 检查虚拟化/搜索/日期跳转/媒体内嵌/灯箱/主题/菜单 → 截图
// 用法: node tools/verify.js <html文件>
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

const CHROME = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const file = process.argv[2];
if (!file || !fs.existsSync(file)) { console.error("usage: node tools/verify.js <html>"); process.exit(2); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const logStep = (...a) => console.error("[step]", ...a);

function toFileUrl(p) {
  const abs = path.resolve(p).replace(/\\/g, "/");
  const parts = abs.split("/");
  return "file:///" + [parts[0]].concat(parts.slice(1).map(encodeURIComponent)).join("/");
}

async function main() {
  const out = { file: file, fileMB: Math.round(fs.statSync(file).size / 104857) / 10, checks: {} };
  const port = 9600 + Math.floor(Math.random() * 300);
  const profile = path.join(__dirname, "..", "tmp", "verify" + Date.now());
  const chrome = spawn(CHROME, [
    "--headless=new", "--disable-gpu", "--remote-debugging-port=" + port,
    "--user-data-dir=" + profile, "--no-first-run", "--no-default-browser-check",
    "--disable-extensions", "--allow-file-access-from-files", "about:blank",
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
    const events = [];
    const send = (method, params = {}) => new Promise((res, rej) => {
      const mid = ++id; pending.set(mid, { res, rej });
      ws.send(JSON.stringify({ id: mid, method, params }));
      setTimeout(() => { if (pending.has(mid)) { pending.delete(mid); rej(new Error("timeout " + method)); } }, 20000);
    });
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) {
        const p = pending.get(m.id); pending.delete(m.id);
        if (m.error) p.rej(new Error(JSON.stringify(m.error))); else p.res(m.result);
      } else if (m.method) events.push(m);
    };
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    await send("Page.enable"); await send("Runtime.enable"); await send("Log.enable");
    const t0 = Date.now();
    await send("Page.navigate", { url: toFileUrl(file) });
    for (let i = 0; i < 900; i++) {
      if (events.some((e) => e.method === "Page.loadEventFired")) break;
      if (Date.now() - t0 > 90000) break;
      if (i % 5 === 0) {
        try {
          const rs = await send("Runtime.evaluate", { expression: "document.readyState", returnByValue: true });
          if (rs.result && rs.result.value === "complete") break;
        } catch (e) {}
      }
      await sleep(100);
    }
    out.loadMs = Date.now() - t0;
    logStep("load", out.loadMs, "ms");
    await sleep(700);

    const ev = async (expr, awaitPromise = true) => {
      const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: awaitPromise });
      if (r.exceptionDetails) throw new Error("eval: " + JSON.stringify((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text));
      return r.result.value;
    };
    const evj = async (expr) => JSON.parse(await ev(expr));

    // 1) 基础渲染 + 内嵌媒体
    out.checks.basic = await evj(`(() => {
      const imgs = Array.from(document.querySelectorAll('img.message-media'));
      const auds = Array.from(document.querySelectorAll('audio.message-media'));
      return JSON.stringify({
        title: document.title,
        total: messagesData.length,
        items: document.querySelectorAll('.message-item').length,
        winStart, winEnd,
        topH: document.getElementById('v-top').style.height,
        bottomH: document.getElementById('v-bottom').style.height,
        dividers: document.querySelectorAll('.date-divider').length,
        imgs: imgs.length,
        imgsDecoded: imgs.filter(i => i.complete && i.naturalWidth > 0).length,
        imgsBroken: imgs.filter(i => i.complete && i.naturalWidth === 0).length,
        auds: auds.length,
        firstImgSrcPrefix: imgs.length ? imgs[0].getAttribute('src').slice(0, 5) : '',
        firstImgName: imgs.length ? imgs[0].getAttribute('data-name') : '',
        scrollH: container.scrollHeight,
        clientH: container.clientHeight,
        atBottom: Math.abs(container.scrollHeight - container.scrollTop - container.clientHeight) < 5,
        chunkCount: (typeof MEDIA_CHUNKS !== 'undefined') ? MEDIA_CHUNKS.length : -1,
        metaCount: Object.keys(MEDIA.meta).length
      });
    })()`);
    out.checks.functions = await evj(`JSON.stringify({
      jumpTo: typeof jumpTo, runSearch: typeof runSearch, renderWindow: typeof renderWindow,
      MEDIA: typeof MEDIA, resolveMediaHtml: typeof resolveMediaHtml, openLightbox: typeof openLightbox
    })`);

    // 2) 跳到第一条（窗口应变成 [0,400) 且滚动到顶）
    out.checks.jumpFirst = await evj(`(async () => {
      document.getElementById('jump-first').click();
      await new Promise(r => setTimeout(r, 500));
      const first = document.querySelector('.message-item');
      return JSON.stringify({scrollTop: Math.round(container.scrollTop), firstId: first ? first.id : null,
        items: document.querySelectorAll('.message-item').length, winStart, winEnd});
    })()`);

    // 2b) 跳到中间：验证精确行高下远距离跳转准确（目标消息必须被渲染且落在可视区内）
    out.checks.jumpMid = await evj(`(async () => {
      const idx = Math.floor(TOTAL / 2);
      jumpTo(idx, true);
      await new Promise(r => setTimeout(r, 800));
      const el = document.getElementById('msg-' + idx);
      const contRect = container.getBoundingClientRect();
      const elRect = el ? el.getBoundingClientRect() : null;
      return JSON.stringify({idx, found: !!el, inWindow: winStart <= idx && idx < winEnd,
        visible: !!elRect && elRect.top >= contRect.top - 2 && elRect.bottom <= contRect.bottom + 2,
        winStart, winEnd, scrollTop: Math.round(container.scrollTop),
        offBy: elRect ? Math.round(container.scrollTop + (elRect.top - contRect.top) - offsets[idx]) : null});
    })()`);

    // 3) 搜索：第一个匹配高亮 + 下一个匹配高亮
    out.checks.search = await evj(`(async () => {
      const i = document.getElementById('search-input');
      i.value = '的';
      i.dispatchEvent(new Event('input', {bubbles: true}));
      await new Promise(r => setTimeout(r, 900));
      return JSON.stringify({count: document.getElementById('search-count').textContent,
        highlighted: document.querySelectorAll('.search-highlight').length,
        prevDisabled: document.getElementById('search-prev').disabled});
    })()`);
    out.checks.searchNext = await evj(`(async () => {
      document.getElementById('search-next').click();
      await new Promise(r => setTimeout(r, 700));
      return JSON.stringify({count: document.getElementById('search-count').textContent,
        highlighted: document.querySelectorAll('.search-highlight').length,
        winStart, winEnd});
    })()`);

    // 4) 日期跳转
    out.checks.dateJump = await evj(`(async () => {
      const di = document.getElementById('date-input');
      const v = di.value;
      di.dispatchEvent(new Event('change', {bubbles: true}));
      await new Promise(r => setTimeout(r, 500));
      return JSON.stringify({value: v, btn: document.getElementById('date-picker-btn').textContent,
        winStart, winEnd, scrollTop: Math.round(container.scrollTop)});
    })()`);

    // 5) 跳到第一条媒体消息，检查内嵌媒体真正解码显示
    out.checks.mediaJump = await evj(`(async () => {
      const idx = messagesData.findIndex(m => m.isMedia);
      if (idx < 0) return JSON.stringify({idx: -1, reason: 'no media'});
      jumpTo(idx, false);
      await new Promise(r => setTimeout(r, 1200));
      const imgs = Array.from(document.querySelectorAll('img.message-media'));
      const auds = Array.from(document.querySelectorAll('audio.message-media'));
      return JSON.stringify({idx, imgs: imgs.length, decoded: imgs.filter(i => i.complete && i.naturalWidth > 0).length,
        broken: imgs.filter(i => i.complete && i.naturalWidth === 0).length,
        src0: imgs.length ? imgs[0].getAttribute('src').slice(0, 5) : '',
        name0: imgs.length ? imgs[0].getAttribute('data-name') : '',
        auds: auds.length, winStart, winEnd, scrollTop: Math.round(container.scrollTop)});
    })()`);
    out.checks.mediaDecodeWaitMs = await ev(`(async () => {
      const t = Date.now();
      while (Date.now() - t < 10000) {
        const imgs = Array.from(document.querySelectorAll('img.message-media'));
        if (imgs.length && imgs.some(i => i.complete && i.naturalWidth > 0)) return Date.now() - t;
        await new Promise(r => setTimeout(r, 100));
      }
      return -1;
    })()`);
    logStep("mediaJump", JSON.stringify(out.checks.mediaJump), "decodeWait", out.checks.mediaDecodeWaitMs);

    // 6) 灯箱：点开图片 → 显示 + 下载链接是 blob 且带下载名 → 关闭
    out.checks.lightbox = await evj(`(async () => {
      const img = document.querySelector('img.message-media');
      if (!img) return JSON.stringify({opened: false, reason: 'no img'});
      const srcBefore = img.getAttribute('src').slice(0, 5);
      img.click();
      await new Promise(r => setTimeout(r, 500));
      const lb = document.getElementById('lightbox');
      const d = document.getElementById('lightbox-download');
      const shown = lb.classList.contains('show');
      const href = d.getAttribute('href') || '';
      const lbImg = document.querySelector('#lightbox-media img');
      const decoded = !!(lbImg && lbImg.complete && lbImg.naturalWidth > 0);
      document.getElementById('lightbox-close').click();
      await new Promise(r => setTimeout(r, 200));
      return JSON.stringify({opened: shown, srcBefore, imgDecoded: decoded, hrefPrefix: href.slice(0, 5),
        downloadName: d.getAttribute('download'), closed: !document.getElementById('lightbox').classList.contains('show')});
    })()`);

    // 7) 语音（若该聊天有）：检查 audio src 是 blob、可加载、下载链接存在
    out.checks.voice = await evj(`(async () => {
      const idx = messagesData.findIndex(m => m.isMedia && m.content.indexOf('message-media voice') !== -1);
      if (idx < 0) return JSON.stringify({skip: true});
      jumpTo(idx, false);
      await new Promise(r => setTimeout(r, 800));
      const a = document.querySelector('audio.message-media');
      const link = document.querySelector('a.media-download');
      return JSON.stringify({idx, found: !!a, srcPrefix: a ? a.getAttribute('src').slice(0, 5) : '',
        hasDataName: a ? !!a.getAttribute('data-name') : false,
        downloadLink: !!link, dlPrefix: link ? link.getAttribute('href').slice(0, 5) : '',
        dlName: link ? link.getAttribute('download') : ''});
    })()`);

    // 7b) 文件消息：卡片渲染 + 文件名可复制 + 内嵌文件可下载（blob）
    out.checks.fileCard = await evj(`(async () => {
      const idx = messagesData.findIndex(m => !m.isMedia && String(m.content).indexOf('[文件]') === 0);
      if (idx < 0) return JSON.stringify({skip: true});
      jumpTo(idx, false);
      await new Promise(r => setTimeout(r, 900));
      const card = document.querySelector('.file-card');
      const nameEl = document.querySelector('.file-name');
      const copyBtn = document.querySelector('.file-copy');
      const dlBtn = document.querySelector('.file-dl');
      const key = dlBtn ? dlBtn.getAttribute('data-key') : '';
      let urlPrefix = '';
      try { urlPrefix = key ? (MEDIA.getUrl(key) || '').slice(0, 5) : ''; } catch (e) { urlPrefix = 'ERR'; }
      let copyOk = false;
      if (copyBtn) { try { copyBtn.click(); await new Promise(r => setTimeout(r, 150)); copyOk = copyBtn.textContent.indexOf('已复制') !== -1; } catch (e) {} }
      const meta = (typeof FILE_META !== 'undefined') ? FILE_META[idx] : null;
      // 抽取一个较小的已内嵌文件，验证 blob 实际字节数与 FILE_META 一致（顺带验证跨 8MB 分块拼接）
      let dlCheck = null;
      try {
        const all = Object.keys(FILE_META).map(k => FILE_META[k]).filter(x => x && x[2]);
        if (all.length) {
          const over = all.filter(x => x[1] > 8 * 1024 * 1024).sort((a, b) => a[1] - b[1])[0];
          const pick = over || all.slice().sort((a, b) => a[1] - b[1])[0];
          const u = MEDIA.getUrl(pick[2]);
          const buf = await (await fetch(u)).arrayBuffer();
          dlCheck = {key: pick[2], expect: pick[1], actual: buf.byteLength, ok: buf.byteLength === pick[1]};
        }
      } catch (e) { dlCheck = {error: String(e).slice(0, 120)}; }
      return JSON.stringify({idx, found: winStart <= idx && idx < winEnd, card: !!card, name: nameEl ? nameEl.textContent : '',
        meta: meta || null, copyBtn: !!copyBtn, copyOk, dlBtn: !!dlBtn, dlKey: key, dlUrlPrefix: urlPrefix,
        dlCheck, winStart, winEnd});
    })()`);
    logStep("fileCard", JSON.stringify(out.checks.fileCard));


    out.checks.theme = await evj(`(() => {
      const before = document.body.classList.contains('dark');
      document.getElementById('theme-toggle').click();
      const after = document.body.classList.contains('dark');
      document.getElementById('theme-toggle').click();
      return JSON.stringify({before, after, restored: document.body.classList.contains('dark') === before});
    })()`);
    out.checks.menu = await evj(`(() => {
      document.getElementById('info-menu-btn').click();
      const open = document.getElementById('info-menu').classList.contains('show');
      document.getElementById('info-menu-btn').click();
      return JSON.stringify({open, closed: !document.getElementById('info-menu').classList.contains('show')});
    })()`);
    out.checks.backBottom = await evj(`(async () => {
      document.getElementById('jump-first').click();
      await new Promise(r => setTimeout(r, 600));
      const btn = document.getElementById('scroll-to-bottom');
      const vis = getComputedStyle(btn).display !== 'none';
      btn.click();
      await new Promise(r => setTimeout(r, 700));
      const gap = Math.round(container.scrollHeight - container.scrollTop - container.clientHeight);
      return JSON.stringify({btnVisibleAfterJumpFirst: vis, gap, atBottom: gap < 5});
    })()`);
    out.checks.memory = await evj(`JSON.stringify({heapMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : -1,
      dom: document.getElementsByTagName('*').length})`);

    // 9) 首次媒体解码性能（重新渲染窗口后）
    out.checks.decodePerf = await evj(`(async () => {
      if (typeof MEDIA === 'undefined' || typeof MEDIA.decodedBytes !== 'function') return JSON.stringify({skip: true});
      const before = MEDIA.decodedBytes();
      jumpTo(0, false);
      await new Promise(r => setTimeout(r, 600));
      return JSON.stringify({decodedMB: Math.round(MEDIA.decodedBytes() / 104857) / 10, before: before});
    })()`);

    out.checks.errors = events.filter((e) => e.method === "Runtime.exceptionThrown").map((e) =>
      (e.params.exceptionDetails.exception && e.params.exceptionDetails.exception.description) || e.params.exceptionDetails.text);
    out.checks.consoleErrors = events.filter((e) => e.method === "Runtime.consoleAPICalled" && (e.params.type === "error" || e.params.type === "warning"))
      .map((e) => (e.params.args && e.params.args[0] && e.params.args[0].value) || e.params.type);
    out.checks.logErrors = events.filter((e) => e.method === "Log.entryAdded" && e.params.entry && e.params.entry.level === "error")
      .map((e) => e.params.entry.text).slice(0, 5);

    // 10) 截图（回到底部）
    await ev(`document.getElementById('jump-last').click(); true`, false);
    await sleep(1500);
    const shot = await send("Page.captureScreenshot", { format: "png" });
    const shotPath = path.join(__dirname, "..", "logs", path.basename(file, ".html").replace(/[^\w\u4e00-\u9fa5]+/g, "_") + ".png");
    fs.writeFileSync(shotPath, Buffer.from(shot.data, "base64"));
    out.screenshot = shotPath;
    try { ws.close(); } catch (e) {}
  } finally {
    try { if (ws) ws.close(); } catch (e) {}
    try { chrome.kill(); } catch (e) {}
    await sleep(500);
  }
  console.log(JSON.stringify(out, null, 1));
  process.exit(0);
}
main().catch((e) => { console.error("ERR", e.stack || e.message); process.exit(1); });
