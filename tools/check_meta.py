# 校验：每个单文件 HTML 内 content 引用的媒体路径是否都能在 MEDIA_META 找到（否则运行时会留相对路径=破图）
import json
import os
import re

DIR = os.environ.get("WX_OUT_DIR", r"<导出根>\html\单文件版")
REF_RE = re.compile(r'src="(media/(?:images|emojis|voices)/[^"]+)"')

for name in sorted(os.listdir(DIR)):
    if not name.lower().endswith(".html"):
        continue
    p = os.path.join(DIR, name)
    meta = None
    refs = set()
    with open(p, "r", encoding="utf-8", errors="replace") as f:
        for line in f:
            if line.startswith("    var MEDIA_META = "):
                meta = json.loads(line[len("    var MEDIA_META = "):].strip().rstrip(";"))
            elif line.startswith("    const messagesData = "):
                data = json.loads(line[len("    const messagesData = "):].strip().rstrip(";"))
                for m in data:
                    if m.get("isMedia"):
                        refs.update(REF_RE.findall(m.get("content") or ""))
    missing = sorted(refs - set(meta or {}))
    unused = sorted(set(meta or {}) - refs)
    print("%-24s refs=%-5d meta=%-5d missing=%d unused=%d %s" % (
        name, len(refs), len(meta or {}), len(missing), len(unused),
        ("MISSING:" + ",".join(missing[:3]) + (" ..." if len(missing) > 3 else "")) if missing else "OK"))
