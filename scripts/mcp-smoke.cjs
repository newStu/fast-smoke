#!/usr/bin/env node
'use strict'
/**
 * MCP 全链出账脚本：对一个接入了 fast-smoke 的项目做端到端 MCP 验收。
 *
 * 用法：node scripts/mcp-smoke.cjs <项目根> [--flow <name>]
 *   <项目根>  必填：MCP server 的绑定项目（spawn bin/mcp.cjs 时 cwd=该项目根，拍板 Q2 每项目一实例）
 *   --flow    跑哪条 flow（缺省 boot-files），必须是该项目 scripts/flows/ 下安全名
 *
 * 全链（与 2026-12-19 真机验收同口径）：
 *   initialize → tools/list 断言六件工具 → smoke_list_flows → smoke_dry_run →
 *   安全面 isError 断言（../flows/x.json 穿越拒绝 + 非法 flow 名拒绝）→
 *   smoke_run_flow 拿句柄（pid / 报告 / 事件流 / fileUrl 地址）→
 *   smoke_read_events 增量轮询至 done（断言 done.pass）→ run 退出 exitCode=0 →
 *   smoke_read_report 与磁盘 smoke-out/<flow>/<flow>.json deepEqual（同构）且 pass=true。
 *
 * 任一断言失败：exit 1（输出 [mcp-smoke] FAILED: 原因）；全过：输出 [mcp-smoke] PASSED，exit 0。
 * 零依赖（node 内置模块），node >= 18。
 */

const fs = require('node:fs')
const path = require('node:path')
const readline = require('node:readline')
const { spawn } = require('node:child_process')

const REQUIRED_TOOLS = [
  'smoke_list_flows',
  'smoke_dry_run',
  'smoke_read_report',
  'smoke_read_events',
  'smoke_run_flow',
  'smoke_feature_report',
  'smoke_probe',
]
const SAFE_FLOW_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const RUN_POLL_MS = 800
const RUN_TIMEOUT_MS = 240000
const EXIT_POLL_MAX_MS = 8000
const HARD_KILL_MS = 300000

let exitCode = 0
const child = { proc: null }

function fail(msg) {
  console.error('[mcp-smoke] FAILED: ' + msg)
  exitCode = 1
}

function assert(cond, msg) {
  if (!cond) {
    fail(msg)
    throw new Error('ASSERT_ABORT: ' + msg)
  }
  return cond
}

/* ---------- 参数 ---------- */

const argv = process.argv.slice(2)
let projectRoot = null
let flow = 'boot-files'
for (let i = 0; i < argv.length; i += 1) {
  const arg = argv[i]
  if (arg === '--flow') {
    flow = argv[(i += 1)]
    if (!flow) { fail('--flow 缺少值'); process.exit(1) }
  } else if (arg === '--help' || arg === '-h') {
    console.log('用法: node scripts/mcp-smoke.cjs <项目根> [--flow <name>]')
    process.exit(0)
  } else if (projectRoot == null) {
    projectRoot = arg
  } else {
    fail('多余参数: ' + arg)
    process.exit(1)
  }
}
if (!projectRoot) {
  console.error('[mcp-smoke] FAILED: 缺少 <项目根> 参数')
  process.exit(1)
}
projectRoot = path.resolve(projectRoot)
if (!fs.existsSync(projectRoot) || !fs.statSync(projectRoot).isDirectory()) {
  console.error('[mcp-smoke] FAILED: 项目根不存在或不是目录: ' + projectRoot)
  process.exit(1)
}
if (!SAFE_FLOW_NAME.test(flow)) {
  console.error('[mcp-smoke] FAILED: --flow 不是安全名: ' + flow)
  process.exit(1)
}
const flowFile = path.join(projectRoot, 'scripts', 'flows', flow + '.json')
if (!fs.existsSync(flowFile)) {
  console.error('[mcp-smoke] FAILED: flow 不存在: ' + flowFile)
  process.exit(1)
}

/* ---------- stdio JSON-RPC 客户端 ---------- */

const mcpJs = path.resolve(__dirname, '..', 'dist', 'bin', 'mcp.cjs')
child.proc = spawn(process.execPath, [mcpJs], { cwd: projectRoot, stdio: ['pipe', 'pipe', 'pipe'] })
child.proc.stderr.on('data', (d) => { /* stderr 打 [smoke-mcp] ready 等；留待失败诊断 */ })

const pending = new Map()
let nextId = 1

readline.createInterface({ input: child.proc.stdout }).on('line', (line) => {
  const text = line.trim()
  if (!text) return
  let msg = null
  try { msg = JSON.parse(text) } catch (_err) { return }
  if (msg && msg.id != null && pending.has(msg.id)) {
    const entry = pending.get(msg.id)
    pending.delete(msg.id)
    if (msg.error) entry.reject(new Error('rpc ' + msg.error.code + ' ' + msg.error.message))
    else entry.resolve(msg.result)
  }
})

function request(method, params, timeoutMs = 20000) {
  const id = nextId
  nextId += 1
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(new Error('rpc timeout: ' + method))
    }, timeoutMs)
    pending.set(id, {
      resolve: (result) => { clearTimeout(timer); resolve(result) },
      reject: (err) => { clearTimeout(timer); reject(err) },
    })
    child.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  })
}

function notify(method, params) {
  child.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n')
}

/** tools/call → 解包 content[0].text 的 JSON 结果（连同 isError 一起返回）。 */
async function callTool(name, args, timeoutMs) {
  const res = await request('tools/call', { name, arguments: args }, timeoutMs)
  const isError = res.isError === true
  let data = null
  if (!isError) {
    const text = res.content && res.content[0] && res.content[0].text
    data = JSON.parse(text)
  }
  return { isError, data, raw: res }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/* ---------- 主流程 ---------- */

async function main() {
  const t0 = Date.now()

  // 1) initialize
  const init = await request('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'mcp-smoke', version: '1.0.0' },
  })
  assert(init && init.serverInfo && init.serverInfo.name, 'initialize 缺 serverInfo.name')
  assert(init.capabilities && init.capabilities.tools, 'initialize 缺 capabilities.tools')
  console.log('[mcp-smoke] initialize ok server=' + init.serverInfo.name + ' ' + (init.serverInfo.version || ''))
  notify('notifications/initialized')

  // 2) tools/list：六件工具齐
  const tools = await request('tools/list', {})
  const names = (tools.tools || []).map((t) => t.name)
  const missing = REQUIRED_TOOLS.filter((n) => !names.includes(n))
  assert(missing.length === 0, 'tools/list 缺工具: ' + missing.join(','))
  console.log('[mcp-smoke] tools/list ok ' + REQUIRED_TOOLS.length + '/' + REQUIRED_TOOLS.length)

  // 3) smoke_list_flows：清单非空 + cwd 绑定正确
  const flows = await callTool('smoke_list_flows', {})
  assert(!flows.isError, 'smoke_list_flows isError: ' + JSON.stringify(flows.raw.content))
  assert(flows.data.count > 0, 'smoke_list_flows count=0（scripts/flows 扫描失效？）')
  const cwdNorm = (s) => String(s || '').replace(/[\\/]+$/, '').toLowerCase()
  assert(cwdNorm(flows.data.cwd) === cwdNorm(projectRoot), 'smoke_list_flows.cwd=' + flows.data.cwd + ' != ' + projectRoot)
  console.log('[mcp-smoke] smoke_list_flows ok count=' + flows.data.count)

  // 4) smoke_dry_run：CLI 同一 runFlow 路径的报告可读回（dry-run 依赖点击挂起是预期语义，不断言 exitCode）
  const dry = await callTool('smoke_dry_run', { flow }, 150000)
  assert(!dry.isError, 'smoke_dry_run isError: ' + JSON.stringify(dry.raw.content))
  assert(dry.data && dry.data.report && dry.data.report.mode === 'dry-run', 'smoke_dry_run 报告缺 mode=dry-run')
  assert(typeof dry.data.exitCode === 'number', 'smoke_dry_run 缺 exitCode')
  console.log('[mcp-smoke] smoke_dry_run ok mode=dry-run exitCode=' + dry.data.exitCode)

  // 5) 安全面：穿越与非法名 → isError（cwd 白名单 / isSafeFlowName 生效）
  const traversal = await callTool('smoke_dry_run', { flow: '../flows/x.json' })
  assert(traversal.isError === true, '../flows/x.json 未被拒绝（应为 isError）')
  const badName = await callTool('smoke_dry_run', { flow: 'bad name!' })
  assert(badName.isError === true, '非法 flow 名未被拒绝（应为 isError）')
  console.log('[mcp-smoke] 安全面 ok（../ 穿越 / 非法名 均 isError）')

  // 6) smoke_run_flow：句柄
  const run = await callTool('smoke_run_flow', { flow, report: true }, 30000)
  assert(!run.isError, 'smoke_run_flow isError: ' + JSON.stringify(run.raw.content))
  const handle = run.data
  assert(handle.runId, '句柄缺 runId')
  assert(Number(handle.pid) > 0, '句柄缺 pid')
  assert(handle.reportPath === 'smoke-out/' + flow + '/' + flow + '.json', '句柄 reportPath 异常: ' + handle.reportPath)
  assert(handle.eventsPath === 'smoke-out/' + flow + '/' + flow + '.live.jsonl', '句柄 eventsPath 异常: ' + handle.eventsPath)
  assert(typeof handle.fileUrl === 'string' && handle.fileUrl.indexOf('file://') === 0, '句柄 fileUrl 异常: ' + handle.fileUrl)
  console.log('[mcp-smoke] smoke_run_flow ok runId=' + handle.runId + ' pid=' + handle.pid + ' fileUrl=' + handle.fileUrl)

  // 7) smoke_read_events：增量轮询至 done
  let offset = 0
  let doneEvent = null
  let lastRunStatus = null
  const deadline = Date.now() + RUN_TIMEOUT_MS
  while (Date.now() < deadline) {
    const ev = await callTool('smoke_read_events', { flow, offset }, 15000)
    assert(!ev.isError, 'smoke_read_events isError: ' + JSON.stringify(ev.raw.content))
    offset = ev.data.nextOffset
    lastRunStatus = ev.data.run || lastRunStatus
    if (ev.data.hasDone) {
      doneEvent = ev.data.events.find((e) => e && e.type === 'done')
      break
    }
    if (ev.data.run && ev.data.run.alive === false) {
      fail('run 进程已退出但未见 done（exitCode=' + ev.data.run.exitCode + '）logTail=' + (ev.data.run.logTail || '').slice(-400))
      throw new Error('ASSERT_ABORT: run exited without done')
    }
    await sleep(RUN_POLL_MS)
  }
  assert(doneEvent, '轮询超时（' + RUN_TIMEOUT_MS + 'ms）未见 done')
  assert(doneEvent.pass === true, 'done.pass != true（failedStep=' + doneEvent.failedStep + '）')
  console.log('[mcp-smoke] smoke_read_events ok done.pass=true（轮询 ' + (Date.now() - (deadline - RUN_TIMEOUT_MS)) + 'ms）')

  // 8) run 退出收口：exitCode=0（报告后写引擎退出有窗口，等一小会）
  const exitDeadline = Date.now() + EXIT_POLL_MAX_MS
  while (Date.now() < exitDeadline) {
    const ev = await callTool('smoke_read_events', { flow, offset }, 15000)
    lastRunStatus = (ev.data && ev.data.run) || lastRunStatus
    if (lastRunStatus && lastRunStatus.alive === false && lastRunStatus.exitCode === 0) break
    await sleep(500)
  }
  assert(lastRunStatus && lastRunStatus.alive === false, 'run 未退出（alive 仍 true）')
  assert(lastRunStatus.exitCode === 0, 'run exitCode=' + lastRunStatus.exitCode + ' != 0')
  console.log('[mcp-smoke] run 收口 ok exitCode=0')

  // 9) smoke_read_report：与磁盘报告同构（deepEqual）且 pass
  const rep = await callTool('smoke_read_report', { flow }, 30000)
  assert(!rep.isError, 'smoke_read_report isError: ' + JSON.stringify(rep.raw.content))
  assert(rep.data && rep.data.report && rep.data.report.pass === true, 'smoke_read_report report.pass != true')
  const diskText = fs.readFileSync(path.join(projectRoot, 'smoke-out', flow, flow + '.json'), 'utf8')
  const diskReport = JSON.parse(diskText)
  assert.deepStrictEqual(rep.data.report, diskReport, 'MCP 返回报告与磁盘 smoke-out/' + flow + '/' + flow + '.json 不同构')
  console.log('[mcp-smoke] smoke_read_report ok pass=true 与磁盘报告 deepEqual（steps=' + (diskReport.steps || []).length + '）')

  console.log('[mcp-smoke] 全链耗时 ' + (Date.now() - t0) + 'ms')
}

/* ---------- 收尾 ---------- */

const hardKill = setTimeout(() => {
  try { if (child.proc) child.proc.kill() } catch (_err) { /* ignore */ }
  console.error('[mcp-smoke] FAILED: 硬超时 ' + HARD_KILL_MS + 'ms')
  process.exit(1)
}, HARD_KILL_MS)
hardKill.unref()

main()
  .then(() => {
    child.proc.stdin.end()
    return new Promise((resolve) => {
      const t = setTimeout(() => { try { child.proc.kill() } catch (_err) { /* ignore */ } resolve() }, 3000)
      child.proc.once('exit', () => { clearTimeout(t); resolve() })
    })
  })
  .then(() => {
    clearTimeout(hardKill)
    if (exitCode === 0) console.log('[mcp-smoke] PASSED')
    process.exit(exitCode)
  })
  .catch((err) => {
    clearTimeout(hardKill)
    if (!/^ASSERT_ABORT/.test(err.message)) fail('异常: ' + (err && err.message))
    try { if (child.proc) child.proc.kill() } catch (_err) { /* ignore */ }
    process.exit(1)
  })
