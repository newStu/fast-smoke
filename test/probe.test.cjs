'use strict'
/**
 * 场景探测 probe 测试（场景探测方案 F1）：
 * - 纯函数层：产物命名 / selector 候选优先级与消歧 / 模式归类（命中 / 漏报 / 误报边界，含 contenteditable
 *   不误报 input-text、CSS 候选不唯一退 nth 兜底）；
 * - 编排层 e2e：本地 http fixture 页真浏览器跑 runProbe——两产物形状、模式清单准确、
 *   产出的 CSS / id / testid 选择器逐条回查页内唯一；
 * - CLI e2e：smoke-probe --url（进程内 harness）与 run --probe <flow>（借 flow.baseUrl）两入口。
 */
const { test, before, after } = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')

const { probeArtifactBaseName } = require('../dist/src/probe/probeName.cjs')
const { buildSelectorCandidates, nthFallbackSelector, isInputLike } = require('../dist/src/probe/selector.cjs')
const { classifyProbeEvidence } = require('../dist/src/probe/patterns.cjs')
const { runProbe } = require('../dist/src/probe/runProbe.cjs')
const { createCliHarness } = require('../test-support/cliHarness.cjs')

const runProbeCli = createCliHarness(path.join(__dirname, '..', 'dist', 'bin', 'probe.cjs'))
const runMainCli = createCliHarness(path.join(__dirname, '..', 'dist', 'bin', 'run.cjs'))

// ── 纯函数：产物命名 ────────────────────────────────────────────────

test('probeArtifactBaseName：host + 端口 + 路径末段 slug，去扩展名', () => {
  assert.strictEqual(probeArtifactBaseName('http://127.0.0.1:5173/login').name, '127.0.0.1_5173-login')
  assert.strictEqual(probeArtifactBaseName('https://test.example.com/fixture.html').name, 'test.example.com-fixture')
  assert.strictEqual(probeArtifactBaseName('https://test.example.com/').name, 'test.example.com-index')
  // 非 ASCII 段要先解码再替换（不留 percent 编码进文件名）
  const cjk = probeArtifactBaseName('https://test.example.com/a/b/%E7%94%A8%E6%88%B7%20%E9%A1%B5')
  assert.strictEqual(cjk.ok, true)
  assert.ok(cjk.name.startsWith('test.example.com-'), cjk.name)
  assert.ok(!cjk.name.includes('%'), cjk.name)
})

test('probeArtifactBaseName：非法 URL 报错不产名', () => {
  assert.strictEqual(probeArtifactBaseName('not-a-url').ok, false)
})

// ── 纯函数：selector 候选 ──────────────────────────────────────────

test('selector 候选优先级：text= → testid → id → css 属性段；文本重复不给 text= 候选', () => {
  const unique = { tag: 'button', text: '保存', testid: 'save-btn', id: 'save', type: null, placeholder: null, ariaLabel: null, name: null, contentEditable: false, disabled: false, required: false, inForm: false, nth: 1, role: null }
  const kinds = buildSelectorCandidates(unique, 1).map((c) => c.kind)
  assert.deepStrictEqual(kinds, ['text', 'testid', 'id'])
  // 文本出现 2 次 → 无 text= 候选（strict 歧义防在候选期）
  const dup = buildSelectorCandidates({ ...unique }, 2)
  assert.strictEqual(dup.some((c) => c.kind === 'text'), false)
})

test('输入类消歧：placeholder / aria-label / name / type 属性段从短到长逐档给候选', () => {
  const input = { tag: 'input', type: 'text', text: '', placeholder: '用户名', ariaLabel: null, name: 'username', id: null, testid: null, contentEditable: false, disabled: false, required: true, inForm: true, nth: 1, role: null }
  const selectors = buildSelectorCandidates(input, 1).map((c) => c.selector)
  assert.deepStrictEqual(selectors, [
    'input[placeholder="用户名"]',
    'input[placeholder="用户名"][name="username"]',
    'input[placeholder="用户名"][name="username"][type="text"]',
  ])
})

test('全部候选不唯一 → nth 兜底（tag[type] >> nth）', () => {
  const input = { tag: 'input', type: 'text', text: '', placeholder: null, ariaLabel: null, name: null, id: null, testid: null, contentEditable: false, disabled: false, required: false, inForm: false, nth: 3, role: null }
  assert.strictEqual(nthFallbackSelector(input), 'input[type="text"] >> nth=2')
  assert.strictEqual(isInputLike(input), true)
})

// ── 纯函数：模式归类 ───────────────────────────────────────────────

function controlOf(overrides) {
  return { tag: 'input', type: 'text', role: null, id: null, testid: null, name: null, placeholder: null, ariaLabel: null, text: '', contentEditable: false, disabled: false, required: false, inForm: false, nth: 1, ...overrides }
}

function evidenceOf(controls, structs) {
  return {
    url: 'http://t/x',
    title: 't',
    controls,
    structs: {
      tabCount: 0, tabTexts: [], dialogCount: 0, dialogTriggerTexts: [], tableCount: 0, tableHeaderTexts: [],
      formRequiredCount: 0, pagerTexts: [], maxListChildren: 0, dateHints: [], searchHints: [], pollTexts: [],
      ...structs,
    },
  }
}

const patternIds = (patterns) => patterns.map((p) => p.id)

test('模式归类：显式语义 high（input / rich / select / tab / upload / date / search / poll）', () => {
  const evidence = evidenceOf([
    controlOf({ tag: 'textarea', nth: 1 }),
    controlOf({ contentEditable: true, tag: 'div' }),
    controlOf({ tag: 'select', nth: 1 }),
    controlOf({ role: 'tab', tag: 'button', text: '概览' }),
    controlOf({ type: 'file' }),
    controlOf({ type: 'date' }),
    controlOf({ type: 'search', placeholder: '搜索订单' }),
    controlOf({ role: 'progressbar', tag: 'div' }),
  ], { pollTexts: ['处理中'] })
  const ids = patternIds(classifyProbeEvidence(evidence))
  for (const id of ['input-text', 'input-rich', 'select', 'tab-switch', 'upload', 'date-picker', 'search-debounce', 'poll-status']) {
    assert.ok(ids.includes(id), '缺模式: ' + id + ' 实际: ' + ids.join(','))
  }
})

test('模式归类边界：contenteditable 不误报 input-text；无 role 的纯类名进度条给 poll-status medium；空证据零模式', () => {
  const richOnly = classifyProbeEvidence(evidenceOf([controlOf({ contentEditable: true, tag: 'div' })], {}))
  assert.strictEqual(richOnly.some((p) => p.id === 'input-text'), false)
  const classPoll = classifyProbeEvidence(evidenceOf([], { pollTexts: ['processing-spinner'] }))
  assert.strictEqual(classPoll.find((p) => p.id === 'poll-status').confidence, 'medium')
  assert.deepStrictEqual(patternIds(classifyProbeEvidence(evidenceOf([], {}))), [])
})

test('模式归类：结构信号（表格 / 必填表单 / 懒加载阈值 / 全选组 / 分页 / 现开弹窗）', () => {
  const submit = controlOf({ tag: 'button', text: '提交', inForm: true, nth: 1 })
  const evidence = evidenceOf([
    controlOf({ type: 'checkbox', ariaLabel: '全选', nth: 1 }),
    controlOf({ type: 'checkbox', nth: 2 }),
    controlOf({ type: 'checkbox', nth: 3 }),
    controlOf({ type: 'checkbox', nth: 4 }),
    submit,
  ], {
    tableCount: 1,
    tableHeaderTexts: ['名称', '数量'],
    formRequiredCount: 1,
    maxListChildren: 55,
    pagerTexts: ['1 2 3'],
    dialogCount: 1,
  })
  const patterns = classifyProbeEvidence(evidence)
  const ids = patternIds(patterns)
  for (const id of ['table-sort', 'form-validate', 'list-lazy', 'checkbox-group', 'pagination', 'dialog']) {
    assert.ok(ids.includes(id), '缺模式: ' + id + ' 实际: ' + ids.join(','))
  }
  assert.strictEqual(patterns.find((p) => p.id === 'list-lazy').confidence, 'high')
  assert.strictEqual(patterns.find((p) => p.id === 'dialog').confidence, 'high')
  // form-validate 的匹配是表单内提交按钮
  assert.ok(patterns.find((p) => p.id === 'form-validate').matches.some((m) => m.selector === 'text=提交'))
})

test('模式归类：cssCounts 不唯一时 CSS 候选退 nth 兜底', () => {
  const evidence = evidenceOf([
    controlOf({ placeholder: '备注', nth: 1 }),
    controlOf({ placeholder: '备注', nth: 2 }),
  ], {})
  // 全部 CSS 候选（含多段累加档）页内命中 2 → 都不唯一 → nth 兜底（runProbe 实跑会把所有候选都回查一遍）
  const patterns = classifyProbeEvidence(evidence, {
    'input[placeholder="备注"]': 2,
    'input[placeholder="备注"][type="text"]': 2,
  })
  const matches = patterns.find((p) => p.id === 'input-text').matches
  assert.strictEqual(matches.length, 2)
  assert.strictEqual(matches[0].kind, 'nth')
  assert.strictEqual(matches[0].selector, 'input[type="text"] >> nth=0')
  assert.strictEqual(matches[1].selector, 'input[type="text"] >> nth=1')
})

// ── 编排层 e2e：真浏览器跑 fixture 页 ──────────────────────────────

const FIXTURE_HTML = `<!doctype html>
<html lang="zh"><head><meta charset="utf-8"><title>probe fixture</title></head>
<body>
  <form id="login-form">
    <input type="text" name="username" placeholder="用户名" required>
    <input type="password" name="password" placeholder="密码">
    <textarea id="bio" placeholder="简介"></textarea>
    <div id="editor" contenteditable="true"></div>
    <select id="city"><option>北京</option><option>上海</option></select>
    <input type="file" id="avatar">
    <input type="date" id="start">
    <input type="search" id="kw" placeholder="搜索订单">
    <button type="submit">登 录</button>
  </form>
  <div role="tablist"><button role="tab">概览</button><button role="tab">明细</button></div>
  <button aria-haspopup="dialog" id="new-btn">新建</button>
  <div role="dialog" id="dlg" style="display:none"></div>
  <table id="tbl"><thead><tr><th>名称</th><th>数量</th></tr></thead><tbody><tr><td>a</td></tr></tbody></table>
  <ul id="biglist">${Array.from({ length: 25 }, (_v, i) => '<li>item ' + i + '</li>').join('')}</ul>
  <input type="checkbox" aria-label="全选"><input type="checkbox"><input type="checkbox"><input type="checkbox">
  <div class="pagination"><button>上一页</button><button>下一页</button></div>
  <div role="progressbar" aria-label="处理中"></div>
</body></html>`

let server
let baseUrl

before(async () => {
  server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end(FIXTURE_HTML)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  baseUrl = 'http://127.0.0.1:' + server.address().port + '/app.html'
})

after(() => { server.close() })

test('runProbe e2e：产物形状 + 模式清单准确 + 选择器页内唯一', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-probe-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const result = await runProbe({ url: baseUrl, cwd: tmp, skipPreflight: true })
  assert.strictEqual(result.ok, true, result.message)
  assert.ok(fs.existsSync(result.probePath))
  const artifact = JSON.parse(fs.readFileSync(result.probePath, 'utf8'))
  assert.strictEqual(artifact.kind, 'smoke-probe')
  assert.strictEqual(artifact.version, 1)
  assert.strictEqual(artifact.title, 'probe fixture')
  const ids = artifact.patterns.map((p) => p.id)
  for (const id of ['input-text', 'input-rich', 'select', 'tab-switch', 'upload', 'form-validate', 'table-sort', 'list-lazy', 'search-debounce', 'date-picker', 'checkbox-group', 'pagination', 'poll-status']) {
    assert.ok(ids.includes(id), '缺模式: ' + id + ' 实际: ' + ids.join(','))
  }
  // 每条模式带 recipes 且非空（F2 配方库锚点）
  for (const p of artifact.patterns) assert.ok(Array.isArray(p.recipes) && p.recipes.length, p.id + ' 缺 recipes')

  // 选择器逐条回查页内唯一（text= 语义走自定义引擎不在 querySelectorAll 验；nth 兜底本来就不唯一）
  const { chromium } = require('../dist/src/executors/playwright.cjs')
  const browser = await chromium.launch({ channel: process.env.SMOKE_RUNNER_CHANNEL || 'msedge', headless: true })
  try {
    const page = await browser.newPage()
    await page.goto(baseUrl, { waitUntil: 'load' })
    const checks = []
    for (const p of artifact.patterns) {
      for (const m of p.matches) {
        if (m.kind === 'text' || m.kind === 'nth') continue
        checks.push(m)
      }
    }
    assert.ok(checks.length >= 5, '可回查的 CSS 选择器不足: ' + checks.length)
    const counts = await page.evaluate((list) => list.map((s) => document.querySelectorAll(s).length), checks.map((m) => m.selector))
    checks.forEach((m, i) => {
      assert.strictEqual(counts[i], 1, '选择器不唯一 (' + counts[i] + '): ' + m.selector)
    })
    await page.close()
  } finally {
    await browser.close()
  }
})

test('probe CLI e2e：--url 产清单，SMOKE_PROBE_SKIP_PREFLIGHT 逃生口生效', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-probe-cli-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const run = await runProbeCli(['--url', baseUrl, '--out', 'smoke-out', '--skip-preflight'], tmp)
  assert.strictEqual(run.status, 0, run.stderr)
  assert.ok(fs.existsSync(path.join(tmp, 'smoke-out', 'probe', '127.0.0.1_' + server.address().port + '-app.probe.json')))
  assert.ok(run.stdout.includes('high'))
  // 用法错误：缺 --url
  const bad = await runProbeCli([], tmp)
  assert.strictEqual(bad.status, 1)
})

test('run --probe 借 flow.baseUrl 起探；--adapter/--dry-run 同用拒绝', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-probe-run-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  fs.mkdirSync(path.join(tmp, 'scripts', 'flows', 'myapp'), { recursive: true })
  const flowPath = 'scripts/flows/myapp/probe-src.json'
  fs.writeFileSync(path.join(tmp, flowPath), JSON.stringify({ kind: 'smoke-flow', version: 1, name: 'probe-src', baseUrl }), 'utf8')
  const run = await runMainCli(['--probe', flowPath, '--skip-preflight'], tmp)
  assert.strictEqual(run.status, 0, run.stderr)
  assert.ok(fs.existsSync(path.join(tmp, 'smoke-out', 'probe', '127.0.0.1_' + server.address().port + '-app.probe.json')))
  // 互斥护栏
  const clash = await runMainCli(['--probe', flowPath, '--dry-run'], tmp)
  assert.strictEqual(clash.status, 1)
  assert.ok(clash.stderr.includes('--probe 是独立模式'))
})
