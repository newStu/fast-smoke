<div align="center">

# fast-smoke

**写一份 JSON，跑一条命令，得到可信的 UI 冒烟结论。**

flow JSON 驱动的 UI 冒烟工具：声明式步骤 + 三态退出码 + 自包含 HTML 报告。AI 只负责写 flow 和看结果，执行循环不进模型。

简体中文 · [English](https://github.com/newStu/fast-smoke/blob/main/README.en.md)

[![CI](https://github.com/newStu/fast-smoke/actions/workflows/ci.yml/badge.svg)](https://github.com/newStu/fast-smoke/actions/workflows/ci.yml) [![npm version](https://img.shields.io/npm/v/fast-smoke.svg)](https://www.npmjs.com/package/fast-smoke) [![license](https://img.shields.io/npm/l/fast-smoke.svg)](LICENSE) [![node](https://img.shields.io/node/v/fast-smoke.svg)](package.json)

</div>

## 为什么是 fast-smoke

- **会写 JSON 就会写用例，环境失败 ≠ 功能失败** —— `goto / click / input / assert / mock / request` 等声明式 op，不依赖测试框架；退出码三态：`0` pass / `1` 功能失败 / `2` 环境起不来（`envChecks` 逐项给修复提示）。
- **AI 不进执行循环** —— 模型只写/改 flow 与判最终截图；执行、等待、重试都在机器侧，重跑 0 token。失败现场自动保存（失败步截图 + DOM 摘要 + console 错误），`--live` 现场插 op 试探、`--trace` 回放。
- **真实环境都能跑** —— 静态站 / Electron / dev server 走适配器，没有源码时 `--url` 直连测试环境；零重依赖（仅 `playwright-core` 与 `ajv`），驱动本机 Edge / Chrome。

> 「fast」的参照系是「AI 实时操作浏览器 / AI 写脚本循环」：执行循环移出模型、重跑 0 token、纯 UI 动作 ≈1.4s——**不是**比 Playwright 引擎更快。省下的测试工时账本（真实多项目用量推算）见[使用指南](https://github.com/newStu/fast-smoke/blob/main/docs/guide.md)。

| | AI 手动操作浏览器 | fast-smoke |
| --- | --- | --- |
| 每步成本 / 耗时 | 1 轮模型推理 + 页面快照进上下文（每步 10–50 KB），10 步 10+ 轮往返、累计几十秒起 | 机器侧直接执行，不进模型；写 flow 1–2 轮（0.3 KB ≈ 80 tokens），纯 UI 动作 ≈ 1.4s |
| 重跑 / 回归 | 每遍重新烧模型、重新操作 | 0 token，一条命令重跑 |
| 失败排查 / 稳定性 | 模型现场再点一遍，大输出塞回上下文 | 失败自动存截图 + DOM 摘要 + console 错误；`--live` 插 op、`--trace` 回放、`--repeat 3` 机器判 flaky |

## 5 分钟最小闭环

```bash
npm i -D fast-smoke      # 1. 安装（环境 Node ≥ 18 + 本机 Edge；macOS 切 Chrome 设 SMOKE_RUNNER_CHANNEL=chrome；postinstall 自动装 skill）
npx smoke-init           # 2. 一键铺接入样板（自动探测静态目录，探测不到铺演示页兜底）
npm run smoke -- scripts/flows/smoke-app.json --report   # 3. 跑第一条 flow —— 应看到 PASS exit=0
npx smoke-report         # 4. 打开冒烟报告列表（本机只读服务，Ctrl+C 退出）
```

退出码三态：`0` pass / `1` 功能失败（看 `step-fail` 与 `fail-step<N>.png`）/ `2` 环境起不来（按报告 `envChecks` 的 `hint` 修环境，不要改 flow）；卡死用 `--live` 现场暂停、插 op 试探。跑起来之后：产物**按需求分文件夹**，报告 / 截图 / 事件流收在各自 flow 文件夹（详见[使用指南 · 产物组织](https://github.com/newStu/fast-smoke/blob/main/docs/guide.md)）；**功能报告自动聚合**，清单内 flow 跑完自动重产功能验收报告（详见[使用指南 · 多条 flow 聚合](https://github.com/newStu/fast-smoke/blob/main/docs/guide.md)）；用了 `apiCapture` / `apiAssert` 的 flow 自动产出**接口契约文档**（详见[使用指南 · 网络断言](https://github.com/newStu/fast-smoke/blob/main/docs/guide.md)）；`npx smoke-report` 起本机只读**看板列表**（详见[使用指南 · 报告列表服务](https://github.com/newStu/fast-smoke/blob/main/docs/guide.md)）。

### 写 flow

```json
{
  "kind": "smoke-flow", "version": 1, "name": "login",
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

常用 op：`goto · click · move · input · type · key · selectOption · upload · assert · wait · waitGone · scroll · evaluate · request · mock · mockRelease · apiCapture · apiAssert · clock* · addInitScript · screenshot · setViewport · sleep · log`；`${var}` 插值来自 `evaluate.save` / 步骤库参数 / `--param`；选择器优先级 `text=` → `data-testid` → 稳定 CSS class（op 全表与字段细节见[使用指南](https://github.com/newStu/fast-smoke/blob/main/docs/guide.md)与[契约参考](https://github.com/newStu/fast-smoke/blob/main/docs/contracts.md)）。

## 进阶能力索引

| 能力 | 一句话 | 详见 |
| --- | --- | --- |
| 步骤库 | 开发写可复用节点 `scripts/steps/*.steps.json`，flow 只写 `{"use":"步骤名"}`；`--require-steps` 作测试护栏 | [guide](https://github.com/newStu/fast-smoke/blob/main/docs/guide.md) |
| 网络断言 | `order` / `forbid` / `paramDep` 数据依赖序、`apiCapture`+`apiAssert` 契约断言、`request` 次数断言 | [guide](https://github.com/newStu/fast-smoke/blob/main/docs/guide.md) |
| 竞态控制 | `mock hold`+`mockRelease` 挂起释放、`sequence` 按命中次序分支、`responseOrder` 并发乱序断言 | [专题](https://github.com/newStu/fast-smoke/blob/main/docs/advanced-determinism.md) |
| 假时钟 | `clock*` 五 op + 顶层 `clock.install`，轮询 / 倒计时确定性推进 | [专题](https://github.com/newStu/fast-smoke/blob/main/docs/advanced-determinism.md) |
| 弱网节流与加载性能 | 顶层 `throttle` 三档 + 自定义限速 + CPU 降速；顶层 `perf` 采集 + `budget` 预算断言（导航级 / 交互级） | [专题](https://github.com/newStu/fast-smoke/blob/main/docs/advanced-determinism.md) |
| 过渡耗时 | `transition` op 圈定 SPA 软导航耗时，`settle` 条件 + `budget.settleMs` | [专题](https://github.com/newStu/fast-smoke/blob/main/docs/advanced-determinism.md) |
| 参数 / 请求头 / 环境配置 | `--param k=v` / `--header "K: V"` / `smoke-env.json`（`env:<名>` 引用环境变量，值不进报告）；多环境用 `--report-name` / `--env-label` / `--out-dir` 独立署名 | [guide](https://github.com/newStu/fast-smoke/blob/main/docs/guide.md) |
| iframe 与场景类型 | 定位与 `request` 支持 `frame` 字段；`scenarioType` 声明场景类别（未声明按 op 推断） | [guide](https://github.com/newStu/fast-smoke/blob/main/docs/guide.md) |
| 导航前注入与截图稳定化 | `initScripts` / `addInitScript` 在应用首脚本前生效；截图自动等字体 / 有限动画 | [guide](https://github.com/newStu/fast-smoke/blob/main/docs/guide.md) |

调试与回归：用 `--dry-run` 检查定位，`--repeat 3` 对比判定，`--trace` / `--live` / `--video` 留存证据。完整命令见[使用指南](https://github.com/newStu/fast-smoke/blob/main/docs/guide.md)。

报告页面与失败排查详见[使用指南](https://github.com/newStu/fast-smoke/blob/main/docs/guide.md)。

### 给 AI 用

**装 skill（装包即自动）**：`npm i -D fast-smoke` 的 postinstall 按项目足迹落点——`.claude/` 装完整 skill（`smoke-flow` 执行与契约 + `smoke-case` 用例设计），`AGENTS.md` / `.cursor/` / Copilot / `GEMINI.md` 写指针区块；手动管理 `npx smoke-skill`。

**场景探测（写 flow 冷启动）**：`npx smoke-probe --url <页面>` 只读扫描出可测场景清单（14 模式 + 选择器建议 + 配方物化成步骤库节点）；探测结论是**建议**，medium / low 置信度必须先 `--dry-run` 验证。

**接 MCP（可选，推荐）**：`claude mcp add smoke -- node node_modules/fast-smoke/dist/bin/mcp.cjs --cwd <项目根>`，其它客户端在 `mcpServers` 登记同一命令。工具 8 个：

| 工具 | 作用 |
| --- | --- |
| `smoke_list_flows` / `smoke_dry_run` | 列出项目里的 flow（只读）/ 只找不点秒级验选择器 |
| `smoke_run_flow` | 跑 flow，返回句柄（起浏览器写产物） |
| `smoke_wait_flow` | 等待完成，返回增量事件 + 报告摘要 |
| `smoke_read_report` / `smoke_read_events` | 读报告 / 事件流（只读） |
| `smoke_feature_report` | 多条 flow 聚合功能报告 |
| `smoke_probe` | 场景探测（url / flow 二选一），冷启动入口 |

并发约束：不同 flow 可同时跑（各拿句柄再分别 `smoke_wait_flow`）；同一 flow 不能并发——MCP 直接拒绝，CLI 并行会互相覆盖同名产物（多份用 `--report-name` / `--out-dir` 隔离）。

### 文档

- [使用指南](https://github.com/newStu/fast-smoke/blob/main/docs/guide.md) · [English](https://github.com/newStu/fast-smoke/blob/main/docs/guide.en.md) —— 安装接入、ops 全表、产物组织、步骤库、远程线、聚合报告、MCP、常见坑、工时账本
- [契约参考](https://github.com/newStu/fast-smoke/blob/main/docs/contracts.md) · [English](https://github.com/newStu/fast-smoke/blob/main/docs/contracts.en.md) —— flow v1、运行模式（batch / dry-run / live / stall）、live 控制通道、输出与事件、安全
- [确定性测试专题](https://github.com/newStu/fast-smoke/blob/main/docs/advanced-determinism.md) · [English](https://github.com/newStu/fast-smoke/blob/main/docs/advanced-determinism.en.md) —— 竞态控制、假时钟、弱网节流、性能与过渡预算四族确定性能力
- [适配器](https://github.com/newStu/fast-smoke/blob/main/docs/adapters.md) · [English](https://github.com/newStu/fast-smoke/blob/main/docs/adapters.en.md) —— `defineAdapter` 契约、静态站 / Electron / dev server 接入、testbed
- [开发与维护](https://github.com/newStu/fast-smoke/blob/main/docs/development.md) · [English](https://github.com/newStu/fast-smoke/blob/main/docs/development.en.md) —— 源码结构、构建链（TS → dist）、测试、发布

### 适用边界与 License

冒烟、关键路径回归、UI 改动验收；**不替代**单元测试与全量 E2E。[MIT](LICENSE)
