// 批量验证 `html\单文件版` 下所有单文件 HTML，汇总 loadMs/体积/媒体/错误
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const DIR = process.env.WX_OUT_DIR || path.join(__dirname, "..", "..", "html", "单文件版");
const VERIFY = path.join(__dirname, "verify.js");
const files = fs.readdirSync(DIR).filter((f) => f.toLowerCase().endsWith(".html")).sort();
const results = [];
for (const f of files) {
  const fp = path.join(DIR, f);
  const mb = (fs.statSync(fp).size / 1048576).toFixed(1);
  console.error("\n========== VERIFY", f, mb + "MB", "==========");
  const r = spawnSync(process.execPath, [VERIFY, fp], { encoding: "utf8", timeout: 600000, maxBuffer: 64 * 1024 * 1024 });
  const log = path.join(__dirname, "..", "logs", "verify_" + f.replace(/[^\w\u4e00-\u9fa5]+/g, "_") + ".log");
  fs.writeFileSync(log, (r.stdout || "") + "\n[stderr]\n" + (r.stderr || ""));
  let out = null;
  try { out = JSON.parse(r.stdout); } catch (e) {}
  if (!out) { results.push({ file: f, mb, error: (r.stderr || "").slice(-300) }); continue; }
  const c = out.checks;
  results.push({
    file: f, mb, loadMs: out.loadMs,
    total: c.basic && c.basic.total, imgs: c.basic && c.basic.imgs,
    imgsDecoded: c.basic && c.basic.imgsDecoded, imgsBroken: c.basic && c.basic.imgsBroken,
    jumpFirst: c.jumpFirst && c.jumpFirst.scrollTop === 0,
    search: c.search && (c.search.count || ""),
    searchHl: c.search && c.search.highlighted,
    searchNextHl: c.searchNext && c.searchNext.highlighted,
    dateJump: c.dateJump && c.dateJump.btn,
    mediaJump: c.mediaJump && (c.mediaJump.decoded + "/" + c.mediaJump.imgs),
    lightbox: c.lightbox && c.lightbox.opened,
    voice: c.voice && (c.voice.skip ? "skip" : (c.voice.found && c.voice.downloadLink ? "ok" : "BAD")),
    theme: c.theme && c.theme.restored,
    menu: c.menu && c.menu.open && c.menu.closed,
    backBottom: c.backBottom && c.backBottom.atBottom,
    heapMB: c.memory && c.memory.heapMB,
    errors: (c.errors || []).length, consoleErrors: (c.consoleErrors || []).length, logErrors: (c.logErrors || []).length,
  });
}
fs.writeFileSync(path.join(__dirname, "..", "verify_all.json"), JSON.stringify(results, null, 1));
console.log(JSON.stringify(results, null, 1));
