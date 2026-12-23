'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { defineAdapter, isAdapterShape, assertExecutorShape, EXECUTOR_METHODS } = require('../dist/src/executor.cjs')
const { resolveGotoUrl, joinUrl, isAbsoluteUrl, stripBaseUrlQuery } = require('../dist/src/lib/navigation.cjs')
const { buildKeyCombo } = require('../dist/src/executors/playwright.cjs')

test('defineAdapter：契约校验、默认 preflight、可选 castLocale / baseUrl', async () => {
  assert.throws(() => defineAdapter(null), /适配器对象/)
  assert.throws(() => defineAdapter({ name: 'bad name', launch() {} }), /name/)
  assert.throws(() => defineAdapter({ name: 'x' }), /launch/)
  assert.throws(() => defineAdapter({ name: 'x', launch() {}, preflight: 1 }), /preflight/)
  assert.throws(() => defineAdapter({ name: 'x', launch() {}, castLocale: 1 }), /castLocale/)

  const adapter = defineAdapter({
    name: 'test-bed',
    baseUrl: 'http://127.0.0.1:1',
    launch: async () => ({ page: {}, close() {} }),
  })
  assert.equal(adapter.name, 'test-bed')
  assert.equal(adapter.baseUrl, 'http://127.0.0.1:1')
  assert.equal(typeof adapter.preflight, 'function')
  assert.deepEqual(await adapter.preflight(), [])
  assert.equal(adapter.castLocale, undefined)
  assert.equal(isAdapterShape(adapter), true)
  assert.equal(isAdapterShape({ name: 'x' }), false)

  const withLocale = defineAdapter({
    name: 'with-locale',
    launch: async () => ({ page: {}, close() {} }),
    castLocale: async () => {},
  })
  assert.equal(typeof withLocale.castLocale, 'function')
  assert.ok(Object.isFrozen(withLocale))
})

test('assertExecutorShape：缺方法时报出缺失清单', () => {
  const complete = {}
  for (const method of EXECUTOR_METHODS) complete[method] = () => {}
  assert.equal(assertExecutorShape(complete), undefined)
  const partial = { ...complete }
  delete partial.click
  delete partial.diagnostics
  assert.throws(() => assertExecutorShape(partial), /click, diagnostics/)
  assert.throws(() => assertExecutorShape(null), /必须是对象/)
})

test('resolveGotoUrl：绝对 URL 原样、相对 path/url 拼 base、优先级 flow > launch > adapter', () => {
  assert.equal(isAbsoluteUrl('http://x/y'), true)
  assert.equal(isAbsoluteUrl('/y'), false)
  assert.equal(joinUrl('http://h:1/', '/a'), 'http://h:1/a')
  assert.equal(joinUrl('http://h:1', 'a/b'), 'http://h:1/a/b')
  assert.equal(resolveGotoUrl({ url: 'https://example.com/x' }, { flowBaseUrl: 'http://ignored' }), 'https://example.com/x')
  assert.equal(resolveGotoUrl({ path: '/fixture.html' }, { adapterBaseUrl: 'http://127.0.0.1:9000' }), 'http://127.0.0.1:9000/fixture.html')
  assert.equal(resolveGotoUrl({ url: 'fixture.html' }, { adapterBaseUrl: 'http://127.0.0.1:9000/', launchBaseUrl: 'http://launch', flowBaseUrl: 'http://flow' }), 'http://flow/fixture.html')
  assert.equal(resolveGotoUrl({ path: '/a' }, { adapterBaseUrl: 'http://adapter', launchBaseUrl: 'http://launch' }), 'http://launch/a')
  assert.equal(resolveGotoUrl({ path: '/a' }, { adapterBaseUrl: 'http://adapter' }), 'http://adapter/a')
  assert.equal(resolveGotoUrl({ path: '/a' }, {}), null)
  assert.equal(resolveGotoUrl({ url: 'relative' }, {}), null)
})

test('stripBaseUrlQuery：拼接基座剥 query/fragment，干净 URL 原样返回', () => {
  assert.deepEqual(stripBaseUrlQuery('http://host/?role=coding'), { url: 'http://host/', stripped: true })
  assert.deepEqual(stripBaseUrlQuery('http://host?role=coding'), { url: 'http://host/', stripped: true })
  assert.deepEqual(stripBaseUrlQuery('https://h:8443/app/#frag'), { url: 'https://h:8443/app/', stripped: true })
  assert.deepEqual(stripBaseUrlQuery('https://h:8443/app?a=1#frag'), { url: 'https://h:8443/app', stripped: true })
  // 无 query / fragment：原样返回，不重写、不加尾斜杠（行为零变化）
  assert.deepEqual(stripBaseUrlQuery('http://host'), { url: 'http://host', stripped: false })
  assert.deepEqual(stripBaseUrlQuery('http://host/'), { url: 'http://host/', stripped: false })
  assert.deepEqual(stripBaseUrlQuery('http://host/app/page'), { url: 'http://host/app/page', stripped: false })
  // 解析失败 / 空值：原样返回交给后续 URL 校验报错
  assert.deepEqual(stripBaseUrlQuery('not-a-url'), { url: 'not-a-url', stripped: false })
  assert.deepEqual(stripBaseUrlQuery(''), { url: '', stripped: false })
})

test('buildKeyCombo：modifiers 顺序 + Ctrl 归一为 Control', () => {
  assert.equal(buildKeyCombo('Escape', undefined), 'Escape')
  assert.equal(buildKeyCombo('a', ['Control']), 'Control+a')
  assert.equal(buildKeyCombo('z', ['Ctrl', 'Shift']), 'Control+Shift+z')
  assert.equal(buildKeyCombo('Enter', []), 'Enter')
})
