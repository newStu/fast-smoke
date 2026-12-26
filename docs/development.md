# 开发与维护（Development）

[简体中文](development.md) · [English](development.en.md)

面向维护者：源码结构、构建链、测试与发布。

## 发布形态（TS → dist）

源码全 TypeScript（`.cts`，43 个模块）是唯一真源，npm 包发**编译产物 `dist/`**：

```
src/ bin/ ──(scripts/build.cjs: 拷资产 + tsc -p tsconfig.build.json)──▶ dist/（.cjs + .d.ts）
```

- `package.json`：`main: dist/src/export.cjs`、`types: types/export.d.ts`、`bin: smoke-run/init/skill → dist/bin/*`、`files: dist/ + skills/ + types/ + scripts/postinstall.cjs + docs/ + LICENSE`。
- `scripts/build.cjs`：清空 `dist/`，把 `bin/`、`src/` 里的非 TS 资产（`.json` / `.html`，即 testbed fixture + flows）逐字节拷贝，`.ts/.cts` 交 `tsc -p tsconfig.build.json`（`module/moduleResolution: node16`、`declaration`、`strict`、`lib: ES2022+DOM`）。
- `scripts/postinstall.cjs`：`dist/bin/install-skill.cjs` 不存在（源码 checkout / CI 首次 `npm ci` 未构建）时静默跳过；发布包 / 已构建仓库照常把 `skills/smoke-flow/SKILL.md` 装到消费项目。
- `types/export.d.ts` 是手写对外类型（随包分发）；编译生成的 `dist/**/*.d.ts` 因内部大量 `any` 尚不精确，暂不作为对外 `types`。
- 包根双位置寻址：`install-skill` / `mcp` / `dashboard` 兼容 `bin/`（源码仓）与 `dist/bin/`（安装后）两种运行位置。
- `bin/init` 生成模板的 require 指向 `fast-smoke/dist/src/…`。

## 命令

```bash
npm run build        # 构建 dist/（pretest 会自动跑）
npm test             # node --test --test-concurrency=10（392+ 项：真 Edge testbed + 协议层 + live + CLI）
npm run typecheck    # tsc -p tsconfig.json（types-test/consumer.ts 类型冒烟）
npm pack --dry-run   # 查看发布包内容
npm run skill:sync   # skill 契约改动后一键同步：build → npm pack → 遍历项目根装本版 tgz（--no-save）+ install-skill --target claude --force 重装已装副本（缺省 = workspace 根 + tools/ 下已装 smoke-flow 副本的兄弟项目，--roots 可覆盖；项目钉子落后只 stderr 提示、不改项目 package.json；项目根安装后校验 node_modules/fast-smoke 的版本与包内 SKILL.md 与包源一致，npm 同版本跳过 / 漂移时卸载重装一次，仍不符记 stale 失败）
```

CI（`.github/workflows/ci.yml`）：windows-latest + Node 22，`npm ci → npm run build → npm run typecheck → npm test`（`SMOKE_RUNNER_CHANNEL=msedge`）。

## 源码结构

| 路径 | 职责 |
| --- | --- |
| `bin/run.cts` | CLI 入口：`--adapter` / `--url` / `--steps` / `--require-steps` / `--param` / `--list-steps` / `--keep` / `--repeat` / `--dry-run` / `--live` / `--control-port` / `--trace` / `--video` / `--step-interval` / `--report` |
| `bin/init.cts` | `smoke-init` 脚手架（适配器样板 / demo / package script / .gitignore / skill） |
| `bin/install-skill.cts` | `smoke-skill` skill 安装器（postinstall 调用；按项目足迹检测落点：`.claude` 完整 skill / AGENTS.md·Cursor·Copilot·Gemini 指针区块 / `--target`·`--skills-dir`·`--print`） |
| `bin/skill-sync.cts` | `npm run skill:sync` 一键同步（build → pack → 各项目根装 tgz + `--force` 重装 skill 副本；根清单 / 钉子解析 / 安装后校验纯函数在 `src/lib/skillSync.cts`） |
| `bin/feature.cts` / `bin/dashboard.cts` | 功能级报告聚合 / 数据看板聚合 CLI |
| `bin/mcp.cts` | MCP stdio server 入口 |
| `src/export.cts` | 程序化出口（公共 API） |
| `src/flowSchema.cts` | flow / op 定义与校验（`OP_DEFS` / `validateFlow` / `validateSingleOp`） |
| `src/engine.cts` + `src/engine/*` | 流程解释器 barrel + 九件：util / eventWriter / dispatch / diagnostics / stallMonitor / dryRunDispatch / executeStep / envReport / runFlow |
| `src/executor.cts` | 执行器抽象面 + `defineAdapter` 契约 |
| `src/executors/playwright.cts` + `src/executors/playwright/*` | Playwright 执行内核装配壳 + 十件：shared（rt 运行时 + frame 作用域）/ selectorEngine（text= 引擎）/ networkState（监听与流量捕获）/ mock（hold / release）/ netAssert（断言 op）/ perfBridge（节流 / perf / transition）/ diagnostics（截图稳定化 / 探查包）/ actions（基础交互）/ control（goto / 假时钟 / init 脚本）/ capabilities（download / 多页签 / drag / 剪贴板 / dialog / stream）；模块间只经 rt 协作 |
| `src/live.cts` | live 控制服务（127.0.0.1 + Host 校验 + `x-smoke-token`） |
| `src/report.cts` | `smoke-report` v1 组装、退出码映射、repeat 汇总、落盘 |
| `src/errors.cts` / `src/constants.cts` | 错误类型与分类 / 阈值单源 |
| `src/remoteAdapter.cts` | 内置远程适配器（`--url` 远程线） |
| `src/mcp/{protocol,paths,shared,args,readTools,execTools,tools,reportServer}.cts` | MCP 协议层 / 路径安全纯函数 / 共用小件与常量 / 公共入参校验与 CLI 组装 / 只读工具 / 执行与等待工具 / 工具目录 barrel / 本机报告页服务（按功能分块） |
| `src/lib/*` | 纯函数：textSelector / targetSelector / network / vars / stepLibrary / dryRun / navigation / ffmpeg / processTree / reportHtml / reportFile / featureHtml / dashboardHtml |
| `src/testbed/` | 自测适配器 + `fixture.html` + 18 份回归 flow |
| `test/*.test.cjs` | node --test 测试（不随 npm 包分发）；真 Edge testbed 回归按主题分四片（`testbed.core/feature/net/report`，吃文件级并行），CLI 型用例走进程内 harness（仅退出码全链路 / 看门狗 / MCP stdio / init CLI 保留真 spawn），远程线等长尾用例单独成文件吃文件级并行；共享 helper 在 `test-support/` |
| `test-support/` | 测试共享代码（node --test 只把 `test/` 下的 js 当测试文件）；`cliHarness.cjs` 同进程直调 bin `main(argv)` 捕获 stdout/stderr 并开 testbed 池（require 后恢复 env，真 spawn 子进程不继承池化；`after()` 统一 dispose）；testbed 分片经 `testbedHelper.cjs` 开浏览器池（`SMOKE_RUNNER_TESTBED_POOL=1` + `after()` 统一回收，池化浏览器的管道会吊住事件循环，进程必须显式 dispose 才退得出） |
| `scripts/build.cjs` / `scripts/postinstall.cjs` / `scripts/mcp-smoke.cjs` | 构建 / postinstall 包装 / MCP 全链验收脚本 |
| `docs/` | 本套文档（中英双语） |

依赖仅 `playwright-core@1.65.1`（钉精确版本）；`typescript` / `@types/node` 为 devDependencies。

## 扩展与维护注意

- **新增 op**：`src/flowSchema.cts`（`OP_DEFS` + `validateOp`）→ `src/executors/playwright/*.cts`（按职责落对应子模块，新 op 组开新文件，方法经 `createPlaywrightExecutor` 装配）→ `src/engine/dispatch.cts`（分发）→ 更新 [契约参考](contracts.md) 的 op 表与测试。
- **改源码后**：`npm test`（pretest 自动 build）→ 同步独立发布仓并 `npm version patch && npm publish`。
- **改 skill 契约 / 配方后**：`npm run skill:sync` 一次同步包源 build 与各项目已装副本（含 `references/`），不再手工逐项目 `install-skill --force`。
- **新增能力必须纳入 skill 场景层，不只是契约字段**：能力进包 ≠ 使用方会写。每落地一项能力（新 op / op 新字段 / 新断言面 / 新顶层字段），除了在 `references/flow-contract.md`（或 `network-assertion.md` 等契约页）加字段行，还要在 `references/recipes.md` 补「**什么场景用、怎么编排**」的配方条目（例：竞态挂起 → hold / release / occurrence 编排、轮询确定性推进 → clock、导航前打桩 → initScripts、乱序覆盖断言 → responseOrder 与 order 怎么选），然后 `npm run skill:sync` 同步已装副本。只改字段表不写场景 = 流程 bug，验收按未完成算。
- **新增文档**：中英两份同步（`docs/xxx.md` + `docs/xxx.en.md`），README 文档表加链接。
- **Windows**：进程树收尾走 `src/lib/processTree.cts`（`taskkill /T /F`）；测试用真 Edge（`msedge`）。
