'use strict'
/**
 * MCP 工具层：工具目录（name / description / inputSchema）+ handler 实现。
 * 只读面（P1）：smoke_list_flows / smoke_dry_run / smoke_read_report / smoke_read_events。
 * 执行面（P2）：smoke_run_flow / smoke_feature_report——复用 bin/run.cjs / bin/feature.cjs 子进程，
 * 不在本层内嵌 runFlow（拍板 Q4：后台进程 + 事件轮询）。
 * 安全面（拍板 Q5）：路径参数全部经 paths.cjs 白名单校验；flow 只认 scripts/flows/ 清单。
 */

const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { McpToolError } = require('./protocol.cjs')
const {
  FLOWS_DIR,
  resolveWithinCwd,
  resolveFlowFile,
  flowOutFile,
} = require('./paths.cjs')

const RUN_BIN = path.join(__dirname, '..', '..', 'bin', 'run.cjs')
const FEATURE_BIN = path.join(__dirname, '..', '..', 'bin', 'feature.cjs')
/** 项目适配器的缺省位置（三个项目同款布局；可用参数覆盖，仍限 cwd 内） */
const DEFAULT_ADAPTER_REL = 'scripts/smoke-adapter.cjs'
/** 单次轮询最多读多少字节的事件流（超出留到下次 poll） */
const EVENTS_READ_MAX_BYTES = 2 * 1024 * 1024
/** 报告读取上限 */
const REPORT_MAX_BYTES = 5 * 1024 * 1024
/** dry-run 子进程超时（dry-run 秒级；Electron 线冷启动留足余量） */
const DRY_RUN_DEFAULT_TIMEOUT_MS = 120000

// ---------- 共用小件 ----------

function readJsonFile(abs, what) {
  let raw
  try {
    raw = fs.readFileSync(abs, 'utf8')
  } catch (err) {
    throw new McpToolError(what + '不存在或不可读: ' + abs + '（' + (err && err.message ? err.message : String(err)) + '）')
  }
  try {
    return JSON.parse(raw)
  } catch (err) {
    throw new McpToolError(what + '不是合法 JSON: ' + abs)
  }
}

/** flow 参数 → 校验过的 { abs, rel }；flow 名过安全规则 + 文件必须在 scripts/flows/ 下存在。 */
function requireFlowParam(cwd, name) {
  const resolved = resolveFlowFile(cwd, name)
  if (!resolved.ok) throw new McpToolError(resolved.error)
  if (!fs.existsSync(resolved.abs)) {
    throw new McpToolError('flow 不存在: ' + resolved.rel + '（flow 只认 scripts/flows/ 白名单清单）')
  }
  return resolved
}

/** 适配器参数：缺省 scripts/smoke-adapter.cjs；显式传时仍限 cwd 内且必须存在。 */
function requireAdapterParam(cwd, adapterRel) {
  const rel = adapterRel === undefined || adapterRel === null || adapterRel === '' ? DEFAULT_ADAPTER_REL : adapterRel
  const resolved = resolveWithinCwd(cwd, rel)
  if (!resolved.ok) throw new McpToolError(resolved.error)
  if (!fs.existsSync(resolved.abs)) {
    throw new McpToolError('适配器不存在: ' + resolved.rel + '（缺省 scripts/smoke-adapter.cjs，可用 adapter 参数指向 cwd 内其他适配器）')
  }
  return resolved
}

/** flow 的最近报告摘要（smoke-out/<name>.json 不存在 / 解析失败 → null，不打断清单）。 */
function latestReportSummary(cwd, flowName) {
  const reportPath = path.join(cwd, 'smoke-out', flowName + '.json')
  let report
  try {
    report = JSON.parse(fs.readFileSync(reportPath, 'utf8'))
  } catch (_err) {
    return null
  }
  let mtimeIso = null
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

// ---------- P1 只读面工具 ----------

/** 列 scripts/flows/*.json：flow（带最近报告摘要）与 feature 清单分开标注；坏文件不炸清单。 */
function listFlows(args, ctx) {
  const cwd = ctx.cwd
  const flowsDirAbs = path.join(cwd, FLOWS_DIR)
  const flows = []
  let entries = []
  try {
    entries = fs.readdirSync(flowsDirAbs, { withFileTypes: true })
  } catch (_err) {
    return { cwd, note: '项目还没有 ' + FLOWS_DIR + '/ 目录', count: 0, flows: [] }
  }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue
    const abs = path.join(flowsDirAbs, entry.name)
    let parsed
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
  return { cwd, count: flows.length, flows }
}

/** dry-run（选择器分诊，秒级）：复用 bin/run.cjs --dry-run 子进程，跑完读报告回传。 */
function dryRunFlow(args, ctx) {
  const cwd = ctx.cwd
  const flow = requireFlowParam(cwd, args.flow)
  const adapter = requireAdapterParam(cwd, args.adapter)
  const timeoutMs = args.timeoutMs === undefined ? DRY_RUN_DEFAULT_TIMEOUT_MS : Number(args.timeoutMs)
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000) {
    throw new McpToolError('timeoutMs 需要 ≥1000 的整数毫秒')
  }
  const result = spawnSync(process.execPath, [RUN_BIN, '--adapter', adapter.rel, flow.rel, '--dry-run'], {
    cwd,
    encoding: 'utf8',
    timeout: timeoutMs,
  })
  if (result.error) {
    throw new McpToolError('dry-run 子进程启动失败: ' + result.error.message)
  }
  if (result.signal) {
    throw new McpToolError('dry-run 超过 ' + timeoutMs + 'ms 被终止（signal=' + result.signal + '）；可加大 timeoutMs 重试')
  }
  // flow 名校验已由 requireFlowParam 做过；报告路径固定 smoke-out/<name>.json
  const reportPath = path.join(cwd, 'smoke-out', path.basename(flow.abs, '.json') + '.json')
  if (!fs.existsSync(reportPath)) {
    // 校验失败 / 环境起不来等不落报告的路径：把 stderr 带回去
    throw new McpToolError('dry-run 未落报告（exit=' + result.status + '）\n' + String(result.stderr || '').trim())
  }
  const report = readJsonFile(reportPath, 'dry-run 报告')
  return { exitCode: result.status, report }
}

// ---------- 报告 / 事件流读取 ----------

/** 读报告：flow 名（→ smoke-out/<name>.json）或 cwd 内相对 path，二选一。 */
function readReport(args, ctx) {
  const cwd = ctx.cwd
  let target
  if (args.flow !== undefined && args.path !== undefined) {
    throw new McpToolError('flow 与 path 只能给一个')
  }
  if (args.flow !== undefined) {
    target = flowOutFile(cwd, args.flow, '.json')
    if (!target.ok) throw new McpToolError(target.error)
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
  return { path: target.rel, bytes: stat.size, report }
}

/**
 * 读事件流（增量轮询）：flow 名（→ smoke-out/<name>.live.jsonl）或 cwd 内相对 path。
 * offset 为字节游标（上次返回的 nextOffset）；返回整行事件数组；行尾不完整（正写一半）的字节
 * 留到下次。hasDone 只要在本次读到的完整行里见过 type:'done' 即真（done 恒为末条事件，
 * 见到即可取报告）；limit 只截「回传条数」，游标仍推进到本次已解析的完整行末尾。
 */
function readEvents(args, ctx) {
  const cwd = ctx.cwd
  let target
  if (args.flow !== undefined && args.path !== undefined) {
    throw new McpToolError('flow 与 path 只能给一个')
  }
  if (args.flow !== undefined) {
    target = flowOutFile(cwd, args.flow, '.live.jsonl')
    if (!target.ok) throw new McpToolError(target.error)
    if (!fs.existsSync(target.abs)) {
      throw new McpToolError('事件流不存在: ' + target.rel + '（还没跑过？batch/live 都会写这个文件）')
    }
  } else if (args.path !== undefined) {
    target = resolveWithinCwd(cwd, args.path)
    if (!target.ok) throw new McpToolError(target.error)
    if (!fs.existsSync(target.abs)) throw new McpToolError('文件不存在: ' + target.rel)
  } else {
    throw new McpToolError('需要 flow（名）或 path（cwd 内相对路径）参数之一')
  }
  const offset = args.offset === undefined ? 0 : Number(args.offset)
  if (!Number.isInteger(offset) || offset < 0) throw new McpToolError('offset 需要 ≥0 的整数（字节游标）')
  const limit = args.limit === undefined ? 200 : Number(args.limit)
  if (!Number.isInteger(limit) || limit < 1) throw new McpToolError('limit 需要 ≥1 的整数')

  const fd = fs.openSync(target.abs, 'r')
  let events = []
  let nextOffset = offset
  let fileSizeBytes = 0
  let truncated = false
  let hasDone = false
  let brokenLines = 0
  try {
    fileSizeBytes = fs.fstatSync(fd).size
    if (offset >= fileSizeBytes) {
      return { path: target.rel, fileSizeBytes, events: [], nextOffset: offset, truncated: false, hasDone: false }
    }
    const readLen = Math.min(fileSizeBytes - offset, EVENTS_READ_MAX_BYTES)
    const buf = Buffer.alloc(readLen)
    fs.readSync(fd, buf, 0, readLen, offset)
    let text = buf.toString('utf8')
    // 行尾不完整的半行（写入进行中）留到下次：游标只推进到最后一个换行为止
    const lastNewline = text.lastIndexOf('\n')
    if (lastNewline < 0) {
      return { path: target.rel, fileSizeBytes, events: [], nextOffset: offset, truncated: false, hasDone: false }
    }
    text = text.slice(0, lastNewline + 1)
    const lines = text.split('\n').filter((line) => line.length > 0)
    const parsed = []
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
  const result = {
    path: target.rel,
    fileSizeBytes,
    events,
    nextOffset,
    truncated,
    hasDone,
  }
  if (brokenLines) result.brokenLines = brokenLines
  return result
}

// ---------- 工具目录 ----------

function defineMcpTools(ctx) {
  void ctx
  return [
    {
      name: 'smoke_list_flows',
      description: '列出当前项目 scripts/flows/ 下的冒烟 flow 与功能级清单（kind: smoke-feature），每条 flow 附最近一次报告摘要（pass / mode / failedStep / 耗时）。无参数。',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      handler: listFlows,
    },
    {
      name: 'smoke_dry_run',
      description: '对一条 flow 跑 dry-run（只找不点的选择器分诊，秒级）：起环境但不派发事件，返回带 pending 清单的完整报告 JSON。flow 名只认 scripts/flows/ 白名单；秒级同步返回，不产生浏览器之外的长任务。',
      inputSchema: {
        type: 'object',
        properties: {
          flow: { type: 'string', description: 'flow 名（scripts/flows/<flow>.json）' },
          adapter: { type: 'string', description: '可选：适配器相对路径，缺省 scripts/smoke-adapter.cjs' },
          timeoutMs: { type: 'integer', description: '可选：子进程超时毫秒，缺省 120000' },
        },
        required: ['flow'],
        additionalProperties: false,
      },
      handler: dryRunFlow,
    },
    {
      name: 'smoke_read_report',
      description: '读一条 flow 的冒烟报告 JSON（smoke-out/<flow>.json），或按 cwd 内相对 path 读其他报告文件。smoke_run_flow 跑完（事件流出现 done）后用它取最终报告。',
      inputSchema: {
        type: 'object',
        properties: {
          flow: { type: 'string', description: 'flow 名 → smoke-out/<flow>.json' },
          path: { type: 'string', description: '或：cwd 内相对路径（拒绝 .. 与绝对路径）' },
        },
        additionalProperties: false,
      },
      handler: readReport,
    },
    {
      name: 'smoke_read_events',
      description: '增量读一条 flow 的事件流 JSONL（smoke-out/<flow>.live.jsonl）：传上次返回的 nextOffset 作 offset 轮询进度；返回事件数组 + nextOffset + hasDone（见到 done 即终态，随后用 smoke_read_report 取报告）。batch 与 smoke_run_flow 后台跑都写这个文件。',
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
      handler: readEvents,
    },
  ]
}

module.exports = {
  DEFAULT_ADAPTER_REL,
  DRY_RUN_DEFAULT_TIMEOUT_MS,
  EVENTS_READ_MAX_BYTES,
  REPORT_MAX_BYTES,
  RUN_BIN,
  FEATURE_BIN,
  defineMcpTools,
  // 导出实现便于 node --test 直测（不经协议层）
  listFlows,
  dryRunFlow,
  readReport,
  readEvents,
}
