'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { runFlow } = require('../dist/src/engine.cjs')
const { defineAdapter, EXECUTOR_METHODS } = require('../dist/src/executor.cjs')

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-engine-close-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function makeExecutor(overrides = {}) {
  const executor = {}
  for (const name of EXECUTOR_METHODS) {
    executor[name] = async () => ''
  }
  executor.getNetworkSummary = () => ({ total: 0, requests: [] })
  executor.getConsoleErrors = () => []
  executor.getNetworkState = async () => ({ inFlight: 0, lastCompletedAt: null, lastActivityAt: null })
  executor.screenshotTo = async () => true
  executor.dispose = () => {}
  return Object.assign(executor, overrides)
}

function flowFor(name, target = 'fake') {
  return {
    kind: 'smoke-flow',
    version: 1,
    name,
    target,
    steps: [{ op: 'log', message: 'ok' }],
  }
}

/** H2（2026-12-21）：adapter.close() 卡住时引擎按 closeTimeoutMs 收尾并告警，不把 run 卡死。 */
test('engine close 语义：adapter.close 挂起 → 超时跳过并告警，run 正常完成', async (t) => {
  const cwd = tempDir(t)
  const adapter = defineAdapter({
    name: 'fake',
    launch: async () => ({ page: {}, close: () => new Promise(() => {}) }),
  })
  const warnings = []
  const origWrite = process.stderr.write
  process.stderr.write = (chunk, ...rest) => { warnings.push(String(chunk)); return origWrite.call(process.stderr, chunk, ...rest) }
  try {
    const started = Date.now()
    const result = await runFlow(flowFor('close-hang'), {
      adapter,
      cwd,
      outDir: path.join(cwd, 'smoke-out'),
      stream: null,
      heartbeatMs: 0,
      closeTimeoutMs: 80,
      executorFactory: () => makeExecutor(),
    })
    const elapsed = Date.now() - started
    assert.equal(result.exitCode, 0, JSON.stringify(result.report.steps))
    assert.equal(result.report.pass, true)
    assert.ok(elapsed < 5000, 'close 超时不应拖死 run，实际 ' + elapsed + 'ms')
    assert.ok(warnings.some((line) => line.includes('adapter close 超过 80ms 未完成')), '应输出 close 超时告警: ' + warnings.join(''))
  } finally {
    process.stderr.write = origWrite
  }
})

test('engine close 语义：adapter.close 抛错 → 告警但不改变运行结论', async (t) => {
  const cwd = tempDir(t)
  const adapter = defineAdapter({
    name: 'fake',
    launch: async () => ({ page: {}, close: async () => { throw new Error('close boom') } }),
  })
  const warnings = []
  const origWrite = process.stderr.write
  process.stderr.write = (chunk, ...rest) => { warnings.push(String(chunk)); return origWrite.call(process.stderr, chunk, ...rest) }
  try {
    const result = await runFlow(flowFor('close-throw'), {
      adapter,
      cwd,
      outDir: path.join(cwd, 'smoke-out'),
      stream: null,
      heartbeatMs: 0,
      executorFactory: () => makeExecutor(),
    })
    assert.equal(result.exitCode, 0)
    assert.equal(result.report.pass, true)
    assert.ok(warnings.some((line) => line.includes('adapter close 失败') && line.includes('close boom')), warnings.join(''))
  } finally {
    process.stderr.write = origWrite
  }
})

/** H4（2026-12-21）：步骤结束后等网络事件落定再出网络摘要。 */
test('network settle：有 in-flight 请求时等它落定再摘要；有上限不卡死', async (t) => {
  const cwd = tempDir(t)
  let stateCalls = 0
  const adapter = defineAdapter({ name: 'fake', launch: async () => ({ page: {}, close: async () => {} }) })
  const executor = makeExecutor({
    getNetworkState: async () => ({ inFlight: stateCalls++ < 3 ? 1 : 0, lastCompletedAt: null, lastActivityAt: null }),
    getNetworkSummary: () => ({ total: stateCalls >= 4 ? 1 : 0, requests: [] }),
  })
  const result = await runFlow(flowFor('settle-ok'), {
    adapter,
    cwd,
    outDir: path.join(cwd, 'smoke-out'),
    stream: null,
    heartbeatMs: 0,
    executorFactory: () => executor,
  })
  assert.equal(result.exitCode, 0)
  assert.equal(result.report.network.total, 1, '应等到 inFlight=0 后再取网络摘要')
})

test('network settle：长连接（inFlight 恒 >0）按上限超时后照常出报告', async (t) => {
  const cwd = tempDir(t)
  let summaryCalls = 0
  const adapter = defineAdapter({ name: 'fake', launch: async () => ({ page: {}, close: async () => {} }) })
  const executor = makeExecutor({
    getNetworkState: async () => ({ inFlight: 2, lastCompletedAt: null, lastActivityAt: null }),
    getNetworkSummary: () => { summaryCalls += 1; return { total: 2, requests: [] } },
  })
  const started = Date.now()
  const result = await runFlow(flowFor('settle-timeout'), {
    adapter,
    cwd,
    outDir: path.join(cwd, 'smoke-out'),
    stream: null,
    heartbeatMs: 0,
    networkSettleTimeoutMs: 80,
    executorFactory: () => executor,
  })
  const elapsed = Date.now() - started
  assert.equal(result.exitCode, 0)
  assert.equal(result.report.pass, true)
  assert.equal(summaryCalls, 1)
  assert.ok(elapsed >= 60, '应等待上限时间，实际 ' + elapsed + 'ms')
  assert.ok(elapsed < 5000)
})
