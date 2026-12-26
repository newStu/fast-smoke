'use strict'
// V4 F5：responseOrder 并发乱序完成语义（纯函数判定 + flowScan 联动）。
const test = require('node:test')
const assert = require('node:assert/strict')
const { evaluateResponseOrder, resolveResponseOrderAnchor, RESPONSE_ORDER_TOKENS } = require('../dist/src/netassert/responseOrder.cjs')
const { flowUsesNetworkAssertions } = require('../dist/src/netassert/flowScan.cjs')

const FIRST = { urlPattern: '/api/detail' }
const SECOND = { urlPattern: '/api/list-slow' }

// 重叠在途 + 逆序完成：A 先发起、最后完成；B 后发起、先完成
const overlapEntries = [
  { seq: 1, url: 'http://h/api/detail?id=1', method: 'GET', ts: 100, finishedAt: 500, finished: true },
  { seq: 2, url: 'http://h/api/list-slow', method: 'GET', ts: 120, finishedAt: 300, finished: true },
]

test('evaluateResponseOrder：缺省三条全查全绿（重叠在途 + 逆序完成）', () => {
  const r = evaluateResponseOrder(overlapEntries, { first: FIRST, second: SECOND })
  assert.equal(r.ok, true, JSON.stringify(r.violations))
  assert.equal(r.first.seq, 1)
  assert.equal(r.second.seq, 2)
  assert.equal(r.violations.length, 0)
})

test('evaluateResponseOrder：各令牌单独判定——违规带两锚点 seq/ts/finishedAt 对照', () => {
  // first-starts-before-second：detail 先发起 → 过
  const t1 = evaluateResponseOrder(overlapEntries, { first: FIRST, second: SECOND, expect: ['first-starts-before-second'] })
  assert.equal(t1.ok, true)
  // second-finishes-before-first：list-slow 先完成 → 过
  const t2 = evaluateResponseOrder(overlapEntries, { first: FIRST, second: SECOND, expect: ['second-finishes-before-first'] })
  assert.equal(t2.ok, true)
  // second-starts-before-first-finishes：120 < 500 → 过
  const t3 = evaluateResponseOrder(overlapEntries, { first: FIRST, second: SECOND, expect: ['second-starts-before-first-finishes'] })
  assert.equal(t3.ok, true)

  // 逆序完成不成立：detail（first）先完成 → 违规带对照
  const v = evaluateResponseOrder(overlapEntries, { first: FIRST, second: SECOND, expect: ['second-finishes-before-first'].length ? [] : [] })
  assert.equal(v.ok, true)
  const normalOrder = [
    { seq: 1, url: 'http://h/api/detail?id=1', method: 'GET', ts: 100, finishedAt: 200, finished: true },
    { seq: 2, url: 'http://h/api/list-slow', method: 'GET', ts: 120, finishedAt: 300, finished: true },
  ]
  const v2 = evaluateResponseOrder(normalOrder, { first: FIRST, second: SECOND, expect: ['second-finishes-before-first'] })
  assert.equal(v2.ok, false)
  assert.equal(v2.violations[0].kind, 'response-order-violated')
  assert.equal(v2.violations[0].token, 'second-finishes-before-first')
  assert.equal(v2.first.finishedAt, 200)
  assert.equal(v2.second.finishedAt, 300)
  assert.match(v2.violations[0].detail, /#1/)
})

test('evaluateResponseOrder：锚点挂起中记 unfinished（executor 轮询等释放），缺锚点记 missing-request', () => {
  const held = [
    { seq: 1, url: 'http://h/api/detail?id=1', method: 'GET', ts: 100, finishedAt: null, finished: false },
    { seq: 2, url: 'http://h/api/list-slow', method: 'GET', ts: 120, finishedAt: 300, finished: true },
  ]
  const r = evaluateResponseOrder(held, { first: FIRST, second: SECOND })
  assert.equal(r.ok, false)
  assert.ok(r.violations.some((v) => v.kind === 'unfinished'))
  const missing = evaluateResponseOrder([overlapEntries[1]], { first: FIRST, second: SECOND })
  assert.equal(missing.ok, false)
  assert.ok(missing.violations.some((v) => v.kind === 'missing-request'))
})

test('resolveResponseOrderAnchor：按 ts 排序取第 occurrence 条命中', () => {
  const pool = [
    { seq: 1, url: 'http://h/api/echo', method: 'GET', ts: 300, finishedAt: 400, finished: true },
    { seq: 2, url: 'http://h/api/echo', method: 'GET', ts: 100, finishedAt: 200, finished: true },
    { seq: 3, url: 'http://h/api/echo', method: 'POST', ts: 50, finishedAt: 60, finished: true },
  ]
  assert.equal(resolveResponseOrderAnchor(pool, { urlPattern: '/api/echo', method: 'GET' }).entry.seq, 2, 'ts 序第 1 条')
  assert.equal(resolveResponseOrderAnchor(pool, { urlPattern: '/api/echo', method: 'GET', occurrence: 2 }).entry.seq, 1, 'ts 序第 2 条')
  assert.equal(resolveResponseOrderAnchor(pool, { urlPattern: '/api/echo', method: 'POST' }).entry.seq, 3, 'method 过滤')
  assert.equal(resolveResponseOrderAnchor(pool, { urlPattern: '/api/echo', method: 'GET', occurrence: 3 }), null, '超出命中数')
})

test('RESPONSE_ORDER_TOKENS 白名单 + flowScan 联动', () => {
  assert.deepEqual(RESPONSE_ORDER_TOKENS, ['first-starts-before-second', 'second-finishes-before-first', 'second-starts-before-first-finishes'])
  assert.equal(flowUsesNetworkAssertions({ expectedChecks: [{ op: 'responseOrder', first: FIRST, second: SECOND }] }), true)
})
