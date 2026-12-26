'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const {
  buildRequestSequence,
  netChainSummary,
  violationMarksOf,
  renderNetworkSectionHtml,
} = require('../dist/src/netassert/reportSection.cjs')
const { buildReport, combineRepeatReports } = require('../dist/src/report.cjs')
const { renderRunReportHtml } = require('../dist/src/lib/reportHtml.cjs')
const { renderFeatureReportHtml } = require('../dist/src/lib/featureHtml.cjs')
const { aggregateDashboardData, renderDashboardHtml } = require('../dist/src/lib/dashboardHtml.cjs')

const PNG_URI = 'data:image/png;base64,iVBORw0KGgo='

function sampleSequence(overrides = {}) {
  return buildRequestSequence({
    entries: [
      { seq: 1, url: 'http://h/api/list?token=secret', method: 'get', status: 200, ts: 100, finishedAt: 250 },
      { seq: 2, url: 'http://h/api/detail?id=7', method: 'GET', status: 200, ts: 260, finishedAt: 300 },
    ],
    mocks: [{ urlPattern: '/api/list', action: 'fulfill', status: 200, delayMs: 150, hasJson: true, hits: 1 }],
    checks: [{ op: 'order', ok: true, detail: 'order ok /api/list → /api/detail' }],
    ...overrides,
  })
}

test('buildRequestSequence：url 打码 / method 大写 / mockHit 透传 / limit 截尾保留 total', () => {
  const seq = sampleSequence()
  assert.equal(seq.total, 2)
  assert.equal(seq.entries[0].url, 'http://h/api/list?token=***')
  assert.equal(seq.entries[0].method, 'GET')
  assert.equal(seq.entries[0].mockHit, undefined)
  assert.equal(seq.mocks[0].delayMs, 150)
  assert.equal(seq.mocks[0].hits, 1)
  assert.equal(seq.checks[0].ok, true)
  assert.equal(JSON.stringify(seq).includes('secret'), false)

  const withMock = buildRequestSequence({ entries: [{ seq: 1, url: 'http://h/a', method: 'POST', status: 0, ts: 1, finishedAt: 2, mockHit: true, mockPattern: '/a' }] })
  assert.equal(withMock.entries[0].mockHit, true)
  assert.equal(withMock.entries[0].mockPattern, '/a')
  assert.equal(withMock.entries[0].status, 0)

  const clipped = buildRequestSequence({
    entries: Array.from({ length: 5 }, (_, i) => ({ seq: i + 1, url: 'http://h/e' + i, method: 'GET', status: 200, ts: i, finishedAt: i + 1 })),
    limit: 2,
  })
  assert.equal(clipped.total, 5)
  assert.deepEqual(clipped.entries.map((e) => e.seq), [4, 5], '保留最近 limit 条，seq 保持原序号')
})

test('netChainSummary：精简时序链（GET /a 200 → GET /b 200），mock 标记与超出截断', () => {
  const seq = sampleSequence()
  assert.equal(netChainSummary(seq, 5), 'GET http://h/api/list?token=*** 200 → GET http://h/api/detail?id=*** 200')
  const mocked = buildRequestSequence({
    entries: [
      { seq: 1, url: 'http://h/api/panel-a', method: 'GET', status: 200, mockHit: true, mockPattern: '/api/panel-a' },
      { seq: 2, url: 'http://h/api/b', method: 'GET', status: 200 },
      { seq: 3, url: 'http://h/api/c', method: 'GET', status: null },
    ],
  })
  assert.equal(netChainSummary(mocked, 2), 'GET http://h/api/panel-a 200（mock） → GET http://h/api/b 200 … +1')
  assert.equal(netChainSummary(null), '')
  assert.equal(netChainSummary({ entries: [] }), '')
})

test('annotateRequestSequence / buildRequestSequence：重复请求与错误重试标注（原始 URL 归组、方法区分、截尾保留前序）', () => {
  const seq = buildRequestSequence({
    entries: [
      { seq: 1, url: 'http://h/api/list?page=1', method: 'GET', status: 200, ts: 0, finishedAt: 10 },
      { seq: 2, url: 'http://h/api/list?page=1', method: 'GET', status: 200, ts: 11, finishedAt: 20 },
      { seq: 3, url: 'http://h/api/save', method: 'POST', status: 0, ts: 21, finishedAt: 22 },
      { seq: 4, url: 'http://h/api/save', method: 'POST', status: 0, ts: 30, finishedAt: 31 },
      { seq: 5, url: 'http://h/api/save', method: 'POST', status: 200, ts: 40, finishedAt: 50 },
      { seq: 6, url: 'http://h/api/list?page=2', method: 'GET', status: 200, ts: 51, finishedAt: 52 },
      { seq: 7, url: 'http://h/api/err', method: 'GET', status: 500, ts: 60, finishedAt: 61 },
      { seq: 8, url: 'http://h/api/err', method: 'GET', status: 503, ts: 70, finishedAt: 71 },
      { seq: 9, url: 'http://h/api/err', method: 'GET', status: 200, ts: 80, finishedAt: 81 },
    ],
  })
  const bySeq = Object.fromEntries(seq.entries.map((e) => [e.seq, e]))
  assert.equal(bySeq[1].occurrence, undefined, '首次出现不带标注')
  assert.equal(bySeq[2].duplicateOf, 1, '前次成功 → 重复')
  assert.equal(bySeq[2].occurrence, 2)
  assert.equal(bySeq[2].retryAttempt, undefined)
  assert.equal(bySeq[3].retryAttempt, undefined)
  assert.equal(bySeq[4].retryOf, 3, '前次失败（status 0）→ 重试')
  assert.equal(bySeq[4].retryAttempt, 1)
  assert.equal(bySeq[5].retryOf, 4, '重试再失败 → 第 2 次重试')
  assert.equal(bySeq[5].retryAttempt, 2)
  assert.equal(bySeq[5].occurrence, 3)
  assert.equal(bySeq[6].duplicateOf, undefined, 'query 值不同不算重复（打码后同形也按原始 URL 判）')
  assert.equal(bySeq[7].retryAttempt, undefined)
  assert.equal(bySeq[8].retryAttempt, 1, '5xx 同样触发重试标注')
  assert.equal(bySeq[9].retryAttempt, 2)

  const methodDiff = buildRequestSequence({
    entries: [
      { seq: 1, url: 'http://h/api/x', method: 'GET', status: 200 },
      { seq: 2, url: 'http://h/api/x', method: 'POST', status: 200 },
    ],
  })
  assert.equal(methodDiff.entries[1].duplicateOf, undefined, '同 URL 不同方法不算重复')

  const clipped = buildRequestSequence({
    entries: [
      { seq: 1, url: 'http://h/api/save', method: 'POST', status: 0 },
      { seq: 2, url: 'http://h/api/save', method: 'POST', status: 200 },
      { seq: 3, url: 'http://h/api/other', method: 'GET', status: 200 },
    ],
    limit: 2,
  })
  const retried = clipped.entries.find((e) => e.seq === 2)
  assert.equal(retried.retryOf, 1, '截尾后仍保留跨 limit 的前序标注')
  assert.equal(retried.retryAttempt, 1)
})

test('renderNetworkSectionHtml：重复 / 重试徽章 + 顶部计数 + 时序链标注', () => {
  const seq = buildRequestSequence({
    entries: [
      { seq: 1, url: 'http://h/api/save', method: 'POST', status: 0, ts: 0, finishedAt: 1, mockHit: true, mockPattern: '/api/save' },
      { seq: 2, url: 'http://h/api/save', method: 'POST', status: 0, ts: 10, finishedAt: 11, mockHit: true, mockPattern: '/api/save' },
      { seq: 3, url: 'http://h/api/save', method: 'POST', status: 200, ts: 20, finishedAt: 21, mockHit: true, mockPattern: '/api/save' },
      { seq: 4, url: 'http://h/api/list', method: 'GET', status: 200, ts: 30, finishedAt: 31 },
      { seq: 5, url: 'http://h/api/list', method: 'GET', status: 200, ts: 40, finishedAt: 41 },
    ],
  })
  const html = renderNetworkSectionHtml(seq)
  assert.match(html, /重复请求：<span class="mono">1<\/span>/)
  assert.match(html, /重试：<span class="mono">2<\/span>/)
  assert.match(html, /data-repeat="retry"/)
  assert.match(html, /data-repeat="duplicate"/)
  assert.match(html, /重试 第1次/)
  assert.match(html, /重试 第2次/)
  assert.match(html, /重复 第2次/)
  assert.match(html, /title="前次失败条目 #1"/)
  assert.match(html, /title="前次同 URL 请求 #4"/)
  assert.match(netChainSummary(seq, 5), /POST http:\/\/h\/api\/save 0（mock）（重试 第1次）/)
  assert.match(netChainSummary(seq, 5), /GET http:\/\/h\/api\/list 200（重复 第2次）/)
})

test('renderNetworkSectionHtml：request 次数断言展示 count / atMost / not 要求', () => {
  const seq = buildRequestSequence({
    entries: [{ seq: 1, url: 'http://h/api/save', method: 'POST', status: 200 }],
    checks: [
      { op: 'request', ok: true, expected: { urlPattern: '/api/save', method: 'POST', count: 3 }, detail: 'request /api/save matched 3' },
      { op: 'request', ok: false, expected: { urlPattern: '/api/old', atMost: 1, not: true }, actual: { matched: 2 }, detail: 'request-count-mismatch' },
    ],
  })
  const html = renderNetworkSectionHtml(seq)
  assert.match(html, /data-net-checks-table="1"/)
  assert.match(html, /POST \/api\/save · count=3/)
  assert.match(html, /\/api\/old · atMost=1 not=true/)
  assert.match(html, /request-count-mismatch/)
})

test('violationMarksOf：forbid 命中 / order 违规 / paramDep 失败提炼高亮标记', () => {
  const forbid = violationMarksOf({
    op: 'forbid', ok: false, expected: { urlPattern: '/api/deprecated' },
    actual: { matched: [{ url: 'http://h/api/deprecated-check', method: 'GET', status: 200, ts: 5 }] },
  })
  assert.equal(forbid.length, 1)
  assert.ok(forbid[0].urlPatterns.includes('/api/deprecated'))

  const order = violationMarksOf({
    op: 'order', ok: false, expected: { urls: ['/api/list', '/api/detail'] },
    actual: { violations: [{ kind: 'order-violated', before: '/api/list', after: '/api/detail', afterTs: 50, deltaMs: -10 }] },
  })
  assert.equal(order.length, 1)
  assert.equal(order[0].ts, 50)
  assert.deepEqual(order[0].urlPatterns, ['/api/detail'])

  const param = violationMarksOf({ op: 'paramDep', ok: false, expected: { request: '/api/detail', from: '/api/list' }, actual: {} })
  assert.deepEqual(param[0].urlPatterns, ['/api/detail', '/api/list'])
  assert.deepEqual(violationMarksOf({ op: 'order', ok: true }), [])
})

test('renderNetworkSectionHtml：独立板块带环境 / mock 摘要 + 可展开时间轴 + 违规高亮 + XSS 转义', () => {
  const seq = buildRequestSequence({
    entries: [
      { seq: 1, url: 'http://h/api/list', method: 'GET', status: 200, ts: 100, finishedAt: 150 },
      { seq: 2, url: 'http://h/api/deprecated?x=<script>', method: 'GET', status: 200, ts: 160, finishedAt: 200 },
    ],
    mocks: [{ urlPattern: '/api/list', action: 'fulfill', status: 200, delayMs: 150, hasJson: true, hits: 2 }],
    checks: [{
      op: 'forbid', ok: false, detail: '禁止请求出现',
      expected: { urlPattern: '/api/deprecated' },
      actual: { matched: [{ url: 'http://h/api/deprecated?x=<script>' }], actualSequence: ['GET http://h/api/deprecated 200'] },
    }],
  })
  const html = renderNetworkSectionHtml(seq, { targetUrl: 'http://h/page', envLabel: 'test' })
  assert.match(html, /data-net-section="1"/)
  assert.match(html, /网络断言/)
  assert.match(html, /目标 URL/)
  assert.match(html, /http:\/\/h\/page/)
  assert.match(html, /环境标签：<span class="mono">test<\/span>/)
  assert.match(html, /\/api\/list/)
  assert.match(html, /delayMs=150/)
  assert.match(html, /请求时间轴（2 条）/)
  assert.match(html, /<details class="net-timeline" open>/)
  assert.match(html, /class="net-row viol"/)
  assert.match(html, /forbid 违规/)
  assert.match(html, /相对时间/)
  assert.equal(html.includes('<script>'), false, 'URL 内 <script> 必须转义')
  assert.equal(renderNetworkSectionHtml(null), '')
  assert.equal(renderNetworkSectionHtml({ total: 0, entries: [], mocks: [], checks: [] }), '')

  // R13 环境摘要：目标 URL / 环境标签 / 步骤库文件（来自 sequence.environment）
  const withEnv = buildRequestSequence({
    entries: [{ seq: 1, url: 'http://h/api/a', method: 'GET', status: 200, ts: 1, finishedAt: 2 }],
    environment: { targetUrl: 'http://h/base?token=secret', envLabel: 'test', stepLibraryFiles: ['scripts/steps/demo.steps.json'] },
  })
  assert.equal(withEnv.environment.targetUrl, 'http://h/base?token=***')
  const envHtml = renderNetworkSectionHtml(withEnv)
  assert.match(envHtml, /目标 URL：<span class="mono">http:\/\/h\/base\?token=\*\*\*<\/span>/)
  assert.match(envHtml, /环境标签：<span class="mono">test<\/span>/)
  assert.match(envHtml, /步骤库：<span class="mono">scripts\/steps\/demo.steps.json<\/span>/)
  assert.equal(envHtml.includes('secret'), false)
})

function reportWithSequence(seq) {
  return buildReport({
    flow: { name: 'net-demo', target: 'testbed' },
    target: 'testbed',
    pass: true,
    mode: 'batch',
    failedStep: null,
    steps: [{ index: 0, op: 'apiAssert', ok: true, ms: 5, detail: 'apiAssert GET /api/list matched 1 passed 1', phase: 'steps' }],
    network: { total: 2, requests: [] },
    screenshots: ['smoke-out/net-demo/final.png'],
    durationMs: 1234,
    requestSequence: seq,
  })
}

test('buildReport / combineRepeatReports：requestSequence 仅显式提供时出现，repeat 取第一遍', () => {
  const plain = buildReport({ flow: { name: 'old' }, pass: true, mode: 'batch', failedStep: null, steps: [] })
  assert.equal('requestSequence' in plain, false, '旧报告形状不变')

  const seq = sampleSequence()
  const report = reportWithSequence(seq)
  assert.deepEqual(report.requestSequence, seq)
  const combined = combineRepeatReports([
    { report, exitCode: 0 },
    { report, exitCode: 0 },
  ], 2)
  assert.deepEqual(combined.report.requestSequence, seq)
})

test('renderRunReportHtml：带 requestSequence 时渲染独立网络板块 + 场景行精简时序链；旧报告不变', () => {
  const seq = sampleSequence()
  const html = renderRunReportHtml(reportWithSequence(seq), { images: { 'smoke-out/net-demo/final.png': PNG_URI } })
  assert.match(html, /data-net-section="1"/)
  assert.match(html, /\.badge\.warn/, '报告样式含 warn 徽章（重试标注用）')
  assert.match(html, /请求时序：GET http:\/\/h\/api\/list\?token=\*\*\* 200 → GET http:\/\/h\/api\/detail\?id=\*\*\* 200/)
  // 网络板块在场景表格之后、步骤明细之前（独立板块）
  assert.ok(html.indexOf('data-net-section="1"') > html.indexOf('<h2>冒烟场景表格'))
  assert.ok(html.indexOf('data-net-section="1"') < html.indexOf('class="steps-fold"'))

  const old = renderRunReportHtml(buildReport({ flow: { name: 'old' }, pass: true, mode: 'batch', failedStep: null, steps: [] }))
  assert.equal(old.includes('data-net-section'), false)
  assert.equal(old.includes('请求时序：'), false)
})

test('feature / dashboard 聚合：网络时序链跟随各自场景行，不在顶部堆全局表', () => {
  const seq = sampleSequence()
  const report = reportWithSequence(seq)
  const featureHtml = renderFeatureReportHtml(
    { name: '网络功能', pending: [], issues: [], fixes: [] },
    [{ file: 'net-demo.json', title: '网络场景', report, shotRel: 'smoke-out/net-demo/final.png', images: { 'smoke-out/net-demo/final.png': PNG_URI } }],
  )
  assert.ok(featureHtml.includes('请求时序：GET http://h/api/list?token=*** 200 → GET http://h/api/detail?id=*** 200'))
  // 功能详情页：完整网络板块跟着功能点面板（消费端在验收表格之后，点行切换），不在页面顶部堆全局表
  assert.ok(featureHtml.includes('data-net-section'))
  assert.ok(featureHtml.indexOf('data-net-section') > featureHtml.indexOf('冒烟验收表格'))

  const data = aggregateDashboardData([{ project: 'demo', report, mtimeMs: 1700000000000 }])
  assert.equal(data.runs[0].netChain, 'GET http://h/api/list?token=*** 200 → GET http://h/api/detail?id=*** 200')
  const dashHtml = renderDashboardHtml(data)
  assert.ok(dashHtml.includes('请求时序：GET http://h/api/list?token=*** 200 → GET http://h/api/detail?id=*** 200'))
  assert.equal(dashHtml.includes('data-net-section'), false)
})

test('renderNetworkSectionHtml：order 检查走专门的请求顺序要求表；其它检查走带是否通过列的检查表', () => {
  const seq = buildRequestSequence({
    entries: [
      { seq: 1, url: 'http://h/api/list', method: 'GET', status: 200, ts: 10, finishedAt: 20 },
      { seq: 2, url: 'http://h/api/detail', method: 'GET', status: 200, ts: 30, finishedAt: 40 },
    ],
    checks: [
      { op: 'order', ok: false, expected: { urls: ['/api/list', '/api/detail'] }, actual: { violations: [{ kind: 'order-violated', before: '/api/list', after: '/api/detail', deltaMs: -10 }], actualSequence: ['GET /api/detail 200', 'GET /api/list 200'] }, detail: 'order violated' },
      { op: 'forbid', ok: true, expected: { urlPattern: '/api/deprecated' } },
      { op: 'paramDep', ok: false, label: '详情请求带上列表返回的 id', expected: { request: '/api/detail', from: '/api/list', field: 'id', in: 'query' }, actual: { detail: 'missing query id' } },
    ],
  })
  const html = renderNetworkSectionHtml(seq)
  assert.match(html, /data-net-order-table="1"/)
  assert.match(html, /请求顺序要求（order）/)
  assert.match(html, /<th>请求顺序要求<\/th><th>是否通过<\/th>/)
  assert.match(html, /\/api\/list → \/api\/detail/)
  assert.match(html, /class="net-order-row viol"/)
  assert.match(html, /✕ 未通过/)
  assert.match(html, /实际时序：GET \/api\/detail 200 → GET \/api\/list 200/)
  assert.match(html, /data-net-checks-table="1"/)
  assert.match(html, /禁止请求 \/api\/deprecated/)
  assert.match(html, /\/api\/detail ← 依赖 \/api\/list\.id（query）/)
  assert.match(html, /详情请求带上列表返回的 id/)
  // 仅有 order 时不渲染空的其他检查表
  const orderOnly = renderNetworkSectionHtml(buildRequestSequence({
    entries: [{ seq: 1, url: 'http://h/api/a', method: 'GET', status: 200, ts: 1, finishedAt: 2 }],
    checks: [{ op: 'order', ok: true, expected: { urls: ['/api/a'] } }],
  }))
  assert.match(orderOnly, /data-net-order-table="1"/)
  assert.doesNotMatch(orderOnly, /data-net-checks-table="1"/)
  assert.match(orderOnly, /✓ 通过/)
})

test('buildRequestSequence held 条目（V4 F2）：held/heldId/released 透传，HTML 挂起徽章黄 / 未释放红', () => {
  const seq = buildRequestSequence({
    entries: [
      { seq: 1, url: 'http://h/api/mock-target', method: 'GET', status: 200, ts: 100, finishedAt: 200, held: true, heldId: 'hold-a', released: true, releasedBy: 'hold-a' },
      { seq: 2, url: 'http://h/api/mock-target', method: 'GET', status: null, ts: 300, finishedAt: null, held: true, heldId: 'hold-b', released: false, releasedBy: 'hold-b' },
    ],
    mocks: [{ urlPattern: '/api/mock-target', action: 'hold', id: 'hold-a', hits: 1 }],
  })
  assert.equal(seq.entries[0].held, true)
  assert.equal(seq.entries[0].heldId, 'hold-a')
  assert.equal(seq.entries[0].released, true)
  assert.equal(seq.entries[0].releasedBy, 'hold-a')
  assert.equal(seq.entries[1].released, false)
  assert.equal(seq.mocks[0].id, 'hold-a')
  const html = renderNetworkSectionHtml(seq)
  assert.ok(html.includes('挂起→已释放'), '已释放黄色徽章')
  assert.ok(html.includes('未释放'), '未释放红色徽章')
  // 非 held 条目无徽章
  const plain = buildRequestSequence({ entries: [{ seq: 1, url: 'http://h/api/a', method: 'GET', status: 200, ts: 1, finishedAt: 2 }] })
  assert.ok(!renderNetworkSectionHtml(plain).includes('挂起→已释放'))
})

test('responseOrder 检查（V4 F5）：违规高亮 + 要求列展示锚点与令牌', () => {
  const seq = buildRequestSequence({
    entries: [
      { seq: 1, url: 'http://h/api/detail?id=1', method: 'GET', status: 200, ts: 100, finishedAt: 200 },
      { seq: 2, url: 'http://h/api/list-slow', method: 'GET', status: 200, ts: 120, finishedAt: 300 },
    ],
    checks: [{
      op: 'responseOrder',
      ok: false,
      expected: { first: { urlPattern: '/api/detail' }, second: { urlPattern: '/api/list-slow' }, expect: ['second-finishes-before-first'] },
      actual: {
        first: { seq: 1, ts: 100, finishedAt: 200, url: 'http://h/api/detail?id=1' },
        second: { seq: 2, ts: 120, finishedAt: 300, url: 'http://h/api/list-slow' },
        violations: [{ kind: 'response-order-violated', token: 'second-finishes-before-first', detail: 'x' }],
      },
    }],
  })
  const html = renderNetworkSectionHtml(seq)
  assert.ok(html.includes('responseOrder 违规'), '违规高亮')
  assert.ok(html.includes('second-finishes-before-first'), '令牌进要求列')
  const marks = violationMarksOf(seq.checks[0])
  assert.equal(marks.length, 1)
  assert.match(marks[0].label, /responseOrder 违规/)
})
