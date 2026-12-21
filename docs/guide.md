# 使用指南（Guide）

[简体中文](guide.md) · [English](guide.en.md)

完整用法参考。快速上手见 [README](../README.md)。

## 安装与接入

**环境**：Node ≥ 18（建议 22 LTS）+ 本机 Edge（Windows 默认有；macOS 装 Edge 或 `SMOKE_RUNNER_CHANNEL=chrome`）。

```bash
npm i -D fast-smoke     # postinstall 自动把 smoke-flow skill 装到 .claude/skills/smoke-flow/SKILL.md
npx smoke-init           # 铺适配器样板 + 起步 flow + npm script + .gitignore + skill
npm run smoke -- scripts/flows/smoke-app.json --report
```

`smoke-init` 选项：`--root <dir>`（静态目录）、`--entry <file>`（入口文件）、`--force-skill`（覆盖已有 skill）。缺省自动探测 `dist / build / out / public / www / 项目根` 下的 `index.html`；探测不到则铺演示页（`scripts/smoke-demo/` + `scripts/flows/demo.json`），先把工具链跑通。全部幂等，已存在文件不覆盖。

- `postinstall` 可用 `SMOKE_RUNNER_NO_SKILL=1` 关闭；`npx smoke-skill --force` 重装 / 更新 skill。
- 不支持静态目录的应用（Electron / dev server / 登录态）按 [适配器契约](adapters.md) 改写 `scripts/smoke-adapter.cjs` 的 `launch`。

## CLI 完整用法

```bash
# 项目线（用适配器）
node node_modules/fast-smoke/dist/bin/run.cjs --adapter scripts/smoke-adapter.cjs scripts/flows/<name>.json
# 远程线：零项目文件直连测试环境（--url 与 flow.baseUrl 同时存在时 --url 胜出）
node node_modules/fast-smoke/dist/bin/run.cjs --url https://test-env.example.com scripts/flows/<name>.json
```

事件流 JSONL 写 stdout，摘要写 stderr；报告 / 截图 / 事件流落 `<cwd>/smoke-out/`。

| 选项 | 说明 |
| --- | --- |
| `--report` | 产自包含 HTML 报告 `smoke-out/<name>.report.html`（截图内嵌、点图放大）；未带时结束会提示 |
| `--dry-run` | 只找不点：选择器分诊 + 0 matches 三分判据（pending / suspect） |
| `--repeat N` | 连跑 N 遍（每遍完整重启环境，只比结论 pass/failedStep/exitCode；live 不支持） |
| `--live` | 交互模式：本机回环控制通道（127.0.0.1 + `x-smoke-token` 头） |
| `--control-port N` | live 控制端口（缺省 39800 起后扫；0 = 随机） |
| `--trace` | Playwright tracing → `smoke-out/<name>/trace.zip` |
| `--video` | recordVideo → `smoke-out/<name>/video.webm`（仅浏览器线；需 Playwright ffmpeg，缺时降级不录制） |
| `--step-interval <ms>` | 每步结束后停留 N ms（默认 0；配合 `--video` 让画面看得清） |
| `--keep` | 跑完保留浏览器 / Electron 进程供排查 |
| `--storage-state <file>` | 注入已有登录态（Playwright storageState JSON） |
| `--save-state <file>` | 跑完存出当前登录态 |
| `--steps <file>` | 步骤库文件（可多次；缺省自动发现 `scripts/steps/*.steps.json`） |
| `--require-steps` | 测试场景护栏：必须有步骤库，flow 只允许 `use` 节点 + `screenshot`/`log` |
| `--param k=v` | 运行时参数（可多次；覆盖步骤库默认值） |
| `--list-steps` | 列出步骤库里的步骤（不需要 flow） |

退出码：`0` pass / `1` 功能失败、dry-run suspect、flow 校验失败或 live stop / `2` 环境起不来（`env:true`）。

程序化入口：`require('fast-smoke/dist/src/export.cjs')`（`defineAdapter` / `runFlow` / `validateFlow` / 报告纯函数 / 错误类型，带 TypeScript 类型）。

## 写 flow：ops 速查

flow = `{ kind:'smoke-flow', version:1, name, steps:[...] }`，步骤按序执行。

| op | 字段 | 用途 |
| --- | --- | --- |
| `goto` | `url` 或 `path` | 导航 + 等 load |
| `click` | `target`，可选 `double` / `button:'right'` / `offset` | 真实点击（自动等元素可点） |
| `input` | `target`、`value`，可选 `clear:false` / `pressEnter` | 填输入框 |
| `key` | `key`、`modifiers?` | 键盘（`ArrowUp` / `Enter` / `Control+a`…） |
| `selectOption` | `target`、`label`、`optionTarget?` | 下拉选项（默认 `[role="option"]`；naive-ui 用 `.n-base-select-option`） |
| `upload` | `target`、`files`（路径数组，相对 cwd 或绝对） | 原生文件上传（点击 → filechooser → setFiles） |
| `assert` | `target` + `exists/hidden/text/contains/count` | 即时断言（不等） |
| `wait` | `target`、`state?:'visible'/'existent'`、`timeout?` | 等元素出现 |
| `waitGone` | `target`、`timeout?` | 等元素消失（遮罩关闭、清空） |
| `scroll` | `target` + `to:'top'/'bottom'` 或 `x/y` | 滚动 |
| `evaluate` | `js`，可选 `save:'变量名'` | 逃生舱：跑任意页面 JS，返回值存变量，后续 `${变量}` 插值 |
| `request` | `urlPattern`、`method?`、`status?`、`atLeast?`、`timeout?` | 等 / 断言某网络请求发生过 |
| `mock` | `urlPattern`、`action:'abort'/'fulfill'`、`status?`、`json?` / `bodyFile?`、`clear?` | 拦截接口，测错误态 / 空态 |
| `sleep` | `ms` | 显式等（少用） |
| `screenshot` | `name` | 关键步骤截图 |
| `setViewport` | `width`、`height` | 改视口（测移动端布局） |
| `log` | `message` | 报告备注 |

**选择器**：`text=按钮文字`（用户可见语义，首选）→ `data-testid`（高频锚点）→ 稳定 CSS class。多匹配报 `target-ambiguous`，加 `index` 或收窄。

**用例预期结果**：flow 顶层 `expected`（人可读预期文本，可模糊）+ `expectedChecks`（只读检查 op：`assert` / `evaluate` / `request`）；steps 跑完后自动执行，全部通过才 `pass:true`。只写 `expected` 不写 `expectedChecks` 也合法（仅作说明展示）。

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
- **参数优先级**：use 条目字段 > `--param k=v` > 环境变量 `SMOKE_PARAM_<NAME>` > 步骤库默认值 > 自动变量；`params` 写 `null` = 无默认、必须提供。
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

- 跑前自动探可达性：网络不通 / 5xx → 退出码 `2`（`envChecks` 里 `remote.reachable`），不算功能失败。
- `--dry-run` / `mock` / `--trace` / `--repeat` / `--report` 全部可用。

## 失败怎么读

- **退 2（环境）**：报告 `envChecks[]` 每项带 `hint`（缺 Edge、入口页不存在、远程线不可达等），照着修环境，**不要改 flow**。
- **退 1（功能失败）**：看 `step-fail` 事件与 `fail-step<N>.png`：
  - `target-not-found`：看 DOM 摘要实际渲染了什么（文案变了改 flow；接口没回看 `requestsTail` / `inFlight`；页面没渲染 → 功能 bug）
  - `assert-mismatch`：expected vs actual 对照源码 / 接口
  - `request-missing`：看 `requestsTail` 判断请求是否发出
  - `page-error`（重试 1 次后仍挂）：页面异常，报 bug 附 console
- **卡死**：`--live` 交互模式，stalled 时自动暂停并截图，可临时插 op 试探后 `resume`。

## 多条 flow 聚合

```bash
# 功能级报告：读 <feature>.feature.json 清单 → 五板块 HTML（整体效果/验收表格/待确定项/问题/修复）
node node_modules/fast-smoke/dist/bin/feature.cjs scripts/flows/<feature>.feature.json
# 看板：聚合项目全部 smoke-out → dashboard.html
node node_modules/fast-smoke/dist/bin/dashboard.cjs [--roots <项目根...>] [--out <dir>]
```

功能清单格式：`{ "kind":"smoke-feature", "version":1, "name":"A功能", "points":[ { "file":"<flow名>", "title":"功能点", "desc":"介绍" } ], "pending":[], "issues":[], "fixes":[] }`。产出 `smoke-out/<name>.feature.html`，并为每个功能点补产 `<flow>.report.html`。

看板 `--roots` 缺省聚合 cwd；`--out` 缺省包目录下 `report-out/`（建议显式指定）。产出 `dashboard.html` + `dashboard.json`，并把报告产物汇聚到 `<out>/reports/<项目>/<flow>/`。

## MCP 接入

内置 MCP stdio server（手写 JSON-RPC 2.0，零新依赖）：任意 MCP 客户端直接调工具。**每项目一实例**，server 起在项目根 cwd，只认本 cwd 的 `scripts/flows/` 与 `smoke-out/`。

```bash
claude mcp add smoke -- node node_modules/fast-smoke/dist/bin/mcp.cjs --cwd <你的项目根>
```

| 工具 | 用途 |
| --- | --- |
| `smoke_list_flows` | 列 flow / feature 清单 / `stepLibraries` / 最近报告摘要 |
| `smoke_dry_run` | 跑 dry-run 子进程，返回带 `pending[]` 的报告与地址 |
| `smoke_read_report` | 读报告 JSON + 可打开地址（`reportHtml` / `reportHtmlHint`） |
| `smoke_read_events` | 增量读事件流（`offset` 字节游标，`hasDone` 判终态，附 `run` 状态） |
| `smoke_run_flow` | 后台跑 flow（spawn `run.cjs` detached），立即返回句柄；`report: true` 才产 HTML 报告 |
| `smoke_feature_report` | 聚合功能级报告 |

- 产物地址对象 `{ path, absPath, fileUrl, url }`：`fileUrl` 恒有；MCP 进程内按需起只绑 `127.0.0.1` 的只读报告页服务（Host 校验 / 路径防穿越 / 无缓存 / Range），`/` 是看板式报告列表。
- 同一 flow 已有存活 run 时拒绝并发；起跑前清同名旧产物；`done` 先于报告落盘，`smoke_read_report` 会等子进程退出（≤5s）。
- 安全边界：路径参数必须在 cwd 内；flow / feature 只认 `scripts/flows/` 白名单；`flow` 与 `path` 互斥。
- live 模式不暴露（继续用 CLI + curl 直连控制通道）。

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
