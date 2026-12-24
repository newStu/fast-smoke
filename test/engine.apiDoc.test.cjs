'use strict'
// 接口契约断言方案 P2 · engine 集成：flow 含 api op 时 runFlow 收尾产 <base>.api.json/html
// （失败也产、无流量不产、run 前清旧文档）。假执行器注入，不依赖真浏览器（真 Edge 回归在 testbed.test.cjs）。
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { defineAdapter, EXECUTOR_METHODS } = require('../dist/src/executor.cjs')
const { runFlow } = require('../dist/src/engine.cjs')
const { SmokeError } = require('../dist/src/errors.cjs')

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-apidoc-engine-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function makeFlow(steps, overrides = {}) {
  return {
    kind: 'smoke-flow',
    version: 1,
    name: 'api-doc-test',
    steps,
    ...overrides,
  }
}

/** 假执行器：通用 op 直接放行；apiAssert 按 apiFails 注入成败；getTrafficExchanges 返回注入流量。 */
function makeApiHarness({ exchanges = [], apiFails = false } = {}) {
  const calls = []
  const factory = (args) => {
    const executor = {}
    for (const method of EXECUTOR_METHODS) {
      if (method === 'screenshotTo') {
        executor.screenshotTo = async (absPath) => {
          fs.mkdirSync(path.dirname(absPath), { recursive: true })
          fs.writeFileSync(absPath, 'fake-png')
          return absPath
        }
      } else if (method === 'diagnostics') {
        executor.diagnostics = async () => ({ url: 'http://fake/', readyState: 'complete', requestsTail: [], inFlight: false, visibleCount: 0, visibleSummary: [], consoleErrors: [] })
      } else if (method === 'getNetworkSummary') {
        executor.getNetworkSummary = () => ({ total: exchanges.length, requests: [] })
      } else if (method === 'getConsoleErrors') {
        executor.getConsoleErrors = () => []
      } else {
        executor[method] = async (op) => {
          calls.push({ name: method, op, at: Date.now() })
          return method + ' ok'
        }
      }
    }
    executor.dispose = () => {}
    executor.getTrafficExchanges = () => exchanges
    // api op 组不在 EXECUTOR_METHODS 强制面里（P1 起可选），假执行器显式补上
    executor.apiCapture = async (op) => { calls.push({ name: 'apiCapture', op, at: Date.now() }); return 'apiCapture ok' }
    executor.apiAssert = async (op) => {
      calls.push({ name: 'apiAssert', op, at: Date.now() })
      if (apiFails) {
        throw new SmokeError('api-assert-mismatch', 'apiAssert 断言不符（timeout=1000ms）: /api/echo matched 1 passed 0', {
          target: op.urlPattern,
          expected: { urlPattern: op.urlPattern },
          actual: { matched: 1, passed: 0, entrySeq: 1, mismatches: [{ path: '$.q', kind: 'value-mismatch', expected: 'wrong', actual: 'hello' }] },
        })
      }
      return 'apiAssert GET /api/echo matched 1 passed 1 (subset, 2 assertions)'
    }
    return executor
  }
  return { calls, factory }
}

function makeAdapter() {
  return defineAdapter({
    name: 'fake',
    async preflight() { return [] },
    async launch() {
      return { page: { fake: true }, close: async () => {}, baseUrl: 'http://127.0.0.1:9' }
    },
  })
}

function run(flow, tmp, factory) {
  return runFlow(flow, {
    adapter: makeAdapter(),
    cwd: tmp,
    outDir: path.join(tmp, 'smoke-out'),
    stream: { write: () => {} },
    heartbeatMs: 0,
    retryDelayMs: 1,
    executorFactory: factory,
  })
}

function sampleExchange(overrides = {}) {
  return {
    seq: 1, ts: 1, finishedAt: 10, url: 'http://127.0.0.1:9/api/echo?q=hello', method: 'GET',
    resourceType: 'fetch', frameUrl: null, requestHeaders: {}, requestBodyText: null, requestBodySize: 0,
    responseStatus: 200, responseHeaders: { 'content-type': 'application/json' },
    responseBodyText: '{"ok":true,"q":"hello"}', responseBodySize: 24, durationMs: 9,
    large: false, huge: false, captureErrors: [], finished: true, mockHit: false, mockPattern: null,
    ...overrides,
  }
}

test('apiAssert 通过：runFlow 收尾产 <base>.api.json / .api.html，结果在 apiDocFiles', async (t) => {
  const tmp = makeTempDir(t)
  const flow = makeFlow([
    { op: 'apiAssert', urlPattern: '/api/echo', status: 200, responseJson: { ok: true } },
  ])
  const harness = makeApiHarness({ exchanges: [sampleExchange()] })
  const result = await run(flow, tmp, harness.factory)
  assert.equal(result.exitCode, 0)
  assert.ok(result.apiDocFiles, '有 apiDocFiles')
  assert.ok(result.apiDocFiles.jsonPath.endsWith(path.join('smoke-out', 'api-doc-test', 'api-doc-test.api.json')), result.apiDocFiles.jsonPath)
  assert.ok(result.apiDocFiles.htmlPath.endsWith(path.join('smoke-out', 'api-doc-test', 'api-doc-test.api.html')), result.apiDocFiles.htmlPath)
  const doc = JSON.parse(fs.readFileSync(result.apiDocFiles.jsonPath, 'utf8'))
  assert.equal(doc.kind, 'api-contract')
  assert.equal(doc.flow, 'api-doc-test')
  assert.equal(doc.summary.exchanges, 1)
  assert.equal(doc.asserts[0].ok, true)
  assert.ok(fs.existsSync(result.apiDocFiles.htmlPath))
  const html = fs.readFileSync(result.apiDocFiles.htmlPath, 'utf8')
  assert.ok(html.includes('接口契约文档 · api-doc-test'))
  assert.ok(html.includes('/api/echo'))
})

test('apiAssert 失败：失败也产契约文档（断言结论 ok=false + mismatch 进 doc）', async (t) => {
  const tmp = makeTempDir(t)
  const flow = makeFlow([
    { op: 'apiAssert', urlPattern: '/api/echo', responseJson: { ok: true, q: 'wrong' }, timeout: 1000 },
  ])
  const harness = makeApiHarness({ exchanges: [sampleExchange()], apiFails: true })
  const result = await run(flow, tmp, harness.factory)
  assert.equal(result.exitCode, 1)
  assert.equal(result.report.steps[0].reason, 'api-assert-mismatch')
  assert.ok(result.apiDocFiles, '失败也产契约文档')
  const doc = JSON.parse(fs.readFileSync(result.apiDocFiles.jsonPath, 'utf8'))
  assert.equal(doc.asserts[0].ok, false)
  assert.equal(doc.summary.asserts.passed, 0)
  assert.ok(doc.exchanges[0].mismatches.some((m) => m.path === '$.q'))
})

test('run 前清理：旧 <base>.api.json / .api.html 被删；无流量不产新文档', async (t) => {
  const tmp = makeTempDir(t)
  // 一页一文件夹：旧 api 文档在 <outDir>/<flow>/ 内被清
  const flowDir = path.join(tmp, 'smoke-out', 'api-doc-test')
  fs.mkdirSync(flowDir, { recursive: true })
  fs.writeFileSync(path.join(flowDir, 'api-doc-test.api.json'), '{"stale":true}', 'utf8')
  fs.writeFileSync(path.join(flowDir, 'api-doc-test.api.html'), '<p>stale</p>', 'utf8')
  const flow = makeFlow([{ op: 'apiCapture', urlPattern: '/api/echo' }])
  const harness = makeApiHarness({ exchanges: [] })
  const result = await run(flow, tmp, harness.factory)
  assert.equal(result.exitCode, 0)
  assert.equal(result.apiDocFiles, undefined, '无流量不产新文档')
  assert.equal(fs.existsSync(path.join(flowDir, 'api-doc-test.api.json')), false, '旧 api.json 已清')
  assert.equal(fs.existsSync(path.join(flowDir, 'api-doc-test.api.html')), false, '旧 api.html 已清')
})

test('无 api op 的旧 flow 不产契约文档、报告零 api 字段（回归不变量）', async (t) => {
  const tmp = makeTempDir(t)
  const flow = makeFlow([{ op: 'click', target: '#a' }])
  const harness = makeApiHarness({ exchanges: [sampleExchange()] })
  const result = await run(flow, tmp, harness.factory)
  assert.equal(result.exitCode, 0)
  assert.equal(result.apiDocFiles, undefined)
  assert.equal('requestSequence' in result.report, false)
})
