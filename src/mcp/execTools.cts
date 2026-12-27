/**
 * MCP 工具层 · 执行面（P2 + V3 等待汇报，按功能分块）。
 * smoke_run_flow（后台进程 + 句柄）/ smoke_wait_flow（等到 done / 异常退出 / 超时并汇报）/ smoke_feature_report。
 */

import fs from 'node:fs'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { McpToolError } from './protocol.cjs'
import { maskHeaderArgument } from '../lib/headers.cjs'
import {
  FLOWS_DIR,
  OUT_DIR,
  isSafeFlowName,
  toPosix,
  resolveWithinCwd,
  flowOutFile,
  canonicalFlowName,
  canonicalFlowNameFromRel,
} from './paths.cjs'
import { groupOfFlowPath } from '../lib/flowGroup.cjs'
import {
  RUN_BIN,
  FEATURE_BIN,
  RUN_EXIT_WAIT_MS,
  FEATURE_DEFAULT_TIMEOUT_MS,
  DONE_SCAN_TAIL_BYTES,
  WAIT_DEFAULT_TIMEOUT_MS,
  WAIT_MAX_TIMEOUT_MS,
  WAIT_DEFAULT_POLL_MS,
  WAIT_MAX_EVENTS,
  artifactAddress,
  pageBaseUrlOf,
  readJsonFile,
  eventsFileHasDone,
  runStatusOf,
  waitForRunExit,
  findExistingFlowOutFile,
} from './shared.cjs'
import { readBoolArg, readReportNameArg, readStepsArg, buildRunCliArgs } from './args.cjs'
import { readEvents } from './readTools.cjs'
import type { McpToolArgs, McpCtx, McpReportState, McpRunRecord, McpRunState, McpEventsResult, McpArtifactAddress, McpRunStatus } from '../types/internal.cjs'

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** 命令回显脱敏：--header 的值一律显示为 ***（报告 / 事件流同款口径）。 */
function maskCommandForDisplay(cliArgs: string[]): string[] {
  const out = cliArgs.slice()
  for (let i = 0; i < out.length - 1; i += 1) {
    if (out[i] !== '--header') continue
    out[i + 1] = maskHeaderArgument(out[i + 1])
  }
  return out
}

/** done 事件面（waitFlow 摘要回传）。 */
type McpDoneEvent = { type: 'done' } & Record<string, unknown>

/** 事件流尾部找最后一条 done 事件（事件数超 WAIT_MAX_EVENTS 被截断时兜底取摘要）。 */
function findLastDoneEvent(abs: string): McpDoneEvent | null {
  try {
    const stat = fs.statSync(abs)
    if (!stat.size) return null
    const len = Math.min(stat.size, DONE_SCAN_TAIL_BYTES)
    const fd = fs.openSync(abs, 'r')
    try {
      const buf = Buffer.alloc(len)
      fs.readSync(fd, buf, 0, len, stat.size - len)
      const lines = buf.toString('utf8').split(/\r?\n/).reverse()
      for (const line of lines) {
        if (!line.includes('"done"')) continue
        try {
          const event = JSON.parse(line) as McpDoneEvent
          if (event && event.type === 'done') return event
        } catch (_err) { /* 半行跳过 */ }
      }
      return null
    } finally {
      fs.closeSync(fd)
    }
  } catch (_err) {
    return null
  }
}

/**
 * V3 补齐：smoke_wait_flow——一次调用等待事件流出现 done（或 tracked run 异常退出 / 超时），
 * 返回从 offset 起的增量事件 + done 摘要 + 报告摘要（含可打开地址）。拉模式下的「准推送」：
 * 避免 AI 反复多轮轮询 smoke_read_events；超时返回 timedOut:true 与 nextOffset 可续等。
 */
async function waitFlow(args: McpToolArgs, ctx: McpCtx, runState?: McpRunState | null, reportState?: McpReportState | null): Promise<Record<string, unknown>> {
  const cwd = ctx.cwd
  if (args.flow !== undefined && args.path !== undefined) throw new McpToolError('flow 与 path 只能给一个')
  if (args.flow === undefined && args.path === undefined) throw new McpToolError('需要 flow（名）或 path（cwd 内相对路径）参数之一')
  const offset = args.offset === undefined ? 0 : Number(args.offset)
  if (!Number.isInteger(offset) || offset < 0) throw new McpToolError('offset 需要 ≥0 的整数（字节游标）')
  const timeoutMs = args.timeoutMs === undefined ? WAIT_DEFAULT_TIMEOUT_MS : Number(args.timeoutMs)
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > WAIT_MAX_TIMEOUT_MS) {
    throw new McpToolError('timeoutMs 需要 1000–' + WAIT_MAX_TIMEOUT_MS + ' 的整数毫秒')
  }
  const pollIntervalMs = args.pollIntervalMs === undefined ? WAIT_DEFAULT_POLL_MS : Number(args.pollIntervalMs)
  if (!Number.isInteger(pollIntervalMs) || pollIntervalMs < 50 || pollIntervalMs > 5000) {
    throw new McpToolError('pollIntervalMs 需要 50–5000 的整数毫秒')
  }
  const trackedRun = runState && args.flow !== undefined ? runState.latestByFlow.get(args.flow as string) ?? null : null
  let target: { ok: true; abs: string; rel: string } | { ok: false; error: string }
  if (args.flow !== undefined) {
    target = trackedRun && trackedRun.eventsRel ? resolveWithinCwd(cwd, trackedRun.eventsRel) : flowOutFile(cwd, args.flow, '.live.jsonl')
    if (!target.ok) throw new McpToolError(target.error)
  } else {
    target = resolveWithinCwd(cwd, args.path)
    if (!target.ok) throw new McpToolError(target.error)
  }
  if (!trackedRun && args.flow !== undefined && !fs.existsSync(target.abs)) {
    // 旧布局兼容链：V1 一页一夹 → V0 平铺（只读）
    const legacy = findExistingFlowOutFile(cwd, String(args.flow), '.live.jsonl')
    if (legacy) target = legacy
  }
  if (!trackedRun && !fs.existsSync(target.abs)) {
    throw new McpToolError('事件流不存在: ' + target.rel + '（还没跑过？batch/live 都会写这个文件）')
  }

  const started = Date.now()
  const deadline = started + timeoutMs
  let currentOffset = offset
  const events: McpEventsResult['events'] = []
  let hasDone = false
  let timedOut = false
  let doneEvent: McpDoneEvent | null = null
  for (;;) {
    while (events.length < WAIT_MAX_EVENTS) {
      const delta = (args.flow !== undefined
        ? readEvents({ flow: args.flow, offset: currentOffset, limit: Math.max(1, WAIT_MAX_EVENTS - events.length) }, ctx, runState)
        : readEvents({ path: target.rel, offset: currentOffset, limit: Math.max(1, WAIT_MAX_EVENTS - events.length) }, ctx, runState)
      ) as McpEventsResult
      currentOffset = delta.nextOffset
      if (Array.isArray(delta.events) && delta.events.length) events.push(...delta.events)
      if (delta.hasDone) {
        hasDone = true
        doneEvent = (delta.events || []).find((event) => event && event.type === 'done') || null
        if (!doneEvent) doneEvent = (events.find((event) => event && event.type === 'done') || { type: 'done' }) as McpDoneEvent
        break
      }
      if (!delta.truncated) break
    }
    if (hasDone) break
    // tracked run 未落 done 就退出（校验失败 / 异常退出）：不用等满超时，直接返回带 logTail 的状态
    if (trackedRun && !trackedRun.alive && !eventsFileHasDone(target.abs)) break
    const remaining = deadline - Date.now()
    if (remaining <= 0) {
      timedOut = true
      break
    }
    await sleep(Math.min(pollIntervalMs, remaining))
  }
  // done 事件先于报告落盘：等后台 run 子进程退出（≤5s）再读报告摘要
  if (hasDone && (!doneEvent || typeof doneEvent.pass !== 'boolean')) {
    doneEvent = findLastDoneEvent(target.abs) || doneEvent || ({ type: 'done' } as McpDoneEvent)
  }
  if (hasDone && trackedRun && trackedRun.alive) await waitForRunExit(trackedRun, RUN_EXIT_WAIT_MS)

  let report: Record<string, unknown> | null = null
  if (hasDone) {
    let reportRel: string | null = null
    if (trackedRun && trackedRun.reportRel) reportRel = trackedRun.reportRel
    else if (args.flow !== undefined) {
      const out = flowOutFile(cwd, args.flow, '.json')
      if (out.ok) reportRel = out.rel
    } else if (target.rel.endsWith('.live.jsonl')) {
      reportRel = target.rel.slice(0, -'.live.jsonl'.length) + '.json'
    }
    if (reportRel) {
      let resolved = resolveWithinCwd(cwd, reportRel)
      if (resolved.ok && !fs.existsSync(resolved.abs) && args.flow !== undefined) {
        const legacy = findExistingFlowOutFile(cwd, String(args.flow), '.json')
        if (legacy) resolved = legacy
      }
      if (resolved.ok && fs.existsSync(resolved.abs)) {
        try {
          const full = readJsonFile(resolved.abs, '报告') as Record<string, unknown>
          if (reportState) await reportState.ensure()
          const address: McpArtifactAddress = artifactAddress(cwd, resolved.rel, reportState)
          let reportHtml: McpArtifactAddress | null = null
          if (resolved.rel.endsWith('.json')) {
            const htmlRel = resolved.rel.slice(0, -'.json'.length) + '.report.html'
            if (fs.existsSync(path.resolve(cwd, htmlRel.split('/').join(path.sep)))) {
              reportHtml = artifactAddress(cwd, htmlRel, reportState)
            }
          }
          report = {
            pass: !!full.pass,
            env: !!full.env,
            failedStep: full.failedStep === undefined ? null : full.failedStep,
            durationMs: full.durationMs,
            reportPath: resolved.rel,
            address,
            reportHtml,
            reportHtmlHint: reportHtml ? null : '未找到同名 .report.html：需要 HTML 报告时用 report: true 重跑',
            pageBaseUrl: pageBaseUrlOf(reportState),
          }
        } catch (_err) { report = null }
      }
    }
  }

  const result: Record<string, unknown> = {
    path: target.rel,
    events,
    nextOffset: currentOffset,
    hasDone,
    timedOut,
    waitedMs: Date.now() - started,
  }
  if (doneEvent) result.done = doneEvent
  if (report) result.report = report
  if (trackedRun) {
    const status: McpRunStatus | null = runStatusOf(trackedRun, hasDone)
    if (status) result.run = status
  }
  if (timedOut) result.next = '仍在运行；可带 offset=' + currentOffset + ' 再调 smoke_wait_flow 继续等'
  else if (hasDone) result.next = '已结束；报告摘要见 report，完整报告用 smoke_read_report({ flow }) 或按 reportPath 读取（或 smoke_read_report({ path: reportPath })）'
  else if (trackedRun && !trackedRun.alive) result.next = '后台 run 未落 done 即退出；看 run.logTail / logPath 定位失败原因（flow 校验失败或环境起不来）'
  return result
}

/**
 * 后台跑一条 flow：spawn bin/run.cjs（detached，events 自己落 <outDir>/<组名|tmp>/<flow>/<base>.live.jsonl，
 * stderr 重定向到同文件夹 <base>.run.log），立即返回 run 句柄；客户端用 smoke_read_events 轮询到
 * done，再用 smoke_read_report 取报告。同一 flow 已有存活的 run 时拒绝（共用同一组 smoke-out 产物）。
 */
async function startRun(args: McpToolArgs, ctx: McpCtx, runState?: McpRunState | null, reportState?: McpReportState | null): Promise<Record<string, unknown>> {
  const cwd = ctx.cwd
  const { cliArgs: targetArgs, flow, common } = buildRunCliArgs(args, cwd)
  const reportName = readReportNameArg(args.reportName)
  const report = readBoolArg(args.report, 'report')
  const trace = readBoolArg(args.trace, 'trace')
  const video = readBoolArg(args.video, 'video')
  const requireSteps = readBoolArg(args.requireSteps, 'requireSteps')
  // 导出模板方案 P1：版式 / 列默认集 / 行粒度（校验在 bin/run.cjs，这里只做透传前的形状检查）
  let reportStyle: string | null = null
  if (args.reportStyle !== undefined && args.reportStyle !== null && args.reportStyle !== '') {
    if (typeof args.reportStyle !== 'string') throw new McpToolError('reportStyle 需要字符串（full / data-table）')
    reportStyle = args.reportStyle
  }
  let reportColumns: string[] | null = null
  if (args.reportColumns !== undefined && args.reportColumns !== null) {
    if (!Array.isArray(args.reportColumns) || (args.reportColumns as unknown[]).some((item) => typeof item !== 'string' || !String(item).trim())) {
      throw new McpToolError('reportColumns 需要列键字符串数组（如 ["flow","pass","durationMs"]）')
    }
    reportColumns = (args.reportColumns as string[]).map((item) => item.trim())
  }
  let reportRows: string | null = null
  if (args.reportRows !== undefined && args.reportRows !== null && args.reportRows !== '') {
    if (args.reportRows !== 'detail' && args.reportRows !== 'summary') {
      throw new McpToolError('reportRows 只支持 detail / summary: ' + String(args.reportRows))
    }
    reportRows = args.reportRows
  }
  const stepFiles = readStepsArg(args.steps, cwd)
  let stepInterval: number | null = null
  if (args.stepInterval !== undefined) {
    stepInterval = Number(args.stepInterval)
    if (!Number.isInteger(stepInterval) || stepInterval < 0) {
      throw new McpToolError('stepInterval 需要 ≥0 的整数毫秒')
    }
  }
  let repeat = 1
  if (args.repeat !== undefined) {
    repeat = Number(args.repeat)
    if (!Number.isInteger(repeat) || repeat < 1) throw new McpToolError('repeat 需要 ≥1 的整数')
  }
  // V2 需求分组：组与 CLI 同源推导（flow 源位置 = 归属声明）；带组名作为 tracked run 键与展示名
  const groupOf = groupOfFlowPath(flow.rel)
  if (!groupOf.ok) throw new McpToolError(groupOf.error)
  const flowName = path.basename(flow.abs, '.json')
  const flowKey = canonicalFlowNameFromRel(flow.rel)
  // V3 补齐：reportName（--report-name）改报告 / 事件流基名；缺省沿用 flow 名
  const reportBase = reportName || flowName
  const previous = runState!.latestByFlow.get(flowKey) ?? null
  if (previous && previous.alive) {
    throw new McpToolError(
      '该 flow 已有后台 run 在跑: ' + flowKey + '（pid=' + previous.pid + '，runId=' + previous.runId + '）；'
      + '先轮询 smoke_read_events 等 done，或等它结束再发起',
    )
  }

  // 按需求分文件夹：报告 / 事件流 / 日志 / 截图全落 <outDir>/<组名|tmp>/<flow>/
  const outAbs = path.join(cwd, 'smoke-out')
  const flowOutAbs = groupOf.group ? path.join(outAbs, groupOf.group, flowName) : path.join(outAbs, flowName)
  fs.mkdirSync(flowOutAbs, { recursive: true })
  // 清掉上一次 run 的同名产物：新 run 的引擎要启动后才打开 .live.jsonl（'w' 截断）与写报告，
  // 中间窗口里旧 done 事件 / 旧报告还在盘上，轮询会误读成「本次已完成」（真机验收实测踩到）。
  // 新 run 会重新生成这些文件；删不掉（被外部进程占用）时静默跳过。
  for (const stale of [
    path.join(flowOutAbs, reportBase + '.live.jsonl'),
    path.join(flowOutAbs, reportBase + '.json'),
    path.join(flowOutAbs, reportBase + '.report.html'),
  ]) {
    try { fs.rmSync(stale, { force: true }) } catch (_err) { /* 被占用则跳过 */ }
  }
  const logAbs = path.join(flowOutAbs, reportBase + '.run.log')
  const logPath = toPosix(path.relative(cwd, logAbs))
  const cliArgs = [RUN_BIN, ...targetArgs]
  if (reportName) cliArgs.push('--report-name', reportName)
  if (report) cliArgs.push('--report')
  if (reportStyle) cliArgs.push('--report-style', reportStyle)
  for (const col of reportColumns || []) cliArgs.push('--report-columns', col)
  if (reportRows) cliArgs.push('--report-rows', reportRows)
  if (trace) cliArgs.push('--trace')
  if (video) cliArgs.push('--video')
  if (requireSteps) cliArgs.push('--require-steps')
  for (const file of stepFiles) cliArgs.push('--steps', file)
  if (stepInterval !== null) cliArgs.push('--step-interval', String(stepInterval))
  if (repeat > 1) cliArgs.push('--repeat', String(repeat))

  const logFd = fs.openSync(logAbs, 'w')
  let child: import('node:child_process').ChildProcess
  try {
    child = spawn(process.execPath, cliArgs, {
      cwd,
      detached: true,
      windowsHide: true,
      stdio: ['ignore', 'ignore', logFd],
    })
  } finally {
    fs.closeSync(logFd)
  }
  let resolveExit: (value: { code: number | null; signal?: string | null; error?: string }) => void = () => {}
  const exitPromise = new Promise((resolve) => { resolveExit = resolve })
  const runId = 'run-' + flowKey.replace('/', '-') + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8)
  const record: McpRunRecord = {
    runId,
    flow: flowKey,
    group: groupOf.group,
    reportBase,
    pid: child.pid,
    alive: true,
    exitCode: null,
    logAbs,
    logPath,
    exitPromise,
    startedAt: new Date().toISOString(),
  }
  child.on('exit', (code: number | null, signal: NodeJS.Signals | null) => {
    record.alive = false
    record.exitCode = code === null ? (signal ? 128 : null) : code
    resolveExit({ code, signal })
  })
  child.on('error', (err: unknown) => {
    const e = err as { message?: string }
    record.alive = false
    record.exitCode = -1
    record.error = e && e.message ? e.message : String(err)
    resolveExit({ code: -1, error: record.error })
  })
  child.unref()
  runState!.runs.set(runId, record)
  runState!.latestByFlow.set(flowKey, record)

  if (reportState) await reportState.ensure()
  const outPrefix = groupOf.group ? OUT_DIR + '/' + groupOf.group : OUT_DIR
  const reportRel = outPrefix + '/' + flowName + '/' + reportBase + '.json'
  const eventsRel = outPrefix + '/' + flowName + '/' + reportBase + '.live.jsonl'
  const logRel = outPrefix + '/' + flowName + '/' + reportBase + '.run.log'
  const htmlRel = outPrefix + '/' + flowName + '/' + reportBase + '.report.html'
  record.reportRel = reportRel
  record.eventsRel = eventsRel
  record.htmlRel = htmlRel
  const addresses: { report: McpArtifactAddress; events: McpArtifactAddress; log: McpArtifactAddress; reportHtml: McpArtifactAddress | null } = {
    report: artifactAddress(cwd, reportRel, reportState),
    events: artifactAddress(cwd, eventsRel, reportState),
    log: artifactAddress(cwd, logRel, reportState),
    reportHtml: report ? artifactAddress(cwd, htmlRel, reportState) : null,
  }
  return {
    runId,
    flow: flowKey,
    group: groupOf.group,
    reportName: reportName || null,
    reportBase,
    envLabel: common.envLabel,
    pid: record.pid,
    startedAt: record.startedAt,
    reportPath: reportRel,
    eventsPath: eventsRel,
    logPath: logRel,
    reportHtmlPath: report ? htmlRel : null,
    reportHtmlUrl: addresses.reportHtml ? addresses.reportHtml.url : null,
    addresses,
    pageBaseUrl: pageBaseUrlOf(reportState),
    command: [process.execPath, ...maskCommandForDisplay(cliArgs)].map((part) => (/\s/.test(part) ? JSON.stringify(part) : part)).join(' '),
    hint: report
      ? null
      : '未启用 report：本次不会生成 HTML 报告；交付 / 验收需要 HTML 报告时必须传 report: true（产 '
        + outPrefix + '/' + flowName + '/' + reportBase + '.report.html）',
    next: '后台运行中；用 smoke_wait_flow({ flow }) 一次等到 done 并取报告摘要（含可打开地址），或轮询 smoke_read_events({ flow, offset }) 到 hasDone 再 smoke_read_report({ flow })',
  }
}

/** 功能级报告聚合（P6 bin/feature.cjs）：同步子进程。feature 名 = 清单 slug：先找需求子目录
 * scripts/flows/<slug>/<slug>.feature.json（V2，聚合落 smoke-out/<slug>/），再回退 flows 根目录
 * <slug>.feature.json（V1 兼容，聚合落 smoke-out/<功能名>/）。 */
async function aggregateFeature(args: McpToolArgs, ctx: McpCtx, reportState?: McpReportState | null): Promise<Record<string, unknown>> {
  const cwd = ctx.cwd
  if (typeof args.feature !== 'string' || !isSafeFlowName(args.feature)) {
    throw new McpToolError('feature 名只允许 [A-Za-z0-9._-] 且不以 . 开头: ' + String(args.feature))
  }
  if (args.feature === 'tmp') throw new McpToolError('feature 名不能叫 tmp（临时产物保留名）')
  const grouped = resolveWithinCwd(cwd, FLOWS_DIR + '/' + args.feature + '/' + args.feature + '.feature.json')
  const flat = resolveWithinCwd(cwd, FLOWS_DIR + '/' + args.feature + '.feature.json')
  const groupedError = grouped.ok ? null : grouped.error
  const flatError = flat.ok ? null : flat.error
  if (!grouped.ok || !flat.ok) throw new McpToolError(groupedError || flatError || '功能清单路径非法')
  const groupedManifest = fs.existsSync(grouped.abs)
  const manifest: { ok: true; abs: string; rel: string } = groupedManifest ? grouped : flat
  if (!fs.existsSync(manifest.abs)) {
    throw new McpToolError('功能清单不存在: ' + manifest.rel + '（功能清单放 scripts/flows/<需求slug>/<slug>.feature.json）')
  }
  const manifestGroup = groupedManifest ? args.feature : null
  let feature: Record<string, unknown>
  try {
    feature = JSON.parse(fs.readFileSync(manifest.abs, 'utf8')) as Record<string, unknown>
  } catch (_err) {
    throw new McpToolError('功能清单不是合法 JSON: ' + manifest.rel)
  }
  if (!feature || feature.kind !== 'smoke-feature' || !Array.isArray(feature.points) || !(feature.points as unknown[]).length) {
    throw new McpToolError('功能清单必须是 { kind: "smoke-feature", name, points: [...] } 且 points 非空: ' + manifest.rel)
  }
  let outRel: string | null = null
  if (args.out !== undefined && args.out !== null && args.out !== '') {
    const resolved = resolveWithinCwd(cwd, args.out)
    if (!resolved.ok) throw new McpToolError(resolved.error)
    outRel = resolved.rel
  }
  const outDirRel = outRel || 'smoke-out'
  const cliArgs = [FEATURE_BIN, manifest.rel]
  if (outRel) cliArgs.push('--out=' + outRel)
  const result = spawnSync(process.execPath, cliArgs, {
    cwd,
    encoding: 'utf8',
    timeout: FEATURE_DEFAULT_TIMEOUT_MS,
  })
  if (result.error) {
    throw new McpToolError('feature 聚合子进程启动失败: ' + (result.error as Error).message)
  }
  if (result.signal) {
    throw new McpToolError('feature 聚合超过 ' + FEATURE_DEFAULT_TIMEOUT_MS + 'ms 被终止（signal=' + result.signal + '）')
  }
  const featureName = (feature.name as string) || 'feature'
  // V2 需求清单聚合报告落 <outDir>/<slug>/<slug>.feature.html；V1 兼容清单落 <outDir>/<功能名>/
  const featureDirName = manifestGroup || featureName
  const htmlAbs = path.join(cwd, outDirRel, featureDirName, featureDirName + '.feature.html')
  const htmlRel = fs.existsSync(htmlAbs) ? toPosix(path.join(outDirRel, featureDirName, featureDirName + '.feature.html')) : null
  if (reportState) await reportState.ensure()
  return {
    exitCode: result.status === null ? 1 : result.status,
    feature: (feature.name as string) || args.feature,
    htmlPath: htmlRel,
    htmlAddress: htmlRel ? artifactAddress(cwd, htmlRel, reportState) : null,
    pageBaseUrl: pageBaseUrlOf(reportState),
    stderr: String(result.stderr || '').trim(),
  }
}

export { waitFlow, startRun, aggregateFeature }
