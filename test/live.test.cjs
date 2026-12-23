'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
// 通过 harness 开 testbed 浏览器池（跨用例复用浏览器 + after dispose），只换执行载体
require('../test-support/cliHarness.cjs')
const { runFlow } = require('../dist/src/engine.cjs')
const testbedAdapter = require('../dist/src/testbed/adapter.cjs')

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function controlRequest(control, body, opts = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? '' : JSON.stringify(body)
    const headers = { 'Content-Type': 'application/json' }
    if (opts.token !== null) headers['x-smoke-token'] = opts.token === undefined ? control.token : opts.token
    if (opts.host) headers.Host = opts.host
    const req = http.request({
      host: '127.0.0.1',
      port: control.port,
      path: opts.path || '/command',
      method: opts.method || 'POST',
      headers,
    }, (res) => {
      let raw = ''
      res.on('data', (chunk) => { raw += chunk })
      res.on('end', () => {
        let json = null
        try { json = JSON.parse(raw) } catch (_err) { json = null }
        resolve({ status: res.statusCode, json, raw })
      })
    })
    req.on('error', reject)
    if (payload) req.write(payload)
    req.end()
  })
}

function readEvents(livePath) {
  return fs.readFileSync(livePath, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))
}

async function startLive(t, flow) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-live-'))
  let control = null
  let resolveControl
  let rejectControl
  const controlReady = new Promise((resolve, reject) => {
    resolveControl = resolve
    rejectControl = reject
  })
  const runPromise = runFlow(flow, {
    adapter: testbedAdapter,
    cwd: tmp,
    outDir: path.join(tmp, 'smoke-out'),
    stream: null,
    heartbeatMs: 0,
    retryDelayMs: 5,
    mode: 'live',
    controlPort: 0,
    onControlReady: (info) => {
      control = info
      resolveControl(info)
    },
  }).catch((err) => { rejectControl(err); throw err })
  t.after(async () => {
    try { await runPromise } catch (_err) { /* ignore */ }
    fs.rmSync(tmp, { recursive: true, force: true })
  })
  const info = await controlReady
  const send = (body, opts) => controlRequest(info, body, opts)
  return { tmp, control: info, runPromise, send }
}

// 2026-12-22：默认 6s 在 GitHub Windows runner 上偶发不够——Edge 冷启动有时 >6s，
// 首个 waitState 还没等到流程开跑就超时（CI #2 live-state-op 实测）。放宽到 20s。
async function waitState(send, predicate, timeout = 20000) {
  const deadline = Date.now() + timeout
  let last = null
  while (Date.now() < deadline) {
    const res = await send({ command: 'state' })
    last = res.json
    if (res.status === 200 && res.json && res.json.ok && predicate(res.json.state || {})) return res.json.state
    await sleep(40)
  }
  throw new Error('等待 state 条件超时: ' + JSON.stringify(last))
}

function makeFlow(name, steps, overrides = {}) {
  return { kind: 'smoke-flow', version: 1, name, target: 'testbed', steps, ...overrides }
}

test('live：state 随时取全量现场 + op 进队边界执行（不并发）+ transcript 镜像事件流', async (t) => {
  const flow = makeFlow('live-state-op', [
    { op: 'goto', path: '/fixture.html' },
    { op: 'sleep', ms: 1800 },
    { op: 'assert', target: '#title', text: 'Testbed Fixture' },
    { op: 'log', message: 'live-all-done' },
  ])
  const { tmp, send, runPromise } = await startLive(t, flow)
  const state = await waitState(send, (s) => s.currentStep === 1 && s.currentOp === 'sleep' && s.stepRunning === true)
  assert.equal(state.paused, false)
  assert.ok(String(state.url).endsWith('/fixture.html'))
  assert.equal(state.readyState, 'complete')
  assert.ok(Array.isArray(state.visibleSummary) && state.visibleSummary.length > 0)
  assert.ok(Array.isArray(state.consoleErrors))
  assert.ok(state.screenshot && state.screenshot.startsWith('smoke-out/live-state-op/state-'))
  assert.ok(fs.existsSync(path.join(tmp, state.screenshot)), 'state 截图应落盘')
  assert.equal(state.totalSteps, 4)

  // sleep 进行中插 op：必须排队到边界，响应时间应覆盖剩余 sleep（不并发抢跑）
  const opStarted = Date.now()
  const opRes = await send({ command: 'op', op: { op: 'evaluate', js: '() => document.title' } })
  const opElapsed = Date.now() - opStarted
  assert.equal(opRes.status, 200)
  assert.equal(opRes.json.ok, true, JSON.stringify(opRes.json))
  assert.match(opRes.json.detail, /Testbed Fixture/)
  assert.ok(opElapsed >= 250, 'op 应等当前 sleep 结束后在边界执行，实际耗时 ' + opElapsed)

  const result = await runPromise
  assert.equal(result.exitCode, 0, JSON.stringify(result.report.steps))
  assert.equal(result.report.mode, 'live')
  assert.equal(result.report.pass, true)
  assert.ok(result.control && result.control.port > 0 && typeof result.control.token === 'string')
  const events = readEvents(result.livePath)
  const controls = events.filter((e) => e.type === 'control')
  assert.ok(controls.length >= 3, 'control 事件应有 state 与 op: ' + controls.length)
  assert.ok(controls.every((e) => e.kind === 'smoke-event' && typeof e.id === 'number' && typeof e.command === 'string' && typeof e.ok === 'boolean' && e.result))
  const opEvents = controls.filter((e) => e.command === 'op')
  assert.equal(opEvents.length, 1)
  assert.equal(typeof opEvents[0].id, 'number')
  assert.equal(opEvents[0].result.ok, true)
  assert.match(opEvents[0].result.detail, /Testbed Fixture/)
  // 控制事件带递增 id（transcript 可回放）
  const ids = controls.map((e) => e.id)
  assert.deepEqual(ids, ids.slice().sort((a, b) => a - b))
  assert.equal(new Set(ids).size, ids.length)
})

test('live：pause 在步骤边界生效，暂停期间 op 立即消化，resume 继续完成', async (t) => {
  const flow = makeFlow('live-pause', [
    { op: 'goto', path: '/fixture.html' },
    { op: 'sleep', ms: 1200 },
    { op: 'log', message: 'after-pause' },
    { op: 'sleep', ms: 150 },
  ])
  const { send, runPromise } = await startLive(t, flow)
  await waitState(send, (s) => s.currentStep === 1 && s.currentOp === 'sleep')
  const pauseRes = await send({ command: 'pause' })
  assert.equal(pauseRes.json.ok, true)
  // 等第一步 sleep 结束进入边界暂停
  const pausedState = await waitState(send, (s) => s.paused === true && s.stepRunning === false)
  assert.equal(pausedState.stalled, false)
  // 暂停中 op 立即消化
  const opStart = Date.now()
  const opRes = await send({ command: 'op', op: { op: 'evaluate', js: '() => 40 + 2' } })
  assert.equal(opRes.json.ok, true)
  assert.match(opRes.json.detail, /42/)
  assert.ok(Date.now() - opStart < 500, '暂停中 op 应立即执行')
  await sleep(150)
  // 此时第 2 步（log）仍不应开始
  const midState = await send({ command: 'state' })
  assert.equal(midState.json.state.paused, true)
  assert.equal(midState.json.state.currentStep, 1)
  const resumeRes = await send({ command: 'resume' })
  assert.equal(resumeRes.json.ok, true)
  const result = await runPromise
  assert.equal(result.exitCode, 0, JSON.stringify(result.report.steps))
  assert.equal(result.report.pass, true)
  const events = readEvents(result.livePath)
  const starts = events.filter((e) => e.type === 'step-start').map((e) => e.stepIndex)
  assert.deepEqual(starts, [0, 1, 2, 3])
  assert.ok(events.filter((e) => e.type === 'control').some((e) => e.command === 'pause'))
  assert.ok(events.filter((e) => e.type === 'control').some((e) => e.command === 'resume'))
})

test('live：stop 随时生效 → 当前步收尾后落报告退出（stopped:true，后续步不跑）', async (t) => {
  const flow = makeFlow('live-stop', [
    { op: 'goto', path: '/fixture.html' },
    { op: 'sleep', ms: 1500 },
    { op: 'log', message: 'never-runs' },
  ])
  const { send, runPromise } = await startLive(t, flow)
  await waitState(send, (s) => s.currentStep === 1 && s.currentOp === 'sleep')
  const stopStart = Date.now()
  const stopRes = await send({ command: 'stop' })
  assert.equal(stopRes.status, 200)
  assert.equal(stopRes.json.ok, true)
  assert.equal(stopRes.json.stopping, true)
  assert.ok(Date.now() - stopStart < 300, 'stop 应立即响应')
  const result = await runPromise
  assert.equal(result.exitCode, 1)
  assert.equal(result.report.pass, false)
  assert.equal(result.report.stopped, true)
  assert.equal(result.report.failedStep, null)
  assert.deepEqual(result.report.steps.map((s) => s.op), ['goto', 'sleep'])
  const events = readEvents(result.livePath)
  const done = events.find((e) => e.type === 'done')
  assert.equal(done.stopped, true)
  assert.equal(events.filter((e) => e.type === 'step-start').some((e) => e.op === 'log'), false)
})

test('live：stalled 就地暂停等指令，stalled 期间 op 立即执行；resume 后流程继续', async (t) => {
  const flow = makeFlow('live-stalled', [
    { op: 'goto', path: '/fixture.html?quiet=1' },
    // 原 800ms：并发负载下 stall 检测往返被拖过 sleep 窗口就漏记 stalled（V1 stalled-batch 同款墙钟 flake）
    { op: 'sleep', ms: 2000 },
    { op: 'assert', target: '#title', text: 'Testbed Fixture' },
  ], { stallAfter: 200 })
  const { send, runPromise } = await startLive(t, flow)
  await waitState(send, (s) => s.currentStep === 1 && s.currentOp === 'sleep')
  const stalledState = await waitState(send, (s) => s.stalled === true && s.paused === true, 8000)
  assert.equal(stalledState.currentStep, 1)
  const opStart = Date.now()
  const opRes = await send({ command: 'op', op: { op: 'evaluate', js: '() => document.querySelectorAll("button").length' } })
  const opElapsed = Date.now() - opStart
  assert.equal(opRes.json.ok, true, JSON.stringify(opRes.json))
  assert.ok(opElapsed < 500, 'stalled 暂停时 op 应立即消化，实际 ' + opElapsed)
  // 等 sleep 步自然结束（仍保持 paused/stalled 在边界等指令），再 resume，避免未到阈值二次 stalled
  await waitState(send, (s) => s.stalled === true && s.paused === true && s.stepRunning === false, 8000)
  const resumeRes = await send({ command: 'resume' })
  assert.equal(resumeRes.json.ok, true)
  const result = await runPromise
  assert.equal(result.exitCode, 0, JSON.stringify(result.report.steps))
  assert.equal(result.report.pass, true)
  assert.ok(Array.isArray(result.report.stalled) && result.report.stalled.length >= 1)
  assert.equal(result.report.stalled[0].stepIndex, 1)
  const events = readEvents(result.livePath)
  const stalledEvent = events.find((e) => e.type === 'stalled')
  assert.ok(stalledEvent)
  assert.equal(stalledEvent.stepIndex, 1)
  assert.equal(stalledEvent.op, 'sleep')
  assert.ok(stalledEvent.snapshot && typeof stalledEvent.snapshot.url === 'string')
})

test('live：step-fail 默认暂停等指令（不立刻收尾），resume 后按 stopOnFailure 结束', async (t) => {
  const flow = makeFlow('live-fail-pause', [
    { op: 'goto', path: '/fixture.html' },
    { op: 'assert', target: '#title', text: '不匹配文本' },
    { op: 'log', message: 'after-failure' },
  ])
  const { send, runPromise } = await startLive(t, flow)
  const paused = await waitState(send, (s) => s.paused === true && s.stepRunning === false && s.currentStep === 1, 5000)
  assert.equal(paused.currentOp, 'assert')
  const opRes = await send({ command: 'op', op: { op: 'evaluate', js: '() => location.hash' } })
  assert.equal(opRes.json.ok, true)
  const resumeRes = await send({ command: 'resume' })
  assert.equal(resumeRes.json.ok, true)
  const result = await runPromise
  assert.equal(result.exitCode, 1)
  assert.equal(result.report.failedStep, 1)
  assert.equal(result.report.steps[1].reason, 'assert-mismatch')
  assert.equal(result.report.steps.some((s) => s.op === 'log'), false)
  const events = readEvents(result.livePath)
  assert.ok(events.some((e) => e.type === 'step-fail' && e.stepIndex === 1))
})

test('live 控制通道安全：仅本机 Host + 自定义头 token；token 进 query 无效；GET / 非法', async (t) => {
  const flow = makeFlow('live-security', [
    { op: 'goto', path: '/fixture.html?quiet=1' },
    { op: 'sleep', ms: 1500 },
  ])
  const { control, send, runPromise } = await startLive(t, flow)
  await waitState(send, (s) => s.currentStep === 1 && s.currentOp === 'sleep')

  const noToken = await send({ command: 'state' }, { token: null })
  assert.equal(noToken.status, 401)
  assert.equal(noToken.json.ok, false)
  const badToken = await send({ command: 'state' }, { token: 'wrong-token' })
  assert.equal(badToken.status, 401)
  // token 进 query 不生效（必须自定义头）
  const queryToken = await send(undefined, { token: null, path: '/command?token=' + encodeURIComponent(control.token), method: 'POST' })
  assert.equal(queryToken.status, 401)
  // 非本机 Host 拒绝（即使 token 正确）
  const evilHost = await send({ command: 'state' }, { host: 'evil.example:' + control.port })
  assert.equal(evilHost.status, 403)
  const evilHost2 = await send({ command: 'state' }, { host: '127.0.0.1.evil.example' })
  assert.equal(evilHost2.status, 403)
  // 正常命令仍可用
  const ok = await send({ command: 'state' })
  assert.equal(ok.status, 200)
  assert.equal(ok.json.ok, true)
  const stopRes = await send({ command: 'stop' })
  assert.equal(stopRes.json.ok, true)
  const result = await runPromise
  assert.equal(result.report.stopped, true)
  // 报告与事件流不泄露 token
  const reportText = fs.readFileSync(result.reportPath, 'utf8')
  assert.equal(reportText.includes(control.token), false)
  const eventsText = fs.readFileSync(result.livePath, 'utf8')
  assert.equal(eventsText.includes(control.token), false)
})
