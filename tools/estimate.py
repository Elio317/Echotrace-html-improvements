# -*- coding: utf-8 -*-
r"""抽样估算 3 个画质预设下每个聊天的最终单文件体积。只读数据目录 + 写 <构建目录>/estimate.json。"""
import io, os, sys, json, time, collections
from concurrent.futures import ThreadPoolExecutor

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import conv

ROOT = os.environ.get("WX_EXPORT_HTML", r"<导出根>\html")
OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "estimate.json")
STATS = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "chat_stats.json")
SAMPLE_PER_GROUP = 10


def classify(fp):
    try:
        with open(fp, "rb") as f:
            h = f.read(32)
    except Exception:
        return "other"
    if h.startswith(b"\xff\xd8\xff"):
        return "jpeg"
    if h.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if h.startswith(b"GIF8"):
        return "gif"
    if h.startswith(b"RIFF") and h[8:12] == b"WEBP":
        return "webp"
    if h.startswith(b"wxgf"):
        return "wxgf"
    if h.startswith(b"ID3") or h[0:1] == b"\xff":
        return "audio"
    return "other:" + h[:4].hex()


def list_groups(chat_dir):
    groups = collections.defaultdict(list)
    for cat in ("images", "emojis", "voices"):
        d = os.path.join(chat_dir, "media", cat)
        if not os.path.isdir(d):
            continue
        for fn in os.listdir(d):
            fp = os.path.join(d, fn)
            if not os.path.isfile(fp):
                continue
            sz = os.path.getsize(fp)
            if sz <= 0:
                continue
            groups[cat + ":" + classify(fp)].append((sz, fp))
    return groups


def pick_samples(items, n):
    items = sorted(items)
    if len(items) <= n:
        return items
    total = sum(s for s, _ in items)
    picks = []
    seen = set()
    cum = []
    acc = 0
    for s, fp in items:
        acc += s
        cum.append(acc)
    for k in range(n):
        target = total * (k + 0.5) / n
        # binary search
        lo, hi = 0, len(items) - 1
        while lo < hi:
            mid = (lo + hi) // 2
            if cum[mid] < target:
                lo = mid + 1
            else:
                hi = mid
        if lo not in seen:
            seen.add(lo)
            picks.append(items[lo])
    return picks


def main():
    with io.open(STATS, "r", encoding="utf-8") as f:
        stats = json.load(f)

    jobs = []  # (chat, cat, group, preset, fp, size)
    chat_groups = {}
    for st in stats:
        chat = st["folder"]
        cdir = os.path.join(ROOT, chat)
        groups = list_groups(cdir)
        chat_groups[chat] = {}
        for g, items in groups.items():
            gb = sum(s for s, _ in items)
            if gb < 2 * 1048576:
                chat_groups[chat][g] = {"n": len(items), "bytes": gb, "samples": []}
                continue
            cat = g.split(":")[0]
            samples = pick_samples(items, SAMPLE_PER_GROUP)
            chat_groups[chat][g] = {"n": len(items), "bytes": gb, "samples": [
                {"fp": fp, "size": s} for s, fp in samples]}
            for p in ("A", "B", "C"):
                for s, fp in samples:
                    jobs.append((chat, g, cat, p, fp, s))
        print("grouped", chat, {k: (v["n"], round(v["bytes"] / 1048576.0, 1)) for k, v in chat_groups[chat].items()})
        sys.stdout.flush()

    print("jobs", len(jobs))
    sys.stdout.flush()

    results = {}
    t0 = time.time()
    done = [0]

    def work(job):
        chat, g, cat, p, fp, sz = job
        t = time.time()
        try:
            r = conv.convert_media(fp, cat, conv.PRESETS[p])
            out = len(r["bytes"])
            note = r["note"]
        except Exception as e:
            out = sz
            note = "EXC:" + repr(e)[:80]
        return (chat, g, p, sz, out, note, time.time() - t)

    with ThreadPoolExecutor(max_workers=12) as ex:
        for res in ex.map(work, jobs):
            chat, g, p, sz, out, note, dt = res
            key = (chat, g, p)
            e = results.setdefault(key, {"orig": 0, "out": 0, "t": 0.0, "notes": collections.Counter()})
            e["orig"] += sz
            e["out"] += out
            e["t"] += dt
            e["notes"][note] += 1
            done[0] += 1
            if done[0] % 100 == 0:
                print("  %d/%d  %.0fs" % (done[0], len(jobs), time.time() - t0))
                sys.stdout.flush()

    # 汇总
    summary = []
    totals = {p: 0 for p in ("A", "B", "C")}
    for st in stats:
        chat = st["folder"]
        row = {"folder": chat, "msgs": st["msgs"], "htmlMB": st["htmlMB"],
               "groups": {}, "est": {}}
        for g, info in chat_groups[chat].items():
            per = {}
            for p in ("A", "B", "C"):
                e = results.get((chat, g, p))
                if not e or e["orig"] == 0:
                    per[p] = info["bytes"]
                else:
                    ratio = e["out"] / float(e["orig"])
                    per[p] = info["bytes"] * ratio
                if p == "A":
                    per["sampled"] = e is not None
                    per["noteA"] = dict(e["notes"]) if e else {}
            row["groups"][g] = {"n": info["n"], "MB": round(info["bytes"] / 1048576.0, 2), **{p: round(per[p]) for p in ("A", "B", "C")}}
            for p in ("A", "B", "C"):
                row["est"][p] = row["est"].get(p, 0) + per[p]
        for p in ("A", "B", "C"):
            media = row["est"][p]
            row["est"][p] = round(media / 1048576.0, 1)
            row["est"][p + "_html"] = round((media * 4.0 / 3.0) / 1048576.0 + st["htmlMB"], 1)
            totals[p] += row["est"][p + "_html"]
        summary.append(row)

    out = {"summary": summary, "totals_html_MB": {p: round(v, 1) for p, v in totals.items()}, "raw": {
        "%s|%s|%s" % k: {"orig": v["orig"], "out": v["out"], "samples_s": round(v["t"], 2), "notes": dict(v["notes"])}
        for k, v in results.items()}}
    with io.open(OUT, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=1)

    print("\n=== 预估单文件 HTML 总大小 ===")
    print("preset | total MB")
    for p in ("A", "B", "C"):
        print("  %s    | %8.1f MB" % (p, totals[p]))
    print("\nper chat (A/B/C, MB):")
    for row in summary:
        print("  %-20s %8.1f %8.1f %8.1f   (原 html %.1f)" % (row["folder"], row["est"]["A_html"], row["est"]["B_html"], row["est"]["C_html"], row["htmlMB"]))
    print("WROTE", OUT, "%.0fs" % (time.time() - t0))


if __name__ == "__main__":
    main()
