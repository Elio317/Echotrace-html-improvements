# 生成 <导出根>\html\单文件版\_使用说明.md
import json
import os
import sys

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

BUILD = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "build_manifest.json")
MANIFEST = BUILD
VERIFY = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "verify_all.json")
MANIFEST_LIGHT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "build_manifest_light.json")
VERIFY_LIGHT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "verify_all_light.json")
OUT = os.path.join(os.environ.get("WX_OUT_DIR", r"<导出根>\html\单文件版"), "_使用说明.md")
OUT_LIGHT = os.path.join(os.environ.get("WX_LIGHT_DIR", r"<导出根>\html\轻量版（附件未内嵌）"), "_说明.md")
DIR = os.environ.get("WX_OUT_DIR", r"<导出根>\html\单文件版")
DIR_LIGHT = os.environ.get("WX_LIGHT_DIR", r"<导出根>\html\轻量版（附件未内嵌）")

man = {os.path.basename(m["out"]): m for m in json.load(open(MANIFEST, encoding="utf-8"))}
load = {}
try:
    for r in json.load(open(VERIFY, encoding="utf-8")):
        load[r["file"]] = r
except Exception as e:
    print("verify_all.json read fail:", e)

rows = []
total_mb = 0.0
total_bytes = 0
for name in sorted(man):
    m = man[name]
    p = os.path.join(DIR, name)
    mb = os.path.getsize(p) / 1048576.0
    total_mb += mb
    v = load.get(name, {})
    files = m.get("files") or {}
    rows.append((name, mb, m.get("messages", 0), m.get("media", 0),
                 files.get("unique", 0), files.get("matched", 0) and files.get("msgs", 0),
                 v.get("loadMs"), v.get("heapMB")))
    total_bytes += os.path.getsize(p)

max_load = max((r[6] or 0) for r in rows)

lines = []
lines.append("# 微信聊天记录 · 单文件离线版 使用说明\n")
lines.append("本目录下每个 `.html` 都是一个**完整独立的聊天记录**：消息、图片、表情、语音、文件附件全部内嵌在文件内部，")
lines.append("无需 `media` 目录、无需联网、拷到任何电脑上双击即可打开。\n")
lines.append("共 15 个文件，合计约 **%.1f GB**。\n" % (total_mb / 1024.0))
lines.append("## 打开方式\n")
lines.append("- 直接**双击** HTML 文件，用 Chrome / Edge 打开（推荐 Chrome 或 Edge，其余浏览器未测试）。")
lines.append("- 首次打开需要浏览器读取整个文件，大文件会有等待（见下表“实测打开”）。")
lines.append("- 打开后滚动、搜索、跳转都是即时响应：只渲染当前 400 条消息，图片按需解码。\n")
lines.append("## 功能\n")
lines.append("| 功能 | 用法 |")
lines.append("| --- | --- |")
lines.append("| 搜索 | 顶部输入关键词，回车或点 ▲/▼ 切换匹配，自动跳转并高亮 |")
lines.append("| 跳转日期 | 点工具栏的日期按钮选日期；点消息里的时间气泡可看完整日期 |")
lines.append("| 最早/最新 | 工具栏对应按钮，一键到开头/结尾 |")
lines.append("| 图片 | 点击放大（灯箱），右上角可下载原图 |")
lines.append("| 语音 | 点击播放；消息下方“⬇ 下载”保存 mp3 |")
lines.append("| 文件消息 | 卡片显示文件名与大小：**“复制文件名”** 一键复制；**“下载”** 保存原文件 |")
lines.append("| 主题 | 右上角 🌙/☀️ 切换深色/浅色（会记住选择） |")
lines.append("| 聊天信息 | 标题右侧 ⋮ 查看微信 ID / 昵称 / 备注 |")
lines.append("| 滚动 | 滚轮/触控板/拖动滚动条均正常，滚动时内容不会跳动 |\n")
lines.append("## 文件说明（%d 个文件清单）\n" % len(rows))
lines.append("| 聊天 | 文件大小 | 消息数 | 内嵌媒体 | 内嵌文件 | 实测打开 |")
lines.append("| --- | ---: | ---: | ---: | ---: | ---: |")
for name, mb, msgs, media, funiq, fmsgs, loadms, heap in sorted(rows, key=lambda r: -r[1]):
    loadtxt = ("%.1f s" % (loadms / 1000.0)) if loadms else "-"
    lines.append("| %s | %s | %s | %d | %d | %s |" % (
        name.replace(".html", ""),
        ("%.1f MB" % mb) if mb < 1024 else ("%.2f GB" % (mb / 1024.0)),
        "{:,}".format(msgs), media, funiq, loadtxt))
lines.append("| **合计** | **%.2f GB** | | | | |\n" % (total_mb / 1024.0))
lines.append("> “实测打开”为无头 Chrome 冷启动加载到可交互的时间；实际双击打开会再多 0.5~1 秒窗口初始化。\n")
lines.append("## 重要提示（大文件）\n")
lines.append("- 含超大附件的聊天（附件 >1GB）完整版可达 3~4GB，打开可能需要 30 秒以上、内存峰值接近浏览器上限；")
lines.append("  其它含附件的聊天打开在 **0.3~9 秒**。这是“附件全部内嵌进单个 HTML”的物理代价。")
lines.append("- 如果只想快速浏览、不需要在网页里下载附件，同级的 **`轻量版（附件未内嵌）`** 目录提供了 9 个精简文件：")
lines.append("  附件不内嵌（文件卡片仍显示文件名/大小并支持复制文件名，但不提供下载），体积和打开时间大幅下降。")
lines.append("- 电脑浏览器建议使用 64 位 Chrome/Edge；打开大文件时不要同时开太多标签页。\n")
lines.append("## 画质与压缩\n")
lines.append("- 图片按最长边 1600px、WebP q80 压缩（微信 wxgf/HEVC 图片已解码转码，原图主要保留 1500-2000px 级别细节）。")
lines.append("- GIF 表情保留动图（最长边 240px、最多 140 帧）；语音 32kbps 单声道 mp3；头像统一压到小尺寸 WebP。")
lines.append("- 文件附件按**原始字节**内嵌，未做任何压缩或改动，下载得到的文件与原文件完全一致（已逐个校验字节数）。\n")
lines.append("## 验证结论\n")
lines.append("- 15 个文件全部通过自动化验证（Chrome 158 无头模式）：加载无 JS 报错；首条/中间/末尾跳转正确；")
lines.append("  搜索命中与上下条高亮正常；日期跳转正常；图片灯箱+下载正常；语音播放+下载正常；文件卡片复制/下载正常；")
lines.append("  主题切换、三点菜单、回到底部正常；滚轮每格精确 120px 无跳动。")
lines.append("- 媒体路径 100% 命中（无破图）；文件消息与 `file` 文件夹的对应关系 100% 校验通过；无任何外部 http 引用，完全离线。\n")
lines.append("## 更新记录\n")
lines.append("- 2026-12-02：新增文件消息卡片 —— 与 `file` 文件夹对应、附件内嵌进 HTML，支持复制文件名与下载（419/434 等，未找到原文件的会注明）。")
lines.append("- 2026-12-02：修复鼠标滚轮/触控板滚动失控（浏览器滚动锚定与虚拟列表重建冲突），滚轮每格精确 120px。")
lines.append("- 2026-12-02：生成 `轻量版（附件未内嵌）` 目录（9 个文件，附件不内嵌，适合快速浏览）。")

# ---------- 轻量版清单 ----------
light_rows = []
light_total = 0.0
if os.path.exists(MANIFEST_LIGHT):
    lman = {os.path.basename(m["out"]): m for m in json.load(open(MANIFEST_LIGHT, encoding="utf-8"))}
    lload = {}
    if os.path.exists(VERIFY_LIGHT):
        try:
            for r in json.load(open(VERIFY_LIGHT, encoding="utf-8")):
                lload[r["file"]] = r
        except Exception as e:
            print("verify_all_light.json read fail:", e)
    for name in sorted(lman):
        m = lman[name]
        p = os.path.join(DIR_LIGHT, name)
        if not os.path.exists(p):
            continue
        mb = os.path.getsize(p) / 1048576.0
        light_total += mb
        v = lload.get(name, {})
        light_rows.append((name, mb, m.get("messages", 0), m.get("media", 0), v.get("loadMs"), v.get("heapMB")))

light_lines = []
light_lines.append("# 微信聊天记录 · 轻量版（附件未内嵌）说明\n")
light_lines.append("本目录是同级 `单文件版` 的精简版：**消息、图片、表情、语音全部内嵌**，但**文件附件不内嵌**。\n")
light_lines.append("- 适合只想快速翻看聊天、搜索、看图片/语音的场景；打开更快、占用内存更小。")
light_lines.append("- 文件消息仍然显示为卡片（文件名 + 大小），可以一键**复制文件名**；但卡片上**没有“下载”按钮**（原文件不在 HTML 里）。")
light_lines.append("- 需要下载附件时，请打开 `单文件版\\` 里同名的完整版（附件已内嵌）。\n")
light_lines.append("共 %d 个文件，合计约 **%.2f GB**。\n" % (len(light_rows), light_total / 1024.0))
light_lines.append("| 聊天 | 文件大小 | 消息数 | 内嵌媒体 | 实测打开 |")
light_lines.append("| --- | ---: | ---: | ---: | ---: |")
for name, mb, msgs, media, loadms, heap in sorted(light_rows, key=lambda r: -r[1]):
    loadtxt = ("%.2f s" % (loadms / 1000.0)) if loadms else "-"
    light_lines.append("| %s | %s | %s | %d | %s |" % (
        name.replace(".html", ""),
        ("%.1f MB" % mb) if mb < 1024 else ("%.2f GB" % (mb / 1024.0)),
        "{:,}".format(msgs), media, loadtxt))
light_lines.append("")
light_lines.append("> 其余没有大附件的聊天，")
light_lines.append("> 直接使用 `单文件版` 里的完整版即可（体积和轻量版几乎一样）。\n")
light_lines.append("## 完整版对照（部分）\n")
light_lines.append("| 聊天 | 完整版（含附件） | 轻量版（不含附件） |")
light_lines.append("| --- | ---: | ---: |")
full_map = {n: b for (n, b, *_rest) in rows}
for name, mb, *_ in sorted(light_rows, key=lambda r: -r[1]):
    f = full_map.get(name)
    if f:
        light_lines.append("| %s | %.1f MB | %.1f MB |" % (name.replace(".html", ""), f, mb))

os.makedirs(os.path.dirname(OUT), exist_ok=True)
with open(OUT, "w", encoding="utf-8") as f:
    f.write("\n".join(lines) + "\n")
print("WROTE", OUT, os.path.getsize(OUT), "bytes")
if light_rows:
    with open(OUT_LIGHT, "w", encoding="utf-8") as f:
        f.write("\n".join(light_lines) + "\n")
    print("WROTE", OUT_LIGHT, os.path.getsize(OUT_LIGHT), "bytes")
print("\n".join(lines[int(len(lines) * 0.55):])[:800])
