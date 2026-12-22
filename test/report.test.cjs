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
