# 校验文件消息内嵌：messagesData 中 [文件] 消息 与 FILE_META 是否一一对应，
# 且 FILE_META 中已内嵌的 key 都能在 MEDIA_META 找到、长度一致。
import html
import json
import os
import sys

sys.stdout.reconfigure(encoding="utf-8", errors="replace")

DIR = os.environ.get("WX_OUT_DIR", r"<导出根>\html\单文件版")
PREFIX_MSG = "    const messagesData = "
PREFIX_META = "    var FILE_META = "
PREFIX_MEDIA = "    var MEDIA_META = "


def load_lines(path):
    out = {}
    with open(path, "r", encoding="utf-8", errors="replace") as f:
        for line in f:
            if line.startswith(PREFIX_MSG):
                out["messages"] = json.loads(line[len(PREFIX_MSG):].strip().rstrip(";"))
            elif line.startswith(PREFIX_META):
                out["filemeta"] = json.loads(line[len(PREFIX_META):].strip().rstrip(";"))
            elif line.startswith(PREFIX_MEDIA):
                out["media"] = json.loads(line[len(PREFIX_MEDIA):].strip().rstrip(";"))
            if len(out) == 3:
                break
    return out


for name in sorted(os.listdir(DIR)):
    if not name.lower().endswith(".html"):
        continue
    p = os.path.join(DIR, name)
    d = load_lines(p)
    msgs = d.get("messages") or []
    fm = d.get("filemeta") or {}
    mm = d.get("media") or {}
    expect = {}
    for i, m in enumerate(msgs):
        if not m.get("isMedia") and str(m.get("content") or "").startswith("[文件]"):
            expect[str(i)] = html.unescape((m.get("content") or "")[len("[文件]"):]).strip()
    missing = [k for k in expect if k not in fm]
    extra = [k for k in fm if k not in expect]
    name_bad = [k for k in expect if k in fm and fm[k][0] != expect[k]]
    embedded = [k for k in fm if fm[k] and len(fm[k]) > 2 and fm[k][2]]
    bad_key = [k for k in embedded if fm[k][2] not in mm]
    bad_len = [k for k in embedded if fm[k][2] in mm and mm[fm[k][2]][1] != fm[k][1]]
    nbytes = sum(fm[k][1] for k in embedded)
    print("%-24s fileMsgs=%-4d meta=%-4d embedded=%-4d bytes=%6.1fMB missing=%d extra=%d nameBad=%d badKey=%d badLen=%d %s" % (
        name, len(expect), len(fm), len(embedded), nbytes / 1048576.0,
        len(missing), len(extra), len(name_bad), len(bad_key), len(bad_len),
        "OK" if not (missing or extra or name_bad or bad_key or bad_len) else "CHECK"))
    if missing:
        print("   missing idx:", missing[:5])
    if name_bad:
        print("   name mismatch:", [(k, fm[k][0], expect[k]) for k in name_bad[:3]])
