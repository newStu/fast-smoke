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

test('exportHtml：加载性能列（perf 方案 F3）——无 perf 的 flow 缺省列集不出现，带 perf 出现且结论进表', (t) => {
  const cwd = tempDirWithShot(t, 'smoke-out/tmp/perf/final.png')
  const shots = ['smoke-out/tmp/perf/final.png']
  const base = {
    kind: 'smoke-report', version: 1, flow: 'perf-demo', target: 'testbed',
    pass: true, env: false, mode: 'batch', failedStep: null, durationMs: 1234,
    steps: [{ index: 0, op: 'goto', ok: true, ms: 120, detail: 'goto ok', phase: 'steps' }],
    screenshots: shots, trace: null, video: null,
  }
  // 无 perf：缺省列集（不传 report）不含 perf 列
  const noPerfColumns = resolveColumns(availableKeys('summary'), 'summary').columns
  assert.equal(noPerfColumns.some((c) => c.key === 'perf'), false)
  const noPerfHtml = renderDataTableHtml(base, {
    cwd, columns: noPerfColumns, rows: buildRows(base, 'summary'), rowMode: 'summary',
    reportBase: 'perf-demo', generatedAt: '2026-12-25T00:00:00.000Z',
  })
  assert.ok(!noPerfHtml.includes('加载性能'), '无 perf 的 flow 不出现加载列')
  // 带 perf：缺省列集出现 perf 列，HTML 数据里有可读结论
  const withPerf = {
    ...base,
    perf: { budget: { loadMs: 3000 }, clockDistorted: false, transferKBApprox: true, navigations: [
      { stepIndex: 0, url: 'http://127.0.0.1:9/page', ttfbMs: 40, fcpMs: 180, dclMs: 200, loadMs: 250, lcpMs: 190, resourceCount: 20, transferKB: 800, slowest: [{ url: 'http://127.0.0.1:9/app.js', ms: 120, kb: 500, type: 'script' }] },
    ] },
  }
  const perfColumns = resolveColumns(availableKeys('summary', withPerf), 'summary').columns
  assert.equal(perfColumns.some((c) => c.key === 'perf'), true)
  const perfHtml = renderDataTableHtml(withPerf, {
    cwd, columns: perfColumns, rows: buildRows(withPerf, 'summary'), rowMode: 'summary',
    reportBase: 'perf-demo', generatedAt: '2026-12-25T00:00:00.000Z',
  })
  assert.ok(perfHtml.includes('加载性能'), '带 perf 的 flow 出现加载列')
  assert.ok(perfHtml.includes('1 次导航全达标'), '可读结论进表')
})

test('exportHtml：V2 复制弹窗——按钮 / 弹窗 / 拖拽与 execCommand 复制脚本进页面；勾选与排序只影响本次复制', (t) => {
  const cwd = tempDirWithShot(t, 'smoke-out/tmp/composer/final.png')
  const report = {
    kind: 'smoke-report', version: 1, flow: 'composer', target: 'testbed',
    pass: true, env: false, mode: 'batch', failedStep: null, durationMs: 1234,
    steps: [{ index: 0, op: 'assert', ok: true, ms: 12, phase: 'expected', label: '标题可见', message: '标题渲染' }],
    screenshots: ['smoke-out/tmp/composer/final.png'],
    trace: null, video: null,
  }
  const columns = resolveColumns(availableKeys('detail', report), 'detail').columns
  const html = renderDataTableHtml(report, {
    cwd, columns, rows: buildRows(report, 'detail'), rowMode: 'detail',
    reportBase: 'composer', generatedAt: '2026-12-26T00:00:00.000Z',
    siblingHref: 'composer.report.full.html',
  })
  // V2 双产物互链与页头
  assert.match(html, /class="jump" href="composer\.report\.full\.html"/, '完整报告跳转按钮（带 siblingHref 才渲染）')
  assert.match(html, /class="pagehead"/, '页头（标题 + 日期 + 行粒度）')
  assert.match(html, /class="tbox"/, '表格外包滚动容器（粘性表头）')
  assert.ok(html.includes('position:sticky;top:0'), '粘性表头样式')
  assert.ok(html.includes('nth-child(even)'), '斑马纹样式')
  // 弹窗骨架与入口
  assert.match(html, /id="copyBtn"/, '复制按钮')
  assert.match(html, /id="dlg"/, '弹窗遮罩')
  assert.match(html, /id="cl"/, '列清单容器')
  assert.match(html, /id="dlgOk"/, '确定按钮')
  assert.match(html, /id="dlgTitle" checked/, '含标题勾选框（默认勾上）')
  assert.match(html, /esc\(DATA\.title\)/, '标题进复制 HTML（用例名 + 日期行）')
  assert.match(html, /只影响本次复制/, '弹窗提示不写 localStorage')
  // 拖拽与复制机制标记
  assert.match(html, /draggable="true"/, '列表项可拖拽')
  assert.match(html, /dragover/, 'dragover 实时挪 DOM 排序')
  assert.match(html, /execCommand\("copy"\)/, '用户手势内 execCommand copy')
  assert.match(html, /buildClipTable/, '离屏表格拼装函数')
  assert.match(html, /clipVerdictText/, 'verdict 文本映射（与页面渲染同源）')
  assert.ok(html.includes("'<td><img src=\"' + DATA.images[imgKey] + '\"></td>'"), '复制表图片列拼接精确形状（img data URI 进复制表）')
  // 复制表不持久化：无新的 localStorage 写键（列管理器原键保留）
  assert.equal((html.match(/localStorage\.setItem/g) || []).length, 1, '只有列管理器一处 setItem')
})
