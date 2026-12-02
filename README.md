# 微信聊天记录「单文件离线 HTML」改造手册（AI 接管版）

![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)

> **用途**：把微信聊天记录导出目录（每个群/联系人一个 HTML + `media/` 文件夹）改造为**单个 HTML 文件**——消息、图片、表情（含动图）、语音、文件附件全部内嵌，双击即开、完全离线、不依赖任何外部目录，且保留搜索、日期跳转、灯箱、主题、虚拟滚动等增强功能。
>
> **读者**：后续接手此任务的 AI / 开发者。读完本手册 + 查看 `tools/` 源码即可继续。
>
> **隐私说明**：本手册不含任何聊天名、联系人名、微信 ID、头像、消息内容、附件文件名等隐私信息；所有示例均以占位符表示。脚本本身也不含聊天内容。

> **一句话**：把 echotrace 导出的原始聊天记录 HTML，改造成「一个人一个文件、双击即开、断网可用、几万条消息也不卡」的离线存档。

## 背景：原版 HTML 有什么问题

- 😵 **越大越卡**：单个 HTML 10–20MB，所有消息一次性渲染 + 无限滚动，翻到后面滚轮越来越迟滞；
- 🔍 **没有搜索**：想找一句话只能靠手翻；
- 📅 **没有日期跳转**：几万条消息里定位某一天几乎不可能；
- 🖼️ **媒体是散装的**：图片/表情/语音放在 `media/` 目录，复制时漏掉或移动位置就全是破图；大量微信 `wxgf`（HEVC）图片在浏览器里根本显示不出来；
- 📎 **文件收不回来**：文件消息只显示一行 `[文件] xxx`，和 `file/` 目录里的原文件对不上，也没有下载按钮；
- 🖱️ 加上虚拟列表后还容易出现**滚轮失控**（浏览器滚动锚定与 DOM 重建冲突）。

## 改进后能做到

- ✅ **真正的单文件**：消息、图片、GIF 表情、语音、文件附件全部内嵌进 HTML，拷走一个文件即可，断网/换电脑双击就开；
- 🚀 **大文件也能开**：虚拟窗口渲染 + 媒体按需解码，实测 200MB 约 2 秒、1GB 约 8 秒、3.9GB 约 30 秒；
- 🔎 **全文搜索**：结果计数 + 上/下一条高亮跳转；
- 📅 日期跳转、🖼️ 图片灯箱与下载、🎵 语音播放与下载、🌙 深色主题；
- 📄 文件消息变成卡片：**文件名可复制、可直接下载原文件**；
- 🖱️ 滚轮/触控板逐格精确滚动（有回归脚本兜底）；
- 🧰 全流程脚本化：勘察 → 转换 → 构建 → 验证 → 打包，新导出照 Checklist 跑即可复现。

---

## 0. TL;DR（新导出后的最短路径）

> **仓库内容**：`README.md`（本手册）+ `tools/`（20 个构建/验证脚本）+ `requirements.txt` + `.gitignore`。聊天数据一律不入库；脚本内的导出根/参考文件路径用环境变量或 `<导出根>` 占位符表示，首次使用先按 §2.1 配置。

```bat
:: 1) 先改 tools 里的路径常量（见 §2.1），然后只读勘察
python tools\check_template.py          :: 确认原始 HTML 模板结构一致
python tools\stats.py                   :: 媒体数量/格式/体积统计

:: 2) 单聊试跑（推荐挑最小的聊天）
python tools\build.py --preset A --chats "<聊天关键字>" --limit 1
node tools\verify.js "<输出目录>\<聊天名>.html"

:: 3) 全量构建 + 全量验证
python tools\build.py --preset A --chats all
node tools\verify_all.js

:: 4) 附件过大、打开太慢时，另出一套轻量版（附件不内嵌、可复制文件名）
python tools\build.py --preset A --no-files --out-dir "<导出根>\html\轻量版" --manifest build_manifest_light.json --chats "<关键字列表>"
::    批量验证轻量版：复制 verify_all.js 为 verify_all_light.js，把 DIR 指向轻量版目录即可

:: 5) 收尾说明文档
python tools\make_readme.py
```

> 构建 = **两遍**：先写 HTML（分块内嵌媒体），再 headless Chrome 测每条消息精确行高，再把行高注入同一文件（脚本内部自动完成，无需手动第二步）。

---

## 1. 输入 / 输出约定

### 1.1 典型导出结构（输入，**只读**）

```
<导出根>/
├─ html/
│  ├─ <聊天A>/<聊天A>.html          # 微信导出原始 HTML（约 812 行、结构固定）
│  │   └─ media/
│  │      ├─ images/   xxx.jpg/png/gif ...   # 部分 .jpg 实为微信 wxgf(裸 HEVC) 文件
│  │      ├─ emojis/   xxx.gif/png/jpg ...   # 表情，含动图
│  │      └─ voices/   xxx.mp3
│  └─ ...
├─ file/                            # 可选：接收/发送的文件附件
│  └─ YYYY-MM/<原文件名>            # 按月份分目录，文件名保持原样
├─ json/                            # 可选：更完整的消息 JSON（含 type/localType，便于识别文件消息）
│  └─ <聊天>/<聊天>.json
└─ video/                           # 可选：视频（文件名是哈希，无法可靠对应消息，默认不处理）
```

要点：

- 原始 HTML 的 `messagesData` 是**一行超长 JSON 数组**；`avatarIndex` 是另一行。**不要整行读入内存再打印**，会撑爆工具输出；构建脚本用流式处理。
- 原始 HTML 结构高度一致（本项目样本 15 个文件均为 812 行）：`<style>`、`</style>`、`<body>`、`<div class="container">`、`<div class="messages" id="messages-container">`、`<script>`、`const messagesData`、`const avatarIndex`、`const INITIAL_BATCH`、`loadInitialMessages();` 等锚点位置稳定。用 `check_template.py` 复核。
- `messagesData` 每条消息字段：`date`、`time`、`timeTooltip`、`isSend`、`isMedia`、`content`（**已 HTML 转义**的 HTML 片段）、`senderName`、`timestamp`。
- 媒体引用只有三种形态：`<img class="message-media image" src="media/images/x.ext">`、`<img class="message-media emoji" src="media/emojis/x.ext">`、`<audio class="message-media voice" controls src="media/voices/x.mp3"></audio>`。
- 文件消息是纯文本：`[文件] 原文件名.ext`（不是媒体，HTML 原本只显示文字、拿不到文件）。
- 视频消息只有 `[视频 N秒]` 文本；`video/` 下文件名是哈希，**无法可靠匹配**，默认不内嵌（如要支持需换思路，例如按时间近邻 + 文件大小匹配，误配风险高）。

### 1.2 输出（写）

```
<导出根>/html/
├─ 单文件版/                        # 完整版：媒体+文件附件全部内嵌
│  ├─ <聊天A>.html                  # 单文件，可独立拷走
│  ├─ ...
│  └─ _使用说明.md
└─ 轻量版（附件未内嵌）/            # 可选：附件不内嵌（文件卡片仍可复制文件名）
   ├─ <聊天>.html
   └─ _说明.md
```

**绝对要求**：输出到**新目录**，绝不覆盖/修改原始导出（原始 HTML、media、file 都不动）。构建脚本默认输出到 `<导出根>/html/单文件版/`。

### 1.3 硬约束

- 单文件必须 **file:// 双击可开**，无任何 `http(s)` 引用、无字体/背景图外链。
- 打开后滚动/搜索/跳转必须即时；不能因为内嵌几百 MB 媒体而卡顿（靠虚拟列表 + 按需解码）。
- 大文件（>1GB）要接受“打开时解析慢、内存高”的物理代价，并提供轻量版备选。
- 原始导出目录只读；所有缓存/中间产物放独立构建目录（建议 `<构建目录>/cache`、`/tmp`、`/logs`）。

---

## 2. 环境依赖

| 依赖 | 版本（实测） | 用途 |
|---|---|---|
| Windows | 10/11 64 位 | 路径/编码假设均为 Windows |
| Python | 3.14 + **Pillow** | 图片转换、模板拼装、校验 |
| Node.js | 24 | headless Chrome 驱动（CDP）、验证器 |
| Chrome | 158（或较新 64 位） | 无头测量行高、验证、截图 |
| ffmpeg | 需带 `libwebp`、`libwebp_anim`、`libmp3lame`、`libopus` | wxgf(HEVC) 解码、音频转码（**无 ffprobe 也可**） |

ffmpeg 检查：`ffmpeg -version` 看 configuration 里是否含上述库。Windows 上可用任意带完整编码器的构建（例如某音频处理软件自带的 `ffmpeg.exe`）；脚本里 `ffmpeg` 路径写死在该软件安装目录时，新机器需改成自己的路径（见 §2.1）。

磁盘：输入媒体约 8GB 时，构建目录约 2.5GB（转换缓存可删）、输出完整版约 9.3GB —— 预留 3 倍输入空间。

### 2.1 必须修改的常量（换新导出/新机器时）

| 文件 | 常量 | 含义 / 改法 |
|---|---|---|
| `tools/build.py` | `ROOT` | 导出根下 `html` 目录；可用环境变量 `WX_EXPORT_HTML` 覆盖 |
| `tools/build.py` | `FILE_ROOT` | 附件目录；环境变量 `WX_EXPORT_FILE`；没有可留空并全部当未匹配 |
| `tools/build.py` | `REF_HTML` | **已完成改造的参考 HTML**（见 §4.3），必填；环境变量 `WX_REF_HTML` |
| `tools/build.py` | `APP_JS_PATH` | 默认 `tools/app.js`，一般不用改 |
| `tools/build.py` | `OUT_DIR` | 默认 `ROOT/单文件版`，可用 `--out-dir` 覆盖 |
| `tools/build.py` | `MANIFEST_PATH` | `build_manifest.json` 输出位置，可用 `--manifest` 覆盖 |
| `tools/build.py` | `CHUNK_SIZE = 8*1024*1024` | base64 数据块大小；勿随意改小（块太多会拖慢打开） |
| `tools/build.py` | `FILE_CAP_MB` / `NO_FILES` | 附件内嵌阈值（MB，0=全内嵌）/ 轻量模式，可用 `--file-cap`、`--no-files` 覆盖 |
| `tools/conv.py` | `FFMPEG` | ffmpeg.exe 路径；环境变量 `FFMPEG` 覆盖，默认 `C:\ffmpeg\bin\ffmpeg.exe` |
| `tools/conv.py` | `CACHE_ROOT` | 转换缓存目录，默认在仓库上一级的 `cache/`（勿提交） |
| `tools/conv.py` | `PRESETS` | 画质档 A/B/C，见 §4.2 |
| `tools/check_*.py` | `DIR` / `ROOT` | 指向输出目录/导出根；环境变量 `WX_OUT_DIR`、`WX_EXPORT_HTML` 覆盖 |
| `tools/verify_all.js` | `DIR` | 批量验证目录；环境变量 `WX_OUT_DIR` 覆盖 |
| `tools/file_stats.py` | `JSON_DIR`、`HTML_DIR` | 环境变量 `WX_EXPORT_JSON`、`WX_EXPORT_HTML` |
| `tools/make_readme.py` | `OUT`、`OUT_LIGHT` 等 | 环境变量 `WX_OUT_DIR`、`WX_LIGHT_DIR` |

> 所有脚本内的中文注释均为 UTF-8 无 BOM、LF 行尾。**不要用 PowerShell 的 `Get-Content -Raw | Set-Content` 改这些文件**：会乱码并吞换行（详见 §7）。

---

## 3. 架构总览

```
┌────────────── 原始导出（只读） ──────────────┐
│ html/<聊天>.html + media/{images,emojis,voices} │
│ file/YYYY-MM/<文件> （可选）                  │
└───────────────────────┬──────────────────────┘
                        ▼
[1] 勘察（stats/check_template/estimate/file_stats）
                        ▼
[2] 媒体转换 conv.py：wxgf→WebP、GIF→动图WebP、图→WebP、mp3→32k
     └ 结果缓存 <构建目录>/cache/<preset>/<聊天>/<类别>/<原名>.*
                        ▼
[3] 模板改造+拼装 build.py（第一遍）
     raw 头部 + 参考 `<style>` + raw header + 参考 toolbar/lightbox 区
     + 原始 messagesData / avatarIndex（流式） + 媒体分块 <script> + app.js
                        ▼
[4] 精确行高 measure_heights.js（headless Chrome 逐条量）
     └> inject 回同一文件（HEIGHTS_DATA）
                        ▼
[5] 验证 verify.js / verify_all.js / wheel_test.js / check_*.py
                        ▼
[6] 说明文档 make_readme.py
                        ▼
              单文件版/<聊天>.html（可拷走）
```

---

## 4. 阶段详解

### 4.1 勘察（只读）

| 工具 | 作用 | 关键输出 |
|---|---|---|
| `stats.py` | 遍历 html，统计每聊天消息数、媒体引用数、磁盘大小、格式分布、动图帧数、头像体积 | `<构建目录>/chat_stats.json` |
| `check_template.py` | 检查原始 HTML 锚点行号/样式块行数是否一致（改造按钮的前提） | 每个文件各锚点 0-based 行号 |
| `estimate.py` | 抽样估算 A/B/C 三档输出体积（每组按字节分位采样 10 个真实转换） | `<构建目录>/estimate.json` |
| `file_stats.py` | 按“≤0.5/1/2/5/10/20/50MB/全部”统计每个聊天附件体积分布（依赖 build.py 的匹配函数与 json/） | 打印表格，用于定 `--file-cap` |

重点判读：

- **wxgf 占比**：`PIL` 打不开的 `.jpg`（文件头 `77 78 67 66 13 00 02 00` = "wxgf"）是裸 HEVC，必须 ffmpeg 解码（见 §4.2）。它们的压缩率反常（HEVC 编码效率高，转 WebP 后体积可能升到 **约 1.2 倍**，不要按普通图片估）。
- **GIF 表情是大头**：动图转 animated WebP（240px/≤140 帧）可到原体积 ~18%。
- **头像 base64**：`avatarIndex` 体积可达数 MB（群聊），必须压缩到小尺寸再内嵌（默认 128px WebP q80），否则运行时转 blob 会浪费内存。

### 4.2 媒体转换规则（`conv.py`）

`PRESETS`（输出单文件体积的档位；样例 8GB 媒体分别得 ~1.16GB / ~0.87GB / ~0.63GB 原始估算，真实完成版因 wxgf/动图偏差略高）：

| 档 | 图片 最长边/q | wxgf 最长边/q | 动图 最长边/q/帧数 | 语音 |
|---|---|---|---|---|
| A 高清 | 1600 / 80 | 1600 / 78 | 240 / 76 / ≤140 帧 | 32kbps mono 24kHz |
| B 均衡 | 1280 / 76 | 1280 / 74 | 240 / 72 / ≤120 帧 | 32kbps |
| C 紧凑 | 1024 / 72 | 1024 / 70 | 200 / 68 / ≤100 帧 | 24kbps |

转换规则（`convert_media(fp, cat, preset)`）：

1. **wxgf（裸 HEVC）**：读字节找 HEVC 起始码 `00 00 00 01 40 01`（VPS），从该处截取 → `ffmpeg -f hevc -i pipe:0 -frames:v 1 -f image2pipe -c:v png -` 解码首帧 → Pillow 缩放 → WebP。
2. **多帧 JPEG（MPO）**：Pillow 打开取首帧后按普通图片处理。
3. **GIF（emoji）**：`ImageSequence` 逐帧，帧数上限、每帧时长 clamp 20~500ms，透明帧保留 alpha，存 animated WebP（`save_all + append_images + allow_mixed=True`）。
4. **静态图**：缩放（不放大）→ WebP；若原图已 ≤ maxside 且 WebP 没有明显更小，则**保留原图**（省体积、保质量）。
5. **语音**：libmp3lame 单声道、24kHz、目标码率 32k（C 档 24k）。
6. **失败兜底**：转换异常 → 原文件直接内嵌；仍失败 → 生成 320×160 灰色占位 WebP（构建日志 `failed=N` 应始终为 0）。
7. **缓存**：`<构建目录>/cache/<preset>/<聊天>/<类别>/<原名>.<ext>` + `.meta`（记录转换说明、原字节、原始尺寸 `dims`，供行高/布局使用）。重复构建直接命中，全量重建可从分钟级降到秒级（媒体不变时）。

### 4.3 模板改造与拼装（`build.py`）

#### 4.3.1 参考 HTML（REF_HTML）的作用

从**一份已完成改造的最终态 HTML**里程序化抽取三段内容，直接复用：

1. 最终版 `<style>...</style>` 整块（含虚拟列表、工具栏、灯箱、时间气泡、主题、文件卡片样式）；
2. body 中 `.toolbar` … `#scroll-to-bottom` 的整块 HTML（搜索/日期/最早/最新/主题/回到底部）；
3. 容器关闭 `</div>` 位置（定位用）。

因此：**改造第一个文件前，需要先产出一份手改完成的参考 HTML**（按“HTML 改造指导”类文档手工/脚本修改：虚拟滚动、搜索、日期跳转、灯箱、主题、三点菜单修复等）。参考样本准备好后，其余文件全部可以批量拼装。若参考样本不存在，先用参考 JS/CSS（`app.js` 配套）手写一份模板。

> 批量拼装依赖原始 HTML 与参考 HTML 的锚点稳定；`check_template.py` 检查原始侧，参考侧锚点见 §4.3.2。

#### 4.3.2 拼装结果的结构

```
raw[0 .. <style> 行]                 # DOCTYPE/head/meta/title/字体等
参考 <style> 块                        # 最终 CSS（构建时再注入几行，见 4.3.3）
</style></head><body>
raw 的 container + header 块           # 保留该聊天的标题/私聊群聊/消息数/导出时间
参考 toolbar … scroll-to-bottom 块     # 通用交互 UI
  </div>                             # container 关闭
<script>
  const messagesData = [...];        # 原始数据行（保持 media/ 相对路径不动）
  const avatarIndex = {...};         # 压缩后的头像（128px WebP）
  var HEIGHTS_DATA = null;           # 构建后注入精确行高
  var MEDIA_CHUNK_STARTS = [...];    # 每块数据在拼接流中的起始字节
  var MEDIA_META = {...};            # path → [off,len,mime,下载名,dw,dh]
  var FILE_META = {...};             # 消息下标 → [文件名,字节数,内嵌key或null]
  var MEDIA_CHUNKS = [];             # 各块 base64 由后续 <script> push
</script>
<script>MEDIA_CHUNKS.push("...");</script>   # 每块 8MB 解码、单独 <script>
...
<script>/* 新版前端逻辑 app.js */</script>
</body></html>
```

- header 中「媒体目录: media」替换为「媒体: 已内嵌（离线可用）」，有附件时追加「· 文件: 已内嵌 X/Y」。
- **流式写文件**：媒体先转成临时二进制文件（`tmp/<聊天>.bin`），写 HTML 时按 8MB 读一段 → base64 → 写一个 `<script>`，避免在 Python 内存里持有全部 base64（4GB 级附件时内存会爆）。
- 每块封块规则：**不跨媒体文件**（单文件 > 8MB 时允许跨块，`MEDIA_CHUNK_STARTS` 记录真实块起点）；切块时 base64 只在块内编码，**各块独立可解码**（避免块边界 base64 截断问题）。

#### 4.3.3 构建时注入的 CSS（追加在参考 style 末尾）

```css
.container { min-width: 900px; }   /* 行高按 900px 宽测的，窄窗口也保持同样换行 */
#messages-container { overflow-anchor: none; }
#messages-container .v-window, #messages-container .message-item { overflow-anchor: none; }
/* 文件卡片：.file-card/.file-icon/.file-meta/.file-name(.user-select:text)/.file-sub/
   .file-actions/.file-btn/.file-dl + body.dark 适配 */
```

### 4.4 单文件媒体层（`app.js` 中的 `MEDIA`）

- 运行时**不解码全部 base64**，只按需解码当前窗口用到的块：
  - `MEDIA_CHUNK_STARTS` 是累积起点数组；`chunkAt(off)` 二分定位；`lo = off - starts[ci]`；
  - 单块 `atob` → `Uint8Array` → `Blob` → `URL.createObjectURL`，**缓存 blob URL**；
  - 跨块时把相邻块 `atob` 后的 `Uint8Array` 作为 Blob parts 拼接；
  - 解码完一块后把 `chunks[i] = null` 释放 base64 字符串；
  - 实测解码 3 个 8MB 块 ≈ 84ms。
- `resolveMediaHtml(html)`：把 `src="media/..."` 替换为 blob URL，img 追加 `loading="lazy"` 与 `width/height`（来自 `MEDIA_META[p][4]/[5]`，让图片加载前就占位、避免行高跳动），audio 追加 `data-name` 并补一个「⬇ 下载」链接。
- `buildMessageHtml`：日期分隔/时间分隔 → 头像（blob）→ 气泡内容；文件消息走文件卡片。
- 灯箱/下载均使用 blob URL + `data-name` 作为下载文件名；语音下载同理。
- 所有 blob URL 生命周期与窗口渲染绑定（避免无限增长）；已渲染图片若滚出窗口会随 `innerHTML` 重建消失，重新进入窗口会重新创建（blob URL 有缓存，不会重复解码块）。

### 4.5 精确行高烘焙（关键！）

**为什么必须做**：虚拟滚动要按 `offsets`（每条消息的累计高度）把滚动位置映射到消息下标。如果高度靠估算（文本行数/媒体固定高度），长聊天（几万条）会累计 25%~27% 误差 → 跳转落点偏几百条、“回到底部”留缝、锚定抖动。**实测估算 vs 真实总高比约 0.73~0.77**（估的太大）。

做法（`build.py` 自动完成）：

1. 第一遍写出 HTML（`HEIGHTS_DATA = null`）。
2. `measure_heights.js`（headless Chrome，`--window-size=1280,900`）加载该 HTML：
   - 视口宽度固定，`.container min-width:900px` 保证每次换行一致；**保留 `.messages` 的 `max-height/overflow:auto`**（滚动条占位会影响内容宽度）；
   - 分批 400 条：`vWindow.innerHTML = windowHtml(s, e)`，强制布局后读每个 `.message-item` 的 `offsetTop`，相邻差即该条高度（首条减容器 `padding-top`；最后一条用 `offsetTop + rect.height + margin-bottom` 补）；
   - 分隔符（`.date-divider`）在 `windowHtml` 里是独立节点，其高度计入所在消息（`blockStart` 取分隔符的 `offsetTop`）。
3. `inject_heights(path, heights)`：**流式**逐行替换 `    var HEIGHTS_DATA = null;` → `    var HEIGHTS_DATA = [...];`（tmp 文件 + `os.replace`），避免重写几 GB 文件。
4. 运行时 `buildOffsets` 优先用 `HEIGHTS_DATA`（长度必须 == TOTAL，否则回退估算）；同时 `estimateMsgHeight` 保留作兜底（新导出/未注入时也能跑，只是不精确）。

实测：2172 条 1.4s；12 万条 19.9s；3.9GB（36 万条 + 大附件）36.8s。测量误差 ±1px（窗口边缘首尾 20~50px 属正常）。

### 4.6 文件附件内嵌（file 卡片）

- **匹配算法**：对每条 `content` 以 `[文件]` 开头的消息，取文件名，在 `file/<消息日期月份>/<文件名>` 找；同月优先；不中再按归一化名（小写、去空格/全角空格、全角括号转半角）全局找；找不到 → 卡片显示“未在 file 文件夹找到原文件”。
- 匹配结果写入 `FILE_META[消息下标] = [文件名, 字节数, 内嵌key|null]`；内嵌 key = `file/<月份>/<文件名>`，在 `MEDIA_META` 中同结构（`dw,dh=0`），下载时 `MEDIA.getUrl(key)` 取 blob。
- 去重：同一文件被多条消息引用时只内嵌一份（`seen_keys`）。
- 卡片 UI：📄 图标 + 文件名（`user-select:text` 可选中复制）+ 副行「大小 · 已内嵌，可下载 / 文件较大未内嵌 / 未找到原文件」+「复制文件名」按钮 +（已内嵌时）「下载」按钮。
- 阈值：`--file-cap <MB>` 只内嵌不超过该体积的附件（0=全内嵌）；`--no-files` 完全不内嵌（轻量版，卡片仍显示名字/大小/复制）。
- 未匹配时可降级：若 `json/` 可用，文件消息的 `type` 字段更可靠（`文件消息`），但文本 `[文件]` 前缀在 HTML 里已足够。
- 校验：`check_files.py` 比对 messagesData 中 `[文件]` 消息与 `FILE_META` 一一对应、已内嵌 key 在 `MEDIA_META` 且字节长度一致（注意 HTML 转义：`&amp;` 等要先 `html.unescape` 再比对名字）。

### 4.7 头像

`avatarIndex` 每项是 `{key: {base64: ...}}` 或类似；构建时用 Pillow 打开 → 缩到最长边 128px → WebP q80 → 重新 base64 写回 `avatarIndex`（运行时 `base64ToBlobUrl` 转 blob 复用）。群聊头像可达数 MB，必须压缩。

### 4.8 使用说明生成

`make_readme.py` 读取 `build_manifest.json`（每个输出的消息数/媒体数/文件数）+ `verify_all.json`（实测加载耗时/内存），生成输出目录下的 `_使用说明.md`（文件清单、功能表、大文件提示、画质说明、验证结论），并为轻量版目录生成 `_说明.md`。路径/字段按实际调整。

---

## 5. 性能与体积基准（实测，报告用）

| 输入（单文件） | 打开耗时（无头 Chrome，冷启动到可交互） | JS 堆 |
|---|---:|---:|
| ~200MB | 1.9s | 257MB |
| ~300MB | 2.7s | 368MB |
| 1.0GB | 8.2s | 2.4GB |
| 1.25GB | 8.9s | 2.8GB |
| 单聊 A（~3.95GB，含 ~3.4GB 附件） | 30.3s | 3.6GB（接近 V8 默认 ~4GB 上限，**有 OOM 风险**） |
| 同 A 的轻量版（附件不内嵌，76MB） | 0.87s | 215MB |

- 解码 3 个 8MB 块 ≈ 84ms；渲染 400 条 ≈ 1ms；滚动/搜索/跳转均为毫秒级。
- 体积换算：内嵌后 ≈ 媒体转换后字节 × **1.33**（base64）+ 原 HTML；附件按原始字节 × 1.33。
- **重要坑**：用“同一段重复 8MB 字符串 push N 次”生成 4.6GB synthetic 基准，V8 会共享字符串，测出堆仅 326MB 是假象；真实大文件堆 ≈ 文件体积本身。

建议策略：

- 日常浏览用轻量版（快、省内存）；需要下载附件时再开完整版。
- 完整版单聊超过 ~1.5GB 时，考虑 `--file-cap 10`（只内嵌 ≤10MB 的附件）或拆两份。
- 4.6GB 级单文件虽然能加载（~30s），不建议作为默认交付。

---

## 6. 验证体系

### 6.1 `verify.js <html>`（单文件全功能，CDP）

依次检查并输出 JSON（`loadMs` / `checks` / `errors` / `consoleErrors` / `logErrors` / 截图）：

1. 加载：`readyState==='complete'`（90s 上限），采集 Runtime exception、console.error、Log.entryAdded；
2. basic：消息总数、当前窗口 `items`、`winStart/winEnd`、v-top/v-bottom 高度、日期分隔数、图片数/解码数/破损数、音频数、`MEDIA_META` 条数、chunk 数；
3. functions：`jumpTo/runSearch/renderWindow/MEDIA/resolveMediaHtml/openLightbox` 等存在性；
4. jumpFirst：滚动到顶、`msg-0` 在窗口；
5. search：输入高频词（如“的”）→ 匹配计数、高亮数；searchNext 再高亮；
6. dateJump：选一个日期 → 出现该日期分隔；
7. **mediaJump**：跳到第一条 `isMedia` 消息 → 图片解码数、blob URL、`data-name`；blob 解码等待；
8. lightbox：点击图片 → 打开、blob、下载文件名、关闭；
9. voice：找一条语音 → blob、`data-name`、`a.media-download`；
10. **fileCard**：跳到第一条 `[文件]` 消息 → 卡片存在、文件名正确、复制按钮点击后变「已复制」、下载按钮 key 正确；`dlCheck` 额外 `fetch(blob).arrayBuffer()` 校验字节数（覆盖跨块拼接正确性）；
11. theme：切换 → 恢复；menu：打开 → 关闭；
12. **backBottom**：jump-first 后点回到底部按钮 → `gap≈0`、`atBottom=true`；
13. memory：`performance.memory` 堆、DOM 节点数；
14. decodePerf：解码块字节数；
15. 截图到 `<构建目录>/logs/<聊天名>.png`。

### 6.2 `verify_all.js`（批量）

顺序对目录下所有 `.html` 跑 `verify.js`，聚合 `verify_all.json` + 每文件日志。注意 PowerShell 下 `node` 的 stderr 会被记为 NativeCommandError 使整体 exit code=1，**以 JSON 结果为准**。

### 6.3 `wheel_test.js <html> [宽] [高] [noanchor]`（滚动失控回归）

CDP `Input.dispatchMouseEvent` 发滚轮（deltaY=120），逐格采样 scrollTop；用“同一条消息在两次采样间屏幕位移 vs scrollTop 位移”算 `visualJitter`。通过标准：**每格位移 ≈ -120px、visualJitter=0**。基线（修复前）会出现 -350~-1900px 的跳变。

### 6.4 静态检查

- `check_meta.py`：`messagesData` 中所有 `media/...` 引用是否都在 `MEDIA_META`（否则运行时会留相对路径 → 破图）→ 期望 `refs==meta、missing=0、unused=0`。
- `check_external.py`：是否引用 `http(s)://` 或 `//` 外链 → 期望 0。
- `check_files.py`：文件消息 ↔ `FILE_META` ↔ `MEDIA_META` 一致性与字节数。
- `check_template.py`：原始 HTML 模板锚点一致性（构建前跑）。

### 6.5 判读标准（全部通过才算完）

- 15/15 文件 `errors=0`、`consoleErrors=0`、`logErrors=0`；
- jumpFirst / search / searchHl / searchNextHl / dateJump / mediaJump / lightbox / voice / theme / menu / backBottom 全部 true；
- backBottom `gap≈0`；wheel 每格 ±120、抖动 0；
- 媒体 missing=0、外部引用=0、文件缺失 0；
- 抽查截图（滚动位置随机）确认图片/表情/文件卡片渲染正常。

---

## 7. 已知问题排查表（踩坑全集）

| 症状 | 根因 | 修复 |
|---|---|---|
| 打开后一直“正在加载消息”，`Runtime.evaluate` 全超时、`--dump-dom` 挂起 | `MEDIA.getUrl` 用固定 `CHUNK=8MB` 算块偏移，但实际块按媒体边界封块、长度不等 → 跨块分支 `take<=0` → `while(remain>0)` 死循环 | 构建输出 `MEDIA_CHUNK_STARTS` 累积起点；运行时二分 `chunkAt`，`lo = off - starts[ci]`；跨块 `take=min(remain, len-lo)` 且 `take<=0` 时 break |
| 滚轮/触控板“失控”，每格狂跳几百到上千 px | 浏览器 **scroll anchoring** 与窗口 `innerHTML` 重建冲突 | CSS `overflow-anchor: none`（容器与子节点）；重建前后做视觉锚点补偿：记录窗口内首条可见消息的 `top`，重建后 `scrollTop += 新top-旧top` |
| 精确行高下跳转落点偏几百条、回到底部差几百 px | 估算高度不真实 | 烘焙 `HEIGHTS_DATA`（§4.5）；固定 `.container min-width:900px` |
| 搜索高亮在 `jumpTo` 后消失 | `onScroll` 在窗口被夹在顶部时反复重建、冲掉刚加的高亮 | 只在窗口范围真的变化时重建；`highlightIdx` 记录并在 `renderWindow` 末尾恢复高亮 |
| jumpTo 锚定后目标偏上/偏下几十 px | `scrollTop` 赋值触发的 onScroll rAF 与锚定 rAF 时序竞争 | 程序化跳转期间 `suppressScrollRebuild`（~400ms）+ `jumpSeq` 防旧跳转覆盖 + 最多 4 次迭代锚定（delta<=1 或到边界即停） |
| 打开时没到底部（差 100~200px） | 首屏窗口高度/边距与 offsets 边界效应 | 启动后双 rAF + `load` 事件里 `settleBottom()`（`scrollTop=scrollHeight`），设置 `stickBottom` 标志 |
| 底部窗口/长聊天高度抖动、图片加载后滚动跳 | 图片无占位尺寸、懒加载后行高变化 | img 加 `width/height`（来自转换时记录的真实显示尺寸）；`loading="lazy"` 保留 |
| 同一条消息在不同滚动位置渲染不同（日期/时间分隔错乱） | 分隔符判断按窗口局部推导，批次间不一致 | 构建期全局数组 `showDateArr/showTimeArr`（从第 0 条算 `date!==lastDate`、`ts-lastTs>=300`），`windowHtml` 只查表 |
| 语音卡片没有下载链接 / 验证 voice=BAD | 验证时 `jumpTo` 落点不准，目标消息不在窗口里 | 修跳转精度后恢复；`buildMessageHtml` 对 audio 生成 `⬇ 下载` 链接 |
| 文件卡片名字校验假失败（badKey/badName） | HTML 转义（`&amp;` 等）与原始名比较 | 校验脚本先 `html.unescape` |
| 构建 4.6GB 附件时 Python 内存爆 | 在内存里攒全部 base64 | 流式：媒体写 `tmp/<聊天>.bin`，按 8MB 读→base64→写文件；`inject_heights` 也流式替换 |
| 用重复字符串生成的大文件基准内存测得偏低 | V8 字符串共享 | 不要信 synthetic 堆数据；真实文件堆≈体积×1.33 量级 |
| 无头 Chrome 测试挂住/进程不退出 | CDP WebSocket 未关、`Page.loadEventFired` 不触发 | 所有 `Runtime.evaluate` 加超时；`finally { ws.close() }`；末尾 `process.exit(0)`；`readyState==='complete'` 轮询兜底 |
| `file://` 导航失败 | drive letter 的冒号被 URL 编码 | 盘符 `D:` 不编码，其余 `encodeURIComponent` |
| 在页面里 `Runtime.evaluate` 访问 `winStart/TOTAL` 报 not defined | classic `<script>` 顶层 `let/const` 不挂 `window` | 用裸标识符（`TOTAL`、`jumpTo(...)`）求值，不要 `window.xxx` |
| Python 控制台 `UnicodeEncodeError`（emoji 聊天名） | Windows 控制台 GBK | `sys.stdout.reconfigure(encoding="utf-8", errors="replace")` |
| PowerShell 改文件后中文注释乱码/换行被吞 | `Get-Content -Raw`/`Set-Content` 的编码处理 | **改代码一律用编辑器/写文件接口**；批量小改用 Python 脚本（UTF-8、`newline=""`） |
| PowerShell 不支持 heredoc | shell 限制 | 写 `.py` 补丁文件再执行 |
| 正则 `[^;{}]*user-select[^;{}]*` 在 16MB 字符串上挂死 | 灾难性回溯 | 大文本扫描用 `str.count/find` 线性循环 |
| `verify_all.js` 退出码 1 但 JSON 全绿 | PowerShell 把 node stderr 当 NativeCommandError | 看 `verify_all.json`/日志为准 |
| 内嵌 wxgf 图片体积反而变大 | HEVC 本身编码效率高 | 正常现象；可对 wxgf 用更低 q 或保持 |

---

## 8. 新导出适配 Checklist（照做即可）

- [ ] 1. 复制 `tools/` 到构建目录；确认 Python/Pillow、Node、Chrome、ffmpeg 可用；记下 ffmpeg 路径写进 `conv.py`。
- [ ] 2. 改 `build.py` 的 `ROOT`、`FILE_ROOT`（没有附件目录填不存在的路径）、`REF_HTML`；改各检查脚本的 `DIR`。
- [ ] 3. `python tools\check_template.py`：原始 HTML 结构是否一致；不一致先研究差异（锚点见 §4.3.2）。
- [ ] 4. `python tools\stats.py`：看媒体规模/wxgf 数量/动图数量，判断构建目录要留多少磁盘。
- [ ] 5. `python tools\estimate.py`（可选）：给用户选画质档 A/B/C（附体积预估与打开耗时）。
- [ ] 6. 单聊试跑：`python tools\build.py --preset A --chats "<关键字>" --limit 1` → `node tools\verify.js <输出>` → 检查全部 true、截图正常。
- [ ] 7. 文件附件：`python tools\file_stats.py` 看体积分布 → 与用户确认 `--file-cap`/是否全内嵌/是否加轻量版。
- [ ] 8. 全量：`python tools\build.py --preset A --chats all`（耗时主要看媒体转换；缓存命中后快）。
- [ ] 9. 全量验证：`node tools\verify_all.js` + `check_meta.py` + `check_external.py` + `check_files.py`；必要时 `wheel_test.js` 抽测大文件。
- [ ] 10. 轻量版（如需）：`--no-files` 构建到另一目录 + `verify_all_light.js`。
- [ ] 11. `make_readme.py` 生成使用说明；核对输出目录总计/清单。
- [ ] 12. 回复用户：目录、体积、实测打开耗时、内存提示（大文件）、轻量版用途、隐私（原始导出未动）。

---

## 9. 工具索引（`tools/`）

### 构建主链

| 文件 | 说明 |
|---|---|
| `build.py` | 主构建器：拼装模板、转换媒体、流式内嵌、匹配附件、构建后测量并注入精确行高。参数：`--preset A|B|C`、`--chats 关键字,逗号|all`、`--limit`、`--file-cap MB`、`--no-files`、`--out-dir`、`--manifest` |
| `conv.py` | 媒体转换（wxgf/MPO/GIF/静态图/语音）+ 磁盘缓存 + `display_dims`；`PRESETS` 定义画质 |
| `app.js` | 新版前端逻辑源码（约 32KB）：MEDIA 分块按需解码、虚拟窗口渲染、精确行高 offsets、搜索/日期/灯箱/主题/时间气泡/回到底部/文件卡片；构建时原样注入 |
| `measure_heights.js` | headless Chrome 逐条测量精确行高 → JSON |
| `make_readme.py` | 生成 `_使用说明.md` / 轻量版 `_说明.md` |

### 验证 / 检查

| 文件 | 说明 |
|---|---|
| `verify.js <html>` | 单文件全功能验证（CDP），输出 JSON + 截图 |
| `verify_all.js` | 批量验证输出目录（`DIR` 可用 `WX_OUT_DIR` 覆盖） |
| `wheel_test.js <html> [w] [h]` | 滚轮逐格回归（滚动失控） |
| `check_meta.py` | 媒体引用 ↔ MEDIA_META 完整性 |
| `check_external.py` | 外链扫描（离线保证） |
| `check_files.py` | 文件消息 ↔ FILE_META ↔ MEDIA_META 校验 |
| `check_template.py` | 原始 HTML 模板锚点一致性 |
| `shot.js <html> <js表达式> <png>` | 通用“执行 JS 后截图” |

### 勘察 / 诊断

| 文件 | 说明 |
|---|---|
| `stats.py` | 媒体引用/格式/体积统计 → `chat_stats.json` |
| `estimate.py` | A/B/C 档体积抽样估算 |
| `file_stats.py` | 附件体积分布统计（决定内嵌阈值） |
| `bench_gen.py` | 生成指定体积的“基准 HTML”（测打开速度；注意 §5 的合成数据坑） |
| `bench.js` / `big_test.js` | CDP 测超巨型文件加载（带/不带 `--js-flags`） |
| `loadtest.js` | 加载态逐帧采样（定位“卡在加载中”） |

> 项目开发期间还用过一批一次性调试脚本（`dbg*.js`、`probe_*.py`、`skeleton.py`、`mkvariants*.py`、`patch_*.py` 等），用于二分定位死循环/行高/滚动问题；这些脚本与具体数据强绑定，**未随仓库提供**，排查思路见 §7。

---

## 10. 上传 GitHub 的隐私注意（重要）

- **绝对不要提交**：导出的 `html/`、`media/`、`file/`、`json/`、`video/` 数据；`build_manifest*.json`（内含聊天名/消息数）；`logs/`（含聊天名截图与日志）；`chat_stats.json`、`estimate.json`、`verify_all*.json`（含聊天名）；`cache/`、`tmp/`、`bench/`。
- 建议 `.gitignore`：

```gitignore
cache/
tmp/
logs/
bench/
build_manifest*.json
verify_all*.json
chat_stats.json
estimate.json
*.pyc
__pycache__/
# 数据目录（若仓库放在导出根下）
html/
file/
json/
video/
media/
```

- 本手册与 `tools/` 脚本不含聊天内容；但脚本里可能有本机绝对路径（`D:\...` 等），上传前建议改成占位符或说明“按需修改”。
- 若截图/示例图要入库，先确认不含头像、昵称、消息内容、文件名等个人信息。

---

## 11. 当前状态与遗留 TODO

已完成（本样本：15 个聊天、约 8GB 媒体、数十万条消息）：

- 完整版 15 个单文件（合计 ~9.3GB，附件 961 个文件/约 6.28GB 全部内嵌），15/15 自动化验证通过。
- 轻量版 9 个（附件不内嵌，合计 ~1.58GB），9/9 验证通过。
- 滚动失控、跳转精度、回到底部、文件卡片下载字节级校验均已修复并回归。

遗留 / 可选：

- [ ] B 档（1280/76）与 C 档（1024/72）尚未对全量构建（`--preset B/C` 可直接出，媒体缓存按档位分开，需重新转换）。
- [ ] 视频消息未处理（用户明确“先不处理”）；如需支持视频内嵌，需解决“哈希文件名 ↔ 消息”的匹配问题（可考虑 `video/<日期?>` 目录结构或大小/时长启发式，风险高）。
- [ ] 超大附件聊天（>3.4GB 附件）完整版存在 V8 堆接近 4GB 上限的 OOM 风险；建议默认给用户轻量版，或对超大聊天用 `--file-cap` 分级（例如 ≤10MB 内嵌、其余仅卡片）。
- [ ] 若微信导出结构变更（行数/锚点/字段变化），先跑 `check_template.py`，按 §4.3.2 调整锚点逻辑。
- [ ] `verify_all.js` 的 PowerShell 退出码噪音可优化（改用 `Start-Process -Wait` 或 node 内 `spawnSync` 直接跑更干净）。

---

## 12. 术语

- **wxgf**：微信内部的图片容器，常见形式是“wxgf 头 + 裸 HEVC 码流”，扩展名却是 `.jpg`。
- **v-top / v-window / v-bottom**：虚拟列表三段占位（上方已渲染区高度占位、当前窗口、下方占位），保证滚动条长度正确。
- **MEDIA_META / MEDIA_CHUNKS / MEDIA_CHUNK_STARTS**：媒体内嵌三件套（位置元数据 / base64 分块数据 / 块起点索引）。
- **HEIGHTS_DATA**：每条消息的精确像素高度数组，用于精确滚动映射。
- **视觉锚定补偿**：窗口重建后按“同一条消息屏幕位置不变”调整 scrollTop，消除重建抖动。

---

## 13. 许可证

本项目采用 [MIT](LICENSE) 协议，© 2026 Elio_317。

`tools/` 下的构建/验证脚本是在本项目开发过程中由 AI 辅助生成并整理的（见提交说明 "Add AI-takeover build & verification toolchain"），随仓库一并以 MIT 授权。仓库不包含任何聊天内容、联系人信息，也不包含 echotrace 本体；echotrace 仅作为导出工具在文档中被提及，其版权归其原作者。
