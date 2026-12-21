'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const { createRemoteAdapter, probeReachable } = require('../dist/src/remoteAdapter.cjs')

function startServer(t, handler) {
  const server = http.createServer(handler)
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const base = 'http://127.0.0.1:' + server.address().port
      t.after(() => new Promise((done) => server.close(done)))
      resolve(base)
    })
  })
}

async function findClosedPort() {
  return new Promise((resolve) => {
    const probe = http.createServer(() => {})
    probe.listen(0, '127.0.0.1', () => {
      const port = probe.address().port
      probe.close(() => resolve(port))
    })
  })
}

test('createRemoteAdapter：形状与 baseUrl 校验', () => {
  const adapter = createRemoteAdapter({ baseUrl: 'https://test-env.example.com' })
  assert.equal(adapter.name, 'remote')
  assert.equal(adapter.baseUrl, 'https://test-env.example.com')
  assert.equal(adapter.anyTarget, true)
  assert.equal(typeof adapter.launch, 'function')
  assert.equal(typeof adapter.preflight, 'function')
  assert.throws(() => createRemoteAdapter({ baseUrl: 'not-a-url' }), /绝对 URL/)
  assert.throws(() => createRemoteAdapter({}), /绝对 URL/)
})

test('probeReachable：HTTP 200 → ok；5xx → 环境失败；连接被拒 → 环境失败带 hint', async (t) => {
  const okBase = await startServer(t, (req, res) => { res.writeHead(200); res.end('ok') })
  const ok = await probeReachable(okBase)
  assert.equal(ok.check, 'remote.reachable')
  assert.equal(ok.ok, true)

  const errBase = await startServer(t, (req, res) => { res.writeHead(502); res.end('bad gateway') })
  const bad = await probeReachable(errBase)
  assert.equal(bad.ok, false)
  assert.match(bad.hint, /HTTP 502/)

  const deadPort = await findClosedPort()
  const dead = await probeReachable('http://127.0.0.1:' + deadPort)
  assert.equal(dead.ok, false)
  assert.ok(dead.hint.includes('不可达'))
})

test('probeReachable：任何 <500 状态码（含 404 / 302 后的响应）都算环境在线', async (t) => {
  const base = await startServer(t, (req, res) => { res.writeHead(404); res.end('nope') })
  const result = await probeReachable(base)
  assert.equal(result.ok, true)
  assert.match(result.hint, /HTTP 404/)
})
