/**
 * 运行报告 HTML 渲染纯函数（P5b，方案「实现记录（P5b）」）。2026-12-21 BC3 迁 TS（行为零变化）。
 * report JSON → 自包含 HTML（截图内嵌 base64 缩略图 + lightbox 放大、视频相对链接、双主题令牌）。
 * 纯函数：不读盘不写盘，node --test 直测；落盘胶水在 reportFile（--report）。
 * 版式原参照 report/template-report.html（该模板已删，版式基准在本文 STYLE）；报告内字符串一律 escapeHtml。
 *
 * 2026-12-19 UI 走查修订：全宽铺满（不居中留白，贴合 console 壳层令牌）、响应式适配小屏 / 大屏、
 * 场景截图并排展示（.shots grid）、顶部「← 返回列表」按钮（汇聚托管 / MCP 报告页自动回列表）。
 *
 * 网络断言板块（V3 R3/R13，2026-12-22）：报告带 requestSequence 时渲染独立「网络断言」板块
 * （顶部环境 / mock 摘要、网络检查结果、可展开完整时间轴、违规高亮），场景表格附精简时序链；
 * 无 requestSequence 的旧报告展示完全不变（渲染委托 netassert/reportSection.cts）。
 */

import { renderNetworkSectionHtml, netChainSummary } from '../netassert/reportSection.cjs'
import type { RunReport, StepRecord, EnvCheckItem, ConsoleErrorEntry, DiagnosticsFrame, PerfNavigation, ReportPerfBlock, BudgetViolation } from '../types/internal.cjs'

/** 渲染层视角的 report.json（RunReport 编译期面）：调用方多为 JSON 解析边界，字段可缺，运行时按 undefined 兜底。 */
export type ReportLike = Partial<RunReport>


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

function resultBadge(report: ReportLike): string {
  if (report.env) return '<span class="badge bad">✕ 环境挡板</span>'
  return report.pass ? '<span class="badge good">✓ 通过</span>' : '<span class="badge bad">✕ 失败</span>'
}

export type ReportVerdict = 'pass' | 'fail' | 'unknown'

/** 用例判定：pass 确定成功 / fail 确定失败 / unknown 无法识别（环境未执行、dry-run 分诊、运行被停止）。 */
function reportVerdict(report: ReportLike | null | undefined): ReportVerdict {
  if (!report || typeof report !== 'object') return 'unknown'
  if (report.env === true) return 'unknown'
  if (report.mode === 'dry-run') return 'unknown'
  if (report.stopped === true) return 'unknown'
  if (report.pass === true) return 'pass'
  if (report.pass === false) return 'fail'
  return 'unknown'
}

function verdictBanner(report: ReportLike): string {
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

/** 场景行切换（多份报告同页）：点击场景表格行切换下方对应的报告详情（步骤明细 / 检查项等）。 */
const SCENE_SWITCH_JS = `
;(() => {
  const rows = Array.prototype.slice.call(document.querySelectorAll('tr.scene-row[data-report-idx]'))
  const panels = Array.prototype.slice.call(document.querySelectorAll('[data-report-panel]'))
  if (rows.length < 2 || !panels.length) return
  const select = (idx) => {
    rows.forEach((r) => {
      const on = r.getAttribute('data-report-idx') === String(idx)
      r.classList.toggle('active', on)
      r.setAttribute('aria-selected', on ? 'true' : 'false')
    })
    panels.forEach((p) => { p.hidden = p.getAttribute('data-report-panel') !== String(idx) })
  }
  rows.forEach((r) => {
    r.addEventListener('click', (ev) => {
      const t = ev.target
      if (t && t.closest && t.closest('img, video, a, button')) return
      select(r.getAttribute('data-report-idx'))
    })
  })
})();
`

/* 返回：从功能详情「查看详情」进入时带 ?from=<功能详情路径> → 返回功能详情（一级详情）；
   否则汇聚托管（/agent/console/smoke/reports/<项目>/<flow>/…）回 /agent/console/smoke/；
   MCP 报告页（smoke-out 根）回 `./`；file:// 单文件打开无列表可回则隐藏按钮。 */
const BACK_NAV_JS = `
(function () {
  var a = document.querySelector('a.back');
  if (!a) return;
  var from = '';
  try { from = new URLSearchParams(location.search || '').get('from') || ''; } catch (e) { from = ''; }
  if (/^\\/(?!\\/)/.test(from) && from.indexOf('\\\\') < 0) {
    a.setAttribute('href', from);
    a.textContent = '← 返回功能详情';
    return;
  }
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
  --warn:#b45309; --warn-soft:rgba(180,83,9,.13);
  color-scheme: light; }
@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { --bg:#101418; --surface:#161d26;
  --surface2:#1d2632; --fg:#dce3ec; --muted:#8b98a5; --line:#2a3542; --accent:#5a8ff7; --accent-soft:rgba(90,143,247,.16);
  --good:#3dbe7b; --good-soft:rgba(61,190,123,.15); --bad:#e66a6a; --bad-soft:rgba(230,106,106,.15);
  --warn:#f59e0b; --warn-soft:rgba(245,158,11,.16);
  color-scheme: dark; } }
:root[data-theme="dark"] { --bg:#101418; --surface:#161d26; --surface2:#1d2632; --fg:#dce3ec; --muted:#8b98a5;
  --line:#2a3542; --accent:#5a8ff7; --accent-soft:rgba(90,143,247,.16); --good:#3dbe7b; --good-soft:rgba(61,190,123,.15);
  --bad:#e66a6a; --bad-soft:rgba(230,106,106,.15); --warn:#f59e0b; --warn-soft:rgba(245,158,11,.16); color-scheme: dark; }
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
a.jump { display:inline-flex; align-items:center; gap:6px; font-size:12.5px; padding:5px 12px; border-radius:8px;
  border:1px solid var(--line); background:var(--surface); color:var(--accent); text-decoration:none; cursor:pointer; }
a.jump:hover { border-color:var(--accent); }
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
.badge.warn { color:var(--warn); background:var(--warn-soft); }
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
.scenario-chips { display:flex; flex-wrap:wrap; gap:6px; margin-bottom:8px; }
.scenario-chips .chip { margin:0; }
.expected-list { padding-left:22px; }
.expected-list li { margin:6px 0; }
details.raw-check { margin-top:2px; }
details.steps-fold { margin-bottom:34px; }
details.steps-fold > summary { font-size:15px; font-weight:700; cursor:pointer; list-style:none; display:flex; align-items:center; gap:8px; margin:0 0 12px; user-select:none; }
details.steps-fold > summary::-webkit-details-marker { display:none; }
details.steps-fold > summary::before { content:'▸'; display:inline-block; width:12px; color:var(--muted); transition:transform .15s; }
details.steps-fold[open] > summary::before { transform:rotate(90deg); }
details.steps-fold > summary .note { font-size:12px; font-weight:400; color:var(--muted); }
details.steps-fold:not([open]) > summary { margin-bottom:0; }
details.raw-check summary { cursor:pointer; color:var(--muted); font-size:12px; user-select:none; }
.detail { color:var(--muted); font-size:12.5px; word-break:break-all; }
.report-desc { color:var(--muted); font-size:13px; margin:0 0 10px; max-width:1100px; }
.multi-hint { color:var(--muted); font-size:12.5px; margin:0 0 14px; }
tr.scene-row { cursor:pointer; }
tr.scene-row.active td { background:var(--accent-soft); }
tr.scene-row.active td:first-child { box-shadow:inset 3px 0 0 var(--accent); }
.report-panel[hidden] { display:none; }
.check-intro { border:1px solid var(--line); background:var(--surface); border-radius:10px; padding:12px 16px; }
.check-intro p { margin:6px 0; font-size:13px; }
.check-intro code { font-family:"JetBrains Mono",Consolas,monospace; font-size:12px; background:var(--accent-soft); padding:1px 5px; border-radius:4px; }
.expected-label { font-weight:600; }
.expected-text { margin:0 0 12px; font-size:13.5px; }
.checks-table { min-width:720px; }
.check-row.bad td { background:var(--bad-soft); }
details.fail-diag { margin-top:6px; }
details.fail-diag summary { cursor:pointer; color:var(--accent); font-size:12px; user-select:none; }
.frame-diag { margin:4px 0 8px; padding:2px 8px; border-left:2px solid var(--line); }
.net-section h2 { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
.net-section.has-violation { border-left:3px solid var(--bad); padding-left:12px; }
.net-violations { margin:6px 0 10px; padding-left:22px; color:var(--bad); font-size:13px; }
.net-checks { margin:8px 0; display:flex; flex-direction:column; gap:6px; }
.net-check { padding:6px 10px; border-radius:8px; border:1px solid var(--line); background:var(--surface); }
.net-check.bad { background:var(--bad-soft); border-color:transparent; }
.net-mocks { margin:8px 0; }
details.net-timeline { margin-top:8px; }
details.net-timeline summary { cursor:pointer; color:var(--accent); font-size:12.5px; user-select:none; margin-bottom:6px; }
table.net-table { min-width:560px; }
tr.net-row.viol td { background:var(--bad-soft); }
tr.net-order-row.viol td, tr.net-check-row.viol td { background:var(--bad-soft); }
.net-subhead { font-size:13px; margin:14px 0 8px; }
.net-chain { margin-top:4px; word-break:break-all; }
.pending { padding-left:22px; } .pending li { margin:6px 0; }
.perf-section .perf-notes { margin:0 0 12px; }
.perf-nav { padding:12px 14px; border:1px solid var(--line); border-radius:10px; background:var(--surface); margin-bottom:12px; }
.perf-nav.bad { border-color:var(--bad); }
.perf-nav-head { display:flex; align-items:center; gap:10px; flex-wrap:wrap; margin-bottom:10px; }
.perf-grid { display:flex; flex-wrap:wrap; gap:8px; }
.perf-cell { display:flex; flex-direction:column; gap:2px; min-width:96px; padding:7px 12px; border:1px solid var(--line); border-radius:8px; background:var(--surface2); }
.perf-cell .perf-k { font-size:11px; letter-spacing:.05em; color:var(--muted); text-transform:uppercase; }
.perf-cell .perf-v { font-size:14px; font-weight:600; }
.perf-cell .perf-budget { font-size:11px; color:var(--muted); }
.perf-cell.bad { border-color:var(--bad); background:var(--bad-soft); }
.perf-cell.bad .perf-v, .perf-cell.bad .perf-budget { color:var(--bad); }
details.perf-slow { margin-top:10px; }
details.perf-slow summary { cursor:pointer; color:var(--accent); font-size:12.5px; user-select:none; }
.tr-notes { margin:0 0 12px; }
.tr-row { padding:10px 14px; border:1px solid var(--line); border-radius:10px; background:var(--surface); margin-bottom:10px; }
.tr-row.bad { border-color:var(--bad); }
.tr-head { display:flex; align-items:center; gap:10px; flex-wrap:wrap; }
.tr-ms { font-size:15px; font-weight:600; }
.tr-row.bad .tr-ms { color:var(--bad); }
.tr-settle { font-size:11.5px; color:var(--muted); }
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
#lb .nav { position:fixed; top:50%; transform:translateY(-50%); z-index:51; font-size:34px; line-height:1;
  color:rgba(255,255,255,.85); background:transparent; border:none; cursor:pointer; padding:10px 16px; user-select:none; }
#lb .nav.prev { left:8px; }
#lb .nav.next { right:8px; }
#lb .nav:disabled { opacity:.25; cursor:default; }
#lb .nav:hover:not(:disabled) { color:#fff; }
#lb .counter { position:fixed; top:18px; left:18px; color:rgba(255,255,255,.85); font-size:13px;
  font-variant-numeric:tabular-nums; pointer-events:none; }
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

/**
 * lightbox 客户端脚本（V3 R5）：缩略图按所在单元格分组（最近的 [data-lb-group] 容器，缺省父元素），
 * ‹ / › 与方向键在当前单元格图片集合内切换（不跨单元格）；单图隐藏按钮与计数；首尾禁用；切图重置缩放拖拽。
 * 单场景报告与 feature 聚合报告共用这一份（导出给 featureHtml 复用，行为一致）。
 */
const LIGHTBOX_JS = `
(() => {
  const lb = document.getElementById('lb')
  const img = document.getElementById('lb-img')
  const prevBtn = lb.querySelector('.nav.prev')
  const nextBtn = lb.querySelector('.nav.next')
  const counter = lb.querySelector('.counter')
  let scale = 1, tx = 0, ty = 0, dragging = false, sx = 0, sy = 0
  let group = [], gi = 0
  const apply = () => { img.style.transform = 'translate(' + tx + 'px,' + ty + 'px) scale(' + scale + ')' }
  const reset = () => { scale = 1; tx = 0; ty = 0; apply() }
  const updateChrome = () => {
    const multi = group.length > 1
    prevBtn.style.display = multi ? '' : 'none'
    nextBtn.style.display = multi ? '' : 'none'
    counter.style.display = multi ? '' : 'none'
    prevBtn.disabled = gi <= 0
    nextBtn.disabled = gi >= group.length - 1
    counter.textContent = (gi + 1) + ' / ' + group.length
  }
  const show = (i) => { gi = i; img.src = group[i].src; img.alt = group[i].alt || ''; reset(); updateChrome() }
  const open = (el) => {
    const cell = el.closest('[data-lb-group]') || el.parentElement
    const list = cell ? Array.prototype.slice.call(cell.querySelectorAll('img.thumb')) : [el]
    group = list.includes(el) ? list : [el]
    lb.classList.add('open')
    show(Math.max(0, group.indexOf(el)))
  }
  const close = () => { lb.classList.remove('open'); img.src = '' }
  document.querySelectorAll('img.thumb').forEach((el) => el.addEventListener('click', () => open(el)))
  prevBtn.addEventListener('click', () => { if (gi > 0) show(gi - 1) })
  nextBtn.addEventListener('click', () => { if (gi < group.length - 1) show(gi + 1) })
  lb.addEventListener('click', (e) => { if (e.target !== img && !e.target.closest('button') && !e.target.closest('.counter')) close() })
  lb.querySelector('.close').addEventListener('click', close)
  document.addEventListener('keydown', (e) => {
    if (!lb.classList.contains('open')) return
    if (e.key === 'Escape') close()
    else if (e.key === 'ArrowLeft') { if (gi > 0) show(gi - 1) }
    else if (e.key === 'ArrowRight') { if (gi < group.length - 1) show(gi + 1) }
  })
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

/** lightbox 外壳 markup（V3 R5）：‹/› 切换按钮 + 当前/总数计数；单图时由脚本隐藏。 */
function lightboxMarkup(): string {
  return '<div id="lb" role="dialog" aria-label="图片放大查看">' +
    '<span class="close" title="关闭">×</span>' +
    '<button type="button" class="nav prev" aria-label="上一张">‹</button>' +
    '<button type="button" class="nav next" aria-label="下一张">›</button>' +
    '<span class="counter"></span>' +
    '<img id="lb-img" src="" alt="">' +
    '<div class="hint">滚轮缩放 · 拖拽平移 · 双击复位 · ‹/› 或方向键切图 · Esc 或点空白关闭</div></div>'
}

/**
 * 失败现场诊断可展开块（V3 R12）：snapshot 的 URL / readyState / 请求尾部 / console /
 * frames[]（每个 frame 的 URL、可见性、元素摘要、目标命中）折叠进 <details>，点开展开。
 * 纯函数：node --test 直测；无 snapshot 或无内容时返回空串。
 */
function renderFailureDiagnostics(step: StepRecord | null | undefined): string {
  const snap = step && step.snapshot
  if (!snap || typeof snap !== 'object') return ''
  const rows: string[] = []
  const meta = [
    snap.url ? 'URL: ' + snap.url : '',
    snap.readyState ? 'readyState: ' + snap.readyState : '',
  ].filter(Boolean)
  if (meta.length) rows.push('<div class="detail">' + escapeHtml(meta.join(' · ')) + '</div>')
  if (Array.isArray(snap.requestsTail) && snap.requestsTail.length) {
    const lines = snap.requestsTail.map((r: Record<string, unknown>) =>
      ((r && r.method ? r.method : 'GET') as string) + ' ' + ((r && r.url ? r.url : '') as string) + ' ' + ((r && r.status != null ? r.status : '…') as string | number))
    rows.push('<div class="detail">请求尾部：<br>' + lines.map((line: string) => escapeHtml(line)).join('<br>') + '</div>')
  }
  if (Array.isArray(snap.consoleErrors) && snap.consoleErrors.length) {
    const lines = snap.consoleErrors.map((c: ConsoleErrorEntry) => (c && c.text ? c.text : String(c)))
    rows.push('<div class="detail">console：<br>' + lines.map((line: string) => escapeHtml(line)).join('<br>') + '</div>')
  }
  if (Array.isArray(snap.frames) && snap.frames.length) {
    const frameBlocks = snap.frames.map((f: DiagnosticsFrame, i: number) => {
      const head = (f.main ? '[主 frame] ' : '') + (f.name ? f.name + ' ' : '') + (f.url || '(no url)')
      const state = [
        f.visible ? '可见' : '不可见',
        f.visibleCount != null ? f.visibleCount + ' 个可见元素' : '',
      ].filter(Boolean).join(' · ')
        + (f.targetMatched === undefined ? '' : (f.targetMatched ? ' · 目标命中' : ' · 目标未命中'))
      const summary = Array.isArray(f.visibleSummary) && f.visibleSummary.length
        ? '<div class="detail">' + f.visibleSummary.map((line: string) => escapeHtml(line)).join('<br>') + '</div>'
        : ''
      return '<div class="frame-diag"><div class="detail">' + escapeHtml((i + 1) + '. ' + head) + '</div>' +
        '<div class="detail">' + escapeHtml(state) + '</div>' + summary + '</div>'
    }).join('')
    rows.push('<div class="detail">frames（' + snap.frames.length + '）：</div>' + frameBlocks)
  }
  if (!rows.length) return ''
  return '<details class="fail-diag"><summary>失败现场诊断</summary>' + rows.join('') + '</details>'
}

/** 步骤明细行（失败步带 reason / expected / actual + 可展开失败现场诊断）。 */
function stepRow(step: StepRecord): string {
  // F5 溯源标注：use 展开产出的步骤在 detail 前带节点来源（probe 节点带配方 id；手写步骤零变化）
  const provenanceNote = step.use
    ? '<div class="detail">' + (step.useMeta && step.useMeta.probe && step.useMeta.probe.recipeId
      ? 'probe 节点 <span class="mono">' + escapeHtml(step.use) + '</span> · 配方 <span class="mono">' + escapeHtml(step.useMeta.probe.recipeId) + '</span> · 档 #' + escapeHtml(step.useSeq)
      : '节点 <span class="mono">' + escapeHtml(step.use) + '</span> · 档 #' + escapeHtml(step.useSeq)) + '</div>'
    : ''
  const cells = [
    '<td class="mono">' + escapeHtml(step.index) + '</td>',
    '<td>' + escapeHtml(step.phase || '') + '</td>',
    '<td class="mono">' + escapeHtml(step.op) + '</td>',
    '<td>' + (step.ok ? '<span class="badge good">✓</span>' : '<span class="badge bad">✕</span>') + '</td>',
    '<td class="mono">' + escapeHtml(fmtMs(step.ms)) + '</td>',
    '<td>' + provenanceNote + '<div class="detail">' + escapeHtml(step.detail || '') + '</div></td>',
  ]
  if (!step.ok && (step.reason || step.expected !== undefined || step.snapshot)) {
    cells.push('<td><div class="detail">' + escapeHtml([
      step.reason ? 'reason: ' + step.reason : '',
      step.expected !== undefined ? 'expected: ' + JSON.stringify(step.expected) : '',
      step.actual !== undefined ? 'actual: ' + JSON.stringify(step.actual) : '',
    ].filter(Boolean).join(' · ')) + '</div>' + renderFailureDiagnostics(step) + '</td>')
  } else {
    cells.push('<td></td>')
  }
  return '<tr>' + cells.join('') + '</tr>'
}

export interface ReportPanelBundle {
  report: ReportLike
  images?: Record<string, string>
  videoSrc?: string | null
}

export interface RenderRunReportOptions {
  images?: Record<string, string>
  videoSrc?: string | null
  generatedAt?: string
  pendingNotes?: string[]
  /** 同一 flow 的多份报告（多环境 / 多次运行）：场景表格一页一行，点行切换下方详情与步骤明细 */
  reports?: ReportPanelBundle[]
  /** 姊妹数据表报告相对链接（双产物互链，导出模板方案 V2）；缺省不渲染「数据表」跳转按钮 */
  tableHref?: string | null
}

/** 场景类型中文名（V3 R14 配方表）；未知类型原样显示（清单可扩展）。 */
const SCENARIO_LABELS: Record<string, string> = {
  'request-order': '请求顺序',
  'api-assert': '接口断言',
  'content': '页面内容',
  'interaction': '交互流程',
  'navigation': '路由跳转',
  'error-empty': '错误/空态',
  'condition': '权限/条件',
  'visual': '视觉截图',
  'parameterized': '参数化复用',
}

function scenarioTypesOf(report: ReportLike): string[] {
  // TS 不穿透 `report &&` 复合守卫收窄 report.scenarioTypes，这里窄断言补齐（运行时 Array.isArray 守卫不变）
  return Array.isArray(report && report.scenarioTypes) ? (report.scenarioTypes as string[]).map(String) : []
}

/** 场景类型 chips（V3 R14）：无 scenarioTypes 返回空串（旧报告零变化）。 */
function renderScenarioChips(report: ReportLike): string {
  const types = scenarioTypesOf(report)
  if (!types.length) return ''
  return '<div class="scenario-chips">' + types.map((t) =>
    '<span class="chip">' + escapeHtml(SCENARIO_LABELS[t] || t) + '</span>').join('') + '</div>'
}

/**
 * 按场景类型提炼展示要点（V3 R14）：每类最多一行，数据缺失就跳过；无 scenarioTypes 返回空串。
 * 纯函数：node --test 直测；渲染字段全部来自报告既有数据，不引入新 IO。
 */
function renderScenarioHighlights(report: ReportLike): string {
  const types = scenarioTypesOf(report)
  if (!types.length) return ''
  const steps: StepRecord[] = Array.isArray(report.steps) ? report.steps : []
  const seq = report.requestSequence && typeof report.requestSequence === 'object' ? (report.requestSequence) : null
  const countSteps = (pred: (s: StepRecord) => boolean) => steps.filter(pred).length
  const failedNetChecks = seq && Array.isArray(seq.checks)
    ? seq.checks.filter((c) => !c.ok).length : 0
  const lines: string[] = []
  for (const type of types) {
    if (type === 'request-order') {
      if (seq) lines.push('请求时序 <span class="mono">' + escapeHtml(seq.total != null ? seq.total : (seq.entries || []).length) + '</span> 条'
        + (failedNetChecks ? ' · <span class="badge bad">违规 ' + failedNetChecks + '</span>' : ''))
    } else if (type === 'api-assert') {
      if (seq) lines.push('捕获请求 <span class="mono">' + (seq.entries || []).length + '</span> 条 · mock 规则 <span class="mono">' + (seq.mocks || []).length + '</span> 条')
    } else if (type === 'content') {
      const checks = steps.filter((s) => (s.op === 'assert' || s.op === 'evaluate') && s.phase === 'steps')
      if (checks.length) {
        const okN = checks.filter((s) => s.ok !== false).length
        lines.push('内容断言 <span class="mono">' + okN + '/' + checks.length + '</span> 通过')
      }
    } else if (type === 'interaction') {
      const n = countSteps((s) => ['click', 'input', 'type', 'selectOption', 'upload', 'scroll', 'move', 'key'].includes(s.op))
      if (n) lines.push('交互步骤 <span class="mono">' + n + '</span> 个')
    } else if (type === 'navigation') {
      const n = countSteps((s) => s.op === 'goto' || s.op === 'waitGone')
      if (n) lines.push('跳转步骤 <span class="mono">' + n + '</span> 个')
    } else if (type === 'error-empty') {
      const n = seq && Array.isArray(seq.mocks) ? seq.mocks.length : countSteps((s) => s.op === 'mock')
      if (n) lines.push('mock 规则 <span class="mono">' + n + '</span> 条（造错误 / 空数据）')
    } else if (type === 'condition') {
      const n = countSteps((s) => s.phase === 'setup')
      if (n) lines.push('条件构造步骤 <span class="mono">' + n + '</span> 个（setup）')
    } else if (type === 'visual') {
      const n = Array.isArray(report.screenshots) ? report.screenshots.length : 0
      if (n) lines.push('关键截图 <span class="mono">' + n + '</span> 张（缩略图可点击放大、单元格内切换）')
    } else if (type === 'parameterized') {
      const files = seq && seq.environment && Array.isArray(seq.environment.stepLibraryFiles) ? seq.environment.stepLibraryFiles : []
      if (files.length) lines.push('步骤库 <span class="mono">' + escapeHtml(files.join('、')) + '</span>')
    }
  }
  if (!lines.length) return ''
  return lines.map((line) => '<div class="detail scenario-line">' + line + '</div>').join('')
}

/**
 * 交互性能子块（perf V2 方案 F-B，Q5 按倾向：与加载同板块子块）：CLS / INP / long tasks 格子 +
 * budget 判定（interaction.violations 红标）。interaction 为 null（离屏无渲染帧 / 采集失败）渲染
 * null 注记；旧 V1 报告无 interaction 键不渲染子块（旧产物零变化）。
 */
function renderInteractionHtml(perf: ReportPerfBlock, budget: Record<string, number> | null): string {
  const it = perf ? perf.interaction : undefined
  if (it === undefined) return ''
  if (it === null || typeof it !== 'object') {
    return '<div class="perf-nav" data-perf-interaction="0"><div class="perf-nav-head"><span>交互性能</span>' +
      '<span class="detail">未采到：离屏窗口无渲染帧（Electron 线）或页面采集失败；无真实交互时 INP 为「—」属预期</span></div></div>'
  }
  const violations: BudgetViolation[] = Array.isArray(it.violations) ? it.violations : []
  const badSet = new Set(violations.map((v) => v.metric))
  const cells: Array<[string, string, number | null, string]> = [
    ['CLS', 'cls', it.cls, ''],
    ['INP', 'inpMs', it.inpMs, 'ms'],
    ['长任务', 'longTasks', it.longTasks ?? null, '次'],
  ]
  const cellsHtml = cells.map(([label, key, value, unit]) => {
    const shown = typeof value === 'number'
      ? (unit === 'ms' ? value + ' ms' : unit === '次' ? value + ' 次' : String(value))
      : '—'
    const budgetHint = badSet.has(key) && budget && budget[key] !== undefined
      ? '<span class="perf-budget">budget ' + escapeHtml(String(budget[key])) + '</span>'
      : ''
    return '<div class="perf-cell' + (badSet.has(key) ? ' bad' : '') + '" data-perf-metric="' + escapeHtml(key) + '">' +
      '<span class="perf-k">' + escapeHtml(label) + '</span>' +
      '<span class="perf-v mono">' + escapeHtml(shown) + '</span>' + budgetHint + '</div>'
  }).join('')
  const itBudgeted = budget && (budget.cls !== undefined || budget.inpMs !== undefined)
  const verdict = violations.length
    ? '<span class="badge bad">✕ 超预算 ' + violations.length + ' 项</span>'
    : (itBudgeted ? '<span class="badge good">✓ 达标</span>' : '')
  const violationList = violations.length
    ? '<div class="net-violations">' + violations
        .map((v) => escapeHtml(v.metric + '：' + v.actual + ' > budget ' + v.budget)).join('<br>') + '</div>'
    : ''
  return '<div class="perf-nav' + (violations.length ? ' bad' : '') + '" data-perf-interaction="1">' +
    '<div class="perf-nav-head"><span>交互性能</span><span class="note">CLS 求和口径（无输入布局抖动）；INP 为事件耗时 p75 近似（需真实交互才有样本）</span>' + verdict + '</div>' +
    '<div class="perf-grid">' + cellsHtml + '</div>' + violationList + '</div>'
}

/**
 * 加载性能板块（perf 方案 F3 + V2 F-A/F-B）：每条导航一张卡片——指标格子（TTFB / FCP / DCL / LCP / load /
 * 资源数 / 体积）+ 预算判定 ✓ / ✗（超标项红标）+ 最慢资源 topN 小表 + 交互性能子块；
 * 顶部近似体积 / 假时钟 / 节流档位注记。无 perf 的旧报告不渲染（形状零变化）；纯函数 node --test 直测。
 */
function renderPerfSectionHtml(report: ReportLike): string {
  const perf = report && report.perf
  if (!perf || !Array.isArray(perf.navigations) || !perf.navigations.length) return ''
  const budget = perf.budget && typeof perf.budget === 'object' ? perf.budget : null
  const notes: string[] = []
  const throttleText = throttleTextOf(report.throttle)
  if (throttleText) notes.push('节流仿真：<span class="mono">' + escapeHtml(throttleText) + '</span>（CDP 网络层仿真，mock fulfill 响应不经网络不受影响）')
  if (perf.transferKBApprox) notes.push('体积为近似口径：跨域资源与 mock fulfill 响应不外泄 transferSize，transferKB 偏小仅供参考')
  if (perf.clockDistorted) notes.push('检测到假时钟（page.clock）：performance.now 被接管，加载指标数值失真、budget 判定仅供参考')
  const metricCells: Array<[string, keyof PerfNavigation, string]> = [
    ['TTFB', 'ttfbMs', 'ms'], ['FCP', 'fcpMs', 'ms'], ['DCL', 'dclMs', 'ms'], ['LCP', 'lcpMs', 'ms'],
    ['load', 'loadMs', 'ms'], ['资源数', 'resourceCount', ''], ['体积', 'transferKB', 'KB'],
  ]
  const navCards = perf.navigations.map((nav) => {
    const violations: BudgetViolation[] = Array.isArray(nav.violations) ? nav.violations : []
    const badSet = new Set(violations.map((v) => v.metric))
    const cells = metricCells.map(([label, key, unit]) => {
      const value = nav[key]
      const shown = typeof value === 'number'
        ? (unit === 'ms' ? value + ' ms' : unit === 'KB' ? value + ' KB' : String(value))
        : '—'
      const budgetHint = badSet.has(key) && budget && budget[key] !== undefined
        ? '<span class="perf-budget">budget ' + escapeHtml(String(budget[key])) + '</span>'
        : ''
      return '<div class="perf-cell' + (badSet.has(key) ? ' bad' : '') + '" data-perf-metric="' + escapeHtml(key) + '">' +
        '<span class="perf-k">' + escapeHtml(label) + '</span>' +
        '<span class="perf-v mono">' + escapeHtml(shown) + '</span>' + budgetHint + '</div>'
    }).join('')
    const verdict = violations.length
      ? '<span class="badge bad">✕ 超预算 ' + violations.length + ' 项</span>'
      : (budget ? '<span class="badge good">✓ 达标</span>' : '')
    const violationList = violations.length
      ? '<div class="net-violations">' + violations
          .map((v) => escapeHtml(v.metric + '：' + v.actual + ' > budget ' + v.budget)).join('<br>') + '</div>'
      : ''
    const slowest = Array.isArray(nav.slowest) && nav.slowest.length
      ? '<details class="perf-slow"><summary>最慢资源 top' + nav.slowest.length + '</summary>' +
        '<div class="tablebox"><table class="net-table"><thead><tr><th>URL</th><th>耗时</th><th>体积</th><th>类型</th></tr></thead><tbody>' +
        nav.slowest.map((r) =>
          '<tr><td class="detail mono">' + escapeHtml(r && r.url ? r.url : '') + '</td>' +
          '<td class="mono">' + escapeHtml(r && r.ms != null ? r.ms + ' ms' : '—') + '</td>' +
          '<td class="mono">' + escapeHtml(r && r.kb != null ? r.kb + ' KB' : '—') + '</td>' +
          '<td>' + escapeHtml(r && r.type ? r.type : '') + '</td></tr>').join('') +
        '</tbody></table></div></details>'
      : ''
    return '<div class="perf-nav' + (violations.length ? ' bad' : '') + '" data-perf-nav="' + escapeHtml(String(nav.stepIndex)) + '">' +
      '<div class="perf-nav-head"><span class="mono">#' + escapeHtml(String(nav.stepIndex)) + '</span>' +
      '<span class="detail mono">' + escapeHtml(nav.url || '') + '</span>' + verdict + '</div>' +
      '<div class="perf-grid">' + cells + '</div>' + violationList + slowest + '</div>'
  }).join('')
  return '<section class="perf-section" data-perf-section="1"><h2>加载性能 <span class="note">每次 goto 导航的页面级指标与预算判定（budget 超标该 goto 步判失败；交互类预算超标在收尾判定，整个 run 判失败）</span></h2>' +
    (notes.length ? '<p class="detail perf-notes">' + notes.map((n) => escapeHtml(n)).join('<br>') + '</p>' : '') +
    navCards + renderInteractionHtml(perf, budget) + '</section>'
}

/**
 * 过渡耗时板块（SPA软导航度量方案 F3）：每条 transition 一行卡片——trigger / settleMs /
 * settle 条件 / budget ✓ / ✗（超标红标 actual > budget）；假时钟失真条目带注记。
 * 无 transitions 的旧报告不渲染（形状零变化）；纯函数 node --test 直测。
 */
function renderTransitionsSectionHtml(report: ReportLike): string {
  const items = report && Array.isArray(report.transitions) ? report.transitions : []
  if (!items.length) return ''
  const rows = items.map((item) => {
    const settleParts: string[] = []
    if (item.settle && item.settle.quietMs !== undefined) settleParts.push('quietMs ' + item.settle.quietMs)
    if (item.settle && item.settle.selector) settleParts.push('selector ' + item.settle.selector)
    const settleShown = settleParts.length ? settleParts.join(' + ') : '（未声明）'
    const shown = typeof item.settleMs === 'number' ? item.settleMs + ' ms' : '—'
    const budgetText = item.violation
      ? 'budget ' + item.budget + '，actual ' + item.violation.actual + ' > budget'
      : 'budget ' + item.budget
    const budgetHint = item.budget !== undefined
      ? '<span class="tr-settle">' + escapeHtml(budgetText) + '</span>'
      : ''
    const notes: string[] = []
    if (item.clockDistorted) notes.push('假时钟失真（performance.now 被接管），耗时仅供参考、budget 未判定')
    return '<div class="tr-row' + (item.violation ? ' bad' : '') + '" data-transition-step="' + escapeHtml(String(item.stepIndex)) + '">' +
      '<div class="tr-head"><span class="mono">#' + escapeHtml(String(item.stepIndex)) + '</span>' +
      '<span class="detail mono">' + escapeHtml(item.trigger || '') + '</span>' +
      '<span class="tr-ms mono">' + escapeHtml(shown) + '</span>' +
      (item.violation ? '<span class="badge bad">✕ 超预算</span>' : (item.budget !== undefined ? '<span class="badge good">✓ 达标</span>' : '')) +
      budgetHint + '</div>' +
      '<div class="tr-settle">settle: ' + escapeHtml(settleShown) + (notes.length ? '；' + notes.map((n) => escapeHtml(n)).join('；') : '') + '</div>' +
      '</div>'
  }).join('')
  return '<section class="perf-section" data-transitions-section="1"><h2>过渡耗时 <span class="note">每次 transition（软导航 / 交互过渡）触发到落定的耗时与预算判定（budget 超标该步判失败）</span></h2>' +
    rows + '</section>'
}

/** 内容介绍截断上限（列表 / 详情页都展示完整 title，正文截断防撑版面）。 */
const DESC_MAX_LEN = 240

function clipText(text: unknown, max = DESC_MAX_LEN): string {
  const s = String(text == null ? '' : text).replace(/\s+/g, ' ').trim()
  return s.length > max ? s.slice(0, max - 1) + '…' : s
}

/** 自动摘要（无显式 description / expected 时回退）：首条 log 步骤文案 → 场景类型 + op 分布。 */
function autoDescriptionOf(report: ReportLike): string {
  if (!report || typeof report !== 'object') return ''
  const steps: StepRecord[] = Array.isArray(report.steps) ? report.steps : []
  const looksLikeMetric = (s: string): boolean => /=\{/.test(s) || /^[[{]/.test(s.trim())
  const logs = steps
    .filter((s) => s && s.op === 'log' && typeof s.detail === 'string' && s.detail.trim() && !looksLikeMetric(s.detail))
    .map((s) => clipText(s.detail))
  if (logs.length) return logs.slice(0, 2).join('；')
  const types = scenarioTypesOf(report)
  const opCount = new Map<string, number>()
  for (const s of steps) {
    if (!s || !s.op) continue
    opCount.set(String(s.op), (opCount.get(String(s.op)) || 0) + 1)
  }
  const ops = Array.from(opCount.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 4)
  const parts: string[] = []
  if (types.length) parts.push('场景：' + types.map((t) => SCENARIO_LABELS[t] || t).join(' / '))
  if (steps.length) parts.push('步骤 ' + steps.length + ' 步（' + ops.map(([op, n]) => op + '×' + n).join('、') + '）')
  return parts.join(' · ')
}

/** 报告内容介绍（列表 / 详情共用）：显式 description → expected → 自动摘要。 */
function flowDescriptionOf(report: ReportLike): string {
  if (!report || typeof report !== 'object') return ''
  if (typeof report.description === 'string' && report.description.trim()) return report.description.trim()
  if (typeof report.expected === 'string' && report.expected.trim()) return report.expected.trim()
  return autoDescriptionOf(report)
}

/** 检查功能介绍（报告详情页固定板块）：说明 expected / expectedChecks 与判定规则。 */
function renderCheckIntroHtml(): string {
  return '<section class="check-intro" data-check-intro="1">' +
    '<h2>检查功能介绍 <span class="note">目标（expected）与检查项（expectedChecks）</span></h2>' +
    '<p>flow 顶层可写 <code>expected</code>（人可读的目标 / 预期结果）和 <code>expectedChecks</code>（可自动执行的只读检查项数组：' +
    '<code>assert</code> 页面内容、<code>evaluate</code> 自定义谓词、<code>request</code> 接口检查、网络断言 <code>order</code> / <code>forbid</code> / <code>paramDep</code>）。' +
    '步骤执行完后引擎按顺序运行检查项（phase=expected），全部通过才判通过；下方「用例预期结果」表逐项给出说明与「是否通过」。</p>' +
    '<p class="detail">写 flow 时把用户给的目标落到 <code>expected</code>，并尽量拆成多条 <code>expectedChecks</code>（可带 label / message 可读结论）——见 smoke-flow skill「验收纪律 7」。</p>' +
    '</section>'
}

/** 用例预期结果表（有目标时带「是否通过」列；无检查项时给单行说明 + 整体按步骤结果判定）。 */
function renderExpectedSection(report: ReportLike, expectedSteps: StepRecord[], expectedPass: boolean | null): string {
  const expectedText = typeof report.expected === 'string' ? report.expected.trim() : ''
  const hasExpected = !!expectedText || expectedSteps.length > 0
  if (!hasExpected) return ''
  const badge = expectedSteps.length
    ? (expectedPass ? '<span class="chip good">✓ 预期结果已满足</span>' : '<span class="chip bad">✕ 预期结果未满足</span>')
    : ''
  let rows = ''
  if (expectedSteps.length) {
    rows = expectedSteps.map((s, i) => {
      const headline = (typeof s.label === 'string' && s.label) || (typeof s.message === 'string' && s.message) || ''
      const rawDetail = typeof s.detail === 'string' && s.detail ? s.detail : ''
      const op = escapeHtml(s.op || '')
      const desc = escapeHtml(headline || rawDetail || s.reason || '—')
      const passCell = s.ok
        ? '<span class="badge good">✓ 通过</span>'
        : '<span class="badge bad">✕ 未通过</span>'
      const bits = [
        s.reason ? 'reason=' + s.reason : '',
        s.expected !== undefined ? 'expected=' + JSON.stringify(s.expected) : '',
        s.actual !== undefined ? 'actual=' + JSON.stringify(s.actual) : '',
      ].filter(Boolean).join(' · ')
      const detailBits = [
        headline && rawDetail ? '<details class="raw-check"><summary>原始值</summary><div class="detail">' + escapeHtml(rawDetail) + '</div></details>' : '',
        bits ? '<div class="detail">' + escapeHtml(bits) + '</div>' : '',
      ].join('')
      return '<tr class="check-row ' + (s.ok ? 'ok' : 'bad') + '"><td class="mono">' + (i + 1) + '</td>' +
        '<td class="mono">' + op + '</td><td>' + desc + '</td><td>' + passCell + '</td>' +
        '<td>' + (detailBits || '<span class="detail">—</span>') + '</td></tr>'
    }).join('')
  } else if (expectedText) {
    const verdict = reportVerdict(report)
    const passCell = verdict === 'pass' ? '<span class="badge good">✓ 通过</span>'
      : verdict === 'fail' ? '<span class="badge bad">✕ 未通过</span>'
        : '<span class="badge">— 无法判定</span>'
    const rowCls = verdict === 'pass' ? 'ok' : (verdict === 'fail' ? 'bad' : '')
    rows = '<tr class="check-row ' + rowCls + '"><td class="mono">1</td><td class="mono">expected</td>' +
      '<td>' + escapeHtml(expectedText) + '</td><td>' + passCell + '</td>' +
      '<td><span class="detail">未提供可执行检查项（expectedChecks），是否通过按步骤执行结果判定</span></td></tr>'
  }
  return '<section class="expected-section" data-expected-result="1"><h2>用例预期结果 <span class="note">提前写入的目标与逐项检查判定（全部检查通过才算用例通过）</span></h2>' +
    (expectedText ? '<p class="expected-text"><span class="expected-label">目标：</span>' + escapeHtml(expectedText) + '</p>' : '') +
    (badge ? '<div class="chips">' + badge + '</div>' : '') +
    '<div class="tablebox"><table class="checks-table"><thead><tr><th>#</th><th>检查项</th><th>说明</th><th>是否通过</th><th>详情</th></tr></thead><tbody>' +
    rows + '</tbody></table></div>' +
    (expectedSteps.length ? '' : '<p class="detail">未提供 expectedChecks：预期结果仅作说明，判定按步骤执行结果（需要按预期结果判定时请补 assert / evaluate / request 检查）。</p>') +
    '</section>'
}

/** 节流档位可读文案（perf V2 F-A）：档位名 + 展开 CDP 参数 + CPU 倍率，meta 行与性能板块注记共用。 */
function throttleTextOf(throttle: ReportLike["throttle"]): string {
  if (!throttle || typeof throttle !== 'object') return ''
  const netParts: string[] = []
  if (typeof throttle.latency === 'number') netParts.push('延迟 ' + throttle.latency + 'ms')
  if (typeof throttle.download === 'number') netParts.push('下载 ' + throttle.download + ' B/s')
  if (typeof throttle.upload === 'number') netParts.push('上传 ' + throttle.upload + ' B/s')
  const cpuPart = typeof throttle.cpu === 'number' && throttle.cpu > 1 ? 'CPU ×' + throttle.cpu : ''
  const text = throttle.offline === true
    ? String(throttle.profile || 'offline')
    : [throttle.profile ? String(throttle.profile) : '', netParts.join(' / ')].filter(Boolean).join('：')
  return [text, cpuPart].filter(Boolean).join(' · ')
}

function renderMetaLine(report: ReportLike, generatedAt?: string): string {
  const throttleText = throttleTextOf(report.throttle)
  return '<p class="meta"><span>来源：<span class="mono">fast-smoke</span> ' + escapeHtml(report.mode || 'batch') + '</span>' +
    '<span>目标：<span class="mono">' + escapeHtml(report.target == null ? '-' : report.target) + '</span></span>' +
    ((typeof report.baseUrl === 'string' && report.baseUrl) ? '<span>URL：<span class="mono">' + escapeHtml(report.baseUrl) + '</span></span>' : '') +
    ((typeof report.envLabel === 'string' && report.envLabel) ? '<span>环境标签：<span class="mono">' + escapeHtml(report.envLabel) + '</span></span>' : '') +
    ((typeof report.authSource === 'string' && report.authSource) ? '<span>登录态：<span class="mono">' + escapeHtml(report.authSource) + '</span></span>' : '') +
    (throttleText ? '<span>节流：<span class="mono">' + escapeHtml(throttleText) + '</span></span>' : '') +
    (generatedAt ? '<span>生成：' + escapeHtml(String(generatedAt).replace('T', ' ').slice(0, 16)) + '</span>' : '') +
    '</p>'
}

function renderChipsLine(report: ReportLike, steps: StepRecord[], failedStep: number | null | undefined): string {
  const chips = [
    '<span class="chip">场景 <span class="mono">' + escapeHtml(report.flow || '') + '</span></span>',
    '<span class="chip">步骤 <span class="mono">' + steps.length + '</span></span>',
    '<span class="chip">耗时 <span class="mono">' + escapeHtml(fmtMs(report.durationMs)) + '</span></span>',
    '<span class="chip">模式 <span class="mono">' + escapeHtml(report.mode || 'batch') + '</span></span>',
  ]
  if (typeof report.envLabel === 'string' && report.envLabel) chips.push('<span class="chip">环境 <span class="mono">' + escapeHtml(report.envLabel) + '</span></span>')
  if (failedStep !== null) chips.push('<span class="chip bad">失败步 <span class="mono">#' + escapeHtml(failedStep) + '</span></span>')
  return '<div class="chips">' + chips.join('') + '</div>'
}

/**
 * 数据档汇总（场景探测方案 F5）：report.steps 里带 use 溯源的记录按「节点 × 数据档」归组——
 * 组头 <节点名> · 过 X/N 档，组内每档一行（档号 / 参数值摘要 / ✓✗，失败档带失败原因）。
 * 判定语义零变化（一档挂即 flow fail）；无 use 记录的 flow 返回空串（渲染零变化）。
 * 纯函数：node --test 直测。
 */
function renderUseDataSetSummary(steps: StepRecord[]): string {
  const groups = new Map<string, StepRecord[]>()
  for (const step of steps || []) {
    if (!step || !step.use) continue
    if (!groups.has(step.use)) groups.set(step.use, [])
    groups.get(step.use)!.push(step)
  }
  if (!groups.size) return ''
  const paramsSummary = (params: Record<string, unknown> | undefined): string => {
    if (!params || typeof params !== 'object') return ''
    return Object.keys(params).map((key) => {
      const value = String(params[key] == null ? '' : params[key])
      return key + '=' + (value.length > 24 ? value.slice(0, 24) + '…' : value)
    }).join('，')
  }
  const sections: string[] = []
  for (const [use, records] of groups) {
    const passed = records.filter((r) => r.ok === true).length
    const rows = records.map((r) => {
      const failCell = r.ok === true
        ? '<span class="badge good">✓</span>'
        : '<span class="badge bad">✕</span>' + (r.reason ? '<div class="detail">' + escapeHtml(r.reason) + '</div>' : '')
      const probeNote = r.useMeta && r.useMeta.probe && r.useMeta.probe.recipeId
        ? ' · 配方 <span class="mono">' + escapeHtml(r.useMeta.probe.recipeId) + '</span>'
        : ''
      return '<tr><td class="mono">档 #' + escapeHtml(r.useSeq) + '</td><td>' + probeNote +
        '<span class="detail">' + escapeHtml(paramsSummary(r.useParams)) + '</span></td><td>' + failCell + '</td></tr>'
    }).join('')
    const head = '节点 <span class="mono">' + escapeHtml(use) + '</span>' +
      (records[0] && records[0].useMeta && records[0].useMeta.probe && records[0].useMeta.probe.recipeId
        ? '（配方 <span class="mono">' + escapeHtml(records[0].useMeta.probe.recipeId) + '</span>）'
        : '') +
      ' · 过 <span class="mono">' + passed + '/' + records.length + '</span> 档'
    sections.push('<div class="use-dataset-group" data-use="' + escapeHtml(use) + '"><div class="detail">' + head + '</div>' +
      '<div class="tablebox"><table><thead><tr><th>档</th><th>参数</th><th>结果</th></tr></thead><tbody>' + rows + '</tbody></table></div></div>')
  }
  return '<section data-dataset-summary="1"><h2>数据档汇总 <span class="note">模板 × 多数据的逐档跑面；判定语义与步骤明细一致</span></h2>' + sections.join('') + '</section>'
}

/**
 * 渲染运行报告 HTML。
 * opts: { images?: Record<relPath, dataUri>, videoSrc?: string, generatedAt?: string, pendingNotes?: string[],
 *         reports?: [{ report, images?, videoSrc? }] }
 * report.screenshots 里的 rel 路径作为 images 的键；没有对应 data URI 的图跳过。
 * reports 多份时：场景表格每份报告一行，点击行切换下方步骤明细 / 检查项 / 网络断言面板（纯静态页内切换）。
 */
export interface ReportDetailBodyOptions {
  generatedAt?: string
  pendingNotes?: string[]
}

/**
 * 单份报告的详情面板内容（meta / chips / 介绍 / 判定 / 检查项 / 网络断言 / 环境清单 / 步骤明细 / 待确定点）。
 * 单场景详情页、同 flow 多报告页与功能级报告页共用（外层包裹由调用方决定，含 hidden / data-* 属性）。
 */
function renderReportDetailBody(report: ReportLike, opts: ReportDetailBodyOptions = {}): string {
  const r = report || {}
  const steps: StepRecord[] = Array.isArray(r.steps) ? r.steps : []
  const expectedSteps = steps.filter((s) => s && s.phase === 'expected')
  const expectedPass = expectedSteps.length ? expectedSteps.every((s) => s.ok === true) : null
  const failedStep = r.failedStep === undefined || r.failedStep === null ? null : r.failedStep
  const stepsTable = steps.length
    ? renderUseDataSetSummary(steps) +
      '<div class="tablebox steps-table"><table><thead><tr><th>#</th><th>phase</th><th>op</th><th>结果</th><th>耗时</th><th>detail</th><th>失败原因</th></tr></thead><tbody>' +
      steps.map(stepRow).join('') + '</tbody></table></div>'
    : ''
  const envSection = r.env && Array.isArray(r.envChecks) && r.envChecks.length
    ? '<section><h2>环境预检清单 <span class="note">任一项未通过即未启动流程</span></h2><div class="tablebox"><table>' +
      '<thead><tr><th>检查项</th><th>结果</th><th>提示</th></tr></thead><tbody>' +
      r.envChecks.map((c) => '<tr><td>' + escapeHtml(c.check) + '</td><td>' +
        (c.ok ? '<span class="badge good">✓</span>' : '<span class="badge bad">✕</span>') + '</td><td><div class="detail">' +
        escapeHtml(c.hint || '') + '</div></td></tr>').join('') +
      '</tbody></table></div></section>'
    : ''
  // 网络断言独立板块（V3 R3/R13）：请求时序 / mock 摘要 / 违规高亮 / 可展开时间轴；无 requestSequence 不渲染
  const networkSection = r.requestSequence
    ? renderNetworkSectionHtml(r.requestSequence, { targetUrl: r.baseUrl || null, envLabel: r.envLabel || null })
    : ''
  // 加载性能板块（perf 方案 F3）：带 perf 的报告才渲染
  const perfSection = renderPerfSectionHtml(r)
  // 过渡耗时板块（SPA软导航度量方案 F3）：带 transition 的报告才渲染
  const transitionsSection = renderTransitionsSectionHtml(r)
  const pendingNotes = Array.isArray(opts.pendingNotes) ? opts.pendingNotes : []
  const pendingList = pendingNotes.length
    ? pendingNotes.map((n) => '<li>' + escapeHtml(n) + '</li>').join('')
    : '<li>（本次未填写）</li>'
  const intro = r.env
    ? '本次运行被环境预检拦下（流程一步未执行）：按下表补齐环境后重跑即可，不代表用例失败。'
    : (r.pass
      ? '本次运行全部步骤已执行完成。步骤明细见下表，最终效果图可点击放大。'
      : '本次运行存在失败步（详见步骤明细表与失败原因列），终态截图保留现场。')
  const hasExpected = (typeof r.expected === 'string' && r.expected.trim()) || expectedSteps.length > 0
  const checkStatus = hasExpected
    ? '本报告已提供目标与检查项（检查项 ' + expectedSteps.length + ' 项，是否通过见下表）。'
    : '本报告未提供目标（expected）与检查项（expectedChecks）：仅按步骤执行结果判定；需要按预期判定时在 flow 顶层补写（见上方检查功能介绍）。'
  return renderMetaLine(r, opts.generatedAt) +
    renderChipsLine(r, steps, failedStep) +
    '<section><h2>介绍</h2><p>' + intro + '</p></section>' +
    verdictBanner(r) +
    '<p class="detail check-status" data-check-status="' + (hasExpected ? 'provided' : 'none') + '">' + escapeHtml(checkStatus) + '</p>' +
    renderExpectedSection(r, expectedSteps, expectedPass) +
    networkSection +
    perfSection +
    transitionsSection +
    envSection +
    (stepsTable
      ? '<details class="steps-fold" open><summary><span class="fold-title">步骤明细</span>' +
        '<span class="note">' + steps.length + ' 步 · 点击收起 / 展开</span></summary>' + stepsTable + '</details>'
      : '') +
    '<section><h2>待确定点</h2><ul class="pending">' + pendingList + '</ul></section>'
}

function renderRunReportHtml(report: ReportLike, opts: RenderRunReportOptions = {}): string {
  const rawBundles: ReportPanelBundle[] = Array.isArray(opts.reports) && opts.reports.length
    ? opts.reports.filter((b) => b && b.report)
    : [{ report, images: opts.images || {}, videoSrc: opts.videoSrc === undefined ? null : opts.videoSrc }]
  const bundles: ReportPanelBundle[] = rawBundles.length
    ? rawBundles
    : [{ report: report || {}, images: opts.images || {}, videoSrc: null }]
  let selectedIdx = bundles.findIndex((b) => b.report === report)
  if (selectedIdx < 0) {
    selectedIdx = bundles.findIndex((b) => {
      const br = b.report || {}
      const cr = report || {}
      return (br.reportName || null) === (cr.reportName || null) &&
        (br.envLabel || null) === (cr.envLabel || null) &&
        (br.flow || '') === (cr.flow || '')
    })
  }
  if (selectedIdx < 0) selectedIdx = 0
  const primary = bundles[selectedIdx].report || {}
  const reportTitle = (typeof primary.reportName === 'string' && primary.reportName) || primary.flow || 'smoke'
  const pageTitle = bundles.length > 1 ? ((primary.flow || reportTitle) + ' 冒烟报告') : (reportTitle + ' 冒烟报告')
  const reportDescription = flowDescriptionOf(primary)

  const sceneRows: string[] = []
  const panels: string[] = []
  for (let i = 0; i < bundles.length; i += 1) {
    const bundle = bundles[i]
    const r = bundle.report || {}
    const images = bundle.images && typeof bundle.images === 'object' ? bundle.images : {}
    const shots: Array<{ rel: string; uri: string | null }> = (Array.isArray(r.screenshots) ? r.screenshots : [])
      .filter((rel: string) => safeImageDataUri(images[rel]))
      .map((rel: string) => ({ rel, uri: safeImageDataUri(images[rel]) }))
    const steps: StepRecord[] = Array.isArray(r.steps) ? r.steps : []
    const failedStep = r.failedStep === undefined || r.failedStep === null ? null : r.failedStep
    const active = i === selectedIdx

    // 场景表格行（单场景 = 本次 flow 运行）；判定只在「是否通过」列与 verdict 标记里出现，场景详情不复述「通过」
    const netChain = r.requestSequence ? netChainSummary(r.requestSequence, 5) : ''
    const netChainHtml = netChain ? '<div class="detail mono net-chain">请求时序：' + escapeHtml(netChain) + '</div>' : ''
    const detailLines = [
      '<span class="mono">' + steps.length + ' 步 · ' + escapeHtml(fmtMs(r.durationMs)) + '</span>',
      (!r.env && r.pass) ? '无失败步' : '',
      failedStep !== null ? '失败于 <span class="mono">#' + escapeHtml(failedStep) + '</span>' : '',
      r.env ? '环境预检未执行（流程未执行）' : '',
    ].filter(Boolean).join('<br>') + netChainHtml
    const detailCell = renderScenarioChips(r) + detailLines + renderScenarioHighlights(r)
    const shotCell = shots.length
      ? '<div class="shots" data-lb-group="scene">' + shots.map((s) => '<img class="thumb" src="' + s.uri + '" alt="' + escapeHtml(s.rel) + '">').join('') + '</div>'
      : '<span class="detail">无截图</span>'
    const videoCell = bundle.videoSrc
      ? '<video controls src="' + escapeHtml(bundle.videoSrc) + '"></video>'
      : '<span class="detail">未录制</span>'
    const scenarioName = (typeof r.reportName === 'string' && r.reportName && r.reportName !== r.flow)
      ? r.reportName
      : (r.flow || '')
    sceneRows.push('<tr class="scene-row' + (active ? ' active' : '') + '" data-report-idx="' + i + '" aria-selected="' + (active ? 'true' : 'false') + '" title="点击查看该报告详情">' +
      '<td class="mono" data-label="场景名称">' + escapeHtml(scenarioName) + '</td>' +
      '<td data-label="是否通过">' + resultBadge(r) + '</td>' +
      '<td data-label="场景详情">' + detailCell + '</td>' +
      '<td data-label="冒烟最后效果图片">' + shotCell + '</td>' +
      '<td data-label="冒烟过程视频">' + videoCell + '</td></tr>')

    panels.push('<div class="report-panel" data-report-panel="' + i + '"' + (active ? '' : ' hidden') + '>' +
      renderReportDetailBody(r, { generatedAt: opts.generatedAt, pendingNotes: r === report ? opts.pendingNotes : [] }) +
      '</div>')
  }

  const sceneTable = '<div class="tablebox scene-table"><table>' +
    '<thead><tr><th>场景名称</th><th>是否通过</th><th>场景详情</th><th>冒烟最后效果图片</th><th>冒烟过程视频</th></tr></thead>' +
    '<tbody>' + sceneRows.join('') + '</tbody></table></div>'

  return [
    '<!DOCTYPE html>',
    '<html lang="zh-CN"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">',
    '<title>' + escapeHtml(pageTitle) + '</title>',
    '<script>' + THEME_JS + '</script>',
    '<style>' + STYLE + '</style></head><body><div class="wrap">',
    '<div class="topbar"><a class="back" href="../../../">← 返回列表</a>'
      + (opts.tableHref ? '<a class="jump" href="' + escapeHtml(opts.tableHref) + '">▦ 数据表</a>' : '') + '</div>',
    '<h1>' + escapeHtml(pageTitle) + '</h1>',
    reportDescription ? '<p class="report-desc" data-report-desc="1">' + escapeHtml(reportDescription) + '</p>' : '',
    bundles.length > 1 ? '<p class="multi-hint">同一 flow 共 ' + bundles.length + ' 份报告：点击下方场景表格行切换对应的步骤明细与检查项。</p>' : '',
    renderCheckIntroHtml(),
    '<section><h2>冒烟场景表格 <span class="note">点缩略图放大：滚轮缩放 / 拖拽平移 / 双击复位 / Esc 关闭</span></h2>' + sceneTable + '</section>',
    panels.join('\n'),
    '<p class="detail">本文件由 fast-smoke --report 自动生成（派生件：重渲染会覆盖人工改动）；源报告 <span class="mono">' +
      escapeHtml(primary.reportName || primary.flow || '') + '.json</span>（输出目录内）。</p>',
    '</div>',
    lightboxMarkup(),
    '<script>' + BACK_NAV_JS + LIGHTBOX_JS + SCENE_SWITCH_JS + '</script>',
    '</body></html>',
  ].filter(Boolean).join('\n')
}

/** 详情面板样式子集（功能级报告页复用 renderReportDetailBody 时追加到自身 STYLE）。 */
const REPORT_DETAIL_STYLE = `
.meta { color:var(--muted); font-size:13px; margin:0 0 14px; display:flex; flex-wrap:wrap; gap:8px 18px; }
.chips { display:flex; flex-wrap:wrap; gap:8px; margin-bottom:26px; }
.chip { font-size:12px; font-weight:600; padding:3px 11px; border-radius:999px; background:var(--surface); border:1px solid var(--line); }
.chip.good { color:var(--good); background:var(--good-soft); border-color:transparent; }
.chip.bad { color:var(--bad); background:var(--bad-soft); border-color:transparent; }
.badge { display:inline-block; font-size:12px; font-weight:600; padding:1px 9px; border-radius:999px; }
.badge.good { color:var(--good); background:var(--good-soft); }
.badge.bad { color:var(--bad); background:var(--bad-soft); }
.badge.warn { color:var(--warn); background:var(--warn-soft); }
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
.check-intro { border:1px solid var(--line); background:var(--surface); border-radius:10px; padding:12px 16px; }
.check-intro p { margin:6px 0; font-size:13px; }
.check-intro code { font-family:"JetBrains Mono",Consolas,monospace; font-size:12px; background:var(--accent-soft); padding:1px 5px; border-radius:4px; }
.expected-label { font-weight:600; }
.expected-text { margin:0 0 12px; font-size:13.5px; }
.checks-table { min-width:720px; }
.check-row.bad td { background:var(--bad-soft); }
details.raw-check { margin-top:2px; }
details.steps-fold { margin-bottom:34px; }
details.steps-fold > summary { font-size:15px; font-weight:700; cursor:pointer; list-style:none; display:flex; align-items:center; gap:8px; margin:0 0 12px; user-select:none; }
details.steps-fold > summary::-webkit-details-marker { display:none; }
details.steps-fold > summary::before { content:'▸'; display:inline-block; width:12px; color:var(--muted); transition:transform .15s; }
details.steps-fold[open] > summary::before { transform:rotate(90deg); }
details.steps-fold > summary .note { font-size:12px; font-weight:400; color:var(--muted); }
details.steps-fold:not([open]) > summary { margin-bottom:0; }
details.raw-check summary { cursor:pointer; color:var(--muted); font-size:12px; user-select:none; }
details.fail-diag { margin-top:6px; }
details.fail-diag summary { cursor:pointer; color:var(--accent); font-size:12px; user-select:none; }
.frame-diag { margin:4px 0 8px; padding:2px 8px; border-left:2px solid var(--line); }
.net-section h2 { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
.net-section.has-violation { border-left:3px solid var(--bad); padding-left:12px; }
.net-violations { margin:6px 0 10px; padding-left:22px; color:var(--bad); font-size:13px; }
.net-mocks { margin:8px 0; }
details.net-timeline { margin-top:8px; }
details.net-timeline summary { cursor:pointer; color:var(--accent); font-size:12.5px; user-select:none; margin-bottom:6px; }
table.net-table { min-width:560px; }
tr.net-row.viol td { background:var(--bad-soft); }
tr.net-order-row.viol td, tr.net-check-row.viol td { background:var(--bad-soft); }
.net-subhead { font-size:13px; margin:14px 0 8px; }
.net-chain { margin-top:4px; word-break:break-all; }
.pending { padding-left:22px; } .pending li { margin:6px 0; }
.steps-table { min-width:680px; }
.perf-section .perf-notes { margin:0 0 12px; }
.perf-nav { padding:12px 14px; border:1px solid var(--line); border-radius:10px; background:var(--surface); margin-bottom:12px; }
.perf-nav.bad { border-color:var(--bad); }
.perf-nav-head { display:flex; align-items:center; gap:10px; flex-wrap:wrap; margin-bottom:10px; }
.perf-grid { display:flex; flex-wrap:wrap; gap:8px; }
.perf-cell { display:flex; flex-direction:column; gap:2px; min-width:96px; padding:7px 12px; border:1px solid var(--line); border-radius:8px; background:var(--surface2); }
.perf-cell .perf-k { font-size:11px; letter-spacing:.05em; color:var(--muted); text-transform:uppercase; }
.perf-cell .perf-v { font-size:14px; font-weight:600; }
.perf-cell .perf-budget { font-size:11px; color:var(--muted); }
.perf-cell.bad { border-color:var(--bad); background:var(--bad-soft); }
.perf-cell.bad .perf-v, .perf-cell.bad .perf-budget { color:var(--bad); }
details.perf-slow { margin-top:10px; }
details.perf-slow summary { cursor:pointer; color:var(--accent); font-size:12.5px; user-select:none; }
.tr-notes { margin:0 0 12px; }
.tr-row { padding:10px 14px; border:1px solid var(--line); border-radius:10px; background:var(--surface); margin-bottom:10px; }
.tr-row.bad { border-color:var(--bad); }
.tr-head { display:flex; align-items:center; gap:10px; flex-wrap:wrap; }
.tr-ms { font-size:15px; font-weight:600; }
.tr-row.bad .tr-ms { color:var(--bad); }
.tr-settle { font-size:11.5px; color:var(--muted); }
`

export {
  escapeHtml,
  safeImageDataUri,
  fmtMs,
  resultBadge,
  reportVerdict,
  renderFailureDiagnostics,
  renderRunReportHtml,
  renderReportDetailBody,
  renderScenarioChips,
  renderScenarioHighlights,
  renderUseDataSetSummary,
  autoDescriptionOf,
  flowDescriptionOf,
  renderCheckIntroHtml,
  renderExpectedSection,
  lightboxMarkup,
  REPORT_DETAIL_STYLE,
  LIGHTBOX_JS,
  BACK_NAV_JS,
  SCENE_SWITCH_JS,
  THEME_JS,
}
