<div align="center">

# fast-smoke

**写一份 JSON，跑一条命令，得到可信的 UI 冒烟结论。**

flow JSON 驱动的 UI 冒烟工具：声明式步骤 + 三态退出码 + 自包含 HTML 报告。
AI 只负责写 flow 和看结果，执行循环不进模型。

简体中文 · [English](https://github.com/newStu/fast-smoke/blob/main/README.en.md)

[![CI](https://github.com/newStu/fast-smoke/actions/workflows/ci.yml/badge.svg)](https://github.com/newStu/fast-smoke/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/fast-smoke.svg)](https://www.npmjs.com/package/fast-smoke)
[![license](https://img.shields.io/npm/l/fast-smoke.svg)](LICENSE)
[![node](https://img.shields.io/node/v/fast-smoke.svg)](package.json)

</div>

## 能替测试岗省多少时间

以下按一个真实多项目仓库（3 个前端项目、71 条 flow 的日常使用）推算，口径写在每行里，不是实验室数字：

| 测试场景 | 纯人工 | 走 fast-smoke | 再配 AI | 省多少（fast-smoke + AI） |
| --- | --- | --- | --- | --- |
| 单功能验收（首次） | 30–70 min 手点 + 截图存证 | 写 flow 20–50 min，一次投入 | AI 起草 flow + `--dry-run` 自验选择器，人只给预期与判图 | **省一半以上** |
| 单功能验收（第二次起） | 30–70 min，每次重来 | batch 跑 2–10 min + 看报告 | 改预期重跑即可，AI 初判报告 | **省 85–95%** |
| 回归（几十个功能面） | 1–2 天，贵到通常不做 | `--repeat 3` 挂机几十分钟 | AI 读报告给结论，人只收尾把关 | **省 90%+，且从「不做」变「每次改完都跑」** |
| flaky / 环境排查 | 反复手点复现 | `envChecks` 前置 + 失败诊断包一次给全 | AI 读诊断包 / `--trace` 定位给修法 | 省三分之二以上 |
| 测试报告 / 截图存证 | 5–15 min 手工整理 | 报告自动产出 | AI 初判 `final.png` 与报告，人签字确认 | 基本归零 |

按传统测试岗工时构成加权（回归 ~40% / 验收 ~30% / 报告 ~15% / 探索与沟通 ~15%）：**执行类工时省 50–65%**，省下的时间转移到用例设计与探索性测试——一个人干原来两个人的执行活。

AI 的角色只有写和看两端（读随包 `smoke-flow` skill 或 MCP）：起草 flow、判报告，执行循环永远不进模型——重跑 0 token。

它取代不了测试判断：测什么、边界在哪、什么挡发版。它取代的是「点第三十遍同一个页面」。

## 为什么是 fast-smoke

- **会写 JSON 就会写用例** —— `goto / click / input / assert / mock / request` 等声明式 op，不依赖测试框架，不写代码。
- **环境失败 ≠ 功能失败** —— 退出码三态：`0` pass / `1` 功能失败 / `2` 环境起不来（`envChecks` 逐项给修复提示）。
- **AI 不进执行循环** —— 模型只写/改 flow 与判最终截图；执行、等待、重试都在机器侧，重跑 0 token。
- **失败现场自动保存** —— 失败步截图 + 可见 DOM 摘要 + 请求尾部 + console 错误；`--live` 可现场暂停、插 op 试探；`--trace` 可回放。
- **真实环境都能跑** —— 静态站 / Electron / dev server 走适配器；没有源码时 `--url` 直连测试环境，`--storage-state` 复用登录态。
- **零重依赖** —— 仅依赖 `playwright-core` 与 JSON Schema 校验库 `ajv`（网络断言两档匹配用，随包自带），驱动本机 Edge / Chrome，无需下载浏览器内核。

> 「fast」的参照系是「AI 实时操作浏览器 / AI 写脚本循环」：执行循环移出模型、重跑 0 token、纯 UI 动作 ≈1.4s；**不是**比 Playwright 引擎本身更快。

**对比 AI 手动操作浏览器（每步一轮模型推理）**：

| | AI 手动操作浏览器 | fast-smoke |
| --- | --- | --- |
| 每步成本 | 1 轮模型推理 + 页面快照进上下文（每步 10–50 KB） | 机器侧直接执行，不进模型 |
| 10 步流程 | 10+ 轮模型往返 | 写 flow 1–2 轮（0.3 KB ≈ 80 tokens），跑一条命令 |
| 执行耗时 | 每步等模型响应，累计几十秒起 | 纯 UI 动作 ≈ 1.4s |
| 重跑 / 回归 | 每遍重新烧模型、重新操作 | 0 token，一条命令重跑 |
| 失败排查 / 稳定性 | 模型现场再点一遍，大输出塞回上下文 | 失败自动存截图 + DOM 摘要 + console 错误；`--live` 现场插 op 试探、`--trace` 回放；`--repeat 3` 机器判 flaky |

**线上 / 已部署环境**：零项目文件直连测试环境——`--url` 指定地址（**不要带 query / fragment**：带了会被剥离只留 origin+path 做拼接基座，stderr 有一行「已剥离」提示，避免与 flow 里带 query 的 `path` 拼坏）；登录态用 `--save-state` / `--storage-state` 复用（支持 `env:<名>`）；`--header` 注入鉴权头（报告只记头名、值 `***`）；地址与凭据放 `smoke-env.json`（`env:<名>` 引用环境变量、可直接复用原项目 dotenv、报告不出现明文）；跑前自动可达性预检（退避重试 3 次，失败退 `2` 并给 hint，可 `--skip-preflight` 跳过）；`--dry-run` / `mock` / `--trace` / `--repeat` / `--report` 全可用。

**协作模式（开发 · 测试 · AI）**：

| 角色 | 怎么用 |
| --- | --- |
| 开发 | 写 `scripts/flows/*.json` + `scripts/steps/*.steps.json`；跑 `--report --repeat 3`，报告附 PR |
| 测试 | 基于步骤库拼 flow 或 `use` 节点；预期写 `expected` / `expectedChecks`；固定加 `--require-steps`；看报告验收 |
| AI | 读随包 `smoke-flow` skill 或用 MCP：`--dry-run` 秒级验选择器、`--live` 卡死诊断、`--report` 交付 |

## 快速开始

环境：Node ≥ 18（建议 22 LTS）+ 本机 Edge（macOS 可用 `SMOKE_RUNNER_CHANNEL=chrome` 切 Chrome）。

```bash
# 1. 安装（postinstall 按项目足迹自动装 smoke-flow skill：.claude/ 装完整 skill，其它客户端写指针区块）
npm i -D fast-smoke

# 2. 一键铺接入样板（自动探测静态目录；探测不到则铺演示页兜底）
npx smoke-init

# 3. 跑第一条 flow —— 应看到 PASS exit=0
npm run smoke -- scripts/flows/smoke-app.json --report

# 4. 打开冒烟报告列表（本机只读服务：打印 http://127.0.0.1:<端口>/ 后浏览器打开，Ctrl+C 退出）
npx smoke-report
```

产物**按需求分文件夹**（V2）：flow 源码位置 = 归属声明——`scripts/flows/<需求slug>/<flow>.json` 的产物落 `smoke-out/<需求slug>/<flow>/`，flows 根目录的临时 flow（无归属）落 `smoke-out/tmp/<flow>/`；flow 文件夹内收报告 JSON `<name>.json`、`<name>.report.html`、`<name>.live.jsonl`、`final.png` 与截图 / trace / video，flow 里用了 `apiCapture` / `apiAssert` 时另有接口契约文档 `<name>.api.json` + 彩色 `<name>.api.html`（`smoke-out/` 根不再散件；`--report-name` 只改文件夹内基名；V0 平铺 / V1 一页一夹旧产物读侧兼容只读）。

**接口契约文档（apiCapture / apiAssert flow 自动产出，失败也产）**：把第一遍的真实流量汇总成「前端发了什么 / 后端返回什么」的自包含页面——每个字段按 🟢 已断言 / 🟠 未断言 / 🔴 不符 / ⚪ 非 JSON·二进制 着色（着色口径是「断言是否覆盖」，不代表前端是否消费），头部表敏感头打码，小 body（≤1 MiB）内嵌 JSON 树、大 body 只给大小 / 类型并链接到 flow 产物文件夹内 `traffic/run-<n>/` 原始文件（≥100 MiB 另标 huge）。`<name>.api.json` 是同内容的机器可读版（同在产物文件夹），AI 排查契约失败先读它再读 traffic 原文；报告列表服务 / MCP `pageBaseUrl` 静态托管 `smoke-out/`，HTML 直接点开。

**看报告列表**：`npx smoke-report` 起本机只读报告列表服务（只绑 `127.0.0.1`，挂载 `smoke-out/`，看板式列表有「内容介绍」列——`description` → `expected` → 首条 `log` / 步骤摘要自动回退，并可点进单份报告 / 截图 / 视频）；不想起服务时用静态看板 `node node_modules/fast-smoke/dist/bin/dashboard.cjs --out smoke-out/dashboard` 后直接打开 `dashboard.html`，或单份 `smoke-out/<flow>/<name>.report.html`；MCP 客户端里任一工具返回的 `pageBaseUrl` 就是同一个报告页服务。

**没有源码、只有测试环境？** 任意空目录放 flow，远程线直连：

```bash
node node_modules/fast-smoke/dist/bin/run.cjs --url https://test-env.example.com scripts/flows/login.json --report
```

## 报告页面

报告是自包含 HTML（双主题、无外部依赖）；`npx smoke-report` / MCP `pageBaseUrl` / 静态 `dashboard.html` 共用同一套页面：

- **报告列表**：按项目、按功能分组（`scripts/flows/` 根目录与需求子目录 `*.feature.json` 登记的功能点归到「功能：xxx · N 条 · 功能报告↗」组头），列出「内容介绍」列（flow `description` → `expected` → 首条 `log` / 步骤摘要自动回退）；点运行行看该任务的步骤明细。
- **功能详情**（V2 需求清单 `smoke-out/<slug>/<slug>.feature.html`；V1 兼容清单 `smoke-out/<功能>/<功能>.feature.html`；详情在各自 flow 产物文件夹）：验收表格直出「冒烟问题 / 修复情况 / 待确定项」列（自动提取 + 清单注记，不用滚到底部板块）；表格上方带名称 / 介绍搜索和「列显示」筛选；点功能点行切换下方该点的步骤明细 / 检查项面板；「查看详情」进入单报告后返回按钮回到功能详情。
- **单份报告详情**：固定「检查功能介绍」+ 带「是否通过」列的检查项表（`expected` / `expectedChecks`）；同 flow 多份报告（多环境 / 多次运行）同页展示、点场景行切换；网络断言 `order` 用独立的「请求顺序要求」表；网络时间轴标注重复请求与错误重试（`重复 第n次` / `重试 第n次` + 顶部计数，`request` 次数断言进网络检查表）；步骤明细可展开 / 收起（默认展开）。

| ![报告列表：功能分组与内容介绍](docs/images/report-list.png) | ![功能级报告：冒烟问题 / 修复情况 / 待确定项列 + 搜索与列显示](docs/images/feature-report.png) | ![单报告详情：检查功能介绍、是否通过列、可折叠步骤明细](docs/images/report-detail.png) |
| --- | --- | --- |
| 报告列表 | 功能详情 | 单报告详情 |

## 写 flow

```json
{
  "kind": "smoke-flow",
  "version": 1,
  "name": "login",
  "description": "验证正确账号密码登录后进入首页（列表 / 详情页的内容介绍）",
  "expected": "输入正确账号密码后进入首页",
  "expectedChecks": [{ "op": "assert", "target": "h1", "contains": "首页" }],
  "steps": [
    { "op": "goto", "path": "/login" },
    { "op": "input", "target": "input[name=user]", "value": "alice" },
    { "op": "input", "target": "input[name=pass]", "value": "secret" },
    { "op": "click", "target": "text=登录" },
    { "op": "wait", "target": "h1" },
    { "op": "screenshot", "name": "home" }
  ]
}
```

常用 op：`goto` · `click` · `move` · `input` · `type` · `key` · `selectOption` · `upload` · `assert` · `wait` · `waitGone` · `scroll` · `evaluate` · `request` · `mock` · `apiCapture` · `apiAssert` · `screenshot` · `setViewport` · `sleep` · `log`。`${var}` 插值来自前面的 `evaluate.save`、步骤库参数或 `--param`。

选择器优先级：`text=按钮文字` → `data-testid` → 稳定 CSS class。flow 顶层的 `description` 进报告「内容介绍」列，缺省回退 `expected` → 首条 `log` → 步骤摘要。

进阶能力（详见[使用指南](https://github.com/newStu/fast-smoke/blob/main/docs/guide.md)与[契约参考](https://github.com/newStu/fast-smoke/blob/main/docs/contracts.md)）：

| 能力 | 怎么用 |
| --- | --- |
| 步骤库 | 开发把可复用节点写进 `scripts/steps/*.steps.json`，flow 只写 `{ "use": "步骤名" }`；`--list-steps` 查看可用节点，`--require-steps` 作测试护栏 |
| 网络断言 | `expectedChecks` 里写请求时序 `order` / 禁止请求 `forbid` / 参数依赖 `paramDep`；接口契约 `apiCapture` + `apiAssert`（Ajv JSON + 头 / 文本断言）；`request` 次数断言；`mock` 延迟与按次数分支 |
| 参数 / 请求头 | `--param k=v` 对 `${var}` 插值；`--header "K: V"` 注入请求头（报告只记头名、值打码 `***`） |
| 环境配置 | 项目根 `smoke-env.json` 写 `baseUrl` / `headers` / `storageState` / `params`，`env:<名>` 引用环境变量，`envFiles` 复用原项目 dotenv；`--env <profile>` / `--env-file` 切换 |
| 多环境报告 | `--report-name` / `--env-label` / `--out-dir` 给报告署环境身份，同 flow 多环境独立报告不互相覆盖 |
| iframe | 定位类 op 与 `request` 断言支持 `frame` 字段（flow 顶层可设默认），失败诊断带各 frame 摘要 |
| 场景类型 | flow 顶层 `scenarioType` 声明场景类别（未声明按 op 推断），报告按类型渲染；`expectedChecks` 条目可带 `label` / `message` 可读结论 |
| 截图稳定化 | 截图前自动等字体 / 有限动画结束（≤1.5s）、复位程序性滚动；更长的动画需 flow 显式 `wait` |

## 常用命令

| 命令 | 作用 |
| --- | --- |
| `npm run smoke -- scripts/flows/<name>.json` | 正式跑（batch） |
| `... --dry-run` | 只找不点：写 flow 时秒级验选择器 |
| `... --report` | 产自包含 HTML 报告（该 flow 产物文件夹内 `<name>.report.html`） |
| `... --report-style data-table` | 冒烟结果数据表版式：单张干净表格 + 列管理器（页面里显隐 / 调序 / 改名列），全选复制可直接粘贴进在线文档 |
| `... --report-name <名> --env-label <标签> --out-dir <目录>` | 报告署名、环境标签与输出目录（多环境独立报告） |
| `... --repeat 3` | 连跑 3 遍判 flaky（验收用） |
| `... --trace` | 产 `trace.zip`（`npx playwright show-trace` 回放） |
| `... --live` | 交互模式：卡死时暂停、`state` / 插 `op` / `resume` |
| `... --video --step-interval 800` | 录过程视频 `video.webm`（浏览器线 + Electron 线适配器；失败降级不录制） |
| `... --url <baseUrl>` | 远程线：零项目文件直连测试环境（`--skip-preflight` 跳过预检） |
| `... --param k=v` / `--header "K: V"` | 运行时参数 / 注入 context 请求头（报告只记头名，值 `***`） |
| `... --env <profile>` / `--env-file <file>` / `--no-env` | 环境配置 profile / 复用原项目 dotenv / 关闭自动发现 |
| `... --steps <file>` / `--require-steps` / `--list-steps` | 步骤库显式选库 / 测试护栏 / 列出可用节点 |
| `... --storage-state <file|env:名>` / `--save-state <file>` | 注入 / 存出登录态 |
| `... --keep` | 跑完保留浏览器 / Electron 进程排查 |
| `npx smoke-init` / `npx smoke-skill` | 铺接入样板 + 按足迹安装 skill / 手动管理 skill（`--target` / `--skills-dir` / `--print` / `--force`） |
| `node node_modules/fast-smoke/dist/bin/feature.cjs <feature>.feature.json` | 多条 flow 聚合功能报告 |
| `node node_modules/fast-smoke/dist/bin/dashboard.cjs` | 聚合项目全部 smoke-out 出看板 |

## 失败怎么读

- **退出码 `2`（环境起不来）**：看报告 `envChecks[]` 的 `hint` 修环境，不要改 flow。
- **退出码 `1`（功能失败）**：看 `step-fail` 与 `fail-step<N>.png`；选择器写错改 flow，页面行为不对才是功能 bug。
- **卡死**：`--live` 交互模式，stalled 时自动暂停并截图，可临时插步骤试探后 `resume`。

## 给 AI 用

**1. 装 skill（装包即自动）**：`npm i -D fast-smoke` 的 postinstall 按项目足迹落点——有 `.claude/` 装完整 skill 到 `.claude/skills/smoke-flow/`（SKILL.md 高频主流程 + `references/` 九个按需参考：契约速查 / 步骤库 / 网络断言 / 场景配方 / 交付选项 / 远程线 / 排查 / live / MCP，AI 按任务取用不整包进上下文）；有 `AGENTS.md` / `.cursor/` / Copilot / `GEMINI.md` 写指向包内 skill 的指针区块；都没检测到默认装 Claude Code。手动管理用 `npx smoke-skill`（`--target` / `--skills-dir` / `--print` / `--force`）。

**2. 接 MCP（可选，推荐）**：

```bash
claude mcp add smoke -- node node_modules/fast-smoke/dist/bin/mcp.cjs --cwd <项目根>
```

其它客户端在各自 `mcpServers` 配置里登记同一 node 命令即可。工具 7 个：

| 工具 | 作用 |
| --- | --- |
| `smoke_list_flows` | 列出项目里的 flow（只读） |
| `smoke_dry_run` | 只找不点，秒级验选择器（起浏览器） |
| `smoke_run_flow` | 跑 flow，返回句柄（起浏览器写产物） |
| `smoke_wait_flow` | 等待完成，返回增量事件 + 报告摘要 |
| `smoke_read_report` / `smoke_read_events` | 读报告 / 事件流（只读） |
| `smoke_feature_report` | 多条 flow 聚合功能报告 |

**3. 并发约束**：不同 flow 可同时跑（MCP 各拿句柄再分别 `smoke_wait_flow`，产物写各自产物文件夹）；同一 flow 不能并发——MCP 直接拒绝，CLI 并行会互相覆盖同名产物（多份用 `--report-name` / `--out-dir` 隔离）。

**4. 看报告**：MCP 工具返回 `pageBaseUrl`，浏览器打开就是 `smoke-out/` 全部报告的看板列表；只绑 `127.0.0.1`、无写接口。

## 文档

| 文档 | 内容 |
| --- | --- |
| [使用指南](https://github.com/newStu/fast-smoke/blob/main/docs/guide.md) · [English](https://github.com/newStu/fast-smoke/blob/main/docs/guide.en.md) | 安装接入、ops 速查、步骤库、远程线、聚合报告、MCP 工具面、常见坑 |
| [契约参考](https://github.com/newStu/fast-smoke/blob/main/docs/contracts.md) · [English](https://github.com/newStu/fast-smoke/blob/main/docs/contracts.en.md) | flow v1、运行模式（batch / dry-run / live / stall）、live 控制通道、输出与事件、安全 |
| [适配器](https://github.com/newStu/fast-smoke/blob/main/docs/adapters.md) · [English](https://github.com/newStu/fast-smoke/blob/main/docs/adapters.en.md) | `defineAdapter` 契约、静态站 / Electron / dev server 接入、testbed |
| [开发与维护](https://github.com/newStu/fast-smoke/blob/main/docs/development.md) · [English](https://github.com/newStu/fast-smoke/blob/main/docs/development.en.md) | 源码结构、构建链（TS → dist）、测试、发布 |

## 适用边界

冒烟、关键路径回归、UI 改动验收；**不替代**单元测试与全量 E2E。

## License

[MIT](LICENSE)
