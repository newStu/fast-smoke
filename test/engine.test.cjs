'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { defineAdapter, EXECUTOR_METHODS } = require('../dist/src/executor.cjs')
const { runFlow } = require('../dist/src/engine.cjs')
const { FlowValidationError, SmokeError } = require('../dist/src/errors.cjs')

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-engine-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function makeFlow(steps, overrides = {}) {
  return {
    kind: 'smoke-flow',
    version: 1,
    name: 'engine-test',
    steps,
    ...overrides,
  }
}

function makeHarness() {
  const calls = []
  const emitHandlers = []
  const factory = (args) => {
    emitHandlers.push(args.onEvent)
    let attemptedOnce = false
    const handle = async (name, op) => {
      calls.push({ name, op, at: Date.now() })
      if (op && op.target === '#emit-env') args.onEvent({ type: 'console-error', channel: 'console', text: 'env-error-text' })
      if (op && op.target === '#always-page-error') throw new Error('fake page boom')
      if (op && op.target === '#first-page-error') {
        if (!attemptedOnce) {
          attemptedOnce = true
          throw new Error('first boom')
        }
        return 'recovered'
      }
      if (op && op.target === '#not-found') throw new SmokeError('target-not-found', 'wait timeout for #not-found')
      if (op && op.target === '#ambiguous') throw new SmokeError('target-ambiguous', 'strict mode violation: resolved to 2 elements')
      if (op && op.target === '#assert-mismatch') throw new SmokeError('assert-mismatch', 'assert text 不符', { expected: '期望', actual: '实际' })
      if (name === 'evaluate') return { detail: 'evaluate → "fake-value"', value: 'fake-value' }
      if (name === 'request') return 'request /api/echo matched 1'
      return name + ' ok' + (op && op.target ? ' ' + op.target : '')
    }
    const executor = {}
    for (const method of EXECUTOR_METHODS) {
      if (method === 'screenshotTo') {
        executor.screenshotTo = async (absPath) => {
          fs.mkdirSync(path.dirname(absPath), { recursive: true })
          fs.writeFileSync(absPath, 'fake-png')
          return absPath
        }
      } else if (method === 'diagnostics') {
        executor.diagnostics = async () => ({
          url: 'http://fake/page?token=***',
          readyState: 'complete',
          requestsTail: [{ url: 'http://fake/api?token=***', method: 'GET', status: 200, ts: 1 }],
          inFlight: false,
          visibleCount: 2,
          visibleSummary: ['button#x "按钮"'],
          consoleErrors: [{ type: 'console', text: 'err', ts: 1 }],
        })
      } else if (method === 'getNetworkSummary') {
        executor.getNetworkSummary = () => ({ total: 2, requests: [{ url: 'http://fake/api?token=***', method: 'GET', status: 200, count: 2 }] })
      } else if (method === 'getConsoleErrors') {
        executor.getConsoleErrors = () => [{ type: 'console', text: 'err', ts: 1 }]
      } else {
        executor[method] = (op) => handle(method, op)
      }
    }
    executor.dispose = () => { calls.push({ name: 'dispose' }) }
    return executor
  }
  return { calls, factory }
}

function makeAdapter(options = {}) {
  const state = { closeCount: 0, launchCalls: [], castLocaleCalls: [], preflightCalls: 0 }
  const spec = {
    name: options.name || 'fake',
    async preflight() {
      state.preflightCalls += 1
      if (options.preflightImpl) return options.preflightImpl()
      return options.preflight || []
    },
    async launch(opts) {
      state.launchCalls.push(opts)
      if (options.launchImpl) return options.launchImpl(opts, state)
      return { page: { fake: true }, close: async () => { state.closeCount += 1 } }
    },
  }
  if (options.withCastLocale) {
    spec.castLocale = async (page, locale) => { state.castLocaleCalls.push(locale) }
  }
  return { adapter: defineAdapter(spec), state }
}

function readEvents(livePath) {
  return fs.readFileSync(livePath, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
}

async function run(flow, { adapter, harness, options = {} } = {}) {
  const tmp = options.tmp
  return runFlow(flow, {
    adapter,
    cwd: tmp,
    outDir: path.join(tmp, 'smoke-out'),
    stream: options.stream === undefined ? { write: () => {} } : options.stream,
    heartbeatMs: options.heartbeatMs === undefined ? 0 : options.heartbeatMs,
    retryDelayMs: options.retryDelayMs === undefined ? 1 : options.retryDelayMs,
    executorFactory: harness ? harness.factory : undefined,
    ...options.extra,
  })
}

test('stepInterval：每步结束后停留 N ms（flow 顶层），CLI 选项 stepIntervalMs 优先', async (t) => {
  const tmp = makeTempDir(t)
  const { adapter } = makeAdapter()
  const harness = makeHarness()
  const flow = makeFlow([
    { op: 'click', target: '#a' },
    { op: 'click', target: '#b' },
    { op: 'click', target: '#c' },
  ], { stepInterval: 50 })
  const started = Date.now()
  const result = await run(flow, { adapter, harness, options: { tmp } })
  const elapsed = Date.now() - started
  assert.equal(result.exitCode, 0)
  const clicks = harness.calls.filter((c) => c.name === 'click')
  assert.equal(clicks.length, 3)
  assert.ok(clicks[1].at - clicks[0].at >= 45, '步间应至少停留 ~50ms: ' + (clicks[1].at - clicks[0].at))
  assert.ok(elapsed >= 140, '三步各停留 50ms（含最后一步）: ' + elapsed)

  const harness2 = makeHarness()
  const fastFlow = makeFlow([{ op: 'click', target: '#a' }], { stepInterval: 0 })
  const started2 = Date.now()
  const result2 = await run(fastFlow, { adapter, harness: harness2, options: { tmp, extra: { stepIntervalMs: 60 } } })
  const elapsed2 = Date.now() - started2
  assert.equal(result2.exitCode, 0)
  assert.ok(elapsed2 >= 55, 'stepIntervalMs 选项应优先于 flow 值: ' + elapsed2)
})

test('expected / expectedChecks：步骤后自动执行预期结果检查，失败计入 failedStep 并判用例不通过', async (t) => {
  const tmp = makeTempDir(t)
  const { adapter } = makeAdapter()
  const okFlow = makeFlow([{ op: 'click', target: '#save' }], {
    expected: '保存后出现成功提示',
    expectedChecks: [
      { op: 'assert', target: '#toast', text: '已保存' },
      { op: 'assert', target: '#toast', exists: true },
    ],
  })
  const okRes = await run(okFlow, { adapter, harness: makeHarness(), options: { tmp } })
  assert.equal(okRes.exitCode, 0)
  assert.equal(okRes.report.pass, true)
  assert.equal(okRes.report.expected, '保存后出现成功提示')
  assert.equal(okRes.report.expectedChecks.length, 2)
  assert.equal(okRes.report.steps.length, 3)
  assert.deepEqual(okRes.report.steps.slice(1).map((s) => s.phase), ['expected', 'expected'])
  assert.ok(okRes.report.steps.slice(1).every((s) => s.ok === true))

  const badFlow = makeFlow([{ op: 'click', target: '#save' }], {
    expected: '保存后出现成功提示',
    expectedChecks: [
      { op: 'assert', target: '#toast', exists: true },
      { op: 'assert', target: '#assert-mismatch', text: '期望值' },
    ],
  })
  const badRes = await run(badFlow, { adapter, harness: makeHarness(), options: { tmp } })
  assert.equal(badRes.exitCode, 1)
  assert.equal(badRes.report.pass, false)
  assert.equal(badRes.report.failedStep, 2)
  assert.equal(badRes.report.steps[2].phase, 'expected')
  assert.equal(badRes.report.steps[2].ok, false)
  assert.equal(badRes.report.steps[2].reason, 'assert-mismatch')
})

test('pass flow：事件流 / 报告 / 截图 / 环境事件不带步骤上下文', async (t) => {
  const tmp = makeTempDir(t)
  const { adapter, state } = makeAdapter()
  const harness = makeHarness()
  const stdoutLines = []
  const flow = makeFlow([
    { op: 'goto', path: '/fixture' },
    { op: 'evaluate', js: '() => "fake-value"', save: 'label' },
    { op: 'click', target: '#x-${label}' },
    { op: 'assert', target: '#title', text: 'Hello' },
    { op: 'request', urlPattern: '/api/echo', status: 200 },
    { op: 'screenshot', name: 'shot-1' },
    { op: 'log', message: 'done ${label}' },
  ])
  const result = await run(flow, {
    adapter,
    harness,
    options: { tmp, stream: { write: (line) => stdoutLines.push(line) } },
  })
  const { report, exitCode, reportPath, livePath } = result
  assert.equal(exitCode, 0)
  assert.equal(report.pass, true)
  assert.equal(report.env, false)
  assert.equal(report.mode, 'batch')
  assert.equal(report.flow, 'engine-test')
  assert.equal(report.target, 'fake')
  assert.equal(report.failedStep, null)
  assert.equal(report.steps.length, 7)
  assert.deepEqual(report.steps.map((s) => s.index), [0, 1, 2, 3, 4, 5, 6])
  assert.ok(report.steps.every((s) => s.ok === true && s.phase === 'steps'))
  assert.equal(report.steps[2].detail, 'click ok #x-fake-value') // ${label} 插值进 target
  assert.equal(report.steps[6].detail, 'done fake-value') // 插值进 message
  assert.deepEqual(report.network, { total: 2, requests: [{ url: 'http://fake/api?token=***', method: 'GET', status: 200, count: 2 }] })
  assert.deepEqual(report.consoleErrors, [{ type: 'console', text: 'err', ts: 1 }])
  assert.deepEqual(report.screenshots, [
    'smoke-out/engine-test/shot-1.png',
    'smoke-out/engine-test/final.png',
  ])
  for (const rel of report.screenshots) assert.ok(fs.existsSync(path.join(tmp, rel)), rel + ' 存在')
  assert.equal(report.trace, null)
  assert.equal(typeof report.durationMs, 'number')
  assert.equal(state.closeCount, 1)
  assert.equal(state.launchCalls.length, 1)
  assert.equal(state.launchCalls[0].flow.name, 'engine-test')
  assert.equal(state.launchCalls[0].keep, false)

  // 报告落盘
  assert.deepEqual(JSON.parse(fs.readFileSync(reportPath, 'utf8')), report)
  // 事件流笛：文件与 stdout 镜像一致
  const events = readEvents(livePath)
  assert.equal(stdoutLines.length, events.length)
  assert.deepEqual(stdoutLines.map((l) => JSON.parse(l)), events)
  assert.equal(events[0].kind, 'smoke-event')
  assert.equal(events[0].version, 1)
  assert.equal(events[0].flow, 'engine-test')
  assert.equal(typeof events[0].ts, 'number')
  assert.equal(events[0].type, 'started')
  assert.equal(events[0].mode, 'batch')
  assert.equal(events[0].totalSteps, 7)
  const stepStarts = events.filter((e) => e.type === 'step-start')
  assert.equal(stepStarts.length, 7)
  for (const [i, e] of stepStarts.entries()) {
    assert.equal(e.stepIndex, i)
    assert.equal(e.totalSteps, 7)
    assert.equal(e.op, flow.steps[i].op)
  }
  const stepOks = events.filter((e) => e.type === 'step-ok')
  assert.equal(stepOks.length, 7)
  assert.ok(stepOks.every((e) => typeof e.ms === 'number' && typeof e.detail === 'string'))
  for (const envEvent of events.filter((e) => ['started', 'done'].includes(e.type))) {
    assert.equal('stepIndex' in envEvent, false)
    assert.equal('op' in envEvent, false)
  }
  assert.equal('totalSteps' in events[0], true) // started 带总步数
  assert.equal('totalSteps' in events[events.length - 1], false) // done 不带步骤字段
  const done = events[events.length - 1]
  assert.equal(done.type, 'done')
  assert.equal(done.pass, true)
  assert.equal(done.env, false)
  assert.equal(done.failedStep, null)
  assert.equal(done.screenshot, 'smoke-out/engine-test/final.png')
  assert.equal(typeof done.durationMs, 'number')
})

test('started 只带 totalSteps（不带 stepIndex/op），done 不带步骤键', async (t) => {
  const tmp = makeTempDir(t)
  const { adapter } = makeAdapter()
  const harness = makeHarness()
  const result = await run(makeFlow([{ op: 'log', message: 'x' }]), { adapter, harness, options: { tmp } })
  const events = readEvents(result.livePath)
  const started = events.find((e) => e.type === 'started')
  assert.equal('stepIndex' in started, false)
  assert.equal('op' in started, false)
  assert.equal(started.totalSteps, 1)
  const done = events.find((e) => e.type === 'done')
  assert.equal('stepIndex' in done, false)
  assert.equal('op' in done, false)
})

test('环境事件（console-error）不带 stepIndex / totalSteps / op', async (t) => {
  const tmp = makeTempDir(t)
  const { adapter } = makeAdapter()
  const harness = makeHarness()
  const result = await run(makeFlow([{ op: 'click', target: '#emit-env' }]), { adapter, harness, options: { tmp } })
  const events = readEvents(result.livePath)
  const consoleEvent = events.find((e) => e.type === 'console-error')
  assert.ok(consoleEvent, 'console-error 事件已发出')
  assert.equal(consoleEvent.kind, 'smoke-event')
  assert.equal(consoleEvent.flow, 'engine-test')
  assert.equal(consoleEvent.channel, 'console')
  assert.equal(consoleEvent.text, 'env-error-text')
  assert.equal('stepIndex' in consoleEvent, false)
  assert.equal('totalSteps' in consoleEvent, false)
  assert.equal('op' in consoleEvent, false)
})

test('step-waiting 心跳：长等待期间按 heartbeatMs 发事件并带已等毫秒', async (t) => {
  const tmp = makeTempDir(t)
  const { adapter } = makeAdapter()
  const harness = makeHarness()
  // 原 95ms：并发负载下 20ms 心跳 timer 抖动会只落 1 条（flaky）；拉长窗口、断言不变
  const result = await run(makeFlow([{ op: 'sleep', ms: 200 }]), {
    adapter,
    harness,
    options: { tmp, heartbeatMs: 20 },
  })
  assert.equal(result.exitCode, 0)
  const events = readEvents(result.livePath)
  const waiting = events.filter((e) => e.type === 'step-waiting')
  assert.ok(waiting.length >= 2, '至少两条心跳，实际 ' + waiting.length)
  for (const e of waiting) {
    assert.equal(e.stepIndex, 0)
    assert.equal(e.totalSteps, 1)
    assert.equal(e.op, 'sleep')
    assert.ok(e.elapsedMs >= 20)
  }
  // 心跳都发生在 step-start 与 step-ok 之间
  const startIdx = events.findIndex((e) => e.type === 'step-start')
  const okIdx = events.findIndex((e) => e.type === 'step-ok')
  for (const e of waiting) {
    const idx = events.indexOf(e)
    assert.ok(idx > startIdx && idx < okIdx)
  }
})

test('page-error 重试 1 次：首次抛错 500ms 口径（测试用短间隔）后成功，step-ok 标 retried', async (t) => {
  const tmp = makeTempDir(t)
  const { adapter } = makeAdapter()
  const harness = makeHarness()
  const startedAt = Date.now()
  const result = await run(makeFlow([{ op: 'click', target: '#first-page-error' }]), {
    adapter,
    harness,
    options: { tmp, retryDelayMs: 30 },
  })
  const elapsed = Date.now() - startedAt
  assert.ok(elapsed >= 25, '重试前等待了 retryDelayMs，实际 ' + elapsed)
  assert.equal(result.exitCode, 0)
  assert.equal(result.report.pass, true)
  assert.equal(harness.calls.filter((c) => c.name === 'click').length, 2)
  assert.equal(result.report.steps[0].retried, 1)
  const events = readEvents(result.livePath)
  const ok = events.find((e) => e.type === 'step-ok')
  assert.equal(ok.retried, 1)
  assert.equal(events.filter((e) => e.type === 'step-fail').length, 0)
})

test('page-error 重试后仍失败：step-fail page-error + retried 1 + 诊断包 + 失败截图', async (t) => {
  const tmp = makeTempDir(t)
  const { adapter } = makeAdapter()
  const harness = makeHarness()
  const flow = makeFlow([
    { op: 'log', message: 'start' },
    { op: 'click', target: '#always-page-error' },
    { op: 'log', message: 'after (不执行)' },
  ])
  const result = await run(flow, { adapter, harness, options: { tmp, retryDelayMs: 1 } })
  assert.equal(result.exitCode, 1)
  const report = result.report
  assert.equal(report.pass, false)
  assert.equal(report.env, false)
  assert.equal(report.failedStep, 1)
  assert.equal(report.steps.length, 2) // stopOnFailure 默认 true，第 3 步不执行
  assert.equal(harness.calls.filter((c) => c.name === 'click').length, 2)
  const failed = report.steps[1]
  assert.equal(failed.ok, false)
  assert.equal(failed.reason, 'page-error')
  assert.equal(failed.retried, 1)
  assert.match(failed.detail, /fake page boom/)
  assert.ok(failed.snapshot)
  assert.equal(failed.snapshot.step, 1)
  assert.equal(failed.snapshot.url, 'http://fake/page?token=***')
  assert.equal(failed.snapshot.readyState, 'complete')
  assert.equal(failed.snapshot.inFlight, false)
  assert.equal(failed.snapshot.visibleCount, 2)
  assert.deepEqual(failed.snapshot.visibleSummary, ['button#x "按钮"'])
  assert.equal(failed.snapshot.requestsTail.length, 1)
  assert.deepEqual(failed.snapshot.consoleErrors, [{ type: 'console', text: 'err', ts: 1 }])
  assert.equal(failed.snapshot.screenshot, 'smoke-out/engine-test/fail-step1.png')
  assert.deepEqual(report.screenshots, [
    'smoke-out/engine-test/fail-step1.png',
    'smoke-out/engine-test/final.png',
  ])
  assert.ok(fs.existsSync(path.join(tmp, report.screenshots[0])))
  assert.ok(fs.existsSync(path.join(tmp, report.screenshots[1])))

  const events = readEvents(result.livePath)
  const failEvent = events.find((e) => e.type === 'step-fail')
  assert.equal(failEvent.stepIndex, 1)
  assert.equal(failEvent.totalSteps, 3)
  assert.equal(failEvent.op, 'click')
  assert.equal(failEvent.target, '#always-page-error')
  assert.equal(failEvent.reason, 'page-error')
  assert.equal(failEvent.retried, 1)
  assert.ok(failEvent.snapshot)
  assert.equal(failEvent.snapshot.screenshot, 'smoke-out/engine-test/fail-step1.png')
  const done = events.find((e) => e.type === 'done')
  assert.equal(done.pass, false)
  assert.equal(done.failedStep, 1)
})

test('target-not-found / target-ambiguous 不自救（不重试），failedStep 与 reason 如实记录', async (t) => {
  const tmp = makeTempDir(t)
  const { adapter } = makeAdapter()
  const harness = makeHarness()
  const flow = makeFlow([
    { op: 'click', target: '#not-found' },
    { op: 'log', message: 'nope' },
  ])
  const r1 = await run(flow, { adapter, harness, options: { tmp } })
  assert.equal(r1.exitCode, 1)
  assert.equal(r1.report.failedStep, 0)
  assert.equal(r1.report.steps[0].reason, 'target-not-found')
  assert.equal('retried' in r1.report.steps[0], false)
  assert.equal(harness.calls.filter((c) => c.name === 'click').length, 1)

  const harness2 = makeHarness()
  const r2 = await run(makeFlow([{ op: 'click', target: '#ambiguous' }]), { adapter, harness: harness2, options: { tmp } })
  assert.equal(r2.exitCode, 1)
  assert.equal(r2.report.steps[0].reason, 'target-ambiguous')
  assert.equal(harness2.calls.filter((c) => c.name === 'click').length, 1)
})

test('assert-mismatch：expected / actual 进事件与报告失败步', async (t) => {
  const tmp = makeTempDir(t)
  const { adapter } = makeAdapter()
  const harness = makeHarness()
  const result = await run(makeFlow([{ op: 'assert', target: '#assert-mismatch', text: '期望' }]), {
    adapter,
    harness,
    options: { tmp },
  })
  assert.equal(result.exitCode, 1)
  const step = result.report.steps[0]
  assert.equal(step.reason, 'assert-mismatch')
  assert.equal(step.expected, '期望')
  assert.equal(step.actual, '实际')
  const events = readEvents(result.livePath)
  const failEvent = events.find((e) => e.type === 'step-fail')
  assert.equal(failEvent.reason, 'assert-mismatch')
  assert.equal(failEvent.expected, '期望')
  assert.equal(failEvent.actual, '实际')
  assert.equal(failEvent.op, 'assert')
})

test('stopOnFailure: false → 失败后继续跑余下步骤，pass 仍为 false', async (t) => {
  const tmp = makeTempDir(t)
  const { adapter } = makeAdapter()
  const harness = makeHarness()
  const flow = makeFlow([
    { op: 'click', target: '#not-found' },
    { op: 'log', message: 'after' },
  ], { stopOnFailure: false })
  const result = await run(flow, { adapter, harness, options: { tmp } })
  assert.equal(result.exitCode, 1)
  assert.equal(result.report.pass, false)
  assert.equal(result.report.failedStep, 0)
  assert.equal(result.report.steps.length, 2)
  assert.equal(result.report.steps[0].ok, false)
  assert.equal(result.report.steps[1].ok, true)
  assert.equal(result.report.steps[1].detail, 'after')
})

test('setup 失败 → 环境问题 env:true / exit 2；后续 steps 不执行', async (t) => {
  const tmp = makeTempDir(t)
  const { adapter, state } = makeAdapter()
  const harness = makeHarness()
  const flow = makeFlow([{ op: 'log', message: 'step body' }], {
    setup: [{ op: 'click', target: '#not-found' }],
  })
  const result = await run(flow, { adapter, harness, options: { tmp } })
  assert.equal(result.exitCode, 2)
  assert.equal(result.report.env, true)
  assert.equal(result.report.pass, false)
  assert.equal(result.report.failedStep, 0)
  assert.equal(result.report.steps.length, 1)
  assert.equal(result.report.steps[0].phase, 'setup')
  assert.equal(result.report.steps[0].reason, 'target-not-found')
  assert.equal(state.closeCount, 1)
  const events = readEvents(result.livePath)
  const done = events.find((e) => e.type === 'done')
  assert.equal(done.env, true)
  assert.equal(done.pass, false)
})

test('adapter.launch 失败 → env:true + envChecks 指向 launch，exit 2，无步骤事件', async (t) => {
  const tmp = makeTempDir(t)
  const { adapter } = makeAdapter({
    name: 'broken',
    launchImpl: async () => { throw new Error('msedge not found') },
  })
  const harness = makeHarness()
  const result = await run(makeFlow([{ op: 'log', message: 'x' }], { target: 'broken' }), {
    adapter,
    harness,
    options: { tmp },
  })
  assert.equal(result.exitCode, 2)
  assert.equal(result.report.env, true)
  assert.equal(result.report.pass, false)
  assert.equal(result.report.failedStep, null)
  assert.deepEqual(result.report.steps, [])
  assert.equal(result.report.envChecks.length, 1)
  assert.equal(result.report.envChecks[0].ok, false)
  assert.equal(result.report.envChecks[0].check, 'adapter.launch (broken)')
  assert.match(result.report.envChecks[0].hint, /msedge not found/)
  assert.equal(harness.calls.length, 0)
  const events = readEvents(result.livePath)
  assert.equal(events.some((e) => e.type === 'step-start'), false)
  const done = events.find((e) => e.type === 'done')
  assert.equal(done.env, true)
  assert.match(done.error, /msedge not found/)
})

test('flow 校验失败抛 FlowValidationError（不启动适配器）；locale 调 adapter.castLocale', async (t) => {
  const tmp = makeTempDir(t)
  const { adapter, state } = makeAdapter({ withCastLocale: true })
  const harness = makeHarness()
  await assert.rejects(
    () => run(makeFlow([{ op: 'nope' }]), { adapter, harness, options: { tmp } }),
    (err) => err instanceof FlowValidationError && err.errors.some((e) => e.path === 'steps[0].op'),
  )
  assert.equal(state.launchCalls.length, 0)

  const result = await run(makeFlow([{ op: 'log', message: 'hi' }], { locale: 'zh', target: 'fake' }), {
    adapter,
    harness,
    options: { tmp },
  })
  assert.equal(result.exitCode, 0)
  assert.deepEqual(state.castLocaleCalls, ['zh'])
})

test('--keep：不调用 adapter.close；不 keep 时失败也会关', async (t) => {
  const tmp = makeTempDir(t)
  const { adapter, state } = makeAdapter()
  const harness = makeHarness()
  const keepResult = await run(makeFlow([{ op: 'log', message: 'x' }]), {
    adapter,
    harness,
    options: { tmp, extra: { keep: true } },
  })
  assert.equal(keepResult.exitCode, 0)
  assert.equal(state.closeCount, 0)
  assert.equal(state.launchCalls[0].keep, true)

  const { adapter: adapter2, state: state2 } = makeAdapter()
  await run(makeFlow([{ op: 'click', target: '#not-found' }]), {
    adapter: adapter2,
    harness: makeHarness(),
    options: { tmp },
  })
  assert.equal(state2.closeCount, 1)
})

test('mock op 路由到 executor.mock（P2b 已实现，不再 not-implemented）', async (t) => {
  const tmp = makeTempDir(t)
  const { adapter } = makeAdapter()
  const harness = makeHarness()
  const result = await run(makeFlow([{ op: 'mock', urlPattern: '/api/x', action: 'abort' }]), {
    adapter,
    harness,
    options: { tmp },
  })
  assert.equal(result.exitCode, 0)
  assert.equal(result.report.pass, true)
  assert.equal(harness.calls.some((c) => c.name === 'mock'), true)
  assert.equal(result.report.steps[0].detail, 'mock ok')
})

test('未知运行模式报 invalid-mode（dry-run / live 已实现）', async (t) => {
  const tmp = makeTempDir(t)
  const { adapter } = makeAdapter()
  await assert.rejects(
    () => run(makeFlow([{ op: 'log', message: 'x' }]), { adapter, harness: makeHarness(), options: { tmp, extra: { mode: 'nope' } } }),
    (err) => err instanceof FlowValidationError || (err instanceof SmokeError && err.kind === 'invalid-mode'),
  )
})

test('--repeat 3：每遍完整重启环境，只比结论，报告附 repeat 节；事件流带 run', async (t) => {
  const tmp = makeTempDir(t)
  const { adapter, state } = makeAdapter()
  const harness = makeHarness()
  const flow = makeFlow([
    { op: 'click', target: '#x' },
    { op: 'log', message: 'ok' },
  ])
  const result = await run(flow, { adapter, harness, options: { tmp, extra: { repeat: 3 } } })
  assert.equal(result.exitCode, 0)
  assert.equal(result.report.pass, true)
  assert.equal(state.launchCalls.length, 3)
  assert.equal(state.closeCount, 3)
  assert.equal(result.report.repeat.count, 3)
  assert.equal(result.report.repeat.consistent, true)
  assert.equal(result.report.repeat.runs.length, 3)
  assert.deepEqual(result.report.repeat.runs.map((r) => r.run), [0, 1, 2])
  assert.deepEqual(result.report.repeat.runs.map((r) => r.exitCode), [0, 0, 0])
  assert.equal(result.report.repeat.steps.length, 2)
  assert.deepEqual(result.report.repeat.steps.map((s) => s.index), [0, 1])
  for (const step of result.report.repeat.steps) {
    assert.ok(step.minMs <= step.maxMs)
    assert.equal(typeof step.op, 'string')
  }
  // 顶层主体取第一遍
  assert.deepEqual(result.report.steps, result.runs[0].report.steps)
  // 三遍事件按 append 写进同一 live.jsonl，各带 run
  const events = readEvents(result.livePath)
  assert.equal(events.filter((e) => e.type === 'started').length, 3)
  assert.ok(events.filter((e) => e.type === 'started').every((e) => e.repeat === 3 && typeof e.run === 'number'))
  const starts = events.filter((e) => e.type === 'step-start')
  assert.equal(starts.length, 6)
  assert.deepEqual([...new Set(starts.map((e) => e.run))].sort(), [0, 1, 2])
  const dones = events.filter((e) => e.type === 'done')
  assert.equal(dones.length, 3)
  assert.deepEqual(dones.map((e) => e.run), [0, 1, 2])
  assert.equal(result.runs.length, 3)
})

test('--repeat：某遍结论不同 → 整体 fail，consistent:false，failedStep 取失败那遍', async (t) => {
  const tmp = makeTempDir(t)
  const { adapter, state } = makeAdapter()
  const harness = makeHarness()
  let factoryCalls = 0
  const flakyFactory = (args) => {
    const index = factoryCalls
    factoryCalls += 1
    const executor = harness.factory(args)
    if (index === 1) {
      const original = executor.click
      executor.click = async (op) => {
        if (op.target === '#flaky') throw new SmokeError('target-not-found', 'second run flaked')
        return original(op)
      }
    }
    return executor
  }
  const flow = makeFlow([
    { op: 'click', target: '#flaky' },
    { op: 'log', message: 'after' },
  ])
  const result = await run(flow, {
    adapter,
    harness,
    options: { tmp, extra: { repeat: 3, executorFactory: flakyFactory } },
  })
  assert.equal(result.exitCode, 1)
  assert.equal(result.report.pass, false)
  assert.equal(result.report.repeat.consistent, false)
  assert.equal(result.report.failedStep, 0)
  assert.deepEqual(result.report.repeat.runs.map((r) => r.pass), [true, false, true])
  assert.deepEqual(result.report.repeat.runs.map((r) => r.failedStep), [null, 0, null])
  assert.deepEqual(result.report.repeat.runs.map((r) => r.exitCode), [0, 1, 0])
  assert.equal(state.launchCalls.length, 3)
  assert.equal(state.closeCount, 3)
  const events = readEvents(result.livePath)
  const fails = events.filter((e) => e.type === 'step-fail')
  assert.equal(fails.length, 1)
  assert.equal(fails[0].run, 1)
  assert.equal(fails[0].reason, 'target-not-found')
})

test('--repeat：首遍环境失败即停，repeat 标遍数不足不一致，exit 2', async (t) => {
  const tmp = makeTempDir(t)
  const { adapter, state } = makeAdapter({
    launchImpl: async () => { throw new Error('no edge') },
  })
  const result = await run(makeFlow([{ op: 'log', message: 'x' }]), {
    adapter,
    harness: makeHarness(),
    options: { tmp, extra: { repeat: 3 } },
  })
  assert.equal(result.exitCode, 2)
  assert.equal(result.report.env, true)
  assert.equal(result.report.pass, false)
  assert.equal(result.report.repeat.count, 3)
  assert.equal(result.report.repeat.consistent, false)
  assert.equal(result.report.repeat.runs.length, 1)
  assert.equal(state.launchCalls.length, 1)
  assert.equal(result.report.envChecks[0].ok, false)
})

test('--repeat 与 --keep：只有最后一遍保留进程，前几遍照常 close', async (t) => {
  const tmp = makeTempDir(t)
  const { adapter, state } = makeAdapter()
  const result = await run(makeFlow([{ op: 'log', message: 'x' }]), {
    adapter,
    harness: makeHarness(),
    options: { tmp, extra: { repeat: 2, keep: true } },
  })
  assert.equal(result.exitCode, 0)
  assert.equal(result.report.pass, true)
  assert.deepEqual(state.launchCalls.map((call) => call.keep), [false, true])
  assert.equal(state.closeCount, 1)
})

test('preflight：启动前调用，全部通过才 launch；失败清单进报告 envChecks / env:true / exit 2', async (t) => {
  const tmp = makeTempDir(t)
  const { adapter, state } = makeAdapter({
    preflight: [
      { check: 'service 在线', ok: true, hint: '' },
      { check: 'console 已部署', ok: false, hint: 'cd tools/agent-console && npm run build && npm run deploy' },
    ],
  })
  const harness = makeHarness()
  const result = await run(makeFlow([{ op: 'log', message: 'x' }]), { adapter, harness, options: { tmp } })
  assert.equal(result.exitCode, 2)
  assert.equal(result.report.env, true)
  assert.equal(result.report.pass, false)
  assert.equal(result.report.failedStep, null)
  assert.deepEqual(result.report.steps, [])
  assert.equal(state.preflightCalls, 1)
  assert.equal(state.launchCalls.length, 0)
  assert.equal(harness.calls.length, 0)
  assert.equal(result.report.envChecks.length, 2)
  assert.deepEqual(result.report.envChecks[0], { check: 'service 在线', ok: true, hint: '' })
  assert.deepEqual(result.report.envChecks[1], {
    check: 'console 已部署',
    ok: false,
    hint: 'cd tools/agent-console && npm run build && npm run deploy',
  })
  const events = readEvents(result.livePath)
  assert.equal(events.some((e) => e.type === 'step-start'), false)
  const done = events.find((e) => e.type === 'done')
  assert.equal(done.env, true)
  assert.equal(done.pass, false)
  assert.match(done.error, /console 已部署/)
})

test('preflight 全过 → 继续 launch，envChecks 为空', async (t) => {
  const tmp = makeTempDir(t)
  const order = []
  const spec = {
    name: 'fake',
    async preflight() { order.push('preflight'); return [{ check: 'ok', ok: true, hint: '' }] },
    async launch() { order.push('launch'); return { page: { fake: true }, close: async () => { order.push('close') } } },
  }
  const adapter = defineAdapter(spec)
  const harness = makeHarness()
  const result = await run(makeFlow([{ op: 'log', message: 'x' }]), { adapter, harness, options: { tmp } })
  assert.equal(result.exitCode, 0)
  assert.equal(result.report.pass, true)
  assert.deepEqual(result.report.envChecks, [])
  assert.deepEqual(order, ['preflight', 'launch', 'close'])
})

test('preflight 抛错 → env:true + 单条失败项，不 launch', async (t) => {
  const tmp = makeTempDir(t)
  const { adapter, state } = makeAdapter({
    preflightImpl: async () => { throw new Error('discovery 读不了') },
  })
  const harness = makeHarness()
  const result = await run(makeFlow([{ op: 'log', message: 'x' }]), { adapter, harness, options: { tmp } })
  assert.equal(result.exitCode, 2)
  assert.equal(result.report.env, true)
  assert.equal(result.report.envChecks.length, 1)
  assert.equal(result.report.envChecks[0].check, 'adapter.preflight (fake)')
  assert.equal(result.report.envChecks[0].ok, false)
  assert.match(result.report.envChecks[0].hint, /discovery 读不了/)
  assert.equal(state.launchCalls.length, 0)
})

test('preflight 返回非数组 → 按 env 问题处理', async (t) => {
  const tmp = makeTempDir(t)
  const { adapter, state } = makeAdapter({ preflight: { check: 'bad shape' } })
  const result = await run(makeFlow([{ op: 'log', message: 'x' }]), {
    adapter,
    harness: makeHarness(),
    options: { tmp },
  })
  assert.equal(result.exitCode, 2)
  assert.equal(result.report.env, true)
  assert.match(result.report.envChecks[0].hint, /数组/)
  assert.equal(state.launchCalls.length, 0)
})
