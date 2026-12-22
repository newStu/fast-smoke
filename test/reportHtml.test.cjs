'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { escapeHtml, safeImageDataUri, reportVerdict, renderRunReportHtml } = require('../dist/src/lib/reportHtml.cjs')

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

test('renderRunReportHtml：通过场景含 verdict 标记 / 场景表格 / 截图 data URI / 步骤明细', () => {
  const html = renderRunReportHtml(baseReport(), { images: { 'smoke-out/demo-flow/final.png': PNG_URI }, generatedAt: '2026-12-19T08:00:00.000Z' })
  assert.match(html, /demo-flow 冒烟报告/)
  assert.match(html, /class="verdict verdict-pass" data-verdict="pass"/)
  assert.match(html, /verdict-label">通过</)
  assert.match(html, new RegExp('src="' + PNG_URI.replace(/[+]/g, '\\+') + '"'))
  assert.match(html, /冒烟场景表格/)
  assert.match(html, /步骤明细/)
  assert.match(html, /<details class="steps-fold" open><summary><span class="fold-title">步骤明细<\/span>/)
  assert.match(html, /assert-mismatch/)
  assert.match(html, /expected: &quot;a&quot; · actual: &quot;b&quot;/)
  assert.match(html, /未录制/)
  assert.match(html, /2026-12-19 08:00/)
  assert.match(html, /lightbox|滚轮缩放/)
  // 场景详情不复述「通过」
  const sceneCell = html.match(/<td data-label="场景详情">([\s\S]*?)<\/td>/)
  assert.ok(sceneCell)
  assert.doesNotMatch(sceneCell[1], /通过/)
  assert.match(sceneCell[1], /无失败步/)
})

test('reportVerdict：通过 / 失败 / 无法识别（env、dry-run、stopped、缺字段）', () => {
  assert.equal(reportVerdict(baseReport()), 'pass')
  assert.equal(reportVerdict(baseReport({ pass: false })), 'fail')
  assert.equal(reportVerdict(baseReport({ env: true, pass: false })), 'unknown')
  assert.equal(reportVerdict(baseReport({ mode: 'dry-run' })), 'unknown')
  assert.equal(reportVerdict(baseReport({ stopped: true })), 'unknown')
  assert.equal(reportVerdict(null), 'unknown')
  assert.equal(reportVerdict({}), 'unknown')
  const unknownHtml = renderRunReportHtml(baseReport({ stopped: true }))
  assert.match(unknownHtml, /data-verdict="unknown"/)
  assert.match(unknownHtml, /verdict-label">无法识别</)
  assert.match(unknownHtml, /运行被停止/)
})

test('renderRunReportHtml：用例预期结果区块展示 expected 与检查判定（满足 / 未满足）', () => {
  const okHtml = renderRunReportHtml(baseReport({
    expected: '保存后列表出现新条目并提示保存成功',
    expectedChecks: [{ op: 'assert', target: '#toast', text: '保存成功' }],
    steps: [
      { index: 0, op: 'click', ok: true, ms: 3, detail: 'click ok', phase: 'steps' },
      { index: 1, op: 'assert', ok: true, ms: 2, detail: 'assert ok #toast', phase: 'expected' },
    ],
  }))
  assert.match(okHtml, /用例预期结果/)
  assert.match(okHtml, /保存后列表出现新条目并提示保存成功/)
  assert.match(okHtml, /预期结果已满足/)
  assert.match(okHtml, /检查功能介绍/)
  assert.match(okHtml, /data-check-intro="1"/)
  assert.match(okHtml, /是否通过/) // 检查表带是否通过列
  assert.match(okHtml, /class="tablebox"><table class="checks-table"><thead><tr><th>#<\/th><th>检查项<\/th><th>说明<\/th><th>是否通过<\/th><th>详情<\/th><\/tr><\/thead>/)
  assert.match(okHtml, /<td>assert ok #toast<\/td><td><span class="badge good">✓ 通过<\/span>/)
  assert.doesNotMatch(okHtml, /未提供 expectedChecks/)

  // 只写模糊 expected 文本（未提供机器检查）：展示说明 + 是否通过列按步骤结果判定，不报错
  const textOnlyHtml = renderRunReportHtml(baseReport({ expected: '操作后页面表现正常，列表有更新' }))
  assert.match(textOnlyHtml, /用例预期结果/)
  assert.match(textOnlyHtml, /操作后页面表现正常，列表有更新/)
  assert.match(textOnlyHtml, /未提供 expectedChecks/)
  assert.match(textOnlyHtml, /是否通过/)
  assert.match(textOnlyHtml, /按步骤执行结果判定/)
  assert.doesNotMatch(textOnlyHtml, /预期结果已满足/)

  const badHtml = renderRunReportHtml(baseReport({
    pass: false,
    expected: '保存后列表出现新条目',
    steps: [
      { index: 0, op: 'assert', ok: false, ms: 2, detail: 'assert mismatch', phase: 'expected', reason: 'assert-mismatch', expected: 'a', actual: 'b' },
    ],
  }))
  assert.match(badHtml, /预期结果未满足/)
  assert.match(badHtml, /是否通过/)
  assert.match(badHtml, /✕ 未通过/)
  assert.match(badHtml, /expected: &quot;a&quot; · actual: &quot;b&quot;/)
})

test('renderRunReportHtml：失败场景带失败步徽章；env 场景展示环境清单且无步骤表', () => {
  const failHtml = renderRunReportHtml(baseReport({ pass: false, failedStep: 1 }))
  assert.match(failHtml, /data-verdict="fail"/)
  assert.match(failHtml, /verdict-label">失败</)
  assert.match(failHtml, /失败步 <span class="mono">#1/)
  const envHtml = renderRunReportHtml(baseReport({
    env: true,
    pass: false,
    steps: [],
    envChecks: [{ check: 'agent-service 在线', ok: false, hint: 'fetch failed' }],
  }))
  assert.match(envHtml, /data-verdict="unknown"/)
  assert.match(envHtml, /verdict-label">无法识别</)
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
  // 从功能详情进入（?from=<功能详情路径>）时返回功能详情，不回列表
  assert.match(html, /new URLSearchParams\(location\.search/)
  assert.match(html, /返回功能详情/)
  assert.match(html, /a\.setAttribute\('href', from\)/)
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

const { renderFailureDiagnostics } = require('../dist/src/lib/reportHtml.cjs')

test('renderFailureDiagnostics：snapshot 带 frames[] 渲染可展开失败诊断块（V3 R12）', () => {
  const step = {
    ok: false,
    reason: 'target-not-found',
    snapshot: {
      step: 1,
      url: 'http://127.0.0.1/fixture.html',
      readyState: 'complete',
      requestsTail: [{ url: '/api/echo?token=***', method: 'GET', status: 200, ts: 1 }],
      consoleErrors: [{ type: 'console', text: 'boom' }],
      frames: [
        { url: 'http://127.0.0.1/fixture.html', name: '', main: true, visible: true, visibleCount: 12, visibleSummary: ['h1 "Testbed Fixture"'], targetMatched: false },
        { url: 'http://127.0.0.1/iframe-page.html', name: 'editor', main: false, visible: true, visibleCount: 4, visibleSummary: ['button#iframe-btn "iframe按钮"'], targetMatched: false },
      ],
    },
  }
  const html = renderFailureDiagnostics(step)
  assert.ok(html.includes('<details class="fail-diag">'), '可展开 details 块')
  assert.ok(html.includes('失败现场诊断'))
  assert.ok(html.includes('frames（2）'))
  assert.ok(html.includes('[主 frame]'), '主 frame 有标记')
  assert.ok(html.includes('editor /iframe-page.html'.replace('editor ', '')) || html.includes('/iframe-page.html'), '子 frame URL')
  assert.ok(html.includes('目标未命中'), '目标命中标注')
  assert.ok(html.includes('iframe按钮'), '子 frame 元素摘要')
  assert.ok(html.includes('/api/echo?token=***'), '请求尾部')
  assert.ok(html.includes('boom'), 'console 错误')
  // HTML 注入防护：frames 里的恶意文本必须被转义
  const xssStep = { ok: false, snapshot: { frames: [{ url: '"><script>', main: false, visible: false, visibleCount: 0, visibleSummary: ['<img src=x>'] }] } }
  const xssHtml = renderFailureDiagnostics(xssStep)
  assert.ok(!xssHtml.includes('<script>'), 'script 标签被转义')
  assert.ok(xssHtml.includes('&lt;script&gt;'))
})

test('renderFailureDiagnostics：无 snapshot / 空内容返回空串，无 frames 不渲染 frames 区', () => {
  assert.equal(renderFailureDiagnostics({ ok: true }), '')
  assert.equal(renderFailureDiagnostics(null), '')
  assert.equal(renderFailureDiagnostics({ ok: false, snapshot: {} }), '')
  const noFrames = renderFailureDiagnostics({ ok: false, snapshot: { url: 'http://x/', readyState: 'complete' } })
  assert.ok(noFrames.includes('<details'))
  assert.ok(!noFrames.includes('frames（'))
})

test('renderRunReportHtml：失败步骤行内嵌可展开诊断（frames[] 进步骤明细）', () => {
  const report = baseReport({
    pass: false,
    failedStep: 1,
    steps: [
      { index: 0, op: 'goto', ok: true, ms: 10, detail: 'goto /', phase: 'steps' },
      { index: 1, op: 'wait', ok: false, ms: 1500, detail: 'wait 等待超时', phase: 'steps', reason: 'target-not-found',
        snapshot: { step: 1, url: 'http://x/', readyState: 'complete', frames: [
          { url: 'http://x/', main: true, visible: true, visibleCount: 3, visibleSummary: [], targetMatched: false },
        ] } },
    ],
  })
  const html = renderRunReportHtml(report)
  assert.ok(html.includes('fail-diag'), '步骤明细含诊断 details')
  assert.ok(html.includes('目标未命中'))
})

// ---------- V3 单C：R5 lightbox 单元格分组 / R6 环境标识 / R10 可读结论 / R14 场景类型 ----------

test('R5 lightbox：‹/› 导航按钮 + 计数 + data-lb-group 单元格分组标记', () => {
  const html = renderRunReportHtml(baseReport(), { images: { 'smoke-out/demo-flow/final.png': PNG_URI } })
  // 外壳带 prev/next 按钮与计数器
  assert.match(html, /class="nav prev" aria-label="上一张"/)
  assert.match(html, /class="nav next" aria-label="下一张"/)
  assert.match(html, /class="counter"/)
  // 场景表格截图容器圈定单元格分组
  assert.match(html, /data-lb-group="scene"/)
  // 客户端脚本：单元格内切图 / 单图隐藏 / 首尾禁用 / 方向键 / 切图重置缩放
  assert.match(html, /closest\('\[data-lb-group\]'\)/)
  assert.match(html, /const multi = group\.length > 1/)
  assert.match(html, /prevBtn\.disabled = gi <= 0/)
  assert.match(html, /nextBtn\.disabled = gi >= group\.length - 1/)
  assert.match(html, /'ArrowLeft'/)
  assert.match(html, /'ArrowRight'/)
  assert.match(html, /counter\.textContent = \(gi \+ 1\) \+ ' \/ ' \+ group\.length/)
})

test('R6：reportName 进标题与文件名推导；envLabel / baseUrl / authSource 进 meta', () => {
  const html = renderRunReportHtml(baseReport({
    reportName: 'login-prod',
    envLabel: 'test',
    baseUrl: 'https://test.example.com/app',
    authSource: 'storage-state: smoke-out/auth.json',
  }), { images: { 'smoke-out/demo-flow/final.png': PNG_URI } })
  assert.match(html, /<title>login-prod 冒烟报告<\/title>/)
  assert.match(html, /环境标签：<span class="mono">test<\/span>/)
  assert.match(html, /URL：<span class="mono">https:\/\/test\.example\.com\/app<\/span>/)
  assert.match(html, /登录态：<span class="mono">storage-state: smoke-out\/auth\.json<\/span>/)
  assert.match(html, /login-prod\.json<\/span>（输出目录内）/)
  // 环境标签 chip
  assert.match(html, /环境 <span class="mono">test<\/span>/)
})

test('R6：旧报告（无 reportName / envLabel）标题与 meta 保持原样（展示零变化）', () => {
  const html = renderRunReportHtml(baseReport(), { images: { 'smoke-out/demo-flow/final.png': PNG_URI } })
  assert.match(html, /<title>demo-flow 冒烟报告<\/title>/)
  assert.doesNotMatch(html, /环境标签：/)
  assert.doesNotMatch(html, /登录态：/)
  assert.doesNotMatch(html, /URL：<span/)
})

test('R10：expectedChecks label 优先展示可读结论，原始 detail 折叠进 details；失败带 expected/actual', () => {
  const html = renderRunReportHtml(baseReport({
    pass: false,
    expectedChecks: [{ op: 'assert', target: '#toast', text: '保存成功', label: '保存后出现成功提示' }],
    steps: [
      { index: 0, op: 'goto', ok: true, ms: 1, detail: 'goto ok', phase: 'steps' },
      { index: 1, op: 'assert', ok: false, ms: 2, detail: 'engine raw detail text', phase: 'expected',
        label: '保存后出现成功提示', reason: 'assert-mismatch', expected: '保存成功', actual: '保存失败' },
    ],
  }))
  assert.match(html, /保存后出现成功提示/)
  assert.match(html, /<summary>原始值<\/summary>/)
  assert.match(html, /engine raw detail text/)
  assert.match(html, /expected: &quot;保存成功&quot; · actual: &quot;保存失败&quot;/)
  assert.match(html, /class="badge bad">✕ 未通过<\/span>/)
  // 无 label 的旧形状：说明取 detail，无折叠块
  const legacy = renderRunReportHtml(baseReport({
    expected: '预期',
    steps: [{ index: 0, op: 'assert', ok: true, ms: 1, detail: 'assert ok', phase: 'expected' }],
  }))
  assert.match(legacy, />assert ok</)
  assert.doesNotMatch(legacy, /<summary>原始值<\/summary>/)
})

test('R14：scenarioTypes 渲染 chips 与按类型要点；旧报告无该字段零变化', () => {
  const html = renderRunReportHtml(baseReport({
    scenarioTypes: ['request-order', 'content'],
    requestSequence: { total: 3, entries: [{ seq: 1, url: '/api/a', method: 'GET', status: 200, ts: 0, finishedAt: 1 }], mocks: [], checks: [{ op: 'order', ok: false, reason: 'request-order-violation' }] },
  }), { images: { 'smoke-out/demo-flow/final.png': PNG_URI } })
  assert.match(html, /scenario-chips/)
  assert.match(html, /请求顺序/)
  assert.match(html, /页面内容/)
  // request-order 要点：时序条数 + 违规高亮；content 要点：内容断言计数
  assert.match(html, /请求时序 <span class="mono">3<\/span> 条/)
  assert.match(html, /违规 1/)
  assert.match(html, /内容断言 <span class="mono">0\/1<\/span> 通过/)
  // 清单外类型原样显示
  const custom = renderRunReportHtml(baseReport({ scenarioTypes: ['custom-type'] }))
  assert.match(custom, /custom-type/)
  // 旧报告无 scenarioTypes：无 chips 无要点（匹配带 class= 的标记，避开 CSS 选择器文本）
  const legacy = renderRunReportHtml(baseReport())
  assert.doesNotMatch(legacy, /class="scenario-chips"/)
  assert.doesNotMatch(legacy, /class="detail scenario-line"/)
})

test('renderRunReportHtml：内容介绍 description 优先 + 检查功能介绍固定板块与目标状态', () => {
  const html = renderRunReportHtml(baseReport({ description: '验证保存按钮与列表刷新 <b>x</b>' }))
  assert.match(html, /class="report-desc" data-report-desc="1"/)
  assert.match(html, /验证保存按钮与列表刷新 &lt;b&gt;x&lt;\/b&gt;/)
  assert.match(html, /检查功能介绍/)
  assert.match(html, /data-check-intro="1"/)
  assert.match(html, /data-check-status="none"/)
  assert.match(html, /未提供目标（expected）与检查项（expectedChecks）/)
  const withGoal = renderRunReportHtml(baseReport({
    expected: '列表出现新条目',
    steps: [{ index: 0, op: 'assert', ok: true, ms: 1, detail: 'ok', phase: 'expected' }],
  }))
  assert.match(withGoal, /data-check-status="provided"/)
  assert.match(withGoal, /检查项 1 项/)
})

test('多份报告同页：场景表格按报告多行 + 点行切换下方详情面板（步骤明细）', () => {
  const a = baseReport({ reportName: 'demo-test', envLabel: 'test', pass: true })
  const b = baseReport({ reportName: 'demo-pre', envLabel: 'pre', pass: false, failedStep: 1 })
  const html = renderRunReportHtml(a, {
    reports: [
      { report: a, images: { 'smoke-out/demo-flow/final.png': PNG_URI } },
      { report: b, images: {} },
    ],
  })
  assert.match(html, /同一 flow 共 2 份报告/)
  assert.equal((html.match(/class="scene-row/g) || []).length, 2)
  assert.match(html, /class="scene-row active" data-report-idx="0" aria-selected="true"/)
  assert.match(html, /class="scene-row" data-report-idx="1" aria-selected="false"/)
  assert.match(html, /data-report-panel="0">/)
  assert.match(html, /data-report-panel="1" hidden>/)
  assert.match(html, /<th>是否通过<\/th>/)
  assert.match(html, /class="badge bad">✕ 失败<\/span>/)
  assert.match(html, /select\(r\.getAttribute\('data-report-idx'\)\)/)
  assert.match(html, /p\.hidden = p\.getAttribute\('data-report-panel'\) !== String\(idx\)/)
  // 单报告：不提示多份、无隐藏面板
  const single = renderRunReportHtml(a)
  assert.doesNotMatch(single, /同一 flow 共/)
  assert.doesNotMatch(single, /data-report-panel="0" hidden/)
})

test('报告页内联脚本均可解析（拼接不能因缺分号变成连续调用）', () => {
  const html = renderRunReportHtml(baseReport(), {
    reports: [
      { report: baseReport({ reportName: 'a' }), images: {} },
      { report: baseReport({ reportName: 'b' }), images: {} },
    ],
  })
  const scripts = Array.from(html.matchAll(/<script>([\s\S]*?)<\/script>/g)).map((m) => m[1])
  assert.ok(scripts.length >= 2)
  for (const src of scripts) assert.doesNotThrow(() => new Function(src))
})
