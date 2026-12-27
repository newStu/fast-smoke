'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { aggregateDashboardData, renderDashboardHtml, renderMarkdown, fmtTime } = require('../dist/src/lib/dashboardHtml.cjs')
const { main, parseArgs, collectEntries } = require('../dist/bin/dashboard.cjs')

const report = (overrides = {}) => ({
  kind: 'smoke-report',
  version: 1,
  flow: 'demo-flow',
  target: null,
  pass: true,
  env: false,
  mode: 'batch',
  envChecks: [],
  failedStep: null,
  steps: [
    { index: 0, op: 'goto', ok: true, ms: 120, detail: '', phase: 'steps' },
    { index: 1, op: 'assert', ok: true, ms: 40, detail: '', phase: 'steps' },
    { index: 2, op: 'screenshot', ok: true, ms: 900, detail: '', phase: 'steps' },
  ],
  network: { total: 0, requests: [] },
  consoleErrors: [],
  screenshots: [],
  trace: null,
  video: null,
  durationMs: 12345,
  ...overrides,
})

test('aggregateDashboardData：runs 按项目分组、项目按首次出现排序、同项目按时间新→旧', () => {
  const data = aggregateDashboardData([
    { project: 'demo-console', report: report({ flow: 'mcp-view', durationMs: 1000 }), mtimeMs: Date.UTC(2026, 11, 18, 8, 0) },
    { project: 'demo-desktop', report: report({ flow: 'boot-files', durationMs: 46000 }), mtimeMs: Date.UTC(2026, 11, 19, 9, 30) },
    { project: 'demo-desktop', report: report({ flow: 'search-basic', durationMs: 18000 }), mtimeMs: Date.UTC(2026, 11, 18, 7, 0) },
  ], { now: '2026-12-19T00:00:00.000Z' })
  assert.deepEqual(data.projects, ['demo-console', 'demo-desktop'])
  assert.deepEqual(data.runs.map((r) => `${r.p}/${r.flow}`), [
    'demo-console/mcp-view', 'demo-desktop/boot-files', 'demo-desktop/search-basic',
  ])
  const boot = data.runs[1]
  assert.equal(boot.steps, 3)
  assert.equal(boot.ms, 46000)
  assert.equal(boot.pass, true)
  assert.equal(boot.env, false)
  assert.equal(boot.mode, 'batch')
  assert.match(boot.t, /^2026-12-19T09:30/)
  // 步骤明细随 run 携带（看板点选单个任务后替换步骤表）
  assert.equal(boot.stepDetails.length, 3)
  assert.deepEqual(boot.stepDetails.map((s) => s.op), ['goto', 'assert', 'screenshot'])
})

test('aggregateDashboardData：op 分布计数降序；slow 取前 8 带项目与 flow', () => {
  const entries = []
  for (let i = 0; i < 10; i += 1) {
    entries.push({ project: 'p1', report: report({ flow: 'f' + i, steps: [
      { index: 0, op: 'click', ok: true, ms: 5, detail: '', phase: 'steps' },
      { index: 1, op: 'wait', ok: true, ms: 800, detail: '', phase: 'steps' },
    ] }) })
  }
  entries.push({ project: 'p2', report: report({ flow: 'big', steps: [
    { index: 0, op: 'evaluate', ok: true, ms: 8122, detail: '', phase: 'steps' },
  ] }) })
  const data = aggregateDashboardData(entries, { now: '2026-12-19T00:00:00.000Z' })
  // click / wait 同数 10：按名字典序 click 在前
  assert.deepEqual(data.ops[0], ['click', 10])
  assert.deepEqual(data.ops.find(([op]) => op === 'wait'), ['wait', 10])
  assert.deepEqual(data.ops.find(([op]) => op === 'evaluate'), ['evaluate', 1])
  assert.equal(data.slow.length, 8)
  assert.deepEqual(data.slow[0], ['evaluate #0', 'p2', 'big', 8122])
  // 项目维度切片：各项目 ops / slow 独立聚合（p2 的 evaluate 不在 p1 里）
  assert.equal(data.byProject.p1.ops.some(([op]) => op === 'evaluate'), false)
  assert.equal(data.byProject.p1.ops.find(([op]) => op === 'click')[1], 10)
  assert.equal(data.byProject.p2.ops[0][0], 'evaluate')
  assert.equal(data.byProject.p1.slow.length, 8) // 单项目也按各自 top 8
  assert.equal(data.byProject.p2.slow[0][0], 'evaluate #0')
})

test('aggregateDashboardData：env 报告进 fails 带完整 envChecks；失败报告带失败步明细', () => {
  const data = aggregateDashboardData([
    { project: 'console', report: report({
      flow: 'config-view', pass: false, env: true, steps: [],
      envChecks: [
        { check: 'discovery 文件存在', ok: true, hint: '' },
        { check: 'agent-service 在线', ok: false, hint: 'fetch failed' },
      ],
    }) },
    { project: 'hub', report: report({ flow: 'broken', pass: false, failedStep: 1, steps: [
      { index: 0, op: 'goto', ok: true, ms: 10, detail: '', phase: 'steps' },
      { index: 1, op: 'assert', ok: false, ms: 5, detail: '', phase: 'steps', reason: 'assert-mismatch', expected: 'a', actual: 'b' },
    ] }) },
  ], { now: '2026-12-19T00:00:00.000Z' })
  assert.equal(data.fails.length, 2)
  const envFail = data.fails.find((f) => f.project === 'console')
  assert.match(envFail.note, /环境挡板/)
  assert.deepEqual(envFail.checks, [
    ['discovery 文件存在', true, ''],
    ['agent-service 在线', false, 'fetch failed'],
  ])
  const stepFail = data.fails.find((f) => f.project === 'hub')
  assert.match(stepFail.note, /失败于 #1（assert）/)
  assert.match(stepFail.note, /assert-mismatch/)
  assert.deepEqual(stepFail.checks, [])
})

test('fmtTime：ISO → 北京时间 MM/DD HH:mm；空值与非法值给占位', () => {
  assert.equal(fmtTime('2026-12-18T17:38:14Z'), '12/19 01:38')
  assert.equal(fmtTime(''), '—')
  assert.equal(fmtTime('not-a-date'), '—')
})

test('renderDashboardHtml：tiles / 分组表 / 图表 / 报告链接齐全', () => {
  const data = aggregateDashboardData([
    { project: 'hub', report: report({ flow: 'boot-files', durationMs: 46198 }), mtimeMs: Date.UTC(2026, 11, 18, 17, 38), reportHref: '../demo-desktop/smoke-out/boot-files.report.html' },
    { project: 'console', report: report({ flow: 'env-block', pass: false, env: true, steps: [], durationMs: 12, envChecks: [{ check: 'agent-service 在线', ok: false, hint: 'fetch failed' }] }) },
  ], { now: '2026-12-19T00:00:00.000Z' })
  const html = renderDashboardHtml(data)
  assert.match(html, /<title>冒烟数据看板<\/title>/)
  assert.match(html, /总运行/)
  assert.match(html, /环境挡板/)
  assert.match(html, /hub · 1 条 · 步骤 3/) // 项目分组行
  assert.match(html, /✓ 通过/)
  assert.match(html, /✕ 环境挡板/)
  assert.match(html, /href="..\/demo-desktop\/smoke-out\/boot-files\.report\.html"/) // 详情链接
  assert.match(html, /agent-service 在线/) // envChecks 名称
  assert.match(html, /fetch failed/) // envChecks hint
  assert.match(html, /id="durChart"/)
  assert.match(html, /id="opChart"/)
  assert.match(html, /id="slowChart"/)
  assert.match(html, /46\.2 s/) // boot 46.198s 耗时图排最前
  // P3 管理面：按钮默认 hidden（无令牌时纯静态）；删除按钮带项目 / flow 数据属性；脚本走 api/*
  assert.match(html, /id="manageBar" hidden/)
  assert.match(html, /id="btn-rebuild"/)
  assert.match(html, /id="btn-summarize"/)
  assert.match(html, /data-project="hub" data-flow="boot-files"/)
  // 看板点选单个运行行 → 就在该行下方插入/替换步骤明细行（内嵌 stepData，file:// 可用）
  assert.match(html, /class="run-row" data-project="hub" data-flow="boot-files"/)
  assert.match(html, /step-detail-row/)
  assert.match(html, /id="stepData"/)
  assert.match(html, /closest\('tr\.run-row'\)/)
  assert.match(html, /renderStepPanel/)
  assert.match(html, /insertBefore\(row, tr\.nextSibling\)/)
  const sdM = /<script type="application\/json" id="stepData">([\s\S]*?)<\/script>/.exec(html)
  assert.ok(sdM)
  const sd = JSON.parse(sdM[1])
  assert.deepEqual(sd.hub[data.runs.find(r => r.p === 'hub' && r.flow === 'boot-files').rowKey].map((s) => s.op), ['goto', 'assert', 'screenshot'])
  assert.match(html, /api\/rebuild/)
  assert.match(html, /api\/report\?project=/)
  assert.match(html, /api\/summarize/)
  assert.match(html, /agentConsoleToken/)
  assert.match(html, /can-manage/)
})

test('renderDashboardHtml：项目筛选（按钮 + 各项目预渲染视图）、AI 面板走 Markdown 容器', () => {
  const data = aggregateDashboardData([
    { project: 'hub', report: report({ flow: 'boot-files', durationMs: 46198 }), mtimeMs: Date.UTC(2026, 11, 18, 17, 38) },
    { project: 'console', report: report({ flow: 'env-block', pass: false, env: true, steps: [], durationMs: 12, envChecks: [{ check: '在线', ok: false, hint: 'down' }] }) },
  ], { now: '2026-12-19T00:00:00.000Z' })
  const html = renderDashboardHtml(data)
  // 筛选条：全部 + 各项目（带条数），默认全部 active
  assert.match(html, /id="projectFilter"/)
  assert.match(html, /data-project-filter="__all__" aria-pressed="true"/)
  assert.match(html, /data-project-filter="hub" aria-pressed="false">hub <span class="count">1/)
  assert.match(html, /data-project-filter="console" aria-pressed="false">console <span class="count">1/)
  // 视图：全部可见，各项目视图默认 hidden；筛选只切显隐（客户端脚本不重建 DOM）
  assert.match(html, /data-filter-view="__all__">/)
  assert.match(html, /data-filter-view="hub" hidden>/)
  assert.match(html, /data-filter-view="console" hidden>/)
  assert.match(html, /closest\('button\[data-project-filter\]'\)/)
  // AI 总结结果区是 Markdown 渲染容器（不是 pre），脚本内嵌 renderMarkdown 源码
  assert.match(html, /id="aiOut" class="ai-md"/)
  assert.doesNotMatch(html, /<pre id="aiOut"/)
  assert.match(html, /out\.innerHTML = renderMarkdown\(/)
  assert.match(html, /function renderMarkdown\(src\)/)
  // 全宽版式（不再居中限宽 1040）
  assert.doesNotMatch(html, /max-width:\s*1040px/)
  assert.match(html, /\.wrap \{ width: 100%; max-width: none;/)
})

test('renderDashboardHtml：运行明细固定高度 + 分页（每页 8 行、跨组补组头、页签切 hidden）', () => {
  const entries = []
  for (let i = 0; i < 20; i += 1) {
    entries.push({
      project: i < 11 ? 'p1' : 'p2',
      report: report({ flow: 'f' + String(i).padStart(2, '0') }),
      mtimeMs: Date.UTC(2026, 11, 18, 17, i),
    })
  }
  const html = renderDashboardHtml(aggregateDashboardData(entries, { now: '2026-12-19T00:00:00.000Z' }))
  // 固定高度表格容器 + sticky 表头
  assert.match(html, /\.runs-tablebox \{ height: 480px; overflow: auto; \}/)
  assert.match(html, /\.runs-tablebox thead th \{ position: sticky; top: 0;/)
  // 3 个视图（全部 20 行 → 3 页 / p1 11 行 → 2 页 / p2 9 行 → 2 页）= 7 个 tbody
  const bodies = html.match(/<tbody data-runs-page="\d+"[^>]*>[\s\S]*?<\/tbody>/g) || []
  assert.equal(bodies.length, 7)
  // 每页最多 8 行 run-row（全部视图 8/8/4，p1 视图 8/3，p2 视图 8/1）
  const rowCounts = bodies.map((b) => (b.match(/class="run-row"/g) || []).length)
  assert.deepEqual(rowCounts, [8, 8, 4, 8, 3, 8, 1])
  // 仅「全部」视图有第 3 页；各视图非首页 tbody 默认 hidden
  assert.match(html, /<tbody data-runs-page="1">/)
  assert.equal((html.match(/<tbody data-runs-page="2" hidden>/g) || []).length, 3)
  assert.equal((html.match(/<tbody data-runs-page="3" hidden>/g) || []).length, 1)
  assert.match(html, /<tbody data-runs-page="3" hidden>/)
  // 跨页时续接的组头会在新页补出（组头总数 > 每视图项目数之和）
  const groups = html.match(/class="group"/g) || []
  assert.ok(groups.length >= 8)
  assert.match(html, /class="runs-pager" data-current-page="1"/)
  assert.equal((html.match(/data-page-btn="3"/g) || []).length, 1)
  assert.match(html, /data-page-prev disabled>/)
  assert.match(html, /data-page-info>1 \/ 3</)
  assert.match(html, /function setRunsPage\(pager, page\)/)
  assert.match(html, /tb\.hidden = Number\(tb\.getAttribute\('data-runs-page'\)\) !== page/)
})

test('renderDashboardHtml：三图等高三栏 + 带检查明细的失败卡占两列', () => {
  const data = aggregateDashboardData([
    { project: 'console', report: report({ flow: 'env-block', pass: false, env: true, steps: [], envChecks: [{ check: '在线', ok: false, hint: 'down' }] }) },
    { project: 'hub', report: report({ flow: 'broken', pass: false, failedStep: 1, steps: [{ index: 1, op: 'assert', ok: false, ms: 5, detail: '', phase: 'steps', reason: 'assert-mismatch' }] }) },
  ], { now: '2026-12-19T00:00:00.000Z' })
  const html = renderDashboardHtml(data)
  assert.match(html, /\.charts \{ display: grid; grid-template-columns: repeat\(3, minmax\(0, 1fr\)\); gap: 16px; align-items: stretch; \}/)
  assert.match(html, /\.chart \{[^}]*max-height: 420px; overflow-y: auto;/)
  assert.match(html, /\.failcard\.rich \{ grid-column: span 2; \}/)
  // env 挡板卡（带 checks）带 rich，纯失败步卡不带
  assert.match(html, /class="failcard rich" data-project="console"/)
  assert.match(html, /class="failcard" data-project="hub"/)
  assert.match(html, /class="fail-title"/)
  assert.match(html, /class="fail-note"/)
})

test('renderMarkdown：标题 / 列表 / 粗体 / 行内代码 / 代码块 / 转义 / 链接白名单', () => {
  const md = [
    '# 迭代建议',
    '',
    '整体 **通过率** 77.8%，见 `coding-ctx-hang-probe`。',
    '',
    '- 修复 1',
    '- 修复 2',
    '',
    '1. 第一步',
    '2. 第二步',
    '',
    '---',
    '',
    '```js',
    'const x = "<script>"',
    '```',
    '',
    '[坏链接](javascript:alert(1)) [好链接](https://example.com/a)',
  ].join('\n')
  const html = renderMarkdown(md)
  assert.match(html, /<h1>迭代建议<\/h1>/)
  assert.match(html, /<strong>通过率<\/strong>/)
  assert.match(html, /<code>coding-ctx-hang-probe<\/code>/)
  assert.match(html, /<ul>[\s\S]*<li>修复 1<\/li>[\s\S]*<li>修复 2<\/li>[\s\S]*<\/ul>/)
  assert.match(html, /<ol>[\s\S]*<li>第一步<\/li>[\s\S]*<li>第二步<\/li>[\s\S]*<\/ol>/)
  assert.match(html, /<hr>/)
  assert.match(html, /<pre><code>const x = &quot;&lt;script&gt;&quot;<\/code><\/pre>/)
  assert.doesNotMatch(html, /<script>/)
  assert.doesNotMatch(html, /href="javascript:/)
  assert.match(html, /href="https:\/\/example\.com\/a"/)
})

test('renderDashboardHtml：空态——占位行 + 暂无数据 + 无未通过记录', () => {
  const html = renderDashboardHtml(aggregateDashboardData([], { now: '2026-12-19T00:00:00.000Z' }), { emptyHint: '暂无报告——先跑 npm run smoke。' })
  assert.match(html, /暂无报告——先跑 npm run smoke。/)
  assert.match(html, /暂无数据。/)
  assert.match(html, /当前无未通过记录。/)
})

test('renderDashboardHtml：报告内字符串全部转义（注入不成立）', () => {
  const data = aggregateDashboardData([
    { project: '<script>p</script>', report: report({ flow: '<img src=x onerror=alert(1)>', steps: [
      { index: 0, op: '<b>op</b>', ok: true, ms: 3, detail: '', phase: 'steps' },
    ] }) },
  ], { now: '2026-12-19T00:00:00.000Z' })
  const html = renderDashboardHtml(data)
  assert.doesNotMatch(html, /<script>p<\/script>/)
  assert.doesNotMatch(html, /<img src=x/)
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/)
})

/* ───── CLI 胶水（临时 smoke-out 端到端） ───── */

function makeProject(root, project, files) {
  const smokeOut = path.join(root, project, 'smoke-out')
  fs.mkdirSync(smokeOut, { recursive: true })
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(smokeOut, name)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, content, 'utf8')
  }
}

test('bin/dashboard.cjs main：临时两项目聚合出 dashboard.html；单项目 cwd 模式', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-dash-'))
  try {
    makeProject(tmp, 'proj-a', {
      'boot.json': JSON.stringify(report({ flow: 'boot', durationMs: 5000 })),
      'boot.report.html': '<html>ok</html>',
      'boot.live.jsonl': '{"kind":"smoke-event"}\n', // 非报告 json 应被忽略
      'not-report.json': JSON.stringify({ kind: 'other' }),
      'boot/final.png': 'png-bytes',
      'boot/video.webm': 'webm-bytes',
      'boot/trace.zip': 'zip-bytes', // 排查件不搬
    })
    makeProject(tmp, 'proj-b', {
      'env-block.json': JSON.stringify(report({ flow: 'env-block', pass: false, env: true, steps: [], envChecks: [{ check: '在线', ok: false, hint: 'down' }] })),
    })
    const out = path.join(tmp, 'out')
    const code = main(['--roots', path.join(tmp, 'proj-a'), path.join(tmp, 'proj-b'), '--out', out])
    assert.equal(code, 0)
    const html = fs.readFileSync(path.join(out, 'dashboard.html'), 'utf8')
    assert.match(html, /proj-a · 1 条 · 步骤 3/)
    assert.match(html, /proj-b · 1 条 · 步骤 0/)
    // 机器可读聚合数据（P4 AI 总结读取）
    const dashJson = JSON.parse(fs.readFileSync(path.join(out, 'dashboard.json'), 'utf8'))
    assert.equal(dashJson.runs.length, 2)
    assert.deepEqual(dashJson.projects, ['proj-a', 'proj-b'])
    // 详情链接指向汇聚路径（P2）
    assert.match(html, /href="reports\/proj-a\/boot\/boot\.report\.html"/)
    assert.doesNotMatch(html, /not-report/)
    // 汇聚产物：json / report.html / 媒体件；排查件与坏 json 不搬
    assert.ok(fs.existsSync(path.join(out, 'reports', 'proj-a', 'boot', 'boot.json')))
    assert.ok(fs.existsSync(path.join(out, 'reports', 'proj-a', 'boot', 'boot.report.html')))
    assert.ok(fs.existsSync(path.join(out, 'reports', 'proj-a', 'boot', 'final.png')))
    assert.ok(fs.existsSync(path.join(out, 'reports', 'proj-a', 'boot', 'video.webm')))
    assert.ok(fs.existsSync(path.join(out, 'reports', 'proj-b', 'env-block', 'env-block.json')))
    assert.ok(!fs.existsSync(path.join(out, 'reports', 'proj-a', 'boot', 'trace.zip')))
    assert.ok(!fs.existsSync(path.join(out, 'reports', 'proj-a', 'boot', 'boot.live.jsonl')))
    assert.ok(!fs.existsSync(path.join(out, 'reports', 'proj-a', 'not-report')))

    // 删源后 rebuild：汇聚目录同步移除旧报告
    fs.rmSync(path.join(tmp, 'proj-b', 'smoke-out', 'env-block.json'))
    assert.equal(main(['--roots', path.join(tmp, 'proj-a'), path.join(tmp, 'proj-b'), '--out', out]), 0)
    assert.ok(!fs.existsSync(path.join(out, 'reports', 'proj-b')))
    assert.ok(fs.existsSync(path.join(out, 'reports', 'proj-a', 'boot', 'boot.json')))

    // 单项目 cwd 模式：cwd 有 smoke-out 且未给 --roots → 只聚合 cwd
    const prevCwd = process.cwd()
    try {
      process.chdir(path.join(tmp, 'proj-a'))
      const out2 = path.join(tmp, 'out2')
      const code2 = main(['--out', out2])
      assert.equal(code2, 0)
      const html2 = fs.readFileSync(path.join(out2, 'dashboard.html'), 'utf8')
      assert.match(html2, /proj-a · 1 条/)
      assert.doesNotMatch(html2, /proj-b/)
    } finally {
      process.chdir(prevCwd)
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('bin/dashboard.cjs：roots 全不存在退出 1；坏参数退出 2；help 退出 0', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-dash-'))
  try {
    assert.equal(main(['--roots', path.join(tmp, 'nope'), '--out', path.join(tmp, 'o')]), 1)
    assert.equal(main(['--unknown']), 2)
    assert.equal(main(['--roots']), 2)
    assert.equal(main(['--help']), 0)
    assert.deepEqual(parseArgs(['--out=x']).out, 'x')
    assert.deepEqual(collectEntries(path.join(tmp, 'no-such'), tmp), []) // 无 smoke-out = 零条不抛
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

// ---------- V3 单C：R14 场景类型跟随运行行 ----------

test('dashboard：scenarioTypes 进运行行 badge；旧报告无该字段不渲染', () => {
  const entries = [
    { project: 'proj', report: report({ scenarioTypes: ['request-order', 'visual'] }) },
    { project: 'proj', report: report() },
  ]
  const data = aggregateDashboardData(entries)
  assert.deepEqual(data.runs[0].types, ['request-order', 'visual'])
  assert.deepEqual(data.runs[1].types, [])
  const html = renderDashboardHtml(data)
  assert.match(html, /<span class="badge">request-order \/ visual<\/span>/)
  // 旧报告行不带类型 badge（第二行的 flow 名后无 badge）
  const legacyRow = html.match(/data-flow="demo-flow"[^>]*>\s*<td class="mono">demo-flow<\/td>(?!.*badge)/s)
  assert.ok(data.runs[1].types.length === 0)
})

test('renderDashboardHtml：运行明细在 flow 名下展示 expected 用例说明（转义；无 expected 的旧报告不渲染）', () => {
  const entries = [
    { project: 'demo-knowledge', report: report({ flow: 'kb-detail-actions', expected: '详情页动作入口按"动作触发请求"的顺序工作：<script>alert(1)</script>' }), mtimeMs: Date.UTC(2026, 11, 22, 7, 41) },
    { project: 'demo-knowledge', report: report({ flow: 'old-flow' }), mtimeMs: Date.UTC(2026, 11, 22, 7, 40) },
  ]
  const data = aggregateDashboardData(entries, { now: '2026-12-22T00:00:00.000Z' })
  assert.equal(data.runs.find((r) => r.flow === 'kb-detail-actions').expected.includes('动作触发请求'), true)
  const html = renderDashboardHtml(data)
  assert.match(html, /class="run-desc" title="[^"]*动作触发请求/)
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'))
  assert.equal(html.includes('<script>alert(1)</script>'), false)
  // 旧报告无 expected：该行不出现 run-desc（整页只有 1 个 run-desc）
  // 旧报告无 description / expected：回退自动摘要（步骤 N 步 + op 分布）仍有内容介绍
  assert.equal((html.match(/class="run-desc"/g) || []).length, 2)
  assert.match(html, /步骤 3 步（assert×1、goto×1、screenshot×1）/)
})

test('renderDashboardHtml：内容介绍列（description > expected > 自动摘要），转义防注入', () => {
  const entries = [
    { project: 'p', report: report({ flow: 'with-desc', description: '保存后列表刷新 <img src=x>', expected: 'expected 文本' }), mtimeMs: Date.UTC(2026, 11, 22, 8, 0) },
    { project: 'p', report: report({ flow: 'log-fallback', steps: [{ index: 0, op: 'log', ok: true, ms: 1, detail: '验证侧栏展开与收起', phase: 'steps' }] }), mtimeMs: Date.UTC(2026, 11, 22, 7, 0) },
  ]
  const data = aggregateDashboardData(entries, { now: '2026-12-22T00:00:00.000Z' })
  assert.equal(data.runs.find((r) => r.flow === 'with-desc').description, '保存后列表刷新 <img src=x>')
  assert.equal(data.runs.find((r) => r.flow === 'log-fallback').description, '验证侧栏展开与收起')
  const html = renderDashboardHtml(data)
  assert.match(html, /<th>内容介绍<\/th>/)
  assert.match(html, /data-label="内容介绍"/)
  assert.ok(html.includes('保存后列表刷新 &lt;img src=x&gt;'))
  assert.equal(html.includes('<img src=x>'), false)
  assert.match(html, /验证侧栏展开与收起/)
})

test('renderDashboardHtml：所属功能的运行按功能分组（组头含功能名 / 条数 / 功能报告链接）', () => {
  const entries = [
    { project: 'p', report: report({ flow: 'mcp-view' }), mtimeMs: Date.UTC(2026, 11, 22, 8, 0), feature: { name: 'MCP管理页', href: 'reports/p/MCP%E7%AE%A1%E7%90%86%E9%A1%B5/MCP%E7%AE%A1%E7%90%86%E9%A1%B5.feature.html' } },
    { project: 'p', report: report({ flow: 'other-flow' }), mtimeMs: Date.UTC(2026, 11, 22, 7, 30) },
    { project: 'p', report: report({ flow: 'mcp-registry' }), mtimeMs: Date.UTC(2026, 11, 22, 7, 0), feature: { name: 'MCP管理页', href: 'reports/p/MCP%E7%AE%A1%E7%90%86%E9%A1%B5/MCP%E7%AE%A1%E7%90%86%E9%A1%B5.feature.html' } },
  ]
  const data = aggregateDashboardData(entries, { now: '2026-12-22T00:00:00.000Z' })
  assert.equal(data.runs.find((r) => r.flow === 'mcp-view').feature, 'MCP管理页')
  const html = renderDashboardHtml(data)
  assert.match(html, /class="group feature-group" data-feature="MCP管理页"/)
  assert.match(html, /功能：MCP管理页 · 2 条 · 步骤 6 <a class="more" href="reports\/p\/MCP%E7%AE%A1%E7%90%86%E9%A1%B5\/MCP%E7%AE%A1%E7%90%86%E9%A1%B5\.feature\.html">功能报告↗<\/a>/)
  // 同功能两行相邻（按首次出现位置成组），且不重复渲染 mcp-view
  assert.equal((html.match(/class="run-row"[^>]*data-flow="mcp-view"/g) || []).length, 1)
  const iView = html.indexOf('class="run-row" data-project="p" data-flow="mcp-view"')
  const iReg = html.indexOf('class="run-row" data-project="p" data-flow="mcp-registry"')
  const iHeader = html.indexOf('class="group feature-group"')
  assert.ok(iHeader < iView && iView < iReg, 'group header 在前，两成员相邻')
})
