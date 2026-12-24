'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { renderDataTableHtml } = require('../dist/src/lib/exportHtml.cjs')
const { resolveColumns, buildRows, availableKeys } = require('../dist/src/lib/reportExport.cjs')

// 1x1 PNG（真字节，做缩略图内嵌）
const PNG_BYTES = Buffer.from('89504e470d0a1a0a0000000d494844520000000100000001080600000' + '01f15c4890000000d49444154789c626001000000ffff03000006000557bfabd40000000049454e44ae426082', 'hex')

function tempDirWithShot(t, shotRel) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-export-'))
  const abs = path.join(dir, shotRel.split('/').join(path.sep))
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, PNG_BYTES)
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('exportHtml：自包含页面——内嵌 JSON 数据 + 去重图片 + 列管理器脚本；</script> 安全转义', (t) => {
  const cwd = tempDirWithShot(t, 'smoke-out/tmp/composer/final.png')
  const report = {
    kind: 'smoke-report', version: 1, flow: 'composer</script>', target: 'testbed',
    pass: true, env: false, mode: 'batch', failedStep: null, durationMs: 1234,
    steps: [
      { index: 0, op: 'assert', ok: true, ms: 12, detail: '#title 可见', phase: 'expected', label: '标题可见', message: '标题渲染' },
      { index: 1, op: 'assert', ok: true, ms: 9, detail: '#send 可用', phase: 'expected', label: '发送可用' },
    ],
    screenshots: ['smoke-out/tmp/composer/final.png'],
    trace: null, video: null,
  }
  const columns = resolveColumns(availableKeys('detail'), 'detail').columns
  const html = renderDataTableHtml(report, {
    cwd, columns, rows: buildRows(report, 'detail'), rowMode: 'detail',
    reportBase: 'composer', generatedAt: '2026-12-24T00:00:00.000Z',
  })
  assert.match(html, /<!doctype html>/)
  assert.match(html, /冒烟数据表/)
  assert.match(html, /id="colBtn"/)
  assert.match(html, /id="colMenu"/)
  assert.match(html, /smokeExport:/)
  assert.match(html, /"reportBase":"composer"/)
  assert.match(html, /"label":"标题可见"/)
  assert.ok(html.includes('data:image/png;base64,'), '截图内嵌 data URI')
  // 图片去重：两个明细行共用同一 finalPng → data URI 只出现一次
  assert.equal(html.split('data:image/png;base64,').length - 1, 1)
  // </script> 注入安全：flow 名里的 `<` 被转义为 \u003c（危险序列 `</script` 被拆散）
  assert.ok(html.includes('"composer\\u003c/script>"'), 'flow 名的 </script> 序列已拆散')
  assert.equal((html.match(/<script>/g) || []).length, 2, '只有主题预读与数据脚本两个 script 块')
})

test('exportHtml：单行 summary 与空截图行——无图列渲染为空占位不炸', (t) => {
  const cwd = tempDirWithShot(t, 'smoke-out/tmp/composer/final.png')
  const report = {
    kind: 'smoke-report', version: 1, flow: 'composer', target: 'testbed',
    pass: false, env: false, mode: 'batch', failedStep: 0, durationMs: 10,
    steps: [{ index: 0, op: 'goto', ok: false, ms: 5, detail: '导航超时', phase: 'setup', reason: 'timeout' }],
    screenshots: [], trace: null, video: null,
  }
  const columns = resolveColumns(['flow', 'pass', 'failedStep', 'durationMs', 'finalPng', 'failPng'], 'detail').columns
  const html = renderDataTableHtml(report, {
    cwd, columns, rows: buildRows(report, 'detail'), rowMode: 'detail',
    reportBase: 'composer', generatedAt: '2026-12-24T00:00:00.000Z',
  })
  assert.match(html, /"failedStep":0/)
  assert.ok(!html.includes('data:image'), '无截图文件 → 不内嵌图片（渲染端占位）')
  assert.match(html, /"failPng":null/)
})
