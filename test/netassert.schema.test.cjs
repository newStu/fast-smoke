'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { validateFlow, validateSingleOp } = require('../dist/src/flowSchema.cjs')

function flowWith(steps, extra = {}) {
  return { kind: 'smoke-flow', version: 1, name: 'net-schema', target: 'testbed', steps, ...extra }
}
function errorsOf(flow) {
  return validateFlow(flow, { adapterName: 'testbed', adapterHasCastLocale: true }).errors
}
function hasError(errors, pathPart, messagePart) {
  return errors.some((e) => String(e.path).includes(pathPart) && (!messagePart || String(e.message).includes(messagePart)))
}

test('request 次数断言字段校验：count / atLeast / atMost / not 合法组合与互斥', () => {
  assert.deepEqual(errorsOf(flowWith([{ op: 'request', urlPattern: '/api/x', count: 3 }])), [])
  assert.deepEqual(errorsOf(flowWith([{ op: 'request', urlPattern: '/api/x', atMost: 3 }])), [])
  assert.deepEqual(errorsOf(flowWith([{ op: 'request', urlPattern: '/api/x', atLeast: 1, atMost: 3 }])), [])
  assert.deepEqual(errorsOf(flowWith([{ op: 'request', urlPattern: '/api/x', not: true }])), [])
  assert.ok(hasError(errorsOf(flowWith([{ op: 'request', urlPattern: '/api/x', count: 1, atLeast: 1 }])), 'steps[0]', 'count 与 atLeast 不能同时出现'))
  assert.ok(hasError(errorsOf(flowWith([{ op: 'request', urlPattern: '/api/x', count: 1, atMost: 1 }])), 'steps[0]', 'count 与 atMost 不能同时出现'))
  assert.ok(hasError(errorsOf(flowWith([{ op: 'request', urlPattern: '/api/x', not: true, count: 1 }])), 'steps[0]', 'not'))
  assert.ok(hasError(errorsOf(flowWith([{ op: 'request', urlPattern: '/api/x', atMost: -1 }])), 'steps[0].atMost'))
  assert.ok(hasError(errorsOf(flowWith([{ op: 'request', urlPattern: '/api/x', count: 1.5 }])), 'steps[0].count'))
  assert.deepEqual(validateSingleOp({ op: 'request', urlPattern: '/api/x', not: true }), { ok: true, errors: [] })
})

test('mock 增强字段校验：delayMs / sequence / failTimes 与互斥规则', () => {
  assert.deepEqual(errorsOf(flowWith([{ op: 'mock', urlPattern: '/api/x', action: 'fulfill', json: { ok: 1 }, delayMs: 1000 }])), [])
  assert.deepEqual(errorsOf(flowWith([{
    op: 'mock', urlPattern: '/api/save',
    sequence: [{ action: 'abort' }, { action: 'abort' }, { action: 'fulfill', json: { ok: 1 }, status: 201, delayMs: 10 }],
  }])), [], 'sequence 时顶层 action 可省、json/bodyFile 互斥项可省')
  assert.deepEqual(errorsOf(flowWith([{ op: 'mock', urlPattern: '/api/save', action: 'fulfill', json: { ok: 1 }, failTimes: 2 }])), [])
  assert.ok(hasError(errorsOf(flowWith([{ op: 'mock', urlPattern: '/api/x', action: 'fulfill', json: {}, delayMs: -1 }])), 'steps[0].delayMs'))
  assert.ok(hasError(errorsOf(flowWith([{ op: 'mock', urlPattern: '/api/x', action: 'fulfill', json: {}, failTimes: 1.5 }])), 'steps[0].failTimes'))
  assert.ok(hasError(errorsOf(flowWith([{ op: 'mock', urlPattern: '/api/x', action: 'fulfill', sequence: [{ action: 'abort' }], failTimes: 1 }])), 'steps[0]', 'sequence 与 failTimes'))
  assert.ok(hasError(errorsOf(flowWith([{ op: 'mock', urlPattern: '/api/x', action: 'fulfill', sequence: [{ action: 'abort' }], json: {} }])), 'steps[0]', 'sequence 与顶层 json'))
  assert.ok(hasError(errorsOf(flowWith([{ op: 'mock', urlPattern: '/api/x', sequence: [] }])), 'steps[0].sequence', '非空'))
  assert.ok(hasError(errorsOf(flowWith([{ op: 'mock', urlPattern: '/api/x', sequence: [{ action: 'abort', bogus: 1 }] }])), 'steps[0].sequence[0].bogus', '未知字段'))
  assert.ok(hasError(errorsOf(flowWith([{ op: 'mock', urlPattern: '/api/x', sequence: [{ action: 'abort', json: {}, bodyFile: 'a.json' }] }])), 'steps[0].sequence[0]', 'json 与 bodyFile'))
  // 旧 shape 不变
  assert.ok(hasError(errorsOf(flowWith([{ op: 'mock', urlPattern: '/api/x', json: {} }])), 'steps[0].action', 'abort 或 fulfill'))
})

test('apiCapture / apiAssert 校验：合法形状 + 条件必填 + mode / 头 / 正则 / 未知字段', () => {
  assert.deepEqual(errorsOf(flowWith([{ op: 'apiCapture', urlPattern: '/api/runs', method: 'GET' }])), [])
  assert.deepEqual(errorsOf(flowWith([{ op: 'apiCapture' }])), [], '省略 urlPattern = 捕获全部')
  assert.ok(hasError(errorsOf(flowWith([{ op: 'apiCapture', urlPattern: '/api/x', bogus: 1 }])), 'steps[0].bogus', '不支持未知字段'))

  const fullAssert = {
    op: 'apiAssert', urlPattern: '/api/runs', method: 'GET', status: 200, atLeast: 1, timeout: 5000, mode: 'subset',
    responseJson: { runs: [{ status: 'solved' }] }, requestJson: { a: 1 }, responseContains: 'solved', requestContains: 'a',
    headers: { 'content-type': 'application/json' }, requestHeaders: { 'x-a': 'b' },
  }
  assert.deepEqual(errorsOf(flowWith([fullAssert])), [])
  assert.deepEqual(errorsOf(flowWith([{ op: 'apiAssert', urlPattern: '/api/runs', status: 200 }])), [], 'status 可作唯一断言条件')
  assert.ok(hasError(errorsOf(flowWith([{ op: 'apiAssert', urlPattern: '/api/runs' }])), 'steps[0]', '至少需要一个断言条件字段'))
  assert.ok(hasError(errorsOf(flowWith([{ op: 'apiAssert', urlPattern: '/api/runs', mode: 'loose', status: 200 }])), 'steps[0].mode', 'subset 或 exact'))
  assert.ok(hasError(errorsOf(flowWith([{ op: 'apiAssert', urlPattern: '/[/', status: 200 }])), 'steps[0].urlPattern', '正则无效'))
  assert.ok(hasError(errorsOf(flowWith([{ op: 'apiAssert', urlPattern: '/api/runs', headers: { a: 1 } }])), 'steps[0].headers.a', '非空字符串'))
  assert.ok(hasError(errorsOf(flowWith([{ op: 'apiAssert', urlPattern: '/api/runs', responseContains: '' }])), 'steps[0].responseContains', '非空字符串'))
  assert.ok(hasError(errorsOf(flowWith([{ op: 'apiAssert', urlPattern: '/api/runs', atLeast: 0, status: 200 }])), 'steps[0].atLeast'))
  assert.ok(hasError(errorsOf(flowWith([{ op: 'apiAssert', urlPattern: '/api/runs', responseJson: {}, unknownField: 1 }])), 'steps[0].unknownField', '不支持未知字段'))
})

test('expectedChecks 网络检查 op：order / forbid / paramDep 校验', () => {
  assert.deepEqual(errorsOf(flowWith([{ op: 'log', message: 'x' }], {
    expectedChecks: [
      { op: 'order', urls: ['/api/list', '/api/detail'] },
      { op: 'order', urls: ['/api/a', '/api/b', '/api/c'], strict: true, frame: '#if' },
      { op: 'forbid', urlPattern: '/api/deprecated', method: 'GET' },
      { op: 'paramDep', request: '/api/detail', from: '/api/list', field: 'items[0].id', in: 'query.id' },
    ],
  })), [])
  assert.ok(hasError(errorsOf(flowWith([{ op: 'log', message: 'x' }], { expectedChecks: [{ op: 'order', urls: ['/api/a'] }] })), 'expectedChecks[0].urls', '至少需要 2 项'))
  assert.ok(hasError(errorsOf(flowWith([{ op: 'log', message: 'x' }], { expectedChecks: [{ op: 'order', urls: ['/api/a', '/api/b'], strict: 'yes' }] })), 'expectedChecks[0].strict'))
  assert.ok(hasError(errorsOf(flowWith([{ op: 'log', message: 'x' }], { expectedChecks: [{ op: 'forbid' }] })), 'expectedChecks[0].urlPattern', '缺少必填字段'))
  assert.ok(hasError(errorsOf(flowWith([{ op: 'log', message: 'x' }], { expectedChecks: [{ op: 'paramDep', request: '/api/detail', from: '/api/list', field: 'id' }] })), 'expectedChecks[0].in', '缺少必填字段'))
  assert.ok(hasError(errorsOf(flowWith([{ op: 'log', message: 'x' }], { expectedChecks: [{ op: 'paramDep', request: '/api/detail', from: '/api/list', field: 'id', in: 'cookie.x' }] })), 'expectedChecks[0].in', 'query'))
  assert.ok(hasError(errorsOf(flowWith([{ op: 'log', message: 'x' }], { expectedChecks: [{ op: 'paramDep', request: '/api/detail', from: '/api/list', field: '.bad', in: 'query.id' }] })), 'expectedChecks[0].field'))
  // expectedChecks 仍只读：禁止派发类 op
  assert.ok(hasError(errorsOf(flowWith([{ op: 'log', message: 'x' }], { expectedChecks: [{ op: 'click', target: '#a' }] })), 'expectedChecks[0]', '只允许只读检查 op'))
})
