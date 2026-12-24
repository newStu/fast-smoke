'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { runCliInProcess } = require('../test-support/cliHarness.cjs')

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-cli-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** 远程线 e2e 用本地 http 服务假扮测试环境（托管 testbed fixture，与真远程 URL 同一条代码路径）。 */
function startRemoteEnv(t) {
  const http = require('node:http')
  const fixturePath = path.join(__dirname, '..', 'dist', 'src', 'testbed', 'fixture.html')
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end(fs.readFileSync(fixturePath, 'utf8'))
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const base = 'http://127.0.0.1:' + server.address().port
      t.after(() => new Promise((done) => server.close(done)))
      resolve(base)
    })
  })
}

/**
 * 远程线 e2e：进程内 harness 不阻塞事件循环，假环境服务在同进程照常响应 preflight fetch。
 */
test('CLI 远程线：--url 直连测试环境跑通（无 --adapter，退出 0）', async (t) => {
  const base = await startRemoteEnv(t)
  const tmp = tempDir(t)
  fs.writeFileSync(path.join(tmp, 'flow.json'), JSON.stringify({
    kind: 'smoke-flow',
    version: 1,
    name: 'remote-pass',
    // 任意项目的 flow 都能用远程线跑：target 不参与适配器一致性校验（anyTarget）
    target: 'some-app',
    steps: [
      { op: 'goto', 'path': '/fixture.html' },
      { op: 'assert', target: '#title', text: 'Testbed Fixture' },
    ],
  }))
  const result = await runCliInProcess(['--url', base, 'flow.json'], tmp)
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stderr, /remote-pass PASS exit=0/)
  const report = JSON.parse(fs.readFileSync(path.join(tmp, 'smoke-out', 'remote-pass', 'remote-pass.json'), 'utf8'))
  assert.equal(report.pass, true)
  assert.equal(report.env, false)
})

test('CLI 远程线：flow.baseUrl 回退（无 --adapter 无 --url）与 --url 覆盖提示', async (t) => {
  const base = await startRemoteEnv(t)
  const tmp = tempDir(t)
  fs.writeFileSync(path.join(tmp, 'flow.json'), JSON.stringify({
    kind: 'smoke-flow',
    version: 1,
    name: 'remote-fallback',
    baseUrl: base,
    steps: [{ op: 'goto', path: '/fixture.html' }],
  }))
  const result = await runCliInProcess(['flow.json'], tmp)
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stderr, /remote-fallback PASS exit=0/)

  // --url 与 flow.baseUrl 同时存在：--url 胜出，stderr 提示覆盖发生
  const other = await startRemoteEnv(t)
  const tmp2 = tempDir(t)
  fs.writeFileSync(path.join(tmp2, 'flow.json'), JSON.stringify({
    kind: 'smoke-flow',
    version: 1,
    name: 'remote-override',
    baseUrl: base,
    steps: [{ op: 'goto', path: '/fixture.html' }],
  }))
  const result2 = await runCliInProcess(['--url', other, 'flow.json'], tmp2)
  assert.equal(result2.status, 0, result2.stderr)
  assert.match(result2.stderr, new RegExp('--url 覆盖 flow\\.baseUrl'))
})

test('CLI 远程线：--url / flow.baseUrl 带 query 被剥离，goto 不被拼坏', async (t) => {
  const base = await startRemoteEnv(t)
  const steps = [
    { op: 'goto', path: '/fixture.html' },
    // goto 后页面 URL 不得带任何 query —— 修复前 joinUrl 会拼出 base?role=coding/fixture.html
    { op: 'evaluate', js: "() => { if (location.search || location.hash) throw new Error('base query leaked: ' + location.href) }" },
    { op: 'assert', target: '#title', text: 'Testbed Fixture' },
  ]

  // --url 带 query：剥离后拼接，stderr 有提示，断言 query 未泄漏
  const tmp = tempDir(t)
  fs.writeFileSync(path.join(tmp, 'flow.json'), JSON.stringify({
    kind: 'smoke-flow', version: 1, name: 'remote-url-query', target: 'some-app', steps,
  }))
  const result = await runCliInProcess(['--url', base + '/?role=coding', 'flow.json'], tmp)
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stderr, /--url 带 query\/fragment，已剥离/)
  const report = JSON.parse(fs.readFileSync(path.join(tmp, 'smoke-out', 'remote-url-query', 'remote-url-query.json'), 'utf8'))
  assert.equal(report.pass, true)

  // flow.baseUrl 带 query：同样剥离（回退源走同一处理）
  const tmp2 = tempDir(t)
  fs.writeFileSync(path.join(tmp2, 'flow.json'), JSON.stringify({
    kind: 'smoke-flow', version: 1, name: 'remote-flowbase-query', target: 'some-app',
    baseUrl: base + '?role=coding', steps,
  }))
  const result2 = await runCliInProcess(['flow.json'], tmp2)
  assert.equal(result2.status, 0, result2.stderr)
  assert.match(result2.stderr, /flow\.baseUrl 带 query\/fragment，已剥离/)
  const report2 = JSON.parse(fs.readFileSync(path.join(tmp2, 'smoke-out', 'remote-flowbase-query', 'remote-flowbase-query.json'), 'utf8'))
  assert.equal(report2.pass, true)
})

test('CLI 远程线：环境不可达退出 2（remote.reachable envChecks）', async (t) => {
  // 不起服务：连接被拒 = 环境不可达，应走 env 管道而不是功能失败
  const tmp = tempDir(t)
  fs.writeFileSync(path.join(tmp, 'flow.json'), JSON.stringify({
    kind: 'smoke-flow',
    version: 1,
    name: 'remote-env-fail',
    steps: [{ op: 'goto', path: '/' }],
  }))
  const deadPort = await findClosedPort()
  const result = await runCliInProcess(['--url', 'http://127.0.0.1:' + deadPort, 'flow.json'], tmp)
  assert.equal(result.status, 2, result.stderr)
  assert.match(result.stderr, /remote-env-fail ENV-ERROR exit=2/)
  const report = JSON.parse(fs.readFileSync(path.join(tmp, 'smoke-out', 'remote-env-fail', 'remote-env-fail.json'), 'utf8'))
  assert.equal(report.env, true)
  assert.equal(report.pass, false)
  assert.equal(report.envChecks[0].check, 'remote.reachable')
  assert.equal(report.envChecks[0].ok, false)
})

/** 找一个当前没人监听的端口（起完即关），用于构造「连接被拒」。 */
async function findClosedPort() {
  const http = require('node:http')
  return new Promise((resolve) => {
    const probe = http.createServer(() => {})
    probe.listen(0, '127.0.0.1', () => {
      const port = probe.address().port
      probe.close(() => resolve(port))
    })
  })
}
