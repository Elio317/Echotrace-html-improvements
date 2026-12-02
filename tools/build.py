# -*- coding: utf-8 -*-
"""把「原始微信聊天 HTML」改造为可离线双击打开的单文件 HTML：
- 用一份「已完成改造」的参考 HTML 作为最终态模板（CSS / 结构 / 交互参考）
- 保留每个聊天自己的 header（标题/详情）和 messagesData
- 所有 media/images|emojis|voices 转换成 WebP/MP3 后 base64 内嵌，运行时按需解码成 blob URL
输出：<导出根>\\html\\单文件版\\<聊天名>.html
原始 HTML 目录只读，不修改。
"""
import base64
import html as htmlmod
import io
import json
import os
import re
import shutil
import subprocess
import sys
import time
import traceback
from concurrent.futures import ThreadPoolExecutor

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
sys.stderr.reconfigure(encoding="utf-8", errors="replace")

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import conv  # noqa: E402
from PIL import Image  # noqa: E402

ROOT = os.environ.get("WX_EXPORT_HTML", r"<导出根>\html")
OUT_DIR = os.path.join(ROOT, "单文件版")
MANIFEST_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "build_manifest.json")
REF_HTML = os.environ.get("WX_REF_HTML", r"<导出根>\<已完成改造的参考>.html")
APP_JS_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "app.js")
CHUNK_SIZE = 8 * 1024 * 1024
WORKERS = 10

SRC_RE = re.compile(r'src="(media/(?:images|emojis|voices)/[^"]+)"')
CATS = ("images", "emojis", "voices")

# 文件消息对应的原始附件目录（导出根目录下的 file/YYYY-MM/文件名）
FILE_ROOT = os.environ.get("WX_EXPORT_FILE", r"<导出根>\file")
TMP_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "tmp")
FILE_CAP_MB = 0.0  # 只内嵌不超过该大小(MB)的文件；0 = 全部能对上的都内嵌
NO_FILES = False  # True = 附件完全不内嵌（轻量版）

MIME_BY_EXT = {
    ".pdf": "application/pdf",
    ".doc": "application/msword",
    ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ".xls": "application/vnd.ms-excel",
    ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".ppt": "application/vnd.ms-powerpoint",
    ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ".zip": "application/zip",
    ".rar": "application/vnd.rar",
    ".7z": "application/x-7z-compressed",
    ".apk": "application/vnd.android.package-archive",
    ".exe": "application/octet-stream",
    ".msi": "application/x-msi",
    ".mp3": "audio/mpeg",
    ".m4a": "audio/mp4",
    ".aac": "audio/aac",
    ".flac": "audio/flac",
    ".wav": "audio/wav",
    ".mp4": "video/mp4",
    ".mov": "video/quicktime",
    ".mkv": "video/x-matroska",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".bmp": "image/bmp",
    ".svg": "image/svg+xml",
    ".txt": "text/plain;charset=utf-8",
    ".md": "text/plain;charset=utf-8",
    ".cpp": "text/plain;charset=utf-8",
    ".py": "text/plain;charset=utf-8",
    ".json": "application/json",
    ".tar": "application/x-tar",
    ".gz": "application/gzip",
    ".iso": "application/x-iso9660-image",
    ".whl": "application/octet-stream",
}


def mime_for(name):
    return MIME_BY_EXT.get(os.path.splitext(name)[1].lower(), "application/octet-stream")


def log(*a):
    print(*a, flush=True)


def read_lines(path):
    with open(path, "r", encoding="utf-8", errors="surrogateescape", newline="") as f:
        return f.read().split("\n")


def find(lines, pred, start=0, what=""):
    for i in range(start, len(lines)):
        if pred(lines[i]):
            return i
    raise SystemExit("找不到 %s (from line %d)" % (what, start + 1))


def parse_data_line(line, what):
    s = line.strip()
    if s.startswith("const "):
        s = s[len("const "):]
    name = what[len("const "):] if what.startswith("const ") else what
    if s.startswith(name):
        s = s[len(name):]
    s = s.strip()
    if s.startswith("="):
        s = s[1:].strip()
    if s.endswith(";"):
        s = s[:-1]
    return json.loads(s)


def json_line(name, obj):
    return "    const " + name + " = " + json.dumps(obj, ensure_ascii=False, separators=(",", ":")) + ";"


# ---------------- 头像压缩 ----------------
def compress_avatar(b64, maxside=128):
    try:
        raw = base64.b64decode(b64)
        im = Image.open(io.BytesIO(raw))
        im.load()
        im = im.convert("RGBA") if conv._has_alpha(im) else im.convert("RGB")
        w, h = im.size
        if max(w, h) > maxside:
            r = maxside / float(max(w, h))
            im = im.resize((max(1, int(w * r)), max(1, int(h * r))), Image.LANCZOS)
        out = io.BytesIO()
        im.save(out, "WEBP", quality=80, method=4)
        return base64.b64encode(out.getvalue()).decode("ascii")
    except Exception:
        return b64


def process_avatar_index(raw_line, chat_name):
    idx = parse_data_line(raw_line, "const avatarIndex")
    for k, v in idx.items():
        if isinstance(v, dict) and v.get("base64"):
            v["base64"] = compress_avatar(v["base64"])
    log("  avatars:", len(idx), "compressed")
    return json_line("avatarIndex", idx)


# ---------------- 媒体收集 / 转换 ----------------
def collect_media(messages):
    order = {}
    for m in messages:
        c = m.get("content") or ""
        if "media/" not in c:
            continue
        for p in SRC_RE.findall(c):
            if p not in order:
                order[p] = None
    return list(order.keys())


# ---------------- 文件消息 ↔ file/ 目录 匹配 ----------------
_FILE_INDEX = None
_FILE_NORM = None


def _norm_name(n):
    s = n.lower().replace(" ", "").replace("\u3000", "")
    s = s.replace("（", "(").replace("）", ")")
    return s


def file_index():
    """扫描 file/YYYY-MM/ 建立索引：原名 -> [(月份, 路径, 大小)]，另有归一化索引兜底。"""
    global _FILE_INDEX, _FILE_NORM
    if _FILE_INDEX is not None:
        return _FILE_INDEX
    idx = {}
    norm = {}
    if os.path.isdir(FILE_ROOT):
        for dp, _dn, fn in os.walk(FILE_ROOT):
            month = os.path.basename(dp)
            for f in fn:
                fp = os.path.join(dp, f)
                try:
                    sz = os.path.getsize(fp)
                except OSError:
                    continue
                idx.setdefault(f, []).append((month, fp, sz))
                norm.setdefault(_norm_name(f), []).append((month, fp, sz))
    _FILE_INDEX, _FILE_NORM = idx, norm
    log("  file index: %d 个文件名 / %d 个文件" % (len(idx), sum(len(v) for v in idx.values())))
    return idx


def match_file(name, month):
    """按“文件名+月份”匹配 file 目录；同月优先，找不到再用归一化名兜底。"""
    cands = file_index().get(name) or _FILE_NORM.get(_norm_name(name)) or []
    if not cands:
        return None
    same = [x for x in cands if x[0] == month]
    return (same or cands)[0]


def collect_file_messages(messages):
    """返回 {消息下标: 文件名}，仅处理 content 以 [文件] 开头的消息。"""
    out = {}
    for i, m in enumerate(messages):
        c = m.get("content") or ""
        if c.startswith("[文件]"):
            out[i] = htmlmod.unescape(c[len("[文件]"):].strip())
    return out


def convert_one(args):
    fp, cat, preset, chat_name, name = args
    try:
        relpath, b, ext, mime, dims = conv.convert_cached(fp, cat, preset, chat_name, name)
        return {"ok": True, "name": name, "cat": cat, "bytes": b, "ext": ext, "mime": mime, "dims": dims}
    except Exception as e:
        return {"ok": False, "name": name, "cat": cat, "err": repr(e)}


def build_blob(chat_name, media_paths, preset, chat_dir, file_entries):
    """转换全部媒体 + 读取待内嵌文件，顺序写入临时二进制文件；返回元数据与各块字节长度。
    返回 (meta, lens, tmp_path, total, cat_bytes, cat_count, failed, file_stats)"""
    tasks = []
    for p in media_paths:
        parts = p.split("/")
        cat, name = parts[1], parts[2]
        fp = os.path.join(chat_dir, "media", cat, name)
        tasks.append((fp, cat, preset, chat_name, name))

    results = []
    t0 = time.time()
    done = 0
    with ThreadPoolExecutor(max_workers=WORKERS) as ex:
        for r in ex.map(convert_one, tasks):
            results.append(r)
            done += 1
            if done % 200 == 0 or done == len(tasks):
                log("  convert %d/%d  %.1fs" % (done, len(tasks), time.time() - t0))

    os.makedirs(TMP_DIR, exist_ok=True)
    safe = re.sub(r"[^\w\u4e00-\u9fff]+", "_", chat_name)[:40]
    tmp_path = os.path.join(TMP_DIR, safe + ".bin")
    meta = {}
    lens = []
    total = 0
    cat_bytes = {c: 0 for c in CATS}
    cat_count = {c: 0 for c in CATS}
    failed = []
    file_stats = {"count": 0, "bytes": 0, "failed": 0}
    cur = bytearray()

    fo = open(tmp_path, "wb")
    try:
        def seal():
            if cur:
                fo.write(cur)
                lens.append(len(cur))
                cur.clear()

        def append_bytes(b):
            nonlocal cur, total
            mv = memoryview(b)
            while len(mv):
                room = CHUNK_SIZE - len(cur)
                if room <= 0:
                    seal()
                    continue
                part = mv[:room]
                cur += part
                total += len(part)
                mv = mv[room:]
                if len(cur) >= CHUNK_SIZE:
                    seal()

        # 1) 媒体（含转换失败的占位图）
        for r, (fp, cat, _preset, _chat, name) in zip(results, tasks):
            if not r["ok"]:
                failed.append(r)
                b = conv._placeholder()
                ext, mime = "webp", "image/webp"
                dims = (320, 160)
            else:
                b, ext, mime = r["bytes"], r["ext"], r["mime"]
                dims = r.get("dims")
            p = "media/%s/%s" % (cat, name)
            dname = os.path.splitext(name)[0] + "." + ext
            off = total
            append_bytes(b)
            dd = conv.display_dims(cat, dims)
            meta[p] = [off, len(b), mime, dname, dd[0] if dd else 0, dd[1] if dd else 0]
            cat_bytes[cat] += len(b)
            cat_count[cat] += 1

        # 2) 文件附件（原样内嵌，不转码）
        for key, path, _size in file_entries:
            try:
                with open(path, "rb") as fh:
                    b = fh.read()
            except OSError:
                file_stats["failed"] += 1
                continue
            off = total
            append_bytes(b)
            meta[key] = [off, len(b), mime_for(key), os.path.basename(path), 0, 0]
            file_stats["count"] += 1
            file_stats["bytes"] += len(b)
        seal()
    finally:
        fo.close()

    log("  blob: %.1fMB in %d chunks, %d media (failed=%d), %d files, %.1fs" %
        (total / 1048576.0, len(lens), len(meta) - file_stats["count"], len(failed),
         file_stats["count"], time.time() - t0))
    for c in CATS:
        log("    %-7s count=%d bytes=%.1fMB" % (c, cat_count[c], cat_bytes[c] / 1048576.0))
    log("    files   count=%d bytes=%.1fMB" % (file_stats["count"], file_stats["bytes"] / 1048576.0))
    for f in failed[:10]:
        log("    FAILED", f)
    return meta, lens, tmp_path, total, cat_bytes, cat_count, failed, file_stats


# ---------------- 组装 ----------------
def build_chat(chat_dir, preset):
    chat_name = os.path.basename(chat_dir)
    htmls = [f for f in os.listdir(chat_dir) if f.lower().endswith(".html")]
    if len(htmls) != 1:
        raise SystemExit("聊天目录应有且只应有 1 个 html: %s -> %s" % (chat_dir, htmls))
    src_html = os.path.join(chat_dir, htmls[0])
    t_start = time.time()
    log("=" * 70)
    log("CHAT", chat_name, "|", os.path.basename(src_html), "| preset", preset["name"])

    raw = read_lines(src_html)
    ref = read_lines(REF_HTML)
    app_js = read_text(APP_JS_PATH)

    i_style = find(raw, lambda l: l.strip() == "<style>", 0, "<style>")
    i_style_end = find(raw, lambda l: l.strip() == "</style>", i_style, "</style>")
    i_msg = find(raw, lambda l: 'class="messages"' in l and "messages-container" in l, i_style_end, "messages container")
    i_script = find(raw, lambda l: l.strip() == "<script>", i_msg, "<script>")
    i_data = find(raw, lambda l: l.lstrip().startswith("const messagesData"), i_script, "messagesData")
    i_avatar = find(raw, lambda l: l.lstrip().startswith("const avatarIndex"), i_data + 1, "avatarIndex")
    i_js_end = find(raw, lambda l: l.strip() == "</script>", i_avatar, "script end")

    i_style2 = find(ref, lambda l: l.strip() == "<style>", 0, "ref style")
    i_style_end2 = find(ref, lambda l: l.strip() == "</style>", i_style2, "ref /style")
    i_toolbar = find(ref, lambda l: 'class="toolbar"' in l, 0, "ref toolbar")
    i_container_close = find(ref, lambda l: l.strip() == "</div>", i_toolbar, "ref container close")
    # 容器关闭标签：toolbar/messages/lightbox 内部还有 </div>；取紧挨 <script> 前的那个
    i_script_ref = find(ref, lambda l: l.strip() == "<script>", i_container_close, "ref <script>")
    # 往前找最后一个 </div> 作为 container 关闭
    j = i_script_ref - 1
    while j > i_toolbar and not (ref[j].strip() == "</div>"):
        j -= 1
    i_container_close = j

    messages = parse_data_line(raw[i_data], "const messagesData")
    log("  messages:", len(messages), "| raw lines:", len(raw), "| ref lines:", len(ref))

    media_paths = collect_media(messages)
    log("  media refs:", len(media_paths))

    # 文件消息 → file/ 目录匹配（按“文件名+月份”，找不到则归一化再试）
    file_msgs = collect_file_messages(messages)
    file_meta = {}
    file_entries = []
    seen_keys = set()
    matched_msgs = 0
    embedded_msgs = 0
    for idx in sorted(file_msgs):
        name = file_msgs[idx]
        month = (messages[idx].get("date") or "")[:7]
        hit = match_file(name, month)
        key = None
        size = 0
        if hit:
            month_f, path, size = hit
            matched_msgs += 1
            if (not NO_FILES) and (FILE_CAP_MB <= 0 or size <= FILE_CAP_MB * 1048576):
                key = "file/" + month_f + "/" + os.path.basename(path)
                if key not in seen_keys:
                    seen_keys.add(key)
                    file_entries.append([key, path, size])
                embedded_msgs += 1
        file_meta[str(idx)] = [name, size, key]
    log("  file msgs: %d, matched %d, embedded %d msgs (%d unique files)" %
        (len(file_msgs), matched_msgs, embedded_msgs, len(file_entries)))

    meta, lens, tmp_path, total, cat_bytes, cat_count, failed, file_stats = build_blob(
        chat_name, media_paths, preset, chat_dir, file_entries)
    avatar_line = process_avatar_index(raw[i_avatar], chat_name)

    out_name = os.path.splitext(os.path.basename(src_html))[0] + ".html"
    os.makedirs(OUT_DIR, exist_ok=True)
    out_path = os.path.join(OUT_DIR, out_name)

    header_gap = "\n".join(raw[i_style_end + 1: i_msg])
    if file_msgs:
        if NO_FILES:
            header_gap = header_gap.replace(
                "媒体目录: media",
                "媒体: 已内嵌（离线可用） · 文件: 未内嵌（%d 条可复制文件名）" % len(file_msgs))
        else:
            header_gap = header_gap.replace(
                "媒体目录: media",
                "媒体: 已内嵌（离线可用） · 文件: 已内嵌 %d/%d" % (embedded_msgs, len(file_msgs)))
    else:
        header_gap = header_gap.replace("媒体目录: media", "媒体: 已内嵌（离线可用）")

    # 固定内容宽度：预测量高度是按 900px 宽容器测的，窗口过窄时也保持同样的换行
    css_block = "\n".join(ref[i_style2: i_style_end2 + 1])
    k = css_block.rfind("</style>")
    css_block = css_block[:k] + (
        "      .container { min-width: 900px; }\n"
        "      /* 虚拟列表必须关闭浏览器滚动锚定，否则窗口重建时浏览器会自动补偿滚动位置，导致滚轮失控 */\n"
        "      #messages-container { overflow-anchor: none; }\n"
        "      #messages-container .v-window, #messages-container .message-item { overflow-anchor: none; }\n"
        "      /* 文件消息卡片 */\n"
        "      .file-card { display: flex; align-items: center; gap: 10px; padding: 10px 14px;"
        " border-radius: 12px; background: #f2f3f5; border: 1px solid #e3e5e8; min-width: 300px; max-width: 460px; }\n"
        "      .file-icon { font-size: 22px; line-height: 1; flex: 0 0 auto; }\n"
        "      .file-meta { flex: 1 1 auto; min-width: 0; }\n"
        "      .file-name { font-size: 15px; font-weight: 600; color: #191919; word-break: break-all;"
        " user-select: text; -webkit-user-select: text; cursor: text; }\n"
        "      .file-sub { margin-top: 3px; font-size: 12px; color: #888; }\n"
        "      .file-actions { display: flex; flex-direction: column; gap: 5px; flex: 0 0 auto; }\n"
        "      .file-btn { border: none; border-radius: 8px; padding: 5px 10px; font-size: 12px;"
        " cursor: pointer; background: #e8f7ee; color: #0a8f4d; white-space: nowrap; }\n"
        "      .file-btn:hover { background: #d4f2e2; }\n"
        "      .file-dl { background: #07c160; color: #fff; }\n"
        "      .file-dl:hover { background: #06ad56; }\n"
        "      body.dark .file-card { background: #2a2d2e; border-color: #3a3e40; }\n"
        "      body.dark .file-name { color: #e9e9e9; }\n"
        "      body.dark .file-sub { color: #9099a0; }\n"
        "      body.dark .file-btn { background: #1f3d2c; color: #58d68d; }\n"
        "      body.dark .file-dl { background: #07c160; color: #fff; }\n"
    ) + css_block[k:]

    parts = []
    parts.append("\n".join(raw[0:i_style]))                                  # doctype/head
    parts.append(css_block)                                                 # 最终态 CSS
    parts.append(header_gap)                                                # </head><body><div container> header
    parts.append("\n".join(ref[i_toolbar: i_container_close]))              # toolbar/messages/lightbox/scroll
    parts.append(ref[i_container_close])                                    # container close </div>
    parts.append("")
    parts.append("  <script>")
    parts.append(raw[i_data])                                               # const messagesData = [...]
    parts.append(avatar_line)
    parts.append("    var HEIGHTS_DATA = null;")                             # 精确行高（构建后测量注入）
    starts = [0]
    for l in lens:
        starts.append(starts[-1] + l)
    parts.append("    var MEDIA_CHUNK_STARTS = " + json.dumps(starts) + ";")
    parts.append("    var MEDIA_META = " + json.dumps(meta, ensure_ascii=False, separators=(",", ":")) + ";")
    parts.append("    var FILE_META = " + json.dumps(file_meta, ensure_ascii=False, separators=(",", ":")) + ";")
    parts.append("    var MEDIA_CHUNKS = [];")
    parts.append("  </script>")
    with open(out_path, "w", encoding="utf-8", errors="surrogateescape", newline="") as f:
        f.write("\n".join(parts))
        del parts
        with open(tmp_path, "rb") as bf:
            while True:
                c = bf.read(CHUNK_SIZE)
                if not c:
                    break
                f.write('\n  <script>MEDIA_CHUNKS.push("' + base64.b64encode(c).decode("ascii") + '");</script>')
        os.remove(tmp_path)
        f.write("\n  <script>\n")
        f.write(app_js)
        f.write("\n  </script>\n</body>\n</html>")

    size = os.path.getsize(out_path)
    log("  WROTE %s  %.1fMB  total %.1fs" % (out_path, size / 1048576.0, time.time() - t_start))
    return {
        "chat": chat_name,
        "src": src_html,
        "out": out_path,
        "htmlMB": round(size / 1048576.0, 1),
        "messages": len(messages),
        "media": len(media_paths),
        "failed": len(failed),
        "cat_bytes": {k: round(v / 1048576.0, 1) for k, v in cat_bytes.items()},
        "cat_count": cat_count,
        "files": {
            "msgs": len(file_msgs),
            "matched": matched_msgs,
            "embeddedMsgs": embedded_msgs,
            "unique": file_stats["count"],
            "bytes": round(file_stats["bytes"] / 1048576.0, 1),
        },
        "seconds": round(time.time() - t_start, 1),
    }


def read_text(path):
    with open(path, "r", encoding="utf-8", newline="") as f:
        return f.read()


TOOLS_DIR = os.path.dirname(os.path.abspath(__file__))
LOGS_DIR = os.path.join(os.path.dirname(TOOLS_DIR), "logs")


def measure_heights(html_path, timeout=900):
    """用无头 Chrome 打开构建好的 HTML，测量每条消息的精确渲染高度。"""
    os.makedirs(LOGS_DIR, exist_ok=True)
    tag = os.path.splitext(os.path.basename(html_path))[0]
    out_json = os.path.join(LOGS_DIR, "measure_" + tag + ".json")
    node = shutil.which("node") or "node"
    log("  MEASURE ...")
    t0 = time.time()
    p = subprocess.run([node, os.path.join(TOOLS_DIR, "measure_heights.js"), html_path, out_json],
                       cwd=TOOLS_DIR, capture_output=True, timeout=timeout)
    if p.returncode != 0:
        raise RuntimeError("measure node exit=%s stderr=%s" % (p.returncode, (p.stderr or b"")[-2000:]))
    with open(out_json, "r", encoding="utf-8") as f:
        data = json.load(f)
    if not data.get("ok"):
        raise RuntimeError("measure failed: " + str(data.get("error"))[:2000])
    log("  MEASURE %.1fs heights=%s sum=%s" % (time.time() - t0, len(data["heights"]), data.get("sum")))
    return data


def inject_heights(path, heights):
    """把精确行高数组流式替换进 `    var HEIGHTS_DATA = null;` 行（避免重写整个大文件）。"""
    tmp = path + ".tmp"
    marker = "    var HEIGHTS_DATA = null;"
    line = "    var HEIGHTS_DATA = " + json.dumps(heights, separators=(",", ":")) + ";"
    found = False
    with open(path, "r", encoding="utf-8", errors="surrogateescape", newline="") as fin, \
            open(tmp, "w", encoding="utf-8", errors="surrogateescape", newline="") as fout:
        for ln in fin:
            if not found and ln.rstrip("\r\n") == marker:
                fout.write(line + "\n")
                found = True
            else:
                fout.write(ln)
    if not found:
        os.remove(tmp)
        raise RuntimeError("HEIGHTS_DATA marker not found in " + path)
    os.replace(tmp, path)
    return len(heights)


def list_chats():
    out = []
    for name in sorted(os.listdir(ROOT)):
        d = os.path.join(ROOT, name)
        if name == "单文件版" or not os.path.isdir(d):
            continue
        htmls = [f for f in os.listdir(d) if f.lower().endswith(".html")]
        if len(htmls) == 1 and os.path.isdir(os.path.join(d, "media")):
            out.append(d)
    return out


def main():
    import argparse
    ap = argparse.ArgumentParser()
    ap.add_argument("--preset", default="A", choices=list(conv.PRESETS))
    ap.add_argument("--chats", default="all", help="逗号分隔的聊天名(去掉 _id 前后的关键字匹配) 或 all")
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--no-measure", action="store_true", help="跳过精确行高测量与注入（调试用）")
    ap.add_argument("--file-cap", type=float, default=0.0,
                    help="只内嵌不超过该大小(MB)的文件附件；0=全部能对上的都内嵌")
    ap.add_argument("--no-files", action="store_true", help="附件完全不内嵌（轻量版）")
    ap.add_argument("--out-dir", default="", help="输出目录（默认 单文件版）")
    ap.add_argument("--manifest", default="", help="manifest 文件名（默认 build_manifest.json）")
    args = ap.parse_args()
    global FILE_CAP_MB, NO_FILES, OUT_DIR, MANIFEST_PATH
    FILE_CAP_MB = args.file_cap
    NO_FILES = args.no_files
    if args.out_dir:
        OUT_DIR = args.out_dir
    if args.manifest:
        MANIFEST_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", args.manifest)
    preset = conv.PRESETS[args.preset]
    chats = list_chats()
    if args.chats != "all":
        keys = [s.strip() for s in args.chats.split(",") if s.strip()]
        chats = [c for c in chats if any(k in os.path.basename(c) for k in keys)]
    if args.limit:
        chats = chats[: args.limit]
    log("preset", preset["name"], "chats", len(chats))
    manifest = []
    for c in chats:
        try:
            m = build_chat(c, preset)
            if not args.no_measure and m.get("out"):
                md = measure_heights(m["out"])
                n = inject_heights(m["out"], md["heights"])
                m["heights"] = n
                m["htmlMB"] = round(os.path.getsize(m["out"]) / 1048576.0, 1)
                log("  INJECTED heights", n, "->", m["htmlMB"], "MB")
            manifest.append(m)
        except Exception:
            log("ERROR building", c)
            traceback.print_exc()
            manifest.append({"chat": os.path.basename(c), "error": traceback.format_exc()})
    mpath = MANIFEST_PATH
    try:
        old = []
        if os.path.exists(mpath):
            with open(mpath, "r", encoding="utf-8") as f:
                old = json.load(f)
        if isinstance(old, list):
            keep = [x for x in old if x.get("chat") not in {m.get("chat") for m in manifest}]
            old = keep + manifest
        else:
            old = manifest
        with open(mpath, "w", encoding="utf-8") as f:
            json.dump(old, f, ensure_ascii=False, indent=1)
    except Exception as e:
        log("manifest save failed:", e)
    log("DONE", len(manifest))


if __name__ == "__main__":
    main()
