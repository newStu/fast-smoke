'use strict'
const {test} = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const http = require('node:http')
const {spawnSync} = require('node:child_process')
const {chromium} = require('playwright-core')
const {startReportServer} = require('../dist/src/mcp/reportServer.cjs')

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dashboard-grouped-'))
  t.after(() => fs.rmSync(root, {recursive: true, force: true}))
  const projects = ['demo-desktop', 'demo-console', 'demo-company'].map(n => path.join(root, n))
  function write(root, rel, body) {
    const abs = path.join(root, ...rel.split('/'))
    fs.mkdirSync(path.dirname(abs), {recursive: true})
    fs.writeFileSync(abs, body)
  }
  function report(project, dir, file, leaf, marker, pass = true) {
    const prefix = 'smoke-out/' + (dir ? dir + '/' : '') + file
    write(project, prefix + '.json', JSON.stringify({
      kind: 'smoke-report', version: 1, flow: leaf, pass, env: false, mode: 'batch', durationMs: 100,
      failedStep: pass ? null : 0, steps: [{index: 0, op: 'log', phase: 'steps', ok: pass, ms: 100, detail: marker, reason: pass ? undefined : marker}],
    }))
    write(project, prefix + '.report.html', '<!doctype html><html><body>' + marker + '</body></html>')
  }
  function feature(project, group, label, leaf, filename = group) {
    const rel = group ? group + '/' : ''
    write(project, 'scripts/flows/' + rel + filename + '.feature.json', JSON.stringify({kind: 'smoke-feature', version: 1, name: label, points: [{file: leaf}]}))
    const featureRel = group ? group + '/' + filename : label
    write(project, 'smoke-out/' + featureRel + '.feature.html', '<!doctype html><html><body>feature:' + (group || label) + '</body></html>')
  }
  const [hub, console, company] = projects
  for (const p of projects) fs.mkdirSync(p)
  report(hub, 'alpha/shared', 'shared', 'shared', 'alpha-step')
  report(hub, 'alpha/shared', 'test-env', 'shared', 'alpha-alt-step', false)
  report(hub, 'beta/shared', 'shared', 'shared', 'beta-step')
  feature(hub, 'alpha', '同名功能', 'shared')
  feature(hub, 'beta', '同名功能', 'shared')
  report(console, 'space % # 中文/legacy', 'legacy', 'legacy', 'encoded-step')
  feature(console, 'space % # 中文', '编码功能', 'legacy')
  report(company, '', 'same', 'same', 'v0-step')
  report(company, 'same', 'same', 'same', 'v1-step')
  report(company, 'old-leaf', 'old-leaf', 'old-leaf', 'old-step')
  feature(company, '', '旧 功能 % #', 'old-leaf', 'old-group')
  const out = path.join(root, 'aggregate')
  const result = spawnSync(process.execPath, [path.join(__dirname, '../dist/bin/dashboard.cjs'), '--roots', ...projects, '--out', out], {encoding: 'utf8'})
  assert.equal(result.status, 0, result.stderr)
  return {root, projects, out, data: JSON.parse(fs.readFileSync(path.join(out, 'dashboard.json'), 'utf8'))}
}

function localServer(out) {
  const calls = []
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    if (req.method === 'DELETE' && url.pathname === '/api/report') {
      calls.push({project: url.searchParams.get('project'), flow: url.searchParams.get('flow'), raw: url.search})
      res.writeHead(200, {'Content-Type': 'application/json'})
      res.end('{"ok":true}')
      return
    }
    if (req.method !== 'GET') { res.writeHead(405); res.end(); return }
    try {
      const rel = url.pathname === '/' ? 'dashboard.html' : decodeURIComponent(url.pathname.slice(1))
      const file = path.resolve(out, ...rel.split('/'))
      const physical = fs.realpathSync(file)
      const within = path.relative(out, physical)
      if (within.startsWith('..') || path.isAbsolute(within) || !fs.statSync(physical).isFile()) throw Error('invalid')
      res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'})
      fs.createReadStream(physical).pipe(res)
    } catch (_err) { res.writeHead(404); res.end() }
  })
  return new Promise((resolve, reject) => {
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => resolve({
      url: 'http://127.0.0.1:' + server.address().port + '/',
      calls,
      close: () => new Promise(r => {server.closeAllConnections?.(); server.close(r)}),
    }))
  })
}

test('dashboard CLI：三项目 V2/旧布局/跨组同名/同flow多报告、实际分段编码与可管理身份', async t => {
  const {out, data, projects} = fixture(t)
  assert.equal(data.projects.length, 3)
  assert.equal(data.runs.length, 7)
  const rows = data.runs.filter(r => r.p === 'demo-desktop')
  assert.deepEqual(rows.map(r => r.flow).sort(), ['alpha/shared', 'alpha/shared', 'beta/shared'])
  assert.equal(new Set(rows.map(r => r.rowKey)).size, 3)
  assert.equal(new Set(rows.map(r => r.featureId)).size, 2)
  assert.equal(data.fails[0].flow, 'alpha/shared')
  assert.match(data.fails[0].note, /alpha-alt-step/)
  assert.ok(data.slow.some(row => row[2] === 'beta/shared'))
  const same = data.runs.filter(r => r.p === 'demo-company' && r.flow === 'same')
  assert.equal(same.length, 2)
  assert.ok(same.every(r => !r.manageable))
  assert.equal(new Set(same.map(r => r.href)).size, 2)
  const markerByHref = new Map()
  for (const r of data.runs) {
    assert.ok(r.href)
    const file = path.join(out, ...r.href.split('/').map(decodeURIComponent))
    const body = fs.readFileSync(file, 'utf8')
    assert.ok(body.includes(r.stepDetails[0].detail), r.href)
    markerByHref.set(r.href, r.stepDetails[0].detail)
    if (r.featureHref) {
      const f = path.join(out, ...r.featureHref.split('/').map(decodeURIComponent))
      assert.match(fs.readFileSync(f, 'utf8'), /feature:/)
    }
  }
  const encoded = data.runs.find(r => r.p === 'demo-console')
  assert.equal(encoded.manageable, false)
  assert.ok(encoded.featureHref.includes('space%20%25%20%23%20%E4%B8%AD%E6%96%87/'))
  assert.equal(markerByHref.size, 7)
  const local = await startReportServer({cwd: projects[0]})
  try {
    const response = await fetch(local.baseUrl)
    const html = await response.text()
    assert.match(html, /data-flow="alpha\/shared"/)
    assert.match(html, /href="alpha\/alpha\.feature\.html"/)
    assert.match(html, /href="alpha\/shared\/test-env\.report\.html"/)
    assert.match(html, /<body data-read-only>/)
    assert.match(await (await fetch(local.baseUrl + 'alpha/alpha.feature.html')).text(), /feature:alpha/)
    assert.equal((await fetch(local.baseUrl + 'alpha/shared/shared.report.html', {method:'DELETE'})).status, 405)
  } finally { await local.close() }
})

test('dashboard 真 Edge：逐条详情、功能链接、同flow版本stepData、实际删除请求精确ID（仅 mock）', async t => {
  const {out, data} = fixture(t)
  const server = await localServer(out)
  t.after(() => server.close())
  const browser = await chromium.launch({channel: process.env.SMOKE_RUNNER_CHANNEL || 'msedge', headless: true})
  t.after(() => browser.close())
  const page = await browser.newPage()
  await page.addInitScript(() => localStorage.setItem('agentConsoleToken', 'fake-dashboard-token'))
  const go = () => page.goto(server.url)
  for (const r of data.runs) {
    await go()
    const row = page.locator('.filter-view[data-filter-view="__all__"] tr.run-row[data-run-key="' + r.rowKey + '"]')
    await row.locator('td').first().click({position: {x: 4, y: 4}})
    assert.ok((await page.locator('.filter-view[data-filter-view="__all__"] .step-panel').textContent()).includes(r.stepDetails[0].detail))
    await row.locator('a.more').click()
    assert.ok((await page.locator('body').innerText()).includes(r.stepDetails[0].detail))
    if (r.featureHref) {
      await go()
      const group = page.locator('.filter-view[data-filter-view="__all__"] .feature-group[data-feature-id="' + r.featureId + '"] a').first()
      await group.click()
      assert.match(await page.locator('body').innerText(), /feature:/)
    }
  }
  await go()
  const target = page.locator('.filter-view[data-filter-view="__all__"] tr.run-row[data-flow="beta/shared"] .del-btn')
  page.once('dialog', dialog => dialog.accept())
  const response = page.waitForResponse(r => r.request().method() === 'DELETE' && r.url().includes('/api/report'))
  await target.click()
  assert.equal((await response).status(), 200)
  assert.deepEqual(server.calls, [{project:'demo-desktop',flow:'beta/shared',raw:'?project=demo-desktop&flow=beta%2Fshared'}])
  await go()
  assert.ok(await page.locator('.filter-view[data-filter-view="__all__"] tr[data-flow="same"] .del-btn').first().isDisabled())
})

test('dashboard CLI拒绝覆盖报告源与同名项目；临时源文件原样保留', t => {
  const {projects, out} = fixture(t)
  const project = projects[0]
  const source = path.join(project, 'smoke-out', 'alpha', 'shared', 'shared.json')
  const before = fs.readFileSync(source)
  const cli = path.join(__dirname, '../dist/bin/dashboard.cjs')
  let result = spawnSync(process.execPath, [cli, '--roots', project, '--out', path.join(project, 'smoke-out')], {encoding: 'utf8'})
  assert.equal(result.status, 1, result.stderr)
  assert.match(result.stderr, /不能覆盖或位于报告源/)
  result = spawnSync(process.execPath, [cli, '--roots', project, project, '--out', out], {encoding: 'utf8'})
  assert.equal(result.status, 1, result.stderr)
  assert.match(result.stderr, /项目同名/)
  assert.deepEqual(fs.readFileSync(source), before)
  assert.ok(fs.existsSync(path.join(out, 'dashboard.json')))
})

test('MCP/CLI 的链接不能读报告根外的夹具文件（目录 junction/symlink）', async t => {
  const {root, projects} = fixture(t)
  const hub = projects[0]
  const outside = path.join(root, 'outside')
  fs.mkdirSync(outside)
  fs.writeFileSync(path.join(outside, 'outside.json'), JSON.stringify({kind: 'smoke-report', flow: 'outside', pass: true}))
  const link = path.join(hub, 'smoke-out', 'linked')
  try { fs.symlinkSync(outside, link, process.platform === 'win32' ? 'junction' : 'dir') }
  catch (err) { t.skip('系统不允许目录链接: ' + err.code); return }
  const server = await startReportServer({cwd: hub})
  try {
    const index = await (await fetch(server.baseUrl)).text()
    assert.doesNotMatch(index, /data-flow="linked"/)
    assert.equal((await fetch(server.baseUrl + 'linked/outside.json')).status, 403)
    const out = path.join(root, 'link-recheck')
    const result = spawnSync(process.execPath, [path.join(__dirname, '../dist/bin/dashboard.cjs'), '--roots', hub, '--out', out], {encoding:'utf8'})
    assert.equal(result.status, 0, result.stderr)
    assert.ok(!fs.existsSync(path.join(out, 'reports', 'demo-desktop', 'linked')))
    assert.ok(fs.existsSync(path.join(outside, 'outside.json')))
  } finally { await server.close() }
})
