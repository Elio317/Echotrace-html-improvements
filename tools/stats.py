# -*- coding: utf-8 -*-
"""统计 html 文件夹下 15 个聊天的媒体引用、格式与体积。只读。"""
import io, os, re, json, sys, collections

ROOT = os.environ.get("WX_EXPORT_HTML", r"<导出根>\html")
OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "chat_stats.json")


def read_html(path):
    with io.open(path, "r", encoding="utf-8", newline="") as f:
        return f.read()


def sniff(fp):
    try:
        with open(fp, "rb") as f:
            h = f.read(32)
        return h
    except Exception as e:
        return b"ERR:" + str(e).encode("utf-8", "replace")


def classify(header, ext):
    if header.startswith(b"\xff\xd8\xff"):
        return "jpeg"
    if header.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if header.startswith(b"GIF8"):
        return "gif"
    if header.startswith(b"RIFF") and header[8:12] == b"WEBP":
        return "webp"
    if header.startswith(b"wxgf"):
        return "wxgf"
    if header[4:8] in (b"ftyp",):
        return "mp4"
    if header.startswith(b"ID3") or header[0:1] == b"\xff":
        return "audio"
    if header.startswith(b"\x00\x00\x00"):
        return "iso_bmff?"
    return "other:" + header[:8].hex()


def main():
    chats = []
    for name in sorted(os.listdir(ROOT)):
        d = os.path.join(ROOT, name)
        if not os.path.isdir(d):
            continue
        htmls = [f for f in os.listdir(d) if f.lower().endswith(".html")]
        if len(htmls) != 1:
            print("SKIP (html count=%d): %s" % (len(htmls), name))
            continue
        chats.append((name, os.path.join(d, htmls[0])))

    result = []
    for name, hpath in chats:
        info = {"folder": name, "html": os.path.basename(hpath), "htmlMB": round(os.path.getsize(hpath) / 1048576.0, 2)}
        data = read_html(hpath)
        info["chars"] = len(data)
        m = re.search(r"const messagesData = (\[.*?\]);\s*\n", data, re.S)
        if not m:
            print("ERROR messagesData:", name)
            continue
        js = m.group(1)
        msgs = json.loads(js)
        info["msgs"] = len(msgs)
        # 日期范围
        if msgs:
            info["dateRange"] = [msgs[0]["date"], msgs[-1]["date"]]
        # avatar
        am = re.search(r"const avatarIndex = (\{.*?\});\s*\n", data, re.S)
        info["avatarIndexLen"] = len(am.group(1)) if am else 0
        # 内容模式统计
        pat = collections.Counter()
        kat = collections.Counter()
        uniq = collections.OrderedDict()
        for msg in msgs:
            c = msg.get("content") or ""
            if "message-media" not in c and "<video" not in c and "file" not in c:
                continue
            for tag, attrs in re.findall(r"<(img|audio|video|a)\b([^>]*)>", c):
                pat[tag] += 1
            for cls in re.findall(r'class="([^"]*)"', c):
                pat["class:" + cls] += 1
            for cat, fn in re.findall(r"(media/(?:images|emojis|voices)/)([^\"'<>)]+)", c):
                key = cat + fn
                if key not in uniq:
                    uniq[key] = 0
                uniq[key] += 1
        info["patterns"] = dict(pat)
        # 统计每个文件的尺寸/类型
        per_type = collections.Counter()
        per_type_bytes = collections.Counter()
        per_cat = collections.Counter()
        per_cat_bytes = collections.Counter()
        missing = []
        for key in uniq:
            fp = os.path.join(os.path.dirname(hpath), key)
            if not os.path.exists(fp):
                missing.append(key)
                continue
            sz = os.path.getsize(fp)
            cat = key.split("/")[1]
            hdr = sniff(fp)
            t = classify(hdr, os.path.splitext(fp)[1].lower())
            per_type[cat + ":" + t] += 1
            per_type_bytes[cat + ":" + t] += sz
            per_cat[cat] += 1
            per_cat_bytes[cat] += sz
        info["uniq_counts"] = dict(per_cat)
        info["uniq_MB"] = {k: round(v / 1048576.0, 2) for k, v in per_cat_bytes.items()}
        info["type_counts"] = dict(per_type)
        info["type_MB"] = {k: round(v / 1048576.0, 2) for k, v in per_type_bytes.items()}
        info["missing"] = missing[:20]
        info["missingCount"] = len(missing)
        # gif 帧数
        gif_frames = 0
        gif_files = 0
        try:
            from PIL import Image
            Image.MAX_IMAGE_PIXELS = None
            for key in uniq:
                if key.lower().endswith(".gif"):
                    fp = os.path.join(os.path.dirname(hpath), key)
                    if os.path.exists(fp):
                        try:
                            im = Image.open(fp)
                            gif_frames += getattr(im, "n_frames", 1)
                            gif_files += 1
                        except Exception:
                            pass
        except Exception as e:
            info["gifErr"] = str(e)
        info["gifFiles"] = gif_files
        info["gifFrames"] = gif_frames
        result.append(info)
        print("%-22s msgs=%-7d uniq=%s MB=%s html=%.1fMB" % (
            name, info["msgs"],
            info["uniq_counts"], info["uniq_MB"], info["htmlMB"]))
        sys.stdout.flush()

    with io.open(OUT, "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False, indent=1)
    print("WROTE", OUT)


if __name__ == "__main__":
    main()
