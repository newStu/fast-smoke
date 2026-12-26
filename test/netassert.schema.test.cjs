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
  assert.ok(hasError(errorsOf(flowWith([{ op: 'mock', urlPattern: '/api/x', json: {} }])), 'steps[0].action', 'abort'))
})

test('mock 匹配面扩展校验（V4 F1）：method / occurrence / headers / query / continue 约束', () => {
  assert.deepEqual(errorsOf(flowWith([{ op: 'mock', urlPattern: '/api/x', method: 'POST', occurrence: 2, headers: { 'x-a': 'b' }, query: { id: '7' }, action: 'fulfill', json: { ok: 1 } }])), [])
  assert.deepEqual(errorsOf(flowWith([{ op: 'mock', urlPattern: '/api/x', action: 'continue', delayMs: 200 }])), [], 'continue 只带 delayMs 合法')
  assert.ok(hasError(errorsOf(flowWith([{ op: 'mock', urlPattern: '/api/x', occurrence: 0, action: 'fulfill' }])), 'steps[0].occurrence'), 'occurrence ≥ 1')
  assert.ok(hasError(errorsOf(flowWith([{ op: 'mock', urlPattern: '/api/x', method: '', action: 'fulfill' }])), 'steps[0].method'))
  assert.ok(hasError(errorsOf(flowWith([{ op: 'mock', urlPattern: '/api/x', headers: { 'x-a': 1 }, action: 'fulfill' }])), 'steps[0].headers'))
  assert.ok(hasError(errorsOf(flowWith([{ op: 'mock', urlPattern: '/api/x', query: { id: 7 }, action: 'fulfill' }])), 'steps[0].query'))
  assert.ok(hasError(errorsOf(flowWith([{ op: 'mock', urlPattern: '/api/x', query: 'id=7', action: 'fulfill' }])), 'steps[0].query', '对象'))
  assert.ok(hasError(errorsOf(flowWith([{ op: 'mock', urlPattern: '/api/x', action: 'continue', json: { ok: 1 } }])), 'steps[0].json', '不能带 json'))
  assert.ok(hasError(errorsOf(flowWith([{ op: 'mock', urlPattern: '/api/x', action: 'continue', bodyFile: 'a.json' }])), 'steps[0].bodyFile', '不能带 bodyFile'))
  assert.ok(hasError(errorsOf(flowWith([{ op: 'mock', urlPattern: '/api/x', action: 'continue', status: 418 }])), 'steps[0].status', 'status 不生效'))
  assert.ok(hasError(errorsOf(flowWith([{ op: 'mock', urlPattern: '/api/x', sequence: [{ action: 'continue', json: { ok: 1 } }] }])), 'steps[0].sequence[0].json', '不能带 json'))
  // sequence 项 action continue 合法
  assert.deepEqual(errorsOf(flowWith([{ op: 'mock', urlPattern: '/api/x', sequence: [{ action: 'continue', delayMs: 50 }, { action: 'fulfill', json: { ok: 1 } }] }])), [])
})

test('apiAssert query 条件校验（V4 F1）', () => {
  assert.deepEqual(errorsOf(flowWith([{ op: 'apiAssert', urlPattern: '/api/x', query: { id: '7', flag: '' }, status: 200 }])), [])
  assert.ok(hasError(errorsOf(flowWith([{ op: 'apiAssert', urlPattern: '/api/x', query: { id: 7 } }])), 'steps[0].query'))
  assert.ok(hasError(errorsOf(flowWith([{ op: 'apiAssert', urlPattern: '/api/x', query: 'a=b' }])), 'steps[0].query', '对象'))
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

test('mock hold 挂起规则校验（V4 F2）：必须带 id，响应字段是死配置', () => {
  assert.deepEqual(errorsOf(flowWith([{ op: 'mock', urlPattern: '/api/x', action: 'hold', id: 'hold-1' }])), [])
  assert.ok(hasError(errorsOf(flowWith([{ op: 'mock', urlPattern: '/api/x', action: 'hold' }])), 'steps[0].id', '必须带 id'))
  assert.ok(hasError(errorsOf(flowWith([{ op: 'mock', urlPattern: '/api/x', action: 'hold', id: '  ' }])), 'steps[0].id', '必须带 id'))
  assert.ok(hasError(errorsOf(flowWith([{ op: 'mock', urlPattern: '/api/x', action: 'hold', id: 'h', json: { ok: 1 } }])), 'steps[0].json', '不能带 json'))
  assert.ok(hasError(errorsOf(flowWith([{ op: 'mock', urlPattern: '/api/x', action: 'hold', id: 'h', bodyFile: 'a.json' }])), 'steps[0].bodyFile'))
  assert.ok(hasError(errorsOf(flowWith([{ op: 'mock', urlPattern: '/api/x', action: 'hold', id: 'h', status: 200 }])), 'steps[0].status'))
  assert.ok(hasError(errorsOf(flowWith([{ op: 'mock', urlPattern: '/api/x', action: 'hold', id: 'h', delayMs: 100 }])), 'steps[0].delayMs'))
  assert.ok(hasError(errorsOf(flowWith([{ op: 'mock', urlPattern: '/api/x', action: 'hold', id: 'h', sequence: [{ action: 'abort' }] }])), 'steps[0].sequence'))
  assert.ok(hasError(errorsOf(flowWith([{ op: 'mock', urlPattern: '/api/x', action: 'hold', id: 'h', failTimes: 1 }])), 'steps[0].failTimes'))
  // hold 与匹配面字段可组合（occurrence 只挂起第 N 次命中）
  assert.deepEqual(errorsOf(flowWith([{ op: 'mock', urlPattern: '/api/x', action: 'hold', id: 'h', method: 'GET', occurrence: 2 }])), [])
})

test('mockRelease 校验（V4 F2）：id 必填、json / bodyFile 互斥、响应配置类型', () => {
  assert.deepEqual(errorsOf(flowWith([{ op: 'mockRelease', id: 'hold-1' }])) , [])
  assert.deepEqual(errorsOf(flowWith([{ op: 'mockRelease', id: 'hold-1', status: 200, json: { ok: 1 } }])), [])
  assert.deepEqual(errorsOf(flowWith([{ op: 'mockRelease', id: 'hold-1', bodyFile: 'fixture.json', headers: { 'x-a': 'b' }, delayMs: 50 }])), [])
  assert.ok(hasError(errorsOf(flowWith([{ op: 'mockRelease' }])), 'steps[0].id', '必须带 id'))
  assert.ok(hasError(errorsOf(flowWith([{ op: 'mockRelease', id: 'h', json: {}, bodyFile: 'a.json' }])), 'steps[0]', '不能同时出现'))
  assert.ok(hasError(errorsOf(flowWith([{ op: 'mockRelease', id: 'h', status: -1 }])), 'steps[0].status'))
  assert.ok(hasError(errorsOf(flowWith([{ op: 'mockRelease', id: 'h', headers: { a: 1 } }])), 'steps[0].headers'))
  assert.ok(hasError(errorsOf(flowWith([{ op: 'mockRelease', id: 'h', delayMs: -5 }])), 'steps[0].delayMs'))
  assert.ok(hasError(errorsOf(flowWith([{ op: 'mockRelease', id: 'h', bogus: 1 }])), 'steps[0].bogus', '不支持未知字段'))
})

test('假时钟校验（V4 F3）：顶层 clock.install + 五 op 字段', () => {
  const logStep = [{ op: 'log', message: 'x' }]
  assert.deepEqual(errorsOf(flowWith(logStep, { clock: { install: true, time: 1700000000000 } })), [])
  assert.deepEqual(errorsOf(flowWith(logStep, { clock: { install: true } })), [])
  assert.deepEqual(errorsOf(flowWith([{ op: 'clockInstall', time: '2024-02-02' }, { op: 'clockFastForward', ms: 1000 }, { op: 'clockRunFor', ms: 500 }, { op: 'clockPauseAt', time: 1800000000000 }, { op: 'clockResume' }])), [])
  assert.ok(hasError(errorsOf(flowWith(logStep, { clock: { install: false } })), 'clock.install', '必须是 true'))
  assert.ok(hasError(errorsOf(flowWith(logStep, { clock: { install: true, bogus: 1 } })), 'clock.bogus', '不支持未知字段'))
  assert.ok(hasError(errorsOf(flowWith(logStep, { clock: { install: true, time: true } })), 'clock.time', 'epoch 毫秒数或时间字符串'))
  assert.ok(hasError(errorsOf(flowWith([{ op: 'clockFastForward', ms: 0 }])), 'steps[0].ms', '正数'))
  assert.ok(hasError(errorsOf(flowWith([{ op: 'clockRunFor' }])), 'steps[0].ms'))
  assert.ok(hasError(errorsOf(flowWith([{ op: 'clockPauseAt', time: true }])), 'steps[0].time'))
  assert.ok(hasError(errorsOf(flowWith([{ op: 'clockInstall', time: 1, bogus: 2 }])), 'steps[0].bogus', '不支持未知字段'))
})

test('initScript 校验（V4 F4）：addInitScript js/file 二选一 + 内联 js 编译 + 顶层 initScripts', () => {
  assert.deepEqual(errorsOf(flowWith([{ op: 'addInitScript', js: 'window.__x = 1' }])), [])
  assert.deepEqual(errorsOf(flowWith([{ op: 'addInitScript', file: 'stub.js' }])), [])
  assert.ok(hasError(errorsOf(flowWith([{ op: 'addInitScript', js: 'window.__x = 1', file: 'stub.js' }])), 'steps[0]', '只能二选一'))
  assert.ok(hasError(errorsOf(flowWith([{ op: 'addInitScript' }])), 'steps[0]', '其一'))
  assert.ok(hasError(errorsOf(flowWith([{ op: 'addInitScript', js: 'function (' }])), 'steps[0].js', '编译失败'))
  assert.ok(hasError(errorsOf(flowWith([{ op: 'addInitScript', file: '  ' }])), 'steps[0].file'))
  // 顶层 initScripts：内联编译 / .js 文件跳过编译 / 非法形状
  assert.deepEqual(errorsOf(flowWith([{ op: 'log', message: 'x' }], { initScripts: ['window.__a = 1', 'stub.js'] })), [])
  assert.ok(hasError(errorsOf(flowWith([{ op: 'log', message: 'x' }], { initScripts: ['function ('] })), 'initScripts[0]', '编译失败'))
  assert.ok(hasError(errorsOf(flowWith([{ op: 'log', message: 'x' }], { initScripts: [] })), 'initScripts', '非空'))
  assert.ok(hasError(errorsOf(flowWith([{ op: 'log', message: 'x' }], { initScripts: [42] })), 'initScripts[0]'))
})

test('responseOrder 校验（V4 F5）：锚点对象 + expect 令牌白名单', () => {
  assert.deepEqual(errorsOf(flowWith([{ op: 'log', message: 'x' }], {
    expectedChecks: [{ op: 'responseOrder', first: { urlPattern: '/api/a' }, second: { urlPattern: '/api/b', method: 'GET', occurrence: 2 } }],
  })), [])
  assert.deepEqual(errorsOf(flowWith([{ op: 'log', message: 'x' }], {
    expectedChecks: [{ op: 'responseOrder', first: { urlPattern: '/api/a' }, second: { urlPattern: '/api/b' }, expect: ['second-finishes-before-first'] }],
  })), [])
  assert.ok(hasError(errorsOf(flowWith([{ op: 'log', message: 'x' }], { expectedChecks: [{ op: 'responseOrder' }] })), 'expectedChecks[0].first', '锚点对象'))
  assert.ok(hasError(errorsOf(flowWith([{ op: 'log', message: 'x' }], { expectedChecks: [{ op: 'responseOrder', first: { urlPattern: '/api/a' }, second: {} }] })), 'expectedChecks[0].second.urlPattern', '缺少必填'))
  assert.ok(hasError(errorsOf(flowWith([{ op: 'log', message: 'x' }], { expectedChecks: [{ op: 'responseOrder', first: { urlPattern: '/api/a', bogus: 1 }, second: { urlPattern: '/api/b' } }] })), 'expectedChecks[0].first.bogus', '不支持未知字段'))
  assert.ok(hasError(errorsOf(flowWith([{ op: 'log', message: 'x' }], { expectedChecks: [{ op: 'responseOrder', first: { urlPattern: '/api/a', occurrence: 0 }, second: { urlPattern: '/api/b' } }] })), 'expectedChecks[0].first.occurrence', '≥ 1'))
  assert.ok(hasError(errorsOf(flowWith([{ op: 'log', message: 'x' }], { expectedChecks: [{ op: 'responseOrder', first: { urlPattern: '/api/a' }, second: { urlPattern: '/api/b' }, expect: ['bogus-token'] }] })), 'expectedChecks[0].expect[0]', '令牌'))
  // responseOrder 进 expectedChecks 只读白名单
  assert.deepEqual(errorsOf(flowWith([{ op: 'log', message: 'x' }], {
    expectedChecks: [{ op: 'responseOrder', first: { urlPattern: '/api/a' }, second: { urlPattern: '/api/b' }, label: '竞态', message: '后发先回' }],
  })), [])
})
