'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { matchFrameDescriptor, describeFrameList, filterRequestsByFrameUrl, normalizeFrameDescriptors } = require('../dist/src/lib/frames.cjs')

const FRAMES = [
  { frame: { id: 'main' }, name: '', url: 'http://127.0.0.1:4000/fixture.html' },
  { frame: { id: 'child' }, name: 'editor', url: 'http://127.0.0.1:4000/iframe-page.html' },
]

test('matchFrameDescriptor：main 语义由调用方处理，匹配按 name 精确 → URL 子串 → 正则', () => {
  // name 精确
  assert.equal(matchFrameDescriptor('editor', FRAMES).frame.id, 'child')
  // URL 子串
  assert.equal(matchFrameDescriptor('iframe-page.html', FRAMES).frame.id, 'child')
  assert.equal(matchFrameDescriptor('/fixture.html', FRAMES).frame.id, 'main')
  // /pattern/flags 正则
  assert.equal(matchFrameDescriptor('/iframe-[a-z]+\\.html/', FRAMES).frame.id, 'child')
  // name 优先于 URL（同名先命中）
  assert.equal(matchFrameDescriptor('editor', FRAMES).frame.id, 'child')
})

test('matchFrameDescriptor：未命中 / 空 spec / 非法正则返回 null', () => {
  assert.equal(matchFrameDescriptor('#not-exist', FRAMES), null)
  assert.equal(matchFrameDescriptor('', FRAMES), null)
  assert.equal(matchFrameDescriptor('   ', FRAMES), null)
  assert.equal(matchFrameDescriptor('main', FRAMES), null, 'main 不做描述符匹配（executor 侧短路为主 frame）')
  assert.equal(matchFrameDescriptor('/([/', FRAMES), null, '非法正则不抛错按未命中')
  assert.equal(matchFrameDescriptor('editor', []), null)
  assert.equal(matchFrameDescriptor('editor', undefined), null)
})

test('describeFrameList：name + url 组合，空列表给占位', () => {
  assert.equal(describeFrameList(FRAMES), 'http://127.0.0.1:4000/fixture.html | editor http://127.0.0.1:4000/iframe-page.html')
  assert.equal(describeFrameList([]), '(无 frame)')
  const redacted = [{ name: '', url: 'http://x/?token=***' }]
  assert.ok(describeFrameList(redacted).includes('token=***'))
})

test('filterRequestsByFrameUrl：按捕获的 frameUrl 精确过滤，无 frameUrl 条目被排除', () => {
  const entries = [
    { url: '/fixture.html', frameUrl: 'http://127.0.0.1:4000/fixture.html' },
    { url: '/api/iframe-echo', frameUrl: 'http://127.0.0.1:4000/iframe-page.html' },
    { url: '/api/main-echo', frameUrl: null },
  ]
  const filtered = filterRequestsByFrameUrl(entries, 'http://127.0.0.1:4000/iframe-page.html')
  assert.equal(filtered.length, 1)
  assert.equal(filtered[0].url, '/api/iframe-echo')
  // 无 frameUrl 过滤 → 原样返回
  assert.equal(filterRequestsByFrameUrl(entries, null).length, 3)
  assert.equal(filterRequestsByFrameUrl(undefined, 'x').length, 0)
})

test('normalizeFrameDescriptors：容忍脏输入，name / url 归一为字符串', () => {
  const out = normalizeFrameDescriptors([{ frame: 1, name: 'a', url: 'http://x' }, null, { name: 3 }])
  assert.equal(out.length, 3)
  assert.deepEqual(out[1], { frame: null, name: '', url: '' })
  assert.equal(out[2].name, '3')
  assert.deepEqual(normalizeFrameDescriptors('nope'), [])
})
