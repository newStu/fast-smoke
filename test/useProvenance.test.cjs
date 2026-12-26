'use strict'
/**
 * use 展开溯源与数据档报告测试（场景探测方案 F5）：
 * - expandFlowSteps provenance：与展开后数组逐位对齐、同参相邻 use 条目各算一档（seq 递增）、
 *   非 use 条目是 null、节点 meta.probe 透传、setup / steps 分列；
 * - runFlow 集成：fake 执行器跑 use 展开流 → report.steps 记录带 use / useSeq / useParams / useMeta；
 * - 报告渲染：数据档汇总块（组头 X/N 档 / 每档参数与 ✓✗ / probe 配方标注）与无 use 记录零变化。
 */
const { test } = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { expandFlowSteps, mergeStepLibraries } = require('../dist/src/lib/stepLibrary.cjs')
const { runFlow } = require('../dist/src/engine.cjs')
const { defineAdapter } = require('../dist/src/executor.cjs')
const { renderUseDataSetSummary } = require('../dist/src/lib/reportHtml.cjs')

const LIBRARY = {
  kind: 'smoke-steps',
  version: 1,
  steps: {
    'fill-box': {
      description: '填充输入',
      params: { selector: null, caseValue: '默认值' },
      meta: { probe: { recipeId: 'input-text-basics', patternId: 'input-text', selector: '#box' } },
      steps: [{ op: 'input', target: '${selector}', value: '${caseValue}', clear: true }],
    },
    'click-it': {
      description: '点一下',
      steps: [{ op: 'click', target: 'text=按钮' }],
    },
  },
}

function flowOf(steps) {
  return { kind: 'smoke-flow', version: 1, name: 'prov', steps }
}

test('expandFlowSteps provenance：逐位对齐 + 同参相邻 use 各算一档 + meta 透传', () => {
  const merged = mergeStepLibraries([{ path: 'x.steps.json', lib: LIBRARY }])
  assert.strictEqual(merged.ok, true)
  const flow = flowOf([
    { op: 'goto', path: '/' },
    { use: 'fill-box', selector: '#a', caseValue: '档一' },
    { use: 'fill-box', selector: '#a', caseValue: '档二' },
    { use: 'click-it' },
    { op: 'log', message: 'end' },
  ])
  const expanded = expandFlowSteps(flow, merged.library, {})
  assert.strictEqual(expanded.ok, true, JSON.stringify(expanded.errors))
  const prov = expanded.provenance.steps
  // 展开后：goto + fill-box(3 op→1) + fill-box + click + log = 5 位
  assert.strictEqual(prov.length, expanded.flow.steps.length)
  assert.strictEqual(prov[0], null, '裸 op 无溯源')
  assert.strictEqual(prov[1].use, 'fill-box')
  assert.strictEqual(prov[1].seq, 1)
  assert.strictEqual(prov[1].params.caseValue, '档一')
  assert.strictEqual(prov[2].seq, 2, '同参相邻 use 条目也算两档（seq 递增）')
  assert.strictEqual(prov[2].params.caseValue, '档二')
  assert.strictEqual(prov[3].use, 'click-it')
  assert.strictEqual(prov[3].meta, undefined, '无 meta 的节点不带 meta')
  assert.strictEqual(prov[4], null)
  assert.deepStrictEqual(expanded.provenance.setup, [])
  // meta.probe 透传
  assert.deepStrictEqual(prov[1].meta, { probe: { recipeId: 'input-text-basics', patternId: 'input-text', selector: '#box' } })
})

// ── runFlow 集成：fake 执行器 ──────────────────────────────────────

function makeHarness() {
  const calls = []
  const { EXECUTOR_METHODS } = require('../dist/src/executor.cjs')
  const executor = {}
  for (const method of EXECUTOR_METHODS) {
    executor[method] = (op) => {
      calls.push(op)
      if (method === 'screenshotTo') return 'shot'
      return 'ok'
    }
  }
  executor.getNetworkSummary = () => ({ total: 0, requests: [] })
  executor.getConsoleErrors = () => []
  executor.dispose = () => {}
  return { calls, factory: () => executor }
}

async function runWithProvenance(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-prov-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const adapter = defineAdapter({ name: 'fake', async preflight() { return [] }, async launch() { return { page: {}, close: async () => {} } } })
  const harness = makeHarness()
  const flow = flowOf([
    { use: 'fill-box', selector: '#a', caseValue: '档一' },
    { use: 'fill-box', selector: '#b' },
  ])
  const merged = mergeStepLibraries([{ path: 'x.steps.json', lib: LIBRARY }])
  const expanded = expandFlowSteps(flow, merged.library, {})
  assert.strictEqual(expanded.ok, true)
  const result = await runFlow(expanded.flow, {
    adapter,
    cwd: tmp,
    outDir: path.join(tmp, 'smoke-out'),
    stream: { write: () => {} },
    heartbeatMs: 0,
    retryDelayMs: 5,
    executorFactory: harness.factory,
    stepProvenance: [...expanded.provenance.setup, ...expanded.provenance.steps],
  })
  return { report: result.report }
}

test('runFlow：use 展开步骤的 record 带 use / useSeq / useParams / useMeta', async (t) => {
  const { report } = await runWithProvenance(t)
  assert.strictEqual(report.pass, true, JSON.stringify(report.steps))
  const useRecords = report.steps.filter((s) => s.use)
  assert.strictEqual(useRecords.length, 2)
  assert.strictEqual(useRecords[0].use, 'fill-box')
  assert.strictEqual(useRecords[0].useSeq, 1)
  assert.strictEqual(useRecords[0].useParams.caseValue, '档一')
  assert.strictEqual(useRecords[0].useMeta.probe.recipeId, 'input-text-basics')
  assert.strictEqual(useRecords[1].useSeq, 2)
  assert.strictEqual(useRecords[1].useParams.caseValue, '默认值', '首档默认进 useParams')
  // 本 flow 全由 use 条目组成——每条步骤都带溯源；裸 op 无溯源由纯函数用例覆盖
  assert.ok(report.steps.every((s) => s.use && typeof s.useSeq === 'number'))
})

test('数据档汇总渲染：组头 X/N 档 + 每档参数 + probe 配方标注；无 use 记录零变化', () => {
  const steps = [
    { index: 0, op: 'goto', ok: true, ms: 1, phase: 'steps', detail: '' },
    { index: 1, op: 'input', ok: true, ms: 1, phase: 'steps', detail: '', use: 'fill-box', useSeq: 1, useParams: { selector: '#a', caseValue: '档一' }, useMeta: { probe: { recipeId: 'input-text-basics' } } },
    { index: 2, op: 'input', ok: false, ms: 1, phase: 'steps', detail: '', reason: 'assert-mismatch', use: 'fill-box', useSeq: 2, useParams: { selector: '#a', caseValue: '超长256字' }, useMeta: { probe: { recipeId: 'input-text-basics' } } },
  ]
  const html = renderUseDataSetSummary(steps)
  assert.ok(html.includes('data-dataset-summary="1"'))
  assert.ok(html.includes('1/2'), '组头过 X/N 档: ' + html)
  assert.ok(html.includes('input-text-basics'), 'probe 配方标注')
  assert.ok(html.includes('档 #1') && html.includes('档 #2'))
  assert.ok(html.includes('assert-mismatch'), '失败档带失败原因')
  // 无 use 记录 → 空串（旧报告渲染零变化）
  assert.strictEqual(renderUseDataSetSummary([{ index: 0, op: 'goto', ok: true, ms: 1, phase: 'steps', detail: '' }]), '')
  assert.strictEqual(renderUseDataSetSummary([]), '')
})
