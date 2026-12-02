# -*- coding: utf-8 -*-
"""媒体转换核心：图片/表情/语音 -> 浏览器可直接播放的小体积格式。

原始导出里可能出现的媒体：
  - jpg/png/webp/gif 普通图片与表情（gif 为动图）
  - MPO（多帧 JPEG，3D 照片）-> 取第一帧
  - wxgf（微信私有格式，实质是裸 HEVC 码流）-> ffmpeg 解码首帧 -> 缩放 -> WebP
  - mp3 语音

输出：WebP（静态/动画）或 MP3（32k 单声道）；无法解码时回退原文件或占位图。
"""
import io, os, subprocess, hashlib, json

from PIL import Image, ImageSequence

Image.MAX_IMAGE_PIXELS = None

FFMPEG = os.environ.get("FFMPEG", r"C:\ffmpeg\bin\ffmpeg.exe")
CACHE_ROOT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "cache")

# ---------------- 预设 ----------------
PRESETS = {
    "A": {  # 高清
        "name": "A",
        "img_max": 1600, "img_q": 80,
        "wxgf_max": 1600, "wxgf_q": 78,
        "emoji_static_max": 240, "emoji_static_q": 82,
        "anim_max": 240, "anim_q": 76, "anim_frames": 140,
        "voice_bitrate": 32,
    },
    "B": {  # 均衡
        "name": "B",
        "img_max": 1280, "img_q": 76,
        "wxgf_max": 1280, "wxgf_q": 74,
        "emoji_static_max": 240, "emoji_static_q": 80,
        "anim_max": 240, "anim_q": 72, "anim_frames": 120,
        "voice_bitrate": 32,
    },
    "C": {  # 紧凑
        "name": "C",
        "img_max": 1024, "img_q": 72,
        "wxgf_max": 1024, "wxgf_q": 70,
        "emoji_static_max": 200, "emoji_static_q": 78,
        "anim_max": 200, "anim_q": 68, "anim_frames": 100,
        "voice_bitrate": 24,
    },
}

PLACEHOLDER_WEBP = None


def _placeholder():
    global PLACEHOLDER_WEBP
    if PLACEHOLDER_WEBP is None:
        im = Image.new("RGB", (320, 160), (235, 235, 235))
        # 画一个简单提示：灰色底 + 深灰斜纹
        px = im.load()
        for y in range(160):
            for x in range(320):
                if (x + y) % 24 < 3:
                    px[x, y] = (200, 200, 200)
        b = io.BytesIO()
        im.save(b, "WEBP", quality=70, method=2)
        PLACEHOLDER_WEBP = b.getvalue()
    return PLACEHOLDER_WEBP


def sniff_header(fp, n=16):
    try:
        with open(fp, "rb") as f:
            return f.read(n)
    except Exception:
        return b""


def is_wxgf(fp):
    return sniff_header(fp, 4) == b"wxgf"


def find_hevc_nal(buf):
    """wxgf 里定位裸 HEVC 码流起点（VPS NAL: 00 00 00 01 40 01）。"""
    i = buf.find(b"\x00\x00\x00\x01\x40\x01")
    if i < 0:
        i = buf.find(b"\x00\x00\x00\x01\x40")
    if i < 0:
        # 兜底：找任意 4 字节起始码
        i = buf.find(b"\x00\x00\x00\x01")
    return i


def _run_ffmpeg(args, inp=None):
    try:
        p = subprocess.run(args, input=inp, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                           timeout=120, creationflags=0x08000000)  # CREATE_NO_WINDOW
        return p.returncode, p.stdout, p.stderr
    except Exception as e:
        return -1, b"", str(e).encode("utf-8", "replace")


def _resize_max(im, maxside):
    w, h = im.size
    if max(w, h) <= maxside:
        return im, False
    r = maxside / float(max(w, h))
    return im.resize((max(1, int(w * r)), max(1, int(h * r))), Image.LANCZOS), True


def _has_alpha(im):
    return im.mode in ("RGBA", "LA") or (im.mode == "P" and "transparency" in im.info)


def _encode_webp(im, q):
    out = io.BytesIO()
    if _has_alpha(im):
        im.save(out, "WEBP", quality=q, method=4)
    else:
        im.convert("RGB").save(out, "WEBP", quality=q, method=4)
    return out.getvalue()


def _decode_wxgf(fp, maxside):
    """wxgf -> JPEG bytes（ffmpeg 解码首帧）。失败返回 None。"""
    with open(fp, "rb") as f:
        buf = f.read()
    off = find_hevc_nal(buf)
    if off < 0:
        return None
    hevc = buf[off:]
    rc, out, err = _run_ffmpeg([
        FFMPEG, "-hide_banner", "-loglevel", "error", "-y",
        "-f", "hevc", "-i", "pipe:0", "-frames:v", "1",
        "-f", "image2pipe", "-c:v", "png", "-compression_level", "1", "-",
    ], inp=hevc)
    if rc != 0 or not out:
        return None
    return out


def _convert_image(fp, maxside, quality):
    """静态图片 -> WebP（或保留原图）。返回 (bytes, ext, mime, note)。"""
    hdr = sniff_header(fp, 12)
    if hdr[:4] == b"wxgf":
        return None  # 由上层走 wxgf 分支
    try:
        im = Image.open(fp)
        fmt = (im.format or "").upper()
        im.seek(0)
        im.load()
    except Exception as e:
        # 无法解码：原样内嵌（浏览器可能能显示）
        ext = os.path.splitext(fp)[1].lower().lstrip(".") or "bin"
        with open(fp, "rb") as f:
            b = f.read()
        mime = {"jpg": "image/jpeg", "jpeg": "image/jpeg", "png": "image/png",
                "gif": "image/gif", "webp": "image/webp"}.get(ext, "application/octet-stream")
        return b, ext, mime, "orig_passthrough"

    orig_size = os.path.getsize(fp)
    w0, h0 = im.size
    try:
        im2, resized = _resize_max(im, maxside)
        b = _encode_webp(im2, quality)
    except Exception:
        with open(fp, "rb") as f:
            b = f.read()
        ext = os.path.splitext(fp)[1].lower().lstrip(".") or "bin"
        mime = {"jpg": "image/jpeg", "jpeg": "image/jpeg", "png": "image/png",
                "webp": "image/webp"}.get(ext, "application/octet-stream")
        return b, ext, mime, "orig_passthrough"

    # 原图本身可被浏览器显示、且未超尺寸、且 WebP 没明显更小 -> 保留原图
    disp = {"JPEG": ("jpg", "image/jpeg"), "PNG": ("png", "image/png"),
            "WEBP": ("webp", "image/webp"), "GIF": ("gif", "image/gif")}
    if fmt in disp and max(w0, h0) <= maxside and len(b) >= orig_size * 0.92:
        with open(fp, "rb") as f:
            raw = f.read()
        ext, mime = disp[fmt]
        return raw, ext, mime, "orig_kept"
    return b, "webp", "image/webp", "webp"


def _convert_anim(fp, maxside, quality, max_frames):
    """动图 -> 动态 WebP。失败回退首帧静态 WebP。"""
    try:
        im = Image.open(fp)
        n = getattr(im, "n_frames", 1)
        if n <= 1:
            return _convert_image(fp, maxside, quality)
        frames = []
        durations = []
        keep_alpha = _has_alpha(im)
        for i, fr in enumerate(ImageSequence.Iterator(im)):
            if i >= max_frames:
                break
            d = fr.info.get("duration", im.info.get("duration", 80)) or 80
            durations.append(max(20, min(int(d), 500)))
            try:
                fr = fr.convert("RGBA" if keep_alpha else "RGB")
            except Exception:
                fr = fr.convert("RGB")
            frames.append(_resize_max(fr, maxside)[0])
        if not frames:
            return _convert_image(fp, maxside, quality)
        out = io.BytesIO()
        frames[0].save(out, "WEBP", save_all=True, append_images=frames[1:],
                       duration=durations, loop=0, quality=quality, method=4,
                       allow_mixed=True)
        return out.getvalue(), "webp", "image/webp", "anim_webp"
    except Exception:
        try:
            im = Image.open(fp)
            im.seek(0)
            im.load()
            im2, _ = _resize_max(im.convert("RGB"), maxside)
            return _encode_webp(im2, quality), "webp", "image/webp", "anim_fallback_static"
        except Exception:
            return _placeholder(), "webp", "image/webp", "placeholder"


def _convert_wxgf(fp, maxside, quality):
    png = _decode_wxgf(fp, maxside)
    if png is None:
        return _placeholder(), "webp", "image/webp", "wxgf_fail"
    try:
        im = Image.open(io.BytesIO(png))
        im.load()
        im2, _ = _resize_max(im.convert("RGB"), maxside)
        return _encode_webp(im2, quality), "webp", "image/webp", "wxgf_webp"
    except Exception:
        return _placeholder(), "webp", "image/webp", "wxgf_fail"


def _convert_voice(fp, bitrate):
    rc, out, err = _run_ffmpeg([
        FFMPEG, "-hide_banner", "-loglevel", "error", "-y", "-i", fp,
        "-ac", "1", "-ar", "24000", "-c:a", "libmp3lame", "-b:a", "%dk" % bitrate,
        "-f", "mp3", "-",
    ])
    if rc == 0 and out and len(out) > 200:
        return out, "mp3", "audio/mpeg", "mp3"
    with open(fp, "rb") as f:
        return f.read(), "mp3", "audio/mpeg", "voice_orig"


def convert_media(fp, cat, preset):
    """转换单个媒体文件。返回 dict(bytes, ext, mime, note)。"""
    if cat == "voices":
        b, ext, mime, note = _convert_voice(fp, preset["voice_bitrate"])
        return {"bytes": b, "ext": ext, "mime": mime, "note": note}
    hdr = sniff_header(fp, 4)
    if hdr == b"wxgf":
        b, ext, mime, note = _convert_wxgf(fp, preset["wxgf_max"], preset["wxgf_q"])
        return {"bytes": b, "ext": ext, "mime": mime, "note": note}
    # 判断动图
    is_anim = False
    try:
        with Image.open(fp) as im:
            is_anim = bool(getattr(im, "is_animated", False)) and (im.format or "").upper() != "MPO"
    except Exception:
        is_anim = False
    if is_anim:
        maxside = preset["anim_max"] if cat == "emojis" else preset["img_max"]
        q = preset["anim_q"] if cat == "emojis" else preset["img_q"]
        b, ext, mime, note = _convert_anim(fp, maxside, q, preset["anim_frames"])
        return {"bytes": b, "ext": ext, "mime": mime, "note": note}
    if cat == "emojis":
        maxside, q = preset["emoji_static_max"], preset["emoji_static_q"]
    else:
        maxside, q = preset["img_max"], preset["img_q"]
    b, ext, mime, note = _convert_image(fp, maxside, q)
    return {"bytes": b, "ext": ext, "mime": mime, "note": note}


# ---------------- 尺寸（用于前端设置 img 宽高，避免图片加载时行高跳动） ----------------
def bytes_dims(b):
    """返回解码后图片像素尺寸 (w, h)；无法解码返回 None。"""
    try:
        im = Image.open(io.BytesIO(b))
        return im.size
    except Exception:
        try:
            im = Image.open(io.BytesIO(b))
            im.seek(0)
            return im.size
        except Exception:
            return None


def display_dims(cat, dims):
    """按最终态 CSS 计算消息内展示尺寸：图片 max 240x240，表情固定 120x120。"""
    if not dims:
        return None
    w, h = dims
    if cat == "emojis":
        return [120, 120]
    box = 240.0
    if w <= 0 or h <= 0:
        return None
    r = min(1.0, box / w, box / h)
    return [max(1, int(round(w * r))), max(1, int(round(h * r)))]


# ---------------- 磁盘缓存 ----------------
def cache_path(preset_name, chat, cat, name):
    d = os.path.join(CACHE_ROOT, preset_name, chat, cat)
    os.makedirs(d, exist_ok=True)
    return os.path.join(d, name)


def convert_cached(fp, cat, preset, chat, name):
    """带磁盘缓存的转换。返回 (relpath, bytes, ext, mime, (w, h) | None)。"""
    base = cache_path(preset["name"], chat, cat, os.path.splitext(name)[0])
    d = os.path.dirname(base)
    stem = os.path.basename(base)
    # 已有缓存：任意扩展名
    try:
        for fn in os.listdir(d):
            if fn.startswith(stem + ".") and not fn.endswith(".meta"):
                ext = fn[len(stem) + 1:]
                with open(os.path.join(d, fn), "rb") as f:
                    b = f.read()
                mime = {"webp": "image/webp", "mp3": "audio/mpeg", "jpg": "image/jpeg",
                        "jpeg": "image/jpeg", "png": "image/png", "gif": "image/gif"}.get(ext, "application/octet-stream")
                dims = _read_dims_meta(os.path.join(d, stem + ".meta"), b, cat)
                return fn, b, ext, mime, dims
    except Exception:
        pass
    r = convert_media(fp, cat, preset)
    b = r["bytes"]
    ext = r["ext"]
    out = stem + "." + ext
    with open(os.path.join(d, out), "wb") as f:
        f.write(b)
    dims = None
    if cat != "voices":
        dims = bytes_dims(b)
    # 记录来源信息方便统计（失败/回退情况）
    try:
        with open(os.path.join(d, stem + ".meta"), "w", encoding="utf-8") as f:
            json.dump({"note": r["note"], "orig": os.path.basename(fp),
                       "origBytes": os.path.getsize(fp), "outBytes": len(b),
                       "ext": ext, "dims": list(dims) if dims else None}, f, ensure_ascii=False)
    except Exception:
        pass
    return out, b, ext, r["mime"], dims


def _read_dims_meta(meta_path, b, cat):
    """读缓存里的 dims；老缓存没有时现场解码并回填。"""
    dims = None
    try:
        with open(meta_path, "r", encoding="utf-8") as f:
            meta = json.load(f)
        d = meta.get("dims")
        if d:
            dims = (int(d[0]), int(d[1]))
    except Exception:
        pass
    if dims is None and cat != "voices":
        dims = bytes_dims(b)
        if dims:
            try:
                meta = {}
                if os.path.exists(meta_path):
                    with open(meta_path, "r", encoding="utf-8") as f:
                        meta = json.load(f)
                meta["dims"] = list(dims)
                with open(meta_path, "w", encoding="utf-8") as f:
                    json.dump(meta, f, ensure_ascii=False)
            except Exception:
                pass
    return dims
