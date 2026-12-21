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
