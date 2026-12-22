'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const {
  expectedToSchema,
  pointerToPath,
  valueAtPointer,
  validateJsonExpected,
  matchHeaders,
  matchTextContains,
  compileExpectedSchema,
} = require('../dist/src/netassert/assertJson.cjs')

test('expectedToSchema：subset 对象子集 + 数组位置前缀；exact 等长完全匹配；原始值 const', () => {
  const subset = expectedToSchema({ runs: [{ status: 'solved' }] }, 'subset')
  assert.equal(subset.type, 'object')
  assert.deepEqual(subset.required, ['runs'])
  assert.equal(subset.additionalProperties, undefined)
  assert.deepEqual(subset.properties.runs.items, [{ type: 'object', required: ['status'], properties: { status: { const: 'solved' } } }])
  assert.equal(subset.properties.runs.minItems, 1)
  assert.equal(subset.properties.runs.additionalItems, true)

  const exact = expectedToSchema({ runs: [{ status: 'solved' }] }, 'exact')
  assert.equal(exact.additionalProperties, false)
  assert.equal(exact.properties.runs.maxItems, 1)
  assert.equal(exact.properties.runs.additionalItems, false)
  const nested = expectedToSchema({ a: 'x' }, 'exact')
  assert.equal(nested.properties.a.const, 'x')
  assert.deepEqual(expectedToSchema(null, 'subset'), { const: null })
  assert.deepEqual(expectedToSchema(42, 'exact'), { const: 42 })
})

test('validateJsonExpected：subset 忽略多余键 / 数组可多尾部元素；exact 拦多余键与长度', () => {
  const actual = { runs: [{ status: 'solved', id: 1 }, { status: 'failed' }], extra: true }
  const subset = validateJsonExpected(actual, { runs: [{ status: 'solved' }] }, 'subset')
  assert.equal(subset.ok, true)
  const exact = validateJsonExpected(actual, { runs: [{ status: 'solved' }] }, 'exact')
  assert.equal(exact.ok, false)
  assert.ok(exact.mismatches.length > 0)
  assert.ok(exact.mismatches.some((m) => m.kind === 'length'), JSON.stringify(exact.mismatches))
  assert.ok(exact.mismatches.some((m) => m.kind === 'unexpected' && m.path.startsWith('$.')), JSON.stringify(exact.mismatches))
})

test('validateJsonExpected：mismatch 规范化路径与 kind（missing / type / value / unexpected）', () => {
  const missing = validateJsonExpected({ runs: [{}] }, { runs: [{ status: 'solved' }] }, 'subset')
  assert.equal(missing.ok, false)
  const missItem = missing.mismatches.find((m) => m.kind === 'missing')
  assert.ok(missItem, JSON.stringify(missing.mismatches))
  assert.equal(missItem.path, '$.runs[0].status')
  assert.equal(missItem.expected, 'status')

  const value = validateJsonExpected({ runs: [{ status: 'failed' }] }, { runs: [{ status: 'solved' }] }, 'subset')
  assert.deepEqual(value.mismatches.find((m) => m.kind === 'value-mismatch'), {
    path: '$.runs[0].status', kind: 'value-mismatch', expected: 'solved', actual: 'failed',
  })

  const type = validateJsonExpected({ runs: 'nope' }, { runs: [{ status: 'solved' }] }, 'subset')
  assert.equal(type.mismatches[0].kind, 'type-mismatch')
  assert.equal(type.mismatches[0].path, '$.runs')
  assert.equal(type.mismatches[0].expected, 'array')
  assert.equal(type.mismatches[0].actual, 'string')

  const extra = validateJsonExpected({ a: 1, b: 2 }, { a: 1 }, 'exact')
  assert.equal(extra.mismatches[0].kind, 'unexpected')
  assert.equal(extra.mismatches[0].path, '$.b')
})

test('pointerToPath / valueAtPointer：标识符键 / 下标 / 特殊键', () => {
  assert.equal(pointerToPath(''), '$')
  assert.equal(pointerToPath('/runs/0/status'), '$.runs[0].status')
  assert.equal(pointerToPath('/a-b/c d'), '$["a-b"]["c d"]')
  assert.equal(pointerToPath('/a~1b'), '$["a/b"]')
  const root = { runs: [{ status: 's' }] }
  assert.equal(valueAtPointer(root, '/runs/0/status'), 's')
  assert.equal(valueAtPointer(root, '/runs/1/status'), undefined)
})

test('compileExpectedSchema：编译失败抛错（apiAssert 校验期预编译用）', () => {
  assert.equal(typeof compileExpectedSchema({ a: 1 }, 'subset').validate, 'function')
  assert.equal(compileExpectedSchema({ a: 1 }, 'subset').validate({ a: 1 }), true)
  assert.equal(compileExpectedSchema({ a: 1 }, 'subset').validate({ a: 2 }), false)
})

test('matchHeaders：头名大小写不敏感 + 值子串包含（不区分大小写）+ 缺失 header-missing', () => {
  const actual = { 'Content-Type': 'application/json; charset=utf-8', 'X-Trace': 'abc-123' }
  assert.deepEqual(matchHeaders(actual, { 'content-type': 'application/json' }), [])
  assert.deepEqual(matchHeaders(actual, { 'x-trace': 'ABC' }), [])
  const missing = matchHeaders(actual, { 'x-missing': 'v' })
  assert.equal(missing.length, 1)
  assert.equal(missing[0].kind, 'header-missing')
  assert.equal(missing[0].path, 'headers.x-missing')
  const mismatch = matchHeaders(actual, { 'content-type': 'text/html' })
  assert.equal(mismatch[0].kind, 'header-mismatch')
  assert.equal(mismatch[0].expected, 'text/html')
  assert.match(mismatch[0].actual, /application\/json/)
  // 自定义前缀（requestHeaders）
  const req = matchHeaders({ 'x-a': 'val' }, { 'x-a': 'v' }, 'requestHeaders')
  assert.deepEqual(req, [])
})

test('matchTextContains：子串匹配大小写敏感，不符给出截断预览', () => {
  assert.deepEqual(matchTextContains('{"ok":true}', '"ok":true'), [])
  const miss = matchTextContains('{"ok":true}', 'OK')
  assert.equal(miss.length, 1)
  assert.equal(miss[0].kind, 'value-mismatch')
  assert.equal(miss[0].expected, 'OK')
})
