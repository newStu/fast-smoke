'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const http = require('node:http')
const { spawn, spawnSync } = require('node:child_process')
const { parseArgs } = require('../dist/bin/report.cjs')

const REPORT_BIN = path.join(__dirname, '..', 'dist', 'bin', 'report.cjs')

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-report-cli-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function write(root, rel, content) {
  const abs = path.join(root, rel)
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, typeof content === 'string' ? content : JSON.stringify(content, null, 2))
  return abs
}

test('smoke-report parseArgs：--cwd / --port / --help / 非法值', () => {
  const ok = parseArgs(['--cwd', 'proj', '--port', '4567'])
  assert.equal(ok.cwd, 'proj')
  assert.equal(ok.port, 4567)
  assert.equal(parseArgs(['--port=0']).port, 0)
  assert.equal(parseArgs(['--help']).help, true)
  assert.match(parseArgs(['--port', 'abc']).error, /0–65535/)
  assert.match(parseArgs(['--port', '70000']).error, /0–65535/)
  assert.match(parseArgs(['--cwd']).error, /--cwd/)
  assert.match(parseArgs(['--nope']).error, /未知参数/)
})

test('smoke-report CLI：起本机只读报告列表服务，打印地址并能打开看板式列表（含 expected 说明）', async (t) => {
  const cwd = tempDir(t)
  write(cwd, 'smoke-out/demo-flow.json', {
    kind: 'smoke-report', version: 1, flow: 'demo-flow', target: null, pass: true, env: false, mode: 'batch',
    envChecks: [], failedStep: null, steps: [], network: { total: 0, requests: [] }, consoleErrors: [], screenshots: [],
    trace: null, video: null, durationMs: 12, expected: '演示 flow：验证报告列表展示用例说明',
  })
  write(cwd, 'smoke-out/demo-flow.report.html', '<!doctype html><html><body>demo report</body></html>')

  const child = spawn(process.execPath, [REPORT_BIN, '--cwd', cwd], { encoding: 'utf8' })
  t.after(() => { try { child.kill() } catch (_e) {} })
  let stdout = ''
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('等待报告服务地址超时: ' + stdout)), 15000)
    child.stdout.on('data', (chunk) => {
      stdout += chunk
      const match = stdout.match(/冒烟报告列表: (http:\/\/127\.0\.0\.1:\d+\/)/)
      if (match && /只读 · 仅本机 127\.0\.0\.1/.test(stdout)) { clearTimeout(timer); resolve(match[1]) }
    })
    child.on('exit', (code) => { clearTimeout(timer); reject(new Error('进程提前退出 code=' + code + ' ' + stdout)) })
  })
  assert.match(stdout, /只读 · 仅本机 127\.0\.0\.1/)

  const indexResp = await fetch(url)
  assert.equal(indexResp.status, 200)
  const html = await indexResp.text()
  assert.match(html, /冒烟数据看板/)
  assert.match(html, /demo-flow/)
  assert.match(html, /class="run-desc"/)
  assert.match(html, /演示 flow：验证报告列表展示用例说明/)
  // 单份报告 / 静态文件也可从同一个服务打开
  const reportResp = await fetch(url + 'demo-flow.report.html')
  assert.equal(reportResp.status, 200)
  assert.match(await reportResp.text(), /demo report/)
  // 非本机 Host 被拒绝（只读面安全边界沿用 reportServer）
  const badStatus = await new Promise((resolve, reject) => {
    const u = new URL(url)
    const req = http.request({ hostname: u.hostname, port: u.port, path: '/', headers: { Host: 'evil.example.com' } }, (res) => {
      res.resume()
      resolve(res.statusCode)
    })
    req.on('error', reject)
    req.end()
  })
  assert.equal(badStatus, 403)
})

test('smoke-report CLI：--help 退出 0；非法参数退出 1', () => {
  const help = spawnSync(process.execPath, [REPORT_BIN, '--help'], { encoding: 'utf8', timeout: 30000 })
  assert.equal(help.status, 0)
  assert.match(help.stdout, /用法: smoke-report/)
  const bad = spawnSync(process.execPath, [REPORT_BIN, '--port', 'abc'], { encoding: 'utf8', timeout: 30000 })
  assert.equal(bad.status, 1)
  assert.match(bad.stderr, /0–65535/)
})
