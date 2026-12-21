/**
 * 运行报告 HTML 渲染纯函数（P5b，方案「实现记录（P5b）」）。2026-12-21 BC3 迁 TS（行为零变化）。
 * report JSON → 自包含 HTML（截图内嵌 base64 缩略图 + lightbox 放大、视频相对链接、双主题令牌）。
 * 纯函数：不读盘不写盘，node --test 直测；落盘胶水在 reportFile（--report）。
 * 版式原参照 report/template-report.html（该模板已删，版式基准在本文 STYLE）；报告内字符串一律 escapeHtml。
 *
 * 2026-12-19 UI 走查修订：全宽铺满（不居中留白，贴合 console 壳层令牌）、响应式适配小屏 / 大屏、
 * 场景截图并排展示（.shots grid）、顶部「← 返回列表」按钮（汇聚托管 / MCP 报告页自动回列表）。
 */

function escapeHtml(value: unknown): string {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** 只放行 png 的 data URI（防把任意字符串塞进 src）；其余返回 null。 */
function safeImageDataUri(value: unknown): string | null {
  return typeof value === 'string' && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(value) ? value : null
}

function fmtMs(ms: unknown): string {
  const n = Number(ms) || 0
  return n >= 60000 ? (n / 60000).toFixed(1) + ' min' : n >= 1000 ? (n / 1000).toFixed(1) + ' s' : n + ' ms'
}

function resultBadge(report: any): string {
  if (report.env) return '<span class="badge bad">✕ 环境挡板</span>'
  return report.pass ? '<span class="badge good">✓ 通过</span>' : '<span class="badge bad">✕ 失败</span>'
}

export type ReportVerdict = 'pass' | 'fail' | 'unknown'

/** 用例判定：pass 确定成功 / fail 确定失败 / unknown 无法识别（环境未执行、dry-run 分诊、运行被停止）。 */
function reportVerdict(report: any): ReportVerdict {
  if (!report || typeof report !== 'object') return 'unknown'
  if (report.env === true) return 'unknown'
  if (report.mode === 'dry-run') return 'unknown'
  if (report.stopped === true) return 'unknown'
  if (report.pass === true) return 'pass'
  if (report.pass === false) return 'fail'
  return 'unknown'
}

function verdictBanner(report: any): string {
  const verdict = reportVerdict(report)
  const meta = {
    pass: { mark: '✓', label: '通过', desc: '步骤与用例预期结果检查全部满足，确定成功' },
    fail: { mark: '✕', label: '失败', desc: '存在失败步骤或预期结果检查未满足' },
    unknown: { mark: '?', label: '无法识别', desc: '无法判定是否成功' },
  }[verdict]
  let desc = meta.desc
  if (verdict === 'unknown') {
    if (report && report.env === true) desc = '环境挡板：预检未过、流程未执行，无法判定（不代表用例失败）'
    else if (report && report.mode === 'dry-run') desc = 'dry-run 仅做选择器分诊，不代表功能判定'
    else if (report && report.stopped === true) desc = '运行被停止，无最终判定'
  }
  return '<div class="verdict verdict-' + verdict + '" data-verdict="' + verdict + '">' +
    '<span class="verdict-mark">' + meta.mark + '</span>' +
    '<span class="verdict-label">' + meta.label + '</span>' +
    '<span class="verdict-desc">' + escapeHtml(desc) + '</span></div>'
}

const THEME_JS = `
(function () {
  try {
    var t = localStorage.getItem('agentConsoleTheme');
    if (t === 'light' || t === 'dark') document.documentElement.setAttribute('data-theme', t);
    window.addEventListener('storage', function (e) {
      if (e.key === 'agentConsoleTheme' && (e.newValue === 'light' || e.newValue === 'dark')) {
        document.documentElement.setAttribute('data-theme', e.newValue);
      }
    });
  } catch (e) { /* 无 localStorage：按系统配色 */ }
})();
`

/* 返回列表：汇聚托管（/agent/console/smoke/reports/<项目>/<flow>/…）回 /agent/console/smoke/；
   MCP 报告页（smoke-out 根）回 `./`；file:// 单文件打开无列表可回则隐藏按钮。 */
const BACK_NAV_JS = `
(function () {
  var a = document.querySelector('a.back');
  if (!a) return;
  var p = location.pathname || '';
  var i = p.indexOf('/reports/');
  if (i >= 0) { a.setAttribute('href', p.slice(0, i + 1)); return; }
  if (/^https?:$/.test(location.protocol)) { a.setAttribute('href', './'); return; }
  a.style.display = 'none';
})();
`

const STYLE = `
:root { --bg:#f5f7fa; --surface:#fff; --surface2:#f0f4f8; --fg:#1f2d3d; --muted:#6b7a90; --line:#e6eaf2;
  --accent:#2f6fed; --accent-soft:rgba(47,111,237,.13);
  --good:#16a34a; --good-soft:rgba(22,163,74,.14); --bad:#e5484d; --bad-soft:rgba(229,72,77,.13);
  color-scheme: light; }
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { --bg:#101418; --surface:#161d26;
  --surface2:#1d2632; --fg:#dce3ec; --muted:#8b98a5; --line:#2a3542; --accent:#5a8ff7; --accent-soft:rgba(90,143,247,.16);
  --good:#3dbe7b; --good-soft:rgba(61,190,123,.15); --bad:#e66a6a; --bad-soft:rgba(230,106,106,.15);
  color-scheme: dark; } }
:root[data-theme="dark"] { --bg:#101418; --surface:#161d26; --surface2:#1d2632; --fg:#dce3ec; --muted:#8b98a5;
  --line:#2a3542; --accent:#5a8ff7; --accent-soft:rgba(90,143,247,.16); --good:#3dbe7b; --good-soft:rgba(61,190,123,.15);
  --bad:#e66a6a; --bad-soft:rgba(230,106,106,.15); color-scheme: dark; }
* { box-sizing: border-box; }
body { margin:0; background:var(--bg); color:var(--fg);
  font:14px/1.6 "Inter","PingFang SC","Microsoft YaHei",system-ui,sans-serif;
  padding:24px 28px 48px; }
.wrap { width:100%; max-width:none; margin:0; }
.mono { font-family:"JetBrains Mono",Consolas,monospace; font-variant-numeric:tabular-nums; }
.topbar { display:flex; align-items:center; flex-wrap:wrap; gap:10px; margin:0 0 14px; }
a.back { display:inline-flex; align-items:center; gap:6px; font-size:12.5px; padding:5px 12px; border-radius:8px;
  border:1px solid var(--line); background:var(--surface); color:var(--fg); text-decoration:none; cursor:pointer; }
a.back:hover { border-color:var(--accent); color:var(--accent); }
h1 { font-size:22px; letter-spacing:-.01em; margin:0 0 6px; }
h2 { font-size:15px; margin:0 0 12px; }
h2 .note { font-size:12px; font-weight:400; color:var(--muted); margin-left:8px; }
.meta { color:var(--muted); font-size:13px; margin:0 0 14px; display:flex; flex-wrap:wrap; gap:8px 18px; }
.chips { display:flex; flex-wrap:wrap; gap:8px; margin-bottom:26px; }
.chip { font-size:12px; font-weight:600; padding:3px 11px; border-radius:999px; background:var(--surface); border:1px solid var(--line); }
.chip.good { color:var(--good); background:var(--good-soft); border-color:transparent; }
.chip.bad { color:var(--bad); background:var(--bad-soft); border-color:transparent; }
.badge { display:inline-block; font-size:12px; font-weight:600; padding:1px 9px; border-radius:999px; }
.badge.good { color:var(--good); background:var(--good-soft); }
.badge.bad { color:var(--bad); background:var(--bad-soft); }
.verdict { display:flex; align-items:center; gap:10px; padding:12px 16px; margin:0 0 22px; border-radius:10px;
  border:1px solid var(--line); background:var(--surface); font-weight:700; }
.verdict-mark { display:inline-flex; align-items:center; justify-content:center; width:26px; height:26px; flex:0 0 auto;
  border-radius:50%; font-size:16px; font-weight:800; line-height:1; color:#fff; }
.verdict-label { font-size:16px; }
.verdict-desc { font-size:12px; font-weight:400; color:var(--muted); margin-left:4px; }
.verdict-pass { color:var(--good); background:var(--good-soft); border-color:transparent; }
.verdict-pass .verdict-mark { background:var(--good); }
.verdict-fail { color:var(--bad); background:var(--bad-soft); border-color:transparent; }
.verdict-fail .verdict-mark { background:var(--bad); }
.verdict-unknown { color:#b45309; background:rgba(180,83,9,.13); border-color:transparent; }
.verdict-unknown .verdict-mark { background:#b45309; }
section { margin-bottom:34px; }
.tablebox { overflow-x:auto; border:1px solid var(--line); border-radius:10px; background:var(--surface); margin-bottom:22px; width:100%; }
table { border-collapse:collapse; width:100%; min-width:680px; }
th,td { padding:9px 14px; font-size:13px; text-align:left; vertical-align:top; border-bottom:1px solid var(--line); }
th { font-size:11px; text-transform:uppercase; letter-spacing:.06em; color:var(--muted); white-space:nowrap; }
tr:last-child td { border-bottom:none; }
tbody tr:hover td { background:var(--accent-soft); }
.shots { display:flex; flex-wrap:wrap; gap:8px; align-items:flex-start; }
img.thumb { display:block; width:140px; max-width:100%; height:auto; border-radius:6px; border:1px solid var(--line); cursor:zoom-in; transition:filter .15s; }
img.thumb:hover { filter:brightness(1.12); }
.detail { color:var(--muted); font-size:12.5px; word-break:break-all; }
.pending { padding-left:22px; } .pending li { margin:6px 0; }
video { width:100%; max-width:420px; border-radius:6px; border:1px solid var(--line); }
.vrow { display:flex; gap:6px; margin-top:4px; }
.vrow button { font-size:11px; padding:1px 9px; border-radius:999px; border:1px solid var(--line); background:var(--surface); color:var(--muted); cursor:pointer; }
.vrow button.on { color:var(--accent); border-color:var(--accent); font-weight:600; }
#lb { position:fixed; inset:0; z-index:50; display:none; background:rgba(8,10,14,.86);
  align-items:center; justify-content:center; overflow:hidden; cursor:grab; }
#lb.open { display:flex; }
#lb img { max-width:92vw; max-height:88vh; border-radius:4px; transform-origin:center center; user-select:none; -webkit-user-drag:none; }
#lb .hint { position:fixed; bottom:14px; left:0; right:0; text-align:center; color:rgba(255,255,255,.72); font-size:12px; pointer-events:none; }
#lb .close { position:fixed; top:12px; right:max(14px,env(safe-area-inset-right,0px)); color:rgba(255,255,255,.85);
  font-size:26px; cursor:pointer; line-height:1; padding:6px 10px; }
@media (max-width: 760px) {
  body { padding:14px 12px 40px; }
  h1 { font-size:20px; }
  .scene-table table { min-width:0; }
  .scene-table thead { display:none; }
  .scene-table tr { display:block; }
  .scene-table td { display:block; border-bottom:1px solid var(--line); }
  .scene-table tr td:last-child { border-bottom:none; }
  .scene-table td::before { content:attr(data-label); display:block; font-size:11px; letter-spacing:.04em;
    text-transform:uppercase; color:var(--muted); margin-bottom:6px; }
  .steps-table table { min-width:680px; }
  img.thumb { width:120px; }
}
`

const LIGHTBOX_JS = `
(() => {
  const lb = document.getElementById('lb')
  const img = document.getElementById('lb-img')
  let scale = 1, tx = 0, ty = 0, dragging = false, sx = 0, sy = 0
  const apply = () => { img.style.transform = 'translate(' + tx + 'px,' + ty + 'px) scale(' + scale + ')' }
  const reset = () => { scale = 1; tx = 0; ty = 0; apply() }
  const open = (src, alt) => { img.src = src; img.alt = alt || ''; reset(); lb.classList.add('open') }
  const close = () => { lb.classList.remove('open'); img.src = '' }
  document.querySelectorAll('img.thumb').forEach((el) => el.addEventListener('click', () => open(el.src, el.alt)))
  lb.addEventListener('click', (e) => { if (e.target !== img) close() })
  lb.querySelector('.close').addEventListener('click', close)
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close() })
  lb.addEventListener('wheel', (e) => {
    e.preventDefault()
    scale = Math.min(8, Math.max(1, scale * (e.deltaY < 0 ? 1.15 : 0.87)))
    if (scale === 1) reset(); else apply()
  }, { passive: false })
  img.addEventListener('dblclick', reset)
  img.addEventListener('pointerdown', (e) => { dragging = true; sx = e.clientX - tx; sy = e.clientY - ty; lb.style.cursor = 'grabbing' })
  window.addEventListener('pointermove', (e) => { if (dragging) { tx = e.clientX - sx; ty = e.clientY - sy; apply() } })
  window.addEventListener('pointerup', () => { dragging = false; lb.style.cursor = 'grab' })
  // 冒烟过程视频是真实时间录制，普遍偏快：每段视频挂变速条，默认 0.5×
  document.querySelectorAll('video').forEach((v) => {
    const row = document.createElement('div')
    row.className = 'vrow'
    const rates = [[0.5, '0.5×'], [1, '1×'], [1.5, '1.5×'], [2, '2×']]
    rates.forEach(([r, label]) => {
      const b = document.createElement('button')
      b.type = 'button'
      b.textContent = label
      b.addEventListener('click', () => {
        v.playbackRate = r
        row.querySelectorAll('button').forEach((x) => x.classList.remove('on'))
        b.classList.add('on')
      })
      row.appendChild(b)
    })
    v.playbackRate = 0.5
    row.children[0].classList.add('on')
    v.after(row)
  })
})()
`

/** 步骤明细行（失败步带 reason / expected / actual）。 */
function stepRow(step: any): string {
  const cells = [
    '<td class="mono">' + escapeHtml(step.index) + '</td>',
    '<td>' + escapeHtml(step.phase || '') + '</td>',
    '<td class="mono">' + escapeHtml(step.op) + '</td>',
    '<td>' + (step.ok ? '<span class="badge good">✓</span>' : '<span class="badge bad">✕</span>') + '</td>',
    '<td class="mono">' + escapeHtml(fmtMs(step.ms)) + '</td>',
    '<td><div class="detail">' + escapeHtml(step.detail || '') + '</div></td>',
  ]
  if (!step.ok && (step.reason || step.expected !== undefined)) {
    cells.push('<td><div class="detail">' + escapeHtml([
      step.reason ? 'reason: ' + step.reason : '',
      step.expected !== undefined ? 'expected: ' + JSON.stringify(step.expected) : '',
      step.actual !== undefined ? 'actual: ' + JSON.stringify(step.actual) : '',
    ].filter(Boolean).join(' · ')) + '</div></td>')
  } else {
    cells.push('<td></td>')
  }
  return '<tr>' + cells.join('') + '</tr>'
}

export interface RenderRunReportOptions {
  images?: Record<string, string>
  videoSrc?: string | null
  generatedAt?: string
  pendingNotes?: string[]
}

/**
 * 渲染运行报告 HTML。
 * opts: { images?: Record<relPath, dataUri>, videoSrc?: string, generatedAt?: string, pendingNotes?: string[] }
 * report.screenshots 里的 rel 路径作为 images 的键；没有对应 data URI 的图跳过。
 */
function renderRunReportHtml(report: any, opts: RenderRunReportOptions = {}): string {
  const images = opts.images && typeof opts.images === 'object' ? opts.images : {}
  const shots: Array<{ rel: string; uri: string | null }> = (Array.isArray(report.screenshots) ? report.screenshots : [])
    .filter((rel: string) => safeImageDataUri(images[rel]))
    .map((rel: string) => ({ rel, uri: safeImageDataUri(images[rel]) }))
  const steps: any[] = Array.isArray(report.steps) ? report.steps : []
  const expectedSteps = steps.filter((s) => s && s.phase === 'expected')
  const expectedPass = expectedSteps.length ? expectedSteps.every((s) => s.ok === true) : null
  const failedStep = report.failedStep === undefined || report.failedStep === null ? null : report.failedStep
  const chips = [
    '<span class="chip">场景 <span class="mono">' + escapeHtml(report.flow || '') + '</span></span>',
    '<span class="chip">步骤 <span class="mono">' + steps.length + '</span></span>',
    '<span class="chip">耗时 <span class="mono">' + escapeHtml(fmtMs(report.durationMs)) + '</span></span>',
    '<span class="chip">模式 <span class="mono">' + escapeHtml(report.mode || 'batch') + '</span></span>',
  ]
  if (failedStep !== null) chips.push('<span class="chip bad">失败步 <span class="mono">#' + escapeHtml(failedStep) + '</span></span>')

  // 场景表格（单场景 = 本次 flow 运行）；判定只在表格前的 verdict 标记里出现，场景详情不复述「通过」
  const detailLines = [
    '<span class="mono">' + steps.length + ' 步 · ' + escapeHtml(fmtMs(report.durationMs)) + '</span>',
    (!report.env && report.pass) ? '无失败步' : '',
    failedStep !== null ? '失败于 <span class="mono">#' + escapeHtml(failedStep) + '</span>' : '',
    report.env ? '环境预检未执行（流程未执行）' : '',
  ].filter(Boolean).join('<br>')
  const shotCell = shots.length
    ? '<div class="shots">' + shots.map((s) => '<img class="thumb" src="' + s.uri + '" alt="' + escapeHtml(s.rel) + '">').join('') + '</div>'
    : '<span class="detail">无截图</span>'
  const videoCell = opts.videoSrc
    ? '<video controls src="' + escapeHtml(opts.videoSrc) + '"></video>'
    : '<span class="detail">未录制</span>'
  const sceneTable = '<div class="tablebox scene-table"><table>' +
    '<thead><tr><th>场景名称</th><th>场景详情</th><th>冒烟最后效果图片</th><th>冒烟过程视频</th></tr></thead>' +
    '<tbody><tr><td class="mono" data-label="场景名称">' + escapeHtml(report.flow || '') + '</td>' +
    '<td data-label="场景详情">' + detailLines + '</td>' +
    '<td data-label="冒烟最后效果图片">' + shotCell + '</td>' +
    '<td data-label="冒烟过程视频">' + videoCell + '</td></tr></tbody></table></div>'

  const stepsTable = steps.length
    ? '<div class="tablebox steps-table"><table><thead><tr><th>#</th><th>phase</th><th>op</th><th>结果</th><th>耗时</th><th>detail</th><th>失败原因</th></tr></thead><tbody>' +
      steps.map(stepRow).join('') + '</tbody></table></div>'
    : ''

  const envSection = report.env && Array.isArray(report.envChecks) && report.envChecks.length
    ? '<section><h2>环境预检清单 <span class="note">任一项未通过即未启动流程</span></h2><div class="tablebox"><table>' +
      '<thead><tr><th>检查项</th><th>结果</th><th>提示</th></tr></thead><tbody>' +
      report.envChecks.map((c: any) => '<tr><td>' + escapeHtml(c.check) + '</td><td>' +
        (c.ok ? '<span class="badge good">✓</span>' : '<span class="badge bad">✕</span>') + '</td><td><div class="detail">' +
        escapeHtml(c.hint || '') + '</div></td></tr>').join('') +
      '</tbody></table></div></section>'
    : ''

  const pendingNotes = Array.isArray(opts.pendingNotes) ? opts.pendingNotes : []
  const pendingList = pendingNotes.length
    ? pendingNotes.map((n) => '<li>' + escapeHtml(n) + '</li>').join('')
    : '<li>（本次未填写）</li>'

  const intro = report.env
    ? '本次运行被环境预检拦下（流程一步未执行）：按下表补齐环境后重跑即可，不代表用例失败。'
    : (report.pass
      ? '本次运行全部步骤已执行完成。步骤明细见下表，最终效果图可点击放大。'
      : '本次运行存在失败步（详见步骤明细表与失败原因列），终态截图保留现场。')

  // 用例预期结果（flow.expected / expectedChecks）：提前写入的预期与判定结果
  const hasExpected = (typeof report.expected === 'string' && report.expected) || expectedSteps.length > 0
  const expectedList = expectedSteps.length
    ? '<ul class="expected-list">' + expectedSteps.map((s, i) =>
      '<li>' + (s.ok ? '<span class="badge good">✓</span>' : '<span class="badge bad">✕</span>') +
      ' 检查 ' + (i + 1) + '：' + escapeHtml(s.detail || s.reason || '') +
      (!s.ok && (s.expected !== undefined || s.actual !== undefined)
        ? '<div class="detail">expected: ' + escapeHtml(JSON.stringify(s.expected)) + ' · actual: ' + escapeHtml(JSON.stringify(s.actual)) + '</div>'
        : '') + '</li>').join('') + '</ul>'
    : ''
  const expectedBadge = expectedSteps.length
    ? (expectedPass ? '<span class="chip good">✓ 预期结果已满足</span>' : '<span class="chip bad">✕ 预期结果未满足</span>')
    : ''
  const expectedNoChecksNote = hasExpected && expectedSteps.length === 0
    ? '<p class="detail">未提供 expectedChecks：预期结果仅作说明，判定按步骤执行结果（需要按预期结果判定时请补 assert / evaluate / request 检查）。</p>'
    : ''
  const expectedSection = hasExpected
    ? '<section data-expected-result="1"><h2>用例预期结果 <span class="note">提前写入的预期结果与判定（全部检查通过才算用例通过）</span></h2>' +
      (report.expected ? '<p class="expected-text">' + escapeHtml(report.expected) + '</p>' : '') +
      (expectedBadge ? '<div class="chips">' + expectedBadge + '</div>' : '') +
      expectedList + expectedNoChecksNote + '</section>'
    : ''

  return [
    '<!DOCTYPE html>',
    '<html lang="zh-CN"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">',
    '<title>' + escapeHtml(report.flow || 'smoke') + ' 冒烟报告</title>',
    '<script>' + THEME_JS + '</script>',
    '<style>' + STYLE + '</style></head><body><div class="wrap">',
    '<div class="topbar"><a class="back" href="../../../">← 返回列表</a></div>',
    '<h1>' + escapeHtml(report.flow || 'smoke') + ' 冒烟报告</h1>',
    '<p class="meta"><span>来源：<span class="mono">fast-smoke</span> ' + escapeHtml(report.mode || 'batch') + '</span>',
    '<span>目标：<span class="mono">' + escapeHtml(report.target == null ? '-' : report.target) + '</span></span>',
    opts.generatedAt ? '<span>生成：' + escapeHtml(String(opts.generatedAt).replace('T', ' ').slice(0, 16)) + '</span>' : '',
    '</p>',
    '<div class="chips">' + chips.join('') + '</div>',
    '<section><h2>介绍</h2><p>' + intro + '</p></section>',
    verdictBanner(report),
    expectedSection,
    '<section><h2>冒烟场景表格 <span class="note">点缩略图放大：滚轮缩放 / 拖拽平移 / 双击复位 / Esc 关闭</span></h2>' + sceneTable + '</section>',
    envSection,
    stepsTable ? '<section><h2>步骤明细</h2>' + stepsTable + '</section>' : '',
    '<section><h2>待确定点</h2><ul class="pending">' + pendingList + '</ul></section>',
    '<p class="detail">本文件由 fast-smoke --report 自动生成（派生件：重渲染会覆盖人工改动）；源报告 <span class="mono">smoke-out/' +
      escapeHtml(report.flow || '') + '.json</span>。</p>',
    '</div>',
    '<div id="lb" role="dialog" aria-label="图片放大查看"><span class="close" title="关闭">×</span><img id="lb-img" src="" alt=""><div class="hint">滚轮缩放 · 拖拽平移 · 双击复位 · Esc 或点空白关闭</div></div>',
    '<script>' + BACK_NAV_JS + LIGHTBOX_JS + '</script>',
    '</body></html>',
  ].filter(Boolean).join('\n')
}

export { escapeHtml, safeImageDataUri, fmtMs, resultBadge, reportVerdict, renderRunReportHtml, BACK_NAV_JS, THEME_JS }
