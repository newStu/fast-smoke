> smoke-flow skill 按需参考。本文件由单体 SKILL.md 原文拆出（内容逐字保留）；
> 改契约 / 配方时先改这里并同步 SKILL.md 索引行，两份 skill 副本（包源 + 各项目已装）要一起改——包源仓 `npm run skill:sync` 一键同步，不再手工逐项目 `install-skill --force`。

# 步骤库（开发给测试的独立步骤库，use 组合）

## 步骤库（开发给测试的独立步骤库，use 组合）

开发给一份 `*.steps.json`（`{ kind:'smoke-steps', version:1, steps:{ 名字:{ description?, requires?, params?, checks?, steps:[op...] } } }`），flow 只写 `{ "use": "步骤名" }` 组合；`upload` op 走 Playwright 原生 filechooser（点 target → 选文件）。

- 看可选步骤：`run.cjs --list-steps`（自动发现 `scripts/steps/*.steps.json`；别的路径用 `--steps <steps.json> --list-steps`），列出名称 / 参数默认 / requires / 说明。
- **自动发现与隔离**：flow 用到 `{"use":"步骤名"}` 时 run.cjs 自动加载 `scripts/steps/*.steps.json`（按文件名排序合并；显式 `--steps` 优先且只加载指定库；找不到才报错）；MCP `smoke_run_flow` / `smoke_dry_run` 支持 `steps: ["scripts/steps/<feature>.steps.json"]` 显式选库；`smoke_list_flows` 返回 `stepLibraries`（各库可用步骤名 / 说明 / 参数 / requires）。
- **防混库约定**：每个项目只用自己的 `scripts/steps/`（不跨项目共享）；同项目一功能一文件 `scripts/steps/<feature>.steps.json`，步骤名带 `<feature>-` 或 `<feature>.` 前缀；跨文件同名步骤会被校验拒绝（报「重复定义」）不会静默覆盖；测试跑指定功能时用 `--steps` / MCP `steps` 只加载该功能库。
- 参数默认全自动：use 条目字段 > `--param k=v` > `SMOKE_PARAM_<NAME>` > 步骤库默认值 > 自动变量；表单值在 use 条目上写（`{ "use":"pick-file", "file":"test.md" }`）。
- **参数覆盖字段（R11）**：所有字符串字段都可写 `${参数名}`（含 `urlPattern` / `bodyFile` / `method`）；**整项占位**（字段值恰好一个 `${参数名}`）可切换类型化字段——展开后按值内容自动转型（数字样→数字、`true`/`false`→布尔），同一节点切换 mock 文件 / 请求模式 / 状态码（`status: "${statusCode}"`）；部分插值（`前缀-${x}`）恒为字符串。缺参数报错列出 use 条目 / `--param` / 环境变量三种提供方式；展开后非法值校验期报类型错。
- **节点内声明校验（R11）**：步骤定义可带 `checks: [...]`（只读检查 op：`assert` / `evaluate` / `request` / `order` / `forbid` / `paramDep`，可带 `label` / `message`，可写 `${参数}`）；use 展开时按出现顺序追加进 flow 的 `expectedChecks`，全部通过才 pass。同一节点的动作与校验一起复用，不用每个 flow 重抄断言。
- 自动变量（不用传）：`${pageUrl}`（goto/click 后当前 URL）、`${lastFile}`（upload 后最后一个文件的 basename）。
- `requires`：本步骤前必须先执行的步骤（乱序报错）；步骤库内不允许嵌套 use。
- 写 flow 时优先「选步骤库的步骤」，不要自己复制粘贴里面的选择器/路径。

