# -*- coding: utf-8 -*-
"""检查 15 个原始 HTML 的模板一致性（锚点行号、样式块行数、数据行位置）。只读。"""
import io, os, sys, re

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

ROOT = os.environ.get("WX_EXPORT_HTML", r"<导出根>\html")
MARK = ['<style>', '</style>', '<body>', '<div class="container">',
        '<div class="header">', '</header>', '<div class="messages"', 'id="messages-container"',
        'class="scroll-to-bottom"', '<script>', 'const messagesData', 'const avatarIndex',
        'const INITIAL_BATCH', 'loadInitialMessages();']


def find(lines, needle, start=0):
    for i in range(start, len(lines)):
        if needle in lines[i]:
            return i
    return -1


def main():
    dirs = sorted(d for d in os.listdir(ROOT) if os.path.isdir(os.path.join(ROOT, d)))
    print("dirs:", len(dirs))
    ref = None
    for d in dirs:
        p = os.path.join(ROOT, d)
        htmls = [f for f in os.listdir(p) if f.lower().endswith(".html")]
        if len(htmls) != 1:
            print("SKIP (html=%d) %s" % (len(htmls), d))
            continue
        fp = os.path.join(p, htmls[0])
        with io.open(fp, "r", encoding="utf-8", newline="") as f:
            text = f.read()
        lines = text.split("\n")
        idx = {}
        for mk in MARK:
            idx[mk] = find(lines, mk)
        # style 块行数、header 块范围
        so, sc = idx['<style>'], idx['</style>']
        cont = idx['<div class="container">']
        msgs = idx['<div class="messages"']
        scr = idx['<script>']
        md = idx['const messagesData']
        av = idx['const avatarIndex']
        ib = idx['const INITIAL_BATCH']
        li = find(lines, 'loadInitialMessages();', ib if ib > 0 else 0)
        # script 结束行
        se = -1
        for i in range(li, len(lines)):
            if lines[i].strip() == '</script>':
                se = i
                break
        info = dict(folder=d, lines=len(lines), chars=len(text),
                    style=(so, sc, sc - so + 1), container=cont, messages=msgs,
                    script=scr, data=md, avatar=av, initbatch=ib, loadinit=li, scriptend=se,
                    html_close=find(lines, '</html>'),
                    header_gap=cont, msg_gap=msgs - cont)
        print("%-28s lines=%-4d style=%s container/msgs/script=%s/%s/%s data/avatar=%s/%s init=%s load=%s se=%s close=%s" % (
            d, len(lines), info["style"], cont, msgs, scr, md, av, ib, li, se, info["html_close"]))
        if ref is None:
            ref = info
        else:
            diffs = [k for k in ("style", "data", "avatar", "initbatch", "loadinit", "scriptend", "html_close")
                     if ref[k] != info[k]]
            if diffs:
                print("   DIFF vs first:", {k: (ref[k], info[k]) for k in diffs})


if __name__ == "__main__":
    main()
