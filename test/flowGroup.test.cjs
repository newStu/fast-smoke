'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { TMP_GROUP, groupOfFlowPath, isValidGroupName } = require('../dist/src/lib/flowGroup.cjs')

test('flowGroup：flows 需求子目录 → 组 slug；flows 根目录 → tmp；flows 之外 → 不分组', () => {
  assert.deepEqual(groupOfFlowPath('scripts/flows/dispatch/composer.json'), { ok: true, group: 'dispatch' })
  assert.deepEqual(groupOfFlowPath('scripts/flows\\dispatch\\composer.json'), { ok: true, group: 'dispatch' }) // 平台分隔符兼容
  assert.deepEqual(groupOfFlowPath('scripts/flows/composer.json'), { ok: true, group: TMP_GROUP })
  assert.deepEqual(groupOfFlowPath('src/testbed/flows/basic-pass.json'), { ok: true, group: null })
  assert.deepEqual(groupOfFlowPath('basic-pass.json'), { ok: true, group: null })
  assert.deepEqual(groupOfFlowPath(''), { ok: false, error: 'flow 路径必须是非空字符串' })
  assert.equal(groupOfFlowPath(null).ok, false)
})

test('flowGroup：tmp 保留名与非安全目录名拒绝；只允许一层需求子目录', () => {
  const tmpDir = groupOfFlowPath('scripts/flows/tmp/composer.json')
  assert.equal(tmpDir.ok, false)
  assert.match(tmpDir.error, /保留名/)
  const badName = groupOfFlowPath('scripts/flows/派发框/composer.json')
  assert.equal(badName.ok, false)
  assert.match(badName.error, /安全文件名|A-Za-z0-9/)
  const deep = groupOfFlowPath('scripts/flows/a/b/composer.json')
  assert.equal(deep.ok, false)
  assert.match(deep.error, /一层需求子目录/)
})

test('flowGroup：isValidGroupName（引擎 options.group 校验；tmp 是合法引擎值）', () => {
  assert.equal(isValidGroupName('dispatch'), true)
  assert.equal(isValidGroupName(TMP_GROUP), true)
  assert.equal(isValidGroupName('../evil'), false)
  assert.equal(isValidGroupName(''), false)
  assert.equal(isValidGroupName(null), false)
  assert.equal(isValidGroupName(42), false)
})
