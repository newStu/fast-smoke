'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const {
  parseHeaderPair,
  parseHeaderArgs,
  headersToObject,
  redactHeadersForReport,
  resolveStorageStateArg,
} = require('../dist/src/lib/headers.cjs')

test('R8 headers：--header "名字: 值" 解析（值可含冒号；空值 / 非法头名拒绝）', () => {
  assert.deepEqual(parseHeaderPair('Authorization: Bearer abc:def'), { ok: true, header: { name: 'Authorization', value: 'Bearer abc:def' } })
  assert.deepEqual(parseHeaderPair('  X-Trace-Id :  t-1  '), { ok: true, header: { name: 'X-Trace-Id', value: 't-1' } })
  const noColon = parseHeaderPair('Authorization Bearer x')
  assert.equal(noColon.ok, false)
  assert.match(noColon.error, /"名字: 值"/)
  const badName = parseHeaderPair('Bad Name: v')
  assert.equal(badName.ok, false)
  assert.match(badName.error, /头名非法/)
  const emptyValue = parseHeaderPair('Authorization:')
  assert.equal(emptyValue.ok, false)
  assert.match(emptyValue.error, /不能为空/)
})

test('R8 headers：多次 --header 合并，同名（大小写不敏感）后值覆盖先值', () => {
  const parsed = parseHeaderArgs(['X-A: 1', 'X-B: 2', 'x-a: 3'])
  assert.equal(parsed.ok, true)
  assert.deepEqual(parsed.headers, [{ name: 'x-a', value: '3' }, { name: 'X-B', value: '2' }])
  const bad = parseHeaderArgs(['X-A: 1', 'oops'])
  assert.equal(bad.ok, false)
  assert.ok(bad.error)
})

test('R8 headers：headersToObject 与报告脱敏（只留头名，值一律 ***）', () => {
  const headers = [{ name: 'Authorization', value: 'Bearer secret' }, { name: 'X-Api-Key', value: 'k-123' }]
  assert.deepEqual(headersToObject(headers), { Authorization: 'Bearer secret', 'X-Api-Key': 'k-123' })
  const redacted = redactHeadersForReport(headers)
  assert.deepEqual(redacted, [{ name: 'Authorization', value: '***' }, { name: 'X-Api-Key', value: '***' }])
  assert.equal(JSON.stringify(redacted).includes('secret'), false)
  assert.equal(JSON.stringify(redacted).includes('k-123'), false)
  assert.deepEqual(redactHeadersForReport([]), [])
})

test('R8 storage-state：文件路径原样；env:<名> 从环境变量取 JSON 内容并记 authSource', () => {
  assert.equal(resolveStorageStateArg(undefined, {}), null)
  assert.equal(resolveStorageStateArg('', {}), null)

  const file = resolveStorageStateArg('auth-state.json', {})
  assert.equal(file.ok, true)
  assert.equal(file.kind, 'file')
  assert.equal(file.ref, 'auth-state.json')
  assert.equal(file.authSource, 'storage-state: auth-state.json')

  const json = JSON.stringify({ cookies: [], origins: [] })
  const env = resolveStorageStateArg('env:SMOKE_STATE', { SMOKE_STATE: json })
  assert.equal(env.ok, true)
  assert.equal(env.kind, 'env')
  assert.equal(env.ref, 'SMOKE_STATE')
  assert.equal(env.content, json)
  assert.equal(env.authSource, 'storage-state: env:SMOKE_STATE')

  const missing = resolveStorageStateArg('env:NOT_SET_VAR', {})
  assert.equal(missing.ok, false)
  assert.match(missing.error, /NOT_SET_VAR/)
  assert.match(missing.error, /未设置/)

  const emptyName = resolveStorageStateArg('env:', {})
  assert.equal(emptyName.ok, false)
  assert.match(emptyName.error, /缺少环境变量名/)
})
