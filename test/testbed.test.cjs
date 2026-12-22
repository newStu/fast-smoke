'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { runFlow } = require('../dist/src/engine.cjs')
const { validateFlow } = require('../dist/src/flowSchema.cjs')
const testbedAdapter = require('../dist/src/testbed/adapter.cjs')

const FLOWS_DIR = path.join(__dirname, '..', 'dist', 'src', 'testbed', 'flows')

function flowNames() {
  return fs.readdirSync(FLOWS_DIR).filter((file) => file.endsWith('.json')).map((file) => file.slice(0, -5)).sort()
}

function loadFlow(name) {
  return JSON.parse(fs.readFileSync(path.join(FLOWS_DIR, name + '.json'), 'utf8'))
}

function readEvents(livePath) {
  return fs.readFileSync(livePath, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))
}

async function runTestbed(t, flowName, options = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-testbed-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const flow = loadFlow(flowName)
  const result = await runFlow(flow, {
    adapter: testbedAdapter,
    cwd: tmp,
    outDir: path.join(tmp, 'smoke-out'),
    stream: null,
    heartbeatMs: 0,
    retryDelayMs: 5,
    ...options,
  })
  return {
    tmp,
    flow,
    report: result.report,
    exitCode: result.exitCode,
    reportPath: result.reportPath,
    livePath: result.livePath,
    events: readEvents(result.livePath),
  }
}

test('testbed：所有回归 flow 通过 schema 校验，preflight 恒过', async () => {
  const names = flowNames()
  assert.ok(names.length >= 8)
  for (const name of names) {
    const flow = loadFlow(name)
    assert.equal(flow.name, name)
    const result = validateFlow(flow, { adapterName: 'testbed', adapterHasCastLocale: true })
    assert.deepEqual(result, { ok: true, errors: [] }, name + ' 校验失败: ' + JSON.stringify(result.errors))
  }
  const checks = await testbedAdapter.preflight()
  assert.ok(Array.isArray(checks) && checks.length >= 1)
  assert.equal(checks[0].ok, true)
})

test('basic-pass：auto-wait / 可见性过滤 / 宏 / 输入 / 键盘 / 悬停 / 滚动 / 网络 / 变量插值全绿', async (t) => {
  const { tmp, flow, report, exitCode, reportPath, livePath, events } = await runTestbed(t, 'basic-pass')
  assert.equal(exitCode, 0)
  assert.equal(report.pass, true)
  assert.equal(report.env, false)
  assert.equal(report.mode, 'batch')
  assert.equal(report.flow, 'basic-pass')
  assert.equal(report.target, 'testbed')
  assert.equal(report.failedStep, null)
  assert.equal(report.trace, null)
  assert.deepEqual(report.envChecks, [])
  assert.equal(report.steps.length, flow.steps.length)
  for (let i = 0; i < report.steps.length; i += 1) {
    const step = report.steps[i]
    assert.equal(step.index, i)
    assert.equal(step.op, flow.steps[i].op)
    assert.equal(step.ok, true, 'step ' + i + ' (' + step.op + ') 失败: ' + step.detail)
    assert.equal(typeof step.ms, 'number')
    assert.equal(typeof step.detail, 'string')
    assert.equal(step.phase, 'steps')
  }
  // 变量插值：消息里能看到拼好的字符串
  const logs = report.steps.filter((s) => s.op === 'log').map((s) => s.detail)
  const scrollBottom = logs.find((line) => line.startsWith('scrollBottom='))
  assert.ok(scrollBottom, '有 scrollBottom 日志')
  assert.ok(Number(scrollBottom.slice('scrollBottom='.length)) > 0, scrollBottom)
  assert.ok(logs.includes('scrollTopAfter=0'), 'scroll 回顶部后 scrollTop=0')
  assert.ok(logs.includes('saved=延迟按钮'), 'saved 变量插值进 log')
  // 截图：关键步截图 + 终态 final.png
  assert.deepEqual(report.screenshots, [
    'smoke-out/basic-pass/basic-shot.png',
    'smoke-out/basic-pass/final.png',
  ])
  for (const rel of report.screenshots) assert.ok(fs.existsSync(path.join(tmp, rel)), rel + ' 应存在')
  // 报告落盘 + 回读一致
  assert.deepEqual(JSON.parse(fs.readFileSync(reportPath, 'utf8')), report)
  // 网络捕获与 URL query 值打码
  assert.ok(report.network.total >= 2, '至少页面请求 + /api/echo，实际 ' + report.network.total)
  const echo = report.network.requests.find((r) => r.url.includes('/api/echo'))
  assert.ok(echo, '捕获到 /api/echo 请求: ' + JSON.stringify(report.network.requests))
  assert.equal(echo.method, 'GET')
  assert.equal(echo.status, 200)
  assert.equal(echo.count, 1)
  assert.match(echo.url, /\/api\/echo\?token=\*\*\*&q=\*\*\*$/)
  const reportText = JSON.stringify(report)
  assert.equal(reportText.includes('secret-token'), false, '报告不得含 query 原值 token')
  assert.equal(reportText.includes('q=hello'), false, '报告不得含 query 原值 q')
  const fixtureReq = report.network.requests.find((r) => r.url.endsWith('/fixture.html'))
  assert.ok(fixtureReq)
  assert.equal(fixtureReq.status, 200)
  assert.deepEqual(report.consoleErrors, [])

  // 事件流：契约字段 + 步骤上下文
  assert.ok(events.length > 0)
  assert.equal(events[0].type, 'started')
  assert.equal(events[0].kind, 'smoke-event')
  assert.equal(events[0].version, 1)
  assert.equal(events[0].flow, 'basic-pass')
  assert.equal(events[0].mode, 'batch')
  assert.equal(events[0].totalSteps, flow.steps.length)
  const starts = events.filter((e) => e.type === 'step-start')
  const oks = events.filter((e) => e.type === 'step-ok')
  assert.equal(starts.length, flow.steps.length)
  assert.equal(oks.length, flow.steps.length)
  assert.equal(events.filter((e) => e.type === 'step-fail').length, 0)
  for (const [i, e] of starts.entries()) {
    assert.equal(e.stepIndex, i)
    assert.equal(e.totalSteps, flow.steps.length)
    assert.equal(e.op, flow.steps[i].op)
  }
  for (const e of oks) {
    assert.equal(typeof e.ms, 'number')
    assert.equal(typeof e.detail, 'string')
    assert.equal(typeof e.stepIndex, 'number')
  }
  const done = events[events.length - 1]
  assert.equal(done.type, 'done')
  assert.equal(done.pass, true)
  assert.equal(done.env, false)
  assert.equal(done.failedStep, null)
  assert.equal(done.screenshot, 'smoke-out/basic-pass/final.png')
  assert.equal(typeof done.durationMs, 'number')
  assert.equal('stepIndex' in done, false)
  assert.equal('op' in done, false)
  // live jsonl 可回放
  assert.ok(livePath.endsWith('basic-pass.live.jsonl'))
})

test('select-option：selectOption 宏（点击开 → 等浮层 → 按 label 点项）', async (t) => {
  const { report, exitCode } = await runTestbed(t, 'select-option')
  assert.equal(exitCode, 0)
  assert.equal(report.pass, true)
  assert.ok(report.steps.every((s) => s.ok), JSON.stringify(report.steps.filter((s) => !s.ok)))
  assert.equal(report.steps.filter((s) => s.op === 'selectOption').length, 2)
  assert.equal(report.consoleErrors.length, 0)
})

test('console-error：console.error / pageerror 全程自动收集且不打断流程', async (t) => {
  const { report, exitCode, events } = await runTestbed(t, 'console-error')
  assert.equal(exitCode, 0)
  assert.equal(report.pass, true)
  assert.ok(report.consoleErrors.length >= 2, JSON.stringify(report.consoleErrors))
  const consoleItem = report.consoleErrors.find((item) => item.type === 'console' && item.text.includes('fixture-console-error'))
  assert.ok(consoleItem, JSON.stringify(report.consoleErrors))
  assert.match(consoleItem.text, /fixture-console-error/)
  const pageErr = report.consoleErrors.find((item) => item.type === 'pageerror')
  assert.ok(pageErr)
  assert.match(pageErr.text, /fixture-page-error/)
  const eventChannels = events.filter((e) => e.type === 'console-error').map((e) => e.channel)
  assert.ok(eventChannels.includes('console'))
  assert.ok(eventChannels.includes('pageerror'))
  for (const e of events.filter((ev) => ev.type === 'console-error')) {
    assert.equal('stepIndex' in e, false)
    assert.equal('totalSteps' in e, false)
    assert.equal('op' in e, false)
  }
  assert.equal(events[events.length - 1].pass, true)
})

test('fail-ambiguous：多匹配 strict 冲突报 target-ambiguous 并截图', async (t) => {
  const { tmp, report, exitCode, events } = await runTestbed(t, 'fail-ambiguous')
  assert.equal(exitCode, 1)
  assert.equal(report.pass, false)
  assert.equal(report.env, false)
  assert.equal(report.failedStep, 1)
  assert.equal(report.steps.length, 2)
  const failed = report.steps[1]
  assert.equal(failed.ok, false)
  assert.equal(failed.reason, 'target-ambiguous')
  assert.match(failed.detail, /strict mode violation/i)
  assert.ok(failed.snapshot)
  assert.equal(failed.snapshot.step, 1)
  assert.equal(failed.snapshot.screenshot, 'smoke-out/fail-ambiguous/fail-step1.png')
  assert.deepEqual(report.screenshots, [
    'smoke-out/fail-ambiguous/fail-step1.png',
    'smoke-out/fail-ambiguous/final.png',
  ])
  for (const rel of report.screenshots) assert.ok(fs.existsSync(path.join(tmp, rel)), rel)
  const failEvent = events.find((e) => e.type === 'step-fail')
  assert.ok(failEvent)
  assert.equal(failEvent.stepIndex, 1)
  assert.equal(failEvent.totalSteps, 2)
  assert.equal(failEvent.op, 'click')
  assert.equal(failEvent.reason, 'target-ambiguous')
  assert.equal(failEvent.target, 'text=重复按钮')
  assert.ok(failEvent.snapshot)
  const done = events[events.length - 1]
  assert.equal(done.type, 'done')
  assert.equal(done.pass, false)
  assert.equal(done.failedStep, 1)
})

test('fail-not-found：等待超时 → target-not-found + 诊断包（DOM 摘要 / readyState / 请求尾部）', async (t) => {
  const { tmp, report, exitCode, events } = await runTestbed(t, 'fail-not-found')
  assert.equal(exitCode, 1)
  assert.equal(report.pass, false)
  assert.equal(report.failedStep, 1)
  const failed = report.steps[1]
  assert.equal(failed.reason, 'target-not-found')
  assert.match(failed.detail, /等待超时/)
  const snap = failed.snapshot
  assert.ok(snap)
  assert.equal(snap.step, 1)
  assert.equal(snap.readyState, 'complete')
  assert.ok(snap.url && snap.url.endsWith('/fixture.html'))
  assert.equal(typeof snap.visibleCount, 'number')
  assert.ok(snap.visibleCount > 0)
  assert.ok(Array.isArray(snap.visibleSummary))
  assert.ok(snap.visibleSummary.length > 0)
  assert.ok(snap.visibleSummary.some((line) => line.includes('button') || line.includes('"Testbed Fixture"')))
  assert.ok(Array.isArray(snap.requestsTail))
  assert.ok(snap.requestsTail.length >= 1)
  for (const req of snap.requestsTail) {
    assert.equal(typeof req.url, 'string')
    assert.equal(typeof req.method, 'string')
    assert.equal(typeof req.ts, 'number')
  }
  assert.equal(snap.inFlight, false)
  assert.ok(Array.isArray(snap.consoleErrors))
  assert.equal(snap.screenshot, 'smoke-out/fail-not-found/fail-step1.png')
  assert.ok(fs.existsSync(path.join(tmp, snap.screenshot)))
  assert.ok(fs.existsSync(path.join(tmp, 'smoke-out/fail-not-found/final.png')))
  const failEvent = events.find((e) => e.type === 'step-fail')
  assert.equal(failEvent.reason, 'target-not-found')
  assert.ok(failEvent.snapshot)
  assert.equal(failEvent.snapshot.readyState, 'complete')
})

test('fail-assert：断言不符 → assert-mismatch，expected / actual 进报告与事件', async (t) => {
  const { report, exitCode, events } = await runTestbed(t, 'fail-assert')
  assert.equal(exitCode, 1)
  assert.equal(report.pass, false)
  assert.equal(report.failedStep, 1)
  const failed = report.steps[1]
  assert.equal(failed.reason, 'assert-mismatch')
  assert.equal(failed.expected, '期望文本')
  assert.equal(failed.actual, '实际文本')
  assert.match(failed.detail, /期望文本/)
  assert.match(failed.detail, /实际文本/)
  const failEvent = events.find((e) => e.type === 'step-fail')
  assert.equal(failEvent.reason, 'assert-mismatch')
  assert.equal(failEvent.expected, '期望文本')
  assert.equal(failEvent.actual, '实际文本')
  assert.equal(failEvent.op, 'assert')
})

test('fail-request：请求断言超时 → request-missing，已捕获请求尾部进 actual', async (t) => {
  const { report, exitCode, events } = await runTestbed(t, 'fail-request')
  assert.equal(exitCode, 1)
  assert.equal(report.pass, false)
  assert.equal(report.failedStep, 1)
  const failed = report.steps[1]
  assert.equal(failed.reason, 'request-missing')
  assert.match(failed.detail, /\/api\/never/)
  assert.equal(failed.expected.urlPattern, '/api/never')
  assert.equal(failed.expected.atLeast, 1)
  assert.equal(failed.actual.matched, 0)
  assert.ok(Array.isArray(failed.actual.requestsTail))
  assert.ok(failed.actual.requestsTail.length >= 1, '已有页面请求应出现在 requestsTail')
  const failEvent = events.find((e) => e.type === 'step-fail')
  assert.equal(failEvent.reason, 'request-missing')
  assert.equal(failEvent.expected.urlPattern, '/api/never')
  assert.equal(failEvent.actual.matched, 0)
})

test('fail-page-error：evaluate 运行时抛错 → page-error 重试 1 次后失败，retried=1', async (t) => {
  const { report, exitCode, events } = await runTestbed(t, 'fail-page-error', { retryDelayMs: 5 })
  assert.equal(exitCode, 1)
  assert.equal(report.pass, false)
  assert.equal(report.failedStep, 1)
  const failed = report.steps[1]
  assert.equal(failed.reason, 'page-error')
  assert.equal(failed.retried, 1)
  assert.match(failed.detail, /eval-boom/)
  assert.ok(failed.snapshot)
  const failEvent = events.find((e) => e.type === 'step-fail')
  assert.equal(failEvent.reason, 'page-error')
  assert.equal(failEvent.retried, 1)
  assert.equal(failEvent.op, 'evaluate')
})

test('setup-fail：setup 失败直接判环境问题（env:true / exit 2），steps 不执行', async (t) => {
  const { tmp, report, exitCode, events } = await runTestbed(t, 'setup-fail')
  assert.equal(exitCode, 2)
  assert.equal(report.pass, false)
  assert.equal(report.env, true)
  assert.equal(report.failedStep, 0)
  assert.equal(report.steps.length, 1)
  assert.equal(report.steps[0].phase, 'setup')
  assert.equal(report.steps[0].reason, 'target-not-found')
  assert.ok(fs.existsSync(path.join(tmp, 'smoke-out/setup-fail/final.png')))
  const done = events.find((e) => e.type === 'done')
  assert.equal(done.env, true)
  assert.equal(done.pass, false)
})

test('mock-fulfill：fulfill 伪造响应 → clear 恢复真实响应（网络记录仍分层捕获）', async (t) => {
  const { report, exitCode } = await runTestbed(t, 'mock-fulfill')
  assert.equal(exitCode, 0, JSON.stringify(report.steps.filter((s) => !s.ok)))
  assert.equal(report.pass, true)
  assert.equal(report.steps.find((s) => s.op === 'mock').detail, 'mock fulfill /api/mock-target 200')
  const mocked = report.network.requests.find((r) => r.url.includes('/api/mock-target'))
  assert.ok(mocked, 'mock 请求仍进网络捕获清单: ' + JSON.stringify(report.network.requests))
  assert.equal(mocked.status, 200)
  assert.equal(mocked.count, 2)
})

test('mock-abort：abort 拦截 → 页面 fetch 失败走错误态', async (t) => {
  const { report, exitCode } = await runTestbed(t, 'mock-abort')
  assert.equal(exitCode, 0, JSON.stringify(report.steps.filter((s) => !s.ok)))
  assert.equal(report.pass, true)
  assert.equal(report.steps.find((s) => s.op === 'mock').detail, 'mock abort /api/mock-target')
  const failedReq = report.network.requests.find((r) => r.url.includes('/api/mock-target'))
  assert.ok(failedReq, '失败请求也记录: ' + JSON.stringify(report.network.requests))
  assert.equal(failedReq.status, 0)
})

test('mock bodyFile：按 cwd 读文件伪造 JSON 响应（Content-Type 由扩展名推导）', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-mock-body-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  fs.writeFileSync(path.join(tmp, 'mock-body.json'), JSON.stringify({ title: '文件标题' }))
  const flow = {
    kind: 'smoke-flow',
    version: 1,
    name: 'mock-bodyfile',
    target: 'testbed',
    steps: [
      { op: 'goto', path: '/fixture.html' },
      { op: 'wait', target: '#mock-btn', timeout: 2000 },
      { op: 'mock', urlPattern: '/api/mock-target', action: 'fulfill', bodyFile: 'mock-body.json' },
      { op: 'click', target: 'text=加载伪数据' },
      { op: 'wait', target: 'text=data:文件标题', timeout: 2000 },
      { op: 'assert', target: '#mock-result', text: 'data:文件标题' },
    ],
  }
  const result = await runFlow(flow, {
    adapter: testbedAdapter,
    cwd: tmp,
    outDir: path.join(tmp, 'smoke-out'),
    stream: null,
    heartbeatMs: 0,
    retryDelayMs: 5,
  })
  assert.equal(result.exitCode, 0, JSON.stringify(result.report.steps.filter((s) => !s.ok)))
  assert.equal(result.report.pass, true)
})

test('locale 锁：flow.locale 经 adapter.castLocale 在 steps 前生效（reload 后读新语言）', async (t) => {
  const { report, exitCode } = await runTestbed(t, 'locale')
  assert.equal(exitCode, 0, JSON.stringify(report.steps.filter((s) => !s.ok)))
  assert.equal(report.pass, true)
  const assertStep = report.steps.find((s) => s.op === 'assert')
  assert.equal(assertStep.ok, true)
})

test('trace：flow.trace 产 smoke-out/<name>/trace.zip，路径写进报告与 done 事件', async (t) => {
  const { tmp, report, exitCode, events } = await runTestbed(t, 'trace')
  assert.equal(exitCode, 0, JSON.stringify(report.steps.filter((s) => !s.ok)))
  assert.equal(report.trace, 'smoke-out/trace/trace.zip')
  const zip = path.join(tmp, report.trace)
  assert.ok(fs.existsSync(zip), 'trace.zip 应存在')
  assert.ok(fs.statSync(zip).size > 0)
  const done = events.find((e) => e.type === 'done')
  assert.equal(done.trace, 'smoke-out/trace/trace.zip')
})

test('stalled-batch：batch 模式下长时间无进展发 stalled 事件并记入报告，不打断流程', async (t) => {
  const { report, exitCode, events } = await runTestbed(t, 'stalled-batch')
  assert.equal(exitCode, 0, JSON.stringify(report.steps.filter((s) => !s.ok)))
  assert.equal(report.pass, true)
  assert.ok(Array.isArray(report.stalled) && report.stalled.length >= 1, JSON.stringify(report.stalled))
  const stall = report.stalled[0]
  assert.equal(stall.op, 'sleep')
  assert.equal(stall.stepIndex, 1)
  assert.ok(stall.snapshot && typeof stall.snapshot.url === 'string')
  assert.ok(stall.snapshot.visibleSummary.length > 0)
  assert.ok(stall.snapshot.screenshot.startsWith('smoke-out/stalled-batch/stall-step'))
  assert.equal(report.steps[1].stalled, true)
  const stallEvent = events.find((e) => e.type === 'stalled')
  assert.ok(stallEvent)
  assert.equal(stallEvent.stepIndex, 1)
  assert.equal(stallEvent.op, 'sleep')
  assert.ok(stallEvent.snapshot && stallEvent.snapshot.step === 1)
})

test('dry-run：found visible + pending (loading)，只找不点、只读 op 照常、pass 仅代表选择器校验通过', async (t) => {
  const { tmp, report, exitCode, events } = await runTestbed(t, 'dry-run-loading', { mode: 'dry-run' })
  assert.equal(exitCode, 0, JSON.stringify(report.steps.filter((s) => !s.ok)))
  assert.equal(report.mode, 'dry-run')
  assert.equal(report.pass, true)
  assert.equal(report.steps[1].detail, 'would click: found 1 (visible)')
  assert.equal(report.steps[1].dryRun.classification, 'found')
  assert.match(report.steps[2].detail, /pending \(loading\): click 0 matches for #no-such-target/)
  assert.equal(report.steps[2].dryRun.classification, 'pending')
  assert.equal(report.pending.length, 1)
  assert.equal(report.pending[0].index, 2)
  assert.equal(report.pending[0].classification, 'loading')
  // 只读 screenshot 照常执行
  assert.ok(report.screenshots.includes('smoke-out/dry-run-loading/dry-run-shot.png'))
  assert.ok(fs.existsSync(path.join(tmp, 'smoke-out/dry-run-loading/dry-run-shot.png')))
  assert.equal(events[0].mode, 'dry-run')
})

test('dry-run 三分判据②：cascade（前序派发已 0 matches，网络静默后仍 pending 不判 suspect）', async (t) => {
  const { report, exitCode } = await runTestbed(t, 'dry-run-cascade', { mode: 'dry-run' })
  assert.equal(exitCode, 0, JSON.stringify(report.steps.filter((s) => !s.ok)))
  assert.equal(report.pass, true)
  assert.deepEqual(report.pending.map((p) => p.classification), ['loading', 'cascade'])
  assert.match(report.steps[1].detail, /pending \(loading\)/)
  assert.match(report.steps[3].detail, /pending \(cascade\)/)
})

test('dry-run 三分判据③：网络静默且更早派发全命中 → 0 matches (suspect) 判失败', async (t) => {
  const { report, exitCode, events } = await runTestbed(t, 'dry-run-suspect', { mode: 'dry-run' })
  assert.equal(exitCode, 1)
  assert.equal(report.pass, false)
  assert.equal(report.mode, 'dry-run')
  assert.equal(report.failedStep, 2)
  assert.equal(report.steps[2].reason, 'selector-suspect')
  assert.match(report.steps[2].detail, /0 matches \(suspect\) for #missing-suspect/)
  assert.equal(report.steps[2].dryRun.classification, 'suspect')
  assert.deepEqual(report.pending, [])
  const failEvent = events.find((e) => e.type === 'step-fail')
  assert.equal(failEvent.reason, 'selector-suspect')
})

test('dry-run：mock / evaluate / request 等无目标派发 op 整条跳过、不注册路由', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-dryrun-skip-'))
  try {
    const flow = {
      kind: 'smoke-flow',
      version: 1,
      name: 'dry-run-skip',
      target: 'testbed',
      steps: [
        { op: 'goto', path: '/fixture.html' },
        { op: 'mock', urlPattern: '/api/mock-target', action: 'fulfill', json: { title: 'x' } },
        { op: 'evaluate', js: '() => 1', save: 'dryVal' },
        { op: 'log', message: 'dryVal=${dryVal}' },
        { op: 'request', urlPattern: '/api/echo', status: 200, timeout: 100 },
        { op: 'key', key: 'Escape' },
        { op: 'screenshot', name: 'skip-shot' },
      ],
    }
    const result = await runFlow(flow, {
      adapter: testbedAdapter,
      cwd: tmp,
      outDir: path.join(tmp, 'smoke-out'),
      stream: null,
      heartbeatMs: 0,
      retryDelayMs: 5,
      mode: 'dry-run',
    })
    assert.equal(result.exitCode, 0, JSON.stringify(result.report.steps.filter((s) => !s.ok)))
    assert.equal(result.report.pass, true)
    assert.equal(result.report.steps[1].detail, 'skipped (dry-run): mock（不注册路由）')
    assert.match(result.report.steps[2].detail, /skipped \(dry-run\): evaluate/)
    assert.equal(result.report.steps[3].detail, 'dryVal=<dry-run>')
    assert.match(result.report.steps[4].detail, /skipped \(dry-run\): request/)
    assert.match(result.report.steps[5].detail, /skipped \(dry-run\): key/)
    assert.ok(fs.existsSync(path.join(tmp, 'smoke-out', 'dry-run-skip', 'skip-shot.png')))
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('upload：filechooser 原生上传（点触发按钮 → setFiles → change 处理显示文件名）', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-testbed-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  fs.writeFileSync(path.join(tmp, 'upload-a.txt'), 'hello-a')
  fs.writeFileSync(path.join(tmp, 'upload-b.txt'), 'hello-b')
  const flow = {
    kind: 'smoke-flow',
    version: 1,
    name: 'upload-pass',
    target: 'testbed',
    steps: [
      { op: 'goto', path: '/fixture.html' },
      { op: 'upload', target: '#upload-btn', files: ['upload-a.txt', 'upload-b.txt'] },
      { op: 'assert', target: '#upload-result', text: 'uploaded:upload-a.txt,upload-b.txt' },
    ],
  }
  const result = await runFlow(flow, {
    adapter: testbedAdapter,
    cwd: tmp,
    outDir: path.join(tmp, 'smoke-out'),
    stream: null,
    heartbeatMs: 0,
    retryDelayMs: 5,
  })
  assert.equal(result.exitCode, 0, JSON.stringify(result.report.steps.filter((s) => !s.ok)))
  assert.equal(result.report.pass, true)
  const step = result.report.steps[1]
  assert.match(step.detail, /upload 2 file\(s\)/)
})

test('upload：文件不存在判 upload-file-missing（step-fail + 提示路径）', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-testbed-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const flow = {
    kind: 'smoke-flow',
    version: 1,
    name: 'upload-missing',
    target: 'testbed',
    steps: [
      { op: 'goto', path: '/fixture.html' },
      { op: 'upload', target: '#upload-btn', files: ['nope.txt'] },
    ],
  }
  const result = await runFlow(flow, {
    adapter: testbedAdapter,
    cwd: tmp,
    outDir: path.join(tmp, 'smoke-out'),
    stream: null,
    heartbeatMs: 0,
    retryDelayMs: 5,
  })
  assert.equal(result.exitCode, 1)
  const step = result.report.steps[1]
  assert.equal(step.ok, false)
  assert.equal(step.reason, 'upload-file-missing')
  assert.match(step.detail, /nope\.txt/)
})

test('iframe：frame 作用域内 wait / assert / input / click / evaluate / request 过滤 + 显式 main 回主 frame', async (t) => {
  const { tmp, report, exitCode, events } = await runTestbed(t, 'iframe')
  assert.equal(exitCode, 0, 'iframe flow 失败: ' + JSON.stringify(report.steps.map((s) => ({ op: s.op, ok: s.ok, reason: s.reason, detail: s.detail }))))
  assert.equal(report.pass, true)
  for (const step of report.steps) assert.equal(step.ok, true, 'step ' + step.op + ': ' + step.detail)
  // evaluate 在 iframe 内执行：save 变量取到子 frame 文本，插值进 log
  const logs = report.steps.filter((s) => s.op === 'log').map((s) => s.detail)
  assert.ok(logs.includes('iframeTitle=内嵌页面'), 'iframe 内 evaluate.save 生效: ' + JSON.stringify(logs))
  // request 按 frame 过滤：/api/iframe-echo 只在 iframe 内发出，request op 命中 1 条（detail 带 matched 数）
  const requestStep = report.steps.find((s) => s.op === 'request')
  assert.ok(requestStep && requestStep.ok, 'request(frame) 断言通过: ' + (requestStep && requestStep.detail))
  assert.match(requestStep.detail, /matched 1$/)
  const iframeEcho = report.network.requests.find((r) => r.url.includes('/api/iframe-echo'))
  assert.ok(iframeEcho, '网络汇总也捕获到 iframe 内请求')
  assert.equal(iframeEcho.status, 200)
  assert.ok(events.some((e) => e.type === 'done' && e.pass === true))
  assert.ok(fs.existsSync(path.join(tmp, 'smoke-out/iframe/final.png')))
})

test('iframe-default：flow 顶层 frame 设默认作用域，未写 frame 的 op 都落 iframe 内', async (t) => {
  const { report, exitCode } = await runTestbed(t, 'iframe-default')
  assert.equal(exitCode, 0, 'iframe-default 失败: ' + JSON.stringify(report.steps.map((s) => ({ op: s.op, ok: s.ok, reason: s.reason, detail: s.detail }))))
  assert.equal(report.pass, true)
  // 第二步 assert 的目标是 iframe 内元素（#iframe-title 主 frame 不存在），默认作用域生效才可能过
  for (const step of report.steps) assert.equal(step.ok, true, 'step ' + step.op + ': ' + step.detail)
})

test('iframe-fail：iframe 内元素缺失 → target-not-found，诊断包 frames[] 带各 frame 现场', async (t) => {
  const { tmp, report, exitCode, events } = await runTestbed(t, 'iframe-fail')
  assert.equal(exitCode, 1)
  assert.equal(report.pass, false)
  assert.equal(report.failedStep, 1)
  const failed = report.steps[1]
  assert.equal(failed.reason, 'target-not-found')
  const snap = failed.snapshot
  assert.ok(snap)
  assert.ok(Array.isArray(snap.frames), 'snapshot 带 frames[]')
  assert.ok(snap.frames.length >= 2, '至少主 frame + iframe 两个条目')
  const mainEntry = snap.frames.find((f) => f.main)
  assert.ok(mainEntry, '有 main 标记的主 frame 条目')
  assert.ok(mainEntry.url.endsWith('/fixture.html'))
  assert.equal(mainEntry.visible, true)
  assert.ok(mainEntry.visibleCount > 0)
  assert.equal(mainEntry.targetMatched, false, '目标不在主 frame（命中信息按 target 判定）')
  const iframeEntry = snap.frames.find((f) => !f.main)
  assert.ok(iframeEntry, '有子 frame 条目')
  assert.ok(iframeEntry.url.endsWith('/iframe-page.html'))
  assert.equal(iframeEntry.visible, true)
  assert.ok(iframeEntry.visibleCount > 0)
  assert.ok(iframeEntry.visibleSummary.some((line) => line.includes('iframe')), '子 frame 元素摘要含 iframe 内容')
  assert.equal(iframeEntry.targetMatched, false, '目标文本在子 frame 也不存在')
  const failEvent = events.find((e) => e.type === 'step-fail')
  assert.ok(failEvent.snapshot.frames.length >= 2)
  assert.ok(fs.existsSync(path.join(tmp, 'smoke-out/iframe-fail/fail-step1.png')))
})

// ── 网络断言板块（V3 R2/R3/R4/R13 + 接口契约断言线）真机回归 ──────────────────

test('net-order-pass：依赖序 order + paramDep + forbid 通过，报告带 requestSequence（请求时序 / mock 摘要 / checks）', async (t) => {
  const { report, exitCode, reportPath } = await runTestbed(t, 'net-order-pass')
  assert.equal(exitCode, 0, 'step 失败: ' + JSON.stringify(report.steps.filter((s) => !s.ok).map((s) => ({ op: s.op, reason: s.reason, detail: s.detail }))))
  assert.equal(report.pass, true)
  const orderStep = report.steps.find((s) => s.op === 'order')
  const paramStep = report.steps.find((s) => s.op === 'paramDep')
  const forbidStep = report.steps.find((s) => s.op === 'forbid')
  assert.ok(orderStep && paramStep && forbidStep, '三个 expectedChecks 都有步骤记录')
  for (const s of [orderStep, paramStep, forbidStep]) {
    assert.equal(s.phase, 'expected')
    assert.equal(s.ok, true, s.op + ' 失败: ' + s.detail)
  }
  const seq = report.requestSequence
  assert.ok(seq, '报告带 requestSequence')
  assert.ok(Array.isArray(seq.entries) && seq.entries.length >= 2)
  const listEntry = seq.entries.find((e) => e.url.includes('/api/list') && !e.url.includes('slow'))
  const detailEntry = seq.entries.find((e) => e.url.includes('/api/detail'))
  assert.ok(listEntry && detailEntry, '捕获到 list 与 detail 请求')
  assert.equal(listEntry.mockHit, true, 'list 命中 mock')
  assert.equal(listEntry.mockPattern, '/api/list')
  assert.equal(detailEntry.mockHit, undefined, 'detail 未命中 mock')
  assert.ok(detailEntry.ts >= listEntry.finishedAt, 'detail 发起时间晚于 list 响应完成')
  const mockRule = seq.mocks.find((m) => m.urlPattern === '/api/list')
  assert.ok(mockRule, 'mock 摘要含 /api/list 规则')
  assert.equal(mockRule.delayMs, 150)
  assert.equal(mockRule.action, 'fulfill')
  assert.ok(mockRule.hits >= 1, 'mock 命中次数记录')
  assert.ok(seq.checks.length >= 3, 'checks 记录 order/forbid/paramDep')
  assert.ok(seq.checks.every((c) => c.ok === true))
  assert.ok(seq.environment && /^http:\/\/127\.0\.0\.1:\d+$/.test(seq.environment.targetUrl), 'R13 顶部记录目标 URL')
  // 落盘 JSON 与内存报告一致
  assert.deepEqual(JSON.parse(fs.readFileSync(reportPath, 'utf8')).requestSequence, seq)
})

test('net-order-fail：竞速场景 order 违规 → request-order-violation，输出实际请求序列与时间差', async (t) => {
  const { report, exitCode } = await runTestbed(t, 'net-order-fail')
  assert.equal(exitCode, 1)
  assert.equal(report.pass, false)
  const orderStep = report.steps.find((s) => s.op === 'order')
  assert.ok(orderStep && orderStep.ok === false)
  assert.equal(orderStep.phase, 'expected')
  assert.equal(orderStep.reason, 'request-order-violation')
  assert.match(orderStep.detail, /实际请求序列/)
  const violation = orderStep.actual.violations[0]
  assert.equal(violation.kind, 'order-violated')
  assert.equal(violation.before, '/api/list-slow')
  assert.equal(violation.after, '/api/detail')
  assert.equal(typeof violation.deltaMs, 'number')
  assert.ok(violation.deltaMs < 0, 'detail 早于 list-slow 完成发起: ' + violation.deltaMs)
  assert.ok(orderStep.actual.actualSequence.some((line) => line.includes('/api/detail')))
  assert.ok(report.requestSequence)
  assert.ok(report.requestSequence.checks.some((c) => c.op === 'order' && c.ok === false))
})

test('net-forbid-fail：禁止请求出现 → request-forbidden，actual 带命中条目', async (t) => {
  const { report, exitCode } = await runTestbed(t, 'net-forbid-fail')
  assert.equal(exitCode, 1)
  const forbidStep = report.steps.find((s) => s.op === 'forbid')
  assert.ok(forbidStep && forbidStep.ok === false)
  assert.equal(forbidStep.reason, 'request-forbidden')
  assert.equal(forbidStep.actual.matchedCount, 1)
  assert.ok(forbidStep.actual.matched[0].url.includes('/api/deprecated-check'))
  assert.ok(forbidStep.actual.actualSequence.some((line) => line.includes('/api/deprecated-check')))
})

test('net-count-retry：mock sequence 前两次失败第三次成功 → 自动重试，count=3 / atMost=3 / not 全过', async (t) => {
  const { report, exitCode } = await runTestbed(t, 'net-count-retry')
  assert.equal(exitCode, 0, JSON.stringify(report.steps.filter((s) => !s.ok).map((s) => ({ op: s.op, reason: s.reason, detail: s.detail }))))
  assert.equal(report.pass, true)
  const reqSteps = report.steps.filter((s) => s.op === 'request')
  assert.equal(reqSteps.length, 3)
  assert.match(reqSteps[0].detail, /matched 3$/)
  assert.match(reqSteps[1].detail, /matched 3$/)
  assert.match(reqSteps[2].detail, /\(not\)$/)
  const seq = report.requestSequence
  const saves = seq.entries.filter((e) => e.url.includes('/api/save'))
  assert.equal(saves.length, 3, '恰好 3 次 /api/save')
  assert.deepEqual(saves.map((e) => e.status), [0, 0, 200], '前两次 abort(status 0)、第三次 200')
  assert.ok(saves.every((e) => e.mockHit === true))
  const mockRule = seq.mocks.find((m) => m.urlPattern === '/api/save')
  assert.equal(mockRule.action, 'sequence')
  assert.equal(mockRule.sequence, 3)
  assert.equal(mockRule.hits, 3)
})

test('net-mock-delay：mock delayMs 500 延迟响应，加载态先出现再渲染数据', async (t) => {
  const { report, exitCode } = await runTestbed(t, 'net-mock-delay')
  assert.equal(exitCode, 0, JSON.stringify(report.steps.filter((s) => !s.ok).map((s) => ({ op: s.op, reason: s.reason, detail: s.detail }))))
  const waitStep = report.steps.find((s) => s.op === 'wait')
  assert.ok(waitStep.ms >= 400, 'wait 等数据渲染至少约 500ms 延迟，实际 ' + waitStep.ms)
  const seq = report.requestSequence
  const rule = seq.mocks.find((m) => m.urlPattern === '/api/panel-a')
  assert.equal(rule.delayMs, 500)
  assert.equal(rule.hits, 1)
  const entry = seq.entries.find((e) => e.url.includes('/api/panel-a'))
  assert.equal(entry.mockHit, true)
  assert.equal(entry.status, 200)
})

test('net-api-assert-pass：apiCapture + apiAssert（subset JSON + content-type 头）通过，流量完整落盘且 URL 打码', async (t) => {
  const { tmp, report, exitCode } = await runTestbed(t, 'net-api-assert-pass')
  assert.equal(exitCode, 0, JSON.stringify(report.steps.filter((s) => !s.ok).map((s) => ({ op: s.op, reason: s.reason, detail: s.detail }))))
  const apiStep = report.steps.find((s) => s.op === 'apiAssert')
  assert.ok(apiStep && apiStep.ok)
  assert.match(apiStep.detail, /matched 1 passed 1 \(subset, 3 assertions\)/)
  assert.ok(report.requestSequence)
  assert.ok(report.requestSequence.checks.some((c) => c.op === 'apiAssert' && c.ok === true), 'apiAssert 结果进 requestSequence.checks')
  // 流量落盘：traffic/run-1/ 下有 meta + 响应体；meta 的 url query 值打码，不含原 token
  const trafficDir = path.join(tmp, 'smoke-out', 'net-api-assert-pass', 'traffic', 'run-1')
  const files = fs.readdirSync(trafficDir)
  const metas = files.filter((f) => f.endsWith('-meta.json'))
  assert.ok(metas.length >= 1, '有 meta 文件: ' + files.join(','))
  const echoMeta = metas.map((f) => JSON.parse(fs.readFileSync(path.join(trafficDir, f), 'utf8'))).find((m) => m.url.includes('/api/echo'))
  assert.ok(echoMeta, '有 /api/echo 的流量 meta')
  assert.match(echoMeta.url, /\/api\/echo\?token=\*\*\*&q=\*\*\*$/)
  assert.equal(echoMeta.responseStatus, 200)
  assert.equal(echoMeta.method, 'GET')
  assert.equal(echoMeta.large, false)
  assert.ok(echoMeta.responseBodyFile && fs.existsSync(path.join(trafficDir, echoMeta.responseBodyFile)))
  const resBody = fs.readFileSync(path.join(trafficDir, echoMeta.responseBodyFile), 'utf8')
  assert.equal(JSON.parse(resBody).ok, true)
  assert.equal(fs.readFileSync(path.join(trafficDir, metas[0]), 'utf8').includes('secret-token'), false, 'meta 不得含 query 原值 token')
  // 契约文档（P2）：smoke-out 根产 <name>.api.json / .api.html，断言结论与字段着色齐备
  const apiJsonPath = path.join(tmp, 'smoke-out', 'net-api-assert-pass.api.json')
  const apiHtmlPath = path.join(tmp, 'smoke-out', 'net-api-assert-pass.api.html')
  assert.ok(fs.existsSync(apiJsonPath), '契约 JSON 存在')
  assert.ok(fs.existsSync(apiHtmlPath), '契约 HTML 存在')
  const apiDoc = JSON.parse(fs.readFileSync(apiJsonPath, 'utf8'))
  assert.equal(apiDoc.kind, 'api-contract')
  assert.equal(apiDoc.summary.asserts.total, 1)
  assert.equal(apiDoc.summary.asserts.passed, 1)
  const echoEntry = apiDoc.exchanges.find((e) => e.url.includes('/api/echo'))
  assert.ok(echoEntry, '契约文档含 /api/echo 流量')
  assert.ok(echoEntry.responseAssertedPaths.includes('$.ok'))
  assert.ok(!echoEntry.url.includes('secret-token'), '契约文档 URL 打码')
  assert.ok(echoEntry.trafficFiles.meta && echoEntry.trafficFiles.meta.startsWith('net-api-assert-pass/traffic/run-1/'))
  const apiHtml = fs.readFileSync(apiHtmlPath, 'utf8')
  assert.ok(apiHtml.includes('🟢 已断言') && apiHtml.includes('🟠 未断言'), 'HTML 图例齐全')
})

test('net-api-assert-fail：apiAssert 不符 → api-assert-mismatch 带路径诊断，失败也落流量', async (t) => {
  const { tmp, report, exitCode } = await runTestbed(t, 'net-api-assert-fail')
  assert.equal(exitCode, 1)
  const apiStep = report.steps.find((s) => s.op === 'apiAssert')
  assert.ok(apiStep && apiStep.ok === false)
  assert.equal(apiStep.reason, 'api-assert-mismatch')
  assert.equal(apiStep.actual.matched, 1)
  assert.equal(apiStep.actual.passed, 0)
  const mismatch = apiStep.actual.mismatches.find((m) => m.path === '$.q')
  assert.ok(mismatch, 'mismatches 含 $.q: ' + JSON.stringify(apiStep.actual.mismatches))
  assert.equal(mismatch.kind, 'value-mismatch')
  assert.equal(mismatch.expected, 'wrong')
  assert.equal(mismatch.actual, 'hello')
  assert.match(apiStep.actual.trafficFile, /traffic\/run-1\//)
  // 失败也落盘 traffic（meta 文件存在）
  const trafficDir = path.join(tmp, 'smoke-out', 'net-api-assert-fail', 'traffic', 'run-1')
  assert.ok(fs.existsSync(trafficDir) && fs.readdirSync(trafficDir).some((f) => f.endsWith('-meta.json')))
  // 失败也产契约文档（P2）：断言结论 ok=false，不符字段进 doc，HTML 打红
  const apiJsonPath = path.join(tmp, 'smoke-out', 'net-api-assert-fail.api.json')
  assert.ok(fs.existsSync(apiJsonPath), '失败也产契约 JSON')
  const apiDoc = JSON.parse(fs.readFileSync(apiJsonPath, 'utf8'))
  assert.equal(apiDoc.summary.asserts.total, 1)
  assert.equal(apiDoc.summary.asserts.passed, 0)
  assert.equal(apiDoc.summary.mismatchExchanges, 1)
  const apiHtml = fs.readFileSync(path.join(tmp, 'smoke-out', 'net-api-assert-fail.api.html'), 'utf8')
  assert.ok(apiHtml.includes('🔴'), '不符字段红色标注')
})

test('net-api-request-missing：apiAssert 等不到匹配请求 → api-request-missing 带 requestsTail', async (t) => {
  const { report, exitCode } = await runTestbed(t, 'net-api-request-missing')
  assert.equal(exitCode, 1)
  assert.equal(report.failedStep, 0)
  const step = report.steps[0]
  assert.equal(step.reason, 'api-request-missing')
  assert.equal(step.actual.matched, 0)
  assert.ok(Array.isArray(step.actual.requestsTail))
})

test('旧 flow（basic-pass）报告不带 requestSequence（回归：旧报告形状不变）', async (t) => {
  const { report } = await runTestbed(t, 'basic-pass')
  assert.equal('requestSequence' in report, false)
})

// ---------- V3 单C：R6 环境标识 / R10 label / R14 场景类型（report-scenario 真机回归） ----------

test('report-scenario：声明 scenarioTypes 进报告，expected 步带 label/message，HTML 报告渲染 chips 与可读结论', async (t) => {
  const { tmp, report, exitCode } = await runTestbed(t, 'report-scenario', {
    reportName: 'login-prod',
    envLabel: 'test',
    reportHtml: true,
  })
  assert.equal(exitCode, 0, JSON.stringify(report.steps.filter((s) => !s.ok).map((s) => ({ op: s.op, reason: s.reason, detail: s.detail }))))
  // R14：声明类型进报告（visual + interaction；推断不合并）
  assert.deepEqual(report.scenarioTypes, ['visual', 'interaction'])
  // R10：expected 步带 flow 声明的 label / message
  const expectedStep = report.steps.find((s) => s.phase === 'expected')
  assert.equal(expectedStep.label, '面板内容渲染完成')
  assert.equal(expectedStep.message, '点击加载面板后 #panel-result 出现 panel: 文案')
  // R6：报告名 / 环境标签 / 实际 URL / 场景类型
  assert.equal(report.reportName, 'login-prod')
  assert.equal(report.envLabel, 'test')
  assert.match(report.baseUrl, /^http:\/\/127\.0\.0\.1:\d+$/)
  // HTML 报告（reportName 命名）渲染标题 / 环境标签 / chips / 可读结论 / 折叠原始值
  const htmlPath = path.join(tmp, 'smoke-out', 'login-prod.report.html')
  const html = fs.readFileSync(htmlPath, 'utf8')
  assert.match(html, /<title>login-prod 冒烟报告<\/title>/)
  assert.match(html, /环境标签：<span class="mono">test<\/span>/)
  assert.match(html, /class="scenario-chips"/)
  assert.match(html, /视觉截图/)
  assert.match(html, /<td>面板内容渲染完成<\/td><td><span class="badge good">✓ 通过<\/span><\/td>/)
  assert.match(html, /检查功能介绍/)
  assert.match(html, /<summary>原始值<\/summary>/)
  // R5：lightbox 导航标记在 HTML 里
  assert.match(html, /class="nav prev" aria-label="上一张"/)
  assert.match(html, /data-lb-group="scene"/)
})

test('未声明 scenarioType 的 flow：按 op 集合推断进报告（R14 推断口径真机回归）', async (t) => {
  const { report, exitCode } = await runTestbed(t, 'basic-pass')
  assert.equal(exitCode, 0)
  // basic-pass 覆盖 request/goto/交互/内容级 assert/screenshot → 推断出五类（按内建清单顺序）
  assert.deepEqual(report.scenarioTypes, ['api-assert', 'content', 'interaction', 'navigation', 'visual'])
})

test('V3 截图稳定化：截图前复位 overflow:hidden 容器程序性滚动 + 等待有限过渡结束', async (t) => {
  const { tmp, report, exitCode } = await runTestbed(t, 'screenshot-settle')
  assert.equal(exitCode, 0, JSON.stringify(report.steps))
  assert.equal(report.pass, true)
  assert.ok(fs.existsSync(path.join(tmp, 'smoke-out', 'screenshot-settle', 'settle-shot.png')))
  const shotStep = report.steps.find((s) => s.op === 'screenshot')
  assert.equal(shotStep.ok, true)
})

test('input typeDelay：逐字输入（每字触发 input 事件）与 clear:false 末尾追加；不写保持整段 fill', async (t) => {
  const { report, exitCode } = await runTestbed(t, 'input-type-delay')
  assert.equal(exitCode, 0, JSON.stringify(report.steps.filter((s) => !s.ok)))
  assert.equal(report.pass, true)
  const inputSteps = report.steps.filter((s) => s.op === 'input')
  assert.equal(inputSteps.length, 2)
  assert.match(inputSteps[0].detail, /typeDelay=15/)
  assert.match(inputSteps[1].detail, /typeDelay=10/)
  const typeSteps = report.steps.filter((s) => s.op === 'type')
  assert.equal(typeSteps.length, 1)
  assert.match(typeSteps[0].detail, /type #name-input \(delay=10\)/)
})
