'use strict'
/**
 * testbed 分片测试共享 helper（提速方案 P1）。
 * 放 test-support/ 而不是 test/：node --test 会把 test/ 下所有 js 当测试文件执行。
 * 内容从原 testbed.test.cjs 原样搬出，行为零变化。
 * 浏览器池（提速方案 P2）：env 必须在 require adapter 前设置（模块加载时读）；
 * 收尾 after 钩子统一关池——池化浏览器的管道会吊住事件循环，不显式回收分片 worker 退不出。
 */
process.env.SMOKE_RUNNER_TESTBED_POOL = '1'
const { after } = require('node:test')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { runFlow } = require('../dist/src/engine.cjs')

const testbedAdapter = require('../dist/src/testbed/adapter.cjs')

after(() => {
  if (typeof testbedAdapter.disposeTestbedBrowserPool === 'function') testbedAdapter.disposeTestbedBrowserPool()
})

const FLOWS_DIR = path.join(__dirname, '..', 'dist', 'src', 'testbed', 'flows')

function flowNames() {
  return fs.readdirSync(FLOWS_DIR).filter((file) => file.endsWith('.json')).map((file) => file.slice(0, -5)).sort()
}

function loadFlow(name) {
  return JSON.parse(fs.readFileSync(path.join(FLOWS_DIR, name + '.json'), 'utf8'))
}

function readEvents(livePath) {
  return fs.readFileSync(livePath, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))
}

async function runTestbed(t, flowName, options = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-testbed-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const flow = loadFlow(flowName)
  const result = await runFlow(flow, {
    adapter: testbedAdapter,
    cwd: tmp,
    outDir: path.join(tmp, 'smoke-out'),
    stream: null,
    heartbeatMs: 0,
    retryDelayMs: 5,
    ...options,
  })
  return {
    tmp,
    flow,
    report: result.report,
    exitCode: result.exitCode,
    reportPath: result.reportPath,
    livePath: result.livePath,
    events: readEvents(result.livePath),
  }
}

module.exports = { FLOWS_DIR, testbedAdapter, flowNames, loadFlow, readEvents, runTestbed }

