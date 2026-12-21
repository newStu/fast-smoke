'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { extractProblems, renderFeatureReportHtml } = require('../dist/src/lib/featureHtml.cjs')

const PNG_URI = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg=='
const passReport = (flow, overrides = {}) => ({
  kind: 'smoke-report', version: 1, flow, target: 'testbed', pass: true, env: false, mode: 'batch',
  envChecks: [], failedStep: null, steps: [{ index: 0, op: 'goto', ok: true, ms: 10, detail: 'goto ok', phase: 'steps' }],
  network: { total: 0, requests: [] }, consoleErrors: [], screenshots: [`smoke-out/${flow}/final.png`],
  trace: null, video: null, durationMs: 1500, ...overrides,
})

test('extractProblems：失败步 / 环境挡板 / stalled / console 报错 / 多余失败步', () => {
  assert.deepEqual(extractProblems(passReport('ok-flow')), [])
  const fail = extractProblems(passReport('bad-flow', {
    pass: false,
    failedStep: 1,
    steps: [
      { index: 0, op: 'goto', ok: true, ms: 1, detail: '', phase: 'steps' },
      { index: 1, op: 'assert', ok: false, ms: 2, detail: '', phase: 'steps', reason: 'assert-mismatch', expected: 'a', actual: 'b' },
      { index: 2, op: 'click', ok: false, ms: 3, detail: '', phase: 'steps', reason: 'not-found' },
    ],
    stalled: [{ index: 2 }],
    consoleErrors: [{ text: 'TypeError: x is not a function' }],
  }))
  assert.equal(fail.length, 4)
  assert.match(fail[0], /\[bad-flow\] 失败于 #1（assert）.*reason=assert-mismatch.*expected="a".*actual="b"/)
  assert.match(fail[1], /#2（click）也失败：not-found/)
  assert.match(fail[2], /stalled/)
  assert.match(fail[3], /console 报错：TypeError/)
  const env = extractProblems(passReport('env-flow', { env: true, pass: false, steps: [], envChecks: [{ check: '服务在线', ok: false, hint: '' }] }))
  assert.match(env[0], /环境挡板，流程未执行：服务在线/)
})

test('renderFeatureReportHtml：五板块齐全 + 验收表格行内容', () => {
  const html = renderFeatureReportHtml(
    { name: 'A功能', pending: ['要不要补视频'], fixes: ['已修复断言'] },
    [{
      file: 'point-1', title: '功能点1', desc: '验证主链路',
      report: passReport('point-1'),
      shotRel: 'smoke-out/point-1/final.png',
      images: { 'smoke-out/point-1/final.png': PNG_URI },
      videoSrc: 'point-1/video.webm',
      detailHref: 'point-1.report.html',
    }],
    { generatedAt: '2026-12-19T08:00:00.000Z' },
  )
  assert.match(html, /A功能冒烟/)
  assert.match(html, /① 冒烟的整体效果/)
  assert.match(html, /② 冒烟验收表格/)
  assert.match(html, /③ 待确定项/)
  assert.match(html, /④ 冒烟遇到的问题/)
  assert.match(html, /⑤ 修复情况/)
  assert.match(html, /本次冒烟未发现问题/)
  assert.match(html, /功能点1/)
  assert.match(html, /验证主链路/)
  assert.match(html, new RegExp('src="' + PNG_URI.replace(/[+]/g, '\\+') + '"'))
  assert.match(html, /<video controls src="point-1\/video.webm">/)
  assert.match(html, /playbackRate = 0\.5/) // 变速条默认 0.5×
  assert.match(html, /<a class="more" href="point-1\.report\.html">查看详情/)
  assert.match(html, /要不要补视频/)
  assert.match(html, /已修复断言/)
  assert.match(html, /2026-12-19 08:00/)
  // 返回列表按钮 + 全宽版式
  assert.match(html, /class="back" href="\.\.\/\.\.\/\.\.\/"/)
  assert.doesNotMatch(html, /max-width:1080px/)
})

test('renderFeatureReportHtml：失败与环境挡板反映在 chips / 概览 / 板块④', () => {
  const html = renderFeatureReportHtml(
    { name: 'B功能' },
    [
      { file: 'p1', report: passReport('p1', { pass: false, failedStep: 0, steps: [{ index: 0, op: 'assert', ok: false, ms: 1, detail: '', phase: 'steps', reason: 'assert-mismatch' }] }) },
      { file: 'p2', report: passReport('p2', { env: true, pass: false, steps: [], envChecks: [{ check: '服务在线', ok: false, hint: '' }] }) },
    ],
  )
  assert.match(html, /✕ 失败 <span class="mono">1/)
  assert.match(html, /⏸ 环境挡板 <span class="mono">1/)
  assert.match(html, /本次冒烟存在未全绿的功能点/)
  assert.match(html, /\[p1\] 失败于 #0（assert）/)
  assert.match(html, /\[p2\] 环境挡板，流程未执行：服务在线/)
})

test('renderFeatureReportHtml：无图无视频无详情时占位；报告字符串全转义', () => {
  const html = renderFeatureReportHtml(
    { name: '<script>x</script>' },
    [{ file: 'p1', report: passReport('p1') }],
  )
  assert.match(html, /无截图/)
  assert.match(html, /未录制/)
  assert.match(html, /详情未生成/)
  assert.doesNotMatch(html, /<script>x<\/script>/)
})
