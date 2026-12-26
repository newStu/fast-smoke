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
  // 场景探测方案 F2：value 放宽收数字（步骤库整项占位会把数字样数据档值转型成 number）——非数字非字符串仍拒
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'input', target: '#a', value: true }] })), 'value'))
  assert.strictEqual(hasError(errorsOf(baseFlow({ steps: [{ op: 'input', target: '#a', value: 1 }] })), 'value'), false, '数字 value 放宽为合法')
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

test('frame 字段（V3 R1）：定位类 op / evaluate / request / screenshot 放行，flow 顶层放行', () => {
  const flow = baseFlow({
    frame: '#editor-iframe',
    steps: [
      { op: 'click', target: 'text=发布', frame: '#editor-iframe' },
      { op: 'input', target: '.box', value: 'x', frame: 'iframe-page.html' },
      { op: 'selectOption', target: '.select', label: '已发布', frame: 'editor' },
      { op: 'upload', target: '.dropzone', files: ['a.md'], frame: '#editor-iframe' },
      { op: 'scroll', target: '.list', to: 'bottom', frame: '#editor-iframe' },
      { op: 'wait', target: '.row', frame: '/iframe-[a-z]+\\.html/' },
      { op: 'waitGone', target: '.mask', frame: '#editor-iframe' },
      { op: 'assert', target: 'body', contains: '已发布', frame: '#editor-iframe' },
      { op: 'evaluate', js: '() => 1', frame: 'main' },
      { op: 'request', urlPattern: '/api/publish', frame: '#editor-iframe' },
      { op: 'screenshot', name: 'iframe-shot', frame: '#editor-iframe' },
    ],
  })
  assert.deepEqual(validateFlow(flow, { adapterName: 'testbed' }), { ok: true, errors: [] })
})

test('frame 字段（V3 R1）：不支持 frame 的 op 报未知字段；非空字符串校验；move 的 frame 只配 target', () => {
  // goto / key / mock / sleep / setViewport / log 不支持 frame
  for (const op of [
    { op: 'goto', path: '/x', frame: '#f' },
    { op: 'key', key: 'Enter', frame: '#f' },
    { op: 'mock', urlPattern: '/api/x', action: 'abort', frame: '#f' },
    { op: 'sleep', ms: 10, frame: '#f' },
    { op: 'log', message: 'x', frame: '#f' },
  ]) {
    const errors = errorsOf(baseFlow({ steps: [op] }))
    assert.ok(hasError(errors, 'frame', '不支持未知字段'), JSON.stringify(op) + ' 应拒绝 frame')
  }
  // 空串 / 非字符串
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'wait', target: '.a', frame: '' }] })), 'frame', '非空字符串'))
  assert.ok(hasError(errorsOf(baseFlow({ frame: 3, steps: [{ op: 'log', message: 'x' }] })), 'frame', '非空字符串'))
  // move：x/y 坐标形式 + frame 拒绝（坐标是主 frame 鼠标事件）；target 形式 + frame 放行
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'move', x: 1, y: 2, frame: '#f' }] })), 'frame', '只能配 target'))
  assert.deepEqual(validateFlow(baseFlow({ steps: [{ op: 'move', target: '.a', frame: '#f' }] }), { adapterName: 'testbed' }), { ok: true, errors: [] })
})

test('frame 字段支持 ${var} 插值：先 evaluate.save 后引用通过，未定义报错', () => {
  const ok = baseFlow({
    steps: [
      { op: 'evaluate', js: '() => "#editor-iframe"', save: 'frameSel' },
      { op: 'wait', target: '.row', frame: '${frameSel}' },
    ],
  })
  assert.deepEqual(validateFlow(ok, { adapterName: 'testbed' }), { ok: true, errors: [] })
  const bad = baseFlow({ steps: [{ op: 'wait', target: '.row', frame: '${frameSel}' }] })
  assert.ok(hasError(errorsOf(bad), 'frame', '未定义的流程变量'))
})

test('scenarioType 顶层字段（V3 R14）：字符串 / 数组放行，空值与非法类型拒绝', () => {
  assert.deepEqual(validateFlow(baseFlow({ scenarioType: 'request-order' }), { adapterName: 'testbed' }), { ok: true, errors: [] })
  assert.deepEqual(validateFlow(baseFlow({ scenarioType: ['content', 'visual'] }), { adapterName: 'testbed' }), { ok: true, errors: [] })
  // 清单外类型照常放行（可扩展）
  assert.deepEqual(validateFlow(baseFlow({ scenarioType: 'custom-type' }), { adapterName: 'testbed' }), { ok: true, errors: [] })
  assert.ok(hasError(errorsOf(baseFlow({ scenarioType: '' })), 'scenarioType', '非空字符串'))
  assert.ok(hasError(errorsOf(baseFlow({ scenarioType: [] })), 'scenarioType', '非空字符串'))
  assert.ok(hasError(errorsOf(baseFlow({ scenarioType: ['a', ''] })), 'scenarioType', '非空字符串'))
  assert.ok(hasError(errorsOf(baseFlow({ scenarioType: 42 })), 'scenarioType', '非空字符串'))
})

test('expectedChecks 条目 label / message（V3 R10）：放行并校验非空字符串；steps 里同字段仍拒绝', () => {
  const ok = baseFlow({
    steps: [{ op: 'log', message: 'x' }],
    expectedChecks: [{ op: 'assert', target: '#toast', text: '保存成功', label: '保存后出现成功提示', message: 'toast 文案核对' }],
  })
  assert.deepEqual(validateFlow(ok, { adapterName: 'testbed' }), { ok: true, errors: [] })
  assert.ok(hasError(errorsOf(baseFlow({ expectedChecks: [{ op: 'assert', target: '#t', exists: true, label: '' }] })), 'label', '非空字符串'))
  assert.ok(hasError(errorsOf(baseFlow({ expectedChecks: [{ op: 'assert', target: '#t', exists: true, message: 3 }] })), 'message', '非空字符串'))
  // steps / setup 不允许 label（只有 expectedChecks 条目额外面）
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'assert', target: '#t', exists: true, label: 'x' }] })), 'label', '不支持未知字段'))
})

test('description：顶层可选内容介绍（非空字符串校验）', () => {
  assert.deepEqual(validateFlow(baseFlow({ description: '验证保存后列表刷新与提示' }), { adapterName: 'testbed' }), { ok: true, errors: [] })
  assert.ok(hasError(errorsOf(baseFlow({ description: '' })), 'description', '非空字符串'))
  assert.ok(hasError(errorsOf(baseFlow({ description: 42 })), 'description', '非空字符串'))
})

test('input typeDelay：可选逐字输入间隔（非负整数），不写走原 fill', () => {
  assert.deepEqual(validateFlow(baseFlow({ steps: [{ op: 'input', target: '#a', value: 'x', typeDelay: 0 }] })), { ok: true, errors: [] })
  assert.deepEqual(validateFlow(baseFlow({ steps: [{ op: 'input', target: '#a', value: 'x', typeDelay: 50 }] })), { ok: true, errors: [] })
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'input', target: '#a', value: 'x', typeDelay: -1 }] })), 'typeDelay'))
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'input', target: '#a', value: 'x', typeDelay: 1.5 }] })), 'typeDelay'))
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'input', target: '#a', value: 'x', typeDelay: 'fast' }] })), 'typeDelay'))
})

test('type op：逐字输入新 op（value 必填、delay 非负整数可省），input 原样保留', () => {
  assert.deepEqual(validateFlow(baseFlow({ steps: [{ op: 'type', target: '#a', value: 'abc' }] })), { ok: true, errors: [] })
  assert.deepEqual(validateFlow(baseFlow({ steps: [{ op: 'type', target: '#a', value: 'abc', delay: 0, clear: false, pressEnter: true }] })), { ok: true, errors: [] })
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'type', target: '#a' }] })), 'value', '缺少'))
  // F2 放宽：数字 value 合法（输入语义仍是文本，执行器 String() 化）；布尔等仍拒
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'type', target: '#a', value: true }] })), 'value', '字符串或数字'))
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'type', target: '#a', value: 'x', delay: -1 }] })), 'delay'))
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'type', target: '#a', value: 'x', delay: 1.5 }] })), 'delay'))
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'type', target: '#a', value: 'x', typeDelay: 5 }] })), 'typeDelay', '不支持'))
  // 旧 input 仍默认 fill（无 typeDelay 合法）
  assert.deepEqual(validateFlow(baseFlow({ steps: [{ op: 'input', target: '#a', value: 'abc' }] })), { ok: true, errors: [] })
})

test('perf 顶层字段（perf 方案 F2）：true / 对象放行，budget 键白名单 + 正数、slowestTopN 正整数', () => {
  assert.deepEqual(validateFlow(baseFlow({ perf: true }), { adapterName: 'testbed' }), { ok: true, errors: [] })
  assert.deepEqual(validateFlow(baseFlow({ perf: {} }), { adapterName: 'testbed' }), { ok: true, errors: [] })
  assert.deepEqual(validateFlow(baseFlow({ perf: { budget: { ttfbMs: 500, fcpMs: 1500, dclMs: 1500, loadMs: 3000, lcpMs: 2500, resourceCount: 80, transferKB: 2048 } } }), { adapterName: 'testbed' }), { ok: true, errors: [] })
  // V2 F-B：budget 白名单扩交互指标 cls / inpMs（Q2/Q3 简化口径可断言）
  assert.deepEqual(validateFlow(baseFlow({ perf: { budget: { cls: 0.1, inpMs: 200 } } }), { adapterName: 'testbed' }), { ok: true, errors: [] })
  assert.ok(hasError(errorsOf(baseFlow({ perf: { budget: { cls: 0 } } })), 'perf.budget.cls', '必须是正数'))
  assert.ok(hasError(errorsOf(baseFlow({ perf: { budget: { inpMs: -1 } } })), 'perf.budget.inpMs', '必须是正数'))
  assert.ok(hasError(errorsOf(baseFlow({ perf: { budget: { inpMs: 'fast' } } })), 'perf.budget.inpMs', '必须是正数'))
  assert.deepEqual(validateFlow(baseFlow({ perf: { slowestTopN: 10 } }), { adapterName: 'testbed' }), { ok: true, errors: [] })
  // 非法类型
  assert.ok(hasError(errorsOf(baseFlow({ perf: 'yes' })), 'perf', '必须是 true 或对象'))
  assert.ok(hasError(errorsOf(baseFlow({ perf: 1 })), 'perf', '必须是 true 或对象'))
  assert.ok(hasError(errorsOf(baseFlow({ perf: ['a'] })), 'perf', '必须是 true 或对象'))
  // 未知字段
  assert.ok(hasError(errorsOf(baseFlow({ perf: { nope: 1 } })), 'perf.nope', '不支持未知字段'))
  // budget：未知键 / 非正数
  assert.ok(hasError(errorsOf(baseFlow({ perf: { budget: { loadMs: 3000, speed: 1 } } })), 'perf.budget.speed', '不支持未知指标'))
  assert.ok(hasError(errorsOf(baseFlow({ perf: { budget: { loadMs: 0 } } })), 'perf.budget.loadMs', '必须是正数'))
  assert.ok(hasError(errorsOf(baseFlow({ perf: { budget: { loadMs: -1 } } })), 'perf.budget.loadMs', '必须是正数'))
  assert.ok(hasError(errorsOf(baseFlow({ perf: { budget: { loadMs: '3s' } } })), 'perf.budget.loadMs', '必须是正数'))
  assert.ok(hasError(errorsOf(baseFlow({ perf: { budget: [] } })), 'perf.budget', '必须是对象'))
  // slowestTopN 非正整数
  assert.ok(hasError(errorsOf(baseFlow({ perf: { slowestTopN: 0 } })), 'slowestTopN', '正整数'))
  assert.ok(hasError(errorsOf(baseFlow({ perf: { slowestTopN: 1.5 } })), 'slowestTopN', '正整数'))
  assert.ok(hasError(errorsOf(baseFlow({ perf: { slowestTopN: '5' } })), 'slowestTopN', '正整数'))
  // 不带 perf 的旧 flow 形状零变化
  assert.deepEqual(validateFlow(baseFlow(), { adapterName: 'testbed' }), { ok: true, errors: [] })
})

test('throttle 顶层字段（perf V2 方案 F-A）：字符串简写 / 档位对象 / 自定义互斥 / cpu 正数', () => {
  // Q1：字符串简写等价 { profile }
  assert.deepEqual(validateFlow(baseFlow({ throttle: 'slow-3g' }), { adapterName: 'testbed' }), { ok: true, errors: [] })
  assert.deepEqual(validateFlow(baseFlow({ throttle: { profile: 'slow-3g', cpu: 4 } }), { adapterName: 'testbed' }), { ok: true, errors: [] })
  assert.deepEqual(validateFlow(baseFlow({ throttle: { profile: 'fast-3g' } }), { adapterName: 'testbed' }), { ok: true, errors: [] })
  assert.deepEqual(validateFlow(baseFlow({ throttle: { profile: 'offline' } }), { adapterName: 'testbed' }), { ok: true, errors: [] })
  // 自定义覆盖（与 profile 互斥）
  assert.deepEqual(validateFlow(baseFlow({ throttle: { download: 100000, upload: 50000, latency: 200 } }), { adapterName: 'testbed' }), { ok: true, errors: [] })
  assert.deepEqual(validateFlow(baseFlow({ throttle: { latency: 100 } }), { adapterName: 'testbed' }), { ok: true, errors: [] })
  // 未知档位 / 简写未知
  assert.ok(hasError(errorsOf(baseFlow({ throttle: 'super-fast' })), 'throttle', '未知档位'))
  assert.ok(hasError(errorsOf(baseFlow({ throttle: { profile: 'nope' } })), 'throttle.profile', '未知档位'))
  // profile 与自定义互斥（Q1 / 方案正文）
  assert.ok(hasError(errorsOf(baseFlow({ throttle: { profile: 'slow-3g', download: 1 } })), 'throttle', '互斥'))
  assert.ok(hasError(errorsOf(baseFlow({ throttle: { profile: 'slow-3g', latency: 100, upload: 1 } })), 'throttle', '互斥'))
  // 两者都缺
  assert.ok(hasError(errorsOf(baseFlow({ throttle: {} })), 'throttle', '至少其一'))
  assert.ok(hasError(errorsOf(baseFlow({ throttle: { cpu: 2 } })), 'throttle', '至少其一'))
  // cpu / 自定义值类型
  assert.ok(hasError(errorsOf(baseFlow({ throttle: { profile: 'slow-3g', cpu: 0 } })), 'throttle.cpu', '正数'))
  assert.ok(hasError(errorsOf(baseFlow({ throttle: { profile: 'slow-3g', cpu: -2 } })), 'throttle.cpu', '正数'))
  assert.ok(hasError(errorsOf(baseFlow({ throttle: { download: '1mbps' } })), 'throttle.download', '正数'))
  assert.ok(hasError(errorsOf(baseFlow({ throttle: { latency: 0 } })), 'throttle.latency', '正数'))
  // 未知字段
  assert.ok(hasError(errorsOf(baseFlow({ throttle: { profile: 'slow-3g', mode: 'wifi' } })), 'throttle.mode', '不支持'))
  // 类型不对
  assert.ok(hasError(errorsOf(baseFlow({ throttle: 42 })), 'throttle', '档位字符串或对象'))
  // 不带 throttle 的旧 flow 形状零变化
  assert.deepEqual(validateFlow(baseFlow(), { adapterName: 'testbed' }), { ok: true, errors: [] })
})

test('transition op（SPA软导航度量方案 F1）：target / settle / budget 校验', () => {
  const tr = (extra = {}) => baseFlow({ steps: [{ op: 'transition', target: '#route-btn', settle: { selector: '.settings-panel' }, ...extra }] })
  // 合法：selector-only / quietMs-only / 双条件 + budget / 带 frame / index / waitTimeout
  assert.deepEqual(validateFlow(tr()), { ok: true, errors: [] })
  assert.deepEqual(validateFlow(tr({ settle: { quietMs: 500 } })), { ok: true, errors: [] })
  assert.deepEqual(validateFlow(tr({ settle: { quietMs: 500, selector: '.panel' }, budget: { settleMs: 2000 }, frame: 'main', index: 0, waitTimeout: 8000 })), { ok: true, errors: [] })
  // target 必填
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'transition', settle: { selector: '.s' } }] })), 'target', '缺少必填字段 target'))
  // settle 必填且至少其一
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'transition', target: '#a' }] })), 'settle', '必须是对象'))
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'transition', target: '#a', settle: {} }] })), 'settle', '至少其一'))
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'transition', target: '#a', settle: 'quiet' }] })), 'settle', '必须是对象'))
  // settle 未知字段 / 非法值
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'transition', target: '#a', settle: { quietMs: 500, state: 'visible' } }] })), 'settle.state', '不支持未知字段'))
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'transition', target: '#a', settle: { quietMs: 0 } }] })), 'settle.quietMs', '必须是正数'))
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'transition', target: '#a', settle: { quietMs: -1 } }] })), 'settle.quietMs', '必须是正数'))
  assert.ok(hasError(errorsOf(baseFlow({ steps: [{ op: 'transition', target: '#a', settle: { selector: '' } }] })), 'settle.selector', '必须是非空字符串'))
  // budget：未知键 / 非正数
  assert.ok(hasError(errorsOf(tr({ budget: { settleMs: 2000, loadMs: 1 } })), 'budget.loadMs', '不支持未知指标'))
  assert.ok(hasError(errorsOf(tr({ budget: { settleMs: 0 } })), 'budget.settleMs', '必须是正数'))
  assert.ok(hasError(errorsOf(tr({ budget: { settleMs: '2s' } })), 'budget.settleMs', '必须是正数'))
  assert.ok(hasError(errorsOf(tr({ budget: [] })), 'budget', '必须是对象'))
  // waitTimeout 沿用通用校验
  assert.ok(hasError(errorsOf(tr({ waitTimeout: -5 })), 'waitTimeout', '必须是正数'))
})
