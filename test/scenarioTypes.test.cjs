'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { normalizeScenarioTypes, inferScenarioTypes, resolveScenarioTypes, KNOWN_SCENARIO_TYPES } = require('../dist/src/lib/scenarioTypes.cjs')

test('normalizeScenarioTypes：字符串 / 数组 / 去重 / 非法值', () => {
  assert.deepEqual(normalizeScenarioTypes('request-order'), ['request-order'])
  assert.deepEqual(normalizeScenarioTypes(' content '), ['content'])
  assert.deepEqual(normalizeScenarioTypes(['interaction', 'visual']), ['interaction', 'visual'])
  assert.deepEqual(normalizeScenarioTypes(['visual', 'visual', ' interaction ']), ['visual', 'interaction'])
  assert.equal(normalizeScenarioTypes(''), null)
  assert.equal(normalizeScenarioTypes('   '), null)
  assert.equal(normalizeScenarioTypes([]), null)
  assert.equal(normalizeScenarioTypes(['a', '']), null)
  assert.equal(normalizeScenarioTypes(['a', 3]), null)
  assert.equal(normalizeScenarioTypes(42), null)
  assert.equal(normalizeScenarioTypes(null), null)
})

test('inferScenarioTypes：网络断言 / 请求 / 跳转 / 交互 / 内容 / 截图，按内建清单顺序', () => {
  assert.deepEqual(inferScenarioTypes({ steps: [{ op: 'order', urls: ['/a', '/b'] }] }), ['request-order'])
  assert.deepEqual(inferScenarioTypes({ steps: [{ op: 'forbid', urlPattern: '/x' }] }), ['request-order'])
  assert.deepEqual(inferScenarioTypes({ expectedChecks: [{ op: 'paramDep' }] }), ['request-order'])
  assert.deepEqual(inferScenarioTypes({ steps: [{ op: 'request', urlPattern: '/a' }] }), ['api-assert'])
  assert.deepEqual(inferScenarioTypes({ steps: [{ op: 'apiAssert', urlPattern: '/a' }] }), ['api-assert'])
  assert.deepEqual(inferScenarioTypes({ steps: [{ op: 'goto', url: '/x' }] }), ['navigation'])
  assert.deepEqual(inferScenarioTypes({ steps: [{ op: 'waitGone', target: '.old' }] }), ['navigation'])
  assert.deepEqual(inferScenarioTypes({ steps: [{ op: 'click', target: '.btn' }] }), ['interaction'])
  assert.deepEqual(inferScenarioTypes({ steps: [{ op: 'upload', target: '.d', files: ['a'] }] }), ['interaction'])
  assert.deepEqual(inferScenarioTypes({ steps: [{ op: 'assert', target: '.x', text: '保存成功' }] }), ['content'])
  assert.deepEqual(inferScenarioTypes({ steps: [{ op: 'evaluate', js: '() => 1' }] }), ['content'])
  assert.deepEqual(inferScenarioTypes({ steps: [{ op: 'screenshot', name: 'shot' }] }), ['visual'])
  // 多命中按内建清单顺序（不是 op 出现顺序）
  assert.deepEqual(
    inferScenarioTypes({ steps: [{ op: 'screenshot', name: 'a' }, { op: 'goto', url: '/x' }, { op: 'click', target: '.b' }] }),
    ['interaction', 'navigation', 'visual'],
  )
  // 结构类 assert（exists / hidden）不算内容断言
  assert.deepEqual(inferScenarioTypes({ steps: [{ op: 'assert', target: '.x', exists: true }] }), [])
  // error-empty / condition / parameterized 不推断（语义在 mock 序与数据来源）
  assert.deepEqual(inferScenarioTypes({ steps: [{ op: 'mock', urlPattern: '/a', action: 'abort' }] }), [])
  assert.deepEqual(inferScenarioTypes({ steps: [{ op: 'log', message: 'hi' }] }), [])
  assert.deepEqual(inferScenarioTypes(null), [])
  assert.deepEqual(inferScenarioTypes({}), [])
  // setup 与 expectedChecks 都参与推断
  assert.deepEqual(inferScenarioTypes({ setup: [{ op: 'mock', urlPattern: '/a', action: 'abort' }], steps: [{ op: 'wait', target: '.err' }] }), [])
})

test('resolveScenarioTypes：声明优先不合并推断；两者皆空为空数组', () => {
  const flow = { scenarioType: 'error-empty', steps: [{ op: 'order', urls: ['/a'] }] }
  assert.deepEqual(resolveScenarioTypes(flow), ['error-empty'])
  const multi = { scenarioType: ['visual', 'custom-type'], steps: [{ op: 'click', target: '.a' }] }
  assert.deepEqual(resolveScenarioTypes(multi), ['visual', 'custom-type'])
  const inferred = { steps: [{ op: 'assert', target: '.x', text: 'a' }] }
  assert.deepEqual(resolveScenarioTypes(inferred), ['content'])
  assert.deepEqual(resolveScenarioTypes({ steps: [{ op: 'log', message: 'x' }] }), [])
  assert.deepEqual(resolveScenarioTypes(null), [])
})

test('KNOWN_SCENARIO_TYPES：内建清单 9 类、冻结可扩展', () => {
  assert.equal(KNOWN_SCENARIO_TYPES.length, 9)
  assert.equal(Object.isFrozen(KNOWN_SCENARIO_TYPES), true)
})
