# fast-smoke — 通用冒烟流程 Runner 公共核

[![CI](https://github.com/newStu/fast-smoke/actions/workflows/ci.yml/badge.svg)](https://github.com/newStu/fast-smoke/actions/workflows/ci.yml)

flow JSON 驱动的 UI 冒烟测试工具：把「打开页面 → 点哪里 → 按什么键 → 断言什么」写成一份 JSON，它起 headless Edge 真浏览器执行，产出通过/失败结论 + 截图 + 自包含 HTML 报告。不依赖任何测试框架知识，会写 JSON 就能用。

唯一第三方依赖 `playwright-core`（驱动本机 Edge / Chrome，无需下载浏览器内核）。公共核**零项目知识**：各项目自带 `scripts/smoke-adapter.cjs` 引入本核；不建 workspace、不装 `file:` 依赖。

> **为什么叫 fast**：参照系是「AI 实时操作浏览器 / AI 写脚本循环」——执行循环移出模型、重跑 0 token、纯 UI 动作 ≈1.4s；**不是**比 Playwright 引擎本身更快。
>
> 注：文末「落点与文件地图」等节属于开发维护说明，浏览器线依赖 Playwright；不要求预先读过任何方案文档。

## 和普通冒烟的区别

普通冒烟 = 会测试框架的人写 Playwright / Cypress / Selenium / 自研 CDP 脚本跑；fast-smoke = **一份 flow JSON 描述「点哪里 → 断言什么」**，开发写、测试给环境跑、AI 也能生成，不要求会写代码。

| 维度 | 普通冒烟（手写脚本） | fast-smoke（flow JSON） |
| --- | --- | --- |
| 怎么写 | 写代码（框架 + 语言绑定，选择器/等待/断言都是编程） | 写 JSON：`goto` / `click` / `input` / `assert` / `upload` …（ops 速查见下） |
| 谁能写 | 懂该测试框架的研发 | 开发、测试、AI 都能写；会看页面就会写 |
| 跑起来要什么 | 装框架、浏览器驱动、起 dev server | `npm i -D fast-smoke` + 本机 Edge；`smoke-init` 铺样板；测试端零项目文件 `--url` 直连测试环境 |
| 怎么写步骤 | 每份脚本各自实现，复制粘贴 | 开发提供独立**步骤库** `*.steps.json`（缺省自动发现 `scripts/steps/*.steps.json`），flow 只写 `use` 组合；`requires` 校验依赖顺序；`--list-steps` 列可选项 |
| 参数/换环境 | 改代码里的 URL / 路径 | 默认全自动：`${pageUrl}` / `${lastFile}` 运行时自动带；换环境 `--url`，换文件/表单值 `--param`（不用改 flow） |
| 退出码语义 | 失败一律 red（环境没起来也算测试失败） | 三分：0 pass / **1 功能失败** / **2 环境起不来**；报告 `envChecks[]` 逐项给 hint——环境问题不冤枉功能 |
| 失败现场 | 看堆栈 / 日志，手动重跑复现 | 失败步自动附 `fail-step<N>.png` + 可见 DOM 摘要 + 请求尾部 + console 错误；`--live` 可现场暂停、插 op 试探；`--trace` 产 `trace.zip` 回放 |
| 稳定性 | 等待/重试靠自己写 | auto-wait + 可见性过滤；`--dry-run` 秒级只找不点先验选择器；`--repeat N` 连跑判 flaky；stalled 检测自动拍现场 |
| 报告 | 控制台日志 / JUnit XML | 报告 JSON（结构化）+ 自包含 `.report.html`（截图内嵌、点图放大）+ 事件流 `.live.jsonl` |
| 接口/异常态 | 测 UI 就是 UI | 网络捕获 + `request` 断言某请求发生；`mock` 浏览器层拦接口，测错误态 / 空态 / 慢接口 |
| 对 AI | 生成/维护脚本成本高 | 契约化 ops 表 + `--dry-run` 反馈闭环（报 `target-not-found` 附实际 DOM 摘要）+ 步骤库可选清单，AI 能独立写、验、改 |
| 适用边界 | 全量 E2E / 复杂业务逻辑 | 冒烟、关键路径回归、UI 改动验收（不替代单元测试） |

### AI 冒烟对比：token 消耗与速度

普通「AI 冒烟」常见两种形态：**AI 实时操作浏览器**（Playwright MCP / browser-use / computer-use 一类，每步看快照→想→点）和 **AI 写脚本循环**（写 Playwright 脚本 → 跑 → 读报错 → 改）。两者的大头开销都在「模型留在执行循环里」；fast-smoke 把执行循环移出模型——AI 只负责写/改 flow 与判图，其余由机器（不限 token 的时间）做。

| 维度 | 普通 AI 冒烟（实时操作 / 写脚本循环） | fast-smoke |
| --- | --- | --- |
| 模型轮次 | 实时 Agent 每步一轮（快照→推理→动作）+ 失败重试；写脚本循环 3–10 轮 | 写 1 份 flow 1–2 轮（或只写 `use` 组合）；执行是 1 条命令，**模型不进执行循环** |
| 上下文 token（一个约 10 步流程，单位统一 KB（≈tokens）） | 每步页面快照/可访问性树 10–50 KB（≈2.5k–12k tokens），10 步 100–500 KB（≈2.5 万–12 万 tokens）；重跑再烧（量级经验值，未实测） | **实测体量**：10 步 flow 0.3 KB（≈80 tokens）；整份步骤库 1.2 KB（≈290 tokens）；速查 `SKILL.md` 24 KB（≈6k tokens，读一次可复用）；失败回读 DOM 摘要 <1 KB（<250 tokens） |
| 截图 | 每步截屏进上下文：约 30–200 KB/张（≈几百~上千 tokens/张） | 默认不进上下文：截图落 `smoke-out/`，只在收尾判图时读 1 张（约 30–200 KB） |
| 执行耗时（不含模型） | 每步模型推理 + 工具往返，通常秒~十秒/步；10 步 30–100s+（量级经验值，未实测） | **实测**（本机 Edge）：简单 3–4 步 1.4–2.1s（含启动浏览器）；一个 10 步真实页面流程 19.5s——其中显式 `sleep` 8.5s + 等页面接口 8.6s，**纯 UI 动作 ≈ 1.4s** |
| 重跑 / 回归 | 再走一遍模型循环 | `--repeat N` / CI 直接跑，**0 token**；改 JSON 再跑一条命令 |
| 测试同学自己跑 | 通常跑不动（要 AI 在场） | 拿到 flow + 步骤库 + 一行命令自己跑，不产生 AI token |
| 大输出（DOM / 日志） | 塞进上下文，挤爆窗口 | 落文件（报告 / 截图 / trace / 事件流），回给 AI 的只有一行摘要 + 按需读报告 |

一句话：**AI 的 token 花在「写 flow、看最终截图」，不花在「逐步等页面、反复重试、读整棵 DOM」上**；单次冒烟从「每步等模型」变成「一条命令秒级」。表中标「实测」的来自 2026-12-21 本机跑 kb 上传 10 步流程与 testbed 回归的报告（`durationMs` / 文件字节）；标「粗估/量级经验值」的未用真实 tokenizer 或对照 Agent 实测，随页面复杂度与模型而异。

## 我们的特色

- **一份 flow JSON = 一条可执行用例**：`goto / click / input / assert / screenshot / mock / request` 全是声明式 op，不写代码、不依赖测试框架；可组合步骤库 `*.steps.json`（`use` + `requires` + `params`）复用业务节点。
- **用例预期结果先写后判**：flow 顶层 `expected`（支持测试给的模糊原文）+ `expectedChecks`（`assert` / `evaluate` / `request` 只读检查）；步骤跑完自动执行，全部满足才 `pass:true`；只写预期文本时作为说明展示，不硬编精确文案。
- **三态判定 + 可读 HTML 报告**：`--report` 产自包含 `smoke-out/<name>.report.html`，场景表格前有判定标记 —— **通过**（`✓`，确定成功）/ **失败**（`✕`）/ **无法识别**（`?`：环境挡板、dry-run 分诊、运行被停止）；另有「用例预期结果」区块（满足 / 未满足 + 逐条检查）、截图内嵌可放大、可选过程视频。
- **交付面选项显式可控**：`--report` 报告、`--video --step-interval <ms>` 过程录屏（每步最小停留，保证录屏细节）、`--trace` 排查、`--repeat 3` 验收、`--dry-run` 只找不点；未带 `--report` 结束会提示，MCP 句柄带 `hint`。
- **真实环境都能跑**：本地静态产物 / Electron / dev server 走适配器；没有源码与构建产物时 `--url <测试环境>` 远程线任意空目录直连，`--storage-state` / `--save-state` 复用登录态。
- **AI 原生**：npm 包内置 `smoke-flow` skill（`postinstall` / `smoke-init` / `smoke-skill` 自动装到项目 `.claude/skills/smoke-flow/SKILL.md`）；内置 MCP 服务（`smoke_run_flow` / `smoke_read_events` / `smoke_read_report` 等）；`--dry-run` 选择器分诊 + 失败 DOM 摘要让 AI 能独立写、验、改。
- **诊断现场不丢**：失败自动附 `fail-step<N>.png` + 可见 DOM 摘要 + 请求尾部 + console 错误；`stalled` 检测自动拍现场；`--live` 可现场暂停、插 op 试探；`--keep` 保留进程排查。

## 协作方式（开发 · 测试 · AI）

| 角色 | 做什么 | 怎么用 |
| --- | --- | --- |
| **开发** | 接适配器（`smoke-init` 铺样板）并把页面关键路径写成 flow / 步骤库；提交里带可复现 flow | 写 `scripts/flows/*.json` + `scripts/steps/*.steps.json`；跑 `npm run smoke -- scripts/flows/<name>.json --report --repeat 3`；把 `smoke-out/<name>.report.html` 附 PR / 提测说明 |
| **测试** | 给用例预期结果（可模糊）+ 测试环境地址；用步骤库节点拼 flow / 直接跑 flow 看判定 | 必须基于步骤库（没有就找开发要）；预期结果写进 `expected` / `expectedChecks`；跑法固定加 `--require-steps`（MCP：`requireSteps: true`），flow 只用 `use` 节点 + `screenshot`/`log`；看 HTML 报告里的 `通过 / 失败 / 无法识别` 与「用例预期结果」满足情况；失败把报告 + `fail-step*.png` 转开发 |
| **AI（Claude Code 等）** | 读随包 skill，按三阶段写 flow：盘点节点 → 写节点模板与说明 → 拼 flow；跑完判图出账 | `skill` 自动装到 `.claude/skills/smoke-flow/SKILL.md`；用 `--dry-run` 秒级验选择器、`--live` 卡死诊断、`--report` 交付、`--repeat 3` 验收；MCP 模式下由 `smoke_run_flow` / `smoke_read_report` 闭环执行 |
| **多人 / 多环境** | 共享同一份 flow 与步骤库，换环境不换流程 | `scripts/flows/` 与 `scripts/steps/` 随项目入库；`smoke-out/` 入 `.gitignore` 不入库；同一条 flow 只换 `--url` 跑不同测试环境；报告文件可贴 PR / 工单 / 群，不需要对方装环境 |

**协作约定**
- flow 与步骤库入库评审；报告 / 截图 / 视频 / trace 都是派生产物不进库。
- 测试给模糊预期时：保留原文进 `expected`，能从前端源码提取的落成内容级 `assert`，动态状态用 `evaluate` / `request`，落不了机器检查的和测试确认或记待确定点。
- 交付前用 `--repeat 3` 过一遍非 flaky；交付报告看三件事：判定标记、预期结果满足情况、关键节点截图/视频。

## 两种使用场景（开发自用 vs 测试使用）

| 场景 | 步骤库 | flow 写法 | 跑法 |
| --- | --- | --- | --- |
| **开发自用**（写 flow / 接页面 / 调选择器 / 一次性回归） | **可有可无**：直接 inline `click` / `input` / `assert` / `wait` 等 op 完全允许；复用多了再抽模板 | 任意合法 op | `npm run smoke -- scripts/flows/<name>.json --report` |
| **测试使用**（测试同学跑用例 / 给测试写用例 flow / 把测试用例落成冒烟） | **必须有步骤库**：`scripts/steps/*.steps.json` 非空或显式 `--steps`；没有就找开发要，或先建节点模板请开发确认，不凭感觉写裸选择器 | setup / steps **只允许步骤库节点 `{"use":"步骤名"}`**（另允许 `screenshot` / `log`）+ 顶层 `expected` / `expectedChecks`；不写裸 `click/input/assert/...` | 加 `--require-steps`（MCP：`requireSteps: true`）：缺步骤库或出现裸 op 直接校验失败；先 `--list-steps` 看可用节点 |

## 快速上手

### 环境（一次性）

- **Node ≥ 18**（建议 22 LTS）
- **本机装有 Edge 浏览器**（Windows 默认有；macOS 装 Edge 或 `SMOKE_RUNNER_CHANNEL=chrome` 换 Chrome）
- `--video` 过程录制需要 Playwright 自己 revision 的 ffmpeg（browsers.json 钉版本，旧 `ffmpeg-1011` 目录不算数；缺失/不可用时自动降级不录制，stderr 打原因与安装命令；检测入口 `resolvePlaywrightFfmpeg()` 见 `src/lib/ffmpeg.cts`）

### 60 秒接入

```bash
# 1. 在你的项目根安装（postinstall 自动把 smoke-flow skill 装到 .claude/skills/smoke-flow/SKILL.md；
#    SMOKE_RUNNER_NO_SKILL=1 可关闭；已存在不覆盖，npx smoke-skill --force 可重装/更新）
npm install -D fast-smoke

# 2. 一键铺接入样板（自动探测 dist/build/out/public/www/项目根 的 index.html 并配好适配器；
#    探测不到则铺演示页兜底。也可显式指定：npx smoke-init --root dist --entry index.html）
#    同时把 AI 操作规范 smoke-flow skill 装到 .claude/skills/smoke-flow/SKILL.md
#    （npm install 的 postinstall 已自动装一次；已存在跳过，--force-skill 覆盖）
npx smoke-init

# 3. 跑第一条 flow —— 应看到 PASS exit=0
npm run smoke -- scripts/flows/smoke-app.json   # 探测到你的应用时
npm run smoke -- scripts/flows/demo.json        # 没探测到时（演示页）
```

跑绿后，工具链就通了。接下来只剩一件事：照生成的 `scripts/flows/smoke-app.json`（或 `demo.json`）把你的选择器和断言写进去。不支持静态目录的应用（Electron / dev server / 登录态）按下面「适配器契约」改写 `scripts/smoke-adapter.cjs` 的 `launch`。

### 没有源码 / 没有产物？远程线直连测试环境（V2）

手里只有一个部署好的测试环境 URL（测试同学、AI 派活场景），连适配器文件都不用写——任意空目录放 flow JSON 即可：

```bash
npm install -D fast-smoke
# flow.json 里不写 baseUrl，地址从命令行注入（换环境只换 --url）
node node_modules/fast-smoke/dist/bin/run.cjs --url https://test-env.example.com scripts/flows/登录.json --report
```

也可以把地址写死在 flow 的 `baseUrl` 字段里，然后**不带 `--adapter` 也不带 `--url`** 直接跑（自动走远程线）；两者同时存在时 `--url` 胜出（stderr 会提示覆盖发生），所以换环境跑同一个 flow 只换 `--url` 就行。

- 远程线用内置适配器（`src/remoteAdapter.cts`）：headless Edge 直连测试环境，不起本地服务；`flow.target` 任意（不校验适配器名，V2 `anyTarget`）。
- **登录阻拦**：普通账号密码表单在 flow 里写 `setup` 步骤（goto 登录页 → `input` → `click` → wait 登录后元素）；验证码 / 扫码 / SSO 这类无法自动填的，用登录态复用——人工或用登录 flow 先登录一次存盘，之后每次注入：
  ```bash
  # 跑登录 flow（或人工登录后存盘）→ 产 state.json
  node node_modules/fast-smoke/dist/bin/run.cjs --url https://test-env.example.com <登录flow.json> --save-state auth-state.json
  # 后续业务 flow 注入登录态
  node node_modules/fast-smoke/dist/bin/run.cjs --url https://test-env.example.com scripts/flows/业务.json --storage-state auth-state.json
  ```
  （`--storage-state` 文件不存在 → 启动失败走 env 管道 exit 2；`--save-state` 在 context 关闭前存出 Playwright storageState JSON）
- 跑前先探可达性：网络不通 / 网关 5xx → 退出码 `2`（`envChecks` 里 `remote.reachable` 带 hint），**不算功能失败**；任何 <500 的响应都算环境在线。
- V1 全部能力在远程线原样可用：`--dry-run`（对远程页面只找不点）、`mock`（浏览器层拦截接口测错误态）、`--trace`、`--repeat`、`--report`、HTML 报告。

### 写 flow：ops 速查

flow = `{ kind:'smoke-flow', version:1, name, steps:[...] }`，步骤按序执行。常用 op：

| op | 字段 | 用途 |
| --- | --- | --- |
| `goto` | `url` 或 `path` | 导航 + 等 load |
| `click` | `target`，可选 `double` / `button:'right'` / `offset` | 真实点击（自动等元素可点） |
| `input` | `target`、`value`，可选 `clear:false` / `pressEnter` | 填输入框 |
| `key` | `key`、`modifiers?` | 键盘（`ArrowUp` / `Enter` / `Control+a`…） |
| `selectOption` | `target`、`label` | 下拉选项 |
| `upload` | `target`（触发文件选择器的按钮 / 上传区）、`files`（文件路径数组，相对 cwd 或绝对路径）、`waitTimeout?` | 原生文件上传：点击 target → filechooser → setFiles（文件不存在报 `upload-file-missing`；dry-run 只找不点） |
| `assert` | `target` + `exists/hidden/text/contains/count` | 即时断言（不等） |
| `wait` | `target`、`state?:'visible'/'existent'`、`timeout?` | 等元素出现 |
| `waitGone` | `target`、`timeout?` | 等元素消失（遮罩关闭、清空） |
| `scroll` | `target` + `to:'top'/'bottom'` 或 `x/y` | 滚动 |
| `evaluate` | `js`，可选 `save:'变量名'` | 逃生舱：跑任意页面 JS，返回值存变量，后续用 `${变量}` 插值 |
| `request` | `urlPattern`、`status?` | 等 / 断言某网络请求发生过 |
| `mock` | `urlPattern`、`action:'abort'/'fulfill'`、`json?` | 拦截接口，测错误态 / 空态 |
| `sleep` | `ms` | 显式等（少用） |
| `screenshot` | `name` | 关键步骤截图 |
| `setViewport` | `width`、`height` | 改视口（测移动端布局） |
| `log` | `message` | 报告备注 |

**选择器怎么写**（按优先级）：`text=按钮文字`（用户可见语义，首选）→ `data-testid`（高频锚点）→ 稳定的 CSS class。多匹配会报 `target-ambiguous`，加 `index` 或收窄。

### 步骤库：开发给测试的独立步骤库（use 组合）

开发把步骤连同依赖/参数默认值写进独立文件（`*.steps.json`）交给测试；flow 只写组合（`{ "use": "步骤名" }`），测试换环境/换文件时用覆盖参数，不必改步骤里的选择器和路径。

- **自动发现与隔离**：步骤库放项目 `scripts/steps/*.steps.json` 时无需传 `--steps`——flow 用到 `{"use":"步骤名"}` 时 `run.cjs` 自动加载（按文件名排序合并），`--list-steps` 也自动扫描；显式 `--steps <file>` 优先（只加载指定库，可按功能隔离）；跨文件同名步骤会校验失败（报「重复定义」），不会静默覆盖。**不同项目各有自己的 `scripts/steps/`**（MCP 绑定 `--cwd`），不会互相混；同项目建议一功能一文件 + 步骤名带 `<feature>-` 前缀。MCP `smoke_run_flow` / `smoke_dry_run` 支持 `steps: ["scripts/steps/<feature>.steps.json"]` 显式选库，缺省同款自动发现；`smoke_list_flows` 返回 `stepLibraries`（可用步骤名 / 说明 / 参数 / requires），AI 写 flow 前先看即可知道有哪些步骤可复用。

**步骤库文件**（`doc.steps.json`，以「文档管理后台」为例）：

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

**flow 组合**（`upload-doc.json`）：

```json
{ "kind": "smoke-flow", "version": 1, "name": "upload-doc",
  "steps": [{ "use": "open-upload-dialog" }, { "use": "pick-file" }] }
```

- **参数默认全自动**：路径 / 文件这类参数用步骤库默认值或运行时给的值；在 use 条目上写字段 = 覆盖该参数（表单值等需要显式给的东西写这里）：
  `{ "use": "pick-file", "file": "D:/我的测试文件.md" }`
- 参数解析优先级：use 条目上的值 > `--param k=v` > 环境变量 `SMOKE_PARAM_<NAME>`（如 `SMOKE_PARAM_FILE`）> 步骤库默认值 > 自动变量；`params` 写成 `null` 表示无默认、必须从前面来源之一给。
- **自动变量**（动作执行时自动产生，不用传）：`${pageUrl}`（最近一次 goto/click 后的当前页面 URL）、`${lastFile}`（最近一次 upload 后最后一个文件的 basename），可在步骤库 / flow 任意插值字段用。
- **`requires`**：使用本步骤前必须先执行过的前置步骤（按展开顺序检查，乱序报错）。
- 校验规则：未知步骤 / 未声明参数 / 缺必填参数 / requires 未满足 → 校验失败退出 1，带位置提示；步骤库内不允许嵌套 `use`。

```bash
# 看步骤库里有哪些可选（缺省自动发现 scripts/steps/*.steps.json；别的路径加 --steps <file>）
node node_modules/fast-smoke/dist/bin/run.cjs --list-steps
# 用步骤库跑 flow；放 scripts/steps/ 时无需 --steps；参数可随时覆盖
node node_modules/fast-smoke/dist/bin/run.cjs --url https://test-env.example.com --param file=D:/我的测试文件.md upload-doc.json --report
# 显式指定步骤库（可多次）
node node_modules/fast-smoke/dist/bin/run.cjs --steps doc.steps.json --list-steps
node node_modules/fast-smoke/dist/bin/run.cjs --url https://test-env.example.com --steps doc.steps.json upload-doc.json --report
```

### 跑法（接入后的日常）

```bash
npm run smoke -- scripts/flows/<name>.json            # 正式跑（batch）
npm run smoke -- scripts/flows/<name>.json --dry-run  # 只找不点：写 flow 时秒级验选择器
npm run smoke -- scripts/flows/<name>.json --repeat 3 # 连跑 3 遍验稳定性（验收用）
npm run smoke -- scripts/flows/<name>.json --report   # 追加自包含 HTML 报告 smoke-out/<name>.report.html
npm run smoke -- scripts/flows/<name>.json --trace    # Playwright trace.zip（show-trace 逐步回放）
npm run smoke -- scripts/flows/<name>.json --live     # 交互模式（卡死排查，见下）
```

产物都在 `smoke-out/<name>/`（已 gitignore）：报告 JSON、`final.png` 终局截图、失败步 `fail-step<N>.png`、事件流 `.live.jsonl`。

### 失败怎么读

退出码：`0` pass / `1` 功能失败或 flow 写错 / `2` 环境起不来。

- **退 2**：报告 `envChecks[]` 每项带 `hint`，照着修环境（缺 Edge、入口页不存在、远程线 `remote.reachable` 测试环境不可达 / 网关 5xx 等），**不要改 flow**。
- **退 1**：看 `step-fail` 事件与 `fail-step<N>.png`：`target-not-found`（先看 DOM 摘要实际渲染了什么）/ `assert-mismatch`（expected vs actual）/ `request-missing`（接口没发出）/ `page-error`（页面异常，报 bug 附 console）。选择器写错改 flow；页面行为不对才是功能 bug（报告自带证据，直接转发给开发）。
- **卡死**：`--live` 交互模式，stalled 时自动暂停并截图，可临时插步骤试探后 resume。

### 多条 flow 聚合

```bash
# 功能级报告：一个功能 = 多条 flow，聚合成五板块 HTML（整体效果/验收表格/待确定项/问题/修复）
node node_modules/fast-smoke/dist/bin/feature.cjs scripts/flows/<feature>.feature.json
# 看板：聚合项目全部 smoke-out 出 dashboard.html（tiles / 耗时 / 未通过与挡板）
node node_modules/fast-smoke/dist/bin/dashboard.cjs
```

### 让 AI 接管（可选）

fast-smoke 自带 MCP stdio 服务，接进 Claude / 任意 MCP 客户端后，AI 能自己列 flow、跑冒烟、读报告、出功能报告：

```json
{ "smoke": { "command": "node", "args": ["node_modules/fast-smoke/dist/bin/mcp.cjs", "--cwd", "<你的项目根>"] } }
```

### 适配器契约（要接非静态站应用时看）

适配器是唯一的项目知识落点，导出 `defineAdapter({ name, preflight, launch, castLocale })`：

- `preflight()` → `[{ check, ok, hint }]`：启动前查前置（构建产物在不在、服务起没起来），任一失败落退 2；
- `launch()` → `{ page, close, baseUrl }`：起浏览器并打开入口页（Playwright page）；临时 profile / 临时端口由你管理，`close()` 负责清理（杀整棵进程树 + 清临时目录；引擎等待 `close()` 有上限——默认 15s，超时 / 失败在 stderr 告警并继续，不让 run 卡死）；
- `castLocale(page, locale)`：flow 带 `locale` 时切换语言（单语言页占位即可）。

样板（静态站）在你项目 `scripts/smoke-adapter.cjs`；要接 Electron / dev server / 登录态，照契约改 launch 即可，公共核不感知项目类型。

### 常见坑

- **「按钮点了没反应」**：先强刷页面排除旧资源缓存，再排查；`--dry-run` 显示 `suspect` 说明选择器真没匹配上。
- **SPA 首屏请求要 mock 时**：`goto` 的 URL 加一个查询参数触发整页 reload，否则 launch 时的首屏请求拦不到。
- **`assert` 是即时断言**：刚点击完就 assert 可能跑在渲染前面，用 `wait` 先等元素，或 `waitGone` 等遮罩。
- **`:hover` 展开的菜单**：用 `move` 到触发元素再 `click`，不要直接点隐藏项。

---

以下为完整用法与契约参考（快速上手之外的细节）。

## 完整用法

```bash
# 在项目 cwd 跑 flow（事件流 JSONL 写 stdout，摘要写 stderr；报告/截图/事件流落 <cwd>/smoke-out/）
node node_modules/fast-smoke/dist/bin/run.cjs --adapter scripts/smoke-adapter.cjs scripts/flows/<name>.json

# 远程线（V2）：零项目文件直连测试环境；--url 与 flow.baseUrl 同时存在时 --url 胜出
node node_modules/fast-smoke/dist/bin/run.cjs --url https://test-env.example.com scripts/flows/<name>.json

# 开关
#   --keep              跑完保留浏览器 / Electron 进程供排查（不 close、不清临时目录）
#   --repeat N          连跑 N 遍（每遍完整重启环境，只比结论 pass/failedStep/exitCode；live 不支持）
#   --dry-run           只找不点：选择器分诊 + 0 matches 三分判据（pending / suspect）
#   --live              交互模式：本机回环控制通道（127.0.0.1 + x-smoke-token 头）
#   --control-port N    live 控制端口（缺省 39800 起后扫；0 = 随机）
#   --trace             Playwright tracing → smoke-out/<name>/trace.zip
#   --storage-state <file> 注入已有登录态（Playwright storageState JSON；远程线 / 浏览器线适配器，V2）
#   --save-state <file>    跑完存出当前登录态（context 关闭前 storageState；远程线，V2）
#   --steps <file>         步骤库文件（*.steps.json，可多次合并）；缺省自动发现 scripts/steps/*.steps.json
#                          （flow 用到 {"use":"步骤名"} 或 --list-steps 时自动加载；显式 --steps 优先）
#   --require-steps        测试场景护栏：必须有步骤库，且 setup/steps 只允许步骤库节点 {"use":"步骤名"} + screenshot/log；
#                          不允许裸 click/input/assert 等 op（开发自用别带，内联 op 允许）
#   --param k=v            运行时参数（可多次；覆盖步骤库默认值）
#   --list-steps           列出步骤库里的步骤（缺省自动发现 scripts/steps/*.steps.json，不需要 flow）
#   --video             Playwright recordVideo → smoke-out/<name>/video.webm（仅浏览器线适配器；Electron 线忽略，报告 video 为 null）
#                       前置（本机一次性）：node node_modules/playwright-core/cli.js install ffmpeg；按 playwright-core/browsers.json 的 ffmpeg revision 精确检测，
#                       缺 ffmpeg 时适配器降级为不录制（video:null）并在 stderr 打原因 + 安装命令
#   --step-interval <ms> 每步执行结束后停留 N 毫秒再进入下一步（默认 0；配合 --video 让过程画面看得清，最后一步也停留；
#                       也可在 flow 顶层写 stepInterval，CLI 优先）
#   --report            跑完产自包含 HTML 报告 smoke-out/<name>.report.html（截图内嵌 base64、点图放大；派生件，重渲染覆盖人工改动）
#                       未带 --report 时结束时 stderr 会提示「未生成 HTML 报告」及补加方式（不阻断运行）

# 功能级冒烟报告：先逐 flow 跑冒烟（可带 --report --video），再聚合
node node_modules/fast-smoke/dist/bin/feature.cjs scripts/flows/<feature>.feature.json
# 功能清单 scripts/flows/<feature>.feature.json：
#   { "kind":"smoke-feature", "version":1, "name":"A功能",
#     "points":[ { "file":"<flow名>", "title":"功能点1", "desc":"介绍" } ],
#     "pending":["待确定项"], "issues":["人工补充的问题"], "fixes":["修复记录"] }
# 产出：smoke-out/<name>.feature.html（五板块：整体效果/验收表格/待确定项/遇到的问题/修复情况）
#       + 每个功能点补产 <flow>.report.html 单场景详情（验收表格「查看详情」指向它）

# 冒烟数据看板（聚合各项目 smoke-out → dashboard.html，按项目分组）
node node_modules/fast-smoke/dist/bin/dashboard.cjs [--roots <项目根...>] [--out <dir>]
#   --roots <项目根...>  项目根清单（缺省聚合 cwd（cwd 下需有 smoke-out/））
#   --out <dir>          输出目录（缺省包目录下 report-out/，建议显式给一个你项目里的路径）
# 产出 <out>/dashboard.html：tiles / 运行明细（按项目分组，详情链到各 flow .report.html）/ 耗时 / op 分布 / 最慢步骤 / 未通过与挡板（带 envChecks）
# 汇聚：聚合时把各项目 smoke-out 的报告产物拷入 <out>/reports/<项目>/<flow>/
#   （*.json / *.report.html / *.feature.html + final.png·video.webm 等；跳过 trace.zip / .live.jsonl）；
#   看板「报告」链接指向汇聚路径；同步写 <out>/dashboard.json（机器可读聚合数据）。
```

退出码：`0` pass / `1` 功能失败、dry-run suspect、flow 校验失败或 live stop / `2` 环境起不来（`env:true`，含 preflight 失败、适配器 launch 失败、setup 失败）。

程序化入口：`require('fast-smoke/dist/src/export.cjs')`。

## MCP 接入

把 runner 暴露为 MCP stdio server：任意 MCP 客户端直接调工具，不必进项目目录、不拼命令。**每项目一实例**：server 起在项目根 cwd，各工具只看本 cwd 的 `scripts/flows/` 与 `smoke-out/`，天然隔离；手写 JSON-RPC 2.0（newline-delimited，stdout 纯协议、日志走 stderr），零新依赖。工具返回的产物都带**可打开地址**：`fileUrl` 恒有；MCP server 另外按需起一个只绑 `127.0.0.1` 的静态报告页服务挂载 `smoke-out/`，给浏览器可直接点开的 `url`。

```bash
# 挂到 Claude Code：--cwd 把项目根钉死（缺省 process.cwd()，即客户端启动目录）
claude mcp add smoke -- node node_modules/fast-smoke/dist/bin/mcp.cjs --cwd <你的项目根>

# 或直接在项目目录里注册（server 继承该目录作项目根）
claude mcp add smoke -- node node_modules/fast-smoke/dist/bin/mcp.cjs

# 手工探查（stdio 一行一条 JSON-RPC）
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"cli","version":"1"}}}' \
  '{"jsonrpc":"2.0","method":"notifications/initialized"}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' \
  | node node_modules/fast-smoke/dist/bin/mcp.cjs --cwd "$PWD"
```

`bin/mcp.cjs [--cwd <项目根>]`（`--help` 打用法；`--cwd` 不是目录退出 1）。`--cwd` 钉死项目根后，所有工具解析 `scripts/flows/`、`smoke-out/`、`pageBaseUrl` 都以它为准（与请求方 cwd 无关）。

工具面：

| 工具 | 参数 | 返回 |
| --- | --- | --- |
| `smoke_list_flows` | 无 | `{ cwd, pageBaseUrl, count, flows[], stepLibraries[] }`：`scripts/flows/*.json` 里的 flow（name / target / steps / setup / `latestReport` 摘要）与 `smoke-feature` 清单（points 数）；`stepLibraries` 为 `scripts/steps/*.steps.json` 摘要（步骤名 / 描述 / 参数 / requires，坏文件标 `error`）；坏文件不炸清单 |
| `smoke_dry_run` | `flow`（必填）/ `adapter?`（缺省 `scripts/smoke-adapter.cjs`）/ `timeoutMs?` / `steps?` / `requireSteps?` | `{ exitCode, report, address, pageBaseUrl }`：复用 `bin/run.cjs --dry-run` 子进程，秒级，报告带 `pending[]`；`steps` 显式指定步骤库文件（cwd 内 `*.steps.json` 数组，避免加载无关库）；`requireSteps` 透传测试场景护栏 |
| `smoke_read_report` | `flow` 或 `path`（二选一） | `{ path, bytes, report, address, reportHtml, reportHtmlHint, pageBaseUrl }`：读 `smoke-out/<flow>.json` 或 cwd 内相对 path（≤5MB）；该 flow 是本 server 起的后台 run 且事件流已有 `done` 时先等子进程落完报告再读；`reportHtml` 为同场景 `.report.html` 存在时的地址对象（仅当以 `report:true` / `--report` 跑过才有；为 null 时看 `reportHtmlHint`） |
| `smoke_read_events` | `flow` 或 `path` + `offset?`（字节游标）/ `limit?` | `{ path, fileSizeBytes, events[], nextOffset, truncated, hasDone, run? }`：增量批读 JSONL；半行留到下次；`hasDone` 见 `done` 即终态；`run` 为对应后台 run 状态（runId / pid / alive / exitCode / logPath；未落 done 就非零退出时附 `logTail`） |
| `smoke_run_flow` | `flow`（必填）/ `adapter?` / `steps?` / `report?` / `video?` / `stepInterval?` / `requireSteps?` / `trace?` / `repeat?` | **后台进程模型**：spawn `bin/run.cts`（detached，stderr 落 `smoke-out/<flow>.run.log`）后立即返回句柄 `{ runId, flow, pid, startedAt, reportPath, eventsPath, logPath, reportHtmlPath, reportHtmlUrl, addresses, pageBaseUrl, command, hint, next }`；`addresses = { report, events, log, reportHtml }`，每项 `{ path, absPath, fileUrl, url }`（`reportHtml` 无 `report` 参数时为 null，句柄 `hint` 提醒交付需传 `report:true`）；`stepInterval` = `--step-interval <ms>`（每步最小停留，配合 video 用）；`requireSteps: true` 透传 `--require-steps` 测试场景护栏；`steps` 显式指定步骤库文件（`*.steps.json` 数组），缺省自动发现 `scripts/steps/*.steps.json`；客户端用 `smoke_read_events` 轮询到 `hasDone`，再 `smoke_read_report` 取报告 |
| `smoke_feature_report` | `feature`（必填，`scripts/flows/<feature>.feature.json`）/ `out?` | `{ exitCode, feature, htmlPath, htmlAddress, pageBaseUrl, stderr }`：同步 spawn `bin/feature.cts` 聚合五板块功能报告；`htmlAddress` 同地址对象；缺功能点报告时 `exitCode:1` 且 stderr 列出缺失 flow |

- **产物地址对象**：`{ path, absPath, fileUrl, url }`——`path` 为 cwd 内相对 POSIX 路径；`absPath` 本机绝对路径；`fileUrl` 是 `file:///…`（恒可用）；`url` 是报告页服务的 `http://127.0.0.1:<port>/…`（仅产物在 `smoke-out/` 下且服务可用时非空；`pageBaseUrl` 为首页（看板式报告列表）`http://127.0.0.1:<port>/`）。中文文件名自动 percent-encoding。
- **本机报告页服务**（`src/mcp/reportServer.cts`）：MCP server 进程内**首次需要地址时懒启动**，随机空闲端口，静态挂载 `<cwd>/smoke-out/`；**`/` 是报告列表首页（看板版式）**——扫 `smoke-out/*.json`（`kind:'smoke-report'`）按当前项目成组，列 flow / 模式 / 结果徽章 / 步骤数 / 耗时 / 运行时间，行内「报告↗」直链同目录 `<flow>.report.html`（有才给），下方按同款看板呈现耗时 / op 分布 / 最慢步骤 / 未通过与挡板记录，末尾「功能级报告」节列 `*.feature.html`。子目录保留目录索引（看截图与视频），任意产物文件也可直接按路径打开。只读边界：只绑 `127.0.0.1`、**Host 头校验**（只接受 `127.0.0.1` / `localhost` / `[::1]`，防 DNS rebinding）、只接受 `GET` / `HEAD`、路径 decode 后拒绝 `..` / 反斜杠 / NUL 且 resolve 必须落在 `smoke-out/` 内、`Cache-Control: no-cache` + `nosniff`；支持单段 `Range`（视频可拖进度条），坏 Range 回 416。启动失败静默降级（`url` / `pageBaseUrl` 为 `null`，`fileUrl` 仍可用）；MCP server 退出（stdin EOF / SIGINT / SIGTERM）时随 `shutdown()` 关闭。
- 后台 run 约定：同一 flow 已有存活 run 时 `smoke_run_flow` 拒绝并发（共用同一组 `smoke-out/` 产物）；**起跑前清掉同名旧产物**（`<flow>.live.jsonl` / `<flow>.json` / `<flow>.report.html`）——新 run 的引擎启动后才截断事件流，不清的话轮询窗口期会误读上一次的 `done` / 旧报告；后台 run 刚起步、事件流还没创建时 `smoke_read_events` 回空批次 + `run` 状态而不是报错；`done` 事件先于报告落盘，`smoke_read_report` 对「已见 done 且 run 仍存活」会等子进程退出（≤5s）；报告 JSON 与 CLI 产物同一份文件、逐字段一致。
- 安全边界：所有路径参数解析后必须落在 cwd 内（拒绝 `..` 与绝对路径）；flow / feature 只认 `scripts/flows/` 白名单清单并过安全文件名；`flow` 与 `path` 互斥。
- live 模式 v1 不暴露（继续走 CLI + curl 直连控制通道）；工具返回值在 `content[0].text` 是一份 JSON 文本；业务失败回 `isError: true`（协议面错误另按 JSON-RPC error）。
- 协议层 / 工具层分离：`src/mcp/protocol.cts` 零 I/O 可 `node --test` 直测，`src/mcp/tools.cts` 只做参数校验与文件 / 子进程，`src/mcp/reportServer.cts` 只做静态报告页服务，`bin/mcp.cts` 仅 stdio 接线。

## 落点与文件地图

> **发布形态（Q1=B，2026-12-21 起）**：npm 包发**编译产物 `dist/`**（源码 `bin/` + `src/` 经 `scripts/build.cjs` 逐字节拷贝 + TS 编译；`.cjs` 未迁移模块零改动）。改源码后 `npm run build`（`npm test` 的 pretest 会自动跑）；安装后的命令路径是 `node_modules/fast-smoke/dist/bin/…`、程序化入口 `require('fast-smoke/dist/src/export.cjs')`。下表路径均指源码仓。

| 文件 | 职责 |
| --- | --- |
| `bin/run.cts` | CLI：`--adapter` / `--url`（远程线，V2）/ `--steps`（缺省自动发现 `scripts/steps/*.steps.json`）/ `--require-steps`（测试场景护栏）/ `--param k=v` / `--list-steps` / `--keep` / `--repeat N` / `--dry-run` / `--live` / `--control-port N` / `--trace` / `--video` / `--step-interval N` / `--report`；live 就绪时 stderr 打控制入口（含 token） |
| `bin/init.cts` | `smoke-init` 脚手架：在项目里铺适配器样板 / 演示页 / 演示 flow / npm 脚本 / `.claude/skills/smoke-flow/SKILL.md`（幂等，已存在跳过；`--force-skill` 覆盖 skill） |
| `bin/install-skill.cts` | `smoke-skill` skill 安装器（`--root <dir>` / `--force`）；npm `postinstall` 自动调用（`SMOKE_RUNNER_NO_SKILL=1` 可关闭），把包内 `skills/smoke-flow/SKILL.md` 装到项目 `.claude/skills/smoke-flow/SKILL.md` |
| `bin/feature.cts` | 功能级聚合器：读 `<feature>.feature.json` 清单 → 补产各点详情 → 产五板块功能报告 `<name>.feature.html` |
| `bin/mcp.cts` | MCP stdio server 入口（newline-delimited JSON-RPC 2.0，起在项目根 cwd 或 `--cwd <项目根>`；stdout 纯协议，日志走 stderr） |
| `src/mcp/protocol.cts` | MCP 协议层（手写 JSON-RPC 2.0，零新依赖）：initialize / notifications/initialized / ping / tools/list / tools/call；`McpToolError` 映射为 `isError` 结果 |
| `src/mcp/paths.cts` | 安全纯函数：`resolveWithinCwd`（拒 `..` / 绝对路径 / 越出 cwd）、`resolveFlowFile`（只认 `scripts/flows/` 白名单）、`flowOutFile`、`isSafeFlowName` |
| `src/mcp/tools.cts` | MCP 工具层：只读面（`smoke_list_flows` / `smoke_dry_run` / `smoke_read_report` / `smoke_read_events`）+ 执行面（`smoke_run_flow` 后台 run 句柄 + 轮询 / `smoke_feature_report`）+ 产物地址对象（`fileUrl` / `url`） |
| `src/mcp/reportServer.cts` | 本机报告页服务（懒启动，只绑 127.0.0.1，挂载 `smoke-out/`）：`/` 看板式报告列表（复用 `dashboardHtml`）+ 子目录索引 + 静态文件 + Range + Host 校验 / 路径防穿越 / no-cache；纯函数 + HTTP 服务均 node --test 直测 |
| `bin/dashboard.cts` | 冒烟数据看板聚合 CLI：扫各项目 `smoke-out/*.json` → `report-out/dashboard.html`（按项目分组；详情链到汇聚路径）+ 报告产物汇聚到 `report-out/reports/<项目>/<flow>/` |
| `src/export.cts` | 程序化出口（defineAdapter / runFlow / validateFlow / 报告纯函数 / 错误类型） |
| `src/flowSchema.cts` | flow / op 定义与校验（纯函数）：未知 op/字段、类型枚举、`${var}` 引用、evaluate js 只编译不执行、`validateSingleOp`（live 插 op 复用） |
| `src/engine.cts` | barrel（原 1,037 行协议层核心 2026-12-21 拆分完成，对外导出清单不变）；职责见下 `src/engine/*` 各行 |
| `src/engine/util.cts` | `delay` / `toRelPosix` 小工具 |
| `src/engine/eventWriter.cts` | 事件写入器：同步 append 落 `smoke-out/<name>.live.jsonl` + stdout 镜像（`EVENT_KIND` / `EVENT_VERSION` / `createEventWriter`） |
| `src/engine/dispatch.cts` | 逐 op 分发 → executor 抽象面（`DISPATCH_OPS` / `dispatchOp` / `applyAutoVars` 自动变量） |
| `src/engine/diagnostics.cts` | 错误归一（`normalizeStepError`）+ 失败 / stalled 共用诊断包（`captureSnapshot`：URL / readyState / 请求尾部 / 可见元素 / console / 截图） |
| `src/engine/stallMonitor.cts` | 卡死检测：stallAfter 无进展发 stalled 事件 + snapshot，live 就地暂停、batch 只记录（`createStallMonitor`） |
| `src/engine/dryRunDispatch.cts` | dry-run 分流：派发类 op 只找目标 + 可见性，0 matches 三分判据（`TARGET_DISPATCH_OPS` / `dryRunDispatch`） |
| `src/engine/executeStep.cts` | 单步执行：step-start/waiting/ok/fail 事件、心跳、page-error 重试 1 次、失败附诊断包（`executeStep`） |
| `src/engine/envReport.cts` | 环境失败报告（env:true / exit 2）：`normalizeEnvChecks` / `createEnvFailureReport` |
| `src/engine/runFlow.cts` | run 编排：预检 → live 控制服务 → launch → executor → locale → trace → 主循环 → 收尾（`executeRun`）+ 校验 / repeat N / 报告落盘（`runFlow`）+ 网络落定等待（`waitForNetworkSettle`） |
| `src/live.cts` | live 控制服务：127.0.0.1 + Host 校验 + `x-smoke-token` 头；`state/op/pause/resume/stop`；op 队列边界执行（paused/stalled 即消化）；控制事件镜像事件流 |
| `src/executor.cts` | 执行器抽象面方法清单 + `defineAdapter` 适配器契约 |
| `src/executors/playwright.cts` | 执行内核实现：op → Playwright API；`smoke-text` / `smoke-text-contains` 选择器引擎；网络 / console 捕获；`mock` / `inspectTarget` / `progressProbe` / `getNetworkState` / tracing；diagnostics |
| `src/report.cts` | 报告 `smoke-report` v1 组装、退出码映射、repeat 汇总、可选 `pending` / `stalled` / `stopped`、落盘 |
| `src/constants.cts` | 阈值单源：wait 10s / heartbeat 5s / retry 500ms / stallAfter 20s / settledQuiet 2s / 控制端口 39800+100 / 诊断条数等 |
| `src/lib/dryRun.cts` | dry-run 0 matches 三分判据纯函数（loading / cascade / suspect）与文案 |
| `src/lib/reportHtml.cts` | 运行报告 HTML 渲染纯函数（`--report`）：report JSON → 自包含 HTML（图内嵌 + lightbox）；全宽响应式、截图 `.shots` 并排（缩略图 140px）、顶部「返回列表」、双主题跟随系统；`node --test` 直测 |
| `src/lib/reportFile.cts` | 单场景报告落盘胶水：report + 产物 → base64 → `<name>.report.html`；engine 与 feature.cjs 共用 |
| `src/lib/featureHtml.cts` | 功能级报告渲染纯函数：清单 + 各点报告 → 五板块 HTML；`extractProblems` 自动提取问题 |
| `src/lib/dashboardHtml.cts` | 冒烟看板聚合 + 渲染纯函数：报告条目 → 分组数据（含 `byProject` 项目维度切片）→ 全宽响应式双主题看板 HTML + 项目筛选视图（服务端预渲染、前端切显隐）+ 点选运行行在该行下方替换步骤明细（内嵌 `#stepData`）+ AI 总结 Markdown 安全渲染（`renderMarkdown` 单源注入客户端） |
| `src/lib/textSelector.cts` / `targetSelector.cts` | `text=` / `text*=` 匹配语义（trim + 空白折叠 + 大小写敏感；可见；后代数最少）/ target 翻译 |
| `src/lib/network.cts` | URL query 值打码、请求去重汇总、urlPattern（子串 / `/pattern/flags` 正则）匹配计数 |
| `src/lib/vars.cts` | `${var}` 插值（含 upload.files 数组字段）、evaluate js 编译分类与表达式包装、自动变量表 `AUTO_VARS`（pageUrl / lastFile）、步骤参数替换 `substituteStepParams` |
| `src/lib/stepLibrary.cts` | 步骤库（`*.steps.json`）：`validateStepLibrary` / `mergeStepLibraries` / `expandFlowSteps`（use 展开 + 参数解析 + requires 检查）/ `describeStepLibrary`（--list-steps） |
| `src/lib/navigation.cts` | goto URL 解析（`flow.baseUrl` > launch `baseUrl` > adapter `baseUrl`） |
| `src/remoteAdapter.cts` | 内置远程环境适配器（V2）：`createRemoteAdapter({ baseUrl })`，headless Edge 直连测试环境；`probeReachable` 可达性 preflight（网络错误 / 5xx → env 失败） |
| `src/testbed/` | 自测用适配器 + 埋坑 fixture 页（`?quiet=1` 静止模式）+ `flows/*.json` 回归面（18 份） |
| `test/*.test.cjs` | node --test：schema / 选择器 / 网络 / 报告 / dryRun / 假 executor 协议层 / 真 Edge testbed / live / CLI（源码仓库内，不随 npm 包分发） |
| `scripts/mcp-smoke.cjs` | MCP 全链出账脚本：对任一接入项目起 stdio server 做端到端验收（源码仓库内，不随 npm 包分发） |
| `scripts/build.cjs` | 构建：bin/ + src/ 非 TS 文件逐字节拷到 dist/，.ts/.cts 交 tsc（tsconfig.build.json）编译；npm 包发 dist/（Q1=B） |
| `scripts/postinstall.cjs` | postinstall 包装：源码 checkout 未构建 dist/ 时静默跳过（CI 首次 npm ci 不阻断）；发布包 / 已构建仓库照常跑 `dist/bin/install-skill.cjs --postinstall` |
| `.github/workflows/ci.yml` | GitHub Actions CI：windows-latest + Node 22 跑 build → typecheck → `npm test`（真 Edge testbed；Linux/macOS 矩阵待跨平台验证后加） |

第三方依赖仅 `playwright-core` 一个，`package.json` 钉精确版本；升级先跑 `npm test` 全套。

## 适配器契约（项目侧）

```js
// scripts/smoke-adapter.cjs
const { defineAdapter } = require('fast-smoke/dist/src/executor.cjs')
module.exports = defineAdapter({
  name: 'my-project',                       // flow.target 若写必须等于它（anyTarget:true 时免校验）
  anyTarget: true,                          // 可选：适配器与具体项目无关（远程线用），flow.target 任意
  baseUrl: 'http://127.0.0.1:2815',         // 可选默认入口（launch 返回的 baseUrl 可覆盖）
  async preflight() { return [{ check, ok, hint }] }, // 启动前逐项查前置；失败 → env:true + envChecks 清单 + exit 2
  async launch({ flow, keep, mode, video, outDir }) { // 起浏览器 / Electron，返回已连且就绪的 Playwright page
    // video:true 时浏览器线适配器给 context 加 recordVideo:{ dir:<outDir>/video-tmp, size:viewport }，
    // close() 里 context 关闭后把最新 webm 归位为 <outDir>/video.webm；Electron 适配器忽略 video（recordVideo 不适用）
    return { page, close: async () => {}, baseUrl }
  },
  async castLocale(page, locale) {},        // 可选；flow 写 locale 但适配器没实现 → 校验期报错
})
```

- engine 在 `launch` 前调 `preflight()`；任一 `ok:false` 即退 2、不启动浏览器 / Electron，`envChecks` 放完整清单；preflight 抛错 / 非数组按单条失败。
- `launch` 负责起进程；executor 拿到 `page` 后只走 Playwright page API。`--keep` 时引擎不调 `close()`。`close()` 必须杀整棵进程树（Windows 下 Electron 只杀主进程会留下 renderer / gpu 子进程占住 stdio 管道，Node 进程收尾不退出）；引擎侧等待 `close()` 默认上限 15s（`closeTimeoutMs` 可覆盖），超时 / 抛错在 stderr 告警但不改运行结论。
- 静态站接入可直接用 `smoke-init` 生成的样板（`ROOT` / `ENTRY` 常量可经 `npx smoke-init --root <dir> --entry <file>` 指定，缺省自动探测 `dist/` / `build/` / `out/` / `public/` 等目录里的 `index.html`）；Electron / dev server / 需要登录态的应用按上面契约改写 `launch` 即可（起进程、临时 profile、清理都归适配器）。

## flow 文件（契约 v1）

顶层：`kind:'smoke-flow'`、`version:1`、`name`（安全文件名）、`target?`、`locale?`、`baseUrl?`、`viewport?`、`stopOnFailure?`（默认 true）、`waitTimeout?`（默认 10000）、`stallAfter?`（默认 20000）、`settledQuiet?`（默认 2000）、`stepInterval?`（每步结束后最小停留毫秒，默认 0；CLI `--step-interval` 优先）、`expected?` / `expectedChecks?`（用例预期结果，见下）、`trace?`（布尔）、`setup?[]`、`steps[]`（非空）。

- **用例预期结果（`expected` / `expectedChecks`）**：顶层可提前写用例预期结果——`expected` 是人可读的预期结果文本（可以是测试给的模糊描述，不强制精确文案）；`expectedChecks` 是只读检查 op 数组，允许 `assert`（内容级：`exists/hidden/text/contains/count`）、`evaluate`（自定义谓词，不满足 throw）、`request`（接口检查）；字段与同 op 在 steps 里完全同规则，可插值字段引用前序 `${var}`。运行顺序 setup → steps → expectedChecks（`phase:'expected'`，计入 `steps[]` 与 `failedStep`）；**全部通过才算 `pass:true`**。只写 `expected` 没给 `expectedChecks` 合法（仅作预期说明，判定仍按 steps，HTML 会标「未提供 expectedChecks」）。报告 JSON 带 `expected` / `expectedChecks`，HTML 报告有「用例预期结果」区块（预期文本 + 满足/未满足 + 逐条检查）。模糊预期优先拆成可判定的内容级 `assert`，不能直接断言的用 `evaluate` / `request`，仍落不了的先与测试确认或记待确定点，不硬编精确文案。

op 清单与细节：

- 目标类可选 `index`（0 起始，`locator.nth`）；`click.offset={x,y}`；`scroll` 用 `to: top|bottom` 或 `x/y`；`selectOption.optionTarget` 默认 `[role="option"]`（naive-ui 用 `.n-base-select-option`）。
- `assert` 即时断言：`exists` / `hidden` / `text` / `contains` / `count` 至少其一；`text/contains` 只接受唯一可见匹配；失败 `assert-mismatch`（带 expected / actual）。
- `evaluate.js` 支持函数字面量 / IIFE / 表达式 / 语句体；表达式求值为函数时自动调用；`save` 存变量；detail 截断 200 字符；dry-run 中跳过并置占位 `<dry-run>`。
- `${var}` 插值字段：`url/path/target/value/label/js/name/message`，引用必须由前面的 `evaluate.save` 定义。
- `request.urlPattern`：`/pattern/flags` 正则，其余子串；`status` 指定时等响应状态，否则 in-flight 也算；超时 `request-missing` 带 `requestsTail`。
- `mock`：`urlPattern` 同 request 语义；`abort` / `fulfill`（默认 status 200；`json` 或 `bodyFile` 相对 cwd，互斥）；可叠加；`clear:true` 按原 `urlPattern` 卸载已注册路由；与网络捕获分层（mock 响应仍被捕获，abort 记 0）；dry-run 整条跳过不注册。
- 选择器：CSS 直传；`text=xxx` 精确、`text*=xxx` 包含（自定义引擎，仍走 Playwright strict / auto-wait / actionability）。

### 运行模式

- **batch（默认）**：完整跑 + 报告 + 事件流 `smoke-out/<name>.live.jsonl`；`page-error` 重试 1 次；失败附 `fail-step<N>.png` + 诊断包 snapshot；结束截 `final.png`。
- **dry-run**：不派发事件 / 不跑 page JS / 不注册 mock；只读 op 照常。派发 op 报 `would <op>: found N (visible|hidden)`、`pending (loading|cascade): ... 0 matches ...`、`would <op>: 0 matches (suspect) for <target>`（失败 `selector-suspect`）；无目标派发报 `skipped (dry-run)`。报告 `mode:'dry-run'` + `pending[]`；`pass` 仅表示选择器校验通过（pending 不算失败；依赖前序派发的只读断言会如实失败）。
- **live**：控制通道（见下）；`stall` 默认就地暂停等指令；`step-fail` 默认暂停等指令；`stop` 随时生效（`stopped:true`、退出 1）；`--live` 与 `--repeat`/`--dry-run` 互斥。
- **stall（batch/live）**：步骤进行中超过 `stallAfter` 无进展（无网络活动 + DOM childList/characterData 无变化 + URL 不变）→ 发 `stalled` 事件 + `stall-step<N>.png` + snapshot；batch 不打断记入报告 `stalled[]`，live 额外暂停。
- **trace**：`flow.trace:true` 或 `--trace` → `smoke-out/<name>/trace.zip`（报告 `trace` 与 `done.trace`）。

### live 控制通道（仅 `--live`）

- 只绑 `127.0.0.1`；端口 `--control-port`（0 随机）或 39800 起后扫；随机 token 走请求头 `x-smoke-token`（不进 query）；要求本机 `Host`（`127.0.0.1` / `localhost` / `[::1]`）。
- 仅 `POST /command`，JSON body `{ "command": "state" | "op" | "pause" | "resume" | "stop", "op"?: {...} }`。
- `state` → `{ok,command:'state',state:{...snapshot, flow, mode, paused, stalled, aborted, stepRunning, pendingOps, currentStep, totalSteps, currentOp, phase}}`（另截 `state-<n>.png`）。
- `op` → 校验 → 入队，步骤边界执行（paused / stalled 即时消化）；响应 `{ok,command:'op',op,detail,ms}` 或 `{ok:false,error,reason,...}`；不写回 flow。
- `pause` / `resume` 步骤边界生效；`stop` 随时生效。
- 每条指令结果同步回 JSON 并镜像事件 `{type:'control', id, command, ok, result}` 进事件流（transcript 可回放）；token 不进报告 / 事件 / URL query。
- CLI live 就绪时 stderr 打：`[smoke-run] live control ready: http://127.0.0.1:<port>/command token=<token> header=x-smoke-token`。

## 输出（默认 `<cwd>/smoke-out/`，各项目 .gitignore 已忽略）

```
smoke-out/<name>.json              # smoke-report v1
smoke-out/<name>.report.html      # --report：自包含 HTML 报告（标题/介绍/场景表格/步骤明细/待确定点）
smoke-out/<name>.feature.html     # bin/feature.cjs：功能级报告（五板块；查看详情链接到各点 .report.html）
smoke-out/<name>.live.jsonl        # 事件流 JSONL（与 stdout 镜像）
smoke-out/<name>/final.png         # 终态全页截图（无论 pass/fail）
smoke-out/<name>/fail-step<N>.png  # 失败步时刻截图（N = 报告 steps[].index，0 起始）
smoke-out/<name>/stall-step<N>.png # stalled 时刻截图
smoke-out/<name>/state-<n>.png     # live state 指令截图
smoke-out/<name>/<shot>.png        # screenshot op
smoke-out/<name>/trace.zip         # --trace / flow.trace
smoke-out/<name>/video.webm       # --video（浏览器线适配器；context 关闭后归位）
```

报告字段：`kind/version/flow/target/pass/env/mode/envChecks/failedStep/steps/network/consoleErrors/screenshots/trace/video/durationMs`；设置了用例预期结果时带 `expected` / `expectedChecks`；失败步带 `reason/retried?/expected?/actual?/snapshot`；dry-run 附 `pending[]`；非空 `stalled[]`；stop 附 `stopped:true`；repeat 附 `repeat:{count,consistent,runs[],steps[{index,op,minMs,maxMs}]}`（顶层主体取第一遍）。`steps[]` 每项 `{index, op, ok, ms, detail, phase, retried?, dryRun?, stalled?, reason?...}`，`phase` 为 `setup` / `steps` / `expected`（预期结果检查）。步骤结束后引擎会等 in-flight 请求收到终态事件（response / requestfailed）再出 `network` 摘要（上限 1s，长连接不卡死），避免事件回调晚到导致计数 / 状态漏记。

HTML 报告（`--report`）在冒烟场景表格前给出判定标记：**通过**（`✓`，确定成功：步骤与预期结果检查全部满足）/ **失败**（`✕`）/ **无法识别**（`?`：环境挡板未执行、dry-run 仅分诊、运行被停止，无法判定成功）；场景详情列不复述判定（只列步数 / 耗时 / 失败步 / 无失败步）。

事件（`{ kind:'smoke-event', version:1, flow, ts, type, ... }`，repeat 带 `run`）：`started` / `step-start` / `step-waiting`（长等待心跳，`elapsedMs`）/ `step-ok` / `step-fail` / `stalled` / `console-error` / `request`（仅 5xx 或失败）/ `control` / `done`。步骤事件带 `stepIndex/totalSteps/op/phase`（+`target?`），环境事件不带。

## 安全与脱敏

- flow 文件按代码对待（`evaluate` 可执行任意页面 JS）；跑外来 flow 前先读。
- 报告与事件里 URL query 值一律打码为 `***`（保留 path / 参数名 / hash）；console 文本内嵌 URL 同规则。
- 控制通道三件套：只绑 127.0.0.1 + Host 校验 + 自定义头 token（不进 URL query）。
- 浏览器实例 / 临时 profile / 临时资料根归适配器 `launch` / `close` 管理，用完即杀（`--keep` 除外）；适配器启动前清扫超过 24h 的同前缀残留。

## testbed（自测面）

`src/testbed/adapter.cts` 起临时 http + `fixture.html`（`?quiet=1` 静止模式），`chromium.launch({ channel: 'msedge', headless: true })`（`SMOKE_RUNNER_CHANNEL` 可覆盖）。回归 flow 18 份（`src/testbed/flows/*.json`：pass / select-option / console-error / fail-* / setup-fail / mock-* / locale / trace / stalled-batch / dry-run-*）；live 控制通道在 `test/live.test.cjs` 用内联 flow 覆盖。testbed 只验共享引擎 + 执行器映射；适配器层（Electron 握手 / 真应用启动 / preflight）由真实项目 flow 验证。
