'use strict'
/**
 * P0 引擎能力补齐端到端与 schema 回归测试：
 * - schema 校验正反用例（download / expectPopup / switchPage / closePage / drag /
 *   clipboardWrite / clipboardAssert / expectDialog / streamCapture / streamAssert / screenshot.showScrollbars）
 * - 真 Edge 端到端：本地 HTTP 靶场覆盖 P0-1~P0-8 全能力（含 --probe-expand / --probe-setup）。
 */
const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')

const { validateFlow } = require('../dist/src/flowSchema.cjs')
const { runFlow } = require('../dist/src/engine.cjs')
const { defineAdapter } = require('../dist/src/executor.cjs')
const { chromium } = require('../dist/src/executors/playwright.cjs')
const { runProbe } = require('../dist/src/probe/runProbe.cjs')

// ── 1. Schema 校验正反用例 ────────────────────────────────────────────────

test('P0 新 op schema 合法用例全部通过校验', () => {
  const flow = {
    kind: 'smoke-flow',
    version: 1,
    name: 'p0-schema-valid',
    steps: [
      { op: 'goto', url: 'http://127.0.0.1:9999/' },
      { op: 'download', target: '#dl', filename: '/\\.csv$/', minBytes: 10, containsText: 'id,name', save: 'dlName' },
      { op: 'log', message: 'downloaded=${dlName} auto=${lastDownload}' },
      { op: 'expectPopup', target: '#popup', urlPattern: '/popup', name: 'sub', switch: true },
      { op: 'switchPage', index: 0 },
      { op: 'switchPage', name: 'sub' },
      { op: 'closePage', name: 'sub' },
      { op: 'drag', source: '#src', target: '#dst', steps: 5 },
      { op: 'clipboardWrite', text: 'hello-clip' },
      { op: 'clipboardAssert', equals: 'hello-clip', contains: 'hello', regex: '/^hello/' },
      { op: 'expectDialog', target: '#confirm', type: 'confirm', action: 'accept', contains: '确认' },
      { op: 'streamCapture', urlPattern: '/api/sse', kind: 'sse' },
      { op: 'streamAssert', urlPattern: '/api/sse', kind: 'sse', contains: 'chunk', json: { done: true }, done: true, minEvents: 1 },
      { op: 'screenshot', name: 'with-scrollbars', showScrollbars: true },
    ],
    expectedChecks: [
      { op: 'clipboardAssert', contains: 'hello' },
      { op: 'streamAssert', urlPattern: '/api/sse', done: true },
    ],
  }
  const res = validateFlow(flow)
  assert.deepEqual(res, { ok: true, errors: [] })
})

test('P0 新 op schema 非法参数在校验期被拒绝', () => {
  const badOps = [
    { op: 'download' }, // 缺 target
    { op: 'download', target: '#a', minBytes: -1 }, // 负 minBytes
    { op: 'switchPage' }, // 缺 index/urlPattern/name
    { op: 'drag', target: '#dst' }, // 缺 source
    { op: 'drag', source: '#a', target: '#b', steps: 0 }, // steps 非正整数
    { op: 'clipboardWrite', text: 123 }, // 非字符串
    { op: 'clipboardAssert' }, // 缺 equals/contains/regex
    { op: 'expectDialog', type: 'badtype', action: 'badaction' },
    { op: 'streamCapture', kind: 'grpc' },
    { op: 'streamAssert', kind: 'sse' }, // 缺 urlPattern
    { op: 'screenshot', name: 'ok', showScrollbars: 'yes' },
  ]
  for (const op of badOps) {
    const res = validateFlow({ kind: 'smoke-flow', version: 1, name: 'bad', steps: [op] })
    assert.equal(res.ok, false, '应拒绝非法 op: ' + JSON.stringify(op))
  }
})

// ── 2. 本地测试靶场 + 真 Edge 端到端 ────────────────────────────────────────

const FIXTURE_HTML = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>P0 Capabilities Fixture</title>
  <style>
    #scroll-box { width: 200px; height: 80px; overflow: auto; border: 1px solid #ccc; }
    #scroll-inner { height: 400px; }
    #drag-src, #drag-dst { width: 100px; height: 40px; border: 1px solid #333; margin: 4px; display: inline-block; }
  </style>
</head>
<body>
  <h1>P0 靶场</h1>
  <a id="dl-btn" href="/api/export" download="report.csv">导出CSV</a>
  <a id="popup-link" href="/popup.html" target="_blank">打开新页签</a>
  <div id="drag-src" draggable="true">源卡片</div>
  <div id="drag-dst">目标区</div>
  <div id="drag-status">not-dropped</div>
  <button id="copy-btn">复制令牌</button>
  <input id="paste-input" type="text" placeholder="粘贴区" />
  <button id="confirm-btn">原生确认</button>
  <div id="confirm-result">idle</div>
  <button id="sse-btn">启动SSE</button>
  <div id="sse-out"></div>
  <div id="scroll-box"><div id="scroll-inner">长内容</div></div>
  <div role="tablist">
    <button role="tab" aria-selected="true" id="tab-1">Tab1</button>
    <button role="tab" aria-selected="false" id="tab-2">Tab2</button>
  </div>
  <div id="panel-2" style="display:none">
    <input id="hidden-tab-input" type="search" placeholder="隐藏页签搜索" />
  </div>
  <button id="open-dlg-btn">打开弹窗</button>
  <div id="setup-dlg" role="dialog" style="display:none">
    <input id="dlg-date" type="date" />
  </div>
  <script>
    const src = document.getElementById('drag-src')
    const dst = document.getElementById('drag-dst')
    let pointerDragging = false
    src.addEventListener('pointerdown', () => { pointerDragging = true })
    dst.addEventListener('pointerup', () => {
      if (pointerDragging) {
        pointerDragging = false
        document.getElementById('drag-status').textContent = 'dropped-ok'
      }
    })
    dst.addEventListener('dragover', (e) => e.preventDefault())
    dst.addEventListener('drop', (e) => {
      e.preventDefault()
      document.getElementById('drag-status').textContent = 'dropped-ok'
    })
    document.getElementById('copy-btn').addEventListener('click', () => {
      navigator.clipboard.writeText('TOKEN-ABC-2026')
    })
    document.getElementById('confirm-btn').addEventListener('click', () => {
      const ok = window.confirm('确认执行危险操作吗？')
      document.getElementById('confirm-result').textContent = ok ? 'accepted' : 'dismissed'
    })
    document.getElementById('sse-btn').addEventListener('click', async () => {
      const res = await fetch('/api/sse')
      const text = await res.text()
      document.getElementById('sse-out').textContent = text.includes('DONE') ? 'sse-finished' : 'sse-other'
    })
    document.getElementById('tab-2').addEventListener('click', () => {
      document.getElementById('tab-1').setAttribute('aria-selected', 'false')
      document.getElementById('tab-2').setAttribute('aria-selected', 'true')
      document.getElementById('panel-2').style.display = 'block'
    })
    document.getElementById('open-dlg-btn').addEventListener('click', () => {
      document.getElementById('setup-dlg').style.display = 'block'
    })
  </script>
</body>
</html>`

const POPUP_HTML = `<!doctype html>
<html><head><meta charset="utf-8" /><title>Popup Page</title></head>
<body><h2 id="popup-title">新页签内容已加载</h2></body></html>`

let server = null
let baseUrl = ''
let sharedBrowser = null

before(async () => {
  server = http.createServer((req, res) => {
    if (req.url === '/api/export') {
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="report.csv"',
      })
      res.end('id,name\n1,fast-smoke\n')
      return
    }
    if (req.url === '/popup.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(POPUP_HTML)
      return
    }
    if (req.url === '/api/sse') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' })
      res.write('data: {"step":1,"msg":"hello"}\n\n')
      setTimeout(() => {
        res.write('data: {"step":2,"done":true,"tag":"DONE"}\n\n')
        res.end()
      }, 60)
      return
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end(FIXTURE_HTML)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const addr = server.address()
  baseUrl = 'http://127.0.0.1:' + addr.port
  sharedBrowser = await chromium.launch({
    channel: process.env.SMOKE_RUNNER_CHANNEL || 'msedge',
    headless: true,
  })
})

after(async () => {
  if (sharedBrowser) { try { await sharedBrowser.close() } catch (_err) { /* ignore */ } }
  if (server) { await new Promise((resolve) => server.close(resolve)) }
})

function makeAdapter() {
  return defineAdapter({
    name: 'p0-fixture',
    baseUrl,
    async launch() {
      const context = await sharedBrowser.newContext({ viewport: { width: 1280, height: 800 }, acceptDownloads: true })
      const page = await context.newPage()
      return {
        page,
        baseUrl,
        async close() { await context.close() },
      }
    },
  })
}

test('P0-1~P0-7 真 Edge 端到端：下载 / 新Tab / 拖拽 / 剪贴板 / 原生弹窗 / SSE流式 / 滚动条截图', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fast-smoke-p0-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const flow = {
    kind: 'smoke-flow',
    version: 1,
    name: 'p0-e2e-all',
    steps: [
      { op: 'goto', path: '/' },
      // P0-1 下载校验
      { op: 'download', target: '#dl-btn', filename: 'report.csv', minBytes: 10, containsText: 'fast-smoke', save: 'dlFile' },
      { op: 'log', message: 'dl=${dlFile}' },
      // P0-2 新 Tab 捕获、断言并关闭回主页面
      { op: 'expectPopup', target: '#popup-link', urlPattern: '/popup.html', name: 'detail' },
      { op: 'assert', target: '#popup-title', text: '新页签内容已加载' },
      { op: 'closePage', name: 'detail' },
      { op: 'assert', target: 'h1', text: 'P0 靶场' },
      // P0-3 拖拽（steps 平滑移动）
      { op: 'drag', source: '#drag-src', target: '#drag-dst', steps: 5 },
      { op: 'assert', target: '#drag-status', text: 'dropped-ok' },
      // P0-4 剪贴板复制校验 + 写入校验
      { op: 'click', target: '#copy-btn' },
      { op: 'clipboardAssert', equals: 'TOKEN-ABC-2026' },
      { op: 'clipboardWrite', text: 'WRITTEN-BY-SMOKE' },
      { op: 'clipboardAssert', contains: 'WRITTEN-BY-SMOKE' },
      // P0-5 原生 confirm 取消与确认
      { op: 'expectDialog', target: '#confirm-btn', type: 'confirm', action: 'dismiss', contains: '危险操作' },
      { op: 'assert', target: '#confirm-result', text: 'dismissed' },
      { op: 'expectDialog', target: '#confirm-btn', type: 'confirm', action: 'accept', contains: '危险操作' },
      { op: 'assert', target: '#confirm-result', text: 'accepted' },
      // P0-6 SSE 流式捕获与断言
      { op: 'streamCapture', urlPattern: '/api/sse', kind: 'sse' },
      { op: 'click', target: '#sse-btn' },
      { op: 'streamAssert', urlPattern: '/api/sse', kind: 'sse', contains: 'DONE', json: { step: 2, done: true }, done: true, minEvents: 2, timeout: 5000 },
      { op: 'wait', target: 'text=sse-finished', state: 'visible', timeout: 5000 },
      // P0-7 截图滚动条显形
      { op: 'screenshot', name: 'scrollbars-shot', showScrollbars: true },
    ],
  }
  const { report, exitCode } = await runFlow(flow, {
    adapter: makeAdapter(),
    cwd: tmp,
    outDir: path.join(tmp, 'smoke-out'),
    mode: 'batch',
  })
  assert.equal(exitCode, 0, JSON.stringify(report.steps.filter((s) => !s.ok), null, 2))
  assert.equal(report.pass, true)
  const dlLog = report.steps.find((s) => s.op === 'log')
  assert.equal(dlLog.detail, 'dl=report.csv')
  assert.ok(fs.existsSync(path.join(tmp, 'smoke-out', 'p0-e2e-all', 'scrollbars-shot.png')))
})

test('P0-8 Probe 动态入口探测：--probe-expand 发现隐藏 Tab 搜索框，--probe-setup 发现弹窗内日期框', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fast-smoke-probe-p0-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))

  // 默认只读模式：看不到隐藏 Tab 里的 search-debounce 和弹窗里的 date-picker
  const baseRes = await runProbe({ url: baseUrl + '/', cwd: tmp, skipPreflight: true, settleMs: 100, browser: sharedBrowser })
  assert.equal(baseRes.ok, true, baseRes.message)
  const baseIds = baseRes.patterns.map((p) => p.id)
  assert.ok(baseIds.includes('download'), '应探测到 download 模式: ' + baseIds.join(','))
  assert.ok(baseIds.includes('multi-tab'), '应探测到 multi-tab 模式: ' + baseIds.join(','))
  assert.ok(baseIds.includes('drag-drop'), '应探测到 drag-drop 模式: ' + baseIds.join(','))
  assert.ok(baseIds.includes('clipboard'), '应探测到 clipboard 模式: ' + baseIds.join(','))
  assert.equal(baseIds.includes('search-debounce'), false, '未展开时不应看到隐藏 Tab 里的搜索框')

  // --probe-expand：自动点 Tab2，发现 search-debounce
  const expRes = await runProbe({ url: baseUrl + '/', cwd: tmp, skipPreflight: true, settleMs: 100, expand: true, browser: sharedBrowser })
  assert.equal(expRes.ok, true, expRes.message)
  assert.ok(expRes.patterns.map((p) => p.id).includes('search-debounce'), 'expand 后应发现隐藏 Tab 内的 search-debounce')

  // --probe-setup：先点打开弹窗，发现弹窗内的 date-picker
  const setupRes = await runProbe({
    url: baseUrl + '/',
    cwd: tmp,
    skipPreflight: true,
    settleMs: 100,
    setupSteps: [{ op: 'click', target: '#open-dlg-btn' }],
    browser: sharedBrowser,
  })
  assert.equal(setupRes.ok, true, setupRes.message)
  assert.ok(setupRes.patterns.map((p) => p.id).includes('date-picker'), 'setup 打开弹窗后应发现 date-picker')
})
