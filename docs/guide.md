# 使用指南（Guide）

[简体中文](guide.md) · [English](guide.en.md)

完整用法参考。快速上手见 [README](../README.md)。

## 为什么值得接入（工时账本）

以下按一个真实多项目仓库（3 个前端项目、71 条 flow 的日常使用）推算，口径写在每行里，不是实验室数字：

| 测试场景 | 纯人工 | 走 fast-smoke | 再配 AI | 省多少（fast-smoke + AI） |
| --- | --- | --- | --- | --- |
| 单功能验收（首次） | 30–70 min 手点 + 截图存证 | 写 flow 20–50 min，一次投入 | AI 起草 flow + `--dry-run` 自验选择器，人只给预期与判图 | **省一半以上** |
| 单功能验收（第二次起） | 30–70 min，每次重来 | batch 跑 2–10 min + 看报告 | 改预期重跑即可，AI 初判报告 | **省 85–95%** |
| 回归（几十个功能面） | 1–2 天，贵到通常不做 | `--repeat 3` 挂机几十分钟 | AI 读报告给结论，人只收尾把关 | **省 90%+，且从「不做」变「每次改完都跑」** |
| flaky / 环境排查 | 反复手点复现 | `envChecks` 前置 + 失败诊断包一次给全 | AI 读诊断包 / `--trace` 定位给修法 | 省三分之二以上 |
| 测试报告 / 截图存证 | 5–15 min 手工整理 | 报告自动产出 | AI 初判 `final.png` 与报告，人签字确认 | 基本归零 |

按传统测试岗工时构成加权（回归 ~40% / 验收 ~30% / 报告 ~15% / 探索与沟通 ~15%）：**执行类工时省 50–65%**，省下的时间转移到用例设计与探索性测试——一个人干原来两个人的执行活。

AI 的角色只有写和看两端（读随包 `smoke-flow` skill 或 MCP）：起草 flow、判报告，执行循环永远不进模型——重跑 0 token。它取代不了测试判断：测什么、边界在哪、什么挡发版；它取代的是「点第三十遍同一个页面」。

## 安装与接入

**环境**：Node ≥ 18（建议 22 LTS）+ 本机 Edge（Windows 默认有；macOS 装 Edge 或 `SMOKE_RUNNER_CHANNEL=chrome`）。

```bash
npm i -D fast-smoke     # postinstall 按项目足迹自动安装 smoke-flow skill（见下「skill 落点自动检测」）
npx smoke-init           # 铺适配器样板 + 起步 flow + npm script + .gitignore + skill
npm run smoke -- scripts/flows/smoke-app.json --report
```

`smoke-init` 选项：`--root <dir>`（静态目录）、`--entry <file>`（入口文件）、`--force-skill`（覆盖已有 skill）。缺省自动探测 `dist / build / out / public / www / 项目根` 下的 `index.html`；探测不到则铺演示页（`scripts/smoke-demo/` + `scripts/flows/demo.json`），先把工具链跑通。全部幂等，已存在文件不覆盖。

- `postinstall` 可用 `SMOKE_RUNNER_NO_SKILL=1` 关闭；`npx smoke-skill --force` 重装 / 更新 skill。
- **skill 落点自动检测**（`smoke-skill` 与 postinstall 同一逻辑）：按项目根已有足迹写对应位置——`.claude/` → `.claude/skills/smoke-flow/SKILL.md`（完整 skill，Claude Code 自动加载）；`AGENTS.md` → 文件内 `<!-- fast-smoke:smoke-flow:start -->` 指针区块（Codex CLI / OpenCode / 通用）；`.cursor/` → `.cursor/rules/smoke-flow.mdc`（Cursor rule）；`.github/copilot-instructions.md` → 同文件指针区块（Copilot）；`GEMINI.md` → 同文件指针区块（Gemini CLI）；都未检测到 → 默认 `.claude/`。指针指向包内 `node_modules/fast-smoke/skills/smoke-flow/SKILL.md`（不复制全文），marker 区块幂等更新、保留用户已有内容；安装完 stdout 逐条打印实际写入路径。
- 手动控制：`npx smoke-skill --target claude|cursor|agents|copilot|gemini|all`、`--skills-dir <目录>`（复制完整 skill 到 `<目录>/smoke-flow/SKILL.md`）、`--print`（只打印包内 SKILL.md 路径给任意 agent 引用）、`--force` 覆盖。
- 不支持静态目录的应用（Electron / dev server / 登录态）按 [适配器契约](adapters.md) 改写 `scripts/smoke-adapter.cjs` 的 `launch`。

## CLI 完整用法

```bash
# 项目线（用适配器）
node node_modules/fast-smoke/dist/bin/run.cjs --adapter scripts/smoke-adapter.cjs scripts/flows/<name>.json
# 远程线：零项目文件直连测试环境（--url 与 flow.baseUrl 同时存在时 --url 胜出）
node node_modules/fast-smoke/dist/bin/run.cjs --url https://test-env.example.com scripts/flows/<name>.json
```

事件流 JSONL 写 stdout，摘要写 stderr；报告 / 截图 / 事件流落 `<cwd>/smoke-out/`（按需求分文件夹：`scripts/flows/<需求slug>/<flow>.json` → `smoke-out/<需求slug>/<flow>/`；flows 根目录临时 flow → `smoke-out/tmp/<flow>/`，下同）。**flow 源码位置 = 归属声明**：flow 文件夹内收报告 JSON `<name>.json`、`<name>.report.html`、`<name>.live.jsonl`、`final.png` 与截图 / trace / video；flow 里用了 `apiCapture` / `apiAssert` 时另有接口契约文档 `<name>.api.json` + 彩色 `<name>.api.html`；`--report-name` 只改文件夹内基名（V0 平铺 / V1 一页一夹旧产物读侧兼容只读）。

| 选项 | 说明 |
| --- | --- |
| `--report` | 产自包含 HTML 报告（落该 flow 的产物文件夹；未带时结束会提示） |
| `--report-style <名>` | 报告版式：`full`（默认完整报告）/ `data-table`（冒烟结果数据表：单张干净表格 + 列管理器 + 复制弹窗，复制 / 全选复制可直接粘贴进在线文档） |
| `--report-columns <a,b>` | data-table 默认列集（逗号分隔可用列键；缺省全部列；页面上仍可用「列」菜单显隐 / 调序 / 改名） |
| `--report-rows <粒度>` | data-table 行粒度：`detail`（检查项 + 失败步，默认）/ `summary`（flow 汇总单行） |
| `--report-name <名>` | 报告文件基名与标题（默认 flow 名）；同 flow 多环境跑时在产物文件夹内产出独立报告不互相覆盖 |
| `--out-dir <目录>` | 输出目录（默认 `smoke-out`） |
| `--env-label <标签>` | 环境标签（如 test / pre），进报告 JSON `envLabel` 与 HTML 顶部（含实际 URL / 登录态来源） |
| `--dry-run` | 只找不点：选择器分诊 + 0 matches 三分判据（pending / suspect） |
| `--repeat N` | 连跑 N 遍（每遍完整重启环境，只比结论 pass/failedStep/exitCode；live 不支持） |
| `--live` | 交互模式：本机回环控制通道（127.0.0.1 + `x-smoke-token` 头） |
| `--control-port N` | live 控制端口（缺省 39800 起后扫；0 = 随机） |
| `--trace` | Playwright tracing → 产物文件夹内 `trace.zip` |
| `--video` | recordVideo → 产物文件夹内 `video.webm`（仅浏览器线；需 Playwright ffmpeg，缺时降级不录制） |
| `--step-interval <ms>` | 每步结束后停留 N ms（默认 0；配合 `--video` 让画面看得清） |
| `--keep` | 跑完保留浏览器 / Electron 进程供排查 |
| `--storage-state <file>` | 注入已有登录态（Playwright storageState JSON；也支持 `env:<变量名>` 从环境变量读 JSON，`authSource` 记 `storage-state: env:<名>`） |
| `--save-state <file>` | 跑完存出当前登录态 |
| `--header "名字: 值"` | 注入 context 级请求头（可多次，如 `--header "Authorization: Bearer xxx"`；报告只记头名、值打码 `***`；值可写 `env:<变量名>`） |
| `--env <file>` | JSON 环境配置 profile（缺省自动发现 cwd 下 `smoke-env.json`，有 `smoke-env.local.json` 时本地覆盖） |
| `--env-file <file>` | 直接读取原项目已有的 dotenv 环境文件（可多次，后者优先；免新建配置） |
| `--no-env` | 关闭 `smoke-env.json` 自动发现（与 `--env` 互斥） |
| `--skip-preflight` | 跳过远程线可达性预检（报告 `envChecks` 带跳过标注，正常跑功能流程） |
| `--steps <file>` | 步骤库文件（可多次；缺省自动发现 `scripts/steps/*.steps.json`） |
| `--require-steps` | 测试场景护栏：必须有步骤库，flow 只允许 `use` 节点 + `screenshot`/`log` |
| `--param k=v` | 运行时参数（可多次；步骤库展开期与 inline flow `${var}` 插值都生效） |
| `--list-steps` | 列出步骤库里的步骤（不需要 flow） |

退出码：`0` pass / `1` 功能失败、dry-run suspect、flow 校验失败或 live stop / `2` 环境起不来（`env:true`）。

程序化入口：`require('fast-smoke/dist/src/export.cjs')`（`defineAdapter` / `runFlow` / `validateFlow` / 报告纯函数 / 错误类型，带 TypeScript 类型）。

## 场景探测与配方库（AI 写 flow 冷启动）

写第一条 flow 前先探页面：`npx smoke-probe --url <页面>`（或项目线 `npm run smoke -- --probe <已有flow>` 借 baseUrl）——只读扫描（不点击不导航）产出：

- `smoke-out/probe/<host>-<slug>.probe.json`：场景清单——14 模式（input-text / input-rich / select / tab-switch / dialog / upload / form-validate / table-sort / list-lazy / search-debounce / date-picker / checkbox-group / pagination / poll-status），每条带置信度（high / medium / low）、匹配选择器与挂的配方 id，另有 `nodes[]` 物化节点索引；
- `smoke-out/probe/<host>-<slug>.steps.json`：配方物化节点库（24 配方 / 16 族，真实 selector 已代入、dataSets 首档默认、`meta.probe` 溯源），flow 写 `use` 序列组合、`--steps` 显式选库引用。

纪律：探测结论是**建议**——medium / low 置信度必须先 `--dry-run` 验证；expected 判定永远由 AI / 人按业务补；`params` 为 `null` 的业务参数（submitApi / hintTarget 等）由 flow use 条目给。链路细节见随包 `skills/smoke-case/SKILL.md`；配方族总表 `skills/smoke-case/references/families.md`；同节点多条 use 覆盖 `caseValue` 逐档跑，报告按「节点 × 数据档」分组展示（判定语义不变）。

## 写 flow：ops 速查

flow = `{ kind:'smoke-flow', version:1, name, steps:[...] }`，步骤按序执行。

| op | 字段 | 用途 |
| --- | --- | --- |
| `goto` | `url` 或 `path` | 导航 + 等 load |
| `click` | `target`，可选 `double` / `button:'right'` / `offset` / `frame` | 真实点击（自动等元素可点；`frame` 见下「iframe 内元素」） |
| `input` | `target`、`value`，可选 `clear:false` / `pressEnter` / `typeDelay` / `frame` | 填输入框；默认整段 fill；`typeDelay`（ms，非负整数）= 逐字输入（每字触发 keydown/input 事件，`clear:false` 从末尾追加）；contenteditable 富文本同样支持（`<input>`/`<textarea>` 走 value 快路径，富文本逐字 / 追加 / 默认清空=键盘全选删除，2026-12-26 起） |
| `type` | `target`、`value`，可选 `clear:false` / `pressEnter` / `delay` / `frame` | 逐字输入 op（每字触发 keydown/input 事件，模拟真人打字）；`delay` 每字间隔 ms（缺省 0）；`clear:false` 末尾追加；旧 `input` 保留不变；contenteditable 富文本同样支持 |
| `key` | `key`、`modifiers?` | 键盘（`ArrowUp` / `Enter` / `Control+a`…） |
| `selectOption` | `target`、`label`、`optionTarget?`、`frame?` | 下拉选项（默认 `[role="option"]`；naive-ui 用 `.n-base-select-option`） |
| `upload` | `target`、`files`（路径数组，相对 cwd 或绝对）、`frame?` | 原生文件上传（点击 → filechooser → setFiles） |
| `assert` | `target` + `exists/hidden/text/contains/count`，可选 `frame` | 即时断言（不等） |
| `wait` | `target`、`state?:'visible'/'existent'`、`timeout?`、`frame?` | 等元素出现 |
| `waitGone` | `target`、`timeout?`、`frame?` | 等元素消失（遮罩关闭、清空） |
| `scroll` | `target` + `to:'top'/'bottom'` 或 `x/y`、`frame?` | 滚动 |
| `evaluate` | `js`，可选 `save:'变量名'` / `frame` | 逃生舱：跑任意页面 JS（`frame` 指定则在 iframe 内跑），返回值存变量，后续 `${变量}` 插值 |
| `move` | `target` 或 `x,y`，可选 `frame` | hover / 鼠标移动（`frame` 只配 target 形式） |
| `request` | `urlPattern`、`method?`、`status?`、`atLeast?`、`timeout?`、`frame?`、次数 `count?` / `atMost?` / `not?` | 等 / 断言某网络请求发生过（`frame` 按该 frame 内发出的请求过滤）；次数断言见下「网络断言」 |
| `mock` | `urlPattern`、`action:'abort'/'fulfill'`、`status?`、`json?` / `bodyFile?`、`clear?`、`delayMs?`、`sequence?` / `failTimes?` | 拦截接口，测错误态 / 空态；`delayMs` 延迟 fulfill、`sequence` 按命中次数分支（见下「网络断言」） |
| `apiCapture` | `urlPattern?`、`method?` | 网络断言：注册流量捕获规则（在 op 位置生效；省略 pattern 捕获全部 xhr/fetch） |
| `apiAssert` | `urlPattern`、`method?`、`status?`、`atLeast?`、`timeout?`、`mode?`、`responseJson?` / `requestJson?`、`responseContains?` / `requestContains?`、`headers?` / `requestHeaders?` | 网络断言：对真实流量做契约断言（不主动发请求） |
| `sleep` | `ms` | 显式等（少用） |
| `screenshot` | `name`，可选 `frame` | 关键步骤截图（`frame` 指定时截该 iframe 元素）；截图前自动稳定化（等字体 / 有限动画过渡结束、复位 overflow:hidden 容器程序性滚动、`animations:'disabled'` + 隐藏光标），不必手动 sleep 等动画 |
| `setViewport` | `width`、`height` | 改视口（测移动端布局） |
| `log` | `message` | 报告备注 |

**选择器**：`text=按钮文字`（用户可见语义，首选）→ `data-testid`（高频锚点）→ 稳定 CSS class。多匹配报 `target-ambiguous`，加 `index` 或收窄。

**参数与插值（V3 R7）**：`${var}` 可用于 `url / path / target / value / label / js / name / message / frame / urlPattern / bodyFile / method`（`upload.files`、`order.urls` 数组项也可）；来源三选一：前面的 `evaluate.save`、步骤库参数、运行时 `--param k=v`（inline flow 与步骤库展开同样生效）。`status` / `count` 等数值字段不做字符串插值。`screenshot.name` 允许 `${var}` 占位（如 `${caseId}-result`），展开后必须是安全文件名，否则步骤失败 `invalid-screenshot-name`；`urlPattern` 展开后正则非法报 `invalid-url-pattern`；`${var}` 没有任何来源时校验期拒绝并提示 `--param k=值`。

**iframe 内元素**：定位类 op（`click / move / input / selectOption / upload / scroll / wait / waitGone / assert / evaluate / request / screenshot`）支持可选 `frame` 字段；flow 顶层 `frame` 可设默认（op 级覆盖）。frame 值解析顺序：`main` = 主 frame → frame `name` 精确 → frame URL 子串或 `/re/flags` 正则 → iframe 元素选择器（主 frame 里的 CSS / `text=` 选择器）。

```json
{ "op": "wait", "target": "text=内嵌标题", "frame": "#editor-iframe" },
{ "op": "click", "target": "text=发布", "frame": "#editor-iframe" },
{ "op": "request", "urlPattern": "/api/publish", "frame": "#editor-iframe", "status": 200 },
{ "op": "assert", "target": "body", "contains": "已发布", "frame": "iframe-page.html" }
```

不写 `frame` 保持主 frame 行为不变；失败诊断包带 `frames[]`（各 frame 的 URL / 可见性 / 元素摘要 / 目标是否命中），HTML 报告失败详情可展开。

**场景类型（V3 R14）**：flow 顶层 `scenarioType`（字符串或数组，可多选）声明本条 flow 属于哪类场景，**写 flow 前先定场景类型**。内建类型：`request-order`（请求时序）/ `api-assert`（命中请求 + expected/actual）/ `content`（内容断言结论）/ `interaction`（关键交互步骤）/ `navigation`（跳转步骤 + URL）/ `error-empty`（错误空态截图 + mock 记录）/ `condition`（条件构造步骤）/ `visual`（单元格图片切换）/ `parameterized`（步骤库来源）。未声明时引擎按 op 集合推断（纯函数，如 `order`/`forbid`/`paramDep` → `request-order`、`goto` → `navigation`）；报告 JSON 带 `scenarioTypes[]`，HTML / feature / dashboard 按类型渲染 chips 与展示要点；清单外类型照常进报告（可扩展）。

**用例预期结果**：flow 顶层 `expected`（人可读预期文本，可模糊）+ `expectedChecks`（只读检查 op：`assert` / `evaluate` / `request` + 网络检查 `order` / `forbid` / `paramDep`）；steps 跑完后自动执行，全部通过才 `pass:true`。只写 `expected` 不写 `expectedChecks` 也合法（仅作说明展示）。检查条目可带可选 `label`（短结论）/ `message`（说明），报告优先展示可读结论、原始值折叠（V3 R10）。flow 顶层可选 `description` 写内容介绍（进报告 `description`，列表「内容介绍」列与详情页展示；缺省回退 `expected` → 首条 `log` 文案 → 步骤摘要）。报告详情页有固定「检查功能介绍」与带「是否通过」列的检查表；同 flow 多份报告同页按场景表格行切换步骤明细；网络断言的 `order` 检查单独用「请求顺序要求」表。

**网络断言（独立板块，V3 R2/R4）**：请求时序 / 禁止请求 / 参数依赖 / 契约断言一套独立 op 组，不写负向 `evaluate`、不靠 `sleep` 猜时序。语义是**数据依赖序**而非时间轴：`order` 锚点 = 前者响应完成 → 后者请求发起，链式 `urls` 逐对展开，多发默认不失败；`forbid` 禁止请求出现即失败；`paramDep` 断言 B 请求携带 A 响应字段值（`in: query.<名> | body.<路径> | body`）；`strict: true` 显式开全序。`request` 次数断言 `count` / `atLeast` / `atMost` / `not`；`mock` 支持 `delayMs` / `sequence` / `failTimes`。`apiCapture` + `apiAssert` 对真实流量做 JSON 两档（`subset` 默认 / `exact`）与头 / 文本断言，完整流量落 flow 产物文件夹内 `traffic/run-<n>/`（敏感头打码，体不截断）。报告 JSON 带 `requestSequence`、HTML 报告独立「网络断言」板块（mock 摘要 / 检查结果 / 可展开时间轴 / 违规高亮）；重复请求与错误重试在时间轴与场景行时序链上直接标注（`重复 第n次` / `重试 第n次`，顶部计数 `重复请求 / 重试`，`request` 次数断言进网络检查表）；feature / dashboard 聚合时时序链跟随各自场景行。

```json
{
  "expectedChecks": [
    { "op": "order", "urls": ["/api/list", "/api/detail"] },
    { "op": "paramDep", "request": "/api/detail", "from": "/api/list", "field": "items[0].id", "in": "query.id" },
    { "op": "forbid", "urlPattern": "/api/deprecated" }
  ]
}
```

**接口契约文档（apiCapture / apiAssert flow 自动产出，失败也产）**：把第一遍的真实流量汇总成「前端发了什么 / 后端返回什么」的自包含页面——每个字段按 🟢 已断言 / 🟠 未断言 / 🔴 不符 / ⚪ 非 JSON·二进制 着色（着色口径是「断言是否覆盖」，不代表前端是否消费），头部表敏感头打码，小 body（≤1 MiB）内嵌 JSON 树、大 body 只给大小 / 类型并链接到 flow 产物文件夹内 `traffic/run-<n>/` 原始文件（≥100 MiB 另标 huge）。`<name>.api.json` 是同内容的机器可读版（同在产物文件夹），AI 排查契约失败先读它再读 traffic 原文；报告列表服务 / MCP `pageBaseUrl` 静态托管 `smoke-out/`，HTML 直接点开。

## 步骤库（`*.steps.json`）

开发把可复用节点连同依赖 / 参数默认值写进独立文件交给测试；flow 只写组合 `{ "use": "步骤名" }`。

```json
{
  "kind": "smoke-steps",
  "version": 1,
  "steps": {
    "open-upload-dialog": {
      "description": "打开上传弹窗",
      "steps": [
        { "op": "click", "target": "[data-testid=\"upload-button\"]" },
        { "op": "wait", "target": "[data-testid=\"upload-dropzone\"]" }
      ]
    },
    "pick-file": {
      "description": "上传一个文件",
      "requires": ["open-upload-dialog"],
      "params": { "file": "sample.md" },
      "steps": [{ "op": "upload", "target": "[data-testid=\"upload-dropzone\"]", "files": ["${file}"] }]
    }
  }
}
```

```json
{ "kind": "smoke-flow", "version": 1, "name": "upload-doc",
  "steps": [{ "use": "open-upload-dialog" }, { "use": "pick-file", "file": "D:/测试文件.md" }] }
```

- **自动发现与隔离**：放 `scripts/steps/*.steps.json` 无需 `--steps`（按文件名排序合并；显式 `--steps` 优先）；跨文件同名步骤校验失败；不同项目各有自己的 `scripts/steps/`。
- **参数优先级**：use 条目字段 > `--param k=v` > 环境变量 `SMOKE_PARAM_<NAME>` > 环境配置 profile 的 `params`（V3 R15） > 步骤库默认值 > 自动变量；`params` 写 `null` = 无默认、必须提供。参数覆盖面（V3 R11）：`url / path / target / value / label / js / name / message / frame / urlPattern / bodyFile / method` 与所有其余字符串字段都可写 `${参数名}`；**整项占位**（字段值恰好是一个 `${参数名}`）可切换类型化字段——展开后按值内容自动转型（数字样→数字、`true`/`false`→布尔、其余→字符串），同一节点据此切换 mock 文件 / 请求模式 / 状态码（如 `status: "${statusCode}"`）；部分插值（`前缀-${x}`）结果恒为字符串。展开后非法的占位值在校验期报类型错，缺参数报错会列出三种提供方式。
- **节点内声明校验（V3 R11）**：步骤定义可带 `checks: [...]`（只读检查 op：`assert` / `evaluate` / `request` / `order` / `forbid` / `paramDep`，可带 `label` / `message`，可写 `${参数}` 占位）；use 展开时按出现顺序追加进 flow 的 `expectedChecks`，全部通过才 `pass:true`。
- **自动变量**：`${pageUrl}`（最近一次 goto/click 后 URL）、`${lastFile}`（最近一次 upload 的文件名）。
- **`requires`**：按展开顺序检查前置步骤；步骤库内不允许嵌套 `use`。
- 校验失败退出 1，带位置提示。

```bash
node node_modules/fast-smoke/dist/bin/run.cjs --list-steps
node node_modules/fast-smoke/dist/bin/run.cjs --url https://test-env.example.com --param file=a.md upload-doc.json --report
node node_modules/fast-smoke/dist/bin/run.cjs --steps doc.steps.json --list-steps
```

## 远程线（无源码 / 无产物）

任意空目录放 flow 即可，无需适配器文件：内置远程适配器（`src/remoteAdapter.cts`）用 headless Edge 直连测试环境，`flow.target` 任意。也可把地址写进 flow 的 `baseUrl`（不带 `--adapter` / `--url` 自动走远程线）；两者同时存在 `--url` 胜出。

- **登录**：普通表单登录写 `setup` 步骤；验证码 / 扫码 / SSO 用登录态复用：

```bash
# 登录 flow 跑一次存盘（或人工登录后存盘）
node node_modules/fast-smoke/dist/bin/run.cjs --url https://test-env.example.com login.json --save-state auth-state.json
# 业务 flow 注入登录态
node node_modules/fast-smoke/dist/bin/run.cjs --url https://test-env.example.com scripts/flows/biz.json --storage-state auth-state.json
```

- 跑前自动探可达性（V3 R9）：有限退避重试（共 3 次）再判失败——瞬时抖动不再直接 ENV-ERROR；失败时 `envChecks` 的 `hint` 按错误分类给修复提示（DNS 解析失败 / 连接被拒 / 连接超时 / TLS 证书 / 网关 5xx，附已重试次数）；环境确定没问题想硬跑时加 `--skip-preflight`（报告带跳过标注）。网络不通 / 5xx 重试后仍失败 → 退出码 `2`，不算功能失败。
- `--url` 不要带 query / fragment：带了会被剥离只留 origin+path 做拼接基座（避免与 flow 里带 query 的 `path` / `url` 拼坏），stderr 有一行「已剥离」提示（只显示剥离后 URL，不回显原始 query）。
- 请求头注入鉴权（V3 R8）：`--header "Authorization: Bearer xxx"`（可多次）注入浏览器 context；值只走命令行与 Playwright，报告 / 日志只记头名。
- `--dry-run` / `mock` / `--trace` / `--repeat` / `--report` 全部可用。

## 环境配置（V3 R15：JSON profile + 原项目环境文件复用）

不想把地址 / token 直接写进命令行或交给 AI，也不想新建文件时，用环境配置：

```jsonc
// smoke-env.json（放项目根，默认自动发现；可安全进库，只写变量名）
{
  "envFiles": [".env.test"],                     // 复用原项目已有的环境文件（dotenv 语法）
  "baseUrl": "env:SMOKE_BASE_URL",               // 或直接写字面量地址
  "headers": { "Authorization": "Bearer env:SMOKE_TOKEN" },
  "storageState": "env:SMOKE_STATE",
  "params": { "tenant": "test" }
}
```

- **默认自动发现**：cwd 下有 `smoke-env.json` 就加载；有 `smoke-env.local.json` 时本地覆盖（headers / params 按名合并、其余字段后者覆盖、`envFiles` 拼接）；`--env <file>` 显式指定（替换自动发现），`--no-env` 关闭。
- **复用原项目环境文件**：`envFiles` 或 CLI `--env-file .env.test`（可多次）直接读 dotenv（`KEY=VALUE` / `#` 注释 / 引号 / `export K=V`），不用新建配置。
- **`env:<名>` 引用**：profile 的 `baseUrl / headers / storageState / params` 和 CLI 的 `--url / --header 值 / --param 值 / --storage-state` 都可用，可嵌在字符串中（`Bearer env:TOKEN`）；缺失变量直接报错并列出变量名与已加载的环境文件。
- **优先级**：显式 CLI 参数 > profile（`.local` > 基础）> flow；变量取值：进程环境变量（非空）> CLI `--env-file`（后者优先）> profile `envFiles`（后者优先）——本地真实环境永远最高。
- 报告 / 事件流 / 日志不出现解析后的明文值（headers 只记头名、值 `***`）。

## 页面加载性能（`perf` + `throttle`）

flow 顶层写 `"perf": true`（只采集）或 `"perf": { "budget": { "loadMs": 3000 } }`（采集 + 预算断言）；顶层 `"throttle"` 声明弱网 / 低端机仿真：

- 每次导航采 TTFB / FCP / DCL / load / LCP / 资源数 / 体积与最慢资源 topN；budget 键白名单 `ttfbMs / fcpMs / dclMs / loadMs / lcpMs / resourceCount / transferKB` + 交互级 `cls / inpMs`，导航级任一超标该 goto 步判失败（reason `perf-budget`，exit 1），交互级在 flow 收尾判定、超预算整个 run 判失败。
- 交互指标：CLS（无输入布局抖动求和，简化口径）、INP（事件耗时 p75 近似，无真实交互恒 null）、longtask 计数，挂在 `perf.interaction` 下、flow 收尾统一采一次。
- 节流仿真：`"throttle": "slow-3g"` 字符串简写或 `{ "profile": "slow-3g", "cpu": 4 }`；档位 `slow-3g / fast-3g / offline`，或自定义 `{ download, upload, latency }`（与 profile 互斥）；CDP 网络层仿真、mock fulfill 不受影响；报告顶层署名档位——性能数据不看档位就是耍流氓。
- 报告「加载性能」板块逐导航出指标格子、✓ / ✗ 预算判定与最慢资源表 + 交互性能子块；`--repeat` 下展示取中位数、budget 按遍判定。
- 口径注意：跨域资源与 mock fulfill 的体积是近似（`transferKBApprox`）；与 `page.clock` 假时钟同用指标失真（`clockDistorted`），budget 判定仅供参考；Electron 离屏窗口无渲染帧，`interaction` 按 null 展示；remote `--url` 线预算写宽松值（指标随目标环境网络）。详见[契约参考](contracts.md)「加载性能」。

## 过渡耗时（`transition`：SPA 软导航 / 交互过渡）

新 op `transition`：显式圈定一次软导航 / 交互过渡（SPA 路由切换没有 navigation entry，`perf` 覆盖不到；弹窗打开、tab 切换同款）：

```json
{ "op": "transition", "target": "text=设置", "settle": { "quietMs": 500, "selector": ".settings-panel" }, "budget": { "settleMs": 2000 } }
```

- 语义：点击 target → 等 settle 条件满足 → 计一次耗时（页面内 `performance.now()` 打点）。`settle` 必填且 `quietMs` / `selector` 至少其一（都不写校验拒绝）；都写 = 都满足。
- `budget.settleMs` 超标该步判失败（reason `transition-budget`，exit 1）；settle 永不满足超时（`transition-settle-timeout`）；与 `page.clock` 同用耗时失真（`clockDistorted`），budget 跳过；**有后台轮询的应用 quietMs 永不落定**（如 revision 心跳轮询），settle 用 selector 锚点。
- 报告「过渡耗时」板块逐条出 trigger / settleMs / settle 条件与 ✓ / ✗ 预算判定；`--repeat` 下展示取中位数、budget 按遍判定；`--dry-run` 跳过不执行。详见[契约参考](contracts.md)「过渡耗时」。

## 失败怎么读

- **退 2（环境）**：报告 `envChecks[]` 每项带 `hint`（缺 Edge、入口页不存在、远程线不可达等），照着修环境，**不要改 flow**。
- **退 1（功能失败）**：看 `step-fail` 事件与 `fail-step<N>.png`：
  - `target-not-found`：看 DOM 摘要实际渲染了什么（文案变了改 flow；接口没回看 `requestsTail` / `inFlight`；页面没渲染 → 功能 bug）；iframe 页面看诊断包 `frames[]`——哪个 frame 有内容、目标在哪个 frame 命中，一眼定位选择器写错还是 frame 写错
  - `assert-mismatch`：expected vs actual 对照源码 / 接口
  - `request-missing`：看 `requestsTail` 判断请求是否发出
  - `page-error`（重试 1 次后仍挂）：页面异常，报 bug 附 console
- **卡死**：`--live` 交互模式，stalled 时自动暂停并截图，可临时插 op 试探后 `resume`。

## 多条 flow 聚合

**自动聚合（V5）**：带 `--report` 跑一条属于功能清单的 flow（`scripts/flows/<slug>/` 下有 `<slug>.feature.json` 且 points 引用它），跑完自动重产 `smoke-out/<slug>/<slug>.feature.html`——不用手动跑聚合器；清单里还没跑的点宽容跳过、报告里标「尚未跑」；聚合失败只 stderr 告警不动退出码；`--no-feature-report` 关闭。手动聚合仍是全齐严格语义（缺任一点退出 1）。

```bash
# 功能级报告：读 <slug>.feature.json 清单 → 五板块 HTML（整体效果/验收表格/待确定项/问题/修复）
# V2：清单放需求子目录 scripts/flows/<slug>/<slug>.feature.json → 报告产 smoke-out/<slug>/<slug>.feature.html
# V1 兼容：清单在 flows 根目录 scripts/flows/<feature>.feature.json → 报告产 smoke-out/<feature>/<feature>.feature.html
node node_modules/fast-smoke/dist/bin/feature.cjs scripts/flows/<slug>/<slug>.feature.json
# 看板：聚合项目全部 smoke-out → dashboard.html
node node_modules/fast-smoke/dist/bin/dashboard.cjs [--roots <项目根...>] [--out <dir>]
# 存量迁移：按 flows 根目录 *.feature.json 清单把清单与被引用 flow 挪进需求子目录（缺省 dry-run，--apply 执行）
node node_modules/fast-smoke/dist/bin/flows-migrate.cjs [--apply]
```

功能清单格式：`{ "kind":"smoke-feature", "version":1, "name":"A功能", "description":"本功能冒烟验证什么（显示在功能详情标题下）", "points":[ { "file":"<flow名>", "title":"功能点", "desc":"测什么 / 验证点（写清楚，报告表直接展示）", "fix":"标注修复", "pending":"待确认项" } ], "pending":[], "issues":[] , "fixes":[] }`（`description` 与功能点 `fix` / `pending` 为可选字段）。**需求归属 = flows 目录结构**：清单与它的 flow 放同一个需求子目录 `scripts/flows/<slug>/`（slug 用英文，`name` 用中文作报告标题），功能报告产 `smoke-out/<slug>/<slug>.feature.html` 并与各 flow 产物文件夹同层（详情链接同层相对路径）；flows 根目录 flow = 临时冒烟（产物落 `smoke-out/tmp/`）。验收表格列含「预期结果 / 冒烟问题 / 修复情况 / 待确定项」（预期结果 = flow expected 目标文本 + 检查 N/N 摘要，无目标给「—」；冒烟问题自动提取 + 清单注记，不用滚到底部板块），点功能点行切换下方该点的步骤明细 / 检查项面板；「查看详情」进单报告页并带 `?from=` 返回本功能详情。**冒烟详情必须说清楚**：flow 顶层写 `description`（测哪个页面/功能 + 操作 + 验证什么），有目标写 `expected` + 多条 `expectedChecks`，功能清单写 `description` 与各 `points[].desc`。

**报告列表服务**：`npx smoke-report [--cwd <项目根>] [--port N]` 起只绑 `127.0.0.1` 的只读静态服务挂载 `<cwd>/smoke-out/`，打印地址后浏览器打开就是看板式报告列表（`/`，含每条 flow 的「内容介绍」列——`description` → `expected` → 首条 `log` / 步骤摘要自动回退——与单份报告 / 截图 / 视频链接）；Ctrl+C 退出。与 MCP 的 `pageBaseUrl` 共用同一实现（`src/mcp/reportServer.cts`）。不想起服务时用静态看板 `node node_modules/fast-smoke/dist/bin/dashboard.cjs --out smoke-out/dashboard` 后直接打开 `dashboard.html`，或单份 `smoke-out/<flow>/<name>.report.html`。

**数据表导出（交付 / 汇总）**：`npm run smoke -- <flow> --report --report-style data-table` 产单张干净数据表（同名 `.report.html`）——「复制」按钮弹**选列弹窗**（勾列 + 拖拽排序 → 确定 → 表格 HTML 直接进剪贴板，粘贴即现成表格；只影响本次复制，不动页面视图与记忆），「列 ▾」列管理器（显隐 / ↑↓ 调序 / 显示名改名，状态记忆重开保持）与浏览器全选复制两条路仍在。**双产物互链**（V2）：跑完数据表页有「完整报告」按钮、完整报告页 topbar 有「▦ 数据表」按钮，互相跳转（`--report` 总是两种版式各落一份）。行粒度 `--report-rows detail|summary`；列默认集 `--report-columns flow,pass,durationMs` 或项目 `scripts/report-export.json`：

```json
{ "kind": "smoke-export", "version": 1, "html": {
  "style": "data-table",
  "rows": "detail",
  "columns": [ { "label": "用例名", "value": "flow" }, "pass", { "label": "耗时(s)", "value": "durationMs", "format": "seconds" } ]
} }
```

可用列键（flow 级）：`flow / pass / env / mode / envLabel / failedStep / durationMs / stepCount / scenarioTypes / target / finalPng(图) / video / reportPath`；行级（仅 detail）：`index / op / ok / ms / label / message / detail / failPng(图)`。`value` 非法键报错并给出合法清单；完整契约见 contracts「报告版式与数据表导出」。

看板 `--roots` 缺省聚合 cwd；`--out` 缺省包目录下 `report-out/`（建议显式指定）。产出 `dashboard.html` + `dashboard.json`，并把报告产物按 smoke-out 内相对结构汇聚到 `<out>/reports/<项目>/`（V2 需求两层 / V1 一页一夹 / V0 平铺都保持原形汇聚）。运行明细在 flow 名下展示报告的 `expected` 用例说明（旧报告无该字段不渲染，最多两行、悬停看全文）；看板本机报告页（MCP `pageBaseUrl`）同款。

## MCP 接入

内置 MCP stdio server（手写 JSON-RPC 2.0，零新依赖）：任意 MCP 客户端直接调工具。**每项目一实例**，server 起在项目根 cwd，只认本 cwd 的 `scripts/flows/` 与 `smoke-out/`。

```bash
claude mcp add smoke -- node node_modules/fast-smoke/dist/bin/mcp.cjs --cwd <你的项目根>
```

其它支持 MCP 的客户端（Cursor / Codex 等）在各自配置里登记同样的 stdio 命令即可，例如 `mcpServers` 形状：

```json
{
  "mcpServers": {
    "smoke": {
      "command": "node",
      "args": ["node_modules/fast-smoke/dist/bin/mcp.cjs", "--cwd", "<你的项目根>"]
    }
  }
}
```

| 工具 | 用途 |
| --- | --- |
| `smoke_list_flows` | 列 flow / feature 清单 / `stepLibraries` / 最近报告摘要 |
| `smoke_dry_run` | 跑 dry-run 子进程，返回带 `pending[]` 的报告与地址；支持与 `smoke_run_flow` 相同的公共入参（无 `reportName`） |
| `smoke_read_report` | 读报告 JSON + 可打开地址（`reportHtml` / `reportHtmlHint`） |
| `smoke_read_events` | 增量读事件流（`offset` 字节游标，`hasDone` 判终态，附 `run` 状态） |
| `smoke_run_flow` | 后台跑 flow（spawn `run.cjs` detached），立即返回句柄；`report: true` 才产 HTML 报告 |
| `smoke_wait_flow` | **等待汇报（准推送）**：一次调用等到 `done` / 异常退出 / 超时，返回增量事件 + done 摘要 + 报告摘要与 HTML 地址；超时带 `nextOffset` 可续等 |
| `smoke_feature_report` | 聚合功能级报告 |
| `smoke_probe` | **场景探测（冷启动）**：url / flow 二选一，只读扫描控件归类模式并物化节点库，返回精简 `nodes[]` 索引 + patterns 摘要 + 产物地址；产物固定落 `<cwd>/smoke-out/probe/` |

- **`smoke_run_flow` / `smoke_dry_run` 公共入参**（V3 补齐，与 CLI 新能力对齐）：`params`（`--param`，对象）、`headers`（`--header`，对象，值可写 `env:<名>`）、`url`（`--url` 远程线，支持 `env:<名>`，与 `adapter` 互斥）、`envLabel`、`envProfile`（`--env`）、`envFiles`（`--env-file` 数组）、`skipPreflight`、`storageState`（cwd 内相对路径或 `env:<名>`）；`smoke_run_flow` 另支持 `reportName`（`--report-name`，改报告 / 事件流基名，按 flow 名读事件流与报告时仍通过 tracked run 回查）。
- **本机报告页首页**：MCP 工具返回 `pageBaseUrl` = MCP 进程内按需起的只读报告页服务（只绑 `127.0.0.1`；Host 校验 / 路径防穿越 / 无缓存 / Range），浏览器打开 `/` 就是 `smoke-out/` 全部冒烟报告的看板式列表，单份报告 HTML 用 `reportHtml` 地址。产物地址对象 `{ path, absPath, fileUrl, url }`：`fileUrl` 恒有，`url` 需报告页服务已启且产物在 `smoke-out/` 下。只读工具（`smoke_list_flows` / `smoke_read_report` / `smoke_read_events` / `smoke_wait_flow`）带 MCP `annotations.readOnlyHint: true`；`smoke_run_flow` / `smoke_dry_run` 标 `openWorldHint: true`。
- **并发**：不同 flow 可同时跑（多个 `smoke_run_flow` 各拿 handle 再分别 `smoke_wait_flow`，或 CLI 各起进程；各自写各自的产物文件夹，互不干扰）；同一 flow 已有存活 run 时拒绝并发（CLI 同 flow 并行会互相覆盖同名产物）；同 flow 要多份产物用 `--report-name` / `--out-dir` 隔离。起跑前清同名旧产物；`done` 先于报告落盘，`smoke_wait_flow` / `smoke_read_report` 会等子进程退出（≤5s）。
- 安全边界：路径参数必须在 cwd 内；flow / feature 只认 `scripts/flows/` 白名单；`flow` 与 `path` 互斥。
- live 模式不暴露（继续用 CLI + curl 直连控制通道）。
- MCP 是拉模式（server 不能主动推消息给模型）：跑完用 `smoke_wait_flow({ flow })` 一次等到 `done` 并取报告摘要，不要自己死循环轮询 `smoke_read_events`。

## 常见坑

- **「按钮点了没反应」**：先强刷排除旧资源缓存；`--dry-run` 显示 `suspect` 说明选择器真没匹配上。
- **SPA 首屏请求要 mock**：`goto` 的 URL 加查询参数触发整页 reload，否则 launch 时的首屏请求拦不到。
- **`assert` 是即时断言**：点击后立刻 assert 可能跑在渲染前，用 `wait` 先等元素或 `waitGone` 等遮罩。
- **`:hover` 展开的菜单**：用 `move` 到触发元素再 `click`。

## 协作方式（开发 · 测试 · AI）

| 角色 | 怎么用 |
| --- | --- |
| **开发** | 写 `scripts/flows/*.json` + `scripts/steps/*.steps.json`；`npm run smoke -- scripts/flows/<name>.json --report --repeat 3`；报告附 PR |
| **测试** | 基于步骤库拼 flow 或用 `use` 节点；预期写 `expected` / `expectedChecks`；固定加 `--require-steps`；看 HTML 报告判定标记与预期满足情况 |
| **AI** | 读随包 `smoke-flow` skill；`--dry-run` 秒级验选择器、`--live` 卡死诊断、`--report` 交付、`--repeat 3` 验收；MCP 模式由 `smoke_run_flow` / `smoke_read_report` 闭环 |

**开发自用 vs 测试使用**：开发自用允许 inline op；测试使用必须步骤库（`--require-steps` 强制），只允许 `{"use":"步骤名"}` + `screenshot`/`log` + 顶层 `expected` / `expectedChecks`。

**AI 冒烟对比（为什么执行循环不进模型）**：AI 实时操作浏览器每步一轮模型推理 + 页面快照进上下文（每步 10–50 KB）；写脚本循环 3–10 轮。fast-smoke 只需 1–2 轮写 flow，执行是 1 条命令（实测 10 步 flow 0.3 KB ≈ 80 tokens；纯 UI 动作 ≈ 1.4s），重跑 / CI 0 token，大输出落文件不塞上下文。
