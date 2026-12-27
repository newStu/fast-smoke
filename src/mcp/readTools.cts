/**
 * MCP 工具层 · 只读面（P1 + 报告/事件流读取，按功能分块）。
 * smoke_list_flows / smoke_dry_run / smoke_read_report / smoke_read_events 的 handler 实现。
 */

import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { McpToolError } from './protocol.cjs'
import {
  FLOWS_DIR,
  OUT_DIR,
  isSafeFlowName,
  resolveWithinCwd,
  flowOutFile,
  canonicalFlowNameFromRel,
} from './paths.cjs'
import {
  STEPS_DIR,
  RUN_BIN,
  EVENTS_READ_MAX_BYTES,
  REPORT_MAX_BYTES,
  DRY_RUN_DEFAULT_TIMEOUT_MS,
  RUN_EXIT_WAIT_MS,
  DONE_SCAN_TAIL_BYTES,
  artifactAddress,
  pageBaseUrlOf,
  readJsonFile,
  latestReportSummary,
  findExistingFlowOutFile,
  eventsFileHasDone,
  runStatusOf,
  waitForRunExit,
} from './shared.cjs'
import { readBoolArg, readStepsArg, buildRunCliArgs } from './args.cjs'
import type { McpToolArgs, McpCtx, McpReportState, McpRunState, McpEventsResult, McpArtifactAddress, McpRunStatus, RunReport } from '../types/internal.cjs'

/** 步骤库摘要条目（listFlows 返回）。 */
interface StepLibrarySummary {
  file: string
  name?: string
  ok: boolean
  steps?: Array<{ name: string; description: string; requires: unknown[]; params: Record<string, unknown> }>
  error?: string
}

/** 读项目 scripts/steps/*.steps.json 摘要（供 AI 发现可用步骤库与步骤名；坏文件标 error 不炸清单）。 */
function readStepLibraries(cwd: string): StepLibrarySummary[] {
  const dirAbs = path.join(cwd, STEPS_DIR)
  let names: string[] = []
  try {
    names = fs.readdirSync(dirAbs).filter((name) => name.endsWith('.steps.json')).sort()
  } catch (_err) {
    return []
  }
  return names.map((file) => {
    const rel = STEPS_DIR + '/' + file
    try {
      const lib = JSON.parse(fs.readFileSync(path.join(dirAbs, file), 'utf8'))
      const defs = lib && typeof lib.steps === 'object' && !Array.isArray(lib.steps) ? lib.steps : null
      return {
        file: rel,
        name: lib && typeof lib.name === 'string' ? lib.name : '',
        ok: !!lib && lib.kind === 'smoke-steps' && lib.version === 1 && !!defs,
        steps: defs ? Object.keys(defs).map((stepName) => {
          const def = defs[stepName] || {}
          return {
            name: stepName,
            description: typeof def.description === 'string' ? def.description : '',
            requires: Array.isArray(def.requires) ? def.requires : [],
            params: def.params && typeof def.params === 'object' ? def.params : {},
          }
        }) : [],
      }
    } catch (err: unknown) {
      const e = err as { message?: string }
      return { file: rel, ok: false, steps: [], error: e && e.message ? e.message : String(err) }
    }
  })
}

/** 清单条目（smoke-flow / smoke-feature 两态）。 */
interface FlowListEntry {
  kind?: string
  file: string
  name?: string
  group?: string | null
  target?: unknown
  locale?: unknown
  steps?: number
  setup?: number
  points?: number
  latestReport?: Record<string, unknown> | null
  error?: string
}

/** 解析一个 flow / feature 清单文件并生成清单条目（file 名可带需求目录前缀 `<g>/<file>`）。 */
function describeFlowFile(cwd: string, abs: string, fileLabel: string, canonicalName: string): FlowListEntry {
  let parsed: Record<string, unknown> | null = null
  try {
    parsed = JSON.parse(fs.readFileSync(abs, 'utf8')) as Record<string, unknown>
  } catch (_err) {
    return { file: fileLabel, error: 'parse-failed' }
  }
  if (!parsed || typeof parsed !== 'object') {
    return { file: fileLabel, error: 'parse-failed' }
  }
  if (!parsed || typeof parsed !== 'object') {
    return { file: fileLabel, error: 'parse-failed' }
  }
  if (parsed.kind === 'smoke-feature') {
    return {
      kind: 'smoke-feature',
      file: fileLabel,
      name: (parsed.name as string) || fileLabel,
      points: Array.isArray(parsed.points) ? parsed.points.length : 0,
      latestReport: latestReportSummary(cwd, canonicalName),
    }
  }
  if (parsed.kind === 'smoke-flow') {
    return {
      kind: 'smoke-flow',
      file: fileLabel,
      name: (parsed.name as string) || '',
      group: canonicalName.includes('/') ? canonicalName.split('/')[0] : null,
      target: parsed.target === undefined ? null : parsed.target,
      locale: parsed.locale === undefined ? null : parsed.locale,
      steps: Array.isArray(parsed.steps) ? parsed.steps.length : 0,
      setup: Array.isArray(parsed.setup) ? parsed.setup.length : 0,
      latestReport: latestReportSummary(cwd, canonicalName),
    }
  }
  return { file: fileLabel, error: 'unknown-kind' }
}

async function listFlows(args: McpToolArgs, ctx: McpCtx, reportState?: McpReportState | null): Promise<Record<string, unknown>> {
  const cwd = ctx.cwd
  if (reportState) await reportState.ensure()
  const pageBaseUrl = pageBaseUrlOf(reportState)
  const flowsDirAbs = path.join(cwd, FLOWS_DIR)
  const flows: FlowListEntry[] = []
  const stepLibraries = readStepLibraries(cwd)
  let entries: fs.Dirent[] = []
  try {
    entries = fs.readdirSync(flowsDirAbs, { withFileTypes: true })
  } catch (_err) {
    return { cwd, pageBaseUrl, note: '项目还没有 ' + FLOWS_DIR + '/ 目录', count: 0, flows: [], stepLibraries }
  }
  // V2 需求分组：flows 根目录 = 临时 flow；一层子目录 = 需求（清单条目 file 名带 `<组名>/` 前缀）
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.isDirectory()) {
      let inner: fs.Dirent[] = []
      try { inner = fs.readdirSync(path.join(flowsDirAbs, entry.name), { withFileTypes: true }) } catch (_err) { continue }
      for (const file of inner.sort((a, b) => a.name.localeCompare(b.name))) {
        if (!file.isFile() || !file.name.endsWith('.json')) continue
        const rel = FLOWS_DIR + '/' + entry.name + '/' + file.name
        flows.push(describeFlowFile(cwd, path.join(flowsDirAbs, entry.name, file.name), entry.name + '/' + file.name, canonicalFlowNameFromRel(rel)))
      }
      continue
    }
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue
    const rel = FLOWS_DIR + '/' + entry.name
    flows.push(describeFlowFile(cwd, path.join(flowsDirAbs, entry.name), entry.name, canonicalFlowNameFromRel(rel)))
  }
  return { cwd, pageBaseUrl, count: flows.length, flows, stepLibraries }
}

/**
 * H3（2026-12-21）：区分 spawnSync 的两种失败——超时被杀（result.error 为
 * ETIMEDOUT 或带 signal）与子进程启动失败（ENOENT 等），不再把超时误报成启动失败。
 * 返回 null 表示无启动/超时错误。
 */
function describeDryRunSpawnFailure(result: ReturnType<typeof spawnSync>, timeoutMs: number): string | null {
  const err = result && result.error ? result.error as NodeJS.ErrnoException : null
  const signal = result && result.signal ? result.signal : null
  if (err && err.code === 'ETIMEDOUT') {
    return 'dry-run 超过 ' + timeoutMs + 'ms 被终止（ETIMEDOUT）；可加大 timeoutMs 重试'
  }
  if (signal) {
    return 'dry-run 超过 ' + timeoutMs + 'ms 被终止（signal=' + String(signal) + '）；可加大 timeoutMs 重试'
  }
  if (err) {
    return 'dry-run 子进程启动失败: ' + (err.message || String(err))
  }
  return null
}

/** dry-run（选择器分诊，秒级）：复用 bin/run.cjs --dry-run 子进程，跑完读报告回传。 */
async function dryRunFlow(args: McpToolArgs, ctx: McpCtx, reportState?: McpReportState | null): Promise<Record<string, unknown>> {
  const cwd = ctx.cwd
  const { cliArgs: targetArgs, flow } = buildRunCliArgs(args, cwd)
  const timeoutMs = args.timeoutMs === undefined ? DRY_RUN_DEFAULT_TIMEOUT_MS : Number(args.timeoutMs)
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000) {
    throw new McpToolError('timeoutMs 需要 ≥1000 的整数毫秒')
  }
  const requireSteps = readBoolArg(args.requireSteps, 'requireSteps')
  const stepFiles = readStepsArg(args.steps, cwd)
  const cliArgs = [...targetArgs, '--dry-run']
  if (requireSteps) cliArgs.push('--require-steps')
  for (const file of stepFiles) cliArgs.push('--steps', file)
  const result = spawnSync(process.execPath, [RUN_BIN, ...cliArgs], {
    cwd,
    encoding: 'utf8',
    timeout: timeoutMs,
  })
  const spawnFailure = describeDryRunSpawnFailure(result, timeoutMs)
  if (spawnFailure) throw new McpToolError(spawnFailure)
  // flow 名校验已由 requireFlowParam 做过；报告路径按 V2 布局 <outDir>/<组名|tmp>/<flow>/<flow>.json
  const canonical = canonicalFlowNameFromRel(flow.rel)
  const outRel = flowOutFile(cwd, canonical, '.json')
  if (!outRel.ok) throw new McpToolError(outRel.error)
  const reportPath = outRel.abs
  if (!fs.existsSync(reportPath)) {
    // 校验失败 / 环境起不来等不落报告的路径：把 stderr 带回去
    throw new McpToolError('dry-run 未落报告（exit=' + result.status + '）\n' + String(result.stderr || '').trim())
  }
  const report = readJsonFile(reportPath, 'dry-run 报告') as RunReport
  if (reportState) await reportState.ensure()
  const reportRel = outRel.rel
  return {
    exitCode: result.status,
    report,
    address: artifactAddress(cwd, reportRel, reportState),
    pageBaseUrl: pageBaseUrlOf(reportState),
  }
}

/**
 * 读报告：flow 名（→ smoke-out/<name>/<name>.json；兼容旧平铺 smoke-out/<name>.json）或 cwd 内相对 path，二选一。
 * 后台 run 的 done 事件先于报告落盘（executeRun 发 done → runFlow 写 report）：
 * 若该 flow 是本 server 起的 run 且事件流已有 done，则等 run 子进程退出（≤5s）再读，
 * 避免客户端「见 done 即取报告」撞上报告尚未写完的窗口。
 */
async function readReport(args: McpToolArgs, ctx: McpCtx, runState?: McpRunState | null, reportState?: McpReportState | null): Promise<Record<string, unknown>> {
  const cwd = ctx.cwd
  if (reportState) await reportState.ensure()
  let target: { ok: true; abs: string; rel: string } | { ok: false; error: string }
  if (args.flow !== undefined && args.path !== undefined) {
    throw new McpToolError('flow 与 path 只能给一个')
  }
  if (args.flow !== undefined) {
    const run = runState ? runState.latestByFlow.get(args.flow as string) ?? null : null
    // V3 补齐：该 flow 有 tracked run 时按其 reportRel（reportName 可改基名）回查
    target = run && run.reportRel ? resolveWithinCwd(cwd, run.reportRel) : flowOutFile(cwd, String(args.flow), '.json')
    if (!target.ok) throw new McpToolError(target.error)
    if (run && run.alive) {
      const eventsRes = flowOutFile(cwd, String(args.flow), '.live.jsonl')
      const eventsAbs = run.eventsRel ? path.join(cwd, run.eventsRel) : (eventsRes.ok ? eventsRes.abs : path.join(cwd, 'smoke-out', String(args.flow) + '.live.jsonl'))
      if (eventsFileHasDone(eventsAbs)) await waitForRunExit(run, RUN_EXIT_WAIT_MS)
    }
    if (!fs.existsSync(target.abs) && !run) {
      // 旧布局兼容链：V1 一页一夹 → V0 平铺（只读）
      const legacy = findExistingFlowOutFile(cwd, String(args.flow), '.json')
      if (legacy) target = legacy
    }
    if (!fs.existsSync(target.abs)) {
      throw new McpToolError('报告不存在: ' + target.rel + '（先跑这条 flow）')
    }
  } else if (args.path !== undefined) {
    target = resolveWithinCwd(cwd, args.path)
    if (!target.ok) throw new McpToolError(target.error)
    if (!fs.existsSync(target.abs)) throw new McpToolError('文件不存在: ' + target.rel)
  } else {
    throw new McpToolError('需要 flow（名）或 path（cwd 内相对路径）参数之一')
  }
  const stat = fs.statSync(target.abs)
  if (stat.size > REPORT_MAX_BYTES) {
    throw new McpToolError('文件超过 ' + REPORT_MAX_BYTES + ' 字节上限，拒绝读取: ' + target.rel)
  }
  const report = readJsonFile(target.abs, '报告')
  const address: McpArtifactAddress = artifactAddress(cwd, target.rel, reportState)
  // 同场景 HTML 报告（--report 产物）若存在，一并给可打开地址
  let reportHtml: McpArtifactAddress | null = null
  if (target.rel.endsWith('.json')) {
    const htmlRel = target.rel.slice(0, -'.json'.length) + '.report.html'
    if (fs.existsSync(path.resolve(cwd, htmlRel.split('/').join(path.sep)))) {
      reportHtml = artifactAddress(cwd, htmlRel, reportState)
    }
  }
  return {
    path: target.rel,
    bytes: stat.size,
    report,
    address,
    reportHtml,
    reportHtmlHint: reportHtml
      ? null
      : '未找到同名 .report.html：交付需要 HTML 报告时重跑并带 report:true（smoke_run_flow）或 --report（CLI）',
    pageBaseUrl: pageBaseUrlOf(reportState),
  }
}

/**
 * 读事件流（增量轮询）：flow 名（→ smoke-out/<name>/<name>.live.jsonl；兼容旧平铺）或 cwd 内相对 path。
 * offset 为字节游标（上次返回的 nextOffset）；返回整行事件数组；行尾不完整（正写一半）的字节
 * 留到下次。hasDone 只要在本次读到的完整行里见过 type:'done' 即真（done 恒为末条事件，
 * 见到即可取报告）；limit 只截「回传条数」，游标仍推进到本次已解析的完整行末尾。
 * 传入 runState 且 flow 是本 server 起的后台 run 时，结果附 run 状态（pid / alive / exitCode）；
 * run 刚起步、事件流还没创建时返回空批次而不是报错（便于客户端立即开轮询）。
 */
function readEvents(args: McpToolArgs, ctx: McpCtx, runState?: McpRunState | null): McpEventsResult {
  const cwd = ctx.cwd
  let target: { ok: true; abs: string; rel: string } | { ok: false; error: string }
  if (args.flow !== undefined && args.path !== undefined) {
    throw new McpToolError('flow 与 path 只能给一个')
  }
  const trackedRun = runState && args.flow !== undefined ? runState.latestByFlow.get(args.flow as string) ?? null : null
  if (args.flow !== undefined) {
    // V3 补齐：该 flow 有 tracked run 时按它的实际事件流路径（reportName 可能改了基名）回查
    target = trackedRun && trackedRun.eventsRel ? resolveWithinCwd(cwd, trackedRun.eventsRel) : flowOutFile(cwd, String(args.flow), '.live.jsonl')
    if (!target.ok) throw new McpToolError(target.error)
  } else if (args.path !== undefined) {
    target = resolveWithinCwd(cwd, args.path)
    if (!target.ok) throw new McpToolError(target.error)
  } else {
    throw new McpToolError('需要 flow（名）或 path（cwd 内相对路径）参数之一')
  }
  const offset = args.offset === undefined ? 0 : Number(args.offset)
  if (!Number.isInteger(offset) || offset < 0) throw new McpToolError('offset 需要 ≥0 的整数（字节游标）')
  const limit = args.limit === undefined ? 200 : Number(args.limit)
  if (!Number.isInteger(limit) || limit < 1) throw new McpToolError('limit 需要 ≥1 的整数')

  if (!trackedRun && args.flow !== undefined && !fs.existsSync(target.abs)) {
    // 旧布局兼容链：V1 一页一夹 → V0 平铺（只读）
    const legacy = findExistingFlowOutFile(cwd, String(args.flow), '.live.jsonl')
    if (legacy) target = legacy
  }
  if (!fs.existsSync(target.abs)) {
    if (trackedRun) {
      const empty: McpEventsResult = {
        path: target.rel,
        fileSizeBytes: 0,
        events: [],
        nextOffset: offset,
        truncated: false,
        hasDone: false,
      }
      const status = runStatusOf(trackedRun, false)
      if (status) empty.run = status
      return empty
    }
    if (args.flow !== undefined) {
      throw new McpToolError('事件流不存在: ' + target.rel + '（还没跑过？batch/live 都会写这个文件）')
    }
    throw new McpToolError('文件不存在: ' + target.rel)
  }

  const fd = fs.openSync(target.abs, 'r')
  let events: McpEventsResult['events'] = []
  let nextOffset = offset
  let fileSizeBytes = 0
  let truncated = false
  let hasDone = false
  let brokenLines = 0
  try {
    fileSizeBytes = fs.fstatSync(fd).size
    if (offset >= fileSizeBytes) {
      const result: McpEventsResult = { path: target.rel, fileSizeBytes, events: [], nextOffset: offset, truncated: false, hasDone: false }
      const status = runStatusOf(trackedRun, false)
      if (status) result.run = status
      return result
    }
    const readLen = Math.min(fileSizeBytes - offset, EVENTS_READ_MAX_BYTES)
    const buf = Buffer.alloc(readLen)
    fs.readSync(fd, buf, 0, readLen, offset)
    let text = buf.toString('utf8')
    // 行尾不完整的半行（写入进行中）留到下次：游标只推进到最后一个换行为止
    const lastNewline = text.lastIndexOf('\n')
    if (lastNewline < 0) {
      const result: McpEventsResult = { path: target.rel, fileSizeBytes, events: [], nextOffset: offset, truncated: false, hasDone: false }
      const status = runStatusOf(trackedRun, false)
      if (status) result.run = status
      return result
    }
    text = text.slice(0, lastNewline + 1)
    const lines = text.split('\n').filter((line) => line.length > 0)
    const parsed: McpEventsResult['events'] = []
    for (const line of lines) {
      try {
        parsed.push(JSON.parse(line) as McpEventsResult['events'][number])
      } catch (_err) {
        brokenLines += 1
      }
    }
    hasDone = parsed.some((event) => event && event.type === 'done')
    truncated = parsed.length > limit
    events = parsed.slice(0, limit)
    nextOffset = offset + Buffer.byteLength(text, 'utf8')
  } finally {
    fs.closeSync(fd)
  }
  const result: McpEventsResult = {
    path: target.rel,
    fileSizeBytes,
    events,
    nextOffset,
    truncated,
    hasDone,
  }
  if (brokenLines) result.brokenLines = brokenLines
  const status = runStatusOf(trackedRun, hasDone)
  if (status) result.run = status
  return result
}

export {
  readStepLibraries,
  listFlows,
  describeDryRunSpawnFailure,
  dryRunFlow,
  readReport,
  readEvents,
}
