'use strict'
/**
 * 流程解释器（协议层核心）：
 * - 逐 op 分发 → executor 抽象面（见 executor.cjs；Playwright 实现见 executors/playwright.cjs）
 * - 事件流：stdout + `smoke-out/<name>.live.jsonl` JSONL；
 *   步骤事件带 { stepIndex, totalSteps, op }（另带 phase / target），环境事件不带；
 *   每步开始 → step-start，长等待每 heartbeatMs 发 step-waiting，结束 step-ok / step-fail，末了 done。
 * - 错误：归一为 SmokeError；page-error 重试 1 次（间隔 retryDelayMs），其余不自救；
 *   失败时截 `fail-step<N>.png` 并附诊断包 snapshot（URL / readyState / 请求尾部 / in-flight /
 *   可见元素摘要 / console 错误 / 截图路径）；flow 结束无论成败截 `final.png`。
 * - setup 失败直接判环境问题（env: true，退出码 2），不算断言失败。
 * - batch（默认）/ dry-run（只找不点 + 0 matches 三分判据）/ live（控制通道 + stall 暂停）。
 * - trace（flow.trace 或 --trace）产 `smoke-out/<name>/trace.zip`。
 * - video（--video）→ 适配器录制过程，收尾归位 `smoke-out/<name>/video.webm`（Electron 适配器不支持，报告 video 为 null）。
 * - stepInterval / --step-interval：每步结束后停留 N ms 再走下一步（录屏保证细节可见；默认 0）。
 * - 报告落 `smoke-out/<name>.json`；事件流落 `smoke-out/<name>.live.jsonl`。
 */

const fs = require('node:fs')
const path = require('node:path')
const C = require('./constants.cjs')
const { validateFlow } = require('./flowSchema.cjs')
const { assertExecutorShape } = require('./executor.cjs')
const { FlowValidationError, SmokeError, classifyPlaywrightError, stripAnsi } = require('./errors.cjs')
const { interpolateStep } = require('./lib/vars.cjs')
const { classifyZeroMatches, describeFound, describePending, describeSuspect } = require('./lib/dryRun.cjs')
const { buildReport, exitCodeForReport, combineRepeatReports, writeReport } = require('./report.cjs')

const EVENT_KIND = 'smoke-event'
const EVENT_VERSION = 1

const DISPATCH_OPS = new Set(['click', 'move', 'input', 'key', 'selectOption', 'upload', 'scroll', 'evaluate', 'request', 'mock'])
const TARGET_DISPATCH_OPS = new Set(['click', 'move', 'input', 'selectOption', 'upload', 'scroll'])

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function toRelPosix(cwd, absPath) {
  const rel = path.relative(cwd, absPath) || path.basename(absPath)
  return rel.split(path.sep).join('/')
}

/**
 * 事件写入器：逐条同步 append 落盘（进程崩了已发生事件不丢），同时镜像到 stdout（可空）。
 * 每条事件必带 { kind: 'smoke-event', version: 1, flow, ts, type }。
 */
function createEventWriter({ flowName, livePath, stream, append = false, runIndex = 0, totalRuns = 1 }) {
  fs.mkdirSync(path.dirname(livePath), { recursive: true })
  const fd = fs.openSync(livePath, append ? 'a' : 'w')
  let closed = false
  return {
    emit(payload) {
      if (closed) return
      const event = { kind: EVENT_KIND, version: EVENT_VERSION, flow: flowName, ts: Date.now(), ...payload }
      if (totalRuns > 1 && event.run === undefined) event.run = runIndex
      const line = JSON.stringify(event) + '\n'
      try {
        fs.writeSync(fd, line)
      } catch (_err) { /* 落盘失败不拖垮执行 */ }
      if (stream) {
        try {
          stream.write(line)
        } catch (_err) { /* stdout 被关（EPIPE）不拖垮执行 */ }
      }
    },
    close() {
      if (closed) return
      closed = true
      try { fs.closeSync(fd) } catch (_err) {}
    },
  }
}

function normalizeStepError(err) {
  if (err instanceof SmokeError) return err
  return classifyPlaywrightError(err)
}

/** 逐 op 分发：engine 自带 sleep / log / screenshot，其余一律走 executor 抽象面。 */
async function dispatchOp(executor, op, ctx, vars) {
  switch (op.op) {
    case 'goto': return executor.goto(op, ctx)
    case 'click': return executor.click(op, ctx)
    case 'move': return executor.move(op, ctx)
    case 'input': return executor.input(op, ctx)
    case 'key': return executor.key(op, ctx)
    case 'selectOption': return executor.selectOption(op, ctx)
    case 'upload': return executor.upload(op, ctx)
    case 'scroll': return executor.scroll(op, ctx)
    case 'wait': return executor.wait(op, ctx)
    case 'waitGone': return executor.waitGone(op, ctx)
    case 'assert': return executor.assert(op, ctx)
    case 'evaluate': {
      const result = await executor.evaluate(op, ctx)
      if (result && typeof result === 'object' && !Array.isArray(result) && Object.prototype.hasOwnProperty.call(result, 'value')) {
        if (op.save) vars[op.save] = result.value
        return typeof result.detail === 'string' ? result.detail : ''
      }
      if (op.save) vars[op.save] = result
      return ''
    }
    case 'request': return executor.request(op, ctx)
    case 'mock': return executor.mock(op, ctx)
    case 'setViewport': return executor.setViewport(op, ctx)
    case 'sleep': {
      await delay(op.ms)
      return 'sleep ' + op.ms + 'ms'
    }
    case 'log': return String(op.message)
    case 'screenshot': {
      const abs = path.join(ctx.flowOutDir, op.name + '.png')
      await executor.screenshotTo(abs, { fullPage: false })
      const rel = toRelPosix(ctx.cwd, abs)
      if (Array.isArray(ctx.screenshots)) ctx.screenshots.push(rel)
      return 'screenshot ' + rel
    }
    default:
      throw new SmokeError('not-implemented', '未实现的 op: ' + op.op)
  }
}

/**
 * 步骤库自动变量（V2）：动作成功时自动写入 vars，后续步骤可直接 ${pageUrl} / ${lastFile}。
 * - goto / click 后：pageUrl = 当前页面 URL（executor 提供 currentUrl 时）
 * - upload 后：lastFile = 最后一个上传文件的 basename
 */
async function applyAutoVars(op, executor, vars) {
  try {
    if (op.op === 'upload' && Array.isArray(op.files) && op.files.length) {
      vars.lastFile = path.basename(String(op.files[op.files.length - 1]))
    }
    if ((op.op === 'goto' || op.op === 'click') && typeof executor.currentUrl === 'function') {
      const url = await executor.currentUrl()
      if (typeof url === 'string' && url) vars.pageUrl = url
    }
  } catch (_err) { /* 自动变量失败不影响步骤结果 */ }
}

/** 采集诊断包（失败 / stalled 共用）：截当前步截图 + executor.diagnostics()。 */
async function captureSnapshot(executor, ctx, index, shotName) {
  let shotRel = null
  try {
    const shotPath = path.join(ctx.flowOutDir, shotName)
    await executor.screenshotTo(shotPath, { fullPage: false })
    shotRel = toRelPosix(ctx.cwd, shotPath)
    if (Array.isArray(ctx.screenshots)) ctx.screenshots.push(shotRel)
  } catch (_shotErr) { /* 截图失败不掩盖主错误 */ }
  let diagnostics = {}
  try {
    diagnostics = await executor.diagnostics()
  } catch (diagErr) {
    diagnostics = { error: stripAnsi(diagErr && diagErr.message ? diagErr.message : String(diagErr)) }
  }
  return {
    step: index,
    url: diagnostics.url === undefined ? null : diagnostics.url,
    readyState: diagnostics.readyState === undefined ? null : diagnostics.readyState,
    requestsTail: diagnostics.requestsTail || [],
    inFlight: !!diagnostics.inFlight,
    visibleCount: diagnostics.visibleCount === undefined ? 0 : diagnostics.visibleCount,
    visibleSummary: diagnostics.visibleSummary || [],
    consoleErrors: diagnostics.consoleErrors || [],
    screenshot: shotRel,
  }
}

/**
 * 卡死检测（方案「卡死检测（主动求助）」）：
 * 步骤进行中超过 stallAfter 无进展（无新网络请求 + DOM 无变化）→ 发 stalled 事件并附全量 snapshot；
 * live 模式调 live.noteStall() 就地暂停，batch 只记录不打断。
 */
function createStallMonitor({ executor, ctx, writer, index, phase, totalSteps, opName, targetField, stallAfter, live, startedAt }) {
  if (!(stallAfter > 0)) {
    return { stop: async () => {}, records: () => [] }
  }
  let stopped = false
  let stallReported = false
  let lastProgressAt = Date.now()
  let lastUrl = null
  let lastMutations = null
  let lastNetActivity = null
  let tickPromise = null
  const records = []
  const pollMs = Math.max(C.STALL_POLL_MIN_MS, Math.min(C.STALL_POLL_MAX_MS, Math.floor(stallAfter / 3) || C.STALL_POLL_MIN_MS))

  const readProbe = async () => {
    if (typeof executor.progressProbe !== 'function') return null
    try { return await executor.progressProbe() } catch (_err) { return null }
  }
  const readNet = async () => {
    if (typeof executor.getNetworkState !== 'function') return null
    try { return await executor.getNetworkState() } catch (_err) { return null }
  }
  const baseline = (async () => {
    const probe = await readProbe()
    if (probe) { lastUrl = probe.url; lastMutations = probe.mutations }
    const net = await readNet()
    if (net) lastNetActivity = net.lastActivityAt
  })()

  const timer = setInterval(() => {
    if (stopped || tickPromise) return
    tickPromise = (async () => {
      try {
        await baseline.catch(() => {})
        if (stopped) return
        if (live && typeof live.consumeRearm === 'function' && live.consumeRearm()) {
          lastProgressAt = Date.now()
          stallReported = false
          const probe = await readProbe()
          if (probe) { lastUrl = probe.url; lastMutations = probe.mutations }
          const net = await readNet()
          if (net) lastNetActivity = net.lastActivityAt
          return
        }
        const now = Date.now()
        const probe = await readProbe()
        const net = await readNet()
        let progressed = false
        if (probe) {
          if (lastMutations === null) {
            lastUrl = probe.url
            lastMutations = probe.mutations
          } else if (probe.url !== lastUrl || probe.mutations !== lastMutations) {
            progressed = true
            lastUrl = probe.url
            lastMutations = probe.mutations
          }
        }
        if (net && net.lastActivityAt != null && net.lastActivityAt !== lastNetActivity) {
          progressed = true
          lastNetActivity = net.lastActivityAt
        }
        if (progressed) {
          lastProgressAt = now
          stallReported = false
        }
        if (stopped) return
        if (now - lastProgressAt >= stallAfter && !stallReported) {
          stallReported = true
          const snapshot = await captureSnapshot(executor, ctx, index, 'stall-step' + index + '.png')
          if (stopped) return
          const record = {
            stepIndex: index,
            op: opName,
            phase,
            atMs: now - startedAt,
            stallAfterMs: stallAfter,
            snapshot,
          }
          records.push(record)
          writer.emit({
            type: 'stalled',
            stepIndex: index,
            totalSteps,
            op: opName,
            phase,
            ...targetField,
            atMs: record.atMs,
            stallAfterMs: stallAfter,
            snapshot,
          })
          if (live && typeof live.noteStall === 'function') live.noteStall(record)
        }
      } finally {
        tickPromise = null
      }
    })()
  }, pollMs)
  if (typeof timer.unref === 'function') timer.unref()

  return {
    records: () => records,
    async stop() {
      stopped = true
      clearInterval(timer)
      if (tickPromise) {
        try { await tickPromise } catch (_err) { /* ignore */ }
      }
    },
  }
}

/** dry-run 下的派发类 op：只找目标 + 可见性判定，不派发事件 / 不触发业务动作。 */
async function dryRunDispatch({ executor, op, index, dryRunState, settledQuiet }) {
  const opName = op.op
  if (!TARGET_DISPATCH_OPS.has(opName) || typeof op.target !== 'string') {
    const suffix = opName === 'mock' ? '（不注册路由）' : '（无目标，未派发）'
    return { ok: true, detail: 'skipped (dry-run): ' + opName + suffix, dryRun: { classification: 'skipped' } }
  }
  const inspect = await executor.inspectTarget(op)
  const matched = inspect && inspect.matched !== undefined ? inspect.matched : (inspect && inspect.total) || 0
  const visible = inspect && inspect.visible !== undefined ? inspect.visible : 0
  if (matched > 0) {
    return {
      ok: true,
      detail: describeFound(opName, matched, visible),
      dryRun: { classification: 'found', matched, visible },
    }
  }
  const earlierZeroMatch = dryRunState.hadZeroMatchDispatch
  dryRunState.hadZeroMatchDispatch = true
  let net = { inFlight: 0, lastCompletedAt: null }
  try {
    if (typeof executor.getNetworkState === 'function') net = await executor.getNetworkState()
  } catch (_err) { /* 拿不到网络态按静默处理 */ }
  const classification = classifyZeroMatches({
    inFlight: net.inFlight || 0,
    lastCompletedAt: net.lastCompletedAt === undefined ? null : net.lastCompletedAt,
    settledQuiet,
    earlierZeroMatch,
    now: Date.now(),
  })
  if (classification === 'loading' || classification === 'cascade') {
    const detail = describePending(classification, opName, op.target)
    dryRunState.pending.push({ index, op: opName, target: op.target, classification, detail })
    return { ok: true, detail, dryRun: { classification: 'pending', reason: classification, matched: 0, visible: 0 } }
  }
  return {
    ok: false,
    detail: describeSuspect(opName, op.target),
    dryRun: { classification: 'suspect', matched: 0, visible: 0 },
  }
}

async function executeStep({
  executor,
  ctx,
  op,
  index,
  phase,
  totalSteps,
  writer,
  vars,
  heartbeatMs,
  retryDelayMs,
  mode,
  dryRunState,
  settledQuiet,
  stallAfter,
  live,
}) {
  const startedAt = Date.now()
  const opName = op.op
  const targetField = typeof op.target === 'string' ? { target: op.target } : {}
  writer.emit({ type: 'step-start', stepIndex: index, totalSteps, op: opName, phase, ...targetField })

  let heartbeat = null
  if (heartbeatMs > 0) {
    heartbeat = setInterval(() => {
      writer.emit({ type: 'step-waiting', stepIndex: index, totalSteps, op: opName, elapsedMs: Date.now() - startedAt })
    }, heartbeatMs)
    if (typeof heartbeat.unref === 'function') heartbeat.unref()
  }

  let monitor = null
  if (mode !== 'dry-run' && stallAfter > 0) {
    monitor = createStallMonitor({
      executor,
      ctx,
      writer,
      index,
      phase,
      totalSteps,
      opName,
      targetField,
      stallAfter,
      live,
      startedAt,
    })
  }

  let retried = 0
  try {
    let resolvedOp
    try {
      resolvedOp = interpolateStep(op, vars)
    } catch (err) {
      throw normalizeStepError(err)
    }
    let detail = ''
    let dryRunMeta
    for (let attempt = 0; ; attempt += 1) {
      try {
        if (mode === 'dry-run' && DISPATCH_OPS.has(resolvedOp.op)) {
          const dry = await dryRunDispatch({ executor, op: resolvedOp, index, dryRunState, settledQuiet })
          dryRunMeta = dry.dryRun
          // evaluate 不执行：给 save 变量占位，后续 op 的 ${var} 插值不至于炸（占位值明示 dry-run）
          if (resolvedOp.op === 'evaluate' && resolvedOp.save) vars[resolvedOp.save] = '<dry-run>'
          if (!dry.ok) {
            const err = new SmokeError('selector-suspect', dry.detail, { target: resolvedOp.target })
            err.dryRun = dry.dryRun
            throw err
          }
          detail = dry.detail
        } else {
          const result = await dispatchOp(executor, resolvedOp, ctx, vars)
          detail = result === undefined || result === null ? '' : String(result)
          await applyAutoVars(resolvedOp, executor, vars)
        }
        break
      } catch (err) {
        const normalized = normalizeStepError(err)
        if (normalized.kind === 'page-error' && attempt === 0) {
          retried = 1
          await delay(retryDelayMs)
          continue
        }
        normalized.retried = retried
        throw normalized
      }
    }
    if (heartbeat) {
      clearInterval(heartbeat)
      heartbeat = null
    }
    if (monitor) await monitor.stop()
    const ms = Date.now() - startedAt
    writer.emit({ type: 'step-ok', stepIndex: index, totalSteps, op: opName, ms, detail, ...(retried ? { retried } : {}) })
    return {
      ok: true,
      ms,
      detail,
      retried,
      dryRun: dryRunMeta,
      stalled: monitor ? monitor.records() : [],
    }
  } catch (err) {
    const se = normalizeStepError(err)
    if (heartbeat) {
      clearInterval(heartbeat)
      heartbeat = null
    }
    if (monitor) await monitor.stop()
    const snapshot = await captureSnapshot(executor, ctx, index, 'fail-step' + index + '.png')
    const ms = Date.now() - startedAt
    const dryRun = se.dryRun || (mode === 'dry-run' ? { classification: 'failed' } : null)
    writer.emit({
      type: 'step-fail',
      stepIndex: index,
      totalSteps,
      op: opName,
      phase,
      reason: se.kind || 'page-error',
      detail: se.message,
      ...(se.retried ? { retried: se.retried } : {}),
      ...(se.expected !== undefined ? { expected: se.expected } : {}),
      ...(se.actual !== undefined ? { actual: se.actual } : {}),
      ...targetField,
      snapshot,
    })
    return {
      ok: false,
      ms,
      detail: se.message,
      reason: se.kind || 'page-error',
      retried: se.retried || 0,
      expected: se.expected,
      actual: se.actual,
      dryRun,
      snapshot,
      stalled: monitor ? monitor.records() : [],
    }
  } finally {
    if (heartbeat) clearInterval(heartbeat)
  }
}

function normalizeEnvChecks(list) {
  const raw = Array.isArray(list) ? list : []
  return raw.map((item) => ({
    check: item && item.check !== undefined ? String(item.check) : '',
    ok: !!(item && item.ok),
    hint: item && item.hint !== undefined ? String(item.hint) : '',
  }))
}

function createEnvFailureReport({ flow, adapter, mode, durationMs, envChecks }) {
  return buildReport({
    flow,
    target: flow.target || adapter.name,
    pass: false,
    env: true,
    mode,
    envChecks: normalizeEnvChecks(envChecks),
    failedStep: null,
    steps: [],
    network: { total: 0, requests: [] },
    consoleErrors: [],
    screenshots: [],
    trace: null,
    durationMs,
  })
}

/**
 * H4（2026-12-21）：步骤结束后等 in-flight 请求全部收到终态事件（response /
 * requestfailed）再出网络摘要；无 in-flight 立即返回，长连接最多等 timeoutMs。
 * @param {any} executor @param {number} [timeoutMs]
 */
async function waitForNetworkSettle(executor, timeoutMs) {
  if (!executor || typeof executor.getNetworkState !== 'function') return
  const limit = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) >= 0
    ? Number(timeoutMs)
    : C.DEFAULT_NETWORK_SETTLE_TIMEOUT_MS
  if (limit <= 0) return
  const deadline = Date.now() + limit
  while (Date.now() < deadline) {
    let state = null
    try { state = await executor.getNetworkState() } catch (_err) { return }
    if (!state || !state.inFlight) return
    await delay(25)
  }
}

/**
 * 执行一遍 flow（完整环境生命周期：preflight → live 控制服务 → launch → executor → locale → trace → steps → 收尾）。
 * shared 由 runFlow 组装：cwd / outDir / livePath / stream / keep / executorFactory 等。
 * 返回 { report, exitCode, control? }（落盘与 repeat 汇总由 runFlow 负责）。
 */
async function executeRun(flow, shared) {
  const {
    adapter,
    mode,
    cwd,
    flowName,
    flowOutDir,
    livePath,
    stream,
    keep,
    heartbeatMs,
    retryDelayMs,
    executorFactory,
    runIndex,
    totalRuns,
    traceRequested,
    video,
    stepIntervalMs,
    storageState,
    saveState,
    controlPort,
    onControlReady,
    closeTimeoutMs,
    networkSettleTimeoutMs,
  } = shared

  const writer = createEventWriter({ flowName, livePath, stream, append: runIndex > 0, runIndex, totalRuns })
  const runStart = Date.now()
  const expectedChecks = Array.isArray(flow.expectedChecks) ? flow.expectedChecks : []
  const totalSteps = (flow.setup ? flow.setup.length : 0) + flow.steps.length + expectedChecks.length
  writer.emit({ type: 'started', mode, totalSteps, ...(totalRuns > 1 ? { repeat: totalRuns } : {}) })

  const stallAfter = flow.stallAfter !== undefined ? flow.stallAfter : C.DEFAULT_STALL_AFTER_MS
  const settledQuiet = flow.settledQuiet !== undefined ? flow.settledQuiet : C.DEFAULT_SETTLED_QUIET_MS
  const stepInterval = stepIntervalMs !== undefined
    ? Number(stepIntervalMs)
    : (flow.stepInterval !== undefined ? flow.stepInterval : 0)
  const traceEnabled = flow.trace === true || traceRequested === true

  let live = null
  let controlInfo = null
  const closeLive = async () => {
    if (!live) return
    const current = live
    live = null
    try { await current.close() } catch (_err) { /* ignore */ }
  }

  try {
    if (mode === 'live') {
      try {
        const { createLiveController } = require('./live.cjs')
        live = await createLiveController({ flowName, flow, mode, writer, requestedPort: controlPort, cwd })
        controlInfo = { port: live.port, token: live.token, url: live.url, header: live.tokenHeader }
        if (typeof onControlReady === 'function') {
          try { onControlReady(controlInfo) } catch (_err) { /* 回调失败不影响执行 */ }
        }
      } catch (err) {
        live = null
        const message = stripAnsi(err && err.message ? err.message : String(err)).trim() || 'live 控制服务启动失败'
        const checks = [{ check: 'live 控制服务启动', ok: false, hint: message }]
        const durationMs = Date.now() - runStart
        const runReport = createEnvFailureReport({ flow, adapter, mode, durationMs, envChecks: checks })
        writer.emit({ type: 'done', pass: false, env: true, failedStep: null, durationMs: runReport.durationMs, screenshot: null, trace: null, video: null, error: message })
        writer.close()
        return { report: runReport, exitCode: exitCodeForReport(runReport), control: controlInfo }
      }
    }

    const finishEnvFailure = (envChecks, message, durationMs = Date.now() - runStart) => {
      const runReport = createEnvFailureReport({ flow, adapter, mode, durationMs, envChecks })
      writer.emit({ type: 'done', pass: false, env: true, failedStep: null, durationMs: runReport.durationMs, screenshot: null, trace: null, video: null, error: message })
      writer.close()
      return { report: runReport, exitCode: exitCodeForReport(runReport), control: controlInfo }
    }

    // 启动前预检（P2a）：适配器 preflight 返回机器可读清单 { check, ok, hint }[]；
    // 任一失败 → env:true + envChecks 清单 + exit 2，不启动浏览器 / Electron。
    try {
      const preflightResult = typeof adapter.preflight === 'function' ? await adapter.preflight() : []
      if (!Array.isArray(preflightResult)) throw new Error('preflight 必须返回 { check, ok, hint }[] 数组')
      const checks = normalizeEnvChecks(preflightResult)
      const failedChecks = checks.filter((item) => !item.ok)
      if (failedChecks.length) {
        const message = 'preflight 未通过: ' + failedChecks.map((item) => item.check).join('; ')
        return finishEnvFailure(checks, message)
      }
    } catch (err) {
      const message = stripAnsi(err && err.message ? err.message : String(err)).trim() || 'preflight 失败'
      return finishEnvFailure([{ check: 'adapter.preflight (' + adapter.name + ')', ok: false, hint: message }], message)
    }

    let handle
    try {
      handle = await adapter.launch({ flow, keep, mode, video: video === true, outDir: flowOutDir, storageState, saveState })
      if (!handle || !handle.page) throw new Error('adapter.launch 未返回 { page, close }')
      if (typeof handle.close !== 'function') throw new Error('adapter.launch 返回值缺少 close()')
    } catch (err) {
      const message = stripAnsi(err && err.message ? err.message : String(err)).trim() || '适配器启动失败'
      return finishEnvFailure([{ check: 'adapter.launch (' + adapter.name + ')', ok: false, hint: message }], message)
    }

    let handleClosed = false
    const closeHandle = async () => {
      if (handleClosed || keep) return
      handleClosed = true
      const timeoutMs = Number.isFinite(Number(closeTimeoutMs)) && Number(closeTimeoutMs) > 0
        ? Number(closeTimeoutMs)
        : C.DEFAULT_CLOSE_TIMEOUT_MS
      let timer = null
      try {
        const outcome = await Promise.race([
          Promise.resolve().then(() => handle.close()).then(() => 'ok', (err) => ({ err })),
          new Promise((resolve) => {
            timer = setTimeout(() => resolve('timeout'), timeoutMs)
          }),
        ])
        if (outcome === 'timeout') {
          process.stderr.write('[smoke-run] adapter close 超过 ' + timeoutMs + 'ms 未完成，已跳过等待\n')
        } else if (outcome && outcome.err) {
          process.stderr.write('[smoke-run] adapter close 失败: ' + (outcome.err.message || outcome.err) + '\n')
        }
      } catch (_closeErr) { /* ignore */ } finally {
        if (timer) clearTimeout(timer)
      }
    }

    let executor
    try {
      executor = executorFactory({
        page: handle.page,
        baseUrl: handle.baseUrl !== undefined ? handle.baseUrl : adapter.baseUrl,
        onEvent: (payload) => writer.emit(payload),
        flow,
      })
      assertExecutorShape(executor)
    } catch (err) {
      await closeHandle()
      const message = stripAnsi(err && err.message ? err.message : String(err)).trim() || '执行器初始化失败'
      return finishEnvFailure([{ check: 'executor.init (' + adapter.name + ')', ok: false, hint: message }], message)
    }

    let tracingStarted = false
    const finishTrace = async () => {
      if (!tracingStarted) return null
      tracingStarted = false
      try {
        if (typeof executor.stopTracing !== 'function') return null
        const abs = path.join(flowOutDir, 'trace.zip')
        const ok = await executor.stopTracing(abs)
        if (ok && fs.existsSync(abs)) return toRelPosix(cwd, abs)
      } catch (_traceErr) { /* trace 落盘失败不掩盖主结果 */ }
      return null
    }

    if (traceEnabled) {
      try {
        if (typeof executor.startTracing !== 'function') throw new Error('executor 未实现 startTracing')
        await executor.startTracing()
        tracingStarted = true
      } catch (err) {
        try { if (typeof executor.dispose === 'function') executor.dispose() } catch (_e) {}
        await closeHandle()
        const message = stripAnsi(err && err.message ? err.message : String(err)).trim() || 'trace 启动失败'
        return finishEnvFailure([{ check: 'executor.startTracing (' + adapter.name + ')', ok: false, hint: message }], message)
      }
    }

    if (flow.locale !== undefined && typeof adapter.castLocale === 'function') {
      try {
        await adapter.castLocale(handle.page, flow.locale)
      } catch (err) {
        await finishTrace()
        try { if (typeof executor.dispose === 'function') executor.dispose() } catch (_disposeErr) {}
        await closeHandle()
        const message = stripAnsi(err && err.message ? err.message : String(err)).trim() || 'castLocale 失败'
        return finishEnvFailure(
          [{ check: 'adapter.castLocale (' + adapter.name + ', locale=' + flow.locale + ')', ok: false, hint: message }],
          message,
        )
      }
    }

    const vars = Object.create(null)
    const screenshots = []
    const ctx = {
      waitTimeout: flow.waitTimeout !== undefined ? flow.waitTimeout : C.DEFAULT_WAIT_TIMEOUT_MS,
      flowBaseUrl: flow.baseUrl,
      adapterBaseUrl: handle.baseUrl !== undefined ? handle.baseUrl : adapter.baseUrl,
      flowName,
      flowOutDir,
      cwd,
      mode,
      screenshots,
    }
    const allOps = []
    for (const op of flow.setup || []) allOps.push({ op, phase: 'setup' })
    for (const op of flow.steps) allOps.push({ op, phase: 'steps' })
    // 用例预期结果检查（expectedChecks）：步骤跑完后自动执行，全部通过才算用例通过
    for (const op of expectedChecks) allOps.push({ op, phase: 'expected' })
    const stopOnFailure = flow.stopOnFailure !== false
    const dryRunState = mode === 'dry-run' ? { hadZeroMatchDispatch: false, pending: [] } : null

    if (live) {
      live.attach({
        executor,
        ctx,
        vars,
        runOp: async (op) => {
          let resolvedOp
          try {
            resolvedOp = interpolateStep(op, vars)
          } catch (err) {
            throw normalizeStepError(err)
          }
          try {
            const result = await dispatchOp(executor, resolvedOp, ctx, vars)
            return result === undefined || result === null ? '' : String(result)
          } catch (err) {
            throw normalizeStepError(err)
          }
        },
      })
    }

    const steps = []
    const stalledRecords = []
    let failedStep = null
    let envFailed = false
    let aborted = false
    let stoppedByControl = false

    try {
      for (let index = 0; index < allOps.length && !aborted; index += 1) {
        if (live) {
          const canContinue = await live.waitBoundary()
          if (!canContinue) {
            stoppedByControl = true
            aborted = true
            break
          }
        }
        if (aborted) break
        const { op, phase } = allOps[index]
        if (live) {
          live.setStepRunning(true)
          live.setProgress({ stepIndex: index, totalSteps, op: op.op, phase, startedAt: Date.now() })
        }
        const result = await executeStep({
          executor,
          ctx,
          op,
          index,
          phase,
          totalSteps,
          writer,
          vars,
          heartbeatMs,
          retryDelayMs,
          mode,
          dryRunState,
          settledQuiet,
          stallAfter,
          live,
        })
        if (live) live.setStepRunning(false)
        const record = { index, op: op.op, ok: result.ok, ms: result.ms, detail: result.detail, phase }
        if (result.retried) record.retried = result.retried
        if (result.dryRun) record.dryRun = result.dryRun
        if (Array.isArray(result.stalled) && result.stalled.length) {
          record.stalled = true
          for (const item of result.stalled) stalledRecords.push(item)
        }
        if (!result.ok) {
          record.reason = result.reason
          if (result.expected !== undefined) record.expected = result.expected
          if (result.actual !== undefined) record.actual = result.actual
          if (result.snapshot) record.snapshot = result.snapshot
        }
        steps.push(record)
        if (!result.ok) {
          if (failedStep === null) failedStep = index
          if (phase === 'setup') {
            envFailed = true
            aborted = true
          } else if (stopOnFailure) {
            aborted = true
          }
          if (live && !live.aborted) {
            live.pauseForFailure()
            await live.waitWhilePaused()
          }
          if (live && live.aborted) {
            stoppedByControl = true
            aborted = true
          }
        }
        if (stepInterval > 0 && mode !== 'dry-run' && !aborted) {
          await delay(stepInterval)
        }
      }
      // stop 指令在最后一步执行期间到达：步骤跑完后同样按用户中止记账
      if (live && live.aborted && !envFailed) stoppedByControl = true

      // H4（2026-12-21）：步骤结束后等网络事件（response / requestfailed）落定再出
      // 网络摘要——DOM 已更新但 Playwright 事件回调可能晚到（mock-fulfill 计数 /
      // mock-abort 状态偶发读到未完成条目）。有长连接时最多等上限时间。
      await waitForNetworkSettle(executor, networkSettleTimeoutMs)

      let finalShot = null
      try {
        const abs = path.join(flowOutDir, 'final.png')
        await executor.screenshotTo(abs, { fullPage: true })
        finalShot = toRelPosix(cwd, abs)
        screenshots.push(finalShot)
      } catch (_shotErr) { /* 终态截图失败不掩盖主结果 */ }

      const traceRel = await finishTrace()

      let network = { total: 0, requests: [] }
      let consoleErrors = []
      try { network = executor.getNetworkSummary() } catch (_err) {}
      try { consoleErrors = executor.getConsoleErrors() } catch (_err) {}

      try { if (typeof executor.dispose === 'function') executor.dispose() } catch (_disposeErr) {}
      await closeHandle()
      await closeLive()

      // --video：适配器在 close() 里把录制归位为 <outDir>/video.webm（Electron 适配器不支持，文件不存在则保持 null）
      let videoRel = null
      if (video === true) {
        try {
          const videoAbs = path.join(flowOutDir, 'video.webm')
          if (fs.existsSync(videoAbs)) videoRel = toRelPosix(cwd, videoAbs)
        } catch (_videoErr) { /* 检测失败按无视频处理 */ }
      }

      const durationMs = Date.now() - runStart
      const pass = failedStep === null && !envFailed && !stoppedByControl
      const report = buildReport({
        flow,
        target: flow.target || adapter.name,
        pass,
        env: envFailed,
        mode,
        envChecks: [],
        failedStep,
        steps,
        network,
        consoleErrors,
        screenshots,
        trace: traceRel,
        video: videoRel,
        pending: dryRunState ? dryRunState.pending : undefined,
        stalled: stalledRecords.length ? stalledRecords : undefined,
        stopped: stoppedByControl ? true : undefined,
        durationMs,
      })
      const exitCode = exitCodeForReport(report)
      writer.emit({
        type: 'done',
        pass: report.pass,
        env: report.env,
        failedStep: report.failedStep,
        durationMs: report.durationMs,
        screenshot: finalShot,
        trace: traceRel,
        video: videoRel,
        ...(stoppedByControl ? { stopped: true } : {}),
      })
      writer.close()
      return { report, exitCode, control: controlInfo }
    } catch (err) {
      // 兜底：非预期异常时也尽量落 trace 并收掉执行器与页面，避免残留进程
      await finishTrace()
      try { if (typeof executor.dispose === 'function') executor.dispose() } catch (_disposeErr) {}
      await closeHandle()
      await closeLive()
      writer.close()
      throw err
    }
  } finally {
    await closeLive()
  }
}

/**
 * 运行一份已校验的 flow（支持 --repeat N：每遍完整重启环境，只比结论）。
 * options: { adapter, cwd?, outDir?, mode?='batch', keep?, repeat?, heartbeatMs?, retryDelayMs?,
 *            trace?, storageState?（登录态文件注入，V2）, saveState?（跑完存登录态，V2）,
 *            controlPort?, onControlReady?, stream?=process.stdout, executorFactory?（测试注入）}
 * 返回 { report, exitCode, reportPath, livePath, flowOutDir, runs, control? }。
 */
async function runFlow(flow, options = {}) {
  const adapter = options.adapter
  if (!adapter || typeof adapter.launch !== 'function') {
    throw new Error('runFlow: 缺少 adapter（需传入 defineAdapter 的返回值）')
  }
  const validation = validateFlow(flow, {
    // anyTarget 适配器（远程线）不绑定具体项目，flow.target 不做一致性校验（保留作报告标签）
    adapterName: adapter.anyTarget ? undefined : adapter.name,
    adapterHasCastLocale: typeof adapter.castLocale === 'function',
  })
  if (!validation.ok) throw new FlowValidationError(validation.errors)

  const mode = options.mode || 'batch'
  if (!['batch', 'dry-run', 'live'].includes(mode)) {
    throw new SmokeError('invalid-mode', '未知运行模式: ' + mode + '（支持 batch / dry-run / live）')
  }

  const repeatCount = options.repeat === undefined ? C.DEFAULT_REPEAT : Number(options.repeat)
  if (!Number.isInteger(repeatCount) || repeatCount < 1) {
    throw new Error('runFlow: repeat 必须是 ≥1 的整数')
  }
  if (mode === 'live' && repeatCount > 1) {
    throw new Error('runFlow: live 模式不支持 --repeat')
  }
  if (options.stepIntervalMs !== undefined) {
    const value = Number(options.stepIntervalMs)
    if (!Number.isFinite(value) || value < 0) {
      throw new Error('runFlow: stepIntervalMs 必须是 ≥0 的数')
    }
  }

  const cwd = options.cwd || process.cwd()
  const outDir = options.outDir || path.join(cwd, 'smoke-out')
  const flowName = flow.name
  const flowOutDir = path.join(outDir, flowName)
  const reportPath = path.join(outDir, flowName + '.json')
  const livePath = path.join(outDir, flowName + '.live.jsonl')
  const keep = !!options.keep
  const heartbeatMs = options.heartbeatMs === undefined ? C.DEFAULT_HEARTBEAT_MS : Number(options.heartbeatMs)
  const retryDelayMs = options.retryDelayMs === undefined ? C.DEFAULT_RETRY_DELAY_MS : Number(options.retryDelayMs)
  const stream = options.stream === undefined ? process.stdout : options.stream
  const customFactory = typeof options.executorFactory === 'function' ? options.executorFactory : null
  const executorFactory = customFactory || ((args) => require('./executors/playwright.cjs').createPlaywrightExecutor(args))

  fs.mkdirSync(flowOutDir, { recursive: true })
  // 自定义选择器引擎必须在页面创建前注册（先于 adapter.launch）
  if (!customFactory) {
    await require('./executors/playwright.cjs').ensureSelectorEngines()
  }

  const shared = {
    adapter,
    mode,
    cwd,
    flowName,
    flowOutDir,
    livePath,
    stream,
    heartbeatMs,
    retryDelayMs,
    executorFactory,
    traceRequested: options.trace === true,
    video: options.video === true,
    stepIntervalMs: options.stepIntervalMs,
    storageState: options.storageState,
    saveState: options.saveState,
    controlPort: options.controlPort,
    onControlReady: options.onControlReady,
    closeTimeoutMs: options.closeTimeoutMs,
    networkSettleTimeoutMs: options.networkSettleTimeoutMs,
  }
  const runs = []
  for (let runIndex = 0; runIndex < repeatCount; runIndex += 1) {
    const result = await executeRun(flow, {
      ...shared,
      // 只有最后一遍才保留进程（前面几遍必须重启环境）
      keep: keep && runIndex === repeatCount - 1,
      runIndex,
      totalRuns: repeatCount,
    })
    runs.push(result)
    // 启动 / setup 环境失败不再重复起环境（repeat 汇总会按「遍数不足」判不一致）
    if (result.report.env) break
  }

  let finalReport
  let exitCode
  if (repeatCount === 1 && runs.length === 1) {
    finalReport = runs[0].report
    exitCode = runs[0].exitCode
  } else {
    const combined = combineRepeatReports(
      runs.map((run) => ({ report: run.report, exitCode: run.exitCode })),
      repeatCount,
    )
    finalReport = combined.report
    exitCode = combined.exitCode
  }
  writeReport(finalReport, reportPath)
  // P5b：--report 渲染自包含 HTML 报告（派生件；失败不影响运行结论）。胶水在 lib/reportFile.cjs（P6 与功能聚合共用）
  if (options.reportHtml === true) {
    try {
      require('./lib/reportFile.cjs').writeRunReportHtml(finalReport, { cwd, outDir })
    } catch (_reportErr) { /* 渲染失败不影响运行结论 */ }
  }
  return {
    report: finalReport,
    exitCode,
    reportPath,
    livePath,
    flowOutDir,
    runs,
    control: runs[0] ? runs[0].control : undefined,
  }
}

module.exports = {
  EVENT_KIND,
  EVENT_VERSION,
  DISPATCH_OPS,
  createEventWriter,
  executeStep,
  dispatchOp,
  runFlow,
}
