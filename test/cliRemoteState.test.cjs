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

test('CLI 远程线：--storage-state 注入登录态 / --save-state 存出登录态（V2）', async (t) => {
  // 假测试环境：带 auth=1 cookie 才显示登录后页面（模拟登录阻拦）
  const http = require('node:http')
  const server = http.createServer((req, res) => {
    const logged = /(?:^|;\s*)auth=1(?:;|$)/.test(req.headers.cookie || '')
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end(logged
      ? '<html><body><h1 id="who">欢迎回来</h1></body></html>'
      : '<html><body><h1 id="who">请登录</h1></body></html>')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise((done) => server.close(done)))
  const base = 'http://127.0.0.1:' + server.address().port

  const tmp = tempDir(t)
  // 1) 已有登录态文件注入 → 直接看到登录后页面
  fs.writeFileSync(path.join(tmp, 'state.json'), JSON.stringify({
    cookies: [{ name: 'auth', value: '1', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }],
    origins: [],
  }))
  fs.writeFileSync(path.join(tmp, 'flow-auth.json'), JSON.stringify({
    kind: 'smoke-flow', version: 1, name: 'remote-auth',
    steps: [{ op: 'goto', path: '/' }, { op: 'assert', target: '#who', text: '欢迎回来' }],
  }))
  const withState = await runCliInProcess(['--url', base, '--storage-state', 'state.json', 'flow-auth.json'], tmp)
  assert.equal(withState.status, 0, withState.stderr)

  // 2) 对照组：不注入登录态 → 登录拦截页
  fs.writeFileSync(path.join(tmp, 'flow-anon.json'), JSON.stringify({
    kind: 'smoke-flow', version: 1, name: 'remote-anon',
    steps: [{ op: 'goto', path: '/' }, { op: 'assert', target: '#who', text: '请登录' }],
  }))
  const anon = await runCliInProcess(['--url', base, 'flow-anon.json'], tmp)
  assert.equal(anon.status, 0, anon.stderr)

  // 3) --save-state：登录 flow 用 setup 设 cookie 后存盘，再注入复用
  fs.writeFileSync(path.join(tmp, 'flow-login.json'), JSON.stringify({
    kind: 'smoke-flow', version: 1, name: 'remote-login',
    setup: [
      { op: 'goto', path: '/' },
      { op: 'evaluate', js: "document.cookie = 'auth=1; path/'" },
    ],
    steps: [{ op: 'goto', path: '/' }, { op: 'assert', target: '#who', text: '欢迎回来' }],
  }))
  const saved = await runCliInProcess(['--url', base, '--save-state', 'out/saved.json', 'flow-login.json'], tmp)
  assert.equal(saved.status, 0, saved.stderr)
  const savedRaw = fs.readFileSync(path.join(tmp, 'out', 'saved.json'), 'utf8')
  assert.match(savedRaw, /"name":\s*"auth"/)
  const reuse = await runCliInProcess(['--url', base, '--storage-state', 'out/saved.json', 'flow-auth.json'], tmp)
  assert.equal(reuse.status, 0, reuse.stderr)

  // 4) --storage-state 文件不存在 → 启动失败走 env 管道（exit 2）
  const missing = await runCliInProcess(['--url', base, '--storage-state', 'nope.json', 'flow-auth.json'], tmp)
  assert.equal(missing.status, 2, missing.stderr)
  assert.match(missing.stderr, /ENV-ERROR exit=2/)
})
