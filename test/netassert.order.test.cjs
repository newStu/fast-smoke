'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const {
  evaluateOrder,
  evaluateForbid,
  evaluateRequestCount,
  evaluateParamDep,
  extractPath,
  parseInSelector,
  describeSequence,
} = require('../dist/src/netassert/order.cjs')

function entry(url, opts = {}) {
  const ts = opts.ts === undefined ? 0 : opts.ts
  return {
    url,
    method: opts.method || 'GET',
    status: opts.status === undefined ? 200 : opts.status,
    ts,
    finishedAt: opts.finishedAt === undefined ? ts + 50 : opts.finishedAt,
    finished: opts.finished === undefined ? true : opts.finished,
    frameUrl: opts.frameUrl === undefined ? null : opts.frameUrl,
    seq: opts.seq,
  }
}

test('evaluateOrder：A 响应完成 → B 才发起 通过（依赖序锚点）', () => {
  const entries = [
    entry('/api/list', { ts: 0, finishedAt: 100 }),
    entry('/api/detail', { ts: 120, finishedAt: 150 }),
  ]
  const result = evaluateOrder(entries, { urls: ['/api/list', '/api/detail'] })
  assert.equal(result.ok, true)
  assert.deepEqual(result.violations, [])
  assert.equal(result.pairs.length, 1)
  assert.equal(result.pairs[0].ok, true)
  assert.equal(result.pairs[0].deltaMs, 20)
})

test('evaluateOrder：B 在 A 响应完成前发起 → order-violated 带负时间差与实际序列', () => {
  const entries = [
    entry('/api/detail', { ts: 0, finishedAt: 10 }),
    entry('/api/list', { ts: 0, finishedAt: 200 }),
  ]
  const result = evaluateOrder(entries, { urls: ['/api/list', '/api/detail'] })
  assert.equal(result.ok, false)
  const v = result.violations[0]
  assert.equal(v.kind, 'order-violated')
  assert.equal(v.before, '/api/list')
  assert.equal(v.after, '/api/detail')
  assert.ok(v.deltaMs < 0)
  assert.ok(result.actualSequence.some((line) => line.includes('/api/detail')))
})

test('evaluateOrder：B 根本没出现 → order-violated；A 未完成 → unfinished；缺 A → missing-url', () => {
  const noB = evaluateOrder([entry('/api/list', { ts: 0, finishedAt: 10 })], { urls: ['/api/list', '/api/detail'] })
  assert.equal(noB.ok, false)
  assert.equal(noB.violations[0].kind, 'order-violated')
  assert.equal(noB.violations[0].deltaMs, null)

  const unfinished = evaluateOrder([entry('/api/list', { ts: 0, finished: false, finishedAt: null })], { urls: ['/api/list', '/api/detail'] })
  assert.equal(unfinished.ok, false)
  assert.equal(unfinished.violations[0].kind, 'unfinished')

  const missing = evaluateOrder([entry('/api/other')], { urls: ['/api/list', '/api/detail'] })
  assert.equal(missing.ok, false)
  assert.equal(missing.violations[0].kind, 'missing-url')
})

test('evaluateOrder：链式 urls 展开逐对（A→B→C），B 未完成时 C 环节报 unfinished', () => {
  const ok = evaluateOrder([
    entry('/a', { ts: 0, finishedAt: 10 }),
    entry('/b', { ts: 20, finishedAt: 40 }),
    entry('/c', { ts: 50, finishedAt: 70 }),
  ], { urls: ['/a', '/b', '/c'] })
  assert.equal(ok.ok, true)
  assert.equal(ok.pairs.length, 2)

  const bad = evaluateOrder([
    entry('/a', { ts: 0, finishedAt: 10 }),
    entry('/c', { ts: 15, finishedAt: 20 }),
    entry('/b', { ts: 30, finishedAt: 40 }),
  ], { urls: ['/a', '/b', '/c'] })
  assert.equal(bad.ok, false)
  assert.equal(bad.violations[0].before, '/b')
  assert.equal(bad.violations[0].after, '/c')
})

test('evaluateOrder：同一 URL 多发默认不失败；strict 全序显式开关拦截乱序', () => {
  const multi = evaluateOrder([
    entry('/a', { ts: 0, finishedAt: 10 }),
    entry('/a', { ts: 20, finishedAt: 30 }),
    entry('/b', { ts: 40, finishedAt: 50 }),
  ], { urls: ['/a', '/b'] })
  assert.equal(multi.ok, true, '多发默认不失败')

  const strictBad = evaluateOrder([
    entry('/b', { ts: 0, finishedAt: 5 }),
    entry('/a', { ts: 10, finishedAt: 20 }),
  ], { urls: ['/a', '/b'], strict: true })
  assert.equal(strictBad.ok, false)
  assert.equal(strictBad.violations[0].kind, 'order-violated')

  const strictOk = evaluateOrder([
    entry('/a', { ts: 0, finishedAt: 5 }),
    entry('/a', { ts: 6, finishedAt: 9 }),
    entry('/b', { ts: 10, finishedAt: 20 }),
  ], { urls: ['/a', '/b'], strict: true })
  assert.equal(strictOk.ok, true)
})

test('evaluateOrder：frameUrl 过滤只统计该 frame 内请求', () => {
  const entries = [
    entry('/api/list', { ts: 0, finishedAt: 100, frameUrl: 'http://h/iframe' }),
    entry('/api/detail', { ts: 50, finishedAt: 60, frameUrl: 'http://h/main' }),
  ]
  const filtered = evaluateOrder(entries, { urls: ['/api/list', '/api/detail'], frameUrl: 'http://h/iframe' })
  assert.equal(filtered.ok, false, '主 frame 的 detail 不算 iframe 内的依赖')
})

test('evaluateForbid：命中即失败（含失败请求 status 0）、method 过滤、frameUrl 过滤', () => {
  const entries = [
    entry('/api/deprecated/check', { ts: 0 }),
    entry('/api/other', { ts: 1 }),
    entry('/api/deprecated/x', { status: 0, ts: 2 }),
  ]
  const hit = evaluateForbid(entries, { urlPattern: '/api/deprecated' })
  assert.equal(hit.ok, false)
  assert.equal(hit.matched.length, 2)
  assert.ok(hit.matchedSummaries.some((s) => s.includes('/api/deprecated/check')))
  const ok = evaluateForbid(entries, { urlPattern: '/api/deprecated', method: 'POST' })
  assert.equal(ok.ok, true)
  const framed = evaluateForbid(entries, { urlPattern: '/api/deprecated', frameUrl: 'http://h/iframe' })
  assert.equal(framed.ok, true)
})

test('evaluateRequestCount：count 等满才过 / 超了立即失败；atMost 超上限失败；not 命中即失败', () => {
  const one = [entry('/api/save', { status: 0 })]
  assert.equal(evaluateRequestCount(one, { urlPattern: '/api/save', count: 3 }).status, 'pending')
  assert.equal(evaluateRequestCount(one, { urlPattern: '/api/save', count: 1 }).status, 'pass')
  const over = evaluateRequestCount([entry('/api/save'), entry('/api/save')], { urlPattern: '/api/save', count: 1 })
  assert.equal(over.status, 'fail')
  assert.equal(over.reason, 'request-count-mismatch')
  const atMost = evaluateRequestCount([entry('/api/save'), entry('/api/save')], { urlPattern: '/api/save', atMost: 1 })
  assert.equal(atMost.status, 'fail')
  assert.equal(evaluateRequestCount([entry('/api/save')], { urlPattern: '/api/save', atLeast: 1, atMost: 3 }).status, 'pass')
  assert.equal(evaluateRequestCount([], { urlPattern: '/api/save', not: true }).status, 'pass')
  const forbidden = evaluateRequestCount([entry('/api/save')], { urlPattern: '/api/save', not: true })
  assert.equal(forbidden.status, 'fail')
  assert.equal(forbidden.reason, 'request-forbidden')
  // status 过滤：null in-flight 不算命中
  assert.equal(evaluateRequestCount([entry('/api/save', { status: null })], { urlPattern: '/api/save', status: 200, count: 1 }).status, 'pending')
})

test('extractPath / parseInSelector：点路径 + 下标 + 非法选择器', () => {
  const json = { items: [{ id: 7 }, { id: 8 }], nested: { a: [1, 2] } }
  assert.deepEqual(extractPath(json, 'items[0].id'), { found: true, value: 7 })
  assert.deepEqual(extractPath(json, 'nested.a[1]'), { found: true, value: 2 })
  assert.deepEqual(extractPath(json, 'items[5].id'), { found: false })
  assert.deepEqual(extractPath(json, 'missing'), { found: false })
  assert.deepEqual(parseInSelector('query.id'), { kind: 'query', name: 'id' })
  assert.deepEqual(parseInSelector('body.items[0].id'), { kind: 'body-path', path: 'items[0].id' })
  assert.deepEqual(parseInSelector('body'), { kind: 'body' })
  assert.equal(parseInSelector('header.x').kind, 'invalid')
})

test('evaluateParamDep：query 携带 A 响应字段（number id → query 字符串比较）', () => {
  const entries = [
    entry('/api/list', { ts: 0, finishedAt: 100, seq: 1 }),
    entry('/api/detail?id=7', { ts: 120, finishedAt: 150, seq: 2 }),
  ]
  const bodies = { 1: JSON.stringify({ items: [{ id: 7 }] }) }
  const lookup = {
    responseBodyText: (e) => bodies[e.seq] || null,
    requestBodyText: () => null,
  }
  const ok = evaluateParamDep(entries, { request: '/api/detail', from: '/api/list', field: 'items[0].id', in: 'query.id' }, lookup)
  assert.equal(ok.ok, true)
  assert.equal(ok.expected, 7)
  assert.equal(ok.actual, '7')
  assert.equal(ok.fromSeq, 1)
  assert.equal(ok.requestSeq, 2)
})

test('evaluateParamDep：body.<path> 与 body 原文、失败带 expected/actual、来源未捕获给明确说明', () => {
  const entries = [
    entry('/api/list', { ts: 0, finishedAt: 100, seq: 1 }),
    entry('/api/detail', { ts: 120, finishedAt: 150, seq: 2 }),
  ]
  const lookup = {
    responseBodyText: (e) => (e.seq === 1 ? JSON.stringify({ items: [{ id: 7 }] }) : null),
    requestBodyText: () => JSON.stringify({ id: 7, meta: { src: 'list-7' } }),
  }
  const byPath = evaluateParamDep(entries, { request: '/api/detail', from: '/api/list', field: 'items[0].id', in: 'body.id' }, lookup)
  assert.equal(byPath.ok, true)
  const byRaw = evaluateParamDep(entries, { request: '/api/detail', from: '/api/list', field: 'items[0].id', in: 'body' }, lookup)
  assert.equal(byRaw.ok, true)

  const mismatch = evaluateParamDep(entries, { request: '/api/detail', from: '/api/list', field: 'items[0].id', in: 'body.id' }, {
    responseBodyText: () => JSON.stringify({ items: [{ id: 7 }] }),
    requestBodyText: () => JSON.stringify({ id: 99 }),
  })
  assert.equal(mismatch.ok, false)
  assert.equal(mismatch.reason, 'param-dep-mismatch')
  assert.equal(mismatch.expected, 7)
  assert.equal(mismatch.actual.value, 99)

  const noBody = evaluateParamDep(entries, { request: '/api/detail', from: '/api/list', field: 'items[0].id', in: 'query.id' }, {
    responseBodyText: () => null,
    requestBodyText: () => null,
  })
  assert.equal(noBody.ok, false)
  assert.match(noBody.detail, /来源响应体未捕获|未捕获/)
})

test('describeSequence：method + 打码 URL + status', () => {
  const lines = describeSequence([entry('http://h/api/a?token=secret', { ts: 1 })])
  assert.equal(lines.length, 1)
  assert.match(lines[0], /^GET http:\/\/h\/api\/a\?token=\*\*\* 200$/)
  assert.equal(lines[0].includes('secret'), false)
})
