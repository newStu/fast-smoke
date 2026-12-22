'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const {
  collectAssertedPaths,
  collectLeafPaths,
  collectMissingExpectedPaths,
  buildApiContractDoc,
  renderApiDocHtml,
  writeApiContractFiles,
} = require('../dist/src/netassert/apiDoc.cjs')
const C = require('../dist/src/constants.cjs')

function makeExchange(overrides = {}) {
  return {
    seq: 1,
    ts: 1000,
    finishedAt: 1050,
    url: 'http://127.0.0.1:9/api/echo?q=hello&token=secret-token',
    method: 'GET',
    resourceType: 'fetch',
    frameUrl: null,
    requestHeaders: { 'content-type': 'application/json', authorization: 'Bearer real-token' },
    requestBodyText: null,
    requestBodySize: 0,
    responseStatus: 200,
    responseHeaders: { 'content-type': 'application/json; charset=utf-8', 'set-cookie': 'sid=abc' },
    responseBodyText: '{"ok":true,"q":"hello","runs":[{"status":"solved","id":1}]}',
    responseBodySize: 64,
    durationMs: 50,
    large: false,
    huge: false,
    captureErrors: [],
    finished: true,
    mockHit: false,
    mockPattern: null,
    ...overrides,
  }
}

function makeFlow(ops) {
  return { name: 'demo-flow', steps: ops }
}

// ---------- 纯函数：路径收集 ----------

test('collectAssertedPaths：对象逐键 / 数组按下标 / 叶子含自身，根 $ 不收', () => {
  const paths = collectAssertedPaths({ runs: [{ status: 'solved' }] })
  assert.ok(paths.includes('$.runs'))
  assert.ok(paths.includes('$.runs[0]'))
  assert.ok(paths.includes('$.runs[0].status'))
  assert.ok(!paths.includes('$'))
})

test('collectLeafPaths：叶子 = 原始值 / 空对象 / 空数组', () => {
  const leaves = collectLeafPaths({ a: 1, b: { c: 'x' }, empty: [], list: [] })
  assert.ok(leaves.includes('$.a'))
  assert.ok(leaves.includes('$.b.c'))
  assert.ok(leaves.includes('$.empty'))
  assert.ok(leaves.includes('$.list'))
  assert.ok(!leaves.includes('$.b'))
})

test('collectMissingExpectedPaths：缺键只记最上层缺失节点，数组短于期望记缺失下标', () => {
  const missing = collectMissingExpectedPaths({ runs: [{ status: 'solved' }] }, { runs: [{ status: 'solved', id: 1 }, { status: 'x' }] })
  assert.ok(missing.includes('$.runs[0].id'), '缺键路径: ' + JSON.stringify(missing))
  assert.ok(missing.includes('$.runs[1]'), '缺失元素路径: ' + JSON.stringify(missing))
  assert.equal(missing.filter((p) => p.startsWith('$.runs[1].')).length, 0, '子树随父缺失不逐层刷屏')
})

// ---------- buildApiContractDoc：着色模型 ----------

test('buildApiContractDoc：已断言 / 未断言 / 不符 三色路径 + 敏感头打码 + URL 打码', () => {
  const flow = makeFlow([
    { op: 'apiCapture', urlPattern: '/api/echo' },
    { op: 'apiAssert', urlPattern: '/api/echo', method: 'GET', status: 200, mode: 'subset', responseJson: { ok: true, q: 'wrong' }, headers: { 'content-type': 'application/json' } },
  ])
  const steps = [
    { index: 0, op: 'apiCapture', ok: true, ms: 1, detail: 'x', phase: 'steps' },
    { index: 1, op: 'apiAssert', ok: false, ms: 1200, detail: 'x', phase: 'steps', reason: 'api-assert-mismatch', actual: { matched: 1, passed: 0, mismatches: [{ path: '$.q', kind: 'value-mismatch', expected: 'wrong', actual: 'hello' }] } },
  ]
  const doc = buildApiContractDoc({ flow, exchanges: [makeExchange()], steps })
  assert.equal(doc.kind, 'api-contract')
  assert.equal(doc.flow, 'demo-flow')
  assert.equal(doc.summary.exchanges, 1)
  assert.equal(doc.summary.asserts.total, 1)
  assert.equal(doc.summary.asserts.passed, 0)
  assert.equal(doc.summary.assertedExchanges, 1)

  const ex = doc.exchanges[0]
  assert.ok(!ex.url.includes('secret-token'), 'URL 打码: ' + ex.url)
  assert.equal(ex.requestHeaders.authorization, '***')
  assert.equal(ex.responseHeaders['set-cookie'], '***')
  assert.equal(ex.responseHeaders['content-type'], 'application/json; charset=utf-8', '非敏感头原样')
  // 着色集合：ok / q 在期望树里（q 同时不符，红优先）；响应里的 runs 树未被这份期望覆盖 → 未断言
  assert.ok(ex.responseAssertedPaths.includes('$.ok'))
  assert.ok(ex.responseAssertedPaths.includes('$.q'), '期望树里的 q 也算已断言（着色红优先）')
  assert.ok(!ex.responseAssertedPaths.includes('$.runs'))
  assert.ok(!ex.responseAssertedPaths.includes('$.runs[0].status'))
  assert.ok(ex.assertedResponseHeaders.includes('content-type'))
  const mismatch = ex.mismatches.find((m) => m.path === '$.q')
  assert.ok(mismatch, '不符字段在 mismatches: ' + JSON.stringify(ex.mismatches))
  assert.equal(mismatch.side, 'response')
  assert.equal(mismatch.expected, 'wrong')
  assert.equal(mismatch.actual, 'hello')
  // 未断言叶子：q（mismatch 不重复计）、id、runs[0]、runs[0].id、runs[1]、runs[1].status
  assert.ok(ex.unassertedFields > 0, '有未断言叶子: ' + ex.unassertedFields)
  // 断言结论对齐 steps
  assert.equal(doc.asserts[0].ok, false)
  assert.equal(doc.asserts[0].matched, 1)
  assert.equal(doc.asserts[0].passed, 0)
  assert.equal(doc.asserts[0].reason, 'api-assert-mismatch')
  assert.ok(doc.trafficFiles === undefined || !('meta' in (doc.exchanges[0].trafficFiles)), '内存 exchanges 无 trafficFile 时不造链接')
})

test('buildApiContractDoc：请求体断言 side=request，请求/响应着色集合分开', () => {
  const flow = makeFlow([
    {
      op: 'apiAssert',
      urlPattern: '/api/save',
      method: 'POST',
      requestJson: { title: '期望标题' },
      responseJson: { ok: true },
    },
  ])
  const exchange = makeExchange({
    url: 'http://127.0.0.1:9/api/save',
    method: 'POST',
    requestHeaders: { 'content-type': 'application/json' },
    requestBodyText: '{"title":"实际标题","extra":1}',
    requestBodySize: 32,
    responseBodyText: '{"ok":true}',
    responseBodySize: 12,
  })
  const doc = buildApiContractDoc({ flow, exchanges: [exchange], steps: [] })
  const ex = doc.exchanges[0]
  assert.equal(ex.assertRefs.length, 1)
  assert.ok(ex.requestAssertedPaths.includes('$.title'))
  assert.ok(ex.responseAssertedPaths.includes('$.ok'))
  const reqMismatch = ex.mismatches.find((m) => m.path === '$.title')
  assert.ok(reqMismatch, '请求体不符: ' + JSON.stringify(ex.mismatches))
  assert.equal(reqMismatch.side, 'request')
  assert.ok(ex.mismatches.every((m) => m.path !== '$.extra'), 'subset 档多余键不算 mismatch')
  // HTML：请求侧树里有不符标注（期望值会以 escapeHtml 后的引号形态出现），响应侧 ok 是绿色已断言
  const html = renderApiDocHtml(doc)
  assert.ok(html.includes('期望标题'))
  assert.ok(html.includes('前端发出（请求）'))
  assert.ok(html.includes('后端返回（响应）'))
})

test('buildApiContractDoc：大 body 不内嵌内容只留 traffic 链接（阈值 = LARGE_BODY_BYTES）', () => {
  const bigText = 'x'.repeat(C.LARGE_BODY_BYTES + 10)
  const flow = makeFlow([{ op: 'apiCapture', urlPattern: '/api/big' }])
  const exchange = makeExchange({
    url: 'http://127.0.0.1:9/api/big',
    responseBodyText: bigText,
    responseBodySize: bigText.length,
    large: true,
    responseBodyFile: '009-res.body',
    trafficFile: 'traffic/run-1/009-meta.json',
  })
  const doc = buildApiContractDoc({ flow, exchanges: [exchange], steps: [] })
  const ex = doc.exchanges[0]
  assert.equal(ex.response.kind, 'text')
  assert.equal(ex.response.text, undefined, '大 body 不内嵌原文')
  assert.equal(ex.response.file, 'demo-flow/traffic/run-1/009-res.body')
  assert.equal(ex.trafficFiles.meta, 'demo-flow/traffic/run-1/009-meta.json')
  assert.equal(doc.summary.large, 1)
  const html = renderApiDocHtml(doc)
  assert.ok(html.includes('内容不内嵌'), '大 body 提示语')
  assert.ok(html.includes('demo-flow/traffic/run-1/009-res.body'))
  assert.ok(!html.includes('xxxxx'), '原文不进 HTML')
})

test('buildApiContractDoc：二进制 / 读取失败 / 期望缺失键的三种非绿非橙标注', () => {
  const flow = makeFlow([
    { op: 'apiAssert', urlPattern: '/api/gone', responseJson: { ok: true, missing: 1 } },
  ])
  const binaryEx = makeExchange({ url: 'http://127.0.0.1:9/api/gone', responseBodyText: null, responseBodyBinary: true, responseBodySize: 10, responseBodyFile: '001-res.body' })
  const doc = buildApiContractDoc({ flow, exchanges: [binaryEx], steps: [] })
  const ex = doc.exchanges[0]
  assert.equal(ex.response.kind, 'binary')
  const html = renderApiDocHtml(doc)
  assert.ok(html.includes('二进制体'))
  // 缺失期望键：ok / missing 都不在（体是二进制没解析）→ missingExpected 记录；二进制体不渲染树、不刷缺失占位
  assert.ok(ex.responseMissingExpected.includes('$.missing'), '缺失期望键路径: ' + JSON.stringify(ex.responseMissingExpected))
  assert.ok(!html.includes('⟨缺失⟩'), '二进制体不参与字段着色')

  const errEx = makeExchange({ url: 'http://127.0.0.1:9/api/gone', captureErrors: ['response-body: redirected'], responseBodyText: null })
  const doc2 = buildApiContractDoc({ flow, exchanges: [errEx], steps: [] })
  assert.equal(doc2.exchanges[0].response.kind, 'unavailable')
  assert.ok(renderApiDocHtml(doc2).includes('体读取失败'))
})

test('buildApiContractDoc：只捕获不断言（apiCapture 纯记录）→ 无断言表 + 全部字段未断言', () => {
  const flow = makeFlow([{ op: 'apiCapture', urlPattern: '/api/echo' }])
  const doc = buildApiContractDoc({ flow, exchanges: [makeExchange()], steps: [{ index: 0, op: 'apiCapture', ok: true, ms: 1, detail: '', phase: 'steps' }] })
  assert.equal(doc.asserts.length, 0)
  assert.equal(doc.exchanges[0].assertRefs.length, 0)
  assert.equal(doc.exchanges[0].mismatches.length, 0)
  assert.ok(doc.exchanges[0].unassertedFields > 0)
  const html = renderApiDocHtml(doc)
  assert.ok(html.includes('只有 apiCapture 纯记录'))
  assert.ok(html.includes('无断言覆盖'))
})

test('buildApiContractDoc：mismatch 按路径字典序 + 上限截断（API_MISMATCH_LIMIT）', () => {
  const expected = {}
  for (let i = 0; i < 60; i += 1) expected['k' + String(i).padStart(2, '0')] = 'want-' + i
  const flow = makeFlow([{ op: 'apiAssert', urlPattern: '/api/echo', responseJson: expected }])
  const doc = buildApiContractDoc({ flow, exchanges: [makeExchange()], steps: [] })
  const paths = doc.exchanges[0].mismatches.map((m) => m.path)
  const sorted = [...paths].sort((a, b) => a.localeCompare(b))
  assert.deepEqual(paths, sorted)
  assert.ok(paths.length <= C.API_MISMATCH_LIMIT)
})

// ---------- writeApiContractFiles：薄 I/O ----------

test('writeApiContractFiles：落 <base>.api.json + <base>.api.html，JSON 与模型一致', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-apidoc-'))
  t.after(() => { try { fs.rmSync(tmp, { recursive: true, force: true }) } catch (_err) { /* ignore */ } })
  const flow = makeFlow([{ op: 'apiAssert', urlPattern: '/api/echo', responseJson: { ok: true } }])
  const doc = buildApiContractDoc({ flow, exchanges: [makeExchange()], steps: [] })
  const files = writeApiContractFiles(doc, { outDir: tmp, baseName: 'demo-flow' })
  assert.equal(path.basename(files.jsonPath), 'demo-flow.api.json')
  assert.equal(path.basename(files.htmlPath), 'demo-flow.api.html')
  const parsed = JSON.parse(fs.readFileSync(files.jsonPath, 'utf8'))
  assert.equal(parsed.kind, 'api-contract')
  assert.equal(parsed.exchanges.length, 1)
  const html = fs.readFileSync(files.htmlPath, 'utf8')
  assert.ok(html.startsWith('<!doctype html>'))
  assert.ok(html.includes('接口契约文档 · demo-flow'))
  assert.ok(html.includes('🟢 已断言'), '图例齐全')
  assert.ok(html.includes('🟠 未断言'))
  assert.ok(html.includes('🔴 不符'))
})
