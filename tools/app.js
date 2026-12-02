    // ===================== 内嵌媒体：按需解码 =====================
    // MEDIA_CHUNKS / MEDIA_CHUNK_LENS / MEDIA_META / MEDIA_CHUNK_BYTES 由构建脚本生成于前面的 <script> 中。
    // MEDIA_META: { "media/images/xxx.jpg": [offset, length, mime, 下载文件名], ... }
    const MEDIA = (function () {
      const meta = (typeof MEDIA_META !== "undefined" && MEDIA_META) ? MEDIA_META : {};
      const chunks = (typeof MEDIA_CHUNKS !== "undefined" && MEDIA_CHUNKS) ? MEDIA_CHUNKS : [];
      const starts = (typeof MEDIA_CHUNK_STARTS !== "undefined" && MEDIA_CHUNK_STARTS) ? MEDIA_CHUNK_STARTS : [0];
      const decoded = new Array(chunks.length);
      const urls = {};
      let decodedBytes = 0;

      function getChunk(i) {
        let u = decoded[i];
        if (u) return u;
        const b = atob(chunks[i]);
        u = new Uint8Array(b.length);
        for (let j = 0; j < b.length; j++) u[j] = b.charCodeAt(j);
        chunks[i] = null; // 允许回收 base64 字符串
        decoded[i] = u;
        decodedBytes += u.length;
        return u;
      }

      // 按绝对偏移找到分块下标（分块长度不一定等于固定值）
      function chunkAt(off) {
        let lo = 0, hi = starts.length - 1, ans = 0;
        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          if (starts[mid] <= off) { ans = mid; lo = mid + 1; }
          else hi = mid - 1;
        }
        return ans;
      }

      function getUrl(p) {
        const m = meta[p];
        if (!m) return null;
        let url = urls[p];
        if (url) return url;
        const off = m[0], len = m[1], type = m[2];
        const c0 = chunkAt(off);
        const c1 = chunkAt(off + len - 1);
        let blob;
        if (c0 === c1) {
          const u = getChunk(c0);
          const lo = off - starts[c0];
          blob = new Blob([u.subarray(lo, lo + len)], { type: type });
        } else {
          const parts = [];
          let o = off, remain = len;
          while (remain > 0) {
            const ci = chunkAt(o);
            const u = getChunk(ci);
            const lo = o - starts[ci];
            const take = Math.min(remain, u.length - lo);
            if (take <= 0) break;
            parts.push(u.subarray(lo, lo + take));
            o += take;
            remain -= take;
          }
          blob = new Blob(parts, { type: type });
        }
        url = URL.createObjectURL(blob);
        urls[p] = url;
        return url;
      }

      return { getUrl: getUrl, meta: meta, decodedBytes: function () { return decodedBytes; } };
    })();

    function mediaName(p) {
      const m = MEDIA.meta[p];
      if (m && m[3]) return m[3];
      return String(p).split("/").pop();
    }

    // ===================== 文件消息 =====================
    // FILE_META: { "<消息下标>": [文件名, 字节数, 内嵌key或null] }（由构建脚本生成）
    function isFileMsg(msg) {
      return !msg.isMedia && String(msg.content || "").indexOf("[文件]") === 0;
    }

    function escapeHtml(s) {
      return String(s == null ? "" : s)
        .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
    }

    function unescapeHtml(s) {
      return String(s == null ? "" : s)
        .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
    }

    function fmtBytes(n) {
      if (!n) return "";
      const u = ["B", "KB", "MB", "GB", "TB"];
      let i = 0, v = n;
      while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
      return (i === 0 ? Math.round(v) : v.toFixed(v >= 100 ? 0 : 1)) + " " + u[i];
    }

    function fileCardHtml(idx, name) {
      const meta = (typeof FILE_META !== "undefined" && FILE_META) ? FILE_META[idx] : null;
      const fname = meta ? meta[0] : name;
      const size = meta ? meta[1] : 0;
      const key = meta ? meta[2] : null;
      const esc = escapeHtml(fname);
      let sub;
      if (key) sub = fmtBytes(size) + " · 已内嵌，可下载";
      else if (meta && meta[1]) sub = fmtBytes(size) + " · 文件较大，未内嵌";
      else sub = "未在 file 文件夹中找到原文件";
      let h = '<div class="file-card">'
        + '<span class="file-icon">📄</span>'
        + '<div class="file-meta"><div class="file-name" title="' + esc + '">' + esc + "</div>"
        + '<div class="file-sub">' + sub + "</div></div>"
        + '<div class="file-actions">'
        + '<button class="file-btn file-copy" data-fname="' + esc + '">复制文件名</button>';
      if (key) {
        h += '<button class="file-btn file-dl" data-key="' + escapeHtml(key) + '" data-fname="' + esc + '">下载</button>';
      }
      h += "</div></div>";
      return h;
    }

    function fallbackCopy(t) {
      try {
        const ta = document.createElement("textarea");
        ta.value = t;
        ta.style.position = "fixed";
        ta.style.top = "-1000px";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        document.execCommand("copy");
        ta.parentNode.removeChild(ta);
      } catch (e) { /* ignore */ }
    }

    function copyText(t) {
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(t).catch(function () { fallbackCopy(t); });
          return;
        }
      } catch (e) { /* ignore */ }
      fallbackCopy(t);
    }

    function downloadFile(key, name) {
      if (!key) return;
      const u = MEDIA.getUrl(key);
      if (!u) return;
      const a = document.createElement("a");
      a.href = u;
      a.download = name || "download";
      document.body.appendChild(a);
      a.click();
      setTimeout(function () { try { document.body.removeChild(a); } catch (e) {} }, 1000);
    }

    // 把 content 里的 media/... 相对路径换成 blob 地址；同时记录原始文件名用于下载
    const MEDIA_ATTR_RE = /<(img|audio)\b([^>]*?)src="(media\/(?:images|emojis|voices)\/[^"]+)"([^>]*?)>/g;
    function resolveMediaHtml(html) {
      return html.replace(MEDIA_ATTR_RE, function (all, tag, pre, p, post) {
        const url = MEDIA.getUrl(p);
        if (!url) return all;
        const nm = mediaName(p).replace(/&/g, "&amp;").replace(/"/g, "&quot;");
        let sizeAttr = "";
        if (tag === "img") {
          // 写入真实展示宽高：图片懒加载完成前就占好位置，滚动时不会因行高变化而跳动
          const info = MEDIA.meta[p];
          if (info && info[4] > 0 && info[5] > 0) {
            sizeAttr = ' width="' + info[4] + '" height="' + info[5] + '"';
          }
        }
        return "<" + tag + pre + 'src="' + url + '"' + post + ' data-name="' + nm + '"' + sizeAttr + ">";
      });
    }

    // ===================== 工具函数 =====================
    function stripHtml(html) {
      return String(html == null ? "" : html)
        .replace(/<[^>]*>/g, " ")
        .replace(/&nbsp;/g, " ")
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'");
    }

    function base64ToBlobUrl(b64) {
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      let type = "image/jpeg";
      if (b64.indexOf("iVBOR") === 0) type = "image/png";
      else if (b64.indexOf("R0lGOD") === 0) type = "image/gif";
      else if (b64.indexOf("UklGR") === 0) type = "image/webp";
      return URL.createObjectURL(new Blob([bytes], { type: type }));
    }

    // 头像只解码一次，所有消息共用同一个 blob 地址
    const avatarUrls = {};
    Object.keys(avatarIndex || {}).forEach(function (key) {
      try { avatarUrls[key] = base64ToBlobUrl(avatarIndex[key].base64); }
      catch (e) { avatarUrls[key] = null; }
    });

    // 预生成纯文本索引，用于快速搜索
    const searchText = messagesData.map(function (m) {
      return (m.senderName + " " + m.date + " " + m.time + " " + stripHtml(m.content)).toLowerCase();
    });

    const container = document.getElementById("messages-container");
    const vTop = document.getElementById("v-top");
    const vWindow = document.getElementById("v-window");
    const vBottom = document.getElementById("v-bottom");
    const TOTAL = messagesData.length;
    const TIME_GAP_SECONDS = 300;
    const WINDOW = 400; // 每次只渲染 400 条，避免巨大 DOM 导致卡顿

    // ===================== 分隔符状态（全局一次性计算） =====================
    // 原实现按“窗口起始位置”重新推导要不要显示日期/时间，导致同一条消息在不同滚动位置
    // 显示状态不同（高度随之变化，滚动条会抖）。这里从第 0 条开始全局算一次，保证像素级稳定。
    const showDateArr = new Uint8Array(TOTAL);
    const showTimeArr = new Uint8Array(TOTAL);
    (function computeDividers() {
      let lastDate = null, lastTs = null;
      for (let i = 0; i < TOTAL; i++) {
        const msg = messagesData[i];
        const sd = msg.date !== lastDate;
        const st = !sd && (lastTs === null || (msg.timestamp - lastTs) >= TIME_GAP_SECONDS);
        if (sd) { showDateArr[i] = 1; lastDate = msg.date; lastTs = msg.timestamp; }
        else if (st) { showTimeArr[i] = 1; lastTs = msg.timestamp; }
      }
    })();

    // ===================== 高度估算（用于撑出完整滚动条）=====================
    function estimateMsgHeight(msg, showDate, showTime) {
      let h = 0;
      if (showDate || showTime) h += 72;
      if (msg.isMedia) {
        const c = msg.content;
        if (c.indexOf("message-media image") !== -1) h += 200;
        else if (c.indexOf("message-media emoji") !== -1) h += 140;
        else if (c.indexOf("message-media voice") !== -1) h += 52;
        else h += 80;
      } else if (isFileMsg(msg)) {
        h += 76;
      } else {
        const len = msg.content ? msg.content.length : 0;
        const newlines = (msg.content.match(/\n/g) || []).length;
        const lines = Math.max(1, Math.ceil(len / 40) + newlines);
        h += 44 + lines * 24;
      }
      return h;
    }

    // offsets[i] = 前 i 条消息（含分隔符）的总高度
    // 优先使用构建期离线测量的精确行高（HEIGHTS_DATA），没有时回退估算
    const offsets = new Float64Array(TOTAL + 1);
    let totalHeight = 0;
    (function buildOffsets() {
      if (typeof HEIGHTS_DATA !== "undefined" && HEIGHTS_DATA && HEIGHTS_DATA.length === TOTAL) {
        for (let i = 0; i < TOTAL; i++) {
          offsets[i] = totalHeight;
          totalHeight += HEIGHTS_DATA[i];
        }
        offsets[TOTAL] = totalHeight;
        return;
      }
      for (let i = 0; i < TOTAL; i++) {
        offsets[i] = totalHeight;
        totalHeight += estimateMsgHeight(messagesData[i], showDateArr[i] === 1, showTimeArr[i] === 1);
      }
      offsets[TOTAL] = totalHeight;
    })();

    function findIndexByOffset(target) {
      let lo = 0, hi = TOTAL, ans = 0;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (offsets[mid] <= target) { ans = mid; lo = mid + 1; }
        else hi = mid - 1;
      }
      return Math.max(0, Math.min(TOTAL - 1, ans));
    }

    // ===================== 渲染窗口 =====================
    function buildMessageHtml(msg, idx, showDate, showTime) {
      let h = "";
      if (showDate) h += '<div class="date-divider" data-ts="' + msg.timestamp + '">' + msg.date + '</div>';
      else if (showTime) h += '<div class="date-divider" data-ts="' + msg.timestamp + '">' + msg.time + '</div>';
      const url = avatarUrls[msg.avatarKey];
      const avatarHtml = url
        ? '<div class="avatar"><img loading="lazy" src="' + url + '" alt=""/></div>'
        : '<div class="avatar placeholder"></div>';
      const bubbleClass = (msg.isMedia || isFileMsg(msg)) ? "message-bubble media" : "message-bubble";
      let content = msg.content;
      if (isFileMsg(msg)) {
        content = fileCardHtml(idx, unescapeHtml(content.replace(/^\[文件\]\s*/, "")));
      } else if (msg.isMedia) {
        content = content.replace(/<img /g, '<img loading="lazy" ');
        content = resolveMediaHtml(content);
        const am = content.match(/<audio[^>]*src="([^"]*)"[^>]*data-name="([^"]*)"/);
        if (am) content += '<a class="media-download" href="' + am[1] + '" download="' + am[2] + '" title="下载语音">⬇ 下载</a>';
      }
      return h + '<div class="message-item ' + (msg.isSend ? "sent" : "received") + '" id="msg-' + idx + '" data-time="' + (msg.timeTooltip || msg.time) + '">'
        + '<div class="message-row">' + avatarHtml + '<div class="' + bubbleClass + '"><div class="content">' + content + '</div></div></div></div>';
    }

    let winStart = 0, winEnd = 0;
    let highlightIdx = -1; // 当前搜索高亮消息的下标，窗口重建后自动恢复

    function windowHtml(start, end) {
      let html = "";
      for (let i = start; i < end; i++) {
        html += buildMessageHtml(messagesData[i], i, showDateArr[i] === 1, showTimeArr[i] === 1);
      }
      return html;
    }

    function buildWindow(start, end) {
      vWindow.innerHTML = windowHtml(start, end);
    }

    function renderWindow(center) {
      const start = Math.max(0, Math.min(TOTAL - 1, center - Math.floor(WINDOW / 2)));
      const end = Math.min(TOTAL, start + WINDOW);
      buildWindow(start, end);
      winStart = start;
      winEnd = end;
      vTop.style.height = offsets[start] + "px";
      vBottom.style.height = (totalHeight - offsets[end]) + "px";
      // 重建窗口后恢复搜索高亮（此前可能把带高亮的 DOM 一起换掉）
      if (highlightIdx >= start && highlightIdx < end) {
        const hl = document.getElementById("msg-" + highlightIdx);
        if (hl) hl.classList.add("search-highlight");
      }
    }

    // ===================== 滚动 =====================
    let scrollRaf = null;
    let suppressScrollRebuild = false; // 程序化跳转后短时间内不按滚动位置重建窗口，避免把跳转目标挪走
    let suppressTimer = null;
    let stickBottom = false;           // 是否贴底（回到底部/打开时），窗口重建后重新贴底
    let jumpSeq = 0;

    function maxScrollTop() {
      return Math.max(0, container.scrollHeight - container.clientHeight);
    }
    function snapBottom() {
      container.scrollTop = container.scrollHeight;
    }
    function isAtBottom() {
      return container.scrollHeight - container.scrollTop - container.clientHeight < 4;
    }
    function setSuppress(ms) {
      suppressScrollRebuild = true;
      clearTimeout(suppressTimer);
      suppressTimer = setTimeout(function () { suppressScrollRebuild = false; }, ms || 350);
    }
    // 用户主动滚动（滚轮/拖动/键盘/触摸）时解除贴底，避免把用户往回拉
    ["wheel", "touchmove", "mousedown", "keydown"].forEach(function (evt) {
      container.addEventListener(evt, function () {
        stickBottom = false;
        suppressScrollRebuild = false;
        clearTimeout(suppressTimer);
      }, { passive: true });
    });

    // 可视区顶部第一条消息（含其当前屏幕位置），用于窗口重建后校正 scrollTop，避免内容视觉跳动
    function visualAnchor() {
      const items = vWindow.children;
      const topEdge = container.getBoundingClientRect().top;
      for (let i = 0; i < items.length; i++) {
        const el = items[i];
        if (!el.classList.contains("message-item")) continue;
        const r = el.getBoundingClientRect();
        if (r.bottom > topEdge + 1) return { id: el.id, top: r.top };
      }
      return null;
    }

    function onScroll() {
      if (scrollRaf) return;
      scrollRaf = requestAnimationFrame(function () {
        scrollRaf = null;
        if (suppressScrollRebuild) {
          updateScrollButton();
          return;
        }
        const wasAtBottom = isAtBottom();
        const center = findIndexByOffset(container.scrollTop + container.clientHeight / 2);
        const newStart = Math.max(0, Math.min(TOTAL - 1, center - (WINDOW >> 1)));
        const newEnd = Math.min(TOTAL, newStart + WINDOW);
        // 只有窗口范围真的要变时才重建 DOM；否则在顶部附近滚动会反复重建，导致搜索高亮被清掉、性能变差
        if (newStart !== winStart || newEnd !== winEnd) {
          // 重建前后用“可视区顶部第一条消息”做锚点校正：行高数据与真实渲染的微小差异
          // 会在窗口切换时造成几十像素的视觉跳动，这里把 scrollTop 补回去
          const anchor = stickBottom ? null : visualAnchor();
          renderWindow(center);
          if (anchor) {
            const el = document.getElementById(anchor.id);
            if (el) {
              const delta = el.getBoundingClientRect().top - anchor.top;
              if (delta) container.scrollTop += delta;
            }
          }
          // 只有“回到底部/打开时”才保持贴底；用户滚到附近但不在底部时不再强行拉回
          if (stickBottom) snapBottom();
        }
        updateScrollButton();
      });
    }
    container.addEventListener("scroll", onScroll);

    function scrollToBottom() {
      stickBottom = true;
      snapBottom();
      updateScrollButton();
      requestAnimationFrame(function () {
        if (!stickBottom) return;
        snapBottom();
        updateScrollButton();
      });
    }
    function updateScrollButton() {
      const button = document.getElementById("scroll-to-bottom");
      if (!button) return;
      const nearBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 120;
      button.style.display = nearBottom ? "none" : "flex";
    }
    document.getElementById("scroll-to-bottom").addEventListener("click", scrollToBottom);

    // ===================== 点击时间显示详细日期 =====================
    const timeTip = document.getElementById("time-tip");
    function formatFullTime(ts) {
      const d = new Date(ts * 1000);
      const WEEK = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"];
      const hh = String(d.getHours()).padStart(2, "0");
      const mm = String(d.getMinutes()).padStart(2, "0");
      return d.getFullYear() + "年" + (d.getMonth() + 1) + "月" + d.getDate() + "日 " + WEEK[d.getDay()] + " " + hh + ":" + mm;
    }
    function hideTimeTip() {
      if (timeTip) timeTip.style.display = "none";
    }
    function showTimeTip(ts, anchor) {
      if (!timeTip) return;
      const rect = anchor.getBoundingClientRect();
      timeTip.textContent = formatFullTime(ts);
      timeTip.style.left = (rect.left + rect.width / 2) + "px";
      timeTip.style.top = (rect.top - 8) + "px";
      timeTip.style.display = "block";
    }
    document.addEventListener("click", function (e) {
      if (timeTip && timeTip.contains(e.target)) return;
      const divider = e.target && e.target.closest ? e.target.closest(".date-divider") : null;
      if (divider) {
        const ts = parseInt(divider.getAttribute("data-ts"), 10);
        if (!isNaN(ts)) showTimeTip(ts, divider);
        return;
      }
      hideTimeTip();
    });
    container.addEventListener("scroll", hideTimeTip);

    // ===================== 媒体灯箱：点开查看 + 下载 =====================
    const lightbox = document.getElementById("lightbox");
    const lightboxMedia = document.getElementById("lightbox-media");
    const lightboxDownload = document.getElementById("lightbox-download");
    const lightboxClose = document.getElementById("lightbox-close");
    const lightboxToggle = document.getElementById("lightbox-toggle");
    function toggleZoom() {
      const media = lightboxMedia.querySelector("img, video");
      if (!media) return;
      const isFull = media.classList.contains("full");
      media.classList.toggle("full", !isFull);
      media.classList.toggle("fit", isFull);
      if (lightboxToggle) lightboxToggle.textContent = isFull ? "原始尺寸" : "适应屏幕";
    }
    function openLightbox(src, tag, name) {
      if (!lightbox) return;
      lightboxMedia.innerHTML = "";
      let el;
      if (tag === "audio") {
        el = document.createElement("audio");
        el.controls = true;
        el.autoplay = true;
      } else if (tag === "video") {
        el = document.createElement("video");
        el.controls = true;
        el.autoplay = true;
      } else {
        el = document.createElement("img");
        el.alt = "";
        el.className = "full";
      }
      el.src = src;
      lightboxMedia.appendChild(el);
      if (el.tagName.toLowerCase() === "img" || el.tagName.toLowerCase() === "video") {
        el.addEventListener("click", toggleZoom);
      }
      if (lightboxToggle) lightboxToggle.textContent = "适应屏幕";
      if (lightboxDownload) {
        lightboxDownload.setAttribute("href", src);
        lightboxDownload.setAttribute("download", name || "media");
      }
      lightbox.classList.add("show");
    }
    function closeLightbox() {
      if (!lightbox) return;
      lightbox.classList.remove("show");
      lightboxMedia.innerHTML = "";
      if (lightboxDownload) lightboxDownload.removeAttribute("href");
    }
    if (lightbox) {
      lightboxClose.addEventListener("click", closeLightbox);
      if (lightboxToggle) lightboxToggle.addEventListener("click", toggleZoom);
      lightbox.addEventListener("click", function (e) {
        if (e.target === lightbox) closeLightbox();
      });
      document.addEventListener("keydown", function (e) {
        if (e.key === "Escape") closeLightbox();
      });
    }
    container.addEventListener("click", function (e) {
      const target = e.target;
      if (target && target.closest) {
        const copyBtn = target.closest(".file-copy");
        if (copyBtn) {
          copyText(copyBtn.getAttribute("data-fname") || "");
          copyBtn.textContent = "已复制 ✓";
          setTimeout(function () { copyBtn.textContent = "复制文件名"; }, 1200);
          return;
        }
        const dlBtn = target.closest(".file-dl");
        if (dlBtn) {
          downloadFile(dlBtn.getAttribute("data-key"), dlBtn.getAttribute("data-fname") || "");
          return;
        }
      }
      const media = e.target && e.target.closest ? e.target.closest(".message-media") : null;
      if (!media) return;
      if (media.tagName.toLowerCase() === "audio") return; // 语音用消息内下载链接
      const src = media.getAttribute("src");
      if (src) openLightbox(src, media.tagName.toLowerCase(), media.getAttribute("data-name") || "");
    });

    // ===================== 定位跳转 =====================
    // 跳转后按目标元素的真实位置迭代锚定（最多 4 次），期间抑制 onScroll 重建，避免目标被滚动事件重算挪走
    function jumpTo(index, center) {
      if (!TOTAL) return;
      index = Math.max(0, Math.min(TOTAL - 1, index));
      const mySeq = ++jumpSeq;
      stickBottom = false;
      setSuppress(400);
      if (index < winStart || index >= winEnd) {
        renderWindow(index);
      }
      const ratio = center ? 0.35 : 0.05;
      const desired = container.clientHeight * ratio;
      container.scrollTop = Math.max(0, Math.min(offsets[index] - desired, maxScrollTop()));
      let tries = 0;
      function finish() {
        if (index >= TOTAL - 1) {
          stickBottom = true;
          snapBottom();
        }
        updateScrollButton();
        setSuppress(120);
      }
      function step() {
        if (mySeq !== jumpSeq) return; // 已有更新的跳转，放弃本次
        const el = document.getElementById("msg-" + index);
        if (!el || tries >= 4) return finish();
        tries++;
        const elRect = el.getBoundingClientRect();
        const contRect = container.getBoundingClientRect();
        const delta = (elRect.top - contRect.top) - desired;
        if (Math.abs(delta) <= 1) return finish();
        const target = Math.max(0, Math.min(container.scrollTop + delta, maxScrollTop()));
        if (Math.abs(target - container.scrollTop) < 1) return finish(); // 已贴到顶部/底部边界
        container.scrollTop = target;
        requestAnimationFrame(step);
      }
      requestAnimationFrame(step);
    }

    // ===================== 搜索 =====================
    const searchInput = document.getElementById("search-input");
    const searchCount = document.getElementById("search-count");
    const searchPrev = document.getElementById("search-prev");
    const searchNext = document.getElementById("search-next");
    let matches = [];
    let matchPos = 0;
    let currentHighlight = null;
    let searchTimer = null;

    function clearHighlight() {
      highlightIdx = -1;
      if (currentHighlight) {
        currentHighlight.classList.remove("search-highlight");
        currentHighlight = null;
      }
    }
    function gotoMatch(pos) {
      if (!matches.length) return;
      matchPos = ((pos % matches.length) + matches.length) % matches.length;
      const idx = matches[matchPos];
      searchCount.textContent = (matchPos + 1) + " / " + matches.length.toLocaleString();
      highlightIdx = idx;
      jumpTo(idx, true);
      requestAnimationFrame(function () {
        const el = document.getElementById("msg-" + idx);
        if (el) {
          if (currentHighlight && currentHighlight !== el) currentHighlight.classList.remove("search-highlight");
          el.classList.add("search-highlight");
          currentHighlight = el;
        }
      });
    }
    function runSearch() {
      const q = searchInput.value.trim().toLowerCase();
      matches = [];
      matchPos = 0;
      clearHighlight();
      if (!q) {
        searchCount.textContent = "";
        searchPrev.disabled = true;
        searchNext.disabled = true;
        return;
      }
      for (let i = 0; i < TOTAL; i++) {
        if (searchText[i].indexOf(q) !== -1) matches.push(i);
      }
      if (matches.length) {
        searchPrev.disabled = false;
        searchNext.disabled = false;
        gotoMatch(0);
      } else {
        searchCount.textContent = "无结果";
        searchPrev.disabled = true;
        searchNext.disabled = true;
      }
    }
    searchInput.addEventListener("input", function () {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(runSearch, 250);
    });
    searchInput.addEventListener("keydown", function (e) {
      if (e.key === "Enter") {
        e.preventDefault();
        clearTimeout(searchTimer);
        if (!matches.length) runSearch();
        else if (e.shiftKey) gotoMatch(matchPos - 1); else gotoMatch(matchPos + 1);
      } else if (e.key === "Escape") {
        searchInput.value = "";
        runSearch();
      }
    });
    searchPrev.addEventListener("click", function () { gotoMatch(matchPos - 1); });
    searchNext.addEventListener("click", function () { gotoMatch(matchPos + 1); });

    // ===================== 日期跳转 =====================
    const dateInput = document.getElementById("date-input");
    const datePickerBtn = document.getElementById("date-picker-btn");
    const jumpFirst = document.getElementById("jump-first");
    const jumpLast = document.getElementById("jump-last");
    function formatDateCN(dateStr) {
      const p = String(dateStr).split("-");
      if (p.length !== 3) return dateStr;
      return parseInt(p[0], 10) + "年" + parseInt(p[1], 10) + "月" + parseInt(p[2], 10) + "日";
    }
    (function initDateInput() {
      if (!dateInput) return;
      dateInput.min = messagesData[0].date;
      dateInput.max = messagesData[TOTAL - 1].date;
      dateInput.value = messagesData[TOTAL - 1].date;
      if (datePickerBtn) datePickerBtn.textContent = "📅 " + formatDateCN(messagesData[TOTAL - 1].date);
    })();
    function findDateIndex(target) {
      let lo = 0, hi = TOTAL - 1, ans = 0;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (messagesData[mid].date < target) lo = mid + 1;
        else { ans = mid; hi = mid - 1; }
      }
      return ans;
    }
    function jumpToDate() {
      if (!dateInput || !dateInput.value) return;
      if (datePickerBtn) datePickerBtn.textContent = "📅 " + formatDateCN(dateInput.value);
      jumpTo(findDateIndex(dateInput.value), true);
    }
    if (dateInput) dateInput.addEventListener("change", jumpToDate);
    if (datePickerBtn) {
      datePickerBtn.addEventListener("click", function () {
        if (dateInput && typeof dateInput.showPicker === "function") {
          try { dateInput.showPicker(); } catch (e) {}
        } else if (dateInput) {
          dateInput.style.cssText = "position: static; opacity: 1; width: auto; height: auto; padding: 8px 12px;";
          try { dateInput.focus(); } catch (e) {}
        }
      });
    }
    if (jumpFirst) jumpFirst.addEventListener("click", function () { jumpTo(0, true); });
    if (jumpLast) jumpLast.addEventListener("click", function () { jumpTo(TOTAL - 1, true); });

    // ===================== 深浅色切换 =====================
    const themeToggle = document.getElementById("theme-toggle");
    function applyTheme(dark) {
      document.body.classList.toggle("dark", dark);
      if (themeToggle) themeToggle.textContent = dark ? "☀️" : "🌙";
    }
    (function initTheme() {
      let theme = null;
      try { theme = localStorage.getItem("chat-theme"); } catch (e) {}
      let dark;
      if (theme === "dark") dark = true;
      else if (theme === "light") dark = false;
      else dark = !!(window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
      applyTheme(dark);
    })();
    if (themeToggle) {
      themeToggle.addEventListener("click", function () {
        const dark = !document.body.classList.contains("dark");
        applyTheme(dark);
        try { localStorage.setItem("chat-theme", dark ? "dark" : "light"); } catch (e) {}
      });
    }

    // ===================== 详情菜单（三个点）修复 =====================
    const menuBtn = document.getElementById("info-menu-btn");
    const infoMenu = document.getElementById("info-menu");
    if (menuBtn && infoMenu) {
      menuBtn.addEventListener("click", function (e) {
        e.stopPropagation();
        const willShow = !infoMenu.classList.contains("show");
        if (willShow) {
          const r = menuBtn.getBoundingClientRect();
          infoMenu.style.top = (r.bottom + 8) + "px";
          infoMenu.style.right = Math.max(12, window.innerWidth - r.right) + "px";
        }
        infoMenu.classList.toggle("show", willShow);
      });
      document.addEventListener("click", function (e) {
        if (!infoMenu.contains(e.target) && !menuBtn.contains(e.target)) {
          infoMenu.classList.remove("show");
        }
      });
      window.addEventListener("scroll", function () { infoMenu.classList.remove("show"); }, true);
      window.addEventListener("resize", function () { infoMenu.classList.remove("show"); });
    }

    // ===================== 启动 =====================
    renderWindow(TOTAL - 1);
    function settleBottom() {
      stickBottom = true;
      container.scrollTop = container.scrollHeight;
      updateScrollButton();
    }
    settleBottom();
    // 首帧布局（滚动条出现/字体落定/图片占位）可能改变 scrollHeight，再贴底两次保证打开就在底部
    requestAnimationFrame(function () {
      settleBottom();
      requestAnimationFrame(settleBottom);
    });
    window.addEventListener("load", function () {
      if (stickBottom) settleBottom();
    });
