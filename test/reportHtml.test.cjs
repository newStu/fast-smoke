'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { escapeHtml, safeImageDataUri, renderRunReportHtml } = require('../src/lib/reportHtml.cjs')

const PNG_URI = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg=='
const baseReport = (overrides = {}) => ({
  kind: 'smoke-report',
  version: 1,
  flow: 'demo-flow',
  target: 'testbed',
  pass: true,
  env: false,
  mode: 'batch',
  envChecks: [],
  failedStep: null,
  steps: [
    { index: 0, op: 'goto', ok: true, ms: 10, detail: 'goto ok', phase: 'steps' },
    { index: 1, op: 'assert', ok: false, ms: 5, detail: 'assert mismatch', phase: 'steps', reason: 'assert-mismatch', expected: 'a', actual: 'b' },
  ],
  network: { total: 0, requests: [] },
  consoleErrors: [],
  screenshots: ['smoke-out/demo-flow/final.png'],
  trace: null,
  video: null,
  durationMs: 1234,
  ...overrides,
})

test('escapeHtml：五类字符全转义', () => {
  assert.equal(escapeHtml('<img src=x onerror="a\'&">'), '&lt;img src=x onerror=&quot;a&#39;&amp;&quot;&gt;')
})

test('safeImageDataUri：只放行 png data URI', () => {
  assert.equal(safeImageDataUri(PNG_URI), PNG_URI)
  assert.equal(safeImageDataUri('data:image/svg+xml;base64,AAAA'), null)
  assert.equal(safeImageDataUri('http://x/y.png'), null)
  assert.equal(safeImageDataUri('data:image/png;base64,><script>'), null)
  assert.equal(safeImageDataUri(123), null)
})

test('renderRunReportHtml：通过场景含场景表格 / 截图 data URI / 步骤明细', () => {
  const html = renderRunReportHtml(baseReport(), { images: { 'smoke-out/demo-flow/final.png': PNG_URI }, generatedAt: '2026-12-19T08:00:00.000Z' })
  assert.match(html, /demo-flow 冒烟报告/)
  assert.match(html, /✓ 全部通过/)
  assert.match(html, new RegExp('src="' + PNG_URI.replace(/[+]/g, '\\+') + '"'))
  assert.match(html, /冒烟场景表格/)
  assert.match(html, /步骤明细/)
  assert.match(html, /assert-mismatch/)
  assert.match(html, /expected: &quot;a&quot; · actual: &quot;b&quot;/)
  assert.match(html, /未录制/)
  assert.match(html, /2026-12-19 08:00/)
  assert.match(html, /lightbox|滚轮缩放/)
})

test('renderRunReportHtml：失败场景带失败步徽章；env 场景展示环境清单且无步骤表', () => {
  const failHtml = renderRunReportHtml(baseReport({ pass: false, failedStep: 1 }))
  assert.match(failHtml, /✕ 存在失败步/)
  assert.match(failHtml, /失败步 <span class="mono">#1/)
  const envHtml = renderRunReportHtml(baseReport({
    env: true,
    pass: false,
    steps: [],
    envChecks: [{ check: 'agent-service 在线', ok: false, hint: 'fetch failed' }],
  }))
  assert.match(envHtml, /环境挡板/)
  assert.match(envHtml, /环境预检清单/)
  assert.match(envHtml, /fetch failed/)
  assert.doesNotMatch(envHtml, /步骤明细/)
})

test('renderRunReportHtml：返回列表按钮 + 多图并排（.shots）+ 全宽响应式', () => {
  const html = renderRunReportHtml(baseReport({
    screenshots: ['smoke-out/demo-flow/a.png', 'smoke-out/demo-flow/b.png'],
  }), {
    images: {
      'smoke-out/demo-flow/a.png': PNG_URI,
      'smoke-out/demo-flow/b.png': 'data:image/png;base64,AAAA',
    },
  })
  assert.match(html, /class="back" href="\.\.\/\.\.\/\.\.\/"/)
  assert.match(html, /← 返回列表/)
  assert.match(html, /querySelector\('a\.back'\)/)
  assert.match(html, /\/reports\//)
  assert.match(html, /class="shots"/)
  assert.equal((html.match(/class="thumb"/g) || []).length, 2)
  assert.match(html, /img\.thumb \{ display:block; width:140px;/) // 缩略图收小（点开放大看原图）
  assert.doesNotMatch(html, /max-width:1080px/)
  assert.match(html, /@media \(max-width: 760px\)/)
  assert.match(html, /data-label="场景名称"/)
})

test('renderRunReportHtml：无 data URI 的截图跳过；videoSrc 有值时渲染视频标签', () => {
  const html = renderRunReportHtml(baseReport({ video: 'smoke-out/demo-flow/video.webm' }), {
    images: { 'smoke-out/demo-flow/final.png': 'not-a-uri' },
    videoSrc: 'demo-flow/video.webm',
  })
  assert.match(html, /无截图/)
  assert.match(html, /<video controls src="demo-flow\/video\.webm">/)
  assert.match(html, /vrow/) // 变速条
  assert.match(html, /playbackRate = 0\.5/)
})

test('renderRunReportHtml：报告内字符串全部转义（注入不成立）', () => {
  const html = renderRunReportHtml(baseReport({
    flow: '<script>alert(1)</script>',
    steps: [{ index: 0, op: 'log', ok: true, ms: 1, detail: '<b>x</b>', phase: 'steps' }],
  }))
  assert.doesNotMatch(html, /<script>alert/)
  assert.match(html, /&lt;script&gt;/)
})
