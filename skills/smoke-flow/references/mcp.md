> smoke-flow skill 按需参考。本文件由单体 SKILL.md 原文拆出（内容逐字保留）；
> 改契约 / 配方时先改这里并同步 SKILL.md 索引行，两份 skill 副本（包源 + 各项目已装）要一起改——包源仓 `npm run skill:sync` 一键同步，不再手工逐项目 `install-skill --force`。

# fast-smoke MCP 服务（bin/mcp.cjs）

## MCP 服务（fast-smoke MCP，`bin/mcp.cjs`）

工具面：`smoke_list_flows` / `smoke_dry_run` / `smoke_read_report` / `smoke_read_events` / `smoke_run_flow` / `smoke_wait_flow` / `smoke_feature_report` / `smoke_probe`。

- **冷启动探测（`smoke_probe`）**：`smoke_probe({ url } 或 { flow })` 对页面跑只读场景探测（不点击不导航，秒级~十秒级）——归类可交互控件为模式（input-text / select / tab-switch / dialog / upload / table-sort / pagination 等 14+ 模式，带置信度与挂的配方 id）并物化步骤库节点到 `<cwd>/smoke-out/probe/<host>-<slug>.steps.json`（真实 selector 已代入）。返回精简 `nodes[]` 索引（name / recipeId / intent / datasets / selector）+ `patterns` 摘要 + `probePath` / `stepsPath` 地址（不回传原始 DOM 证据）。**冷启动闭环：`smoke_probe` → 按 `nodes[].name` 组 `{"use":...}` 写 flow → `smoke_dry_run` 验选择器 → `smoke_run_flow`**；`url` 支持 http(s) 绝对 URL 或 `env:<变量名>`（按 cwd 环境配置解析），`flow` 借已有 flow 的顶层 `baseUrl` 起探；`headers` 注入 context 级请求头（登录态场景）。产物固定落 `<cwd>/smoke-out/probe/`。

- **步骤库可见性**：`smoke_list_flows` 返回 `stepLibraries`（`scripts/steps/*.steps.json` 的步骤名 / 描述 / 参数 / requires）；写 flow 前先调它看有哪些可复用节点；`smoke_run_flow` 自动发现并展开 `use` 步骤，无需传步骤库参数。
- **交付 / 验收必带 `report: true`**：`smoke_run_flow({ flow, report: true })` 才会产 `smoke-out/<需求|tmp>/<flow>/<flow>.report.html`；漏传不产 HTML，句柄里 `hint` 会提醒（`reportHtmlPath` / `reportHtmlUrl` 为 null）。
- `smoke_run_flow` 同样支持 `video: true`、`stepInterval: 800`（配 `video` 保证录屏细节）、`trace: true`、`repeat: 3`、`requireSteps: true`（测试场景护栏）。
- **CLI 新能力入参**（`smoke_run_flow` / `smoke_dry_run` 共用）：`params`（`--param`）、`headers`（`--header`，值可写 `env:<名>`）、`url`（`--url` 远程线，与 `adapter` 互斥）、`envLabel`、`envProfile`（`--env`）、`envFiles`（`--env-file` 数组）、`skipPreflight`、`storageState`（路径或 `env:<名>`）；`smoke_run_flow` 另有 `reportName`（`--report-name`，改报告 / 事件流基名，按 flow 名读事件流与报告仍可回查）。
- **等待汇报（推荐）**：跑完不要自己死循环轮询——`smoke_wait_flow({ flow, offset?, timeoutMs? })` 一次调用等到 `done`（或后台 run 异常退出带 `run.logTail`、或超时），返回增量 `events` + `nextOffset` + `done` 摘要 + `report` 摘要（`pass / env / failedStep / durationMs / reportPath / reportHtml` 可打开地址）；超时返回 `timedOut: true` 与 `nextOffset` 可续等。需要完整报告再调 `smoke_read_report`。
- **用例预期结果（`expected` / `expectedChecks`）**：flow 顶层可写 `expected`（预期结果文本，允许模糊描述）与 `expectedChecks`（只读检查 op：`assert` / `evaluate` / `request`）；steps 后自动执行并计入 pass，详见验收纪律 7。
- `smoke_read_report` 返回 `reportHtml`（同名 `.report.html` 存在时给可打开地址）；为 null 时看 `reportHtmlHint`，需要 HTML 报告就重跑并带 `report: true`（CLI 对应 `--report`）。
- 标准流程：`smoke_run_flow` → `smoke_wait_flow({ flow })` 等到 `done` 并看 `report` 摘要（等价于 `smoke_read_events` 轮询到 `hasDone` → `smoke_read_report`）→ 需要详情再 `smoke_read_report`；功能级报告（V5）：`report: true` 跑属于功能清单的 flow 时 run 收尾**自动聚合** `.feature.html`（清单里没跑的点标「尚未跑」；失败只告警），`smoke_feature_report` 保留为手动全量聚合（全齐严格语义，缺任一点报告报错），交付前校验用它。
- **同时跑多条 flow（并发）**：不同 flow 可以同时跑——CLI 各起一个进程（各自产物目录 `smoke-out/<需求|tmp>/<flow>/`，互不干扰）或 MCP 连续 `smoke_run_flow({ flow: "A" })` / `smoke_run_flow({ flow: "B" })` 拿到各自 handle 后分别 `smoke_wait_flow({ flow })`；**同一 flow 不能并发**（MCP 拒绝、CLI 同 flow 会互相覆盖同名产物）；需要同 flow 多份产物时用 `--report-name` / `--out-dir` 隔离。没有步骤级并行，也没有内置 `--jobs` 分片。
- **看报告列表（不开 MCP 也行）**：终端跑 `npx smoke-report`（可 `--cwd <根> --port N`）起本机只读报告列表服务，会打印 `http://127.0.0.1:<端口>/`，浏览器打开即看 `smoke-out/` 全部冒烟报告列表（「内容介绍」列 = `description` → `expected` → 首条 `log` / 步骤摘要；单份报告 / 截图 / 视频链接）；功能清单（`scripts/flows/*.feature.json`）里的功能点 flow 在列表按功能成组（组头「功能：<名> · N 条」+「功能报告↗」），进功能详情后验收表格点行切换下方该功能点的步骤明细 / 检查项面板，Ctrl+C 退出；与 MCP 的 `pageBaseUrl` 同一实现。静态版用 `dashboard.cjs --out smoke-out/dashboard` 打开 `dashboard.html`。单份报告详情页：固定「检查功能介绍」+ 带「是否通过」列的检查表；同 flow 多份报告（多环境 / 多次运行）同页展示，场景表格每份一行（带「是否通过」列），点行切换下方步骤明细；网络断言 `order` 检查单独「请求顺序要求」表格。
- **本机报告页首页（`pageBaseUrl`）**：MCP 工具返回的 `pageBaseUrl`（`http://127.0.0.1:<port>/`）= MCP 进程按需起的只读报告页服务，浏览器打开看 `smoke-out/` 全部冒烟报告列表（看板式，含 ✓/✕ 与场景类型）；单份报告 HTML 用 `smoke_read_report` 返回的 `reportHtml` 地址；只绑 127.0.0.1、只读无写接口；地址对象 `{ path, absPath, fileUrl, url }`（`fileUrl` 恒有，`url` 仅当报告页服务已启且产物在 `smoke-out/` 下）。只读工具（`smoke_list_flows` / `smoke_read_report` / `smoke_read_events` / `smoke_wait_flow`）带 MCP `annotations.readOnlyHint: true`。
- 工具描述与 `README.md` 同口径；改 MCP 返回字段 / 工具描述时同步本节。

