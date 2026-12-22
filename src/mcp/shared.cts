/**
 * MCP 工具层 · 共用小件与常量（按功能分块：shared / args / readTools / execTools / tools）。
 * 含产物地址对象、cwd 白名单参数校验、报告/事件流小工具、后台 run 注册表与状态摘要、等待工具常量。
 * 安全面：路径参数全部经 paths.cjs 白名单校验；flow 只认 scripts/flows/ 清单。
 */

import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { McpToolError } from './protocol.cjs'
import { OUT_DIR, resolveFlowFile, resolveWithinCwd } from './paths.cjs'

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
/** 函数入口：等待工具（V3 补齐）默认 / 上限超时与轮询间隔 */
const WAIT_DEFAULT_TIMEOUT_MS = 60000
const WAIT_MAX_TIMEOUT_MS = 300000
const WAIT_DEFAULT_POLL_MS = 150
const WAIT_MAX_EVENTS = 5000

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

export {
  RUN_BIN,
  FEATURE_BIN,
  STEPS_DIR,
  DEFAULT_ADAPTER_REL,
  EVENTS_READ_MAX_BYTES,
  REPORT_MAX_BYTES,
  DRY_RUN_DEFAULT_TIMEOUT_MS,
  FEATURE_DEFAULT_TIMEOUT_MS,
  RUN_EXIT_WAIT_MS,
  DONE_SCAN_TAIL_BYTES,
  RUN_LOG_TAIL_CHARS,
  WAIT_DEFAULT_TIMEOUT_MS,
  WAIT_MAX_TIMEOUT_MS,
  WAIT_DEFAULT_POLL_MS,
  WAIT_MAX_EVENTS,
  artifactAddress,
  pageBaseUrlOf,
  readJsonFile,
  requireFlowParam,
  requireAdapterParam,
  latestReportSummary,
  tailText,
  eventsFileHasDone,
  makeRunState,
  runStatusOf,
  waitForRunExit,
}
