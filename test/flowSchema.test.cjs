'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { validateFlow } = require('../dist/src/flowSchema.cjs')

function baseFlow(overrides = {}) {
  return {
    kind: 'smoke-flow',
    version: 1,
    name: 'sample-flow',
    target: 'testbed',
    steps: [{ op: 'log', message: 'hello' }],
    ...overrides,
  }
}

function errorsOf(flow, options) {
  const result = validateFlow(flow, options)
  return result.errors
}

function hasError(errors, pathPart, messagePart) {
  return errors.some((e) => String(e.path).includes(pathPart) && (!messagePart || String(e.message).includes(messagePart)))
}

test('合法的最小 flow 通过校验', () => {
  assert.deepEqual(validateFlow(baseFlow()), { ok: true, errors: [] })
})

test('合法完整 flow（setup / viewport / locale 有 castLocale / target 匹配 adapterName）通过', () => {
  const flow = baseFlow({
    locale: 'zh',
    baseUrl: 'http://127.0.0.1:1234',
    viewport: { width: 1440, height: 900 },
    stopOnFailure: false,
    waitTimeout: 5000,
    setup: [{ op: 'sleep', ms: 10 }],
    steps: [
      { op: 'goto', path: '/fixture.html' },
      { op: 'click', target: 'text=保存', button: 'right', double: true, offset: { x: 1, y: 2 }, index: 1 },
      { op: 'move', x: 10, y: 20 },
      { op: 'input', target: '#name', value: '小明', clear: false, pressEnter: true },
      { op: 'key', key: 'a', modifiers: ['Control', 'Shift'] },
      { op: 'selectOption', target: '#sel', label: '香蕉', optionTarget: '[role="option"]' },
      { op: 'scroll', target: '#box', to: 'bottom' },
      { op: 'wait', target: '#x', state: 'existent', timeout: 1000 },
      { op: 'waitGone', target: '#y', timeout: 1000 },
      { op: 'assert', target: '#t', exists: true, hidden: false, text: 'a', contains: 'b', count: 1 },
      { op: 'evaluate', js: '() => 1', save: 'one' },
      { op: 'request', urlPattern: '/api/x', method: 'GET', status: 200, atLeast: 1, timeout: 1000 },
      { op: 'mock', urlPattern: '/api/y', action: 'abort', clear: true },
      { op: 'sleep', ms: 0 },
      { op: 'screenshot', name: 'shot-1' },
      { op: 'setViewport', width: 800, height: 600 },
      { op: 'log', message: 'done' },
    ],
  })
  const result = validateFlow(flow, { adapterName: 'testbed', adapterHasCastLocale: true })
  assert.deepEqual(result, { ok: true, errors: [] })
})

test('顶层字段校验：kind / version / name / 未知字段 / steps 必填', () => {
  assert.ok(hasError(errorsOf(baseFlow({ kind: 'xxx' })), 'kind', 'smoke-flow'))
  assert.ok(hasError(errorsOf(baseFlow({ version: 2 })), 'version', '1'))
  assert.ok(hasError(errorsOf(baseFlow({ name: '../evil' })), 'name'))
  assert.ok(hasError(errorsOf(baseFlow({ extraTop: 1 })), 'extraTop', '未知顶层字段'))
  const noSteps = baseFlow()
  delete noSteps.steps
  assert.ok(hasError(errorsOf(noSteps), 'steps', '缺少'))
  assert.ok(hasError(errorsOf(baseFlow({ steps: [] })), 'steps', '不能为空'))
  assert.ok(hasError(errorsOf(baseFlow({ steps: 'nope' })), 'steps'))
  assert.ok(hasError(errorsOf(null), '', 'JSON 对象'))
})

test('target 与 adapterName 不一致报错；locale 遇到未实现 castLocale 的适配器报错', () => {
  assert.ok(hasError(errorsOf(baseFlow({ target: 'other' }), { adapterName: 'testbed' }), 'target', '不一致'))
  assert.deepEqual(errorsOf(baseFlow({ target: 'other' })), [])
  assert.ok(hasError(errorsOf(baseFlow({ locale: 'zh' }), { adapterHasCastLocale: false }), 'locale', 'castLocale'))
  assert.deepEqual(errorsOf(baseFlow({ locale: 'zh' }), { adapterHasCastLocale: true }), [])
})

test('viewport / baseUrl / stopOnFailure / waitTimeout 类型校验', () => {
  assert.ok(hasError(errorsOf(baseFlow({ viewport: { width: 0, height: 100 } })), 'viewport.width'))
  assert.ok(hasError(errorsOf(baseFlow({ viewport: { width: 100, height: 1.5 } })), 'viewport.height'))
  assert.ok(hasError(errorsOf(baseFlow({ viewport: { width: 100, height: 100, scale: 1 } })), 'viewport.scale'))
  assert.ok(hasError(errorsOf(baseFlow({ baseUrl: '/relative' })), 'baseUrl'))
  assert.ok(hasError(errorsOf(baseFlow({ stopOnFailure: 'yes' })), 'stopOnFailure'))
  assert.ok(hasError(errorsOf(baseFlow({ waitTimeout: -1 })), 'waitTimeout'))
})

test('未知 op 与未知字段在执行前被拒绝，路径带 op 下标', () => {
  const errors = errorsOf(baseFlow({ steps: [{ op: 'log', message: 'ok' }, { op: 'teleport', to: 'moon' }] }))
  assert.ok(hasError(errors, 'steps[1].op', '未知 op: teleport'))
  const errors2 = errorsOf(baseFlow({ steps: [{ op: 'click', target: '#a', wat: 1 }] }))
  assert.ok(hasError(errors2, 'steps[0].wat', '不支持未知字段'))
})

test('goto 必须且只能有 url / path 其一', () => {
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'goto' }] })), 'steps[0]', 'url 或 path'))
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'goto', url: 'http://x/', path: '/a' }] })), 'steps[0]', '不能同时'))
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'goto', url: '' }] })), 'steps[0].url'))
  assert.deepEqual(errorsOf(baseFlow({ steps: [{ op: 'goto', url: 'http://127.0.0.1:1/a' }] })), [])
  assert.deepEqual(errorsOf(baseFlow({ steps: [{ op: 'goto', path: '/a' }] })), [])
})

test('各 op 的必填字段与枚举校验', () => {
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'click' }] })), 'steps[0].target', '缺少'))
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'click', target: 'text=' }] })), 'steps[0].target', '不能为空'))
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'click', target: '#a', button: 'middle' }] })), 'button'))
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'click', target: '#a', offset: { x: '1', y: 2 } }] })), 'offset.x'))
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'click', target: '#a', index: -1 }] })), 'index'))
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'move' }] })), 'steps[0]', 'target 或 x/y'))
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'move', target: '#a', x: 1, y: 2 }] })), 'steps[0]', '不能同时'))
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'move', x: 1 }] })), 'steps[0].y'))
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'input', target: '#a' }] })), 'value', '缺少'))
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'input', target: '#a', value: 1 }] })), 'value'))
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'key' }] })), 'key', '非空'))
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'key', key: 'a', modifiers: ['Hyper'] }] })), 'modifiers[0]'))
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'selectOption', target: '#a' }] })), 'label'))
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'selectOption', target: '#a', label: 'x', optionTarget: '' }] })), 'optionTarget'))
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'scroll', target: '#a' }] })), 'steps[0]', 'to'))
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'scroll', target: '#a', to: 'bottom', x: 1 }] })), 'steps[0]', '不能同时'))
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'scroll', target: '#a', to: 'left' }] })), 'to'))
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'wait', target: '#a', state: 'attached' }] })), 'state'))
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'waitGone', target: '#a', timeout: 0 }] })), 'timeout'))
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'assert', target: '#a' }] })), 'steps[0]', '至少其一'))
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'assert', target: '#a', count: -1 }] })), 'count'))
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'key', key: 'Enter', index: 0 }] })), 'index', '不支持未知字段'))
})

test('evaluate：js 语法用 new Function 只编译不执行即可抓错；语句体与含 ${var} 的写法也放行', () => {
  const bad = errorsOf(baseFlow({ steps: [{ op: 'evaluate', js: '() => { return (' }] }))
  assert.ok(hasError(bad, 'steps[0].js', '编译失败'))
  // 运行时才会炸的代码不算语法错（只编译不执行）
  assert.deepEqual(errorsOf(baseFlow({ steps: [{ op: 'evaluate', js: '() => { throw new Error("boom") }' }] })), [])
  // 语句体
  assert.deepEqual(errorsOf(baseFlow({ steps: [{ op: 'evaluate', js: 'const a = 1; return a' }] })), [])
  // ${var} 插值占位先替换再编译
  const flow = baseFlow({
    steps: [
      { op: 'evaluate', js: '() => "x"', save: 'label' },
      { op: 'evaluate', js: '() => "${label}" + ${label}', save: 'combined' },
    ],
  })
  assert.deepEqual(errorsOf(flow), [])
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'evaluate', js: '() => 1', save: '1bad' }] })), 'save', '合法变量名'))
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'evaluate', js: '' }] })), 'js', '必填'))
})

test('变量扫描：引用未定义 / 前向引用报错，先 save 后引用通过', () => {
  const undefinedRef = errorsOf(baseFlow({
    steps: [
      { op: 'log', message: 'value=${missing}' },
      { op: 'evaluate', js: '() => 1', save: 'missing' },
    ],
  }))
  assert.ok(hasError(undefinedRef, 'steps[0].message', '未定义的流程变量 ${missing}'))

  const okFlow = baseFlow({
    steps: [
      { op: 'evaluate', js: '() => "延迟按钮"', save: 'label' },
      { op: 'click', target: 'text=${label}' },
      { op: 'input', target: '#name', value: '${label}' },
      { op: 'log', message: 'clicked=${label}' },
    ],
  })
  assert.deepEqual(errorsOf(okFlow), [])

  // setup 里引用 steps 才 save 的变量也算未定义（顺序执行）
  const crossPhase = errorsOf(baseFlow({
    setup: [{ op: 'log', message: '${later}' }],
    steps: [{ op: 'evaluate', js: '() => 1', save: 'later' }],
  }))
  assert.ok(hasError(crossPhase, 'setup[0].message', '未定义'))
})

test('request / mock 的 urlPattern 正则校验，screenshot 文件名，setViewport / sleep 数值', () => {  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'request' }] })), 'urlPattern', '缺少'))
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'request', urlPattern: '/[a-/i' }] })), 'urlPattern', '无效'))
  assert.deepEqual(errorsOf(baseFlow({ steps: [{ op: 'request', urlPattern: '/\\/api\\/echo/i' }] })), [])
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'request', urlPattern: '/x', atLeast: 0 }] })), 'atLeast'))
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'request', urlPattern: '/x', status: -1 }] })), 'status'))
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'mock', urlPattern: '/x', action: 'nope' }] })), 'action'))
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'screenshot', name: '../x' }] })), 'name'))
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'setViewport', width: 0, height: 10 }] })), 'width'))
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'sleep', ms: -5 }] })), 'ms'))
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'log' }] })), 'message'))
  // P2b：mock json / bodyFile 互斥；stallAfter / settledQuiet / trace 顶层字段
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'mock', urlPattern: '/x', action: 'fulfill', json: { a: 1 }, bodyFile: 'b.json' }] })), 'steps[0]', '不能同时'))
  assert.deepEqual(errorsOf(baseFlow({ steps: [{ op: 'mock', urlPattern: '/x', action: 'fulfill', json: { a: 1 }, status: 201 }] })), [])
  assert.ok(hasError(errorsOf(baseFlow({ stallAfter: 0 })), 'stallAfter'))
  assert.ok(hasError(errorsOf(baseFlow({ settledQuiet: -1 })), 'settledQuiet'))
  assert.ok(hasError(errorsOf(baseFlow({ stepInterval: -1 })), 'stepInterval'))
  assert.ok(hasError(errorsOf(baseFlow({ stepInterval: 1.5 })), 'stepInterval'))
  assert.ok(hasError(errorsOf(baseFlow({ stepInterval: '100' })), 'stepInterval'))
  assert.ok(hasError(errorsOf(baseFlow({ trace: 'yes' })), 'trace'))
  assert.deepEqual(errorsOf(baseFlow({ stallAfter: 500, settledQuiet: 100, stepInterval: 0, trace: true })), [])
  // 用例预期结果（expected / expectedChecks）
  assert.deepEqual(errorsOf(baseFlow({
    expected: '列表出现新条目并提示保存成功',
    expectedChecks: [{ op: 'assert', target: '#row', count: 1 }, { op: 'assert', target: '#toast', text: '保存成功' }],
  })), [])
  // 模糊 / 仅文字预期：允许只写 expected（人读说明，判定仍按步骤），不强制机器检查
  assert.deepEqual(errorsOf(baseFlow({ expected: '操作后页面表现正常，列表有更新' })), [])
  assert.ok(hasError(errorsOf(baseFlow({ expected: '' })), 'expected'))
  assert.ok(hasError(errorsOf(baseFlow({ expectedChecks: [] })), 'expectedChecks', '非空'))
  assert.ok(hasError(errorsOf(baseFlow({ expectedChecks: [{ op: 'click', target: '#a' }] })), 'expectedChecks[0]', '只允许只读检查'))
  assert.ok(hasError(errorsOf(baseFlow({ expectedChecks: [{ op: 'log', message: 'ok' }] })), 'expectedChecks[0]', '只允许只读检查'))
  assert.ok(hasError(errorsOf(baseFlow({ expectedChecks: ['assert'] })), 'expectedChecks[0]'))
  assert.deepEqual(errorsOf(baseFlow({
    expectedChecks: [
      { op: 'evaluate', js: '() => { if (!document.title) throw new Error("no title"); return true }' },
      { op: 'request', urlPattern: '/api/save', status: 200 },
    ],
  })), [])
  assert.ok(hasError(errorsOf(baseFlow({ expectedChecks: [{ op: 'assert', target: '#${missing}', exists: true }] })), 'expectedChecks[0].target', '未定义'))
  assert.deepEqual(errorsOf(baseFlow({
    steps: [{ op: 'evaluate', js: '() => "saved"', save: 'toast' }],
    expectedChecks: [{ op: 'assert', target: '#${toast}', exists: true }],
  })), [])
})

test('validateSingleOp：live 控制通道临时插 op 复用同一份 op 校验', () => {
  const { validateSingleOp } = require('../dist/src/flowSchema.cjs')
  assert.deepEqual(validateSingleOp({ op: 'evaluate', js: '() => 1' }), { ok: true, errors: [] })
  const bad = validateSingleOp({ op: 'click', target: '#a', wat: 1 })
  assert.equal(bad.ok, false)
  assert.ok(bad.errors.some((e) => e.path === 'op.wat'))
  assert.equal(validateSingleOp({ op: 'nope' }).ok, false)
  assert.equal(validateSingleOp(null).ok, false)
})
