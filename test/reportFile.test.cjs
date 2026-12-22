'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { writeRunReportHtml, collectFlowReports } = require('../dist/src/lib/reportFile.cjs')

test('reportFile：同一 flow 多份报告同页（按时间排序、当前默认选中）；不同 flow 不混入', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-report-file-'))
  t.after(() => { try { fs.rmSync(root, { recursive: true, force: true }) } catch (_err) { /* ignore */ } })
  const outDir = path.join(root, 'smoke-out')
  fs.mkdirSync(path.join(outDir, 'demo-test'), { recursive: true })
  fs.writeFileSync(path.join(outDir, 'demo-test', 'a.png'), Buffer.from('png'))
  const report = (over) => ({
    kind: 'smoke-report', version: 1, flow: 'demo-flow', target: 'testbed', pass: true, env: false, mode: 'batch',
    envChecks: [], failedStep: null, steps: [{ index: 0, op: 'log', ok: true, ms: 1, detail: '测一下保存流程', phase: 'steps' }],
    network: { total: 0, requests: [] }, consoleErrors: [], screenshots: [], trace: null, video: null, durationMs: 100, ...over,
  })
  const current = report({ reportName: 'demo-test', envLabel: 'test', screenshots: ['smoke-out/demo-test/a.png'] })
  const older = report({ reportName: 'demo-pre', envLabel: 'pre', pass: false })
  const other = report({ flow: 'other-flow', reportName: 'other-flow' })
  fs.writeFileSync(path.join(outDir, 'demo-pre.json'), JSON.stringify(older))
  fs.writeFileSync(path.join(outDir, 'other-flow.json'), JSON.stringify(other))
  fs.utimesSync(path.join(outDir, 'demo-pre.json'), new Date(2026, 11, 21, 1), new Date(2026, 11, 21, 1))

  const collected = collectFlowReports(current, { cwd: root, outDir })
  assert.equal(collected.length, 2)
  assert.deepEqual(collected.map((r) => r.reportName), ['demo-pre', 'demo-test'])

  const target = writeRunReportHtml(current, { cwd: root, outDir })
  assert.ok(fs.existsSync(target))
  const html = fs.readFileSync(target, 'utf8')
  assert.match(html, /同一 flow 共 2 份报告/)
  assert.equal((html.match(/class="scene-row/g) || []).length, 2)
  assert.match(html, /<title>demo-flow 冒烟报告<\/title>/)
  assert.match(html, /data:image\/png;base64,/)
  assert.equal(html.includes('other-flow'), false)
  // 当前报告在末尾（旧→新），默认选中 index 1；另一份面板隐藏
  assert.match(html, /class="scene-row active" data-report-idx="1"/)
  assert.match(html, /data-report-panel="0" hidden>/)
  assert.match(html, /data-report-panel="1">/)
})
