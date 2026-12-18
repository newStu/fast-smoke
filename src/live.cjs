'use strict'
/**
 * live 控制通道（P2b，方案「运行模式 · live」「通讯协议②」）：
 * - 同进程本机回环 HTTP，只绑 127.0.0.1；Host 头校验（拒非本机 Host，防 DNS rebinding）；
 *   随机 token 走自定义请求头 `x-smoke-token`（不进 URL query，浏览器跨源会被 CORS preflight 拦）。
 * - 指令：state / op / pause / resume / stop；每条同步回 JSON 并镜像进事件流（type:'control'）。
 * - op 进队列在步骤边界执行（不与正在执行的步骤并发）；paused / stalled 时立即消化。
 * - state / stop 随时生效；pause / resume 在步骤边界生效。
 * - 控制服务与引擎同进程同生死，close() 关服务并拒绝未消化队列。
 */

const crypto = require('node:crypto')
const http = require('node:http')
const path = require('node:path')
const C = require('./constants.cjs')
const { validateSingleOp } = require('./flowSchema.cjs')
const { stripAnsi } = require('./errors.cjs')

const COMMANDS = new Set(['state', 'op', 'pause', 'resume', 'stop'])
const TOKEN_HEADER = 'x-smoke-token'

function sendJson(res, status, body) {
  try {
    const payload = JSON.stringify(body)
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Length': Buffer.byteLength(payload),
    })
    res.end(payload)
  } catch (_err) { /* 连接已断 */ }
}

function isLocalHost(hostHeader) {
  if (typeof hostHeader !== 'string' || !hostHeader.trim()) return false
  const host = hostHeader.trim().toLowerCase()
  const match = /^(\[[^\]]+\]|[^:]+)(?::\d+)?$/.exec(host)
  if (!match) return false
  const name = match[1]
  return name === '127.0.0.1' || name === 'localhost' || name === '[::1]'
}

function listenOnPort(server, port) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      server.removeListener('listening', onListening)
      reject(err)
    }
    const onListening = () => {
      server.removeListener('error', onError)
      resolve()
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(port, '127.0.0.1')
  })
}

async function listenWithPortScan(server, requestedPort) {
  if (requestedPort !== undefined && requestedPort !== null) {
    const port = Number(requestedPort)
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('controlPort 必须是 0–65535 的整数')
    await listenOnPort(server, port)
    return
  }
  const start = C.DEFAULT_CONTROL_PORT_START
  for (let i = 0; i < C.CONTROL_PORT_RANGE; i += 1) {
    try {
      await listenOnPort(server, start + i)
      return
    } catch (err) {
      if (err && err.code === 'EADDRINUSE') continue
      throw err
    }
  }
  throw new Error('找不到可用的 live 控制端口（' + start + '–' + (start + C.CONTROL_PORT_RANGE - 1) + '）')
}

function toRelPosix(cwd, absPath) {
  const rel = path.relative(cwd, absPath) || path.basename(absPath)
  return rel.split(path.sep).join('/')
}

/**
 * 创建并启动 live 控制器（异步解析监听端口）。
 * @param {{ flowName, flow, mode, writer, requestedPort?, cwd }} args
 */
async function createLiveController({ flowName, flow, mode, writer, requestedPort, cwd }) {
  const token = crypto.randomBytes(24).toString('hex')
  let executor = null
  let ctx = null
  let vars = null
  let runOp = null
  let paused = false
  let stalled = false
  let aborted = false
  let stepRunning = false
  let rearmFlag = false
  let stateShotSeq = 0
  let commandSeq = 0
  let closeRequested = false
  let draining = null
  const queue = []
  const waiters = []
  const progress = {
    stepIndex: null,
    totalSteps: null,
    op: null,
    phase: null,
    startedAt: null,
  }

  const writerEmit = (payload) => {
    if (writer) writer.emit(payload)
  }

  function wakeWaiters() {
    const list = waiters.splice(0)
    for (const fn of list) {
      try { fn() } catch (_err) { /* ignore */ }
    }
  }

  function tokenMatches(provided) {
    if (typeof provided !== 'string' || !provided) return false
    const a = Buffer.from(provided)
    const b = Buffer.from(token)
    return a.length === b.length && crypto.timingSafeEqual(a, b)
  }

  async function buildState() {
    // 元信息在开始时快照，避免 diagnostics 跨导航期间 progress 已推进（currentStep 读到下一步
    // 而 snapshot 是导航期抛 Execution context destroyed 后的空快照，造成 state 自相矛盾）。
    const meta = {
      createdStep: progress.stepIndex,
      totalSteps: progress.totalSteps,
      op: progress.op,
      phase: progress.phase,
      paused,
      stalled,
      aborted,
      stepRunning,
      pendingOps: queue.length,
    }
    let snapshot = {
      step: meta.createdStep,
      url: null,
      readyState: null,
      requestsTail: [],
      inFlight: false,
      visibleCount: 0,
      visibleSummary: [],
      consoleErrors: [],
      screenshot: null,
    }
    if (executor) {
      try {
        const diag = await executor.diagnostics()
        snapshot = {
          step: meta.createdStep,
          url: diag.url === undefined ? null : diag.url,
          readyState: diag.readyState === undefined ? null : diag.readyState,
          requestsTail: diag.requestsTail || [],
          inFlight: !!diag.inFlight,
          visibleCount: diag.visibleCount === undefined ? 0 : diag.visibleCount,
          visibleSummary: diag.visibleSummary || [],
          consoleErrors: diag.consoleErrors || [],
          screenshot: null,
        }
        if (ctx) {
          try {
            const abs = path.join(ctx.flowOutDir, 'state-' + (++stateShotSeq) + '.png')
            await executor.screenshotTo(abs, { fullPage: false })
            const rel = toRelPosix(cwd || process.cwd(), abs)
            if (Array.isArray(ctx.screenshots)) ctx.screenshots.push(rel)
            snapshot.screenshot = rel
          } catch (_shotErr) { /* 截图失败不影响 state */ }
        }
      } catch (err) {
        snapshot.error = stripAnsi(err && err.message ? err.message : String(err))
      }
    }
    return {
      ...snapshot,
      flow: flowName,
      mode,
      paused: meta.paused,
      stalled: meta.stalled,
      aborted: meta.aborted,
      stepRunning: meta.stepRunning,
      pendingOps: meta.pendingOps,
      currentStep: meta.createdStep,
      totalSteps: meta.totalSteps,
      currentOp: meta.op,
      phase: meta.phase,
    }
  }

  async function executeEntry(entry) {
    const startedAt = Date.now()
    if (!executor || typeof runOp !== 'function') {
      entry.resolve({ ok: false, error: 'runner 环境尚未就绪', reason: 'not-ready', detail: 'runner 环境尚未就绪', ms: 0 })
      return
    }
    try {
      const detail = await runOp(entry.op)
      const text = detail === undefined || detail === null ? '' : String(detail)
      entry.resolve({ ok: true, detail: text, ms: Date.now() - startedAt })
    } catch (err) {
      const message = stripAnsi(err && err.message ? err.message : String(err))
      entry.resolve({
        ok: false,
        error: message,
        reason: err && err.kind ? err.kind : 'page-error',
        detail: message,
        ms: Date.now() - startedAt,
      })
    }
  }

  function canDrain() {
    return !!executor && (paused || stalled || !stepRunning)
  }

  function scheduleDrain() {
    if (draining) return draining
    // 先让出微任务再跑循环：避免异步 IIFE 在 draining 赋值前同步跑完 finally 把 draining 置 null 后
    // 又被外层赋值回一个已 resolve 的 promise（会让后续 op 永远排在「假 draining」后面）。
    draining = Promise.resolve().then(async () => {
      try {
        while (queue.length && canDrain()) {
          const entry = queue.shift()
          await executeEntry(entry)
        }
      } finally {
        draining = null
        if (queue.length && canDrain()) scheduleDrain()
      }
    })
    return draining
  }

  function waitWhilePaused() {
    if (!paused || aborted) return Promise.resolve()
    return new Promise((resolve) => waiters.push(resolve))
  }

  async function waitBoundary() {
    for (;;) {
      if (aborted) return false
      if (queue.length) {
        await scheduleDrain()
        continue
      }
      if (!paused) return true
      await waitWhilePaused()
    }
  }

  async function handleCommand(payload) {
    const command = payload && payload.command
    if (typeof command !== 'string' || !COMMANDS.has(command)) {
      return { ok: false, command: command === undefined ? null : String(command), error: '未知指令（支持 state / op / pause / resume / stop）' }
    }
    if (command === 'state') {
      const state = await buildState()
      return { ok: true, command, state }
    }
    if (command === 'pause') {
      paused = true
      return { ok: true, command, paused: true, stalled }
    }
    if (command === 'resume') {
      paused = false
      stalled = false
      rearmFlag = true
      wakeWaiters()
      return { ok: true, command, paused: false, stalled: false }
    }
    if (command === 'stop') {
      aborted = true
      paused = false
      stalled = false
      wakeWaiters()
      return { ok: true, command, stopping: true }
    }
    // op：校验 → 入队 → 边界 / suspended 时消化
    const validation = validateSingleOp(payload.op)
    if (!validation.ok) {
      const messages = validation.errors.map((e) => (e.path ? e.path + ': ' : '') + e.message).join('; ')
      return { ok: false, command, error: 'op 校验失败: ' + messages }
    }
    if (closeRequested) return { ok: false, command, error: 'runner 正在关闭' }
    const op = payload.op
    const promise = new Promise((resolve) => {
      queue.push({ op, resolve })
    })
    if (canDrain()) scheduleDrain()
    const result = await promise
    return { ...result, command, op: op.op }
  }

  const server = http.createServer((req, res) => {
    void (async () => {
      try {
        if (!isLocalHost(req.headers.host)) {
          sendJson(res, 403, { ok: false, error: 'forbidden host' })
          return
        }
        const pathname = String(req.url || '').split('?')[0]
        if (req.method !== 'POST' || pathname !== '/command') {
          sendJson(res, 404, { ok: false, error: 'not found（仅 POST /command）' })
          return
        }
        if (!tokenMatches(req.headers[TOKEN_HEADER])) {
          sendJson(res, 401, { ok: false, error: 'unauthorized' })
          return
        }
        const chunks = []
        let size = 0
        let tooLarge = false
        await new Promise((resolve) => {
          req.on('data', (chunk) => {
            size += chunk.length
            if (size > C.CONTROL_MAX_BODY_BYTES) {
              tooLarge = true
              return
            }
            chunks.push(chunk)
          })
          req.on('end', resolve)
          req.on('error', resolve)
        })
        if (tooLarge) {
          sendJson(res, 413, { ok: false, error: 'payload too large' })
          return
        }
        let payload
        try {
          payload = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
        } catch (_err) {
          sendJson(res, 400, { ok: false, error: 'invalid json' })
          return
        }
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
          sendJson(res, 400, { ok: false, error: 'body 必须是 JSON 对象' })
          return
        }
        const id = ++commandSeq
        const result = await handleCommand(payload)
        writerEmit({ type: 'control', id, command: result.command, ok: !!result.ok, result })
        sendJson(res, 200, result)
      } catch (err) {
        sendJson(res, 500, { ok: false, error: stripAnsi(err && err.message ? err.message : String(err)) })
      }
    })()
  })

  await listenWithPortScan(server, requestedPort)
  const address = server.address()
  const port = address && typeof address === 'object' ? address.port : null

  return {
    port,
    token,
    url: 'http://127.0.0.1:' + port,
    host: '127.0.0.1',
    tokenHeader: TOKEN_HEADER,
    get paused() { return paused },
    get stalled() { return stalled },
    get aborted() { return aborted },
    attach({ executor: exec, ctx: runCtx, vars: runVars, runOp: opRunner }) {
      executor = exec
      ctx = runCtx
      vars = runVars
      runOp = opRunner
    },
    setStepRunning(value) { stepRunning = !!value },
    setProgress(patch) { Object.assign(progress, patch || {}) },
    consumeRearm() {
      const value = rearmFlag
      rearmFlag = false
      return value
    },
    noteStall() {
      paused = true
      stalled = true
      scheduleDrain()
    },
    pauseForFailure() { paused = true },
    waitWhilePaused,
    waitBoundary,
    async close() {
      if (closeRequested) return
      closeRequested = true
      paused = false
      stalled = false
      aborted = true
      wakeWaiters()
      while (queue.length) {
        const entry = queue.shift()
        entry.resolve({ ok: false, error: 'runner 已关闭', reason: 'not-ready', detail: 'runner 已关闭', ms: 0 })
      }
      await new Promise((resolve) => {
        try {
          server.close(() => resolve())
        } catch (_err) {
          resolve()
        }
        if (typeof server.closeAllConnections === 'function') {
          try { server.closeAllConnections() } catch (_err) { /* ignore */ }
        }
      })
    },
  }
}

module.exports = {
  TOKEN_HEADER,
  COMMANDS,
  isLocalHost,
  createLiveController,
}
