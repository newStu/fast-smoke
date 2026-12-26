'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {
  buildReport,
  exitCodeForReport,
  summarizeStepMs,
  combineRepeatReports,
  writeReport,
  describeValue,
  REPORT_KIND,
  REPORT_VERSION,
} = require('../dist/src/report.cjs')

const flow = { name: 'demo-flow', target: 'testbed' }

function baseReport(overrides = {}) {
  return buildReport({
    flow,
    target: 'testbed',
    pass: true,
    env: false,
    mode: 'batch',
    envChecks: [],
    failedStep: null,
    steps: [{ index: 0, op: 'goto', ok: true, ms: 10, detail: 'goto ok', phase: 'steps' }],
    network: { total: 2, requests: [{ url: 'http://x/api?token=***', method: 'GET', status: 200, count: 2 }] },
    consoleErrors: [],
    screenshots: ['smoke-out/demo-flow/final.png'],
    trace: null,
    durationMs: 123.4,
    ...overrides,
  })
}

test('buildReport：报告契约字段齐全形状稳定', () => {
  const report = baseReport()
  assert.equal(report.kind, REPORT_KIND)
  assert.equal(report.kind, 'smoke-report')
  assert.equal(report.version, REPORT_VERSION)
  assert.equal(report.flow, 'demo-flow')
  assert.equal(report.target, 'testbed')
  assert.equal(report.pass, true)
  assert.equal(report.env, false)
  assert.equal(report.mode, 'batch')
  assert.deepEqual(report.envChecks, [])
  assert.equal(report.failedStep, null)
  assert.equal(report.steps.length, 1)
  assert.equal(report.network.total, 2)
  assert.deepEqual(report.consoleErrors, [])
  assert.deepEqual(report.screenshots, ['smoke-out/demo-flow/final.png'])
  assert.equal(report.trace, null)
  assert.equal(report.video, null)
  assert.equal(report.durationMs, 123)
  assert.equal('repeat' in report, false)
})

test('buildReport：video 有值时透传（P5）', () => {
  const report = baseReport({ video: 'smoke-out/demo-flow/video.webm' })
  assert.equal(report.video, 'smoke-out/demo-flow/video.webm')
})

test('buildReport：缺字段时给默认值；repeat 有值时附带', () => {
  const report = buildReport({ flow, pass: false, failedStep: 2, durationMs: 10, repeat: { count: 3, consistent: true, runs: [], steps: [] } })
  assert.equal(report.flow, 'demo-flow')
  assert.equal(report.target, 'testbed')
  assert.equal(report.failedStep, 2)
  assert.deepEqual(report.network, { total: 0, requests: [] })
  assert.deepEqual(report.steps, [])
  assert.deepEqual(report.screenshots, [])
  assert.equal(report.trace, null)
  assert.equal(report.repeat.count, 3)
})

test('exitCodeForReport：pass 0 / 失败 1 / env 2（env 优先）', () => {
  assert.equal(exitCodeForReport(baseReport({ pass: true })), 0)
  assert.equal(exitCodeForReport(baseReport({ pass: false, failedStep: 1 })), 1)
  assert.equal(exitCodeForReport(baseReport({ pass: false, env: true })), 2)
  assert.equal(exitCodeForReport(baseReport({ pass: true, env: true })), 2)
})

test('summarizeStepMs：跨多遍按步骤取 min/max，保留 op 与下标顺序', () => {
  const reports = [
    { steps: [{ index: 0, op: 'goto', ms: 10 }, { index: 1, op: 'click', ms: 20 }] },
    { steps: [{ index: 0, op: 'goto', ms: 5 }, { index: 1, op: 'click', ms: 30 }] },
    { steps: [{ index: 0, op: 'goto', ms: 7 }] },
  ]
  assert.deepEqual(summarizeStepMs(reports), [
    { index: 0, op: 'goto', minMs: 5, maxMs: 10 },
    { index: 1, op: 'click', minMs: 20, maxMs: 30 },
  ])
})

test('combineRepeatReports：结论一致 → pass 且 consistent；耗时汇总 min/max', () => {
  const entries = [
    { report: baseReport({ durationMs: 100 }), exitCode: 0 },
    { report: baseReport({ durationMs: 120 }), exitCode: 0 },
    { report: baseReport({ durationMs: 90 }), exitCode: 0 },
  ]
  const combined = combineRepeatReports(entries, 3)
  assert.equal(combined.exitCode, 0)
  assert.equal(combined.report.pass, true)
  assert.equal(combined.report.env, false)
  assert.equal(combined.report.durationMs, 310)
  assert.equal(combined.report.repeat.count, 3)
  assert.equal(combined.report.repeat.consistent, true)
  assert.deepEqual(combined.report.repeat.runs.map((r) => r.run), [0, 1, 2])
  assert.deepEqual(combined.report.repeat.runs[1], { run: 1, pass: true, failedStep: null, exitCode: 0, durationMs: 120 })
  assert.deepEqual(combined.report.repeat.steps, [{ index: 0, op: 'goto', minMs: 10, maxMs: 10 }])
  // 顶层主体取第一遍
  assert.deepEqual(combined.report.steps, entries[0].report.steps)
})

test('combineRepeatReports：结论不一致 → 整体 fail，failedStep 取失败那遍', () => {
  const failReport = baseReport({
    pass: false,
    failedStep: 2,
    steps: [{ index: 0, op: 'goto', ok: true, ms: 10, detail: '' }, { index: 1, op: 'click', ok: false, ms: 5, detail: 'boom', reason: 'target-not-found' }],
  })
  const entries = [
    { report: baseReport({ durationMs: 100 }), exitCode: 0 },
    { report: failReport, exitCode: 1 },
    { report: baseReport({ durationMs: 90 }), exitCode: 0 },
  ]
  const combined = combineRepeatReports(entries, 3)
  assert.equal(combined.exitCode, 1)
  assert.equal(combined.report.pass, false)
  assert.equal(combined.report.failedStep, 2)
  assert.equal(combined.report.repeat.consistent, false)
  assert.equal(combined.report.repeat.runs[1].pass, false)
  assert.equal(combined.report.repeat.runs[1].failedStep, 2)
  assert.equal(combined.report.repeat.runs[1].exitCode, 1)
})

test('combineRepeatReports：实际遍数少于预期 → 不一致判 fail；env 任意一遍 → env true exit 2', () => {
  const envReport = baseReport({
    pass: false,
    env: true,
    envChecks: [{ check: 'adapter.launch (x)', ok: false, hint: 'edge missing' }],
    steps: [],
  })
  const envOnly = combineRepeatReports([{ report: envReport, exitCode: 2 }], 3)
  assert.equal(envOnly.exitCode, 2)
  assert.equal(envOnly.report.env, true)
  assert.equal(envOnly.report.pass, false)
  assert.equal(envOnly.report.repeat.consistent, false)
  assert.equal(envOnly.report.repeat.count, 3)
  assert.deepEqual(envOnly.report.envChecks, envReport.envChecks)

  const mixed = combineRepeatReports([
    { report: baseReport({ pass: true }), exitCode: 0 },
    { report: envReport, exitCode: 2 },
  ], 2)
  assert.equal(mixed.exitCode, 2)
  assert.equal(mixed.report.env, true)
  assert.equal(mixed.report.pass, false)
  assert.equal(mixed.report.repeat.consistent, false)
})

test('writeReport：落盘 JSON 可回读（目录自动创建）', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-report-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'nested', 'demo.json')
  const report = baseReport()
  writeReport(report, file)
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), report)
})

test('describeValue：字符串加引号、对象 JSON、undefined 字面量、超长截断带省略号', () => {  assert.equal(describeValue(undefined), 'undefined')
  assert.equal(describeValue('hi'), '"hi"')
  assert.equal(describeValue({ a: 1 }), '{"a":1}')
  assert.equal(describeValue(42), '42')
  const long = describeValue('x'.repeat(300), 20)
  assert.equal(long.length, 20)
  assert.ok(long.endsWith('…'))
  assert.equal(describeValue(42, 2), '42')
})

test('buildReport：P2b 可选字段（dry-run pending / stalled / stopped）按需出现', () => {
  const batch = baseReport()
  assert.equal('pending' in batch, false)
  assert.equal('stalled' in batch, false)
  assert.equal('stopped' in batch, false)
  const dry = baseReport({ mode: 'dry-run', pending: [{ index: 1, op: 'click', target: '#a', classification: 'loading' }] })
  assert.equal(dry.mode, 'dry-run')
  assert.equal(dry.pending.length, 1)
  const stalledReport = baseReport({ stalled: [{ stepIndex: 0, op: 'sleep', snapshot: { step: 0 } }], stopped: true })
  assert.equal(stalledReport.stalled.length, 1)
  assert.equal(stalledReport.stopped, true)
  const emptyPending = baseReport({ pending: [] })
  assert.deepEqual(emptyPending.pending, [])
})

// ---------- V3 单C R6/R14：环境标识与场景类型字段透传 ----------

test('buildReport：reportName / envLabel / baseUrl / authSource / scenarioTypes 按需出现（旧形状不变）', () => {
  const { buildReport } = require('../dist/src/report.cjs')
  const legacy = buildReport({ flow: { name: 'a' } })
  assert.equal(legacy.reportName, undefined)
  assert.equal(legacy.envLabel, undefined)
  assert.equal(legacy.baseUrl, undefined)
  assert.equal(legacy.authSource, undefined)
  assert.equal(legacy.scenarioTypes, undefined)
  const full = buildReport({
    flow: { name: 'a' },
    reportName: 'a-prod',
    envLabel: 'test',
    baseUrl: 'https://test.example.com/app',
    authSource: 'storage-state: auth.json',
    scenarioTypes: ['content', 'custom-type'],
  })
  assert.equal(full.reportName, 'a-prod')
  assert.equal(full.envLabel, 'test')
  assert.equal(full.baseUrl, 'https://test.example.com/app')
  assert.equal(full.authSource, 'storage-state: auth.json')
  assert.deepEqual(full.scenarioTypes, ['content', 'custom-type'])
  // 空值不出现
  const empty = buildReport({ flow: { name: 'a' }, envLabel: '', baseUrl: '', scenarioTypes: [] })
  assert.equal(empty.envLabel, undefined)
  assert.equal(empty.scenarioTypes, undefined)
})

test('combineRepeatReports：环境标识与场景类型字段跨遍透传', () => {
  const { combineRepeatReports } = require('../dist/src/report.cjs')
  const mk = () => ({ ...baseReport(), reportName: 'a-prod', envLabel: 'test', scenarioTypes: ['content'] })
  const combined = combineRepeatReports([{ report: mk(), exitCode: 0 }, { report: mk(), exitCode: 0 }], 2)
  assert.equal(combined.report.reportName, 'a-prod')
  assert.equal(combined.report.envLabel, 'test')
  assert.deepEqual(combined.report.scenarioTypes, ['content'])
})

test('buildReport：description 从 flow 透传并 trim；空值不出现；combineRepeatReports 透传', () => {
  const { buildReport, combineRepeatReports } = require('../dist/src/report.cjs')
  assert.equal(buildReport({ flow: { name: 'a', description: '  测保存流程  ' } }).description, '测保存流程')
  assert.equal(buildReport({ flow: { name: 'a' } }).description, undefined)
  assert.equal(buildReport({ flow: { name: 'a', description: 'flow 文案' }, description: '覆盖文案' }).description, '覆盖文案')
  const combined = combineRepeatReports([
    { report: { ...baseReport(), description: '测保存流程' }, exitCode: 0 },
    { report: { ...baseReport(), description: '测保存流程' }, exitCode: 0 },
  ], 2)
  assert.equal(combined.report.description, '测保存流程')
})

test('perf 报告字段（perf 方案 F3）：按需出现——带 perf 透传、不带零变化', () => {
  const nav = { stepIndex: 2, url: 'http://127.0.0.1:9/login', ttfbMs: 41, fcpMs: 187, dclMs: 210, loadMs: 265, lcpMs: 198, resourceCount: 23, transferKB: 812, slowest: [{ url: 'http://127.0.0.1:9/app.js', ms: 142, kb: 501, type: 'script' }] }
  const withPerf = buildReport({ flow, pass: true, perf: { budget: { loadMs: 3000 }, clockDistorted: false, transferKBApprox: true, navigations: [nav] } })
  assert.deepEqual(withPerf.perf, { budget: { loadMs: 3000 }, clockDistorted: false, transferKBApprox: true, navigations: [nav] })
  const withoutPerf = buildReport({ flow, pass: true })
  assert.equal('perf' in withoutPerf, false, '不带 perf 的旧报告形状零变化')
})

test('combineRepeatReports：perf 取跨遍中位数并重算 violations（perf 方案 F3，Q1 判定口径按遍）', () => {
  const mkNav = (stepIndex, loadMs, extra = {}) => ({
    stepIndex, url: 'http://127.0.0.1:9/page', ttfbMs: 40, fcpMs: 180, dclMs: 200, loadMs, lcpMs: 190,
    resourceCount: 20, transferKB: 800, slowest: [{ url: 'http://127.0.0.1:9/app.js', ms: loadMs, kb: 500, type: 'script' }], ...extra,
  })
  const mkPerfReport = (navs) => buildReport({
    flow: { name: 'demo-flow', perf: { budget: { loadMs: 3000 } } },
    pass: true, perf: { budget: { loadMs: 3000 }, clockDistorted: false, transferKBApprox: false, navigations: navs },
  })
  // 中位数 3250 > 3000 → 重算出 violations；slowest 取 loadMs 中位那一遍
  const entries = [
    { report: mkPerfReport([mkNav(0, 2500)]), exitCode: 0 },
    { report: mkPerfReport([mkNav(0, 4000)]), exitCode: 0 },
    { report: mkPerfReport([mkNav(0, 5000)]), exitCode: 0 },
  ]
  const combined = combineRepeatReports(entries, 3)
  const perf = combined.report.perf
  assert.deepEqual(perf.budget, { loadMs: 3000 })
  assert.equal(perf.navigations.length, 1)
  assert.equal(perf.navigations[0].loadMs, 4000, '三遍取中位数')
  assert.deepEqual(perf.navigations[0].violations, [{ metric: 'loadMs', budget: 3000, actual: 4000 }])
  assert.equal(perf.navigations[0].slowest[0].ms, 4000, 'slowest 取中位遍明细')
  // 中位数达标 → violations 重算后为空
  const okEntries = [
    { report: mkPerfReport([mkNav(0, 2000)]), exitCode: 0 },
    { report: mkPerfReport([mkNav(0, 4000, { violations: [{ metric: 'loadMs', budget: 3000, actual: 4000 }] })]), exitCode: 1 },
  ]
  const okCombined = combineRepeatReports(okEntries, 2)
  assert.equal('violations' in okCombined.report.perf.navigations[0], false, '中位达标不保留单遍超标')
  // 遍数不一致（提前中止）对齐不上的条目丢弃
  const partial = combineRepeatReports([
    { report: mkPerfReport([mkNav(0, 2000), mkNav(3, 2000)]), exitCode: 0 },
    { report: mkPerfReport([mkNav(0, 4000)]), exitCode: 0 },
  ], 2)
  assert.deepEqual(partial.report.perf.navigations.map((nav) => nav.stepIndex), [0], '对齐不上的 stepIndex 丢弃')
  // clockDistorted / transferKBApprox 任一遍为真即为真
  const distorted = combineRepeatReports([
    { report: buildReport({ flow, pass: true, perf: { clockDistorted: false, transferKBApprox: false, navigations: [mkNav(0, 2000)] } }), exitCode: 0 },
    { report: buildReport({ flow, pass: true, perf: { clockDistorted: true, transferKBApprox: true, navigations: [mkNav(0, 4000)] } }), exitCode: 0 },
  ], 2)
  assert.equal(distorted.report.perf.clockDistorted, true)
  assert.equal(distorted.report.perf.transferKBApprox, true)
  // 无 perf 的 reports 回落：报告无 perf 字段（形状零变化）
  const legacy = combineRepeatReports([{ report: baseReport(), exitCode: 0 }, { report: baseReport(), exitCode: 0 }], 2)
  assert.equal('perf' in legacy.report, false)
})

test('combineRepeatReports：interaction 跨遍中位聚合 + violations 重算（perf V2 F-B），throttle 署名随第一遍保留（F-A）', () => {
  const mkNav = (stepIndex, loadMs) => ({
    stepIndex, url: 'http://127.0.0.1:9/page', ttfbMs: 40, fcpMs: 180, dclMs: 200, loadMs, lcpMs: 190,
    resourceCount: 20, transferKB: 800, slowest: [],
  })
  const mkItReport = (interaction, extraPerf = {}) => buildReport({
    flow: { name: 'demo-flow', perf: { budget: { loadMs: 3000, cls: 0.1, inpMs: 200 } } },
    pass: true,
    perf: { budget: { loadMs: 3000, cls: 0.1, inpMs: 200 }, clockDistorted: false, transferKBApprox: false, interaction, navigations: [mkNav(0, 2000)] },
    ...extraPerf,
  })
  // cls 取中位（0.02 / 0.04 / 0.2 → 0.04 达标）、inpMs 取中位（100 / 150 / 900 → 150 达标）、longTasks 中位取整
  const combined = combineRepeatReports([
    { report: mkItReport({ cls: 0.02, inpMs: 100, longTasks: 1 }), exitCode: 0 },
    { report: mkItReport({ cls: 0.04, inpMs: 150, longTasks: 2 }), exitCode: 0 },
    { report: mkItReport({ cls: 0.2, inpMs: 900, longTasks: 5 }), exitCode: 0 },
  ], 3)
  const it = combined.report.perf.interaction
  assert.equal(it.cls, 0.04)
  assert.equal(it.inpMs, 150)
  assert.equal(it.longTasks, 2)
  assert.equal('violations' in it, false, '中位达标不产 violations')
  // 中位超标 → 重算 violations
  const bad = combineRepeatReports([
    { report: mkItReport({ cls: 0.2, inpMs: 500, longTasks: 1 }), exitCode: 0 },
    { report: mkItReport({ cls: 0.4, inpMs: 700, longTasks: 2 }), exitCode: 0 },
  ], 2)
  assert.deepEqual(bad.report.perf.interaction.violations, [
    { metric: 'cls', budget: 0.1, actual: 0.3 },
    { metric: 'inpMs', budget: 200, actual: 600 },
  ])
  // 任一遍没采到（null）→ 整体丢弃（对齐丢弃沿用 V1 规则）
  const dropped = combineRepeatReports([
    { report: mkItReport({ cls: 0.02, inpMs: null, longTasks: 0 }), exitCode: 0 },
    { report: mkItReport(null), exitCode: 0 },
  ], 2)
  assert.equal(dropped.report.perf.interaction, null)
  // throttle 署名：各遍相同，随第一遍保留；未声明不出现（旧形状零变化）
  const throttled = combineRepeatReports([
    { report: mkItReport({ cls: 0.02, inpMs: 100, longTasks: 0 }, { throttle: { profile: 'slow-3g', latency: 400, download: 51200, upload: 51200 } }), exitCode: 0 },
    { report: mkItReport({ cls: 0.02, inpMs: 100, longTasks: 0 }, { throttle: { profile: 'slow-3g', latency: 400, download: 51200, upload: 51200 } }), exitCode: 0 },
  ], 2)
  assert.deepEqual(throttled.report.throttle, { profile: 'slow-3g', latency: 400, download: 51200, upload: 51200 })
})

test('perf.interaction 未采到挂 null（perf V2 F-B）：离屏 / evaluate 失败口径，budget 对 null 不判', () => {
  const withNull = buildReport({ flow, pass: true, perf: { budget: { cls: 0.1 }, clockDistorted: false, transferKBApprox: false, interaction: null, navigations: [{ stepIndex: 0, url: 'http://127.0.0.1:9/p', ttfbMs: 40, fcpMs: 180, dclMs: 200, loadMs: 265, lcpMs: 190, resourceCount: 20, transferKB: 800 }] } })
  assert.equal(withNull.perf.interaction, null)
})

test('transitions 报告字段（SPA软导航度量方案 F3）：按需出现——带 transition 透传、不带零变化', () => {
  const item = { stepIndex: 1, trigger: '#route-btn', settle: { selector: '.settings-panel' }, settleMs: 268 }
  const withTr = buildReport({ flow, pass: true, transitions: [item] })
  assert.deepEqual(withTr.transitions, [item])
  const withoutTr = buildReport({ flow, pass: true })
  assert.equal('transitions' in withoutTr, false, '不带 transition 的旧报告形状零变化')
})

test('combineRepeatReports：transitions 取跨遍中位数并重算 violation（SPA软导航度量方案 F3）', () => {
  const mkItem = (stepIndex, settleMs, extra = {}) => ({
    stepIndex, trigger: '#route-btn', settle: { quietMs: 300, selector: '.settings-panel' }, settleMs, ...extra,
  })
  const mkTrReport = (items) => buildReport({ flow: { name: 'demo-flow' }, pass: true, transitions: items })
  // 中位数 402 > budget 350 → violation 重算；trigger / settle 取第一遍声明
  const entries = [
    { report: mkTrReport([mkItem(1, 310, { budget: 350 })]), exitCode: 0 },
    { report: mkTrReport([mkItem(1, 380, { budget: 350, violation: { budget: 350, actual: 380 } })]), exitCode: 0 },
    { report: mkTrReport([mkItem(1, 450, { budget: 350, violation: { budget: 350, actual: 450 } })]), exitCode: 0 },
  ]
  const combined = combineRepeatReports(entries, 3)
  assert.equal(combined.report.transitions.length, 1)
  assert.equal(combined.report.transitions[0].settleMs, 380, '三遍取中位数')
  assert.deepEqual(combined.report.transitions[0].violation, { budget: 350, actual: 380 })
  assert.equal(combined.report.transitions[0].trigger, '#route-btn')
  // 中位达标 → violation 重算后消失；clockDistorted 任一遍为真即为真
  const okEntries = [
    { report: mkTrReport([mkItem(1, 200, { budget: 350 })]), exitCode: 0 },
    { report: mkTrReport([mkItem(1, 400, { budget: 350, clockDistorted: true, violation: { budget: 350, actual: 400 } })]), exitCode: 0 },
  ]
  const okCombined = combineRepeatReports(okEntries, 2)
  assert.equal('violation' in okCombined.report.transitions[0], false, '中位达标不保留单遍超标')
  assert.equal(okCombined.report.transitions[0].clockDistorted, true, 'clockDistorted 按或')
  // 遍数不一致（提前中止）对齐不上的条目丢弃
  const partial = combineRepeatReports([
    { report: mkTrReport([mkItem(1, 200), mkItem(2, 200)]), exitCode: 0 },
    { report: mkTrReport([mkItem(1, 300)]), exitCode: 0 },
  ], 2)
  assert.deepEqual(partial.report.transitions.map((item) => item.stepIndex), [1], '对齐不上的 stepIndex 丢弃')
  // 无 transition 的 reports 回落：报告无 transitions 字段（形状零变化）
  const legacy = combineRepeatReports([{ report: baseReport(), exitCode: 0 }, { report: baseReport(), exitCode: 0 }], 2)
  assert.equal('transitions' in legacy.report, false)
})
