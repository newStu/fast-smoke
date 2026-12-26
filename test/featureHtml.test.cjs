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
      videoSrc: '../point-1/video.webm',
      detailHref: '../point-1/point-1.report.html',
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
  assert.match(html, /<video controls src="\.\.\/point-1\/video.webm">/)
  assert.match(html, /playbackRate = 0\.5/) // 变速条默认 0.5×
  assert.match(html, /<a class="more" href="\.\.\/point-1\/point-1\.report\.html">查看详情/)
  assert.match(html, /要不要补视频/)
  assert.match(html, /已修复断言/)
  assert.match(html, /2026-12-19 08:00/)
  // 返回列表按钮 + 全宽版式
  assert.match(html, /class="back" href="\.\.\/\.\.\/\.\.\/"/)
  assert.doesNotMatch(html, /max-width:1080px/)
})

test('renderFeatureReportHtml：失败与环境挡板反映在 chips / 概览 / 板块④', () => {
  const html = renderFeatureReportHtml(
    { name: 'B功能', fixes: ['已补断言等待'], pending: ['要不要补视频'] },
    [
      { file: 'p1', fix: '已补等待', pending: '待确认提示文案', report: passReport('p1', { pass: false, failedStep: 0, steps: [{ index: 0, op: 'assert', ok: false, ms: 1, detail: '', phase: 'steps', reason: 'assert-mismatch' }] }) },
      { file: 'p2', report: passReport('p2', { env: true, pass: false, steps: [], envChecks: [{ check: '服务在线', ok: false, hint: '' }] }) },
    ],
  )
  assert.match(html, /✕ 失败 <span class="mono">1/)
  assert.match(html, /⏸ 环境挡板 <span class="mono">1/)
  assert.match(html, /本次冒烟存在未全绿的功能点/)
  assert.match(html, /\[p1\] 失败于 #0（assert）/)
  assert.match(html, /\[p2\] 环境挡板，流程未执行：服务在线/)
  // 冒烟问题 / 修复情况 / 待确定项进验收表格列（不用滚到底部板块③④⑤）
  assert.match(html, /<th>冒烟问题<\/th><th>修复情况<\/th><th>待确定项<\/th>/)
  assert.match(html, /data-label="冒烟问题"><ul class="problem-list"><li>失败于 #0（assert）/)
  assert.match(html, /data-label="冒烟问题"><ul class="problem-list"><li>环境挡板，流程未执行：服务在线/)
  assert.match(html, /data-label="修复情况">已补等待<\/td>/)
  assert.match(html, /data-label="修复情况"><span class="detail">—<\/span><\/td>/)
  assert.match(html, /data-label="待确定项">待确认提示文案<\/td>/)
  assert.match(html, /class="feature-note-row feature-fix-row"[^>]*>.*已补断言等待/s)
  assert.match(html, /class="feature-note-row feature-pending-row"[^>]*>.*要不要补视频/s)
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

// ---------- V3 单C：R5 lightbox 复用 / R14 场景类型 chips ----------

test('feature 报告：lightbox 与单场景报告同一套（‹/› 导航 + 单元格分组）+ 场景类型 chips', () => {
  const html = renderFeatureReportHtml(
    { name: 'A功能' },
    [{
      file: 'point-1', title: '功能点1',
      report: passReport('point-1', { scenarioTypes: ['interaction', 'visual'] }),
      shotRel: 'smoke-out/point-1/final.png',
      images: { 'smoke-out/point-1/final.png': PNG_URI },
    }],
  )
  // 与单场景报告共用 lightboxMarkup + LIGHTBOX_JS：导航按钮 / 计数 / 单元格内切图
  assert.match(html, /class="nav prev" aria-label="上一张"/)
  assert.match(html, /class="counter"/)
  assert.match(html, /data-lb-group="point"/)
  assert.match(html, /closest\('\[data-lb-group\]'\)/)
  // 场景类型 chips 跟随功能点行
  assert.match(html, /class="scenario-chips"/)
  assert.match(html, /交互流程/)
  assert.match(html, /视觉截图/)
  // goto 不算交互步骤 → interaction 要点无数据不渲染
  assert.doesNotMatch(html, /交互步骤 /)
  // feature 样式带 nav/counter CSS
  assert.match(html, /#lb \.nav \{/)
})

test('feature 报告：旧报告（无 scenarioTypes）不渲染场景类型区块（展示零变化）', () => {
  const html = renderFeatureReportHtml({ name: 'A功能' }, [
    { file: 'point-1', report: passReport('point-1'), shotRel: 'smoke-out/point-1/final.png', images: { 'smoke-out/point-1/final.png': PNG_URI } },
  ])
  assert.doesNotMatch(html, /class="scenario-chips"/)
  assert.doesNotMatch(html, /class="detail scenario-line"/)
})

test('功能详情：验收表格两行可点选 + 下方两套功能点面板（默认第一条，点击行切换）', () => {
  const html = renderFeatureReportHtml({ name: 'MCP管理页', description: '验证服务器视图与注册目录两条场景' }, [
    { file: 'mcp-view', title: '服务器视图', desc: '验证卡片', report: passReport('mcp-view', { description: 'MCP 服务器视图', expected: '列表出现', steps: [{ index: 0, op: 'assert', ok: true, ms: 1, detail: 'assert ok', phase: 'expected', label: '列表出现' }] }) },
    { file: 'mcp-registry', title: '注册目录', desc: '验证目录', report: passReport('mcp-registry') },
  ])
  assert.equal((html.match(/class="point-row active" data-point-idx="0"/g) || []).length, 1)
  assert.match(html, /<p class="meta feature-desc" data-feature-desc="1">验证服务器视图与注册目录两条场景<\/p>/)
  assert.match(html, /class="point-row" data-point-idx="1"/)
  assert.match(html, /data-point-panel="0">/)
  assert.match(html, /data-point-panel="1" hidden>/)
  assert.match(html, /功能点详情 · 服务器视图/)
  assert.match(html, /功能点详情 · 注册目录/)
  assert.match(html, /data-check-intro="1"/)
  assert.match(html, /class="checks-table"/)
  assert.match(html, /select\(r\.getAttribute\('data-point-idx'\)\)/)
  assert.match(html, /p\.hidden = p\.getAttribute\('data-point-panel'\) !== String\(idx\)/)
  // 表格工具：搜索（名称 / 介绍）+ 列显示筛选
  assert.match(html, /id="featureSearch"/)
  assert.match(html, /data-search="服务器视图 mcp-view 验证卡片/)
  assert.match(html, /class="detail flow-desc">流程说明：MCP 服务器视图/)
  assert.match(html, /data-search="[^"]*mcp 服务器视图/)
  assert.match(html, /id="colFilterBtn"/)
  assert.equal((html.match(/input type="checkbox" data-col="\d"/g) || []).length, 9)
  assert.match(html, /table\.feature-table/)
  assert.match(html, /emptyRow\.hidden = !\(q && shown === 0\)/)
  assert.match(html, /td\.colSpan = Math\.max\(1, visible - 1\)/)
  // 「查看详情」链接本身已是 ../<flow>/<flow>.report.html，脚本只补 ?from（返回功能详情），不再按 /reports/ 改写
  assert.match(html, /a\.more\[href\$="\.report\.html"\]/)
  assert.match(html, /\?from=' \+ encodeURIComponent\(here\)/)
  assert.doesNotMatch(html, /inReports/)
  // 内联脚本全部可解析（POINT_SWITCH_JS 与 lightbox 拼接不产生语法错误）
  const scripts = Array.from(html.matchAll(/<script>([\s\S]*?)<\/script>/g)).map((m) => m[1])
  assert.ok(scripts.length >= 2)
  for (const src of scripts) assert.doesNotThrow(() => new Function(src))
})

// ---------- V5：功能报告自动聚合（missing 缺失点呈现） ----------

test('feature 报告：missing 清单 → 「尚未跑冒烟」注记行 + 待跑 chip；功能点计数不含缺失', () => {
  const html = renderFeatureReportHtml(
    { name: 'A功能' },
    [{ file: 'point-1', title: '功能点1', report: passReport('point-1') }],
    { missing: ['point-2', 'point-3'] },
  )
  assert.match(html, /class="chip">待跑 <span class="mono">2<\/span>/)
  assert.match(html, /class="feature-note-row feature-missing-row"[^>]*>.*尚未跑冒烟/s)
  assert.match(html, /<li>point-2<\/li><li>point-3<\/li>/)
  // 功能点 chip 仍只计已聚合的
  assert.match(html, /功能点 <span class="mono">1<\/span>/)
})

test('feature 报告：不传 missing 渲染零变化（无注记行、无待跑 chip）', () => {
  const html = renderFeatureReportHtml(
    { name: 'A功能' },
    [{ file: 'point-1', report: passReport('point-1') }],
  )
  assert.doesNotMatch(html, /尚未跑冒烟/)
  assert.doesNotMatch(html, /feature-missing-row/)
  assert.doesNotMatch(html, /待跑 </)
})

// ---------- V6：验收表格「预期结果」列 ----------

test('feature 报告：预期结果列——expected 文本 + 检查摘要 ✓ N/N，进搜索文本', () => {
  const withChecks = passReport('point-1', {
    expected: '点保存后提示已保存且重开回显',
    steps: [
      { index: 0, op: 'goto', ok: true, ms: 1, detail: '', phase: 'steps' },
      { index: 1, op: 'assert', ok: true, ms: 1, detail: '回显正确', phase: 'expected', label: '重开回显一致' },
      { index: 2, op: 'assert', ok: true, ms: 1, detail: '提示出现', phase: 'expected', label: '保存提示' },
    ],
  })
  const html = renderFeatureReportHtml(
    { name: 'A功能', pending: ['待定项占位'] },
    [{ file: 'point-1', title: '功能点1', report: withChecks }],
  )
  assert.match(html, /<th>功能点介绍<\/th><th>预期结果<\/th><th>冒烟问题<\/th>/)
  assert.match(html, /data-label="预期结果">点保存后提示已保存且重开回显<div class="detail">✓ 检查 <span class="mono">2\/2<\/span><\/div>/)
  assert.match(html, /搜索功能点名称 \/ 介绍 \/ 预期结果/)
  // 预期结果进行搜索文本
  assert.match(html, /data-search="[^"]*点保存后提示已保存且重开回显/)
  // 注记行 colspan 跟随 9 列
  assert.match(html, /colspan="8"/)
})

test('feature 报告：预期结果列——检查有失败显示 ✕，无 expected 且无检查给「—」', () => {
  const partial = passReport('point-1', {
    steps: [
      { index: 0, op: 'assert', ok: true, ms: 1, detail: '', phase: 'expected', label: 'a' },
      { index: 1, op: 'assert', ok: false, ms: 1, detail: '', phase: 'expected', label: 'b' },
    ],
  })
  const html = renderFeatureReportHtml({ name: 'A功能' }, [
    { file: 'point-1', report: partial },
    { file: 'point-2', report: passReport('point-2') },
  ])
  assert.match(html, /✕ 检查 <span class="mono">1\/2<\/span>/)
  assert.match(html, /data-label="预期结果"><span class="detail">—<\/span>/)
})
