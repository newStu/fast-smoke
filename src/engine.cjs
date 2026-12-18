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
 * - 报告落 `smoke-out/<name>.json`；事件流落 `smoke-out/<name>.live.jsonl`。
 * - P1 仅实现 batch 模式；dry-run / live / trace 归 P2b。
 */

const fs = require('node:fs')
const path = require('node:path')
const C = require('./constants.cjs')
const { validateFlow, FLOW_VERSION } = require('./flowSchema.cjs')
const { assertExecutorShape } = require('./executor.cjs')
const { FlowValidationError, SmokeError, classifyPlaywrightError, stripAnsi } = require('./errors.cjs')
const { interpolateStep } = require('./lib/vars.cjs')
const { buildReport, exitCodeForReport, combineRepeatReports, writeReport } = require('./report.cjs')

const EVENT_KIND = 'smoke-event'
const EVENT_VERSION = 1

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

/** 逐 op 分发：engine 自带 sleep / log / screenshot / mock 占位，其余一律走 executor 抽象面。 */
async function dispatchOp(executor, op, ctx, vars) {
  switch (op.op) {
    case 'goto': return executor.goto(op, ctx)
    case 'click': return executor.click(op, ctx)
    case 'move': return executor.move(op, ctx)
    case 'input': return executor.input(op, ctx)
    case 'key': return executor.key(op, ctx)
    case 'selectOption': return executor.selectOption(op, ctx)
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
    case 'mock':
      throw new SmokeError('not-implemented', 'mock op 尚未实现（P2b）')
    default:
      throw new SmokeError('not-implemented', '未实现的 op: ' + op.op)
  }
}

async function executeStep({ executor, ctx, op, index, phase, totalSteps, writer, vars, heartbeatMs, retryDelayMs }) {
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

  let retried = 0
  try {
    let resolvedOp
    try {
      resolvedOp = interpolateStep(op, vars)
    } catch (err) {
      throw normalizeStepError(err)
    }
    let detail = ''
    for (let attempt = 0; ; attempt += 1) {
      try {
        const result = await dispatchOp(executor, resolvedOp, ctx, vars)
        detail = result === undefined || result === null ? '' : String(result)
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
    const ms = Date.now() - startedAt
    writer.emit({ type: 'step-ok', stepIndex: index, totalSteps, op: opName, ms, detail, ...(retried ? { retried } : {}) })
    return { ok: true, ms, detail, retried }
  } catch (err) {
    const se = normalizeStepError(err)
    if (heartbeat) {
      clearInterval(heartbeat)
      heartbeat = null
    }
    let shotRel = null
    try {
      const failPath = path.join(ctx.flowOutDir, 'fail-step' + index + '.png')
      await executor.screenshotTo(failPath, { fullPage: false })
      shotRel = toRelPosix(ctx.cwd, failPath)
      if (Array.isArray(ctx.screenshots)) ctx.screenshots.push(shotRel)
    } catch (_shotErr) { /* 失败截图失败不掩盖主错误 */ }
    let diagnostics = {}
    try {
      diagnostics = await executor.diagnostics()
    } catch (diagErr) {
      diagnostics = { error: stripAnsi(diagErr && diagErr.message ? diagErr.message : String(diagErr)) }
    }
    const snapshot = {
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
    const ms = Date.now() - startedAt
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
      snapshot,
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
 * 执行一遍 flow（完整环境生命周期：launch → executor → locale → steps → 截图 → close）。
 * shared 由 runFlow 组装：cwd / outDir / livePath / stream / keep（本遍是否保留进程）/ executorFactory 等。
 * 返回 { report, exitCode }（落盘与 repeat 汇总由 runFlow 负责）。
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
  } = shared

  const writer = createEventWriter({ flowName, livePath, stream, append: runIndex > 0, runIndex, totalRuns })
  const runStart = Date.now()
  const totalSteps = (flow.setup ? flow.setup.length : 0) + flow.steps.length
  writer.emit({ type: 'started', mode, totalSteps, ...(totalRuns > 1 ? { repeat: totalRuns } : {}) })

  const finishEnvFailure = (envChecks, message, durationMs = Date.now() - runStart) => {
    const runReport = createEnvFailureReport({ flow, adapter, mode, durationMs, envChecks })
    writer.emit({ type: 'done', pass: false, env: true, failedStep: null, durationMs: runReport.durationMs, screenshot: null, trace: null, error: message })
    writer.close()
    return { report: runReport, exitCode: exitCodeForReport(runReport) }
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
    handle = await adapter.launch({ flow, keep, mode })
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
    try { await handle.close() } catch (_closeErr) {}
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

  if (flow.locale !== undefined && typeof adapter.castLocale === 'function') {
    try {
      await adapter.castLocale(handle.page, flow.locale)
    } catch (err) {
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
  const stopOnFailure = flow.stopOnFailure !== false
  const steps = []
  let failedStep = null
  let envFailed = false
  let aborted = false

  try {
    for (let index = 0; index < allOps.length && !aborted; index += 1) {
      const { op, phase } = allOps[index]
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
      })
      const record = { index, op: op.op, ok: result.ok, ms: result.ms, detail: result.detail, phase }
      if (result.retried) record.retried = result.retried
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
      }
    }

    let finalShot = null
    try {
      const abs = path.join(flowOutDir, 'final.png')
      await executor.screenshotTo(abs, { fullPage: true })
      finalShot = toRelPosix(cwd, abs)
      screenshots.push(finalShot)
    } catch (_shotErr) { /* 终态截图失败不掩盖主结果 */ }

    let network = { total: 0, requests: [] }
    let consoleErrors = []
    try { network = executor.getNetworkSummary() } catch (_err) {}
    try { consoleErrors = executor.getConsoleErrors() } catch (_err) {}

    try { if (typeof executor.dispose === 'function') executor.dispose() } catch (_disposeErr) {}
    await closeHandle()

    const durationMs = Date.now() - runStart
    const report = buildReport({
      flow,
      target: flow.target || adapter.name,
      pass: failedStep === null && !envFailed,
      env: envFailed,
      mode,
      envChecks: [],
      failedStep,
      steps,
      network,
      consoleErrors,
      screenshots,
      trace: null,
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
    })
    writer.close()
    return { report, exitCode }
  } catch (err) {
    // 兜底：非预期异常时也收掉执行器与页面，避免残留进程
    try { if (typeof executor.dispose === 'function') executor.dispose() } catch (_disposeErr) {}
    await closeHandle()
    writer.close()
    throw err
  }
}

/**
 * 运行一份已校验的 flow（支持 --repeat N：每遍完整重启环境，只比结论）。
 * options: { adapter, cwd?, outDir?, mode?='batch', keep?, repeat?, heartbeatMs?, retryDelayMs?,
 *            stream?=process.stdout, executorFactory?（测试注入）}
 * 返回 { report, exitCode, reportPath, livePath, flowOutDir, runs }。
 */
async function runFlow(flow, options = {}) {
  const adapter = options.adapter
  if (!adapter || typeof adapter.launch !== 'function') {
    throw new Error('runFlow: 缺少 adapter（需传入 defineAdapter 的返回值）')
  }
  const validation = validateFlow(flow, {
    adapterName: adapter.name,
    adapterHasCastLocale: typeof adapter.castLocale === 'function',
  })
  if (!validation.ok) throw new FlowValidationError(validation.errors)

  const mode = options.mode || 'batch'
  if (mode !== 'batch') throw new SmokeError('not-implemented', '当前只实现 batch 模式（dry-run / live 在 P2b）')

  const repeatCount = options.repeat === undefined ? C.DEFAULT_REPEAT : Number(options.repeat)
  if (!Number.isInteger(repeatCount) || repeatCount < 1) {
    throw new Error('runFlow: repeat 必须是 ≥1 的整数')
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
  return { report: finalReport, exitCode, reportPath, livePath, flowOutDir, runs }
}

module.exports = {
  EVENT_KIND,
  EVENT_VERSION,
  createEventWriter,
  executeStep,
  dispatchOp,
  runFlow,
}
