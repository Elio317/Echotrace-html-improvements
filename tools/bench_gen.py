# -*- coding: utf-8 -*-
"""生成用于测量「巨型单文件 HTML 打开耗时」的基准文件。"""
import os, sys

OUT_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "bench")
CHUNK_BYTES = 8 * 1024 * 1024
BASE64_PER_CHUNK = len(__import__("base64").b64encode(os.urandom(16)))  # 24 chars per 16 bytes


def gen(target_mb):
    os.makedirs(OUT_DIR, exist_ok=True)
    path = os.path.join(OUT_DIR, "bench_%d.html" % target_mb)
    target_bytes = target_mb * 1024 * 1024
    payload = __import__("base64").b64encode(os.urandom(CHUNK_BYTES)).decode("ascii")
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        f.write('<!DOCTYPE html>\n<html lang="zh-CN">\n<head>\n<meta charset="UTF-8">\n<title>bench</title>\n')
        f.write("<style>body{margin:0;font-family:sans-serif}.m{height:60px;border-bottom:1px solid #ddd}</style>\n</head>\n<body>\n")
        f.write('<div class="messages" id="messages-container"><div id="w"></div></div>\n')
        f.write('<script>const MEDIA_CHUNKS=[];const MEDIA_CHUNK_LENS=[];const t0=performance.now();</script>\n')
        n = 0
        size = 0
        while size < target_bytes:
            f.write('<script>MEDIA_CHUNKS.push(%s);MEDIA_CHUNK_LENS.push(%d);</script>\n' % ("'" + payload + "'", CHUNK_BYTES))
            size += len(payload) + 80
            n += 1
        # 模拟：解码 3 个 chunk + 渲染 400 条消息
        f.write("""<script>
const t1=performance.now();
let decoded=0;
for(let i=0;i<3;i++){const b=atob(MEDIA_CHUNKS[i]);const u=new Uint8Array(b.length);for(let j=0;j<b.length;j++)u[j]=b.charCodeAt(j);decoded+=u.length;}
const t2=performance.now();
let html="";
for(let i=0;i<400;i++)html+='<div class="m">消息 '+i+'</div>';
document.getElementById("w").innerHTML=html;
const t3=performance.now();
document.title = JSON.stringify({parseMs:Math.round(t1-t0),decode3Ms:Math.round(t2-t1),render400Ms:Math.round(t3-t2),chunks:MEDIA_CHUNKS.length,memMB:Math.round((performance.memory?performance.memory.usedJSHeapSize:0)/1048576)});
</script>
""")
        f.write("</body>\n</html>\n")
    print("WROTE", path, "chunks=", n, "MB=%.1f" % (os.path.getsize(path) / 1048576.0))


if __name__ == "__main__":
    for mb in (int(x) for x in sys.argv[1:]):
        gen(mb)
