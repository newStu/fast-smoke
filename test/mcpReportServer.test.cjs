'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const {
  contentTypeFor,
  isAllowedHost,
  resolveStaticPath,
  parseRange,
  renderDirectoryIndex,
  startReportServer,
  createReportState,
} = require('../dist/src/mcp/reportServer.cjs')

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-report-server-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeFile(root, rel, content) {
  const abs = path.join(root, rel)
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, content)
  return abs
}

function request(port, urlPath, { method = 'GET', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: urlPath, method, headers }, (res) => {
      const chunks = []
      res.on('data', (chunk) => chunks.push(chunk))
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        buffer: Buffer.concat(chunks),
        body: Buffer.concat(chunks).toString('utf8'),
      }))
    })
    req.on('error', reject)
    req.end()
  })
}

test('mcp reportServer 纯函数：contentTypeFor / isAllowedHost', () => {
  assert.equal(contentTypeFor('a.report.html'), 'text/html; charset=utf-8')
  assert.equal(contentTypeFor('x.JSON'), 'application/json; charset=utf-8')
  assert.equal(contentTypeFor('final.png'), 'image/png')
  assert.equal(contentTypeFor('video.webm'), 'video/webm')
  assert.equal(contentTypeFor('trace.zip'), 'application/zip')
  assert.equal(contentTypeFor('events.live.jsonl'), 'text/plain; charset=utf-8')
  assert.equal(contentTypeFor('unknown.bin'), 'application/octet-stream')
  assert.equal(isAllowedHost('127.0.0.1:5000'), true)
  assert.equal(isAllowedHost('127.0.0.1'), true)
  assert.equal(isAllowedHost('localhost:1234'), true)
  assert.equal(isAllowedHost('[::1]:8080'), true)
  assert.equal(isAllowedHost('evil.example'), false)
  assert.equal(isAllowedHost('127.0.0.1.evil.example:80'), false)
  assert.equal(isAllowedHost(''), false)
  assert.equal(isAllowedHost(undefined), false)
})

test('mcp reportServer 纯函数：resolveStaticPath 路径归一化 + 拒绝穿越 / 反斜杠 / NUL / 坏编码', (t) => {
  const root = tempDir(t)
  writeFile(root, 'a.report.html', '<html></html>')
  writeFile(root, 'sub/b.png', 'PNGDATA')
  writeFile(root, '中文名.feature.html', '中文')

  const file = resolveStaticPath(root, '/a.report.html')
  assert.equal(file.ok, true)
  assert.equal(file.isDir, false)
  assert.equal(file.rel, 'a.report.html')
  assert.equal(file.abs, path.join(root, 'a.report.html'))

  const dir = resolveStaticPath(root, '/sub/')
  assert.equal(dir.ok, true)
  assert.equal(dir.isDir, true)
  assert.equal(dir.rel, 'sub')

  const chinese = resolveStaticPath(root, '/' + encodeURIComponent('中文名.feature.html'))
  assert.equal(chinese.ok, true)
  assert.equal(chinese.rel, '中文名.feature.html')

  const rootDir = resolveStaticPath(root, '/')
  assert.equal(rootDir.ok, true)
  assert.equal(rootDir.isDir, true)
  assert.equal(rootDir.rel, '')

  const cases = [
    ['/../outside.txt', 403],
    ['/sub/../../outside.txt', 403],
    ['/%2e%2e/outside.txt', 403],
    ['/./a.report.html', 403],
    ['/a%5c..%5coutside.txt', 400],
    ['/a%00b', 400],
    ['/%E0%A4%A', 400],
    ['no-leading-slash', 400],
    ['/missing.txt', 404],
    ['/a.report.html/deeper', 404],
  ]
  for (const [p, status] of cases) {
    const res = resolveStaticPath(root, p)
    assert.equal(res.ok, false, '应拒绝: ' + p)
    assert.equal(res.status, status, p + ' → ' + JSON.stringify(res))
  }
})

test('mcp reportServer 纯函数：parseRange 合法 / 非法边界', () => {
  assert.deepEqual(parseRange('bytes=0-3', 10), { start: 0, end: 3 })
  assert.deepEqual(parseRange('bytes=5-', 10), { start: 5, end: 9 })
  assert.deepEqual(parseRange('bytes=-4', 10), { start: 6, end: 9 })
  assert.deepEqual(parseRange('bytes=8-999', 10), { start: 8, end: 9 })
  assert.deepEqual(parseRange('bytes=-999', 10), { start: 0, end: 9 })
  for (const bad of ['bytes=10-', 'bytes=5-3', 'bytes=-0', 'bytes=abc', 'items=0-1', 'bytes=0-1,2-3', 'bytes=-']) {
    assert.deepEqual(parseRange(bad, 10), { invalid: true }, bad)
  }
  assert.deepEqual(parseRange('bytes=0-1', 0), { invalid: true })
  assert.equal(parseRange(undefined, 10), null)
})

test('mcp reportServer 纯函数：renderDirectoryIndex 转义 + 目录在前 + 父级链接', () => {
  const html = renderDirectoryIndex({
    relDir: '',
    projectName: '<proj>',
    entries: [
      { name: 'b<.html', relPath: 'b<.html', isDir: false, size: 100, mtime: '2026-12-19 10:00:00' },
      { name: 'dir 1', relPath: 'dir 1', isDir: true, size: null, mtime: '2026-12-19 10:00:00' },
    ],
  })
  assert.match(html, /\/dir%201\//)
  assert.match(html, /b&lt;\.html/)
  assert.match(html, /\/b%3C\.html/)
  assert.match(html, /&lt;proj&gt;/)
  assert.equal(html.includes('../'), false)
  const sub = renderDirectoryIndex({ relDir: 'mcp-view', projectName: 'proj', entries: [] })
  assert.match(sub, /<a href="\/">\.\.\/<\/a>/)
  assert.match(sub, /空目录/)
  assert.match(sub, /smoke-out\/mcp-view\//)
})

test('mcp reportServer HTTP：首页为看板式报告列表 + 静态文件 + 子目录索引 + Range + HEAD + Host 校验 + 方法限制 + 穿越拒绝', async (t) => {
  const cwd = tempDir(t)
  const htmlBody = '<!doctype html><html><body>report-body</body></html>'
  writeFile(cwd, 'smoke-out/a.report.html', htmlBody)
  writeFile(cwd, 'smoke-out/a.json', JSON.stringify({
    kind: 'smoke-report', version: 1, flow: 'a', target: 'testbed', pass: true, env: false, mode: 'batch',
    failedStep: null, envChecks: [], durationMs: 1200, screenshots: [],
    steps: [{ index: 0, op: 'goto', ok: true, ms: 10, detail: '', phase: 'steps' }],
    network: { total: 0, requests: [] }, consoleErrors: [], trace: null, video: null,
  }))
  // 失败报告、没有同名 .report.html（不给「报告↗」链接）；非 smoke-report doc 不进列表
  writeFile(cwd, 'smoke-out/noreport.json', JSON.stringify({
    kind: 'smoke-report', version: 1, flow: 'noreport', pass: false, env: false, mode: 'batch',
    failedStep: 0, envChecks: [], durationMs: 800, screenshots: [],
    steps: [{ index: 0, op: 'click', ok: false, ms: 5, detail: '', phase: 'steps', reason: 'target-not-found' }],
    network: { total: 0, requests: [] }, consoleErrors: [], trace: null, video: null,
  }))
  writeFile(cwd, 'smoke-out/notreport.json', JSON.stringify({ hello: 1 }))
  writeFile(cwd, 'smoke-out/sub/b.png', Buffer.from([0x89, 0x50, 0x4e, 0x47]))
  writeFile(cwd, 'smoke-out/中文名.feature.html', '<html>中文</html>')
  writeFile(cwd, 'secret.txt', 'OUTSIDE-ROOT')

  const server = await startReportServer({ cwd })
  t.after(() => server.close())
  assert.equal(server.host, '127.0.0.1')
  assert.match(server.baseUrl, /^http:\/\/127\.0\.0\.1:\d+\/$/)
  assert.equal(server.root, path.join(cwd, 'smoke-out'))

  // 首页 = 报告列表（看板版式，参考看板方案 dashboardHtml）：先加载列表，点「报告↗」进单场景报告
  const index = await request(server.port, '/')
  assert.equal(index.status, 200)
  assert.match(index.headers['content-type'], /text\/html/)
  assert.equal(index.headers['cache-control'], 'no-cache')
  assert.equal(index.headers['x-content-type-options'], 'nosniff')
  assert.match(index.body, /冒烟数据看板/)
  assert.ok(index.body.includes(path.basename(cwd)), '首页标题带项目名')
  assert.match(index.body, /href="a\.report\.html">报告↗/)
  assert.match(index.body, /noreport/)
  assert.match(index.body, /✕ 失败/)
  assert.equal(index.body.includes('href="noreport.report.html"'), false, '无同名报告 HTML 的 flow 不给报告链接')
  assert.equal(index.body.includes('notreport'), false, '非 smoke-report JSON 不进列表')
  assert.match(index.body, /功能级报告/)
  assert.match(index.body, /href="\/%E4%B8%AD%E6%96%87%E5%90%8D\.feature\.html"/)

  // 文件
  const file = await request(server.port, '/a.report.html')
  assert.equal(file.status, 200)
  assert.match(file.headers['content-type'], /text\/html/)
  assert.equal(file.headers['cache-control'], 'no-cache')
  assert.equal(file.headers['accept-ranges'], 'bytes')
  assert.equal(file.body, htmlBody)

  const chinese = await request(server.port, '/' + encodeURIComponent('中文名.feature.html'))
  assert.equal(chinese.status, 200)
  assert.equal(chinese.body, '<html>中文</html>')

  const png = await request(server.port, '/sub/b.png')
  assert.equal(png.status, 200)
  assert.equal(png.headers['content-type'], 'image/png')
  assert.deepEqual([...png.buffer], [0x89, 0x50, 0x4e, 0x47])

  // 子目录索引（含父级链接）
  const sub = await request(server.port, '/sub/')
  assert.equal(sub.status, 200)
  assert.match(sub.body, /href="\/sub\/b\.png"/)
  assert.match(sub.body, /<a href="\/">\.\.\/<\/a>/)

  // HEAD
  const head = await request(server.port, '/a.report.html', { method: 'HEAD' })
  assert.equal(head.status, 200)
  assert.equal(head.buffer.length, 0)
  assert.equal(Number(head.headers['content-length']), Buffer.byteLength(htmlBody))

  // Range（视频拖进度条）
  const ranged = await request(server.port, '/a.report.html', { headers: { Range: 'bytes=0-9' } })
  assert.equal(ranged.status, 206)
  assert.equal(ranged.headers['content-range'], 'bytes 0-9/' + Buffer.byteLength(htmlBody))
  assert.equal(ranged.body, htmlBody.slice(0, 10))
  const badRange = await request(server.port, '/a.report.html', { headers: { Range: 'bytes=99999-' } })
  assert.equal(badRange.status, 416)
  assert.equal(badRange.headers['content-range'], 'bytes */' + Buffer.byteLength(htmlBody))

  // 404 / 穿越 / 越出 root
  assert.equal((await request(server.port, '/missing.html')).status, 404)
  assert.equal((await request(server.port, '/../secret.txt')).status, 403)
  assert.equal((await request(server.port, '/%2e%2e/secret.txt')).status, 403)
  assert.equal((await request(server.port, '/..%5csecret.txt')).status, 400)
  const traversal = await request(server.port, '/../secret.txt')
  assert.equal(traversal.body.includes('OUTSIDE-ROOT'), false)

  // Host 头校验（防 DNS rebinding）+ 方法限制
  const badHost = await request(server.port, '/', { headers: { Host: 'evil.example' } })
  assert.equal(badHost.status, 403)
  const post = await request(server.port, '/', { method: 'POST' })
  assert.equal(post.status, 405)
  assert.equal(post.headers.allow, 'GET, HEAD')

  // 关停后不可访问
  const port = server.port
  await server.close()
  await assert.rejects(() => request(port, '/'))
})

test('mcp reportServer HTTP：没有 smoke-out 目录时首页空态（看板空提示）；createReportState 懒启动幂等 / urlFor 编码 / close', async (t) => {
  const emptyCwd = tempDir(t)
  const emptyServer = await startReportServer({ cwd: emptyCwd })
  t.after(() => emptyServer.close())
  const emptyIndex = await request(emptyServer.port, '/')
  assert.equal(emptyIndex.status, 200)
  assert.match(emptyIndex.body, /冒烟数据看板/)
  assert.match(emptyIndex.body, /暂无冒烟报告/)

  const cwd = tempDir(t)
  writeFile(cwd, 'smoke-out/中文 名.html', '<html>x</html>')
  const state = createReportState({ cwd })
  t.after(() => state.close())
  assert.equal(state.baseUrl(), null)
  assert.equal(state.urlFor('a.html'), null)
  const first = await state.ensure()
  const second = await state.ensure()
  assert.ok(first && first.baseUrl)
  assert.deepEqual(first, second)
  assert.equal(state.baseUrl(), first.baseUrl)
  assert.equal(state.urlFor('sub/b.png'), first.baseUrl + 'sub/b.png')
  assert.equal(state.urlFor('/中文 名.html'), first.baseUrl + encodeURIComponent('中文 名.html'))
  const res = await request(first.port, '/' + encodeURIComponent('中文 名.html'))
  assert.equal(res.status, 200)
  await state.close()
  assert.equal(state.baseUrl(), null)
})
