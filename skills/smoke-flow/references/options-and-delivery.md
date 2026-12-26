> smoke-flow skill 按需参考。本文件由单体 SKILL.md 原文拆出（内容逐字保留）；
> 改契约 / 配方时先改这里并同步 SKILL.md 索引行，两份 skill 副本（包源 + 各项目已装）要一起改——包源仓 `npm run skill:sync` 一键同步，不再手工逐项目 `install-skill --force`。

# 影响面大的选项（交付 / 验收 / 录屏 / trace / repeat）

## 影响面大的选项（先想清楚再开）

| 选项 | 影响 | 推荐用法 |
| --- | --- | --- |
| `--report` | 产自包含 `smoke-out/<需求|tmp>/<flow>/<name>.report.html`（截图内嵌、点图放大）+ 姊妹数据表 `<name>.report.table.html`，两页互链跳转（V2） | **交付 / 验收必带**（MCP：`report: true`）；中间迭代可不带（未带时结束 stderr 会提示） |
| `--no-feature-report` | 关闭功能报告自动聚合（V5 默认开：`--report` 跑清单内 flow 收尾自动重产 `<slug>.feature.html`，没跑的点标「尚未跑」） | 只想看单场景报告、不要动功能聚合时用；交付前全量校验用 `bin/feature.cjs`（全齐严格语义） |
| `--report-style data-table` | 报告版式切数据表：单张干净表格 + 列管理器（「列 ▾」显隐 / ↑↓ 调序 / 显示名改名，localStorage 记忆）+ 复制弹窗（「复制」按钮 → 勾列 / 拖拽排序 → 确定直接进剪贴板，只影响本次复制），无页头页脚 | 用户要「结果汇总表 / 贴在线文档」时开：复制按钮或浏览器全选复制 → 粘贴腾讯在线文档（表格 + 截图保留，列管理器隐藏列不进剪贴板）；配合 `--report-rows detail|summary`（检查项行 / flow 汇总行）与 `--report-columns`（列默认集，或项目 `scripts/report-export.json`）；可用列清单见 contracts「报告版式与数据表导出」 |
| `--video` | 录全过程 `smoke-out/<需求|tmp>/<flow>/video.webm`（浏览器线 + Electron 线适配器都支持，2026-12-23 起；缺 ffmpeg 或录制失败自动降级 `video:null`）；文件大、略增耗时 | 只在用户要过程录屏、验证动画 / 闪烁 / 滚动问题、或功能级报告要挂视频时开（MCP：`video: true`）；普通结构验收别开 |
| `--trace` | 产 `smoke-out/<需求|tmp>/<flow>/trace.zip`（Playwright trace，体积大） | 排查失败 / 卡死 / 时序问题时开；验收交付不需要（MCP：`trace: true`） |
| `--step-interval <ms>` | 每步执行结束后停留 N ms 再走下一步（最后一步也停留；默认 0） | **配合 `--video` 必开**（建议 500–1200ms，按流程步数控制总时长），保证视频里每一步结果看得清；不录屏时保持 0 不拖慢验收 |
| flow 内 `screenshot` 步骤 | 每步额外截 `smoke-out/<需求|tmp>/<flow>/<shot>.png` 并嵌入 HTML 报告 | **关键节点 / 每阶段各一张**（派发后、弹窗打开、筛选 / 搜索、空态、终态）；不要每步都加，报告臃肿且跑得慢 |
| 自动截图（无需配置） | 每次运行必截 `final.png`（成败都截）；失败另截 `fail-step<N>.png` 并附诊断包 snapshot | 没有关闭开关；收尾判图先看 `final.png` / `fail-step*.png`，它们也是 HTML 报告的主要图像 |
| `--repeat 3` | 连跑 3 遍、每遍完整重启（约 3× 时间） | **验收 / 归档前**才跑（MCP：`repeat: 3`）；日常迭代跑 1 遍 |
| `--dry-run` | 只找不点，不派发 click / input 等；依赖前序点击才出现的 wait 会如实挂起 | 写 flow 时秒级验选择器；**不能当功能验收**，验收跑 batch |
| `--live` | 交互控制通道（`state` / 插 `op` / `pause`），与 `--repeat` / `--dry-run` 互斥 | 排查卡死与现场试探；交付跑用 batch |
| `--keep` | 跑完保留浏览器 / Electron 进程与临时目录 | 排查环境 / 进程问题；交付跑别开，用完记得收掉进程 |
| `--storage-state` / `--save-state` | 注入 / 保存登录态（Playwright storageState；远程线 / 浏览器线）；`--storage-state env:<名>` 从环境变量读 JSON（`authSource` 记 `storage-state: env:<名>`，内容不落盘不进报告） | 远程线免登录：先跑登录 flow `--save-state`，业务 flow `--storage-state` 复用；CI 里密钥走环境变量（R8） |
| `--header "名字: 值"` | 注入 context 级请求头（可多次）；报告只记头名、值打码 `***`，stderr / 事件不出现明文；值可写 `env:<变量名>` | 远程环境用 token 鉴权时用（R8）：`--header "Authorization: Bearer xxx"`；敏感值走 `env:TOKEN` + `--env-file` / profile（R15） |
| `--env <file>` / `--env-file <file>` / `--no-env` | JSON 环境配置 profile（默认自动发现 `smoke-env.json`，`smoke-env.local.json` 本地覆盖）/ 直接读原项目 dotenv 环境文件（可多次）/ 关闭自动发现（R15） | 不想把地址 / token 写进命令行时：`smoke-env.json` 里写 `envFiles: [".env.test"]` + `headers: { "Authorization": "Bearer env:SMOKE_TOKEN" }`；本地环境变量优先级最高，显式 CLI 参数 > profile > flow |
| `--skip-preflight` | 跳过远程线可达性预检，报告 `envChecks` 带跳过标注 | 环境确定在线但预检被代理 / VPN 干扰时的逃生口（R9）；平时别用 |
| `--steps` / `--param` | 复用 `*.steps.json` 步骤库 / 运行时参数（优先 use 条目字段 > `--param` > 步骤库默认；`--param` 对 inline flow `${var}` 插值同样生效 R7）；`--steps` 缺省自动发现 `scripts/steps/*.steps.json` | 同一场景多处复用；换测试数据 / 换环境走 `--param` 不改编排 |
| `--require-steps` | 测试场景护栏：必须有步骤库（自动发现或 `--steps`），且 setup/steps 只允许 `use` 节点 + `screenshot`/`log`，裸 op 直接校验失败 | **测试使用必带**（MCP：`requireSteps: true`）；开发自用别带（内联 op 允许） |

- **交付默认组合**：`npm run smoke -- scripts/flows/<name>.json --report --repeat 3`（关键节点截图写进 flow 的 `screenshot` 步骤；用户没要视频就不加 `--video`；要录屏就加 `--video --step-interval 800`）；MCP 对应 `smoke_run_flow({ flow, report: true, repeat: 3 })` / `smoke_run_flow({ flow, report: true, video: true, stepInterval: 800 })`。
- **flow 顶层也有影响面**：`viewport`（改断点 / 可见元素，失败先核对）、`locale`（启动期定死语言，适配器校验 `navigator.language`）、`trace:true`（等价 `--trace`）、`stepInterval`（每步最小停留 ms，CLI `--step-interval` 优先）、`stopOnFailure`、`waitTimeout`（默认 10s）、`stallAfter`（默认 20s）。

