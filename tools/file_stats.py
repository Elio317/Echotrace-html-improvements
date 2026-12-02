# 统计每个聊天文件消息对应到的文件大小分布（用于决定内嵌阈值）
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
sys.stdout.reconfigure(encoding="utf-8", errors="replace")
import build  # noqa: E402

JSON_DIR = os.environ.get("WX_EXPORT_JSON", r"<导出根>\json")
HTML_DIR = os.environ.get("WX_EXPORT_HTML", r"<导出根>\html")


def chat_key(name):
    return name.rsplit("_", 1)[0]


json_map = {}
for d in os.listdir(JSON_DIR):
    p = os.path.join(JSON_DIR, d)
    if os.path.isdir(p):
        json_map[chat_key(d)] = p

BUCKETS = [0.5, 1, 2, 5, 10, 20, 50]


def fmt(n):
    return "%.1f" % (n / 1048576.0)


for d in sorted(os.listdir(HTML_DIR)):
    if d == "单文件版":
        continue
    p = os.path.join(HTML_DIR, d)
    if not os.path.isdir(p):
        continue
    jd = json_map.get(chat_key(d))
    if not jd:
        print(d, "no json")
        continue
    jf = None
    for f in os.listdir(jd):
        if f.endswith(".json") and not f.startswith("_"):
            jf = os.path.join(jd, f)
            break
    if not jf:
        print(d, "no json")
        continue
    data = json.load(open(jf, encoding="utf-8"))
    msgs = data.get("messages") or []
    fm = build.collect_file_messages(msgs)
    sizes = []
    unmatched = 0
    for idx, name in fm.items():
        month = msgs[idx]["formattedTime"][:7]
        hit = build.match_file(name, month)
        if not hit:
            unmatched += 1
            continue
        sizes.append(hit[2])
    total = sum(sizes)
    line = "%-22s msgs=%-4d matched=%-4d unmatched=%-3d total=%8sMB" % (
        d.split("_")[0], len(fm), len(sizes), unmatched, fmt(total))
    for b in BUCKETS:
        cap = b * 1048576
        line += "  <=%gMB:%s" % (b, fmt(sum(s for s in sizes if s <= cap)))
    print(line)
