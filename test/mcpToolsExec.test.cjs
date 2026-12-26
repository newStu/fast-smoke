'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { McpToolError } = require('../dist/src/mcp/protocol.cjs')
const { createReportState } = require('../dist/src/mcp/reportServer.cjs')
const {
  resolveWithinCwd,
  resolveFlowFile,
  flowOutFile,
  isSafeFlowName,
} = require('../dist/src/mcp/paths.cjs')
const {
  defineMcpTools,
  listFlows,
  readReport,
  readEvents,
  waitFlow,
  dryRunFlow,
  startRun,
  aggregateFeature,
  makeRunState,
} = require('../dist/src/mcp/tools.cjs')

const TESTBED_ADAPTER = path.join(__dirname, '..', 'dist', 'src', 'testbed', 'adapter.cjs')

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-mcp-'))
  // Windows 坑（2026-12-26 发版门禁实咬）：真 Edge / run 子进程偶尔还没完全放手 cwd，
  // after 里 rmSync 直接 EBUSY 判 fail 挡死 npm publish；对持锁类错误做短退避重试。
  t.after(() => {
    for (let i = 0; ; i++) {
      try {
        fs.rmSync(dir, { recursive: true, force: true })
        return
      } catch (err) {
        const retriable = err.code === 'EBUSY' || err.code === 'EPERM' || err.code === 'ENOTEMPTY'
        if (!retriable || i >= 9) throw err
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200 * (i + 1))
      }
    }
  })
  return dir
}

function writeFile(root, rel, content) {
  const abs = path.join(root, rel)
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, typeof content === 'string' ? content : JSON.stringify(content, null, 2))
  return abs
}

test('mcp tools：V3 入参校验——params / headers / url / envLabel / reportName / envProfile / envFiles / skipPreflight / storageState', async (t) => {
  const cwd = tempDir(t)
  writeFile(cwd, 'scripts/flows/demo.json', { kind: 'smoke-flow', version: 1, name: 'demo', target: 'testbed', steps: [{ op: 'log', message: 'x' }] })
  writeFile(cwd, 'scripts/smoke-adapter.cjs', 'module.exports = {}')
  writeFile(cwd, '.env.test', 'X=1\n')
  writeFile(cwd, 'env.json', { params: { a: 'b' } })
  const state = makeRunState()
  const rejects = async (args, pattern) => {
    await assert.rejects(() => startRun(args, { cwd }, state), (err) => err instanceof McpToolError && pattern.test(err.message))
  }
  await rejects({ flow: 'demo', params: [] }, /params 需要/)
  await rejects({ flow: 'demo', params: { '1bad': 'x' } }, /合法变量名/)
  await rejects({ flow: 'demo', params: { a: { x: 1 } } }, /字符串 \/ 有限数字 \/ 布尔/)
  await rejects({ flow: 'demo', headers: 'x' }, /headers 需要/)
  await rejects({ flow: 'demo', headers: { 'Bad Name': 'v' } }, /头名非法/)
  await rejects({ flow: 'demo', headers: { 'X-A': '' } }, /非空字符串/)
  await rejects({ flow: 'demo', url: 'ftp://x' }, /http\(s\) 绝对 URL/)
  await rejects({ flow: 'demo', url: 'https://x.example.com', adapter: 'scripts/smoke-adapter.cjs' }, /不能同时给/)
  await rejects({ flow: 'demo', envLabel: '  ' }, /envLabel/)
  await rejects({ flow: 'demo', reportName: '../x' }, /reportName/)
  await rejects({ flow: 'demo', envProfile: '../x.json' }, /envProfile/)
  await rejects({ flow: 'demo', envProfile: 'nope.json' }, /envProfile 文件不存在/)
  await rejects({ flow: 'demo', envFiles: ['../.env'] }, /envFiles/)
  await rejects({ flow: 'demo', envFiles: ['nope.env'] }, /envFiles 文件不存在/)
  await rejects({ flow: 'demo', skipPreflight: 'yes' }, /skipPreflight 需要布尔值/)
  await rejects({ flow: 'demo', storageState: '../s.json' }, /storageState/)
  await rejects({ flow: 'demo', storageState: 'nope.json' }, /storageState 文件不存在/)
  // URL 形态 / storageState env 形态放行（不 spawn 到完成，仅确认参数层通过 → 进入 run 记录后再清理不可行，改用 dry_run 校验参数层）
  assert.equal(state.latestByFlow.size, 0)
  await assert.rejects(() => dryRunFlow({ flow: 'demo', url: 'https://x.example.com', adapter: 'scripts/smoke-adapter.cjs' }, { cwd }), (err) => err instanceof McpToolError && /不能同时给/.test(err.message))
  await assert.rejects(() => dryRunFlow({ flow: 'demo', params: { '1bad': 'x' } }, { cwd }), (err) => err instanceof McpToolError && /合法变量名/.test(err.message))
  await assert.rejects(() => dryRunFlow({ flow: 'demo', timeoutMs: 10 }, { cwd }), (err) => err instanceof McpToolError && /timeoutMs/.test(err.message))
})

test('mcp tools：V3 e2e——run_flow 带 params / headers / envFiles / envLabel / reportName + wait_flow 等到 done 并汇报', async (t) => {
  const cwd = tempDir(t)
  writeFile(cwd, 'scripts/smoke-adapter.cjs', 'module.exports = require(' + JSON.stringify(TESTBED_ADAPTER) + ')\n')
  writeFile(cwd, '.env.test', 'MCP_TOKEN=mcp-token-abc\n')
  writeFile(cwd, 'scripts/flows/mcp-gap-flow.json', {
    kind: 'smoke-flow', version: 1, name: 'mcp-gap-flow', target: 'testbed',
    steps: [
      { op: 'goto', path: '/fixture.html' },
      { op: 'evaluate', js: "async () => { const r = await fetch('/api/headers'); const j = await r.json(); document.querySelector('#title').textContent = (j.headers['authorization'] || 'none') + '|' + (j.headers['x-smoke-test'] || 'none') }" },
      { op: 'assert', target: '#title', text: 'Bearer mcp-token-abc|mcp-hdr' },
      { op: 'click', target: '#fetch-btn' },
      { op: 'request', urlPattern: '${apiPattern}', status: 200 },
      { op: 'screenshot', name: '${shotName}' },
    ],
  })
  const state = makeRunState()
  const handle = await startRun({
    flow: 'mcp-gap-flow',
    params: { apiPattern: '/api/echo', shotName: 'mcp-param-shot' },
    headers: { Authorization: 'Bearer env:MCP_TOKEN', 'X-Smoke-Test': 'mcp-hdr' },
    envFiles: ['.env.test'],
    envLabel: 'mcp-env',
    reportName: 'mcp-run-named',
    report: true,
  }, { cwd }, state)
  assert.equal(handle.reportBase, 'mcp-run-named')
  assert.equal(handle.reportName, 'mcp-run-named')
  assert.equal(handle.envLabel, 'mcp-env')
  assert.equal(handle.reportPath, 'smoke-out/tmp/mcp-gap-flow/mcp-run-named.json')
  assert.equal(handle.eventsPath, 'smoke-out/tmp/mcp-gap-flow/mcp-run-named.live.jsonl')
  assert.equal(handle.reportHtmlPath, 'smoke-out/tmp/mcp-gap-flow/mcp-run-named.report.html')
  assert.match(handle.command, /--param apiPattern=\/api\/echo/)
  assert.match(handle.command, /--env-label mcp-env/)
  assert.match(handle.command, /--report-name mcp-run-named/)
  assert.match(handle.command, /--env-file \.env\.test/)
  // V3 优化：命令回显里 --header 值打码（不出现明文 / env: 引用原值）
  assert.ok(handle.command.includes('Authorization: ***'), 'command 应打码 header 值: ' + handle.command)
  assert.equal(handle.command.includes('mcp-token-abc'), false)
  assert.equal(handle.command.includes('env:MCP_TOKEN'), false)

  const waited = await waitFlow({ flow: 'mcp-gap-flow', timeoutMs: 30000, pollIntervalMs: 100 }, { cwd }, state)
  assert.equal(waited.hasDone, true)
  assert.equal(waited.timedOut, false)
  assert.equal(waited.done.type, 'done')
  assert.equal(waited.done.pass, true)
  assert.equal(waited.report.pass, true)
  assert.equal(waited.report.env, false)
  assert.equal(waited.report.failedStep, null)
  assert.equal(waited.report.reportPath, 'smoke-out/tmp/mcp-gap-flow/mcp-run-named.json')
  assert.equal(waited.report.reportHtml.path, 'smoke-out/tmp/mcp-gap-flow/mcp-run-named.report.html')
  assert.equal(waited.report.reportHtmlHint, null)
  assert.ok(Array.isArray(waited.events) && waited.events.some((e) => e.type === 'step-start'))
  assert.ok(fs.existsSync(path.join(cwd, 'smoke-out', 'tmp', 'mcp-gap-flow', 'mcp-param-shot.png')), 'params 注入的 screenshot.name 应落盘')

  const reportRaw = fs.readFileSync(path.join(cwd, 'smoke-out', 'tmp', 'mcp-gap-flow', 'mcp-run-named.json'), 'utf8')
  const report = JSON.parse(reportRaw)
  assert.equal(report.reportName, 'mcp-run-named')
  assert.equal(report.envLabel, 'mcp-env')
  assert.deepEqual(report.extraHeaders, [
    { name: 'Authorization', value: '***' },
    { name: 'X-Smoke-Test', value: '***' },
  ])
  for (const secret of ['mcp-token-abc', 'mcp-hdr']) {
    assert.equal(reportRaw.includes(secret), false, '报告不得出现明文 ' + secret)
  }
  const liveRaw = fs.readFileSync(path.join(cwd, 'smoke-out', 'tmp', 'mcp-gap-flow', 'mcp-run-named.live.jsonl'), 'utf8')
  assert.equal(liveRaw.includes('mcp-token-abc'), false)

  // reportName 改基名后，按 flow 名读事件流 / 报告仍能通过 tracked run 回查
  const eventsByFlow = readEvents({ flow: 'mcp-gap-flow' }, { cwd }, state)
  assert.equal(eventsByFlow.path, 'smoke-out/tmp/mcp-gap-flow/mcp-run-named.live.jsonl')
  assert.equal(eventsByFlow.hasDone, true)
  const reportByFlow = await readReport({ flow: 'mcp-gap-flow' }, { cwd }, state)
  assert.equal(reportByFlow.path, 'smoke-out/tmp/mcp-gap-flow/mcp-run-named.json')
  assert.equal(reportByFlow.report.pass, true)
})

test('mcp tools：smoke_wait_flow 超时返回 timedOut + nextOffset，可续等；无 tracked run 时读已有事件流', async (t) => {
  const cwd = tempDir(t)
  writeFile(cwd, 'scripts/smoke-adapter.cjs', 'module.exports = require(' + JSON.stringify(TESTBED_ADAPTER) + ')\n')
  writeFile(cwd, 'scripts/flows/slow-wait.json', {
    kind: 'smoke-flow', version: 1, name: 'slow-wait', target: 'testbed',
    // sleep 2000ms 与首个 waitFlow timeout 1000ms 拉开距离（全量并发负载下 1200ms 曾出现 timedOut=false 假失败；V1 stalled-batch 同款稳定化）
    steps: [{ op: 'goto', path: '/fixture.html?quiet=1' }, { op: 'sleep', ms: 2000 }],
  })
  const state = makeRunState()
  await startRun({ flow: 'slow-wait' }, { cwd }, state)
  const first = await waitFlow({ flow: 'slow-wait', timeoutMs: 1000, pollIntervalMs: 1000 }, { cwd }, state)
  assert.equal(first.timedOut, true)
  assert.equal(first.hasDone, false)
  assert.match(first.next, /offset=/)
  // 续等上限给足：CI windows 4 核并发跑 10 个测试文件时 Edge 冷启动可达十几秒（本地 ~3s；15000ms 在 CI 上曾超时假失败）
  const second = await waitFlow({ flow: 'slow-wait', offset: first.nextOffset, timeoutMs: 60000, pollIntervalMs: 100 }, { cwd }, state)
  assert.equal(second.hasDone, true)
  assert.equal(second.timedOut, false)
  assert.equal(second.report.pass, true)
  assert.ok(second.nextOffset >= first.nextOffset)

  // 无 tracked run：已有事件流文件也能等（外部 CLI 写入场景；此处保留旧平铺路径，兼验存量兼容）
  const cwd2 = tempDir(t)
  writeFile(cwd2, 'smoke-out/ext-flow.live.jsonl', JSON.stringify({ kind: 'smoke-event', version: 1, flow: 'ext-flow', ts: 1, type: 'started' }) + '\n' + JSON.stringify({ kind: 'smoke-event', version: 1, flow: 'ext-flow', ts: 2, type: 'done', pass: false, env: false, failedStep: 0, durationMs: 5 }) + '\n')
  writeFile(cwd2, 'smoke-out/ext-flow.json', { kind: 'smoke-report', version: 1, pass: false, env: false, failedStep: 0, durationMs: 5 })
  const ext = await waitFlow({ flow: 'ext-flow', pollIntervalMs: 50 }, { cwd: cwd2 }, makeRunState())
  assert.equal(ext.hasDone, true)
  assert.equal(ext.done.pass, false)
  assert.equal(ext.events.length, 2)
  assert.equal(ext.report.pass, false)
  assert.equal(ext.report.failedStep, 0)
  assert.equal(ext.report.reportPath, 'smoke-out/ext-flow.json')
  await assert.rejects(() => waitFlow({ flow: 'nope' }, { cwd: cwd2 }, makeRunState()), (err) => err instanceof McpToolError && /事件流不存在/.test(err.message))
})

test('mcp tools：smoke_wait_flow 异常退出提前返回带 logTail；参数校验', async (t) => {
  const cwd = tempDir(t)
  writeFile(cwd, 'scripts/smoke-adapter.cjs', 'module.exports = require(' + JSON.stringify(TESTBED_ADAPTER) + ')\n')
  writeFile(cwd, 'scripts/flows/wait-bad.json', { kind: 'smoke-flow', version: 1, name: 'wait-bad', target: 'testbed', steps: [{ op: 'not-an-op' }] })
  const state = makeRunState()
  await startRun({ flow: 'wait-bad' }, { cwd }, state)
  const t0 = Date.now()
  const res = await waitFlow({ flow: 'wait-bad', timeoutMs: 15000, pollIntervalMs: 50 }, { cwd }, state)
  assert.equal(res.timedOut, false)
  assert.equal(res.hasDone, false)
  assert.equal(res.run.alive, false)
  assert.equal(res.run.exitCode, 1)
  assert.match(res.run.logTail, /flow 校验失败/)
  assert.ok(Date.now() - t0 < 10000, '异常退出应提前返回，不等满超时')
  assert.equal(res.report, undefined)

  const rejects = (args, pattern) => assert.rejects(() => waitFlow(args, { cwd }, state), (err) => err instanceof McpToolError && pattern.test(err.message))
  await rejects({}, /需要 flow/)
  await rejects({ flow: 'x', path: 'smoke-out/x.live.jsonl' }, /只能给一个/)
  await rejects({ flow: 'wait-bad', offset: -1 }, /offset/)
  await rejects({ flow: 'wait-bad', timeoutMs: 500 }, /timeoutMs/)
  await rejects({ flow: 'wait-bad', timeoutMs: 999999 }, /timeoutMs/)
  await rejects({ flow: 'wait-bad', pollIntervalMs: 10 }, /pollIntervalMs/)
  await rejects({ flow: 'wait-bad', pollIntervalMs: 9999 }, /pollIntervalMs/)
})

test('mcp tools：smoke_dry_run 带 params / headers / envLabel 走 CLI 新入参（inline ${var} 插值生效）', async (t) => {
  const cwd = tempDir(t)
  writeFile(cwd, 'scripts/smoke-adapter.cjs', 'module.exports = require(' + JSON.stringify(TESTBED_ADAPTER) + ')\n')
  writeFile(cwd, 'scripts/flows/dry-param.json', {
    kind: 'smoke-flow', version: 1, name: 'dry-param', target: 'testbed',
    steps: [
      { op: 'goto', path: '/fixture.html?quiet=1&case=${caseId}' },
      { op: 'wait', target: '#title' },
      { op: 'screenshot', name: '${shot}' },
    ],
  })
  const res = await dryRunFlow({ flow: 'dry-param', params: { caseId: 'c1', shot: 'dry-param-shot' }, headers: { 'X-Smoke-Test': 'dry-hdr' }, envLabel: 'dry-env' }, { cwd })
  assert.equal(res.exitCode, 0)
  assert.equal(res.report.mode, 'dry-run')
  assert.equal(res.report.pass, true)
  assert.equal(res.report.envLabel, 'dry-env')
  assert.deepEqual(res.report.extraHeaders, [{ name: 'X-Smoke-Test', value: '***' }])
})


test('mcp tools：smoke_wait_flow 事件超上限被截断时仍从事件流尾部取回 done 摘要', async (t) => {
  const cwd = tempDir(t)
  const many = []
  for (let i = 0; i < 5000; i += 1) {
    many.push(JSON.stringify({ kind: 'smoke-event', version: 1, flow: 'many-events', ts: i, type: 'step-start', stepIndex: i, totalSteps: 5001, op: 'log', phase: 'steps' }))
  }
  many.push(JSON.stringify({ kind: 'smoke-event', version: 1, flow: 'many-events', ts: 9999, type: 'done', pass: true, env: false, failedStep: null, durationMs: 12 }))
  writeFile(cwd, 'smoke-out/tmp/many-events/many-events.live.jsonl', many.join('\n') + '\n')
  writeFile(cwd, 'smoke-out/tmp/many-events/many-events.json', { kind: 'smoke-report', version: 1, pass: true, env: false, failedStep: null, durationMs: 12 })
  const res = await waitFlow({ flow: 'many-events', pollIntervalMs: 50 }, { cwd }, makeRunState())
  assert.equal(res.hasDone, true)
  assert.equal(res.events.length, 5000)
  assert.equal(res.done.type, 'done')
  assert.equal(res.done.pass, true, 'done 摘要应来自尾部兜底读取，而非空占位')
  assert.equal(res.report.pass, true)
})

test('mcp tools：不同 flow 可同时后台跑（各自句柄与产物互不干扰），同一 flow 并发被拒', async (t) => {
  const cwd = tempDir(t)
  writeFile(cwd, 'scripts/smoke-adapter.cjs', 'module.exports = require(' + JSON.stringify(TESTBED_ADAPTER) + ')\n')
  writeFile(cwd, 'scripts/flows/par-a.json', {
    kind: 'smoke-flow', version: 1, name: 'par-a', target: 'testbed',
    steps: [{ op: 'goto', path: '/fixture.html?quiet=1' }, { op: 'sleep', ms: 700 }],
  })
  writeFile(cwd, 'scripts/flows/par-b.json', {
    kind: 'smoke-flow', version: 1, name: 'par-b', target: 'testbed',
    steps: [{ op: 'goto', path: '/fixture.html?quiet=1' }, { op: 'sleep', ms: 700 }],
  })
  const state = makeRunState()
  const handleA = await startRun({ flow: 'par-a' }, { cwd }, state)
  const handleB = await startRun({ flow: 'par-b' }, { cwd }, state)
  assert.notEqual(handleA.runId, handleB.runId)
  assert.equal(handleA.eventsPath, 'smoke-out/tmp/par-a/par-a.live.jsonl')
  assert.equal(handleB.eventsPath, 'smoke-out/tmp/par-b/par-b.live.jsonl')
  assert.equal(state.latestByFlow.get('par-a').alive, true, 'A 在 B 启动时仍应存活（真并行）')
  assert.equal(state.latestByFlow.get('par-b').alive, true)
  // 同一 flow 并发被拒
  await assert.rejects(
    () => startRun({ flow: 'par-a' }, { cwd }, state),
    (err) => err instanceof McpToolError && /已有后台 run 在跑/.test(err.message),
  )
  const [resA, resB] = await Promise.all([
    waitFlow({ flow: 'par-a', timeoutMs: 30000, pollIntervalMs: 100 }, { cwd }, state),
    waitFlow({ flow: 'par-b', timeoutMs: 30000, pollIntervalMs: 100 }, { cwd }, state),
  ])
  assert.equal(resA.hasDone, true)
  assert.equal(resB.hasDone, true)
  assert.equal(resA.report.pass, true)
  assert.equal(resB.report.pass, true)
  assert.equal(resA.report.reportPath, 'smoke-out/tmp/par-a/par-a.json')
  assert.equal(resB.report.reportPath, 'smoke-out/tmp/par-b/par-b.json')
  assert.ok(fs.existsSync(path.join(cwd, 'smoke-out', 'tmp', 'par-a', 'par-a.json')))
  assert.ok(fs.existsSync(path.join(cwd, 'smoke-out', 'tmp', 'par-b', 'par-b.json')))
})
