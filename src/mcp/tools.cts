/**
 * MCP 工具层：工具目录（name / description / inputSchema）+ handler 实现。2026-12-21 BC9 迁 TS（行为零变化）。
 * 只读面（P1）：smoke_list_flows / smoke_dry_run / smoke_read_report / smoke_read_events。
 * 执行面（P2）：smoke_run_flow（后台进程 + 事件轮询）/ smoke_feature_report——
 *   复用 bin/run.cjs / bin/feature.cjs 子进程，不在本层内嵌 runFlow。
 * 安全面：路径参数全部经 paths.cjs 白名单校验；flow 只认 scripts/flows/ 清单。
 */

import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { spawn, spawnSync } from 'node:child_process'
import { McpToolError } from './protocol.cjs'
import { createReportState } from './reportServer.cjs'
import {
  FLOWS_DIR,
  OUT_DIR,
  isSafeFlowName,
  toPosix,
  resolveWithinCwd,
  resolveFlowFile,
  flowOutFile,
} from './paths.cjs'

const RUN_BIN = path.join(__dirname, '..', '..', 'bin', 'run.cjs')
const FEATURE_BIN = path.join(__dirname, '..', '..', 'bin', 'feature.cjs')
/** 步骤库目录（与 bin/run.cjs 的自动发现口径一致） */
const STEPS_DIR = 'scripts/steps'
/** 项目适配器的缺省位置（三个项目同款布局；可用参数覆盖，仍限 cwd 内） */
const DEFAULT_ADAPTER_REL = 'scripts/smoke-adapter.cjs'
/** 单次轮询最多读多少字节的事件流（超出留到下次 poll） */
const EVENTS_READ_MAX_BYTES = 2 * 1024 * 1024
/** 报告读取上限 */
const REPORT_MAX_BYTES = 5 * 1024 * 1024
/** dry-run 子进程超时（dry-run 秒级；Electron 线冷启动留足余量） */
const DRY_RUN_DEFAULT_TIMEOUT_MS = 120000
/** feature 聚合子进程超时（只读报告 + 渲染 HTML，秒级；留余量） */
const FEATURE_DEFAULT_TIMEOUT_MS = 120000
/** 见到 done 后等后台 run 子进程退出的上限（报告在 done 事件之后才落盘，终态确认） */
const RUN_EXIT_WAIT_MS = 5000
/** 事件流尾部搜 done 的窗口 */
const DONE_SCAN_TAIL_BYTES = 64 * 1024
/** 后台 run 失败时回传的日志尾部字符数 */
const RUN_LOG_TAIL_CHARS = 2000

// ---------- 共用小件 ----------

/**
 * 产物地址对象：{ path, absPath, fileUrl, url }。
 * - path：cwd 内相对 POSIX 路径（与既有字段一致）；
 * - absPath：本机绝对路径；
 * - fileUrl：file:// 地址（恒可用，不依赖报告服务）；
 * - url：http 地址（仅当产物落在 <cwd>/smoke-out/ 且本机报告服务已启动；否则 null）。
 */
function artifactAddress(cwd: string, relPosix: string, reportState: any, outDirRel = OUT_DIR): { path: string; absPath: string; fileUrl: string; url: string | null } {
  const absPath = path.resolve(cwd, relPosix.split('/').join(path.sep))
  let url: string | null = null
  if (reportState && typeof reportState.urlFor === 'function' && relPosix.startsWith(outDirRel + '/')) {
    url = reportState.urlFor(relPosix.slice(outDirRel.length + 1))
  }
  return {
    path: relPosix,
    absPath,
    fileUrl: pathToFileURL(absPath).href,
    url,
  }
}

function pageBaseUrlOf(reportState: any): string | null {
  return reportState && typeof reportState.baseUrl === 'function' ? reportState.baseUrl() : null
}

function readJsonFile(abs: string, what: string): any {
  let raw: string
  try {
    raw = fs.readFileSync(abs, 'utf8')
  } catch (err: any) {
    throw new McpToolError(what + '不存在或不可读: ' + abs + '（' + (err && err.message ? err.message : String(err)) + '）')
  }
  try {
    return JSON.parse(raw)
  } catch (_err) {
    throw new McpToolError(what + '不是合法 JSON: ' + abs)
  }
}

/** flow 参数 → 校验过的 { abs, rel }；flow 名过安全规则 + 文件必须在 scripts/flows/ 下存在。 */
function requireFlowParam(cwd: string, name: unknown): { abs: string; rel: string } {
  const resolved = resolveFlowFile(cwd, name)
  if (!resolved.ok) throw new McpToolError(resolved.error)
  if (!fs.existsSync(resolved.abs)) {
    throw new McpToolError('flow 不存在: ' + resolved.rel + '（flow 只认 scripts/flows/ 白名单清单）')
  }
  return resolved
}

/** 适配器参数：缺省 scripts/smoke-adapter.cjs；显式传时仍限 cwd 内且必须存在。 */
function requireAdapterParam(cwd: string, adapterRel: unknown): { abs: string; rel: string } {
  const rel = adapterRel === undefined || adapterRel === null || adapterRel === '' ? DEFAULT_ADAPTER_REL : adapterRel
  const resolved = resolveWithinCwd(cwd, rel)
  if (!resolved.ok) throw new McpToolError(resolved.error)
  if (!fs.existsSync(resolved.abs)) {
    throw new McpToolError('适配器不存在: ' + resolved.rel + '（缺省 scripts/smoke-adapter.cjs，可用 adapter 参数指向 cwd 内其他适配器）')
  }
  return resolved
}

/** flow 的最近报告摘要（smoke-out/<name>.json 不存在 / 解析失败 → null，不打断清单）。 */
function latestReportSummary(cwd: string, flowName: string): any {
  const reportPath = path.join(cwd, 'smoke-out', flowName + '.json')
  let report: any
  try {
    report = JSON.parse(fs.readFileSync(reportPath, 'utf8'))
  } catch (_err) {
    return null
  }
  let mtimeIso: string | null = null
  try {
    mtimeIso = fs.statSync(reportPath).mtime.toISOString()
  } catch (_err) { /* ignore */ }
  return {
    pass: !!report.pass,
    env: !!report.env,
    mode: report.mode || 'batch',
    failedStep: report.failedStep === undefined ? null : report.failedStep,
    durationMs: report.durationMs === undefined ? null : report.durationMs,
    pendingCount: Array.isArray(report.pending) ? report.pending.length : null,
    mtime: mtimeIso,
  }
}

/** 读文件尾部若干字符（日志诊断用）。 */
function tailText(abs: string, maxChars: number): string {
  try {
    const stat = fs.statSync(abs)
    if (!stat.size) return ''
    const len = Math.min(stat.size, Math.max(maxChars * 4, 8192))
    const fd = fs.openSync(abs, 'r')
    try {
      const buf = Buffer.alloc(len)
      fs.readSync(fd, buf, 0, len, stat.size - len)
      const text = buf.toString('utf8')
      return text.length > maxChars ? text.slice(text.length - maxChars) : text
    } finally {
      fs.closeSync(fd)
    }
  } catch (_err) {
    return ''
  }
}

/** 事件流里是否已经出现 done 事件（引擎 JSON.stringify 紧凑输出；只扫尾部，done 是末条）。 */
function eventsFileHasDone(abs: string): boolean {
  try {
    const stat = fs.statSync(abs)
    if (!stat.size) return false
    const len = Math.min(stat.size, DONE_SCAN_TAIL_BYTES)
    const fd = fs.openSync(abs, 'r')
    try {
      const buf = Buffer.alloc(len)
      fs.readSync(fd, buf, 0, len, stat.size - len)
      return /"type"\s*:\s*"done"/.test(buf.toString('utf8'))
    } finally {
      fs.closeSync(fd)
    }
  } catch (_err) {
    return false
  }
}

/** 后台 run 注册表（每个 MCP server 实例一份；测试可独立建）。 */
function makeRunState(): { runs: Map<string, any>; latestByFlow: Map<string, any> } {
  return {
    runs: new Map(),        // runId -> record
    latestByFlow: new Map(), // flowName -> 最近一次 record（含已退出，供 read_report / read_events 关联状态）
  }
}

/** 给客户端看的后台 run 状态摘要。 */
function runStatusOf(run: any, hasDone: boolean): any {
  if (!run) return null
  const status: any = {
    runId: run.runId,
    pid: run.pid,
    alive: run.alive,
    exitCode: run.exitCode,
    logPath: run.logPath,
  }
  if (!run.alive && !hasDone && run.exitCode !== 0) {
    // 未落 done 就退出了（flow 校验失败 / 进程异常）：把 stderr 尾部带回去供客户端定位
    const tail = tailText(run.logAbs, RUN_LOG_TAIL_CHARS)
    if (tail) status.logTail = tail
  }
  return status
}

// ---------- P1 只读面工具 ----------

/** 可选 steps 参数：cwd 内相对路径的 *.steps.json 数组（显式指定步骤库，避免加载无关库 / 解决重名隔离）。 */
function readStepsArg(value: unknown, cwd: string, name = 'steps'): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || !item.trim())) {
    throw new McpToolError(name + ' 需要 cwd 内相对路径字符串数组（*.steps.json）')
  }
  const files: string[] = []
  for (const item of value as string[]) {
    const target = resolveWithinCwd(cwd, item)
    if (!target.ok) throw new McpToolError(target.error)
    if (!target.rel.endsWith('.steps.json')) throw new McpToolError(name + ' 只接受 *.steps.json: ' + target.rel)
    files.push(target.rel)
  }
  return files
}
/** 读项目 scripts/steps/*.steps.json 摘要（供 AI 发现可用步骤库与步骤名；坏文件标 error 不炸清单）。 */
function readStepLibraries(cwd: string): any[] {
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
    } catch (err: any) {
      return { file: rel, ok: false, steps: [], error: err && err.message ? err.message : String(err) }
    }
  })
}

async function listFlows(args: any, ctx: any, reportState: any): Promise<any> {
  const cwd = ctx.cwd
  if (reportState) await reportState.ensure()
  const pageBaseUrl = pageBaseUrlOf(reportState)
  const flowsDirAbs = path.join(cwd, FLOWS_DIR)
  const flows: any[] = []
  const stepLibraries = readStepLibraries(cwd)
  let entries: fs.Dirent[] = []
  try {
    entries = fs.readdirSync(flowsDirAbs, { withFileTypes: true })
  } catch (_err) {
    return { cwd, pageBaseUrl, note: '项目还没有 ' + FLOWS_DIR + '/ 目录', count: 0, flows: [], stepLibraries }
  }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue
    const abs = path.join(flowsDirAbs, entry.name)
    let parsed: any
    try {
      parsed = JSON.parse(fs.readFileSync(abs, 'utf8'))
    } catch (_err) {
      flows.push({ file: entry.name, error: 'parse-failed' })
      continue
    }
    if (!parsed || typeof parsed !== 'object') {
      flows.push({ file: entry.name, error: 'parse-failed' })
      continue
    }
    if (parsed.kind === 'smoke-feature') {
      flows.push({
        kind: 'smoke-feature',
        file: entry.name,
        name: parsed.name || entry.name,
        points: Array.isArray(parsed.points) ? parsed.points.length : 0,
        latestReport: latestReportSummary(cwd, parsed.name || ''),
      })
      continue
    }
    if (parsed.kind === 'smoke-flow') {
      flows.push({
        kind: 'smoke-flow',
        file: entry.name,
        name: parsed.name || '',
        target: parsed.target === undefined ? null : parsed.target,
        locale: parsed.locale === undefined ? null : parsed.locale,
        steps: Array.isArray(parsed.steps) ? parsed.steps.length : 0,
        setup: Array.isArray(parsed.setup) ? parsed.setup.length : 0,
        latestReport: latestReportSummary(cwd, parsed.name || ''),
      })
      continue
    }
    flows.push({ file: entry.name, error: 'unknown-kind' })
  }
  return { cwd, pageBaseUrl, count: flows.length, flows, stepLibraries }
}

/**
 * H3（2026-12-21）：区分 spawnSync 的两种失败——超时被杀（result.error 为
 * ETIMEDOUT 或带 signal）与子进程启动失败（ENOENT 等），不再把超时误报成启动失败。
 * 返回 null 表示无启动/超时错误。
 */
function describeDryRunSpawnFailure(result: any, timeoutMs: number): string | null {
  const err = result && result.error ? result.error : null
  const signal = result && result.signal ? result.signal : null
  if (err && err.code === 'ETIMEDOUT') {
    return 'dry-run 超过 ' + timeoutMs + 'ms 被终止（ETIMEDOUT）；可加大 timeoutMs 重试'
  }
  if (signal) {
    return 'dry-run 超过 ' + timeoutMs + 'ms 被终止（signal=' + signal + '）；可加大 timeoutMs 重试'
  }
  if (err) {
    return 'dry-run 子进程启动失败: ' + err.message
  }
  return null
}

/** dry-run（选择器分诊，秒级）：复用 bin/run.cjs --dry-run 子进程，跑完读报告回传。 */
async function dryRunFlow(args: any, ctx: any, reportState: any): Promise<any> {
  const cwd = ctx.cwd
  const flow = requireFlowParam(cwd, args.flow)
  const adapter = requireAdapterParam(cwd, args.adapter)
  const timeoutMs = args.timeoutMs === undefined ? DRY_RUN_DEFAULT_TIMEOUT_MS : Number(args.timeoutMs)
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000) {
    throw new McpToolError('timeoutMs 需要 ≥1000 的整数毫秒')
  }
  const requireSteps = readBoolArg(args.requireSteps, 'requireSteps')
  const stepFiles = readStepsArg(args.steps, cwd)
  const cliArgs = ['--adapter', adapter.rel, flow.rel, '--dry-run']
  if (requireSteps) cliArgs.push('--require-steps')
  for (const file of stepFiles) cliArgs.push('--steps', file)
  const result: any = spawnSync(process.execPath, [RUN_BIN, ...cliArgs], {
    cwd,
    encoding: 'utf8',
    timeout: timeoutMs,
  })
  const spawnFailure = describeDryRunSpawnFailure(result, timeoutMs)
  if (spawnFailure) throw new McpToolError(spawnFailure)
  // flow 名校验已由 requireFlowParam 做过；报告路径固定 smoke-out/<name>.json
  const reportPath = path.join(cwd, 'smoke-out', path.basename(flow.abs, '.json') + '.json')
  if (!fs.existsSync(reportPath)) {
    // 校验失败 / 环境起不来等不落报告的路径：把 stderr 带回去
    throw new McpToolError('dry-run 未落报告（exit=' + result.status + '）\n' + String(result.stderr || '').trim())
  }
  const report = readJsonFile(reportPath, 'dry-run 报告')
  if (reportState) await reportState.ensure()
  const reportRel = path.basename(reportPath)
  return {
    exitCode: result.status,
    report,
    address: artifactAddress(cwd, OUT_DIR + '/' + reportRel, reportState),
    pageBaseUrl: pageBaseUrlOf(reportState),
  }
}

// ---------- 报告 / 事件流读取 ----------

async function waitForRunExit(run: any, maxMs: number): Promise<void> {
  if (!run || !run.alive) return
  let timer: ReturnType<typeof setTimeout> | null = null
  try {
    await Promise.race([
      run.exitPromise,
      new Promise((resolve) => { timer = setTimeout(resolve, maxMs) }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/**
 * 读报告：flow 名（→ smoke-out/<name>.json）或 cwd 内相对 path，二选一。
 * 后台 run 的 done 事件先于报告落盘（executeRun 发 done → runFlow 写 report）：
 * 若该 flow 是本 server 起的 run 且事件流已有 done，则等 run 子进程退出（≤5s）再读，
 * 避免客户端「见 done 即取报告」撞上报告尚未写完的窗口。
 */
async function readReport(args: any, ctx: any, runState: any, reportState: any): Promise<any> {
  const cwd = ctx.cwd
  if (reportState) await reportState.ensure()
  let target: any
  if (args.flow !== undefined && args.path !== undefined) {
    throw new McpToolError('flow 与 path 只能给一个')
  }
  if (args.flow !== undefined) {
    target = flowOutFile(cwd, args.flow, '.json')
    if (!target.ok) throw new McpToolError(target.error)
    const run = runState ? runState.latestByFlow.get(args.flow) : null
    if (run && run.alive) {
      const eventsAbs = path.join(cwd, 'smoke-out', args.flow + '.live.jsonl')
      if (eventsFileHasDone(eventsAbs)) await waitForRunExit(run, RUN_EXIT_WAIT_MS)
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
  const address = artifactAddress(cwd, target.rel, reportState)
  // 同场景 HTML 报告（--report 产物）若存在，一并给可打开地址
  let reportHtml: any = null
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
 * 读事件流（增量轮询）：flow 名（→ smoke-out/<name>.live.jsonl）或 cwd 内相对 path。
 * offset 为字节游标（上次返回的 nextOffset）；返回整行事件数组；行尾不完整（正写一半）的字节
 * 留到下次。hasDone 只要在本次读到的完整行里见过 type:'done' 即真（done 恒为末条事件，
 * 见到即可取报告）；limit 只截「回传条数」，游标仍推进到本次已解析的完整行末尾。
 * 传入 runState 且 flow 是本 server 起的后台 run 时，结果附 run 状态（pid / alive / exitCode）；
 * run 刚起步、事件流还没创建时返回空批次而不是报错（便于客户端立即开轮询）。
 */
function readEvents(args: any, ctx: any, runState: any): any {
  const cwd = ctx.cwd
  let target: any
  if (args.flow !== undefined && args.path !== undefined) {
    throw new McpToolError('flow 与 path 只能给一个')
  }
  if (args.flow !== undefined) {
    target = flowOutFile(cwd, args.flow, '.live.jsonl')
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
  const trackedRun = runState && args.flow !== undefined ? runState.latestByFlow.get(args.flow) : null

  if (!fs.existsSync(target.abs)) {
    if (trackedRun) {
      const empty: any = {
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
  let events: any[] = []
  let nextOffset = offset
  let fileSizeBytes = 0
  let truncated = false
  let hasDone = false
  let brokenLines = 0
  try {
    fileSizeBytes = fs.fstatSync(fd).size
    if (offset >= fileSizeBytes) {
      const result: any = { path: target.rel, fileSizeBytes, events: [], nextOffset: offset, truncated: false, hasDone: false }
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
      const result: any = { path: target.rel, fileSizeBytes, events: [], nextOffset: offset, truncated: false, hasDone: false }
      const status = runStatusOf(trackedRun, false)
      if (status) result.run = status
      return result
    }
    text = text.slice(0, lastNewline + 1)
    const lines = text.split('\n').filter((line) => line.length > 0)
    const parsed: any[] = []
    for (const line of lines) {
      try {
        parsed.push(JSON.parse(line))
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
  const result: any = {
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

// ---------- P2 执行面工具 ----------

/** 布尔参数校验：未给 → false；给了必须真是布尔。 */
function readBoolArg(value: unknown, name: string): boolean {
  if (value === undefined) return false
  if (typeof value !== 'boolean') throw new McpToolError(name + ' 需要布尔值')
  return value
}

/**
 * 后台跑一条 flow：spawn bin/run.cjs（detached，events 自己落 smoke-out/<flow>.live.jsonl，
 * stderr 重定向到 smoke-out/<flow>.run.log），立即返回 run 句柄；客户端用 smoke_read_events 轮询到
 * done，再用 smoke_read_report 取报告。同一 flow 已有存活的 run 时拒绝（共用同一组 smoke-out 产物）。
 */
async function startRun(args: any, ctx: any, runState: any, reportState: any): Promise<any> {
  const cwd = ctx.cwd
  const flow = requireFlowParam(cwd, args.flow)
  const adapter = requireAdapterParam(cwd, args.adapter)
  const report = readBoolArg(args.report, 'report')
  const trace = readBoolArg(args.trace, 'trace')
  const video = readBoolArg(args.video, 'video')
  const requireSteps = readBoolArg(args.requireSteps, 'requireSteps')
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
  const flowName = path.basename(flow.abs, '.json')
  const previous = runState.latestByFlow.get(flowName)
  if (previous && previous.alive) {
    throw new McpToolError(
      '该 flow 已有后台 run 在跑: ' + flowName + '（pid=' + previous.pid + '，runId=' + previous.runId + '）；'
      + '先轮询 smoke_read_events 等 done，或等它结束再发起',
    )
  }

  const outAbs = path.join(cwd, 'smoke-out')
  fs.mkdirSync(outAbs, { recursive: true })
  // 清掉上一次 run 的同名产物：新 run 的引擎要启动后才打开 .live.jsonl（'w' 截断）与写报告，
  // 中间窗口里旧 done 事件 / 旧报告还在盘上，轮询会误读成「本次已完成」（真机验收实测踩到）。
  // 新 run 会重新生成这些文件；删不掉（被外部进程占用）时静默跳过。
  for (const stale of [
    path.join(outAbs, flowName + '.live.jsonl'),
    path.join(outAbs, flowName + '.json'),
    path.join(outAbs, flowName + '.report.html'),
  ]) {
    try { fs.rmSync(stale, { force: true }) } catch (_err) { /* 被占用则跳过 */ }
  }
  const logAbs = path.join(outAbs, flowName + '.run.log')
  const logPath = toPosix(path.relative(cwd, logAbs))
  const cliArgs = [RUN_BIN, '--adapter', adapter.rel, flow.rel]
  if (report) cliArgs.push('--report')
  if (trace) cliArgs.push('--trace')
  if (video) cliArgs.push('--video')
  if (requireSteps) cliArgs.push('--require-steps')
  for (const file of stepFiles) cliArgs.push('--steps', file)
  if (stepInterval !== null) cliArgs.push('--step-interval', String(stepInterval))
  if (repeat > 1) cliArgs.push('--repeat', String(repeat))

  const logFd = fs.openSync(logAbs, 'w')
  let child: any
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
  let resolveExit: (value: any) => void = () => {}
  const exitPromise = new Promise((resolve) => { resolveExit = resolve })
  const runId = 'run-' + flowName + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8)
  const record: any = {
    runId,
    flow: flowName,
    pid: child.pid,
    alive: true,
    exitCode: null,
    logAbs,
    logPath,
    exitPromise,
    startedAt: new Date().toISOString(),
  }
  child.on('exit', (code: number | null, signal: string | null) => {
    record.alive = false
    record.exitCode = code === null ? (signal ? 128 : null) : code
    resolveExit({ code, signal })
  })
  child.on('error', (err: any) => {
    record.alive = false
    record.exitCode = -1
    record.error = err && err.message ? err.message : String(err)
    resolveExit({ code: -1, error: record.error })
  })
  child.unref()
  runState.runs.set(runId, record)
  runState.latestByFlow.set(flowName, record)

  if (reportState) await reportState.ensure()
  const reportRel = OUT_DIR + '/' + flowName + '.json'
  const eventsRel = OUT_DIR + '/' + flowName + '.live.jsonl'
  const logRel = OUT_DIR + '/' + flowName + '.run.log'
  const htmlRel = OUT_DIR + '/' + flowName + '.report.html'
  const addresses = {
    report: artifactAddress(cwd, reportRel, reportState),
    events: artifactAddress(cwd, eventsRel, reportState),
    log: artifactAddress(cwd, logRel, reportState),
    reportHtml: report ? artifactAddress(cwd, htmlRel, reportState) : null,
  }
  return {
    runId,
    flow: flowName,
    pid: record.pid,
    startedAt: record.startedAt,
    reportPath: reportRel,
    eventsPath: eventsRel,
    logPath: logRel,
    reportHtmlPath: report ? htmlRel : null,
    reportHtmlUrl: addresses.reportHtml ? addresses.reportHtml.url : null,
    addresses,
    pageBaseUrl: pageBaseUrlOf(reportState),
    command: [process.execPath, ...cliArgs].map((part) => (/\s/.test(part) ? JSON.stringify(part) : part)).join(' '),
    hint: report
      ? null
      : '未启用 report：本次不会生成 HTML 报告；交付 / 验收需要 HTML 报告时必须传 report: true（产 smoke-out/'
        + flowName + '.report.html）',
    next: '后台运行中；用 smoke_read_events({ flow, offset }) 轮询到 hasDone，再 smoke_read_report({ flow }) 取报告与可打开地址',
  }
}

/** 功能级报告聚合（P6 bin/feature.cjs）：同步子进程，读 smoke-out 各功能点报告 → 五板块 feature.html。 */
async function aggregateFeature(args: any, ctx: any, reportState: any): Promise<any> {
  const cwd = ctx.cwd
  if (typeof args.feature !== 'string' || !isSafeFlowName(args.feature)) {
    throw new McpToolError('feature 名只允许 [A-Za-z0-9._-] 且不以 . 开头: ' + String(args.feature))
  }
  const manifest = resolveWithinCwd(cwd, FLOWS_DIR + '/' + args.feature + '.feature.json')
  if (!manifest.ok) throw new McpToolError(manifest.error)
  if (!fs.existsSync(manifest.abs)) {
    throw new McpToolError('功能清单不存在: ' + manifest.rel + '（功能清单放 scripts/flows/<feature>.feature.json）')
  }
  let feature: any
  try {
    feature = JSON.parse(fs.readFileSync(manifest.abs, 'utf8'))
  } catch (_err) {
    throw new McpToolError('功能清单不是合法 JSON: ' + manifest.rel)
  }
  if (!feature || feature.kind !== 'smoke-feature' || !Array.isArray(feature.points) || !feature.points.length) {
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
  const result: any = spawnSync(process.execPath, cliArgs, {
    cwd,
    encoding: 'utf8',
    timeout: FEATURE_DEFAULT_TIMEOUT_MS,
  })
  if (result.error) {
    throw new McpToolError('feature 聚合子进程启动失败: ' + result.error.message)
  }
  if (result.signal) {
    throw new McpToolError('feature 聚合超过 ' + FEATURE_DEFAULT_TIMEOUT_MS + 'ms 被终止（signal=' + result.signal + '）')
  }
  const htmlName = (feature.name || 'feature') + '.feature.html'
  const htmlAbs = path.join(cwd, outDirRel, htmlName)
  const htmlRel = fs.existsSync(htmlAbs) ? toPosix(path.join(outDirRel, htmlName)) : null
  if (reportState) await reportState.ensure()
  return {
    exitCode: result.status === null ? 1 : result.status,
    feature: feature.name || args.feature,
    htmlPath: htmlRel,
    htmlAddress: htmlRel ? artifactAddress(cwd, htmlRel, reportState) : null,
    pageBaseUrl: pageBaseUrlOf(reportState),
    stderr: String(result.stderr || '').trim(),
  }
}

// ---------- 工具目录 ----------

function defineMcpTools(ctx: any): any {
  const runState = makeRunState()
  // 本机报告页服务：首次用到地址时懒启动（只绑 127.0.0.1，挂载 <cwd>/smoke-out/）
  const reportState = createReportState({ cwd: ctx.cwd })
  const tools: any[] = [
    {
      name: 'smoke_list_flows',
      description: '列出当前项目 scripts/flows/ 下的冒烟 flow 与功能级清单（kind: smoke-feature），每条 flow 附最近一次报告摘要（pass / mode / failedStep / 耗时）；同时返回 stepLibraries（scripts/steps/*.steps.json 的步骤库与可用步骤名/参数/requires，写 flow 前先看有哪些可复用节点）。返回 pageBaseUrl 为报告页服务首页（只读挂载 smoke-out/，浏览器可直接打开）。无参数。',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      handler: (args: any, c: any) => listFlows(args, c, reportState),
    },
    {
      name: 'smoke_dry_run',
      description: '对一条 flow 跑 dry-run（只找不点的选择器分诊，秒级）：起环境但不派发事件，返回带 pending 清单的完整报告 JSON 与报告地址（address: path/absPath/fileUrl/url）。flow 名只认 scripts/flows/ 白名单；秒级同步返回，不产生浏览器之外的长任务。步骤库缺省自动发现 scripts/steps/*.steps.json，可用 steps 显式指定。',
      inputSchema: {
        type: 'object',
        properties: {
          flow: { type: 'string', description: 'flow 名（scripts/flows/<flow>.json）' },
          adapter: { type: 'string', description: '可选：适配器相对路径，缺省 scripts/smoke-adapter.cjs' },
          timeoutMs: { type: 'integer', description: '可选：子进程超时毫秒，缺省 120000' },
          steps: { type: 'array', items: { type: 'string' }, description: '可选：显式指定步骤库文件（cwd 内相对路径，*.steps.json，可多个；只加载这些库，避免加载无关库 / 解决重名隔离）' },
          requireSteps: { type: 'boolean', description: '可选：--require-steps 测试场景护栏（必须有步骤库，flow 只允许步骤库节点 use + screenshot/log，不允许裸 op）' },
        },
        required: ['flow'],
        additionalProperties: false,
      },
      handler: (args: any, c: any) => dryRunFlow(args, c, reportState),
    },
    {
      name: 'smoke_read_report',
      description: '读一条 flow 的冒烟报告 JSON（smoke-out/<flow>.json），或按 cwd 内相对 path 读其他报告文件。smoke_run_flow 跑完（事件流出现 done）后用它取最终报告；若该 flow 是本 server 起的后台 run 且已有 done，会等子进程落完报告再读。返回 address（path/absPath/fileUrl/url）、reportHtml（同名 .report.html 存在时给可打开地址；仅当以 report:true / --report 跑过才有）、reportHtmlHint（reportHtml 为 null 时给补产方式）、pageBaseUrl。',
      inputSchema: {
        type: 'object',
        properties: {
          flow: { type: 'string', description: 'flow 名 → smoke-out/<flow>.json' },
          path: { type: 'string', description: '或：cwd 内相对路径（拒绝 .. 与绝对路径）' },
        },
        additionalProperties: false,
      },
      handler: (args: any, c: any) => readReport(args, c, runState, reportState),
    },
    {
      name: 'smoke_read_events',
      description: '增量读一条 flow 的事件流 JSONL（smoke-out/<flow>.live.jsonl）：传上次返回的 nextOffset 作 offset 轮询进度；返回事件数组 + nextOffset + hasDone（见到 done 即终态，随后用 smoke_read_report 取报告）。batch 与 smoke_run_flow 后台跑都写这个文件；smoke_run_flow 起的 run 会附 run 状态（pid / alive / exitCode）。',
      inputSchema: {
        type: 'object',
        properties: {
          flow: { type: 'string', description: 'flow 名 → smoke-out/<flow>.live.jsonl' },
          path: { type: 'string', description: '或：cwd 内相对路径（拒绝 .. 与绝对路径）' },
          offset: { type: 'integer', description: '字节游标（上次返回的 nextOffset），缺省 0' },
          limit: { type: 'integer', description: '回传事件条数上限，缺省 200' },
        },
        additionalProperties: false,
      },
      handler: (args: any, c: any) => readEvents(args, c, runState),
    },
    {
      name: 'smoke_run_flow',
      description: '后台跑一条 flow（batch 模式，复刻 bin/run.cjs）：立即返回 run 句柄（runId / pid / 报告与事件流路径 + addresses 可打开地址），不阻塞等待。之后用 smoke_read_events({ flow, offset }) 轮询进度直到 hasDone，再用 smoke_read_report({ flow }) 取最终报告；产物（截图/视频/HTML 报告）路径在报告里。flow 用到 {"use":"步骤名"} 时自动加载项目 scripts/steps/*.steps.json（无需传参数；可用 steps 显式指定库避免混用）；测试场景传 requireSteps:true 强制必须有步骤库且只允许步骤库节点（use）+ screenshot/log。**交付 / 验收需要 HTML 报告时必须传 report:true**（漏传不产 .report.html，句柄 hint 会提醒）；带 report:true 时句柄的 reportHtmlUrl 即跑完可打开的 HTML 报告地址。同一 flow 已有存活 run 时拒绝并发。',
      inputSchema: {
        type: 'object',
        properties: {
          flow: { type: 'string', description: 'flow 名（scripts/flows/<flow>.json）' },
          adapter: { type: 'string', description: '可选：适配器相对路径，缺省 scripts/smoke-adapter.cjs' },
          steps: { type: 'array', items: { type: 'string' }, description: '可选：显式指定步骤库文件（cwd 内相对路径，*.steps.json，可多个；只加载这些库，避免加载无关库 / 解决重名隔离）' },
          report: { type: 'boolean', description: '交付 / 验收需要 HTML 报告时必须传 true（--report）：跑完产 smoke-out/<flow>.report.html（截图内嵌、点图放大）；漏传不产 HTML，句柄 hint 会提醒' },
          video: { type: 'boolean', description: '可选：--video，录 smoke-out/<flow>/video.webm（浏览器线适配器）' },
          stepInterval: { type: 'integer', description: '可选：--step-interval <ms>，每步执行结束后停留 N 毫秒再进入下一步（默认 0；配合 video 让过程画面看得清）' },
          requireSteps: { type: 'boolean', description: '可选：--require-steps 测试场景护栏：必须有步骤库（scripts/steps/*.steps.json 或 --steps）且 flow 只允许步骤库节点 use + screenshot/log，不允许裸 op' },
          trace: { type: 'boolean', description: '可选：--trace，产 trace.zip' },
          repeat: { type: 'integer', description: '可选：--repeat N（验收连跑，≥1）' },
        },
        required: ['flow'],
        additionalProperties: false,
      },
      handler: (args: any, c: any) => startRun(args, c, runState, reportState),
    },
    {
      name: 'smoke_feature_report',
      description: '聚合功能级冒烟报告（bin/feature.cjs）：读 scripts/flows/<feature>.feature.json 清单与各功能点 smoke-out 报告，产五板块 smoke-out/<name>.feature.html 并为每个功能点补产单场景 .report.html。返回 htmlAddress（htmlPath/absPath/fileUrl/url）。功能点缺报告时 exitCode=1 且 stderr 列出缺失 flow。',
      inputSchema: {
        type: 'object',
        properties: {
          feature: { type: 'string', description: '功能清单名（scripts/flows/<feature>.feature.json）' },
          out: { type: 'string', description: '可选：输出目录（cwd 内相对路径，缺省 smoke-out）' },
        },
        required: ['feature'],
        additionalProperties: false,
      },
      handler: (args: any, c: any) => aggregateFeature(args, c, reportState),
    },
  ]
  // 非枚举方法：bin/mcp.cjs 在 server.shutdown 时调用，关停报告页服务（不进 JSON 工具目录）
  Object.defineProperty(tools, 'close', { value: () => reportState.close(), enumerable: false })
  return tools
}

export {
  DEFAULT_ADAPTER_REL,
  DRY_RUN_DEFAULT_TIMEOUT_MS,
  FEATURE_DEFAULT_TIMEOUT_MS,
  RUN_EXIT_WAIT_MS,
  EVENTS_READ_MAX_BYTES,
  REPORT_MAX_BYTES,
  RUN_BIN,
  FEATURE_BIN,
  defineMcpTools,
  makeRunState,
  // 导出实现便于 node --test 直测（不经协议层）
  listFlows,
  dryRunFlow,
  describeDryRunSpawnFailure,
  readReport,
  readEvents,
  startRun,
  aggregateFeature,
  eventsFileHasDone,
}
