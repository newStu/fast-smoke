> smoke-flow skill 按需参考。本文件由单体 SKILL.md 原文拆出（内容逐字保留）；
> 改契约 / 配方时先改这里并同步 SKILL.md 索引行，两份 skill 副本（包源 + 各项目已装）要一起改——包源仓 `npm run skill:sync` 一键同步，不再手工逐项目 `install-skill --force`。

# live 模式配方（卡死诊断 / 现场试探）

## live 模式配方（卡死诊断 / 现场试探）

1. **后台跑**：把 runner 作为后台任务起，stderr 落文件（stdout 是事件流 JSONL，可另落文件或丢弃）：
   `node node_modules/fast-smoke/dist/bin/run.cjs --adapter scripts/smoke-adapter.cjs scripts/flows/<name>.json --live > out/events.jsonl 2> out/stderr.log`
2. **取控制入口**：读 `stderr.log` 的
   `[smoke-run] live control ready: http://127.0.0.1:<port>/command token=<token> header=x-smoke-token`
   （token 只在 stderr；不要放进 URL query，必须 `x-smoke-token` 自定义头；只绑 127.0.0.1 且 Host 需本机）。
3. **盯事件流**：跟踪 `out/events.jsonl` 或 `smoke-out/<需求|tmp>/<flow>/<name>.live.jsonl` 的 `step-start/step-ok/step-fail`；卡住时会自己发 `stalled`（带全量 snapshot）并**就地暂停**。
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

