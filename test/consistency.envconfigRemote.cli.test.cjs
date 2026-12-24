'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { runCliInProcess } = require('../test-support/cliHarness.cjs')

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-envcfg-cli-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function write(dir, name, content) {
  const file = path.join(dir, name)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content, null, 2))
  return file
}

function runCli(args, cwd, extraEnv = {}) {
  return runCliInProcess(args, cwd, { env: extraEnv })
}

/** 远程线用本地假环境：按路径返回不同页面，用来验证 baseUrl 优先级。 */
async function startPageServer(t, text) {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end('<!doctype html><html><body><h1 id="who">' + text + '</h1></body></html>')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise((done) => server.close(done)))
  return 'http://127.0.0.1:' + server.address().port
}

test('R15 e2e 远程线：profile baseUrl（env 引用）覆盖 flow.baseUrl；--url env:<名> 与 CLI 覆盖 profile', async (t) => {
  const baseA = await startPageServer(t, '页面A')
  const baseB = await startPageServer(t, '页面B')
  const tmp = tempDir(t)
  write(tmp, '.env.test', 'SMOKE_BASE=' + baseA + '\n')
  write(tmp, 'smoke-env.json', { envFiles: ['.env.test'], baseUrl: 'env:SMOKE_BASE' })
  // flow 里写了一个不可用地址：profile baseUrl 应覆盖它
  write(tmp, 'remote-a.json', {
    kind: 'smoke-flow', version: 1, name: 'remote-a', target: 'any-app',
    baseUrl: 'http://127.0.0.1:9',
    steps: [
      { op: 'goto', path: '/' },
      { op: 'assert', target: '#who', text: '页面A' },
    ],
  })
  const fromProfile = await runCli(['remote-a.json'], tmp)
  assert.equal(fromProfile.status, 0, fromProfile.stderr)
  assert.match(fromProfile.stderr, /环境配置 baseUrl 覆盖 flow\.baseUrl/)
  const reportA = JSON.parse(fs.readFileSync(path.join(tmp, 'smoke-out', 'remote-a', 'remote-a.json'), 'utf8'))
  assert.equal(reportA.baseUrl, baseA)

  // CLI --url 覆盖 profile baseUrl
  write(tmp, 'remote-b.json', {
    kind: 'smoke-flow', version: 1, name: 'remote-b', target: 'any-app',
    steps: [
      { op: 'goto', path: '/' },
      { op: 'assert', target: '#who', text: '页面B' },
    ],
  })
  const fromCliUrl = await runCli(['--url', baseB, 'remote-b.json'], tmp)
  assert.equal(fromCliUrl.status, 0, fromCliUrl.stderr)
  assert.match(fromCliUrl.stderr, /--url 覆盖环境配置 baseUrl/)

  // --no-env + --env-file + --url env:<名>
  const fromEnvRef = await runCli(['--no-env', '--env-file', '.env.test', '--url', 'env:SMOKE_BASE', 'remote-b.json'], tmp)
  assert.equal(fromEnvRef.status, 1, '页面B 断言在页面A 环境应失败（证明 URL 用的是 env 文件里的 baseA）')
  assert.match(fromEnvRef.stderr, /remote-b FAIL/)
  // 用 A 页面 flow 验证 --url env:<名> 解析成功
  const fromEnvRefA = await runCli(['--no-env', '--env-file', '.env.test', '--url', 'env:SMOKE_BASE', 'remote-a.json'], tmp)
  assert.equal(fromEnvRefA.status, 0, fromEnvRefA.stderr)
})
