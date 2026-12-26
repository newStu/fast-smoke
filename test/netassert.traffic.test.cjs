'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {
  planMockResponse,
  describeMockRule,
} = require('../dist/src/netassert/mockPlan.cjs')
const {
  maskHeaders,
  bodySizeFlags,
  isTextualContentType,
  trafficDirFor,
  trafficMetaOf,
  writeTrafficExchange,
  evaluateApiAssert,
} = require('../dist/src/netassert/traffic.cjs')
const { flowUsesTrafficCapture, flowUsesNetworkAssertions, collectImplicitCaptureRules } = require('../dist/src/netassert/flowScan.cjs')
const C = require('../dist/src/constants.cjs')

test('planMockResponse：基础 / delayMs / sequence 按命中次序超出沿用末项 / failTimes 前 K 次 abort 后恢复', () => {
  const base = { action: 'fulfill', status: 201, json: { ok: 1 } }
  assert.deepEqual(planMockResponse(base, 0), { action: 'fulfill', status: 201, json: { ok: 1 }, delayMs: 0 })
  assert.deepEqual(planMockResponse({ ...base, delayMs: 300 }, 5).delayMs, 300)

  const seq = {
    urlPattern: '/api/save',
    sequence: [
      { action: 'abort' },
      { action: 'abort' },
      { action: 'fulfill', json: { ok: true }, delayMs: 100 },
    ],
  }
  assert.deepEqual(planMockResponse(seq, 0), { action: 'abort', status: 200, delayMs: 0 })
  assert.deepEqual(planMockResponse(seq, 1), { action: 'abort', status: 200, delayMs: 0 })
  assert.deepEqual(planMockResponse(seq, 2), { action: 'fulfill', status: 200, json: { ok: true }, delayMs: 100 })
  assert.deepEqual(planMockResponse(seq, 9), { action: 'fulfill', status: 200, json: { ok: true }, delayMs: 100 }, '超出沿用最后一项')

  const failTimes = { urlPattern: '/api/save', action: 'fulfill', status: 200, json: { ok: 1 }, failTimes: 2 }
  assert.equal(planMockResponse(failTimes, 0).action, 'abort')
  assert.equal(planMockResponse(failTimes, 1).action, 'abort')
  assert.equal(planMockResponse(failTimes, 2).action, 'fulfill')
  assert.deepEqual(planMockResponse(failTimes, 2).json, { ok: 1 })
})

test('planMockResponse（V4 F1）：occurrence 门只接管目标次序、continue 透传不改体', () => {
  const occ = { urlPattern: '/api/echo', occurrence: 2, action: 'fulfill', json: { q: 'second' } }
  assert.deepEqual(planMockResponse(occ, 0), { action: 'passthrough', status: 200, delayMs: 0 }, '第 1 次命中放行')
  assert.deepEqual(planMockResponse(occ, 1), { action: 'fulfill', status: 200, json: { q: 'second' }, delayMs: 0 }, '第 2 次命中接管')
  assert.deepEqual(planMockResponse(occ, 3), { action: 'passthrough', status: 200, delayMs: 0 }, '第 4 次命中放行')
  assert.deepEqual(planMockResponse({ urlPattern: '/api/x', action: 'fulfill', json: { ok: 1 }, occurrence: 1 }, 0).action, 'fulfill', 'occurrence 1 等价不带')

  const cont = { urlPattern: '/api/list', action: 'continue', delayMs: 200 }
  assert.deepEqual(planMockResponse(cont, 0), { action: 'continue', status: 200, delayMs: 200 }, 'continue 携带延迟')
  assert.equal('json' in planMockResponse(cont, 0), false, 'continue 不携带响应体')

  const seqCont = { urlPattern: '/api/x', sequence: [{ action: 'continue', delayMs: 50 }, { action: 'abort' }] }
  assert.deepEqual(planMockResponse(seqCont, 0), { action: 'continue', status: 200, delayMs: 50 })
  assert.deepEqual(planMockResponse(seqCont, 1), { action: 'abort', status: 200, delayMs: 0 })
})

test('describeMockRule（V4 F1）：匹配面字段只记形状，值不进报告', () => {
  const rule = describeMockRule({ urlPattern: '/api/x', action: 'continue', method: 'post', occurrence: 2, headers: { 'x-token': 'secret' }, query: { id: '7' } })
  assert.equal(rule.method, 'POST')
  assert.equal(rule.occurrence, 2)
  assert.equal(rule.hasHeaders, true)
  assert.equal(rule.hasQuery, true)
  assert.equal(JSON.stringify(rule).includes('secret'), false, '头原值不进摘要')
  assert.equal(JSON.stringify(rule).includes('x-token'), false, '头名不进摘要')
})

test('evaluateApiAssert query 条件（V4 F1）：参数缺失 / 值不同都记 mismatch（side request）', () => {
  const exchanges = [
    { seq: 1, url: 'http://h/api/detail?id=7&src=list', method: 'GET', finished: true, responseStatus: 200, requestHeaders: {}, responseHeaders: {}, captureErrors: [] },
    { seq: 2, url: 'http://h/api/detail?id=1', method: 'GET', finished: true, responseStatus: 200, requestHeaders: {}, responseHeaders: {}, captureErrors: [] },
    { seq: 3, url: 'http://h/api/detail', method: 'GET', finished: true, responseStatus: 200, requestHeaders: {}, responseHeaders: {}, captureErrors: [] },
  ]
  const res = evaluateApiAssert(exchanges, { urlPattern: '/api/detail', query: { id: '7' } })
  assert.equal(res.matched, 3, 'query 是断言条件不是候选过滤')
  assert.equal(res.passed, 1)
  const missing = res.candidates.find((c) => c.entrySeq === 3)
  assert.equal(missing.mismatches[0].path, 'query.id')
  assert.equal(missing.mismatches[0].side, 'request')
})

test('describeMockRule：摘要形状（不落 json 原值）', () => {
  const rule = describeMockRule({ urlPattern: '/api/x', action: 'fulfill', status: 201, delayMs: 50, json: { big: 'secret' }, sequence: [1, 2], failTimes: 1, bodyFile: 'a.json' })
  assert.equal(rule.urlPattern, '/api/x')
  assert.equal(rule.hasJson, true)
  assert.equal('json' in rule, false)
  assert.equal(rule.delayMs, 50)
  assert.equal(rule.sequence, 2)
  assert.equal(rule.failTimes, 1)
})

test('maskHeaders：敏感头大小写不敏感打码 ***，其余保留', () => {
  const masked = maskHeaders({
    Authorization: 'Bearer secret',
    'Proxy-Authorization': 'Basic x',
    Cookie: 'sid=1',
    'set-cookie': 'a=b',
    'X-API-Key': 'k',
    'Content-Type': 'application/json',
  })
  assert.equal(masked.Authorization, '***')
  assert.equal(masked['Proxy-Authorization'], '***')
  assert.equal(masked.Cookie, '***')
  assert.equal(masked['set-cookie'], '***')
  assert.equal(masked['X-API-Key'], '***')
  assert.equal(masked['Content-Type'], 'application/json')
})

test('bodySizeFlags / isTextualContentType / trafficDirFor：常量单源阈值与目录命名', () => {
  assert.deepEqual(bodySizeFlags(10), { large: false, huge: false })
  assert.deepEqual(bodySizeFlags(C.LARGE_BODY_BYTES), { large: true, huge: false })
  assert.deepEqual(bodySizeFlags(C.HUGE_BODY_WARN_BYTES), { large: true, huge: true })
  assert.equal(isTextualContentType('application/json; charset=utf-8'), true)
  assert.equal(isTextualContentType('text/plain'), true)
  assert.equal(isTextualContentType('image/png'), false)
  assert.equal(trafficDirFor('/o/flow', 0), path.join('/o/flow', 'traffic', 'run-1'))
  assert.equal(trafficDirFor('/o/flow', 2), path.join('/o/flow', 'traffic', 'run-3'))
})

test('writeTrafficExchange：meta + body 文件完整落盘不截断，meta 头打码 + url query 打码', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-traffic-'))
  try {
    const exchange = {
      seq: 1,
      ts: 1000,
      finishedAt: 1050,
      url: 'http://h/api/echo?token=secret&q=hello',
      method: 'POST',
      resourceType: 'fetch',
      frameUrl: 'http://h/page?sid=1',
      requestHeaders: { authorization: 'Bearer abc', 'content-type': 'application/json' },
      requestBodyText: '{"a":1}',
      requestBodySize: 7,
      responseStatus: 200,
      responseHeaders: { 'content-type': 'application/json', 'set-cookie': 'sid=2' },
      responseBodyText: '{"ok":true}',
      responseBodySize: 11,
      durationMs: 50,
      large: false,
      huge: false,
      captureErrors: [],
      finished: true,
    }
    writeTrafficExchange(dir, exchange, Buffer.from('{"a":1}'), Buffer.from('{"ok":true}'))
    const meta = JSON.parse(fs.readFileSync(path.join(dir, '001-meta.json'), 'utf8'))
    assert.equal(meta.url, 'http://h/api/echo?token=***&q=***')
    assert.equal(meta.requestHeaders.authorization, '***')
    assert.equal(meta.responseHeaders['set-cookie'], '***')
    assert.equal(meta.requestBodyFile, '001-req.body')
    assert.equal(meta.responseBodyFile, '001-res.body')
    assert.equal(fs.readFileSync(path.join(dir, '001-req.body'), 'utf8'), '{"a":1}')
    assert.equal(fs.readFileSync(path.join(dir, '001-res.body'), 'utf8'), '{"ok":true}')
    assert.equal(JSON.stringify(trafficMetaOf(exchange)).includes('Bearer'), false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function makeExchange(overrides = {}) {
  return {
    seq: 1,
    ts: 100,
    finishedAt: 150,
    url: 'http://h/api/runs',
    method: 'GET',
    resourceType: 'fetch',
    frameUrl: null,
    requestHeaders: { 'content-type': 'application/json' },
    requestBodyText: null,
    requestBodySize: 0,
    responseStatus: 200,
    responseHeaders: { 'content-type': 'application/json; charset=utf-8' },
    responseBodyText: JSON.stringify({ runs: [{ status: 'solved' }] }),
    responseBodySize: 30,
    durationMs: 50,
    large: false,
    huge: false,
    captureErrors: [],
    finished: true,
    ...overrides,
  }
}

test('evaluateApiAssert：subset 通过 / atLeast 计通过条目 / 失败取最近条目 mismatch 路径', () => {
  const ok = evaluateApiAssert([makeExchange()], {
    urlPattern: '/api/runs', method: 'GET', status: 200,
    responseJson: { runs: [{ status: 'solved' }] },
    headers: { 'content-type': 'application/json' },
  })
  assert.equal(ok.ok, true)
  assert.equal(ok.matched, 1)
  assert.equal(ok.passed, 1)

  const fail = evaluateApiAssert([
    makeExchange({ seq: 1, responseBodyText: JSON.stringify({ runs: [{ status: 'solved' }] }) }),
    makeExchange({ seq: 2, ts: 200, responseBodyText: JSON.stringify({ runs: [{ status: 'failed' }] }) }),
  ], { urlPattern: '/api/runs', status: 200, responseJson: { runs: [{ status: 'solved' }] }, atLeast: 2 })
  assert.equal(fail.ok, false)
  assert.equal(fail.matched, 2)
  assert.equal(fail.passed, 1)
  assert.equal(fail.latestFailure.entrySeq, 2)
  assert.equal(fail.latestFailure.mismatches[0].path, '$.runs[0].status')

  const notJson = evaluateApiAssert([makeExchange({ responseBodyText: '<html>' })], { urlPattern: '/api/runs', responseJson: { ok: true } })
  assert.equal(notJson.ok, false)
  assert.equal(notJson.latestFailure.mismatches[0].kind, 'not-json')

  const binary = evaluateApiAssert([makeExchange({ responseBodyText: null, responseBodyBinary: true })], { urlPattern: '/api/runs', responseContains: 'ok' })
  assert.equal(binary.latestFailure.mismatches[0].kind, 'binary')

  const unavailable = evaluateApiAssert([makeExchange({ responseBodyText: null, captureErrors: ['response-body: stream closed'] })], { urlPattern: '/api/runs', responseJson: { ok: true } })
  assert.equal(unavailable.latestFailure.mismatches[0].kind, 'capture-unavailable')
  assert.match(unavailable.latestFailure.captureError, /stream closed/)

  // 未完成条目不算候选；requestJson / requestContains / requestHeaders 断言
  const req = evaluateApiAssert([
    makeExchange({ method: 'POST', requestBodyText: '{"id":7}', requestHeaders: { 'x-requested-with': 'smoke' }, responseBodyText: '{"ok":1}' }),
    makeExchange({ seq: 2, finished: false }),
  ], {
    urlPattern: '/api/runs', method: 'post', requestJson: { id: 7 }, requestContains: '"id":', requestHeaders: { 'x-requested-with': 'SMOKE' }, responseContains: '"ok":',
  })
  assert.equal(req.ok, true)
  assert.equal(req.matched, 1)
})

test('flowScan：隐式捕获规则只含 apiAssert / paramDep（apiCapture 按位置注册）；网络断言 / 流量判定', () => {
  const flow = {
    steps: [
      { op: 'apiCapture', urlPattern: '/api/extra' },
      { op: 'apiAssert', urlPattern: '/api/runs', method: 'GET' },
    ],
    expectedChecks: [{ op: 'paramDep', request: '/api/detail', from: '/api/list', field: 'id', in: 'query.id' }],
  }
  const rules = collectImplicitCaptureRules(flow)
  assert.deepEqual(rules.map((r) => `${r.source}:${r.urlPattern}`), ['apiAssert:/api/runs', 'paramDep.from:/api/list'])
  assert.equal(flowUsesTrafficCapture(flow), true)
  assert.equal(flowUsesNetworkAssertions(flow), true)
  assert.equal(flowUsesNetworkAssertions({ steps: [{ op: 'click', target: '#a' }, { op: 'request', urlPattern: '/x', atLeast: 1 }] }), false)
  assert.equal(flowUsesNetworkAssertions({ steps: [{ op: 'request', urlPattern: '/x', count: 2 }] }), true)
  assert.equal(flowUsesNetworkAssertions({ steps: [{ op: 'mock', urlPattern: '/x', action: 'fulfill', delayMs: 10 }] }), true)
})

test('planMockResponse hold（V4 F2）：命中挂起，occurrence 门先于 hold，describeMockRule 带 id', () => {
  assert.deepEqual(planMockResponse({ urlPattern: '/api/x', action: 'hold', id: 'hold-1' }, 0), { action: 'hold', status: 200, delayMs: 0 })
  // occurrence 门：非目标次序放行，目标次序挂起
  assert.deepEqual(planMockResponse({ urlPattern: '/api/x', action: 'hold', id: 'h', occurrence: 2 }, 0).action, 'passthrough')
  assert.deepEqual(planMockResponse({ urlPattern: '/api/x', action: 'hold', id: 'h', occurrence: 2 }, 1).action, 'hold')
  const rule = describeMockRule({ urlPattern: '/api/x', action: 'hold', id: 'hold-1' })
  assert.equal(rule.id, 'hold-1')
  assert.equal(rule.action, 'hold')
  // flowUsesNetworkAssertions：hold mock 与 mockRelease 都触发网络板块
  assert.equal(flowUsesNetworkAssertions({ steps: [{ op: 'mock', urlPattern: '/api/x', action: 'hold', id: 'h' }] }), true)
  assert.equal(flowUsesNetworkAssertions({ steps: [{ op: 'mockRelease', id: 'h' }] }), true)
  assert.equal(flowUsesNetworkAssertions({ steps: [{ op: 'mock', urlPattern: '/api/x', action: 'fulfill', json: {} }] }), false)
})
