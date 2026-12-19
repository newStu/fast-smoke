'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')

const MCP_BIN = path.join(__dirname, '..', 'bin', 'mcp.cjs')

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-mcp-cli-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** 起 stdio server 子进程：按行写请求，按行读响应，stdin 关闭后等退出。 */
function runMcpSession(cwd, messages) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [MCP_BIN], { cwd, stdio: ['pipe', 'pipe', 'pipe'] })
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
  fs.mkdirSync(path.join(cwd, 'smoke-out'), { recursive: true })
  fs.writeFileSync(path.join(cwd, 'smoke-out', 'demo-flow.json'), JSON.stringify({ kind: 'smoke-report', pass: true, mode: 'batch', failedStep: null, durationMs: 10 }))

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
  assert.deepEqual(responses[1].result.tools.map((x) => x.name), ['smoke_list_flows', 'smoke_dry_run', 'smoke_read_report', 'smoke_read_events'])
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
