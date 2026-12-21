'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { normalizeText, matchesText, pickMinimalMatches } = require('../dist/src/lib/textSelector.cjs')
const { parseTargetSelector, translateTarget, validateTarget, TEXT_ENGINE, TEXT_CONTAINS_ENGINE } = require('../dist/src/lib/targetSelector.cjs')

test('normalizeText：trim + 连续空白折叠（空格 / 换行 / tab / NBSP）', () => {
  assert.equal(normalizeText('  你好   世界  '), '你好 世界')
  assert.equal(normalizeText('你好\n\t 世界'), '你好 世界')
  assert.equal(normalizeText('a\u00a0\u00a0b'), 'a b')
  assert.equal(normalizeText(null), '')
  assert.equal(normalizeText(undefined), '')
  assert.equal(normalizeText('   '), '')
})

test('matchesText：精确 / 包含，大小写敏感，空查询不匹配', () => {
  assert.equal(matchesText('保存', '保存', false), true)
  assert.equal(matchesText('保存', '保', false), false)
  assert.equal(matchesText('保存', '保', true), true)
  assert.equal(matchesText('Save', 'save', true), false)
  assert.equal(matchesText('save me', 'save me', false), true)
  assert.equal(matchesText('anything', '', true), false)
  assert.equal(matchesText('anything', '', false), false)
})

test('pickMinimalMatches：过滤不可见、取后代数最少、并列保持文档序、保留 candidate 对象', () => {
  const candidates = [
    { id: 'hidden', text: '保存', visible: false, descendantCount: 0 },
    { id: 'wrapper', text: ' 保存 ', visible: true, descendantCount: 3 },
    { id: 'big', text: '保存', visible: true, descendantCount: 5 },
    { id: 'leaf1', text: '保存', visible: true, descendantCount: 1 },
    { id: 'leaf2', text: '保存', visible: true, descendantCount: 1 },
    { id: 'other', text: '取消', visible: true, descendantCount: 0 },
  ]
  const picked = pickMinimalMatches(candidates, '保存', false)
  assert.deepEqual(picked.map((c) => c.id), ['leaf1', 'leaf2'])
})

test('pickMinimalMatches：包含模式 / 空查询 / 无匹配 / 可见性只有隐藏匹配时返回空', () => {
  const candidates = [
    { id: 'a', text: '保存 按钮', visible: true, descendantCount: 0 },
    { id: 'b', text: '保存', visible: true, descendantCount: 0 },
    { id: 'c', text: '保存', visible: false, descendantCount: 0 },
  ]
  assert.deepEqual(pickMinimalMatches(candidates, '保存', true).map((c) => c.id), ['a', 'b'])
  assert.deepEqual(pickMinimalMatches(candidates, '', false), [])
  assert.deepEqual(pickMinimalMatches(candidates, '不存在', false), [])
  assert.deepEqual(pickMinimalMatches([{ id: 'c', text: '保存', visible: false, descendantCount: 0 }], '保存', false), [])
  assert.deepEqual(pickMinimalMatches(null, '保存', false), [])
})

test('parseTargetSelector / translateTarget：text= 与 text*= 走自定义引擎并编码，CSS 原样透传', () => {
  const exact = parseTargetSelector('text=保存')
  assert.equal(exact.engine, 'text')
  assert.equal(exact.query, '保存')
  assert.equal(exact.selector, TEXT_ENGINE + '=' + encodeURIComponent('保存'))

  const contains = parseTargetSelector('text*= 有 空格 ')
  assert.equal(contains.engine, 'text-contains')
  assert.equal(contains.query, ' 有 空格 ')
  assert.equal(contains.selector, TEXT_CONTAINS_ENGINE + '=' + encodeURIComponent(' 有 空格 '))

  // CSS 里含 = 的不会误判（只有前缀是 text= / text*= 才翻译）
  assert.equal(parseTargetSelector('.a[href="x=y"]').selector, '.a[href="x=y"]')
  assert.equal(translateTarget('#save'), '#save')
  // 解码后还原原始查询
  const decoded = decodeURIComponent(parseTargetSelector('text=a+b=c').selector.slice(TEXT_ENGINE.length + 1))
  assert.equal(decoded, 'a+b=c')
})

test('validateTarget：空串与空 text 查询拒绝', () => {
  assert.equal(validateTarget(''), 'target 必须是非空字符串')
  assert.equal(validateTarget('   '), 'target 必须是非空字符串')
  assert.equal(validateTarget(123), 'target 必须是非空字符串')
  assert.match(validateTarget('text=   '), /不能为空/)
  assert.match(validateTarget('text*='), /不能为空/)
  assert.equal(validateTarget('text=保存'), null)
  assert.equal(validateTarget('.btn'), null)
})
