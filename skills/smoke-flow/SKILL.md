---
name: smoke-flow
description: 用 fast-smoke 给 UI 功能写/跑冒烟流程（flow JSON）时使用——覆盖真流程生成、batch / dry-run / live 交互、mock 拦截、trace 排查、失败诊断包阅读、AI 收尾判图，以及交付 / 验收选项提醒（HTML 报告 --report、关键节点截图、--video / --trace / --repeat 等影响面选项）与契约速查（fast-smoke + 项目 scripts/smoke-adapter.cjs + scripts/flows/*.json）。只要用户说「冒烟一下这个页面 / 给这个功能写冒烟 / 跑个 smoke flow / live 看看卡在哪 / mock 个接口测错误态 / dry-run 验一下选择器」，就先用本 skill。
---

# smoke-flow —— 用流程 JSON 做 UI 冒烟

> 工具：`fast-smoke`（npm 包 `node_modules/fast-smoke/`；唯一第三方依赖 `playwright-core@1.65.1`）。
> 完整用法与契约：`node_modules/fast-smoke/README.md`。
> 公共核零项目知识：适配器与 flow 归各项目所有。安装 npm 包即装好本 skill（`.claude/skills/smoke-flow/SKILL.md`；`npx smoke-init` 也会确保它在位，`--force-skill` / `npx smoke-skill --force` 更新）。

## 红线（先过一遍）

- **flow 文件按代码对待**：`evaluate` 可执行任意页面 JS，跑别人给的 flow 前先读一遍。
- **只碰临时数据**：适配器负责临时 profile / 临时资料根 / 临时 userData，用完即删；不要指向用户真实数据目录。
- **不改存量手写冒烟**（`scripts/*-smoke.cjs`、`ui-smoke.cjs` 等继续有效）；新冒烟写 flow。
- 产物（报告 / 截图 / `.live.jsonl` / `trace.zip`）落 `<cwd>/smoke-out/`，已 gitignore，**不进库**。
- `evaluate` / control 通道是工具合法的逃生舱；不要为了一个选择器大量改业务组件（打点 `data-testid` 仅限高频/图标类锚点，且一个打点当轮要被 flow 消费）。

## 开工前先向用户确认交付选项（调用本 skill 即提醒）

动笔 / 开跑前用一句话向用户确认这次要开哪些（用户没特别要求就按**默认组合**）：

- **HTML 报告 `--report`**：默认**必带**（交付 / 验收都交 `smoke-out/<name>.report.html`；MCP `report: true`）。
- **关键节点截图**：默认**开**——在 flow 关键阶段写 `screenshot` 步骤（派发、弹窗打开、筛选 / 搜索、空态、终态各一张，不要每步都截）；`final.png` / `fail-step<N>.png` 自动必截、无开关。
- **过程录屏 `--video`**：默认**关**——只在用户要录屏 / 验证动画、闪烁、滚动类问题时开（仅浏览器线，Electron 线忽略）。
- **`--trace`**：默认**关**——只在排查失败 / 卡死时开，体积大。
- **`--repeat 3`**：验收 / 归档前**开**，日常迭代跑 1 遍即可。

## 验收纪律（每次冒烟必守）

写 flow / 步骤库时必须按这套验收强度，不满足视为流程没写完（真实案例：搜索跳转只等标题文本被面板残留文本骗过 PASS，其实没跳转）：

1. **强验收等「真实内容」**：跳转类动作先 `waitGone` 旧界面特征（如命令面板输入框消失），再等**业务内容**渲染（列头、文件行、业务文案），加载态/骨架屏/残留文本不算通过。
2. **输入必须带值校验**：凡 `input` 写入，紧跟一条 evaluate 断言输入框 value === 期望值（展开期 `${param}` 已代入）。
3. **最终断言走内容级**：截图前用 evaluate/组合断言页面文本包含业务特征（如列头「文件名」+ 文件行 `.wav`/`.md`），不是只等某个元素 visible。
4. **数据参数用精确值**：宽泛词会撞竞速型 UI（多来源搜索分组按返回先后渲染）造成假失败；流程里 keyword/文件名等用精确值，换数据走 `--param` / use 条目字段，不改编排。
5. **可复用的场景落步骤库**：同一应用的场景写成 `*.steps.json`（`requires` 串依赖、`params` 带默认或 `null` 必填），flow 只写 `use` 组合，放项目 `scripts/steps/` + `scripts/flows/` 随代码走。
6. **交付必带 HTML 报告**：验收 / 交付跑一律加 `--report`（`npm run smoke -- scripts/flows/<name>.json --report`，`--repeat 3` 同带；走 MCP 服务则 `smoke_run_flow({ flow, report: true })`），跑完把 `smoke-out/<name>.report.html` 连同 `smoke-out/<name>.json` 与截图一起交给用户；只给 JSON / 截图不给 HTML 报告视为没收尾。HTML 报告在场景表格前有判定标记：**通过**（`✓`，确定成功）/ **失败**（`✕`）/ **无法识别**（`?`：环境挡板、dry-run、stopped），场景详情不复述「通过」。
7. **用例预期结果提前写进 flow（`expected` / `expectedChecks`）**：flow 顶层 `expected` 写人可读的预期结果（**可以是测试给的模糊原文**，不要求精确文案），`expectedChecks` 写只读检查 op 数组——`assert`（内容级 `exists/hidden/text/contains/count`）、`evaluate`（自定义谓词，不满足 throw）、`request`（接口检查）；runner 在 steps 跑完后自动执行（`phase:'expected'`，计入 `steps[]` 与 `failedStep`），**全部通过才 `pass:true`**。只写 `expected` 不给 `expectedChecks` 合法（仅预期说明，判定按 steps，HTML 标「未提供 expectedChecks」）。模糊预期处理：优先拆成具体可判定的内容级 `assert`（能从前端源码提取的文案/结构）；写法/状态类不确定的用 `evaluate` 或 `request`；仍无法落成检查的先和测试确认或记入待确定点，**不要硬编造精确文案**。报告 JSON 带 `expected` / `expectedChecks`，HTML 报告有「用例预期结果」区块（满足 / 未满足 + 逐条检查）。

## 影响面大的选项（先想清楚再开）

| 选项 | 影响 | 推荐用法 |
| --- | --- | --- |
| `--report` | 产自包含 `smoke-out/<name>.report.html`（截图内嵌、点图放大） | **交付 / 验收必带**（MCP：`report: true`）；中间迭代可不带（未带时结束 stderr 会提示） |
| `--video` | 录全过程 `smoke-out/<name>/video.webm`（**仅浏览器线适配器；Electron 线忽略**，`video:null`）；需先装 ffmpeg；文件大、略增耗时 | 只在用户要过程录屏、验证动画 / 闪烁 / 滚动问题、或功能级报告要挂视频时开（MCP：`video: true`）；普通结构验收别开 |
| `--trace` | 产 `smoke-out/<name>/trace.zip`（Playwright trace，体积大） | 排查失败 / 卡死 / 时序问题时开；验收交付不需要（MCP：`trace: true`） |
| `--step-interval <ms>` | 每步执行结束后停留 N ms 再走下一步（最后一步也停留；默认 0） | **配合 `--video` 必开**（建议 500–1200ms，按流程步数控制总时长），保证视频里每一步结果看得清；不录屏时保持 0 不拖慢验收 |
| flow 内 `screenshot` 步骤 | 每步额外截 `smoke-out/<name>/<shot>.png` 并嵌入 HTML 报告 | **关键节点 / 每阶段各一张**（派发后、弹窗打开、筛选 / 搜索、空态、终态）；不要每步都加，报告臃肿且跑得慢 |
| 自动截图（无需配置） | 每次运行必截 `final.png`（成败都截）；失败另截 `fail-step<N>.png` 并附诊断包 snapshot | 没有关闭开关；收尾判图先看 `final.png` / `fail-step*.png`，它们也是 HTML 报告的主要图像 |
| `--repeat 3` | 连跑 3 遍、每遍完整重启（约 3× 时间） | **验收 / 归档前**才跑（MCP：`repeat: 3`）；日常迭代跑 1 遍 |
| `--dry-run` | 只找不点，不派发 click / input 等；依赖前序点击才出现的 wait 会如实挂起 | 写 flow 时秒级验选择器；**不能当功能验收**，验收跑 batch |
| `--live` | 交互控制通道（`state` / 插 `op` / `pause`），与 `--repeat` / `--dry-run` 互斥 | 排查卡死与现场试探；交付跑用 batch |
| `--keep` | 跑完保留浏览器 / Electron 进程与临时目录 | 排查环境 / 进程问题；交付跑别开，用完记得收掉进程 |
| `--storage-state` / `--save-state` | 注入 / 保存登录态（Playwright storageState；远程线 / 浏览器线） | 远程线免登录：先跑登录 flow `--save-state`，业务 flow `--storage-state` 复用 |
| `--steps` / `--param` | 复用 `*.steps.json` 步骤库 / 运行时参数（优先 use 条目字段 > `--param` > 步骤库默认）；`--steps` 缺省自动发现 `scripts/steps/*.steps.json` | 同一场景多处复用；不要为换测试数据改编排 |
| `--require-steps` | 测试场景护栏：必须有步骤库（自动发现或 `--steps`），且 setup/steps 只允许 `use` 节点 + `screenshot`/`log`，裸 op 直接校验失败 | **测试使用必带**（MCP：`requireSteps: true`）；开发自用别带（内联 op 允许） |

- **交付默认组合**：`npm run smoke -- scripts/flows/<name>.json --report --repeat 3`（关键节点截图写进 flow 的 `screenshot` 步骤；用户没要视频就不加 `--video`；要录屏就加 `--video --step-interval 800`）；MCP 对应 `smoke_run_flow({ flow, report: true, repeat: 3 })` / `smoke_run_flow({ flow, report: true, video: true, stepInterval: 800 })`。
- **flow 顶层也有影响面**：`viewport`（改断点 / 可见元素，失败先核对）、`locale`（启动期定死语言，适配器校验 `navigator.language`）、`trace:true`（等价 `--trace`）、`stepInterval`（每步最小停留 ms，CLI `--step-interval` 优先）、`stopOnFailure`、`waitTimeout`（默认 10s）、`stallAfter`（默认 20s）。

## 项目入口（适配器线）

| 项目 | 适配器 | 跑 flow | 前置 |
| --- | --- | --- | --- |
| 你的项目（npm） | `scripts/smoke-adapter.cjs`（`npx smoke-init` 铺） | `cd <项目> && npm run smoke -- scripts/flows/<name>.json --report` | `npm i -D fast-smoke`；静态目录已构建；非静态站按 README「适配器契约」改写 `launch` |
| 远程测试环境（无源码，V2） | 内置（无需适配器文件） | `node node_modules/fast-smoke/dist/bin/run.cjs --url https://<测试环境> <flow.json>` | 本机 Edge + 环境可达（不可达退 2，`envChecks` 里 `remote.reachable`） |

通用 CLI：`node node_modules/fast-smoke/dist/bin/run.cjs (--adapter <adapter.cjs>|--url <baseUrl>) <flow.json> [--steps <steps.json>] [--param k=v] [--list-steps] [--keep] [--repeat N] [--dry-run | --live] [--control-port N] [--trace] [--video] [--step-interval N] [--report] [--storage-state <file> | --save-state <file>]`（npm 安装后的 bin：`smoke-run` / `smoke-init` / `smoke-skill`；`--video` 录过程 video.webm，仅浏览器线适配器，前置 playwright ffmpeg：`node node_modules/playwright-core/cli.js install ffmpeg`，按 browsers.json 的 ffmpeg revision 精确判定——旧 revision 目录不算数，缺时 stderr 打原因与安装命令；`--step-interval <ms>` 每步结束后最小停留毫秒（配合 `--video`）；`--report` 跑完产自包含 HTML 报告 `<name>.report.html`，截图点图放大）

## 步骤库（开发给测试的独立步骤库，use 组合）

开发给一份 `*.steps.json`（`{ kind:'smoke-steps', version:1, steps:{ 名字:{ description?, requires?, params?, steps:[op...] } } }`），flow 只写 `{ "use": "步骤名" }` 组合；`upload` op 走 Playwright 原生 filechooser（点 target → 选文件）。

- 看可选步骤：`run.cjs --list-steps`（自动发现 `scripts/steps/*.steps.json`；别的路径用 `--steps <steps.json> --list-steps`），列出名称 / 参数默认 / requires / 说明。
- **自动发现与隔离**：flow 用到 `{"use":"步骤名"}` 时 run.cjs 自动加载 `scripts/steps/*.steps.json`（按文件名排序合并；显式 `--steps` 优先且只加载指定库；找不到才报错）；MCP `smoke_run_flow` / `smoke_dry_run` 支持 `steps: ["scripts/steps/<feature>.steps.json"]` 显式选库；`smoke_list_flows` 返回 `stepLibraries`（各库可用步骤名 / 说明 / 参数 / requires）。
- **防混库约定**：每个项目只用自己的 `scripts/steps/`（不跨项目共享）；同项目一功能一文件 `scripts/steps/<feature>.steps.json`，步骤名带 `<feature>-` 或 `<feature>.` 前缀；跨文件同名步骤会被校验拒绝（报「重复定义」）不会静默覆盖；测试跑指定功能时用 `--steps` / MCP `steps` 只加载该功能库。
- 参数默认全自动：use 条目字段 > `--param k=v` > `SMOKE_PARAM_<NAME>` > 步骤库默认值 > 自动变量；表单值在 use 条目上写（`{ "use":"pick-file", "file":"test.md" }`）。
- 自动变量（不用传）：`${pageUrl}`（goto/click 后当前 URL）、`${lastFile}`（upload 后最后一个文件的 basename）。
- `requires`：本步骤前必须先执行的步骤（乱序报错）；步骤库内不允许嵌套 use。
- 写 flow 时优先「选步骤库的步骤」，不要自己复制粘贴里面的选择器/路径。

## 远程线（零项目文件跑测试环境，V2）

手里没有源码与构建产物、只有一个部署好的测试环境 URL 时：

1. flow JSON **不写 `baseUrl`**（推荐），地址从 `--url` 注入——同一个 flow 换环境只换 `--url`；flow 里写了 `baseUrl` 也能跑（回退），但 `--url` 同时给出时胜出（stderr 提示覆盖），避免打错环境。
2. 任意空目录放 flow 即可跑，内置适配器（`src/remoteAdapter.cjs`）headless Edge 直连，不起本地服务；V1 能力全可用（`--dry-run` 对远程页面只找不点、`mock` 浏览器层拦接口、`--trace` / `--repeat` / `--report`）；`flow.target` 任意（不校验适配器名）。
3. **登录阻拦**：普通表单登录写 flow `setup` 步骤（goto 登录页 → `input` 账号 → `input` 密码 → `click` 登录 → wait 登录后元素）；验证码 / 扫码 / SSO 这类没法自动填的，复用登录态——`--save-state <file>` 跑登录流程存 storageState JSON，之后 `--storage-state <file>` 注入每次业务 flow。
4. 跑前自动探可达性：网络不通 / 网关 5xx → 退出 2（环境问题），不算功能失败；给用户的报告建议附 `.report.html`（`--report`）。

**环境问题先看退 2**：退出码 0 pass / 1 功能失败或 flow 校验失败 / 2 环境起不来（报告 `env:true`，`envChecks[]` 每项 `{check, ok, hint}` 就是待修清单，按 hint 修环境，不要改 flow）。

## 两种使用场景（先判断调用方）

| 场景 | 步骤库 | flow 写法 | 跑法 |
| --- | --- | --- | --- |
| **开发自用**（写 flow / 接页面 / 调选择器 / 一次性回归） | **可有可无**：直接 inline `click` / `input` / `assert` / `wait` 等 op 完全允许；复用多了再抽模板 | 任意合法 op | `npm run smoke -- scripts/flows/<name>.json --report` |
| **测试使用**（测试同学跑用例 / 给测试写用例 flow / 把测试用例落成冒烟） | **必须有步骤库**：项目 `scripts/steps/*.steps.json` 非空或显式 `--steps`；没有就停下找开发要，或按阶段 2 先建节点模板并请开发确认——**不能凭感觉写裸选择器** | setup / steps **只允许步骤库节点 `{"use":"步骤名"}`**（另允许 `screenshot` / `log`）+ 顶层 `expected` / `expectedChecks`；不写裸 `click/input/assert/...` | 加 `--require-steps`（MCP：`requireSteps: true`）把关：缺步骤库或出现裸 op 直接校验失败；先 `--list-steps` 看可用节点 |

## 三阶段写 flow：节点盘点 → 节点模板 → 拼 flow

页面冒烟不要直接开写 steps；先节点化，再模板化，再拼装。**节点 = 一个可复用的业务 / 交互动作**（带前置条件与预期），不是一条 op 的别名。

### 阶段 1：盘点功能节点

先读需求 / 用例 / 源码，列出要覆盖的**节点清单**（节点名 / 类型 / 入口或前置条件 / 选择器依据 / 预期）。**先查已有步骤库**：看项目 `scripts/steps/*.steps.json`（有就 `run.cjs --list-steps` 自动发现，列可选步骤名 / 参数 / requires / 说明），能复用的节点直接用 `use`，不重复造；没有再进入阶段 2 新建模板。类型至少覆盖：

| 类型 | 例子 | 处理要点 |
| --- | --- | --- |
| 常驻节点 | 列表行、筛选框、按钮 | 打开页面即可操作；模板参数化（行文案 / 关键词） |
| 入口触发节点 | 点「新建」出弹窗、hover 展开菜单、滚动加载 | 节点含触发动作 + 等容器出现；hover 用 `move` 再点；容器出现后的选择器限定在容器内 |
| 依赖节点（弹窗 / 抽屉内） | 弹窗里的输入框、保存按钮 | 前置节点 = 打开弹窗；模板显式 `wait` 容器可见，**不能只靠 `requires` 顺序**；操作完给关闭节点（× / Esc）恢复页面，避免污染后续节点 |
| 瞬态节点 | toast、loading、一次性提示 | 出现即走：紧接断言 / `evaluate` 抽文本 / 截图，下一步前不要先 `sleep` 或长 `stepInterval`，否则会错过 |
| 异步节点 | 接口返回后出现的行 / 空态 | 入口条件 + 内容级 `wait` / `request`，不要用 `sleep` 猜时间 |
| 条件 / 状态节点 | 筛选后空态、权限隐藏、分页 | 先构造状态（选择 / 清空 / 搜索），用完恢复；写清前置状态 |

输出：节点清单与依赖链，例如「打开弹窗 → 弹窗内表单 → 保存 → 关闭弹窗」。

### 阶段 2：编写节点基础模板与说明

把复用节点写成 `scripts/steps/<feature>.steps.json`（契约见「步骤库」节）：

- 一个节点 = 一个有业务语义的步骤条目（`steps` 可多条 op）；`description` 写清「前置条件 / 进入方式 / 作用范围 / 失败看什么」；
- `requires` 只保顺序、不保状态：依赖节点（如弹窗内节点）模板自己显式 `wait` 入口容器可见，选择器限定在容器作用域内（如 `.modal` 内），避免匹配到背景同名元素；
- 可变项（行文本、关键词、期望值）走 `params`，不把用例数据写死；共用节点只留一个模板，flow 不复制选择器；步骤库内不允许嵌套 `use`；
- 瞬态节点模板内先断言 / 截图再收尾，不依赖后续步骤补拍；
- **简单页例外**：≤5 步、无复用节点且为**开发自用**的页面可跳过阶段 2，直接 inline op + `expectedChecks`；**测试使用不可跳过**（必须步骤库；没有就先建模板并请开发确认）。

### 阶段 3：用节点编写页面冒烟 JSON

- flow 顶层写 `expected` / `expectedChecks`（用例预期结果，见验收纪律 7）；
- 步骤按节点依赖顺序拼：入口节点 → 依赖节点（弹窗内节点紧跟入口后、用完关闭）→ 关键节点 `screenshot`（弹窗打开 / 空态 / 错误 / 终态各一张，不要每步都截）；可复用节点用 `use`，页面特有节点 inline；
- 依赖弹窗 / 展开态的节点，入口节点必须在同一 flow 里先执行；`--dry-run` 对「依赖点击后才出现」的只读节点会挂起，属预期语义——整条验收跑 batch；
- 写完先 `--dry-run` 验选择器，再 batch 全链 + `--report`，验收 `--repeat 3`；**测试场景跑法固定加 `--require-steps`**（MCP：`requireSteps: true`），缺步骤库 / 出现裸 op 会直接拦下。

## 工作流：从源码生成一份 flow

1. **读源码定步骤与选择器**：读目标组件模板（class / 结构层级）、store 动作、触发的 API 路由。
   - 选择器阶梯：`text=` / `text*=`（用户可见语义，首选；innerText trim + 空白折叠 + 大小写敏感）→ `data-testid` 高频锚点 → 稳定容器 CSS class。
   - 没把握的选择器先 `--dry-run` 或 live `op` 探（见下）。
2. **按契约写 flow JSON** 到 `<项目>/scripts/flows/<name>.json`（命名 `[A-Za-z0-9._-]`）。
3. **跑项目入口**：`npm run smoke -- scripts/flows/<name>.json --report`（验收 `--repeat 3` 同带 `--report`；每遍完整重启环境，只比结论 pass/failedStep/exitCode；`--report` 产 `smoke-out/<name>.report.html` 交付报告）。
4. **读报告与事件**：
   - 报告 `smoke-out/<name>.json`：`pass` / `env` / `mode` / `failedStep` / `steps[]` / `network` / `consoleErrors` / `screenshots` / `trace`；dry-run 另有 `pending[]`；卡死有 `stalled[]`；live stop 有 `stopped:true`。
   - 事件流 `smoke-out/<name>.live.jsonl`（与 stdout 镜像）：`started` / `step-start` / `step-waiting` / `step-ok` / `step-fail` / `stalled` / `console-error` / `request`（仅 5xx 或失败）/ `control` / `done`。
   - 失败看 `step-fail` 的 `reason` + `detail` + `expected`/`actual` + `snapshot`（DOM 摘要 / 请求尾部 / readyState / 截图路径）；对照 `fail-step<N>.png`。
5. **修流程或报 bug**：选择器/等待写错改 flow；源码行为不符才是功能 bug（报告带证据）。

### flow JSON 速查（契约 v1）

顶层：`kind:'smoke-flow'`、`version:1`、`name`、`target?`（必须等于适配器 name）、`locale?`（`zh`/`en`，走适配器 `castLocale`）、`baseUrl?`、`viewport? {width,height}`、`stopOnFailure?`（默认 true）、`waitTimeout?`（默认 10000）、`stallAfter?`（默认 20000）、`settledQuiet?`（默认 2000）、`stepInterval?`（每步结束后最小停留毫秒，默认 0）、`expected?` / `expectedChecks?`（用例预期结果：文本 + `assert` op 数组，步骤后自动执行，全部通过才算 pass；见验收纪律 7）、`trace?`（布尔）、`setup?[]`、`steps[]`（非空）。

常用 op（目标类都支持 `index` 取第 N 个；`${var}` 来自前面 `evaluate.save`，可插值 `url/path/target/value/label/js/name/message`）：

| op | 字段 | 用途 |
| --- | --- | --- |
| `goto` | `url` 或 `path`（二选一） | 导航 + 等 load（SPA 哈希跳转不重载；需整页重载时给 URL 加查询参数） |
| `click` | `target`，可选 `button:'left'/'right'`、`double`、`offset:{x,y}`、`waitTimeout` | actionability + 真实点击；多匹配报 `target-ambiguous` |
| `move` | `target` 或 `x,y` | hover / 鼠标移动 |
| `input` | `target`、`value`，可选 `clear:false`、`pressEnter` | fill 原生输入；`pressEnter` 追加 Enter |
| `key` | `key`、`modifiers?`（`Control/Ctrl/Shift/Alt/Meta`） | 键盘 |
| `selectOption` | `target`、`label`、`optionTarget?`（默认 `[role="option"]`） | 点开下拉 → 等选项 → 按归一化文本点项 |
| `scroll` | `target` + `to:'top'/'bottom'` 或 `x/y` | 滚到顶/底或滚轮 |
| `wait` | `target`、`state?:'visible'/'existent'`、`timeout?` | auto-wait 可见/存在 |
| `waitGone` | `target`、`timeout?` | 等元素不可见（遮罩消失 / 列表清空） |
| `assert` | `target` + `exists/hidden/text/contains/count` 任选 | **即时断言**（不等）；`text/contains` 只接受唯一可见匹配；`count` 数全部 DOM 匹配 |
| `evaluate` | `js`（表达式 / 函数字面量 / 语句体）、`save?` | 逃生舱；返回值存流程变量；校验期只编译不执行 |
| `request` | `urlPattern`（子串或 `/pattern/flags` 正则）、`method?`、`status?`、`atLeast?`、`timeout?` | 等 / 断言捕获到的网络请求（status 指定时等响应落地） |
| `mock` | `urlPattern`、`action:'abort'/'fulfill'`、`status?`、`json?`/`bodyFile?`（互斥）、`clear?` | 主动拦截（`page.route`）；`clear:true` 卸载该 urlPattern 的 mock 路由；可叠加 |
| `sleep` | `ms` | 显式等（少用；时序演示/live 窗口可用） |
| `screenshot` | `name`（安全文件名） | 关键步截图到 `smoke-out/<name>/<name>.png` |
| `setViewport` | `width`、`height` | 改视口 |
| `log` | `message` | 报告备注 |

- 错误 `reason`：`target-not-found` / `target-ambiguous` / `assert-mismatch` / `request-missing` / `page-error`（重试 1 次）/ `target-closed` / `invalid-url` / `selector-suspect`（dry-run）。`console.error` / `pageerror` 全程收集进 `consoleErrors`，5xx/失败请求发 `request` 事件，均不打断流程。
- URL query 值在报告 / 事件 / console 文本里自动打码为 `***`。

## live 模式配方（卡死诊断 / 现场试探）

1. **后台跑**：把 runner 作为后台任务起，stderr 落文件（stdout 是事件流 JSONL，可另落文件或丢弃）：
   `node node_modules/fast-smoke/dist/bin/run.cjs --adapter scripts/smoke-adapter.cjs scripts/flows/<name>.json --live > out/events.jsonl 2> out/stderr.log`
2. **取控制入口**：读 `stderr.log` 的
   `[smoke-run] live control ready: http://127.0.0.1:<port>/command token=<token> header=x-smoke-token`
   （token 只在 stderr；不要放进 URL query，必须 `x-smoke-token` 自定义头；只绑 127.0.0.1 且 Host 需本机）。
3. **盯事件流**：跟踪 `out/events.jsonl` 或 `smoke-out/<name>.live.jsonl` 的 `step-start/step-ok/step-fail`；卡住时会自己发 `stalled`（带全量 snapshot）并**就地暂停**。
4. **发指令**（同步 JSON 响应，同时镜像成 `control` 事件进事件流）：
   ```bash
   curl -s -X POST http://127.0.0.1:<port>/command \
     -H "Content-Type: application/json" -H "x-smoke-token: <token>" \
     -d '{"command":"state"}'
   ```
   - `state`：随时取现场 `{state:{currentStep,currentOp,phase,stepRunning,paused,stalled,pendingOps,url,readyState,requestsTail,inFlight,visibleSummary,consoleErrors,screenshot,...}}`（每次 state 另截 `state-<n>.png`）。
   - `op`：`{"command":"op","op":{...任意合法 op...}}`——临时插一步（含 evaluate 逃生舱），**进队到步骤边界执行**；paused / stalled 时立即消化；结果在响应 `detail` 与 `control` 事件，不回写 flow 文件。例：`{"command":"op","op":{"op":"evaluate","js":"() => document.querySelectorAll('.row').length"}}`。
   - `pause` / `resume`：步骤边界暂停 / 继续（resume 后重新武装 stalled 检测）。
   - `stop`：随时生效，当前步收尾后落报告退出（`stopped:true`、退出码 1）。
5. **stalled 处置**：收到 `stalled` / `state.stalled===true` → `state` 拿现场截图与 DOM 摘要 → 用 `op` 试一试（读数、点一下遮蔽元素）→ `resume` 继续；若同一个 sleep/等待仍无进展会再次 stalled（每轮 `stallAfter` 一报）；`--live` 与 `--repeat` / `--dry-run` 互斥。live 收到 `step-fail` 默认暂停等指令，`resume` 后按 `stopOnFailure` 收尾或继续。
6. 会话侧就把 runner 当后台任务；会话结束记得 `stop` 或杀树，别留孤儿浏览器 / Electron。

## 游戏场景配方（场景编排）

游戏类 UI（状态在 canvas / 闭包、键盘驱动、时序敏感）不走「找 DOM 元素断言」的路子，走**场景编排**：JSON 定义「初始局面 + 时间轴动作 + 期望结果」，游戏按 JSON 摆局面，冒烟按 JSON 演剧本。

1. **受控场景入口（游戏侧）**：`window.__scene = { apply(board), state() }`，用 `?smoke=1` 之类的 URL 门禁挂载，不带参数整段不存在。`apply` 按 JSON 摆初始局面并 stub `Math.random`（固定种子 LCG）让后续随机确定可复现；`state()` 只返回**语义视图**（`score` / `dead` / `dir`…），断言不碰内部实现结构。
2. **场景 → flow 编译器（项目侧）**：场景 JSON（`board` / `actions[{at,key}]` / `settleMs` / `expect`）编译成 flow：`evaluate` 调 `apply` → `sleep` 差值 + `key` 时间轴 → `evaluate` 读 `state()` → 每条 expect 一个「不满足就 throw」的 evaluate（落 page-error 诊断包，expected/actual 进报告）。未知 expect 字段编译期报错（拼错悄悄丢断言比失败危险）。
3. **最薄静态站适配器**：临时 http 服务 + headless Edge 开 `?smoke=1`，与 testbed 适配器同构。

时序模型有两种，按游戏选：

- **实时 tick 型**：`actions` 带 `at` 毫秒时间轴，编译成 `sleep` 差值 + `key`；expect 面是 score / dead / dir 这类演化语义。
- **回合制**：keydown 同步落定，`actions` 就是纯按键序列，**无 sleep 无截图**，没有时序漂移问题；expect 面加 `grid` 逐格对比（盘面本身是游戏语言，不算实现耦合）。

时序铁律（吃过亏的）：

- **动作点截图默认关**（场景 `capture: true` 才开）：截图耗时百毫秒级不可控，插在动作之间会把后续动作推迟若干 tick、破坏编排；要看过程图用 `--video`。
- **几何留裕量**：动作间隔按 tick 数取整且离边界 ≥2 格，容忍 setInterval 只慢不快（方格缩小 = 安全方向）。
- **断言用 AtLeast / 不变量兜随机扰动**：种子钉死后局面确定，但「种子刷出的后续食物恰在路径上」这类扰动用 `scoreAtLeast` / `foodEatenAtLeast` 兜。
- 编排型 flow 同样 `--dry-run` 只验编译 / 选择器面，时轴行为必须 batch；验收 `--repeat 3`（种子确定，应全绿）。

## 收尾判图配方（结构断言之后的最终裁决）

flow 结束无论 pass/fail/stalled 都会截全页 `smoke-out/<name>/final.png`；失败步另有 `fail-step<N>.png`（dry-run suspect 也是），stalled 有 `stall-step<N>.png`。
用 Read 工具直接看 PNG，与结构断言**合议**：

- **结构断言全过 + 图对** → 出账（pass）。
- **结构对 + 图不对**（布局崩 / 空白 / 明显错位 / 关键区被遮挡 / 文案错）→ 提**视觉 bug**（附报告路径 + 截图）。
- **结构挂** → 按 `step-fail` 诊断包（reason / expected / actual / DOM 摘要 / 请求尾部 / console）判断：
  - `target-not-found`：先看 DOM 摘要里实际渲染了什么；文案变了按新文案改 flow；接口没回看 `requestsTail`/`inFlight`；页面真没渲染 → 功能 bug。
  - `target-ambiguous`：收窄选择器或显式 `index`；若两元素本应唯一 → 可能是功能 bug。
  - `assert-mismatch`：expected vs actual 对照源码 / 接口。
  - `request-missing`：看 `actual.requestsTail` 判断请求是否发出、URL/方法/状态是否符合预期。
  - `page-error`（`retried:1` 仍挂）：页面异常，报 bug 附 console 全文与截图。
  - `selector-suspect`（dry-run）：选择器写错，看 DOM 摘要改 flow。
- 看图是运行后判断，不是像素 diff；排查过程可用 trace（见下），验收看结构 + final/fail 截图。

## dry-run / mock / trace / repeat

- **`--dry-run`（选择器分诊）**：起环境但只找不点。只读 op（`goto/wait/waitGone/assert/screenshot/...`）照常执行；派发 op（`click/move/input/key/selectOption/scroll/evaluate/request/mock`）只做「找目标 + 可见性」，不派发事件 / 不跑 JS / 不注册路由。
  - 每步 detail：`would click: found 1 (visible)` / `would click: found 2 (hidden)` / `skipped (dry-run): mock（不注册路由）` / `pending (loading|cascade): ...` / `would click: 0 matches (suspect) for <target>`。
  - 0 matches 三分判据（按序）：① 有 in-flight 或 `settledQuiet` 内刚有请求完成 → `pending (loading)`；② 更早派发 op 已 0 matches → `pending (cascade)`；③ 网络静默且更早派发全命中 → `suspect`（步骤失败 `reason:'selector-suspect'`，退出 1）。
  - 报告 `mode:'dry-run'`、`pending[]`；`pass` 仅代表「没有 suspect 且只读步骤通过」，不代表功能正确。**依赖前序点击后才出现的只读 wait/assert 会如实挂起**（因为没真点），这是预期语义——整条功能验收要跑 batch；dry-run 专门在写 flow 时秒级抓 class 写错 / 等待态问题。`evaluate.save` 在 dry-run 里置占位 `<dry-run>`。
- **`mock`（错误态 / 空态 / 离线重试）**：`mock` 放在会触发请求的步骤之前；SPA 已在 launch 时加载过初始数据的，要 `goto` 带查询参数触发整页 reload 让首屏请求也被拦截（例：`/app/?mock=1`）。`fulfill` 用 `json` 或 `bodyFile`（相对 cwd，按扩展名推 Content-Type）；`abort` 让 fetch reject；`clear:true`（仍带 `action` 字段）按原 `urlPattern` 卸载该 pattern 的全部 mock 路由。网络捕获仍旁听记录（abort 记 status 0）。
- **`trace`（人的排查面）**：`--trace` 或 flow `trace:true` → `smoke-out/<name>/trace.zip`（路径在报告 `trace` 与 `done.trace`）；用 `npx playwright show-trace smoke-out/<name>/trace.zip` 看逐步快照 / 网络 / console。
- **功能级报告（`bin/feature.cjs`）**：功能 = 多个功能点（每点一条 flow）。先逐 flow 跑冒烟（可带 `--report --video`），再写清单 `<项目>/scripts/flows/<feature>.feature.json`（`{kind:'smoke-feature', name, points:[{file,title,desc}], pending, issues, fixes}`）并跑 `node node_modules/fast-smoke/dist/bin/feature.cjs <feature.json>`（项目根 cwd）→ 产五板块 `smoke-out/<name>.feature.html`（整体效果/验收表格/待确定项/遇到的问题/修复情况；「查看详情」指向各点 .report.html）。
- **数据看板（`bin/dashboard.cjs`）**：`node node_modules/fast-smoke/dist/bin/dashboard.cjs`（项目根 cwd，缺省聚合 cwd 下 `smoke-out/`；`--roots` 换项目根清单、`--out` 换输出目录）→ `dashboard.html` 数据看板（tiles / 运行明细按项目分组 / 耗时 / op 分布 / 最慢步骤 / 未通过与挡板带 envChecks，详情链到各 flow `.report.html`）。跑完冒烟想「看整体盘面」用它，不用再手填 DATA。
- **`--video / --report（交付面）**：`--video` 给场景表挂过程视频（浏览器线适配器支持；缺 ffmpeg 自动降级不录制）；`--report` 自动产 HTML 冒烟报告（标题/介绍/场景表格/步骤明细/待确定点，图可点击放大），随公共核迁移自带，无需各项目单独配；未带 `--report` 结束时 stderr 会提示「未生成 HTML 报告」及补加方式。
- **`--repeat 3`（验收）**：每遍完整重启环境，只比结论（pass / failedStep / exitCode），报告 `repeat:{count,consistent,runs[],steps[{minMs,maxMs}]}`；结论不一致整体 fail。验收 / 交付前再跑（是 3× 时间，不是每次迭代都跑）。
- **`--keep`**：保留进程排查（默认跑完即杀并清临时目录）。

## MCP 服务（fast-smoke MCP，`bin/mcp.cjs`）

工具面：`smoke_list_flows` / `smoke_dry_run` / `smoke_read_report` / `smoke_read_events` / `smoke_run_flow` / `smoke_feature_report`。

- **步骤库可见性**：`smoke_list_flows` 返回 `stepLibraries`（`scripts/steps/*.steps.json` 的步骤名 / 描述 / 参数 / requires）；写 flow 前先调它看有哪些可复用节点；`smoke_run_flow` 自动发现并展开 `use` 步骤，无需传步骤库参数。

- **交付 / 验收必带 `report: true`**：`smoke_run_flow({ flow, report: true })` 才会产 `smoke-out/<flow>.report.html`；漏传不产 HTML，句柄里 `hint` 会提醒（`reportHtmlPath` / `reportHtmlUrl` 为 null）。
- `smoke_run_flow` 同样支持 `video: true`、`stepInterval: 800`（配 `video` 保证录屏细节）、`trace: true`、`repeat: 3`、`requireSteps: true`（测试场景护栏）。
- **用例预期结果（`expected` / `expectedChecks`）**：flow 顶层可写 `expected`（预期结果文本，允许模糊描述）与 `expectedChecks`（只读检查 op：`assert` / `evaluate` / `request`）；steps 后自动执行并计入 pass，详见验收纪律 7。
- `smoke_read_report` 返回 `reportHtml`（同名 `.report.html` 存在时给可打开地址）；为 null 时看 `reportHtmlHint`，需要 HTML 报告就重跑并带 `report: true`（CLI 对应 `--report`）。
- 标准流程：`smoke_run_flow` → `smoke_read_events({ flow, offset })` 轮询到 `hasDone` → `smoke_read_report` 取最终报告与 HTML 地址；功能级用 `smoke_feature_report` 聚合 `.feature.html`。
- 工具描述与 `README.md` 同口径；改 MCP 返回字段 / 工具描述时同步本节。

## 常见环境坑

- Node ≥ 18（建议 22 LTS）；`--video` 需 Playwright 自己的 ffmpeg（按 browsers.json revision 匹配，缺时自动降级不录制）。
- **「按钮点了没反应」**：先强刷页面排除旧资源缓存，再排查；`--dry-run` 显示 `suspect` 说明选择器真没匹配上。
- **SPA 首屏请求要 mock 时**：`goto` 的 URL 加一个查询参数触发整页 reload，否则 launch 时的首屏请求拦不到；同页面 hash `goto` 只是路由切换不重载。
- **`assert` 是即时断言**：刚点击完就 assert 可能跑在渲染前面，用 `wait` 先等元素，或 `waitGone` 等遮罩。
- **`:hover` 展开的菜单**：用 `move` 到触发元素再 `click`，不要直接点隐藏项。
- **Electron 场景**：截图优先走 Electron 原生 `webContents.capturePage()`（CDP `page.screenshot` 在离屏 / 遮挡节流时可能等不到新帧而挂死）；`stalled` 检测看 DOM / 状态变化，不观察 attribute（Playwright 截图会临时改元素 style）。
- `--control-port` 仅 `--live` 用（缺省 39800 起扫，0=随机）；控制通道只接受 `POST /command` + `Host` 本机 + `x-smoke-token` 头，token 进 query 无效。
