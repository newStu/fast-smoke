'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const {
  COLUMN_REGISTRY,
  availableKeys,
  resolveColumns,
  buildRows,
  validateExportConfig,
  formatCell,
  verdictCell,
} = require('../dist/src/lib/reportExport.cjs')

function fakeReport(overrides = {}, stepsOverride) {
  return {
    kind: 'smoke-report', version: 1, flow: 'composer', target: 'testbed',
    pass: true, env: false, mode: 'batch', envChecks: [], failedStep: null,
    steps: stepsOverride !== undefined ? stepsOverride : [
      { index: 0, op: 'goto', ok: true, ms: 80, detail: 'goto ok', phase: 'setup' },
      { index: 1, op: 'assert', ok: true, ms: 12, detail: '#title 可见', phase: 'expected', label: '标题可见', message: '进入工作台后标题渲染' },
      { index: 2, op: 'assert', ok: true, ms: 9, detail: '#send 可用', phase: 'expected', label: '发送可用' },
    ],
    network: { total: 0, requests: [] }, consoleErrors: [],
    screenshots: ['smoke-out/tmp/composer/final.png'],
    trace: null, video: null, durationMs: 1234, ...overrides,
  }
}

test('reportExport：注册表分 flow 级 / 行级，availableKeys 按行模式过滤', () => {
  assert.ok(COLUMN_REGISTRY.length >= 20)
  const both = availableKeys('summary')
  const detail = availableKeys('detail')
  assert.ok(both.includes('flow') && both.includes('finalPng'))
  assert.equal(both.includes('label'), false, 'summary 不含行级键')
  assert.ok(detail.includes('label') && detail.includes('failPng'))
  assert.equal(detail.length > both.length, true)
})

test('reportExport：resolveColumns——简写 / 对象 / 非法键报错带合法清单', () => {
  const ok = resolveColumns(['flow', { label: '耗时(s)', value: 'durationMs', format: 'seconds' }, 'pass'], 'detail')
  assert.equal(ok.ok, true)
  assert.deepEqual(ok.columns, [
    { key: 'flow', label: '用例' },
    { key: 'durationMs', label: '耗时(s)', format: 'seconds' },
    { key: 'pass', label: '结果' },
  ])
  const unknown = resolveColumns(['flow', 'nope'], 'detail')
  assert.equal(unknown.ok, false)
  assert.match(unknown.error, /未知列键「nope」/)
  assert.match(unknown.error, /detail 行模式可用/)
  const rowLevelInSummary = resolveColumns(['label'], 'summary')
  assert.equal(rowLevelInSummary.ok, false)
  assert.match(rowLevelInSummary.error, /只在 detail 行模式可用/)
  const imageFormat = resolveColumns([{ value: 'finalPng', format: 'seconds' }], 'detail')
  assert.equal(imageFormat.ok, false)
  assert.match(imageFormat.error, /不支持 format/)
  assert.equal(resolveColumns([], 'detail').ok, false)
  assert.equal(resolveColumns([{ nope: 1 }], 'detail').ok, false)
})

test('reportExport：buildRows detail——只收 expected 段 + 失败步；失败步不重复；回退全部步骤', () => {
  const rows = buildRows(fakeReport(), 'detail')
  assert.equal(rows.length, 2) // 两个 expected 步
  assert.equal(rows[0].cells.label, '标题可见')
  assert.equal(rows[0].cells.flow, 'composer')
  assert.equal(rows[0].image.finalPng, 'smoke-out/tmp/composer/final.png')
  assert.equal(rows[0].image.failPng, null)

  const failed = fakeReport({ failedStep: 1, pass: false, screenshots: ['smoke-out/tmp/composer/final.png', 'smoke-out/tmp/composer/fail-step1.png'] }, [
    { index: 0, op: 'goto', ok: true, ms: 80, detail: 'goto ok', phase: 'setup' },
    { index: 1, op: 'assert', ok: false, ms: 12, detail: '#title 未找到', phase: 'expected', label: '标题可见', reason: 'no-match' },
  ])
  const failedRows = buildRows(failed, 'detail')
  assert.equal(failedRows.length, 1, '失败步本身是 expected 段，不重复')
  assert.equal(failedRows[0].cells.ok, 'fail')
  assert.equal(failedRows[0].cells.detail, 'no-match · #title 未找到')
  assert.equal(failedRows[0].image.failPng, 'smoke-out/tmp/composer/fail-step1.png')

  const failedSetup = fakeReport({ failedStep: 0, pass: false }, [
    { index: 0, op: 'goto', ok: false, ms: 80, detail: '导航超时', phase: 'setup', reason: 'timeout' },
    { index: 1, op: 'assert', ok: true, ms: 12, detail: '#send 可用', phase: 'expected' },
  ])
  const setupRows = buildRows(failedSetup, 'detail')
  assert.equal(setupRows.length, 2, '失败 setup 步补进表')
  assert.equal(setupRows[0].cells.op, 'goto')

  const noExpected = buildRows(fakeReport({}, [
    { index: 0, op: 'log', ok: true, ms: 1, detail: 'hello', phase: 'steps' },
  ]), 'detail')
  assert.equal(noExpected.length, 1, '无 expected 无失败 → 回退全部步骤')
})

test('reportExport：buildRows summary——flow 汇总单行；env 报告 verdict 为 env-error', () => {
  const rows = buildRows(fakeReport({ envLabel: 'test', scenarioTypes: ['content', 'interaction'] }), 'summary')
  assert.equal(rows.length, 1)
  assert.equal(rows[0].cells.pass, 'pass')
  assert.equal(rows[0].cells.envLabel, 'test')
  assert.equal(rows[0].cells.scenarioTypes, 'content,interaction')
  assert.equal(rows[0].cells.finalPng, 'smoke-out/tmp/composer/final.png')

  const envRows = buildRows(fakeReport({ env: true, pass: false }), 'summary')
  assert.equal(envRows[0].cells.pass, 'env-error')
  assert.equal(envRows[0].cells.finalPng, null, 'env 报告无 final 截图')
})

test('reportExport：validateExportConfig——kind/version/列校验；缺省 style= data-table rows= detail', () => {
  const ok = validateExportConfig({
    kind: 'smoke-export', version: 1,
    html: { style: 'data-table', rows: 'summary', columns: ['flow', { label: '耗时(s)', value: 'durationMs', format: 'seconds' }] },
  })
  assert.equal(ok.ok, true)
  assert.deepEqual(ok.config, { style: 'data-table', rows: 'summary', template: null, columns: [
    { key: 'flow', label: '用例' },
    { key: 'durationMs', label: '耗时(s)', format: 'seconds' },
  ] })
  const bare = validateExportConfig({ kind: 'smoke-export', version: 1 })
  assert.equal(bare.ok, true)
  assert.equal(bare.config.style, 'data-table')
  assert.equal(bare.config.rows, 'detail')
  assert.equal(bare.config.columns, null)
  assert.equal(validateExportConfig({ kind: 'other', version: 1 }).ok, false)
  assert.equal(validateExportConfig({ kind: 'smoke-export', version: 2 }).ok, false)
  const badCol = validateExportConfig({ kind: 'smoke-export', version: 1, html: { columns: ['nope'] } })
  assert.equal(badCol.ok, false)
  assert.match(badCol.error, /未知列键/)
  const badStyle = validateExportConfig({ kind: 'smoke-export', version: 1, html: { style: 'xlsx' } })
  assert.equal(badStyle.ok, false)
  assert.match(badStyle.error, /data-table/)
})

test('reportExport：formatCell / verdictCell', () => {
  const def = COLUMN_REGISTRY.find((d) => d.key === 'durationMs')
  assert.equal(formatCell(def, 1234, 'seconds'), '1.2')
  assert.equal(formatCell(def, 1234, null), '1234')
  assert.equal(formatCell(def, null, null), '')
  assert.deepEqual(verdictCell('pass'), { text: '通过', tone: 'good' })
  assert.deepEqual(verdictCell('env-error'), { text: '环境错误', tone: 'warn' })
  assert.deepEqual(verdictCell('fail'), { text: '未通过', tone: 'bad' })
})

test('perf 列（perf 方案 F3）：reportOptional——无 perf 不进缺省列集，显式指定仍可用；buildRows 出可读结论', () => {
  // 不传 report（错误清单等场景）也不含 perf
  assert.equal(availableKeys('summary').includes('perf'), false)
  assert.equal(availableKeys('detail').includes('perf'), false)
  // 报告无 perf → 不进缺省列集
  const noPerfReport = { flow: 'a', pass: true }
  assert.equal(availableKeys('summary', noPerfReport).includes('perf'), false)
  // 报告带 perf → 进缺省列集
  const perfReport = {
    flow: 'a', pass: true,
    perf: { budget: { loadMs: 3000 }, clockDistorted: false, transferKBApprox: false, navigations: [{ stepIndex: 0, url: 'http://x/', ttfbMs: 40, fcpMs: 180, dclMs: 200, loadMs: 250, lcpMs: 190, resourceCount: 20, transferKB: 800 }] },
  }
  assert.equal(availableKeys('summary', perfReport).includes('perf'), true)
  // 显式指定 perf 列：无 perf 数据也合法（单元格留空）
  const explicit = resolveColumns(['flow', 'perf'], 'summary')
  assert.equal(explicit.ok, true)
  // buildRows：可读结论
  assert.equal(buildRows(perfReport, 'summary')[0].cells.perf, '1 次导航全达标')
  const violated = {
    flow: 'a', pass: false,
    perf: { budget: { loadMs: 3000 }, clockDistorted: false, transferKBApprox: false, navigations: [
      { stepIndex: 0, url: 'http://x/', loadMs: 3412, violations: [{ metric: 'loadMs', budget: 3000, actual: 3412 }] },
      { stepIndex: 2, url: 'http://y/', loadMs: 100 },
    ] },
  }
  assert.equal(buildRows(violated, 'summary')[0].cells.perf, '超标 1/2（#0 loadMs=3412>3000）')
  // 无 perf 的报告该格为空
  assert.equal(buildRows(noPerfReport, 'summary')[0].cells.perf, null)
})

test('transitions 列（SPA软导航度量方案 F3）：reportOptional——无 transition 不进缺省列集，显式指定仍可用；buildRows 出可读结论', () => {
  assert.equal(availableKeys('summary').includes('transitions'), false)
  const noTrReport = { flow: 'a', pass: true }
  assert.equal(availableKeys('summary', noTrReport).includes('transitions'), false)
  const trReport = {
    flow: 'a', pass: true,
    transitions: [{ stepIndex: 1, trigger: '#route-btn', settle: { selector: '.settings-panel' }, settleMs: 268 }],
  }
  assert.equal(availableKeys('summary', trReport).includes('transitions'), true)
  const explicit = resolveColumns(['flow', 'transitions'], 'summary')
  assert.equal(explicit.ok, true)
  assert.equal(buildRows(trReport, 'summary')[0].cells.transitions, '1 次过渡全达标')
  const violated = {
    flow: 'a', pass: false,
    transitions: [
      { stepIndex: 1, trigger: '#route-btn', settle: { selector: '.s' }, settleMs: 268 },
      { stepIndex: 3, trigger: '#nav', settle: { quietMs: 500 }, settleMs: 2400, budget: 2000, violation: { budget: 2000, actual: 2400 } },
    ],
  }
  assert.equal(buildRows(violated, 'summary')[0].cells.transitions, '超标 1/2（#3 settleMs=2400>2000）')
  assert.equal(buildRows(noTrReport, 'summary')[0].cells.transitions, null)
})
