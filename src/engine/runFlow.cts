/**
 * run 编排（拆分自 engine.cjs，2026-12-21 B4，行为零变化；BC7 迁 TS）：
 * - executeRun：单遍完整环境生命周期（preflight → live 控制服务 → launch → executor →
 *   locale → trace → 主循环 → 网络落定 → final 截图 → 收尾报告）
 * - runFlow：flow 校验、repeat N 循环（每遍完整重启环境，只比结论）、报告落盘与 repeat 汇总
 * 对外入口 runFlow（engine.cts barrel 再导出）；live / playwright 执行器保持 lazy require。
 */

import fs from 'node:fs'
import path from 'node:path'
import C from '../constants.cjs'
import { validateFlow } from '../flowSchema.cjs'
import { assertExecutorShape } from '../executor.cjs'
import { FlowValidationError, SmokeError, stripAnsi } from '../errors.cjs'
import { interpolateStep } from '../lib/vars.cjs'
import { buildReport, exitCodeForReport, combineRepeatReports, writeReport } from '../report.cjs'
import { delay, toRelPosix } from './util.cjs'
import { createEventWriter } from './eventWriter.cjs'
// dispatchOp / normalizeStepError 供 live 插 op 即时执行与错误归一
import { dispatchOp } from './dispatch.cjs'
import { normalizeStepError } from './diagnostics.cjs'
import { executeStep } from './executeStep.cjs'
import { normalizeEnvChecks, createEnvFailureReport } from './envReport.cjs'
import { flowUsesTrafficCapture, flowUsesNetworkAssertions, flowUsesApiContract } from '../netassert/flowScan.cjs'
import { buildRequestSequence } from '../netassert/reportSection.cjs'
import type { RequestSequence } from '../netassert/reportSection.cjs'
import { buildApiContractDoc, writeApiContractFiles } from '../netassert/apiDoc.cjs'
import { clearTrafficDir } from '../netassert/traffic.cjs'
import { SAFE_FILE_NAME_RE } from '../lib/patterns.cjs'
import { isValidGroupName } from '../lib/flowGroup.cjs'
import { availableKeys as availableColumnKeys } from '../lib/reportExport.cjs'
import { redactUrl } from '../lib/network.cjs'
import { resolveScenarioTypes } from '../lib/scenarioTypes.cjs'
import { redactHeadersForReport, resolveStorageStateArg } from '../lib/headers.cjs'
import type { Page } from 'playwright-core'
import type {
  AddInitScriptStep, ClockInstallStep, ConsoleErrorEntry, DryRunState, EventWriterLike, ExecuteRunResult,
  FlowDefinition, FlowStep, LiveControlInfo, LiveControllerLike, RequestStep, RequestSummary, RunFlowOptions,
  RunFlowResult, RunFlowSharedContext, RunMode, RunReport, StepPhase, StepRecord, SmokeExecutor, StepContext,
  TrafficExchange, TransitionEntry, StallRecord, StepProvenance,
} from '../types/internal.cjs'
// 页面加载性能板块（perf 方案 F1/F3 + V2 F-A）：采集素材 → 报告 perf / throttle 字段
import { flowUsesPerf, perfReportFieldOf, throttleSpecOf } from '../perf/metrics.cjs'
// SPA 软导航度量（方案 F1/F3）：transition 素材 → 报告 transitions 字段（按需出现）
import { flowUsesTransitions } from '../transition/metrics.cjs'

/**
 * H4（2026-12-21）：步骤结束后等 in-flight 请求全部收到终态事件（response /
 * requestfailed）再出网络摘要；无 in-flight 立即返回，长连接最多等 timeoutMs。
 */
/** duck-typed 错误消息取值（catch err: unknown 后统一走这里）。 */
function errorMessageOf(e: unknown): string {
  const x = e as { message?: string }
  return x && x.message ? x.message : String(e)
}

async function waitForNetworkSettle(executor: SmokeExecutor, timeoutMs?: number): Promise<void> {
  if (!executor || typeof executor.getNetworkState !== 'function') return
  const limit = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) >= 0
    ? Number(timeoutMs)
    : C.DEFAULT_NETWORK_SETTLE_TIMEOUT_MS
  if (limit <= 0) return
  const deadline = Date.now() + limit
  while (Date.now() < deadline) {
    let state: { inFlight: number } | null = null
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
async function executeRun(flow: FlowDefinition, shared: RunFlowSharedContext): Promise<ExecuteRunResult> {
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
    retryDelayMs = 0,
    executorFactory,
    runIndex = 0,
    totalRuns = 1,
    traceRequested,
    video,
    stepIntervalMs,
    storageState,
    saveState,
    controlPort,
    onControlReady,
    closeTimeoutMs,
    networkSettleTimeoutMs,
    envLabel,
    stepLibraryFiles,
    reportName,
    authSource,
    params,
    extraHeaders,
    skipPreflight,
    stepProvenance,
  } = shared

  const writer = createEventWriter({ flowName, livePath, stream, append: runIndex > 0, runIndex, totalRuns })
  const runStart = Date.now()
  // V3 R6：环境标识（reportName / envLabel / authSource）——环境挡板报告同样携带
  const envIdentity = {
    ...(reportName ? { reportName } : {}),
    ...(envLabel ? { envLabel } : {}),
    ...(authSource ? { authSource } : {}),
  }
  const expectedChecks = Array.isArray(flow.expectedChecks) ? flow.expectedChecks : []
  const totalSteps = (flow.setup ? flow.setup.length : 0) + flow.steps.length + expectedChecks.length
  // F5 provenance：与 allOps 前缀（setup + steps）逐位对齐；expectedChecks 在后无溯源
  const provenanceByIndex: StepProvenance[] = Array.isArray(stepProvenance) ? stepProvenance : []
  writer.emit({ type: 'started', mode, totalSteps, ...(totalRuns > 1 ? { repeat: totalRuns } : {}) })

  const stallAfter = flow.stallAfter !== undefined ? flow.stallAfter : C.DEFAULT_STALL_AFTER_MS
  const settledQuiet = flow.settledQuiet !== undefined ? flow.settledQuiet : C.DEFAULT_SETTLED_QUIET_MS
  const stepInterval = stepIntervalMs !== undefined
    ? Number(stepIntervalMs)
    : (flow.stepInterval !== undefined ? flow.stepInterval : 0)
  const traceEnabled = flow.trace === true || traceRequested === true

  let live: LiveControllerLike | null = null
  let controlInfo: LiveControlInfo | null = null
  const closeLive = async () => {
    if (!live) return
    const current = live
    live = null
    try { await current.close() } catch (_err) { /* ignore */ }
  }

  try {
    if (mode === 'live') {
      try {
        const { createLiveController } = require('../live.cjs') as { createLiveController: (opts: Record<string, unknown>) => Promise<LiveControllerLike> }
        const controller = await createLiveController({ flowName, flow, mode, writer, requestedPort: controlPort, cwd })
        live = controller
        controlInfo = { port: controller.port, token: controller.token, url: controller.url, header: controller.tokenHeader }
        if (typeof onControlReady === 'function') {
          try { onControlReady(controlInfo) } catch (_err) { /* 回调失败不影响执行 */ }
        }
      } catch (err: unknown) {
        live = null
        const message = stripAnsi(errorMessageOf(err)).trim() || 'live 控制服务启动失败'
        const checks = [{ check: 'live 控制服务启动', ok: false, hint: message }]
        const durationMs = Date.now() - runStart
        const runReport = createEnvFailureReport({ flow, adapter, mode, durationMs, envChecks: checks, identity: envIdentity })
        writer.emit({ type: 'done', pass: false, env: true, failedStep: null, durationMs: runReport.durationMs, screenshot: null, trace: null, video: null, error: message })
        writer.close()
        return { report: runReport, exitCode: exitCodeForReport(runReport), control: controlInfo }
      }
    }

    const finishEnvFailure = (envChecks: unknown, message: string, durationMs = Date.now() - runStart): ExecuteRunResult => {
      const runReport = createEnvFailureReport({ flow, adapter, mode, durationMs, envChecks, identity: envIdentity })
      writer.emit({ type: 'done', pass: false, env: true, failedStep: null, durationMs: runReport.durationMs, screenshot: null, trace: null, video: null, error: message })
      writer.close()
      return { report: runReport, exitCode: exitCodeForReport(runReport), control: controlInfo }
    }

    // 启动前预检（P2a）：适配器 preflight 返回机器可读清单 { check, ok, hint }[]；
    // 任一失败 → env:true + envChecks 清单 + exit 2，不启动浏览器 / Electron。
    // V3 R9：--skip-preflight 逃生口——跳过预检，envChecks 带跳过标注（env:false 正常跑流程）。
    const skipCheck = { check: 'preflight', ok: true, skipped: true, hint: '--skip-preflight 已跳过预检' }
    if (!skipPreflight) {
      try {
        const preflightResult = typeof adapter.preflight === 'function' ? await adapter.preflight() : []
        if (!Array.isArray(preflightResult)) throw new Error('preflight 必须返回 { check, ok, hint }[] 数组')
        const checks = normalizeEnvChecks(preflightResult)
        const failedChecks = checks.filter((item) => !item.ok)
        if (failedChecks.length) {
          const message = 'preflight 未通过: ' + failedChecks.map((item) => item.check).join('; ')
          return finishEnvFailure(checks, message)
        }
      } catch (err: unknown) {
        const message = stripAnsi(errorMessageOf(err)).trim() || 'preflight 失败'
        return finishEnvFailure([{ check: 'adapter.preflight (' + adapter.name + ')', ok: false, hint: message }], message)
      }
    }

    let handle: { page: Page; close: () => Promise<void>; baseUrl?: string } | undefined
    try {
      handle = await adapter.launch({
        flow, keep, mode, video: video === true, outDir: flowOutDir, storageState, saveState,
        // V3 R8：CLI --header 注入的请求头（context 级 extraHTTPHeaders），值只在内存 / Playwright 内
        ...(Array.isArray(extraHeaders) && extraHeaders.length ? { extraHTTPHeaders: extraHeaders } : {}),
      })
      if (!handle || !handle.page) throw new Error('adapter.launch 未返回 { page, close }')
      if (typeof handle.close !== 'function') throw new Error('adapter.launch 返回值缺少 close()')
    } catch (err: unknown) {
      const message = stripAnsi(errorMessageOf(err)).trim() || '适配器启动失败'
      const envChecks = skipPreflight ? [skipCheck, { check: 'adapter.launch (' + adapter.name + ')', ok: false, hint: message }] : [{ check: 'adapter.launch (' + adapter.name + ')', ok: false, hint: message }]
      return finishEnvFailure(envChecks, message)
    }

    let handleClosed = false
    const closeHandle = async () => {
      if (handleClosed || keep || !handle) return
      handleClosed = true
      const timeoutMs = Number.isFinite(Number(closeTimeoutMs)) && Number(closeTimeoutMs) > 0
        ? Number(closeTimeoutMs)
        : C.DEFAULT_CLOSE_TIMEOUT_MS
      let timer: ReturnType<typeof setTimeout> | null = null
      try {
        const outcome = await Promise.race([
          Promise.resolve().then(() => handle!.close()).then((): 'ok' | { err: unknown } => 'ok', (err: unknown): { err: unknown } => ({ err })),
          new Promise((resolve) => {
            timer = setTimeout(() => resolve('timeout'), timeoutMs)
          }),
        ])
        if (outcome === 'timeout') {
          process.stderr.write('[smoke-run] adapter close 超过 ' + timeoutMs + 'ms 未完成，已跳过等待\n')
        } else if (outcome && typeof outcome === 'object' && 'err' in outcome && outcome.err) {
          const closeErr = outcome.err as { message?: string }
          process.stderr.write('[smoke-run] adapter close 失败: ' + (closeErr.message || String(closeErr)) + '\n')
        }
      } catch (_closeErr) { /* ignore */ } finally {
        if (timer) clearTimeout(timer)
      }
    }

    let executor: SmokeExecutor
    try {
      executor = executorFactory({
        page: handle.page,
        baseUrl: handle.baseUrl !== undefined ? handle.baseUrl : adapter.baseUrl,
        onEvent: (payload) => writer.emit(payload),
        flow,
        flowOutDir,
        runIndex,
      })
      assertExecutorShape(executor)
    } catch (err: unknown) {
      await closeHandle()
      const message = stripAnsi(errorMessageOf(err)).trim() || '执行器初始化失败'
      return finishEnvFailure([{ check: 'executor.init (' + adapter.name + ')', ok: false, hint: message }], message)
    }

    let tracingStarted = false
    const finishTrace = async (): Promise<string | null> => {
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
      } catch (err: unknown) {
        try { if (typeof executor.dispose === 'function') executor.dispose() } catch (_e) {}
        await closeHandle()
        const message = stripAnsi(errorMessageOf(err)).trim() || 'trace 启动失败'
        return finishEnvFailure([{ check: 'executor.startTracing (' + adapter.name + ')', ok: false, hint: message }], message)
      }
    }

    if (flow.locale !== undefined && typeof adapter.castLocale === 'function') {
      try {
        await adapter.castLocale(handle!.page, flow.locale)
      } catch (err: unknown) {
        await finishTrace()
        try { if (typeof executor.dispose === 'function') executor.dispose() } catch (_disposeErr) {}
        await closeHandle()
        const message = stripAnsi(errorMessageOf(err)).trim() || 'castLocale 失败'
        return finishEnvFailure(
          [{ check: 'adapter.castLocale (' + adapter.name + ', locale=' + flow.locale + ')', ok: false, hint: message }],
          message,
        )
      }
    }

    // V4 F3：顶层 clock.install——步骤执行前装被控时钟（Date / 定时器被控，跨导航持续生效）；
    // dry-run 不装（不跑 page 侧改动）；castLocale 的 reload 已在此之前完成，应用启动节奏不受影响
    if (mode !== 'dry-run' && flow.clock && flow.clock.install === true) {
      if (typeof executor.clockInstall !== 'function') {
        await closeHandle()
        return finishEnvFailure([{ check: 'executor.clockInstall (' + adapter.name + ')', ok: false, hint: '当前执行器不支持假时钟 op（clockInstall）' }], '当前执行器不支持假时钟')
      }
      try {
        await executor.clockInstall(flow.clock as ClockInstallStep)
      } catch (err: unknown) {
        await closeHandle()
        const message = stripAnsi(errorMessageOf(err)).trim() || '假时钟安装失败'
        return finishEnvFailure([{ check: 'executor.clockInstall (' + adapter.name + ')', ok: false, hint: message }], message)
      }
    }

    const vars: Record<string, unknown> = Object.create(null)
    // V3 R7：运行时 --param k=v 注入流程变量（inline flow 的 ${var} 插值来源之一，与步骤库展开同源）
    if (params && typeof params === 'object') {
      for (const key of Object.keys(params)) {
        if (Object.prototype.hasOwnProperty.call(params, key)) vars[key] = String(params[key])
      }
    }
    const screenshots: string[] = []
    const ctx: StepContext = {
      waitTimeout: flow.waitTimeout !== undefined ? flow.waitTimeout : C.DEFAULT_WAIT_TIMEOUT_MS,
      flowBaseUrl: flow.baseUrl,
      adapterBaseUrl: handle.baseUrl !== undefined ? handle.baseUrl : adapter.baseUrl,
      // flow 级默认 frame（V3 R1）：op 级 frame 覆盖；undefined = 主 frame（行为与旧版一致）
      frameDefault: flow.frame,
      flowName,
      flowOutDir,
      cwd,
      mode,
      screenshots,
    }
    // V4 F4：顶层 initScripts——步骤执行前逐条 addInitScript（导航前主世界生效，goto 刷新不丢）；
    // .js 结尾的项按文件读（相对 cwd），其余内联；dry-run 不注入
    if (mode !== 'dry-run' && Array.isArray(flow.initScripts) && flow.initScripts.length) {
      if (typeof executor.addInitScript !== 'function') {
        await closeHandle()
        return finishEnvFailure([{ check: 'executor.addInitScript (' + adapter.name + ')', ok: false, hint: '当前执行器不支持 initScript 注入（addInitScript）' }], '当前执行器不支持 initScript 注入')
      }
      for (let i = 0; i < flow.initScripts.length; i += 1) {
        const item = flow.initScripts[i]
        try {
          await executor.addInitScript!(typeof item === 'string' && item.trim().endsWith('.js') ? ({ file: item } as AddInitScriptStep) : ({ js: item } as AddInitScriptStep), ctx)
        } catch (err: unknown) {
          await closeHandle()
          const message = stripAnsi(errorMessageOf(err)).trim() || 'initScript 注入失败'
          return finishEnvFailure([{ check: 'initScripts[' + i + '] (' + adapter.name + ')', ok: false, hint: message }], message)
        }
      }
    }
    const allOps: Array<{ op: FlowStep; phase: StepPhase }> = []
    for (const op of flow.setup || []) allOps.push({ op, phase: 'setup' })
    for (const op of flow.steps) allOps.push({ op, phase: 'steps' })
    // 用例预期结果检查（expectedChecks）：步骤跑完后自动执行，全部通过才算用例通过
    for (const op of expectedChecks) allOps.push({ op: op as unknown as FlowStep, phase: 'expected' })
    const stopOnFailure = flow.stopOnFailure !== false
    const dryRunState: DryRunState | null = mode === 'dry-run' ? { hadZeroMatchDispatch: false, pending: [] } : null

    if (live) {
      live.attach({
        executor,
        ctx,
        vars,
        runOp: async (op: FlowStep) => {
          let resolvedOp: FlowStep
          try {
            resolvedOp = interpolateStep(op as unknown as Record<string, unknown>, vars) as unknown as FlowStep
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

    const steps: StepRecord[] = []
    const stalledRecords: StallRecord[] = []
    let failedStep: number | null = null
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
        const record: StepRecord = { index, op: op.op, ok: result.ok, ms: result.ms, detail: result.detail, phase }
        // F5 provenance：use 展开产出的步骤带节点溯源（报告数据档分组 / probe 配方标注；判定语义零变化）
        const prov: StepProvenance | undefined = provenanceByIndex[index]
        if (prov && prov.use) {
          record.use = prov.use
          record.useSeq = prov.seq
          record.useParams = { ...prov.params }
          if (prov.meta) record.useMeta = prov.meta
        }
        // V3 R10：expected 检查项的可读结论随步进记录（label 优先展示，原始 detail 折叠）
        if (phase === 'expected') {
          const eop = op as { label?: unknown; message?: unknown }
          if (typeof eop.label === 'string' && eop.label.trim()) record.label = eop.label
          if (typeof eop.message === 'string' && eop.message.trim()) record.message = eop.message
        }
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
      // V4 F2：收尾前先把 mock hold 未释放的挂起请求统一放行（防进程悬挂），条目标 released:false
      try { if (typeof executor.flushHeldRequests === 'function') await executor.flushHeldRequests() } catch (_flushErr) { /* 放行失败不掩盖主结果 */ }
      await waitForNetworkSettle(executor, networkSettleTimeoutMs)

      let finalShot: string | null = null
      try {
        const abs = path.join(flowOutDir, 'final.png')
        await executor.screenshotTo(abs, { fullPage: true })
        finalShot = toRelPosix(cwd, abs)
        screenshots.push(finalShot)
      } catch (_shotErr) { /* 终态截图失败不掩盖主结果 */ }

      const traceRel = await finishTrace()

      let network: { total: number; requests: RequestSummary[] } = { total: 0, requests: [] }
      let consoleErrors: ConsoleErrorEntry[] = []
      try { network = executor.getNetworkSummary() } catch (_err) { /* ignore */ }
      try { consoleErrors = executor.getConsoleErrors() } catch (_err) { /* ignore */ }

      // 页面加载性能素材（perf 方案 F3 + V2 F-B）：flow 带 perf 才取（dispose 前取，页面关闭后
      // evaluate 不可用）。V2 起 getPerf 收尾统一采一次交互指标（async evaluate），交互超预算时
      // perfReportFieldOf 已把 violations 挂进 perf.interaction——这里据此把 pass 翻失败
      // （交互预算无步骤可归，不占 failedStep，exit 1 不新增退出码）
      let perfField: ReturnType<typeof perfReportFieldOf>
      if (flowUsesPerf(flow) && typeof executor.getPerf === 'function') {
        try { perfField = perfReportFieldOf(flow, await executor.getPerf()) } catch (_perfErr) { /* perf 报告字段失败不影响运行结论 */ }
      }
      let interactionBudgetViolated = false
      if (perfField && perfField.interaction && Array.isArray(perfField.interaction.violations) && perfField.interaction.violations.length) {
        interactionBudgetViolated = true
      }
      // 节流仿真署名（perf V2 方案 F-A）：声明了 throttle 才出现（报告性能数据必须能对上档位）
      const throttleField = throttleSpecOf(flow)

      // SPA 软导航素材（方案 F3）：flow 带 transition 才取；无 transition（全失败在前）报告零变化
      let transitionsField: TransitionEntry[] | undefined
      if (flowUsesTransitions(flow) && typeof executor.getTransitions === 'function') {
        try {
          const rawTransitions = executor.getTransitions()
          if (rawTransitions && Array.isArray(rawTransitions.transitions) && rawTransitions.transitions.length) {
            transitionsField = rawTransitions.transitions
          }
        } catch (_trErr) { /* transitions 报告字段失败不影响运行结论 */ }
      }

      try { if (typeof executor.dispose === 'function') executor.dispose() } catch (_disposeErr) { /* ignore */ }
      await closeHandle()
      await closeLive()

      // --video：适配器在 close() 里把录制归位为 <outDir>/video.webm（Electron 适配器不支持，文件不存在则保持 null）
      let videoRel: string | null = null
      if (video === true) {
        try {
          const videoAbs = path.join(flowOutDir, 'video.webm')
          if (fs.existsSync(videoAbs)) videoRel = toRelPosix(cwd, videoAbs)
        } catch (_videoErr) { /* 检测失败按无视频处理 */ }
      }

      const durationMs = Date.now() - runStart
      const pass = failedStep === null && !envFailed && !stoppedByControl && !interactionBudgetViolated
      // 场景类型（V3 R14）：声明优先，未声明按 op 集合推断；两者皆空不进报告（旧 flow 形状不变）
      const scenarioTypes = resolveScenarioTypes(flow)
      const baseUrlForReport = handle.baseUrl !== undefined ? handle.baseUrl : adapter.baseUrl
      // 网络断言板块（V3 R3）：flow 用了网络断言能力才带 requestSequence（旧 flow 报告形状不变）
      let requestSequence: RequestSequence | undefined = undefined
      if (flowUsesNetworkAssertions(flow) && typeof executor.getRequestSequence === 'function') {
        try {
          const raw = await executor.getRequestSequence()
          if (raw && (raw.entries || raw.mocks)) {
            // 次数断言（count / atMost / not）进网络板块检查表：重试次数要求可和重试时间轴对照看
            const requestExpectedOf = (op: RequestStep): Record<string, unknown> => ({
              urlPattern: op.urlPattern,
              ...(op.method !== undefined ? { method: op.method } : {}),
              ...(op.status !== undefined ? { status: op.status } : {}),
              ...(op.count !== undefined ? { count: op.count } : {}),
              ...(op.atMost !== undefined ? { atMost: op.atMost } : {}),
              ...(op.not === true ? { not: true } : {}),
            })
            const netChecks = steps
              .filter((s: StepRecord) => {
                if (s.phase === 'expected' && ['order', 'forbid', 'paramDep', 'responseOrder'].includes(s.op)) return true
                if (s.op === 'apiAssert') return true
                const def: FlowStep | null = allOps[s.index] ? allOps[s.index].op : null
                return s.op === 'request' && !!def && ((def as RequestStep).count !== undefined || (def as RequestStep).atMost !== undefined || (def as RequestStep).not === true)
              })
              .map((s: StepRecord) => {
                const def: FlowStep | null = allOps[s.index] ? allOps[s.index].op : null
                const expected = s.expected !== undefined
                  ? s.expected
                  : (s.op === 'request' && def ? requestExpectedOf(def as RequestStep) : undefined)
                return {
                  op: s.op,
                  ok: s.ok,
                  ...(s.label ? { label: s.label } : {}),
                  ...(s.message ? { message: s.message } : {}),
                  ...(s.detail ? { detail: s.detail } : {}),
                  ...(s.reason ? { reason: s.reason } : {}),
                  ...(expected !== undefined ? { expected } : {}),
                  ...(s.actual !== undefined ? { actual: s.actual } : {}),
                }
              })
            requestSequence = buildRequestSequence({
              entries: raw.entries || [],
              mocks: raw.mocks || [],
              checks: netChecks,
              environment: {
                ...(baseUrlForReport ? { targetUrl: redactUrl(String(baseUrlForReport)) } : {}),
                ...(shared.envLabel ? { envLabel: String(shared.envLabel) } : {}),
                ...(Array.isArray(shared.stepLibraryFiles) && shared.stepLibraryFiles.length ? { stepLibraryFiles: shared.stepLibraryFiles } : {}),
              },
            })
          }
        } catch (_seqErr) { /* 报告字段失败不影响运行结论 */ }
      }
      // 接口契约文档素材（契约方案 P2）：requestSequence 分支已等 capture 落定，这里取回内存 exchanges
      let trafficExchanges: TrafficExchange[] | undefined
      try {
        if (typeof executor.getTrafficExchanges === 'function') trafficExchanges = executor.getTrafficExchanges()
      } catch (_trafficErr) { /* 取不到按无契约文档处理 */ }
      const report = buildReport({
        flow,
        target: flow.target || adapter.name,
        pass,
        env: envFailed,
        mode,
        envChecks: skipPreflight ? [skipCheck] : [],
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
        requestSequence,
        // 页面加载性能（perf 方案 F3）：按需出现，不带 perf 的旧 flow 报告形状零变化
        ...(perfField ? { perf: perfField } : {}),
        // 节流仿真署名（perf V2 方案 F-A）：声明了 throttle 才出现（报告性能数据必须能对上档位）
        ...(throttleField ? { throttle: throttleField } : {}),
        // SPA 软导航（方案 F3）：按需出现，不带 transition 的旧 flow 报告形状零变化
        ...(transitionsField ? { transitions: transitionsField } : {}),
        // V3 单C R6/R14：环境标识 / 登录态来源 / 场景类型（按需出现）
        ...(reportName ? { reportName } : {}),
        ...(shared.envLabel ? { envLabel: String(shared.envLabel) } : {}),
        baseUrl: baseUrlForReport ? redactUrl(String(baseUrlForReport)) : undefined,
        ...(authSource ? { authSource: String(authSource) } : {}),
        // V3 R8：报告只记注入头名，值打码（buildReport 统一脱敏）
        ...(Array.isArray(extraHeaders) && extraHeaders.length ? { extraHeaders: redactHeadersForReport(extraHeaders) } : {}),
        ...(scenarioTypes.length ? { scenarioTypes } : {}),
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
      return { report, exitCode, control: controlInfo, ...(Array.isArray(trafficExchanges) && trafficExchanges.length ? { trafficExchanges } : {}) }
    } catch (err) {
      // 兜底：非预期异常时也尽量落 trace 并收掉执行器与页面，避免残留进程
      await finishTrace()
      try { if (typeof executor.dispose === 'function') executor.dispose() } catch (_disposeErr) { /* ignore */ }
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
 * options: { adapter, cwd?, outDir?, group?（V2 需求分组：slug | 'tmp'；缺省不分组走 V1 布局）, mode?='batch', keep?, repeat?, heartbeatMs?, retryDelayMs?,
 *            trace?, storageState?（登录态文件注入，V2）, saveState?（跑完存登录态，V2）,
 *            controlPort?, onControlReady?, stream?=process.stdout, executorFactory?（测试注入）}
 * 返回 { report, exitCode, reportPath, livePath, flowOutDir, runs, control? }。
 */
async function runFlow(flow: FlowDefinition, options: RunFlowOptions = {}): Promise<RunFlowResult> {
  const adapter = options.adapter
  if (!adapter || typeof adapter.launch !== 'function') {
    throw new Error('runFlow: 缺少 adapter（需传入 defineAdapter 的返回值）')
  }
  const validation = validateFlow(flow, {
    // anyTarget 适配器（远程线）不绑定具体项目，flow.target 不做一致性校验（保留作报告标签）
    adapterName: adapter.anyTarget ? undefined : adapter.name,
    adapterHasCastLocale: typeof adapter.castLocale === 'function',
    // V3 R7：--param 提供的键在校验期视为已定义变量（inline flow 缺口补齐）
    paramKeys: options.params && typeof options.params === 'object' ? Object.keys(options.params) : [],
  })
  if (!validation.ok) throw new FlowValidationError(validation.errors)

  const mode: RunMode = options.mode || 'batch'
  if (!['batch', 'dry-run', 'live'].includes(mode)) {
    throw new SmokeError('invalid-mode', '未知运行模式: ' + mode + '（支持 batch / dry-run / live）')
  }

  const repeatCount = options.repeat === undefined ? C.DEFAULT_REPEAT : Number(options.repeat)
  if (!Number.isInteger(repeatCount) || repeatCount < 1) {
    throw new Error('runFlow: repeat 必须是 ≥1 的整数')
  }
  // V3 R6：--report-name 作报告文件基名（JSON + HTML），必须安全文件名；缺省沿用 flow 名
  const reportName = options.reportName === undefined || options.reportName === null ? undefined : String(options.reportName)
  if (reportName !== undefined && !SAFE_FILE_NAME_RE.test(reportName)) {
    throw new Error('runFlow: reportName 必须匹配 [A-Za-z0-9][A-Za-z0-9._-]*（作输出文件名）')
  }
  if (options.envLabel !== undefined && options.envLabel !== null && (typeof options.envLabel !== 'string' || !options.envLabel.trim())) {
    throw new Error('runFlow: envLabel 必须是非空字符串')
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
  // V2 需求分组：options.group 由入口（CLI / MCP）按 flow 源路径推导（flowGroup.cts 单源）；
  // 给了落 <outDir>/<group>/<flow>/（flows 根目录的临时 flow 组名 tmp；需求子目录 flow 组名 = 目录 slug），
  // 不给（库调用 / testbed）维持 V1 布局 <outDir>/<flow>/。
  const group = options.group === undefined || options.group === null ? null : String(options.group)
  if (group !== null && !isValidGroupName(group)) {
    throw new Error('runFlow: group 必须匹配 [A-Za-z0-9][A-Za-z0-9._-]*（需求 slug 或 tmp）: ' + group)
  }
  // 2026-12-24 按页面（flow）分文件夹：报告 / 事件流 / HTML / 契约文档 / 日志与截图同收一个 flow 文件夹
  const flowOutDir = group ? path.join(outDir, group, flowName) : path.join(outDir, flowName)
  // V3 R6：报告文件基名可由 --report-name 覆盖（同 flow 多环境产出独立报告不互相覆盖）
  const reportBase = reportName || flowName
  const reportPath = path.join(flowOutDir, reportBase + '.json')
  const livePath = path.join(flowOutDir, reportBase + '.live.jsonl')
  const keep = !!options.keep
  const heartbeatMs = options.heartbeatMs === undefined ? C.DEFAULT_HEARTBEAT_MS : Number(options.heartbeatMs)
  const retryDelayMs = options.retryDelayMs === undefined ? C.DEFAULT_RETRY_DELAY_MS : Number(options.retryDelayMs)
  const stream = options.stream === undefined ? process.stdout : options.stream
  const customFactory = typeof options.executorFactory === 'function' ? options.executorFactory : null
  const executorFactory = customFactory || ((args: unknown) => (require('../executors/playwright.cjs') as { createPlaywrightExecutor: (a: unknown) => SmokeExecutor }).createPlaywrightExecutor(args))

  fs.mkdirSync(flowOutDir, { recursive: true })
  // 网络断言流量落盘（契约方案）：run 开始前清空旧 traffic/ 与旧契约文档，避免混入上次流量；--repeat 每遍独立 run-<n> 子目录
  if (flowUsesTrafficCapture(flow)) clearTrafficDir(path.join(flowOutDir, 'traffic'))
  if (flowUsesApiContract(flow)) {
    for (const suffix of ['.api.json', '.api.html']) {
      try { fs.rmSync(path.join(flowOutDir, reportBase + suffix), { force: true }) } catch (_err) { /* ignore */ }
    }
  }
  // 自定义选择器引擎必须在页面创建前注册（先于 adapter.launch）
  if (!customFactory) {
    await require('../executors/playwright.cjs').ensureSelectorEngines()
  }

  // V3 R8：--header 注入（数组 [{name,value}] 或对象 { Name: value }）；值只进 context，报告只记头名
  let extraHeaders: Array<{ name: string; value: string }> = []
  if (Array.isArray(options.extraHeaders)) {
    extraHeaders = options.extraHeaders
      .filter((h: { name?: unknown; value?: unknown }) => h && typeof h.name === 'string' && h.name.trim())
      .map((h: { name?: unknown; value?: unknown }) => ({ name: String(h.name), value: String(h.value == null ? '' : h.value) }))
  } else if (options.extraHeaders && typeof options.extraHeaders === 'object') {
    const headerRecord = options.extraHeaders as Record<string, string>
    extraHeaders = Object.keys(headerRecord).map((name) => ({ name, value: String(headerRecord[name]) }))
  }
  // V3 R8：--storage-state 可为文件路径或 `env:<变量名>`（内容来自环境变量，只在内存交给 Playwright）
  let storageStateOption: unknown = options.storageState
  let authSource: string | undefined
  if (typeof options.storageState === 'string' && options.storageState.startsWith('env:')) {
    const resolved = resolveStorageStateArg(options.storageState, options.env || process.env)
    if (!resolved || !resolved.ok) throw new Error('runFlow: ' + (resolved && resolved.error ? resolved.error : '--storage-state 解析失败'))
    let parsed: unknown
    try {
      parsed = JSON.parse(resolved.content || '')
    } catch (err: unknown) {
      throw new Error('runFlow: --storage-state 环境变量 ' + resolved.ref + ' 的内容不是合法 JSON: ' + errorMessageOf(err))
    }
    storageStateOption = parsed
    authSource = resolved.authSource
  } else if (options.storageState) {
    storageStateOption = path.resolve(cwd, options.storageState as string)
    authSource = 'storage-state: ' + toRelPosix(cwd, storageStateOption as string)
  }
  const shared: RunFlowSharedContext = {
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
    storageState: storageStateOption,
    saveState: options.saveState,
    controlPort: options.controlPort,
    onControlReady: options.onControlReady,
    closeTimeoutMs: options.closeTimeoutMs,
    networkSettleTimeoutMs: options.networkSettleTimeoutMs,
    envLabel: options.envLabel,
    stepLibraryFiles: options.stepLibraryFiles,
    stepProvenance: options.stepProvenance,
    reportName,
    authSource,
    // V3 R7/R8/R9：运行时参数 / 注入请求头 / 跳过预检
    params: options.params && typeof options.params === 'object' ? options.params : undefined,
    extraHeaders,
    skipPreflight: options.skipPreflight === true,
  }
  const runs: ExecuteRunResult[] = []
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

  let finalReport: RunReport
  let exitCode: 0 | 1 | 2
  if (repeatCount === 1 && runs.length === 1) {
    finalReport = runs[0].report
    exitCode = runs[0].exitCode
  } else {
    const combined = combineRepeatReports(
      runs.map((run) => ({ report: run.report, exitCode: run.exitCode })),
      repeatCount,
    ) as { report: RunReport; exitCode: 0 | 1 | 2 }
    finalReport = combined.report
    exitCode = combined.exitCode
  }
  writeReport(finalReport, reportPath)
  // P5b：--report 渲染自包含 HTML 报告（派生件；失败不影响运行结论）。胶水在 lib/reportFile.cjs（P6 与功能聚合共用）
  // 导出模板方案 V2 双产物：主文件 <base>.report.html 按 --report-style 渲染，姊妹文件另一版式，页面互链跳转
  // （P1 原契约「版式替换不新增文件」随之更新：--report 现在产出主报告 + 姊妹报告两个 HTML）
  const resolveExportColumns = (rowMode: 'detail' | 'summary') => {
    const { resolveColumns } = require('../lib/reportExport.cjs') as { resolveColumns: (keys: unknown, rowMode: 'detail' | 'summary') => { ok: boolean; error?: string; columns?: unknown[] } }
    if (options.reportColumns !== undefined && options.reportColumns !== null) {
      const resolved = resolveColumns(options.reportColumns, rowMode)
      if (!resolved.ok) throw new Error('列配置无效: ' + resolved.error)
      return resolved.columns
    }
    if (Array.isArray(options.exportConfigColumns) && options.exportConfigColumns.length) {
      return options.exportConfigColumns
    }
    // 加载性能列（perf 方案 F3）：reportOptional 列按报告数据在缺省列集里显隐（无 perf 不出现）
    const resolved = resolveColumns(availableColumnKeys(rowMode, finalReport), rowMode)
    if (!resolved.ok) throw new Error('列配置无效: ' + resolved.error)
    return resolved.columns
  }
  if (options.reportHtml === true) {
    try {
      if (options.reportStyle === 'data-table') {
        const { buildRows } = require('../lib/reportExport.cjs') as { buildRows: (report: RunReport, rowMode: 'detail' | 'summary') => unknown[] }
        const { renderDataTableHtml } = require('../lib/exportHtml.cjs')
        const rowMode = options.reportRows === 'summary' ? 'summary' : 'detail'
        const html = renderDataTableHtml(finalReport, {
          cwd,
          columns: resolveExportColumns(rowMode),
          rows: buildRows(finalReport, rowMode),
          rowMode,
          reportBase,
          generatedAt: new Date().toISOString(),
          siblingHref: reportBase + '.report.full.html',
        })
        fs.writeFileSync(path.join(flowOutDir, reportBase + '.report.html'), html, 'utf8')
        // 姊妹完整报告（互链回数据表）
        require('../lib/reportFile.cjs').writeRunReportHtml(finalReport, {
          cwd, outDir: flowOutDir,
          targetName: reportBase + '.report.full.html',
          tableHref: reportBase + '.report.html',
        })
      } else {
        require('../lib/reportFile.cjs').writeRunReportHtml(finalReport, {
          cwd, outDir: flowOutDir,
          tableHref: reportBase + '.report.table.html',
        })
        // 姊妹数据表（localStorage 键用独立 base，与主报告互不覆盖）
        const { buildRows } = require('../lib/reportExport.cjs') as { buildRows: (report: RunReport, rowMode: 'detail' | 'summary') => unknown[] }
        const { renderDataTableHtml } = require('../lib/exportHtml.cjs')
        const rowMode = options.reportRows === 'summary' ? 'summary' : 'detail'
        const html = renderDataTableHtml(finalReport, {
          cwd,
          columns: resolveExportColumns(rowMode),
          rows: buildRows(finalReport, rowMode),
          rowMode,
          reportBase: reportBase + '.report.table',
          generatedAt: new Date().toISOString(),
          siblingHref: reportBase + '.report.html',
        })
        fs.writeFileSync(path.join(flowOutDir, reportBase + '.report.table.html'), html, 'utf8')
      }
    } catch (reportErr: unknown) {
      // 渲染失败不影响运行结论，但不再静默——stderr 一行提示供排查（报告 JSON 照常落盘）
      process.stderr.write('[smoke-run] HTML 报告渲染失败（不影响运行结论，仅缺 .report.html）: '
        + errorMessageOf(reportErr) + '\n')
    }
  }
  // 接口契约文档（契约方案 P2）：flow 含 api op 就生成（失败 / 中止也产；--repeat 以第一遍为主体），
  // 产物 <outDir>/<flow>/<base>.api.json + <base>.api.html（与报告同文件夹，报告服务静态可读）。渲染失败不影响运行结论。
  let apiDocFiles: { jsonPath: string; htmlPath: string } | undefined
  if (flowUsesApiContract(flow) && runs[0] && Array.isArray(runs[0].trafficExchanges)) {
    try {
      const doc = buildApiContractDoc({
        flow,
        exchanges: runs[0].trafficExchanges,
        steps: finalReport.steps,
        meta: { runIndex: 1, runTotal: repeatCount },
      })
      apiDocFiles = writeApiContractFiles(doc, { outDir: flowOutDir, baseName: reportBase })
    } catch (_apiDocErr) { /* 契约文档失败不影响运行结论 */ }
  }
  return {
    report: finalReport,
    exitCode,
    reportPath,
    livePath,
    flowOutDir,
    runs,
    control: runs[0] ? runs[0].control : undefined,
    ...(apiDocFiles ? { apiDocFiles } : {}),
  }
}

export { runFlow }
