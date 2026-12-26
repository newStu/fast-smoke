'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { createCliHarness } = require('../test-support/cliHarness.cjs')

const MCP_BIN = path.join(__dirname, '..', 'dist', 'bin', 'mcp.cjs')
const TESTBED_ADAPTER = path.join(__dirname, '..', 'dist', 'src', 'testbed', 'adapter.cjs')
const runMcp = createCliHarness(MCP_BIN)

function writeFile(root, rel, content) {
  const abs = path.join(root, rel)
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, typeof content === 'string' ? content : JSON.stringify(content, null, 2))
  return abs
}

/** 交互式 MCP stdio 客户端（按 id 配对响应，供后台 run 轮询用）。 */
function startMcpClient(cwd) {
  const child = spawn(process.execPath, [MCP_BIN], { cwd, stdio: ['pipe', 'pipe', 'pipe'] })
  let buffer = ''
  let stderr = ''
  const waiters = new Map()
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk) => { stderr += chunk })
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    buffer += chunk
    let idx
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx)
      buffer = buffer.slice(idx + 1)
      if (!line.trim()) continue
      const message = JSON.parse(line)
      const waiter = waiters.get(message.id)
      if (waiter) {
        waiters.delete(message.id)
        waiter.resolve(message)
      }
    }
  })
  let nextId = 1
  function request(method, params) {
    const id = nextId
    nextId += 1
    const promise = new Promise((resolve) => { waiters.set(id, { resolve }) })
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
    return promise
  }
  async function call(name, args) {
    const response = await request('tools/call', { name, arguments: args || {} })
    if (response.error) throw new Error('JSON-RPC error: ' + response.error.message)
    if (response.result.isError) throw new Error('tool isError: ' + response.result.content[0].text)
    return JSON.parse(response.result.content[0].text)
  }
  function close() {
    return new Promise((resolve) => {
      child.on('close', (code) => resolve({ code, stderr }))
      child.stdin.end()
    })
  }
  return { request, call, close, child }
}

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-mcp-cli-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** 起 stdio server 子进程：按行写请求，按行读响应，stdin 关闭后等退出。 */
function runMcpSession(cwd, messages, extraArgs = []) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [MCP_BIN, ...extraArgs], { cwd, stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', reject)
    child.on('close', (code) => {
      const responses = stdout.split('\n').filter((line) => line.trim()).map((line) => JSON.parse(line))
      resolve({ code, responses, stderr, stdout })
    })
    for (const message of messages) {
      child.stdin.write(JSON.stringify(message) + '\n')
    }
    child.stdin.end()
  })
}

test('bin/mcp.cjs：stdio 会话——initialize → tools/list → tools/call list_flows / 坏请求，stdout 纯 JSON 行，EOF 退出 0', async (t) => {
  const cwd = tempDir(t)
  const flow = {
    kind: 'smoke-flow', version: 1, name: 'demo-flow', target: 'testbed',
    steps: [{ op: 'goto', path: '/fixture.html' }],
  }
  fs.mkdirSync(path.join(cwd, 'scripts', 'flows'), { recursive: true })
  fs.writeFileSync(path.join(cwd, 'scripts', 'flows', 'demo-flow.json'), JSON.stringify(flow))
  fs.mkdirSync(path.join(cwd, 'smoke-out', 'tmp', 'demo-flow'), { recursive: true })
  fs.writeFileSync(path.join(cwd, 'smoke-out', 'tmp', 'demo-flow', 'demo-flow.json'), JSON.stringify({ kind: 'smoke-report', pass: true, mode: 'batch', failedStep: null, durationMs: 10 }))

  const { code, responses, stderr, stdout } = await runMcpSession(cwd, [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'smoke_list_flows', arguments: {} } },
    { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'smoke_read_report', arguments: { flow: 'demo-flow' } } },
    { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'smoke_read_report', arguments: { flow: '../escape' } } },
    { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'smoke_read_events', arguments: { path: 'smoke-out/nope.live.jsonl' } } },
  ])
  assert.equal(code, 0)
  assert.match(stderr, /\[smoke-mcp\] ready cwd=/)
  // stdout 每一行都是 JSON-RPC（无杂音）；通知不回 → 6 条请求 6 条响应
  assert.equal(responses.length, 6)
  assert.deepEqual(responses.map((r) => r.id), [1, 2, 3, 4, 5, 6])
  assert.equal(responses[0].result.protocolVersion, '2024-11-05')
  assert.deepEqual(responses[1].result.tools.map((x) => x.name), [
    'smoke_list_flows', 'smoke_dry_run', 'smoke_read_report', 'smoke_read_events',
    'smoke_run_flow', 'smoke_wait_flow', 'smoke_feature_report', 'smoke_probe',
  ])
  const list = JSON.parse(responses[2].result.content[0].text)
  assert.equal(list.count, 1)
  assert.equal(list.flows[0].name, 'demo-flow')
  assert.equal(list.flows[0].latestReport.pass, true)
  const report = JSON.parse(responses[3].result.content[0].text)
  assert.equal(report.report.pass, true)
  assert.equal(responses[4].result.isError, true)
  assert.match(responses[4].result.content[0].text, /flow 名|拒绝/)
  assert.equal(responses[5].result.isError, true)
  assert.match(responses[5].result.content[0].text, /文件不存在/)
  // stdout 无多余文本（每行均以 { 开头）
  for (const line of stdout.trim().split('\n')) assert.equal(line.startsWith('{'), true)
})

test('bin/mcp.cjs：smoke_run_flow 后台 run → 轮询 smoke_read_events 到 done → smoke_read_report 与磁盘一致 → smoke_feature_report 聚合', async (t) => {
  const cwd = tempDir(t)
  writeFile(cwd, 'scripts/smoke-adapter.cjs', 'module.exports = require(' + JSON.stringify(TESTBED_ADAPTER) + ')\n')
  writeFile(cwd, 'scripts/flows/mcp-run-probe.json', {
    kind: 'smoke-flow',
    version: 1,
    name: 'mcp-run-probe',
    target: 'testbed',
    steps: [
      { op: 'goto', path: '/fixture.html?quiet=1' },
      { op: 'wait', target: '#title' },
      { op: 'assert', target: '#title', text: 'Testbed Fixture' },
    ],
  })
  writeFile(cwd, 'scripts/flows/m-probe.feature.json', {
    kind: 'smoke-feature',
    version: 1,
    name: 'M功能',
    points: [{ file: 'mcp-run-probe', title: '探针场景' }],
  })
  const client = startMcpClient(cwd)
  try {
    const init = await client.request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1' } })
    assert.equal(init.result.protocolVersion, '2024-11-05')

    const handle = await client.call('smoke_run_flow', { flow: 'mcp-run-probe', report: true })
    assert.equal(handle.flow, 'mcp-run-probe')
    assert.equal(typeof handle.runId, 'string')
    assert.equal(typeof handle.pid, 'number')
    assert.equal(handle.reportPath, 'smoke-out/tmp/mcp-run-probe/mcp-run-probe.json')
    assert.equal(handle.eventsPath, 'smoke-out/tmp/mcp-run-probe/mcp-run-probe.live.jsonl')
    assert.equal(handle.logPath, 'smoke-out/tmp/mcp-run-probe/mcp-run-probe.run.log')
    assert.equal(handle.reportHtmlPath, 'smoke-out/tmp/mcp-run-probe/mcp-run-probe.report.html')
    assert.equal(handle.hint, null)
    assert.match(handle.command, /bin[\\/]run\.cjs --adapter scripts\/smoke-adapter\.cjs scripts\/flows\/mcp-run-probe\.json/)
    // 可打开地址：本机报告页服务（127.0.0.1 回环）+ file:// 兜底
    assert.match(handle.pageBaseUrl, /^http:\/\/127\.0\.0\.1:\d+\/$/)
    assert.equal(handle.reportHtmlUrl, handle.pageBaseUrl + 'tmp/mcp-run-probe/mcp-run-probe.report.html')
    assert.equal(handle.addresses.report.url, handle.pageBaseUrl + 'tmp/mcp-run-probe/mcp-run-probe.json')
    assert.equal(handle.addresses.events.url, handle.pageBaseUrl + 'tmp/mcp-run-probe/mcp-run-probe.live.jsonl')
    assert.equal(handle.addresses.log.url, handle.pageBaseUrl + 'tmp/mcp-run-probe/mcp-run-probe.run.log')
    assert.equal(handle.addresses.reportHtml.url, handle.reportHtmlUrl)
    assert.equal(handle.addresses.reportHtml.absPath, path.join(cwd, 'smoke-out', 'tmp', 'mcp-run-probe', 'mcp-run-probe.report.html'))
    assert.match(handle.addresses.reportHtml.fileUrl, /^file:\/\/\//)

    // 轮询事件流直到 done（工具立即返回，不阻塞等 flow 跑完）
    let offset = 0
    const seen = []
    let hasDone = false
    let sawRun = false
    const deadline = Date.now() + 60000
    while (!hasDone && Date.now() < deadline) {
      const chunk = await client.call('smoke_read_events', { flow: 'mcp-run-probe', offset })
      seen.push(...chunk.events)
      offset = chunk.nextOffset
      if (chunk.run) sawRun = true
      hasDone = chunk.hasDone
      if (!hasDone) await new Promise((resolve) => setTimeout(resolve, 100))
    }
    assert.equal(sawRun, true, 'read_events 应附后台 run 状态')
    assert.equal(hasDone, true, '轮询超时未见 done：' + JSON.stringify(seen.map((e) => e.type)))
    assert.equal(seen[0].type, 'started')
    assert.equal(seen[seen.length - 1].type, 'done')
    assert.equal(seen[seen.length - 1].pass, true)

    // 见 done 即取报告：MCP 返回与磁盘报告 JSON 逐字段一致
    const read = await client.call('smoke_read_report', { flow: 'mcp-run-probe' })
    assert.equal(read.path, 'smoke-out/tmp/mcp-run-probe/mcp-run-probe.json')
    const onDisk = JSON.parse(fs.readFileSync(path.join(cwd, 'smoke-out', 'tmp', 'mcp-run-probe', 'mcp-run-probe.json'), 'utf8'))
    assert.deepEqual(read.report, onDisk)
    assert.equal(read.report.kind, 'smoke-report')
    assert.equal(read.report.version, 1)
    assert.equal(read.report.flow, 'mcp-run-probe')
    assert.equal(read.report.target, 'testbed')
    assert.equal(read.report.pass, true)
    assert.equal(read.report.env, false)
    assert.equal(read.report.mode, 'batch')
    assert.equal(read.report.failedStep, null)
    assert.equal(read.report.steps.length, 3)
    assert.match(read.report.screenshots.join(', '), /smoke-out\/tmp\/mcp-run-probe\/final\.png/)
    // 报告自身的可打开地址 + 同名 HTML 报告地址；用真 HTTP 请求确认能打开
    assert.equal(read.address.url, handle.pageBaseUrl + 'tmp/mcp-run-probe/mcp-run-probe.json')
    assert.equal(read.address.absPath, path.join(cwd, 'smoke-out', 'tmp', 'mcp-run-probe', 'mcp-run-probe.json'))
    assert.match(read.address.fileUrl, /^file:\/\/\//)
    assert.equal(read.pageBaseUrl, handle.pageBaseUrl)
    assert.equal(read.reportHtml.path, 'smoke-out/tmp/mcp-run-probe/mcp-run-probe.report.html')
    assert.equal(read.reportHtml.url, handle.reportHtmlUrl)
    assert.equal(read.reportHtmlHint, null)
    const reportResp = await fetch(read.address.url)
    assert.equal(reportResp.status, 200)
    assert.equal((await reportResp.json()).flow, 'mcp-run-probe')
    const htmlResp = await fetch(read.reportHtml.url)
    assert.equal(htmlResp.status, 200)
    assert.match(htmlResp.headers.get('content-type'), /text\/html/)
    const htmlText = await htmlResp.text()
    assert.match(htmlText, /mcp-run-probe/)
    const indexResp = await fetch(handle.pageBaseUrl)
    assert.equal(indexResp.status, 200)
    const indexText = await indexResp.text()
    assert.match(indexText, /冒烟数据看板/)
    assert.match(indexText, /href="tmp\/mcp-run-probe\/mcp-run-probe\.report\.html">报告↗/)
    assert.match(indexText, /mcp-run-probe/)

    // 游标读到头：空批、无 done；run 状态是即时快照，轮询到进程退出再断言终态
    // （done 事件先于报告落盘与进程退出，done 后立即读 exitCode 会撞到 null 竞态，样板见 mcpTools 轮询 break）
    let tail = null
    const exitDeadline = Date.now() + 10000
    while (Date.now() < exitDeadline) {
      tail = await client.call('smoke_read_events', { flow: 'mcp-run-probe', offset })
      if (!tail.run.alive) break
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    assert.deepEqual(tail.events, [])
    assert.equal(tail.hasDone, false)
    assert.equal(tail.run.exitCode, 0)
    assert.equal(tail.run.alive, false)

    // 列 flow：带最近报告摘要 + 报告页首页
    const list = await client.call('smoke_list_flows', {})
    const entry = list.flows.find((f) => f.name === 'mcp-run-probe')
    assert.equal(entry.latestReport.pass, true)
    assert.equal(list.pageBaseUrl, handle.pageBaseUrl)

    // 功能级报告：聚合刚跑完的报告（中文文件名地址可打开）
    const feature = await client.call('smoke_feature_report', { feature: 'm-probe' })
    assert.equal(feature.exitCode, 0)
    assert.equal(feature.feature, 'M功能')
    assert.equal(feature.htmlPath, 'smoke-out/M功能/M功能.feature.html')
    assert.equal(feature.htmlAddress.url, handle.pageBaseUrl + encodeURIComponent('M功能') + '/' + encodeURIComponent('M功能.feature.html'))
    assert.equal(feature.pageBaseUrl, handle.pageBaseUrl)
    assert.equal(fs.existsSync(path.join(cwd, 'smoke-out', 'M功能', 'M功能.feature.html')), true)
    assert.equal(fs.existsSync(path.join(cwd, 'smoke-out', 'tmp', 'mcp-run-probe', 'mcp-run-probe.report.html')), true)
    const featureResp = await fetch(feature.htmlAddress.url)
    assert.equal(featureResp.status, 200)
    assert.match(await featureResp.text(), /M功能冒烟/)
  } finally {
    await client.close()
  }
})

test('bin/mcp.cjs：--cwd 钉死项目根——从别的 cwd 启动也只看 --cwd 的 scripts/flows；坏参数退出 1；--help 退出 0', async (t) => {
  const project = tempDir(t)
  const elsewhere = tempDir(t)
  writeFile(project, 'scripts/flows/pinned-flow.json', { kind: 'smoke-flow', version: 1, name: 'pinned-flow', steps: [{ op: 'goto', path: '/x' }] })
  // 别的 cwd 里有另一个 flow：--cwd 固定后只应看到 project 的
  writeFile(elsewhere, 'scripts/flows/other-flow.json', { kind: 'smoke-flow', version: 1, name: 'other-flow', steps: [{ op: 'goto', path: '/y' }] })

  const { code, responses, stderr } = await runMcpSession(elsewhere, [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'smoke_list_flows', arguments: {} } },
  ], ['--cwd', project])
  assert.equal(code, 0)
  assert.match(stderr, /ready cwd=.*pinned|ready cwd=/)
  const list = JSON.parse(responses[1].result.content[0].text)
  assert.equal(list.cwd, project)
  assert.deepEqual(list.flows.map((f) => f.name), ['pinned-flow'])
  assert.equal(typeof list.pageBaseUrl, 'string')

  // 缺目录 / 未知参数 / --help：参数面不涉 stdio，走进程内 harness；stdio 会话仍保留真进程 spawn
  const missing = await runMcp(['--cwd', path.join(project, 'nope')], elsewhere)
  assert.equal(missing.status, 1)
  assert.match(missing.stderr, /--cwd 不是目录/)
  const unknown = await runMcp(['--nope'], elsewhere)
  assert.equal(unknown.status, 1)
  assert.match(unknown.stderr, /未知参数/)
  const help = await runMcp(['--help'], elsewhere)
  assert.equal(help.status, 0)
  assert.match(help.stdout, /用法: node bin\/mcp\.cjs \[--cwd <项目根>\]/)
})
