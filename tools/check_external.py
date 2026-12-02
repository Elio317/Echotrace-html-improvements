# 检查单文件 HTML 是否引用了外部资源（http/https/protocol-relative），确保真正可离线
import os
import re

DIR = os.environ.get("WX_OUT_DIR", r"<导出根>\html\单文件版")
PAT = re.compile(r'(?:src|href)=["\']((?:https?:)?//)')


def main():
    for name in sorted(os.listdir(DIR)):
        if not name.lower().endswith(".html"):
            continue
        p = os.path.join(DIR, name)
        n = 0
        samples = []
        with open(p, "r", encoding="utf-8", errors="replace") as f:
            for line in f:
                for m in PAT.finditer(line):
                    n += 1
                    if len(samples) < 3:
                        samples.append(m.group(0)[:60])
        print("%-24s external_refs=%d %s" % (name, n, samples))


if __name__ == "__main__":
    main()
