'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const vars = require('../dist/src/lib/vars.cjs')
const { validateFlow, validateSingleOp, validateExpectedCheckEntry } = require('../dist/src/flowSchema.cjs')
const { validateStepLibrary, expandFlowSteps, describeStepLibrary } = require('../dist/src/lib/stepLibrary.cjs')

function baseFlow(steps, extra = {}) {
  return { kind: 'smoke-flow', version: 1, name: 'param-flow', target: 'testbed', steps, ...extra }
}

test('R7 vars：INTERPOLATED_FIELDS 补 urlPattern / bodyFile / method，数组字段补 urls', () => {
  for (const field of ['urlPattern', 'bodyFile', 'method']) {
    assert.ok(vars.INTERPOLATED_FIELDS.includes(field), '缺少插值字段 ' + field)
  }
  assert.ok(vars.INTERPOLATED_ARRAY_FIELDS.includes('urls'))
  // status 等数值字段不进插值清单
  assert.ok(!vars.INTERPOLATED_FIELDS.includes('status'))
  const step = vars.interpolateStep(
    { op: 'mock', urlPattern: '/api/${name}', bodyFile: 'fixtures/${name}.json', method: '${verb}' },
    { name: 'list', verb: 'get' },
  )
  assert.equal(step.urlPattern, '/api/list')
  assert.equal(step.bodyFile, 'fixtures/list.json')
  assert.equal(step.method, 'get')
  const order = vars.interpolateStep({ op: 'order', urls: ['/api/${a}', '/api/${b}'] }, { a: 'x', b: 'y' })
  assert.deepEqual(order.urls, ['/api/x', '/api/y'])
})

test('R7 vars：未定义变量错误信息明确提示 --param 注入路径', () => {
  assert.throws(
    () => vars.interpolateStep({ op: 'screenshot', name: '${shot}' }, {}),
    (err) => /未定义的流程变量 \$\{shot\}/.test(err.message) && /--param shot=值/.test(err.message),
  )
})

test('R7 flowSchema：--param 键校验期视为已定义变量（inline flow 缺口补齐）', () => {
  const flow = baseFlow([
    { op: 'mock', urlPattern: '/api/${target}', action: 'fulfill', bodyFile: '${fixture}' },
    { op: 'screenshot', name: '${shotName}' },
  ])
  const without = validateFlow(flow, { adapterName: 'testbed' })
  assert.equal(without.ok, false)
  assert.ok(without.errors.some((e) => e.path === 'steps[0].urlPattern' && /\$\{target\}/.test(e.message) && /--param target=值/.test(e.message)))
  assert.ok(without.errors.some((e) => e.path === 'steps[0].bodyFile' && /\$\{fixture\}/.test(e.message)))
  assert.ok(without.errors.some((e) => e.path === 'steps[1].name' && /\$\{shotName\}/.test(e.message)))

  const withParams = validateFlow(flow, { adapterName: 'testbed', paramKeys: ['target', 'fixture', 'shotName'] })
  assert.deepEqual(withParams, { ok: true, errors: [] })
})

test('R7 flowSchema：screenshot.name 放行合法占位、仍拒绝非法字面名与未定义占位', () => {
  assert.equal(validateFlow(baseFlow([{ op: 'screenshot', name: '${shotName}-result' }]), { paramKeys: ['shotName'] }).ok, true)
  // 没有来源的占位：校验期按「未定义变量」（未传参数）拒绝
  const undefinedRef = validateFlow(baseFlow([{ op: 'screenshot', name: '${shotName}-result' }]))
  assert.equal(undefinedRef.ok, false)
  assert.ok(undefinedRef.errors.some((e) => e.path === 'steps[0].name' && /\$\{shotName\}/.test(e.message) && /--param shotName=值/.test(e.message)))
  const bad = validateFlow(baseFlow([{ op: 'screenshot', name: 'bad/name' }]))
  assert.equal(bad.ok, false)
  assert.ok(bad.errors.some((e) => e.path === 'steps[0].name' && /字母 \/ 数字/.test(e.message)))
})

test('R7 flowSchema：非法数字仍是类型错（非法值），校验期直接拒绝', () => {
  const flow = baseFlow([{ op: 'mock', urlPattern: '/api/x', action: 'fulfill', status: '404' }])
  const result = validateFlow(flow)
  assert.equal(result.ok, false)
  assert.ok(result.errors.some((e) => e.path === 'steps[0].status'))
})

test('R11 步骤库：checks 节点声明通过校验，非只读 op / 嵌套 use 仍拒绝', () => {
  const lib = {
    kind: 'smoke-steps', version: 1,
    steps: {
      'open-n-load': {
        description: '打开并加载',
        params: { statusCode: '200', url: '/api/mock-target' },
        checks: [
          { op: 'request', urlPattern: '${url}', status: '${statusCode}', label: '接口 ${statusCode}' },
        ],
        steps: [
          { op: 'mock', urlPattern: '${url}', action: 'fulfill', status: '${statusCode}', json: { title: 'x' } },
        ],
      },
    },
  }
  assert.deepEqual(validateStepLibrary(lib, 'lib'), { ok: true, errors: [] })

  const nested = {
    kind: 'smoke-steps', version: 1,
    steps: { a: { steps: [{ use: 'b' }] } },
  }
  const nestedResult = validateStepLibrary(nested, 'lib')
  assert.equal(nestedResult.ok, false)
  assert.ok(nestedResult.errors.some((e) => /不支持嵌套 use/.test(e.message)))

  const badCheck = {
    kind: 'smoke-steps', version: 1,
    steps: { a: { checks: [{ op: 'click', target: '#x' }], steps: [{ op: 'log', message: 'x' }] } },
  }
  const badResult = validateStepLibrary(badCheck, 'lib')
  assert.equal(badResult.ok, false)
  assert.ok(badResult.errors.some((e) => /checks\[0\]/.test(e.path) && /只读检查 op/.test(e.message)))

  const emptyChecks = {
    kind: 'smoke-steps', version: 1,
    steps: { a: { checks: [], steps: [{ op: 'log', message: 'x' }] } },
  }
  assert.equal(validateStepLibrary(emptyChecks, 'lib').ok, false)
})

test('R11 步骤库：整项占位按值内容转型（状态码 / mock 文件 / 请求模式切换）', () => {
  const lib = {
    kind: 'smoke-steps', version: 1,
    steps: {
      'mock-reply': {
        params: { statusCode: '200', action: 'fulfill', bodyFile: null, count: '1' },
        checks: [{ op: 'request', urlPattern: '/api/mock-target', status: '${statusCode}', count: '${count}' }],
        steps: [
          { op: 'mock', urlPattern: '/api/mock-target', action: '${action}', status: '${statusCode}', bodyFile: '${bodyFile}' },
          { op: 'log', message: 'mode=${action}-${statusCode}' },
        ],
        // 说明：mock 的 json 与 bodyFile 互斥，此节点只用 bodyFile 切换 mock 文件
      },
    },
  }
  assert.deepEqual(validateStepLibrary(lib, 'lib'), { ok: true, errors: [] })
  const flow = {
    kind: 'smoke-flow', version: 1, name: 'lib-typed',
    steps: [{ use: 'mock-reply', statusCode: 404, action: 'fulfill', bodyFile: 'fixtures/x.json' }],
  }
  const expanded = expandFlowSteps(flow, lib)
  assert.equal(expanded.ok, true, JSON.stringify(expanded.errors))
  const [mockOp, logOp] = expanded.flow.steps
  assert.equal(mockOp.status, 404, '数字样占位应转成 number')
  assert.equal(mockOp.action, 'fulfill')
  assert.equal(mockOp.bodyFile, 'fixtures/x.json')
  assert.equal(logOp.message, 'mode=fulfill-404', '部分插值恒为字符串')
  // checks 追加进 flow.expectedChecks，同样转型
  assert.equal(expanded.flow.expectedChecks.length, 1)
  assert.equal(expanded.flow.expectedChecks[0].op, 'request')
  assert.equal(expanded.flow.expectedChecks[0].status, 404)
  assert.equal(expanded.flow.expectedChecks[0].count, 1)
  assert.equal(expanded.flow.expectedChecks[0].label, undefined)
  // 展开后的 flow 通过整份校验
  assert.deepEqual(validateFlow(expanded.flow), { ok: true, errors: [] })

  // 非法值：statusCode 给成非数字 → 展开后仍是字符串，校验期报类型错
  const badFlow = {
    kind: 'smoke-flow', version: 1, name: 'lib-typed-bad',
    steps: [{ use: 'mock-reply', statusCode: 'abc', bodyFile: 'fixtures/x.json' }],
  }
  const badExpanded = expandFlowSteps(badFlow, lib)
  assert.equal(badExpanded.ok, true)
  assert.equal(badExpanded.flow.steps[0].status, 'abc')
  const badCheck = validateFlow(badExpanded.flow)
  assert.equal(badCheck.ok, false)
  assert.ok(badCheck.errors.some((e) => e.path === 'steps[0].status' && /非负整数/.test(e.message)))

  // 缺参数：报错列出 use 条目 / --param / 环境变量三种方式
  const missingFlow = { kind: 'smoke-flow', version: 1, name: 'lib-missing', steps: [{ use: 'mock-reply' }] }
  const missing = expandFlowSteps(missingFlow, lib)
  assert.equal(missing.ok, false)
  assert.ok(missing.errors.some((e) => e.path === 'steps[0].bodyFile' && /缺少参数 "bodyFile"/.test(e.message) && /--param bodyFile=值/.test(e.message) && /SMOKE_PARAM_BODYFILE/.test(e.message)))
})

test('R11 步骤库：checks 追加在 flow 自带 expectedChecks 之后且按 use 出现顺序', () => {
  const lib = {
    kind: 'smoke-steps', version: 1,
    steps: {
      'step-a': { checks: [{ op: 'assert', target: '#title', exists: true, label: 'A' }], steps: [{ op: 'log', message: 'a' }] },
      'step-b': { checks: [{ op: 'assert', target: '#locale-label', exists: true, label: 'B' }], steps: [{ op: 'log', message: 'b' }] },
    },
  }
  const flow = {
    kind: 'smoke-flow', version: 1, name: 'lib-checks-order',
    expectedChecks: [{ op: 'assert', target: '#title', exists: true, label: 'flow' }],
    steps: [{ use: 'step-b' }, { use: 'step-a' }],
  }
  const expanded = expandFlowSteps(flow, lib)
  assert.equal(expanded.ok, true, JSON.stringify(expanded.errors))
  assert.deepEqual(expanded.flow.expectedChecks.map((c) => c.label), ['flow', 'B', 'A'])

  // 无 checks 的旧步骤库：展开结果与旧版一致（不凭空造 expectedChecks）
  const plainLib = { kind: 'smoke-steps', version: 1, steps: { 'old': { params: { x: 'v' }, steps: [{ op: 'log', message: '${x}' }] } } }
  const plainExpanded = expandFlowSteps({ kind: 'smoke-flow', version: 1, name: 'old', steps: [{ use: 'old' }] }, plainLib)
  assert.equal(plainExpanded.ok, true)
  assert.equal(Object.prototype.hasOwnProperty.call(plainExpanded.flow, 'expectedChecks'), false)
  assert.equal(plainExpanded.flow.steps[0].message, 'v')

  // describeStepLibrary 提一句 checks
  const described = describeStepLibrary(lib)
  assert.match(described, /checks: 1 项/)
})

test('R11 步骤库：checks 条目校验沿用只读 op 白名单与 label / message 规则', () => {
  const ok = validateExpectedCheckEntry({ op: 'assert', target: '#title', exists: true, label: '标题存在' })
  assert.equal(ok.ok, true)
  const badOp = validateExpectedCheckEntry({ op: 'input', target: '#name-input', value: 'x' })
  assert.equal(badOp.ok, false)
  const badLabel = validateExpectedCheckEntry({ op: 'assert', target: '#title', exists: true, label: '' })
  assert.equal(badLabel.ok, false)
  const placeholderAllowed = validateExpectedCheckEntry({ op: 'request', urlPattern: '${u}', status: '${s}' }, 'check', { allowPlaceholders: true })
  assert.equal(placeholderAllowed.ok, true)
})
