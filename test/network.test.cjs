'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const {
  redactUrl,
  redactText,
  summarizeNetwork,
  parseUrlPattern,
  validateUrlPattern,
  compileUrlPattern,
  countMatchedRequests,
  recentRequests,
  headersSubsetMatch,
  querySubsetMatch,
} = require('../dist/src/lib/network.cjs')

test('redactUrl：只打码 query 值，保留 path / 参数名 / hash', () => {
  assert.equal(redactUrl('http://127.0.0.1:2815/agent/console/api/runs?judgeScoreBelow=5&token=secret#frag'),
    'http://127.0.0.1:2815/agent/console/api/runs?judgeScoreBelow=***&token=***#frag')
  assert.equal(redactUrl('/api/echo?q=hello'), '/api/echo?q=***')
  assert.equal(redactUrl('http://x/a/b'), 'http://x/a/b')
  assert.equal(redactUrl('http://x/a?'), 'http://x/a?')
  assert.equal(redactUrl('http://x/a?flag&a=1&'), 'http://x/a?flag&a=***&')
  assert.equal(redactUrl(''), '')
  assert.equal(redactUrl(null), '')
})

test('redactText：打码文本里嵌的 http(s) URL query 值', () => {
  const text = 'Failed to load http://127.0.0.1:9/api/x?token=abc&k=v: 500'
  assert.equal(redactText(text), 'Failed to load http://127.0.0.1:9/api/x?token=***&k=***: 500')
  assert.equal(redactText('no url here'), 'no url here')
})

test('summarizeNetwork：url + method + status 全同合并计 count，total 为原始条数，按首次出现排序', () => {
  const entries = [
    { url: 'http://h/api/a?token=1', method: 'get', status: 200 },
    { url: 'http://h/api/b', method: 'GET', status: 200 },
    { url: 'http://h/api/a?token=2', method: 'GET', status: 200 }, // 打码后同一条
    { url: 'http://h/api/a?token=3', method: 'GET', status: 500 },
    { url: 'http://h/api/c', method: 'POST', status: null },
  ]
  const summary = summarizeNetwork(entries)
  assert.equal(summary.total, 5)
  assert.deepEqual(summary.requests, [
    { url: 'http://h/api/a?token=***', method: 'GET', status: 200, count: 2 },
    { url: 'http://h/api/b', method: 'GET', status: 200, count: 1 },
    { url: 'http://h/api/a?token=***', method: 'GET', status: 500, count: 1 },
    { url: 'http://h/api/c', method: 'POST', status: null, count: 1 },
  ])
  assert.deepEqual(summarizeNetwork(undefined), { total: 0, requests: [] })
})

test('parseUrlPattern：/pattern/flags 为正则，其它是子串；非法正则报错', () => {
  assert.deepEqual(parseUrlPattern('/api/echo'), { type: 'substring', value: '/api/echo' })
  assert.deepEqual(parseUrlPattern('judgeScoreBelow=5'), { type: 'substring', value: 'judgeScoreBelow=5' })
  assert.deepEqual(parseUrlPattern('/\\/api\\/echo\\?q=/i'), { type: 'regex', source: '\\/api\\/echo\\?q=', flags: 'i' })
  assert.equal(parseUrlPattern('/[a-/i').type, 'invalid')
  assert.match(validateUrlPattern('/[a-/i'), /无效/)
  assert.equal(validateUrlPattern(''), 'urlPattern 必须是非空字符串')
  assert.equal(validateUrlPattern('/api/echo'), null)
})

test('compileUrlPattern：子串 / 正则（含 g 标志不粘连）', () => {
  const sub = compileUrlPattern('/api/echo')
  assert.equal(sub('http://h/api/echo?q=1'), true)
  assert.equal(sub('http://h/api/other'), false)
  const re = compileUrlPattern('/\\/api\\/(echo|ping)$/')
  assert.equal(re('http://h/api/echo'), true)
  const globalRe = compileUrlPattern('/api/g')
  assert.equal(globalRe('http://h/api'), true)
  assert.equal(globalRe('http://h/api'), true) // lastIndex 重置，第二次仍命中
})

test('countMatchedRequests：pattern + method + status 过滤，status 未指定时 in-flight 也算', () => {
  const entries = [
    { url: 'http://h/api/echo?token=a', method: 'GET', status: 200 },
    { url: 'http://h/api/echo?token=b', method: 'GET', status: 200 },
    { url: 'http://h/api/echo?token=c', method: 'POST', status: 200 },
    { url: 'http://h/api/echo?token=d', method: 'GET', status: 500 },
    { url: 'http://h/api/echo?token=e', method: 'GET', status: null },
  ]
  assert.equal(countMatchedRequests(entries, { urlPattern: '/api/echo' }), 5)
  assert.equal(countMatchedRequests(entries, { urlPattern: '/api/echo', method: 'get' }), 4)
  assert.equal(countMatchedRequests(entries, { urlPattern: '/api/echo', method: 'GET', status: 200 }), 2)
  assert.equal(countMatchedRequests(entries, { urlPattern: '/\\/api\\/echo/i', status: 500 }), 1)
  assert.equal(countMatchedRequests(entries, { urlPattern: '/api/none' }), 0)
})

test('headersSubsetMatch（V4 F1）：键名大小写不敏感子集匹配，其余头不参与', () => {
  const actual = { 'Content-Type': 'application/json', 'X-Smoke-Probe': 'probe-yes' }
  assert.equal(headersSubsetMatch(actual, { 'x-smoke-probe': 'probe-yes' }), true)
  assert.equal(headersSubsetMatch(actual, { 'content-type': 'application/json', 'X-SMOKE-PROBE': 'probe-yes' }), true)
  assert.equal(headersSubsetMatch(actual, { 'x-smoke-probe': 'other' }), false)
  assert.equal(headersSubsetMatch(actual, { 'x-missing': 'a' }), false)
  assert.equal(headersSubsetMatch({}, {}), true, '空期望恒过')
  assert.equal(headersSubsetMatch(null, { 'x-a': 'b' }), false, '无头时非空期望不过')
  assert.equal(headersSubsetMatch(actual, undefined), true, '未指定期望不过滤')
})

test('querySubsetMatch（V4 F1）：参数键值全等子集匹配，无 query 串不过', () => {
  assert.equal(querySubsetMatch('http://h/api/detail?id=7&src=list', { id: '7' }), true)
  assert.equal(querySubsetMatch('http://h/api/detail?id=7', { id: '7', src: 'x' }), false, '期望的键缺失不过')
  assert.equal(querySubsetMatch('http://h/api/detail?id=8', { id: '7' }), false)
  assert.equal(querySubsetMatch('http://h/api/detail', { id: '7' }), false, '无 query 串不过')
  assert.equal(querySubsetMatch('http://h/api/detail?id=7', {}), true, '空期望恒过')
  assert.equal(querySubsetMatch('/api/detail?id=7', { id: '7' }), true, '相对 URL 同样可匹配')
  assert.equal(querySubsetMatch('http://h/api/detail?id=a%20b', { id: 'a b' }), true, 'URL 编码解码后比较')
})

test('recentRequests：取尾部 limit 条并打码 URL，按原顺序', () => {
  const entries = Array.from({ length: 5 }, (_, i) => ({
    url: 'http://h/api/' + i + '?token=s' + i,
    method: 'get',
    status: 200,
    ts: i,
  }))
  const tail = recentRequests(entries, 3)
  assert.equal(tail.length, 3)
  assert.deepEqual(tail.map((e) => e.ts), [2, 3, 4])
  assert.equal(tail[0].url, 'http://h/api/2?token=***')
  assert.equal(tail[0].method, 'GET')
  assert.equal(recentRequests(entries, 20).length, 5)
})
