/**
 * 功能级冒烟报告渲染纯函数（P6，方案「实现记录（P6）」）。2026-12-21 BC4 迁 TS（行为零变化）。
 * 功能清单 + 各功能点运行报告 → 「A功能冒烟」五板块自包含 HTML：
 * ①冒烟的整体效果 ②冒烟验收表格（功能点 | 介绍 | 最终截图 | 流程视频 | 查看详情）
 * ③待确定项 ④冒烟遇到的问题 ⑤修复情况。
 * 「查看详情」链接到单场景报告（P5b <flow>/<flow>.report.html，由 bin/feature.cjs 补产）。
 * 纯函数：不读盘不写盘；报告内字符串一律 escapeHtml，图片只认 png data URI。
 */

import { escapeHtml, safeImageDataUri, fmtMs, resultBadge, BACK_NAV_JS, THEME_JS, lightboxMarkup, LIGHTBOX_JS, renderScenarioChips, renderScenarioHighlights, renderReportDetailBody, renderCheckIntroHtml, REPORT_DETAIL_STYLE } from './reportHtml.cjs'
import { netChainSummary } from '../netassert/reportSection.cjs'

import type { ReportLike, ReportPanelBundle } from './reportHtml.cjs'

interface FeatureDescription { name?: string; description?: string; issues?: string[]; pending?: string[]; fixes?: string[] }
export interface FeatureEntry extends ReportPanelBundle {
  file: string
  title?: string
  desc?: string
  shotRel?: string | null
  detailHref?: string | null
  fix?: string | string[]
  pending?: string | string[]
}

/** 从单场景报告提取「冒烟遇到的问题」条目（纯函数，供板块④）。 */
function extractProblems(report: ReportLike): string[] {
  const items: string[] = []
  const flow = report.flow || ''
  if (report.env) {
    const failed = (report.envChecks || []).filter((c) => !c.ok).map((c) => c.check)
    items.push(`[${flow}] 环境挡板，流程未执行${failed.length ? '：' + failed.join('；') : ''}`)
  }
  if (report.failedStep !== undefined && report.failedStep !== null && !report.env) {
    const step = (report.steps || []).find((s) => s.index === report.failedStep)
    const bits = [`[${flow}] 失败于 #${report.failedStep}（${step ? step.op : '?'}）`]
    if (step && step.reason) bits.push('reason=' + step.reason)
    if (step && step.expected !== undefined) bits.push('expected=' + JSON.stringify(step.expected))
    if (step && step.actual !== undefined) bits.push('actual=' + JSON.stringify(step.actual))
    items.push(bits.join('，'))
  }
  for (const s of report.steps || []) {
    if (s.ok === false && s.index !== report.failedStep) {
      items.push(`[${flow}] 步骤 #${s.index}（${s.op}）也失败${s.reason ? '：' + s.reason : ''}`)
    }
  }
  for (const s of report.stalled || []) {
    items.push(`[${flow}] 步骤 #${s.index} 出现 stalled（无进展超时，batch 不打断，已记报告）`)
  }
  for (const e of report.consoleErrors || []) {
    items.push(`[${flow}] console 报错：${String(e.text || e).slice(0, 160)}`)
  }
  return items
}

const FEATURE_STYLE = `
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
h1 { font-size:22px; letter-spacing:-.01em; margin:0 0 6px; }
.feature-desc { color:var(--fg); font-size:14px; margin:0 0 12px; }
h2 { font-size:15px; margin:0 0 12px; }
h2 .note { font-size:12px; font-weight:400; color:var(--muted); margin-left:8px; }
.meta { color:var(--muted); font-size:13px; margin:0 0 14px; }
.chips { display:flex; flex-wrap:wrap; gap:8px; margin-bottom:26px; }
.chip { font-size:12px; font-weight:600; padding:3px 11px; border-radius:999px; background:var(--surface); border:1px solid var(--line); }
.chip.good { color:var(--good); background:var(--good-soft); border-color:transparent; }
.chip.bad { color:var(--bad); background:var(--bad-soft); border-color:transparent; }
.badge { display:inline-block; font-size:12px; font-weight:600; padding:1px 9px; border-radius:999px; }
.badge.good { color:var(--good); background:var(--good-soft); }
.badge.bad { color:var(--bad); background:var(--bad-soft); }
.badge.warn { color:var(--warn); background:var(--warn-soft); }
section { margin-bottom:34px; }
.tablebox { overflow-x:auto; border:1px solid var(--line); border-radius:10px; background:var(--surface); margin-bottom:22px; }
table { border-collapse:collapse; width:100%; min-width:820px; }
th,td { padding:10px 14px; font-size:13px; text-align:left; vertical-align:top; border-bottom:1px solid var(--line); }
th { font-size:11px; text-transform:uppercase; letter-spacing:.06em; color:var(--muted); white-space:nowrap; }
tr:last-child td { border-bottom:none; }
tbody tr:hover td { background:var(--accent-soft); }
tr.point-row { cursor:pointer; }
tr.point-row.active td { background:var(--accent-soft); }
tr.point-row.active td:first-child { box-shadow:inset 3px 0 0 var(--accent); }
.point-panel[hidden] { display:none; }
.problem-list { margin:0; padding-left:18px; color:var(--bad); font-size:12.5px; }
.problem-list li { margin:2px 0; }
.fix-list { margin:0; padding-left:18px; font-size:12.5px; }
.fix-list li { margin:2px 0; }
.flow-desc { margin-top:2px; }
.note-list { margin:0; padding-left:18px; font-size:12.5px; }
.note-list li { margin:2px 0; }
tr.feature-note-row td { background:var(--surface); }
.table-tools { display:flex; align-items:center; gap:10px; flex-wrap:wrap; margin:0 0 10px; }
.tool-input { font:inherit; font-size:13px; padding:5px 10px; border-radius:8px; border:1px solid var(--line); background:var(--surface); color:var(--fg); width:240px; max-width:100%; }
.tool-btn { font:inherit; font-size:12.5px; padding:5px 10px; border-radius:8px; border:1px solid var(--line); background:var(--surface); color:var(--fg); cursor:pointer; }
.col-filter { position:relative; }
.col-menu { position:absolute; top:calc(100% + 6px); left:0; z-index:20; background:var(--surface); border:1px solid var(--line); border-radius:8px; padding:8px 10px; display:flex; flex-direction:column; gap:4px; min-width:150px; box-shadow:0 6px 18px rgba(0,0,0,.12); }
.col-menu[hidden] { display:none; }
.col-item { font-size:12.5px; display:flex; align-items:center; gap:6px; cursor:pointer; white-space:nowrap; }
.tool-info { color:var(--muted); font-size:12px; }
.point-details { margin-top:6px; }
.verdict { display:flex; align-items:center; gap:10px; padding:12px 16px; margin:0 0 22px; border-radius:10px; border:1px solid var(--line); background:var(--surface); font-weight:700; }
td img.thumb { width:100%; max-width:320px; border-radius:6px; border:1px solid var(--line); cursor:zoom-in; transition:filter .15s; }
td img.thumb:hover { filter:brightness(1.12); }
video { width:100%; max-width:320px; border-radius:6px; border:1px solid var(--line); }
.vrow { display:flex; gap:6px; margin-top:4px; }
.vrow button { font-size:11px; padding:1px 9px; border-radius:999px; border:1px solid var(--line); background:var(--surface); color:var(--muted); cursor:pointer; }
.vrow button.on { color:var(--accent); border-color:var(--accent); font-weight:600; }
a.more { color:var(--accent); font-weight:600; text-decoration:none; }
a.more:hover { text-decoration:underline; }
.scenario-chips { display:flex; flex-wrap:wrap; gap:6px; margin:0 0 8px; }
.scenario-chips .chip { margin:0; }
.scenario-line { margin-top:2px; }
.detail { color:var(--muted); font-size:12.5px; word-break:break-all; }
ul.plain { padding-left:22px; } ul.plain li { margin:6px 0; }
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
  .tablebox table { min-width:720px; }
}
`

// 灯箱脚本与单场景报告同一份（V3 R5：reportHtml 单源导出，含单元格内 ‹/› 切换）

/** 验收表格行（一个功能点一行；点击行切换下方该功能点的步骤明细 / 检查项面板）。 */
function pointRow(entry: FeatureEntry, idx = 0): string {
  const report = entry.report || {}
  const uri = safeImageDataUri((entry.images || {})[entry.shotRel || ''])
  const shotCell = uri
    ? '<div data-lb-group="point"><img class="thumb" src="' + uri + '" alt="' + escapeHtml(entry.shotRel || '') + '"></div>'
    : '<span class="detail">无截图</span>'
  const videoCell = entry.videoSrc
    ? '<video controls src="' + escapeHtml(entry.videoSrc) + '"></video>'
    : '<span class="detail">未录制</span>'
  const moreCell = entry.detailHref
    ? '<a class="more" href="' + escapeHtml(entry.detailHref) + '">查看详情 →</a>'
    : '<span class="detail">详情未生成</span>'
  const flowDesc = typeof report.description === 'string' ? report.description.trim() : ''
  const desc = (entry.desc ? '<div>' + escapeHtml(entry.desc) + '</div>' : '') +
    (flowDesc && flowDesc !== entry.desc ? '<div class="detail flow-desc">流程说明：' + escapeHtml(flowDesc) + '</div>' : '')
  // 网络断言跟随各自功能点场景行展示（V3 R3/R13：不在聚合报告顶部堆全局表）
  const netChain = report.requestSequence ? netChainSummary(report.requestSequence, 5) : ''
  const netChainHtml = netChain ? '<div class="detail mono net-chain">请求时序：' + escapeHtml(netChain) + '</div>' : ''
  // V3 R14：场景类型 chips + 展示要点跟随功能点行（旧报告无 scenarioTypes → 不渲染）
  const scenarioHtml = renderScenarioChips(report) + renderScenarioHighlights(report)
  // F5 数据档计数（use 溯源记录过 X/N 档；无 use 记录不渲染）
  const useSteps = (report.steps || []).filter((s) => s && s.use)
  const datasetHtml = useSteps.length
    ? '<div class="detail">数据档 <span class="mono">' + useSteps.filter((s) => s.ok === true).length + '/' + useSteps.length + '</span> 过</div>'
    : ''
  const stat = resultBadge(report) + ' <span class="mono">' + (report.steps || []).length + ' 步 · ' + escapeHtml(fmtMs(report.durationMs)) + '</span>' + netChainHtml + scenarioHtml + datasetHtml
  const problems = extractProblems(report)
  const problemCell = problems.length
    ? '<ul class="problem-list">' + problems.map((p) => '<li>' + escapeHtml(String(p).replace(/^\[[^\]]+\]\s*/, '')) + '</li>').join('') + '</ul>'
    : '<span class="detail">无</span>'
  const fixText = Array.isArray(entry.fix) ? entry.fix.filter(Boolean).join('；') : (entry.fix ? String(entry.fix) : '')
  const fixCell = fixText ? escapeHtml(fixText) : '<span class="detail">—</span>'
  const pendingText = Array.isArray(entry.pending) ? entry.pending.filter(Boolean).join('；') : (entry.pending ? String(entry.pending) : '')
  const pendingCell = pendingText ? escapeHtml(pendingText) : '<span class="detail">—</span>'
  // V6 目标列：expected（人可读目标 / 预期结果）+ expectedChecks 结果摘要（引擎把检查项作为 phase=expected 步追加，
  // 全部通过才判通过）；两者都没有时给「—」占位（老 flow 未声明 expected 不硬造内容）
  const expectedText = typeof report.expected === 'string' ? report.expected.trim() : ''
  const expectedSteps = (report.steps || []).filter((s) => s && s.phase === 'expected')
  const checksOk = expectedSteps.filter((s) => s && s.ok === true).length
  const checksHtml = expectedSteps.length
    ? '<div class="detail">' + (checksOk === expectedSteps.length ? '✓' : '✕') + ' 检查 <span class="mono">' + checksOk + '/' + expectedSteps.length + '</span></div>'
    : ''
  const goalCell = (expectedText || checksHtml)
    ? escapeHtml(expectedText) + checksHtml
    : '<span class="detail">—</span>'
  // 搜索匹配表格可见内容：功能点名称 / flow 名 / 介绍 / 流程说明 / 预期结果（均已显示在表格里）
  const searchText = [entry.title, entry.file, entry.desc, flowDesc, expectedText].filter(Boolean).join(' ').toLowerCase()
  return '<tr class="point-row' + (idx === 0 ? ' active' : '') + '" data-point-idx="' + idx + '" data-search="' + escapeHtml(searchText) + '" aria-selected="' + (idx === 0 ? 'true' : 'false') + '" title="点击查看该功能点的步骤明细"><td><strong>' + escapeHtml(entry.title || entry.file) + '</strong><br><span class="detail mono">' +
    escapeHtml(entry.file) + '</span></td><td>' + desc + stat + '</td><td data-label="预期结果">' + goalCell + '</td><td data-label="冒烟问题">' + problemCell + '</td><td data-label="修复情况">' + fixCell + '</td><td data-label="待确定项">' + pendingCell + '</td><td>' + shotCell + '</td><td>' +
    videoCell + '</td><td>' + moreCell + '</td></tr>'
}

/** 功能点行切换（点击验收表格行切换下方对应功能点的详情面板）。 */
const POINT_SWITCH_JS = `
;(() => {
  const rows = Array.prototype.slice.call(document.querySelectorAll('tr.point-row[data-point-idx]'))
  const panels = Array.prototype.slice.call(document.querySelectorAll('[data-point-panel]'))
  if (rows.length < 2 || !panels.length) return
  const select = (idx) => {
    rows.forEach((r) => {
      const on = r.getAttribute('data-point-idx') === String(idx)
      r.classList.toggle('active', on)
      r.setAttribute('aria-selected', on ? 'true' : 'false')
    })
    panels.forEach((p) => { p.hidden = p.getAttribute('data-point-panel') !== String(idx) })
  }
  rows.forEach((r) => {
    r.addEventListener('click', (ev) => {
      const t = ev.target
      if (t && t.closest && t.closest('img, video, a, button')) return
      select(r.getAttribute('data-point-idx'))
    })
  })
})();
`

/** 功能详情「查看详情」链接：补 ?from=<当前功能详情路径>（供单报告页返回功能详情）。
    2026-12-24 按页面分文件夹后原生与汇聚布局同形：功能详情在 <feature>/ 内，
    详情链接本身已是 ../<flow>/<flow>.report.html，无需按 /reports/ 改写。 */
const FROM_FEATURE_JS = `
;(() => {
  var here = location.pathname || ''
  var links = document.querySelectorAll('a.more[href$=".report.html"]')
  for (var i = 0; i < links.length; i += 1) {
    var a = links[i]
    var h = a.getAttribute('href')
    if (!h) continue
    a.setAttribute('href', h + '?from=' + encodeURIComponent(here))
  }
})();
`

/** 验收表格工具：搜索（功能点名称 / 介绍过滤）+ 列显示筛选（勾选显示列，功能级注记行自动跟随 colspan）。 */
const FEATURE_TABLE_JS = `
;(() => {
  var table = document.querySelector('table.feature-table')
  if (!table) return
  var rows = Array.prototype.slice.call(table.querySelectorAll('tr.point-row'))
  var search = document.getElementById('featureSearch')
  var info = document.getElementById('featureSearchInfo')
  var emptyRow = table.querySelector('tr.feature-empty-row')
  function applySearch() {
    var q = (search && search.value ? search.value : '').trim().toLowerCase()
    var shown = 0
    rows.forEach(function (r) {
      var hit = !q || (r.getAttribute('data-search') || '').indexOf(q) >= 0
      r.hidden = !hit
      if (hit) shown += 1
    })
    if (emptyRow) emptyRow.hidden = !(q && shown === 0)
    if (info) info.textContent = q ? ('匹配 ' + shown + ' / ' + rows.length) : ''
  }
  if (search) search.addEventListener('input', applySearch)
  applySearch()
  var btn = document.getElementById('colFilterBtn')
  var menu = document.getElementById('colMenu')
  var boxes = menu ? Array.prototype.slice.call(menu.querySelectorAll('input[data-col]')) : []
  function applyCols() {
    var visible = 0
    boxes.forEach(function (b) {
      var idx = Number(b.getAttribute('data-col')) + 1
      var on = !!b.checked
      if (on) visible += 1
      table.querySelectorAll('thead th:nth-child(' + idx + '), tr.point-row td:nth-child(' + idx + ')').forEach(function (c) {
        c.style.display = on ? '' : 'none'
      })
    })
    table.querySelectorAll('tr.feature-note-row .note-span').forEach(function (td) {
      td.colSpan = Math.max(1, visible - 1)
    })
    var emptyCell = table.querySelector('tr.feature-empty-row td')
    if (emptyCell) emptyCell.colSpan = Math.max(1, visible)
  }
  if (btn && menu) {
    btn.addEventListener('click', function (ev) {
      ev.stopPropagation()
      menu.hidden = !menu.hidden
      btn.setAttribute('aria-expanded', menu.hidden ? 'false' : 'true')
    })
    document.addEventListener('click', function (ev) {
      if (!menu.hidden && ev.target && ev.target.closest && !ev.target.closest('.col-filter')) {
        menu.hidden = true
        btn.setAttribute('aria-expanded', 'false')
      }
    })
    boxes.forEach(function (b) { b.addEventListener('change', applyCols) })
  }
})();
`

export interface FeatureHtmlOptions {
  generatedAt?: string
  /** 缺报告的功能点 file 清单（V5 自动聚合宽容语义）：验收表格加「尚未跑冒烟」注记行 + 待跑 chip；不传或缺空渲染与旧版一致。 */
  missing?: string[]
}

/**
 * 渲染功能级冒烟报告（五板块）。
 * feature: { name, pending?, issues?, fixes? }
 * entries: [{ file, title?, desc?, report, images?: {rel: dataUri}, videoSrc?, detailHref? }]
 * opts: { generatedAt? }
 */
function renderFeatureReportHtml(feature: FeatureDescription, entries: FeatureEntry[], opts: FeatureHtmlOptions = {}): string {
  const list: FeatureEntry[] = Array.isArray(entries) ? entries : []
  // V5 F3：自动聚合宽容语义——清单里有、但还没跑冒烟的功能点（file 名单）单独呈现，不计入功能点总数
  const missing: string[] = Array.isArray(opts.missing) ? opts.missing.filter((f) => typeof f === 'string') : []
  const passN = list.filter((e) => e.report && e.report.pass && !e.report.env).length
  const envN = list.filter((e) => e.report && e.report.env).length
  const failN = list.filter((e) => e.report && !e.report.pass && !e.report.env).length
  const totalSteps = list.reduce((s: number, e) => s + ((e.report && e.report.steps) || []).length, 0)
  const totalMs = list.reduce((s: number, e) => s + ((e.report && e.report.durationMs) || 0), 0)

  const chips = [
    '<span class="chip">功能点 <span class="mono">' + list.length + '</span></span>',
    '<span class="chip good">✓ 通过 <span class="mono">' + passN + '</span></span>',
    failN ? '<span class="chip bad">✕ 失败 <span class="mono">' + failN + '</span></span>' : '',
    envN ? '<span class="chip bad">⏸ 环境挡板 <span class="mono">' + envN + '</span></span>' : '',
    missing.length ? '<span class="chip">待跑 <span class="mono">' + missing.length + '</span></span>' : '',
    '<span class="chip">总步骤 <span class="mono">' + totalSteps + '</span></span>',
    '<span class="chip">累计 <span class="mono">' + escapeHtml(fmtMs(totalMs)) + '</span></span>',
  ].filter(Boolean)

  // 板块① 冒烟的整体效果
  const overview = failN || envN
    ? '本次冒烟存在未全绿的功能点（' +
      [failN ? failN + ' 个失败' : '', envN ? envN + ' 个环境挡板' : ''].filter(Boolean).join('、') +
      '），逐点结论见验收表格；失败原因与修复状态见板块④⑤。'
    : '本次冒烟全部功能点通过：' + list.length + ' 个功能点 / ' + totalSteps + ' 步 / 累计 ' + fmtMs(totalMs) + '。'

  // 板块② 冒烟验收表格（点击功能点行切换下方该功能点的步骤明细 / 检查项面板）
  const colNames = ['功能点', '功能点介绍', '预期结果', '冒烟问题', '修复情况', '待确定项', '最终截图', '流程视频', '查看详情']
  const colMenuItems = colNames.map((label, i) => '<label class="col-item"><input type="checkbox" data-col="' + i + '" checked> ' + escapeHtml(label) + '</label>').join('')
  const tableTools = '<div class="table-tools">' +
    '<input type="search" id="featureSearch" class="tool-input" placeholder="搜索功能点名称 / 介绍 / 预期结果…" aria-label="搜索功能点名称、介绍或预期结果">' +
    '<div class="col-filter"><button type="button" class="tool-btn" id="colFilterBtn" aria-expanded="false">列显示 ▾</button>' +
    '<div class="col-menu" id="colMenu" hidden>' + colMenuItems + '</div></div>' +
    '<span class="tool-info" id="featureSearchInfo"></span></div>'
  const noteRow = (cls: string, label: string, items: string[]) => (
    '<tr class="feature-note-row ' + cls + '"><td><strong>' + escapeHtml(label) + '</strong></td>' +
    '<td class="note-span" colspan="8"><ul class="note-list">' +
    items.map((n) => '<li>' + escapeHtml(n) + '</li>').join('') + '</ul></td></tr>'
  )
  const table = tableTools + '<div class="tablebox"><table class="feature-table">' +
    '<thead><tr>' + colNames.map((label) => '<th>' + escapeHtml(label) + '</th>').join('') + '</tr></thead>' +
    '<tbody>' + list.map((entry, idx) => pointRow(entry, idx)).join('') +
    (Array.isArray(feature.pending) && feature.pending.length ? noteRow('feature-pending-row', '功能级待确定', feature.pending) : '') +
    (missing.length ? noteRow('feature-missing-row', '尚未跑冒烟（自动聚合只含已跑功能点）', missing) : '') +
    (Array.isArray(feature.fixes) && feature.fixes.length ? noteRow('feature-fix-row', '功能级修复', feature.fixes) : '') +
    (Array.isArray(feature.issues) && feature.issues.length ? noteRow('feature-issue-row', '功能级问题', feature.issues) : '') +
    '<tr class="feature-empty-row" hidden><td colspan="9" class="detail">没有匹配的功能点</td></tr>' +
    '</tbody></table></div>'
  const pointPanels = '<div class="point-details">' + list.map((entry, idx) => {
    const report = entry.report || {}
    return '<div class="point-panel" data-point-panel="' + idx + '"' + (idx === 0 ? '' : ' hidden') + '>' +
      '<h2 style="margin-top:18px">功能点详情 · ' + escapeHtml(entry.title || entry.file) + ' <span class="note mono">' + escapeHtml(entry.file) + '</span></h2>' +
      renderReportDetailBody(report, { generatedAt: opts.generatedAt }) + '</div>'
  }).join('') + '</div>'

  // 板块③④⑤
  const notes = (arr: string[] | undefined, empty: string) => (Array.isArray(arr) && arr.length
    ? arr.map((n) => '<li>' + escapeHtml(n) + '</li>').join('')
    : '<li>' + empty + '</li>')
  const autoProblems: string[] = list.flatMap((e) => (e.report ? extractProblems(e.report) : []))
  const manifestIssues = Array.isArray(feature.issues) ? feature.issues : []
  const problemsHtml = (autoProblems.length || manifestIssues.length)
    ? autoProblems.map((n) => '<li>' + escapeHtml(n) + '</li>').join('') +
      manifestIssues.map((n) => '<li>' + escapeHtml(n) + '</li>').join('')
    : '<li>本次冒烟未发现问题。</li>'
  const fixesHtml = notes(feature.fixes, '（未填写）')
  const pendingHtml = notes(feature.pending, '（未填写）')

  const name = feature.name || '功能'
  return [
    '<!DOCTYPE html>',
    '<html lang="zh-CN"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">',
    '<title>' + escapeHtml(name) + '冒烟</title>',
    '<script>' + THEME_JS + '</script>',
    '<style>' + FEATURE_STYLE + REPORT_DETAIL_STYLE + '</style></head><body><div class="wrap">',
    '<div class="topbar"><a class="back" href="../../../">← 返回列表</a></div>',
    '<h1>' + escapeHtml(name) + '冒烟</h1>',
    (typeof feature.description === 'string' && feature.description.trim())
      ? '<p class="meta feature-desc" data-feature-desc="1">' + escapeHtml(feature.description.trim()) + '</p>'
      : '',
    '<p class="meta">来源：<span class="mono">fast-smoke</span> 功能级聚合（bin/feature.cjs）' +
      (opts.generatedAt ? ' · 生成：' + escapeHtml(String(opts.generatedAt).replace('T', ' ').slice(0, 16)) : '') + '</p>',
    '<div class="chips">' + chips.join('') + '</div>',
    '<section><h2>① 冒烟的整体效果</h2><p>' + overview + '</p></section>',
    '<section><h2>② 冒烟验收表格 <span class="note">点击功能点行查看下方步骤明细与检查项；点缩略图放大；「查看详情」打开单场景报告</span></h2>' + table + '</section>',
    renderCheckIntroHtml(),
    pointPanels,
    '<section><h2>③ 待确定项</h2><ul class="plain">' + pendingHtml + '</ul></section>',
    '<section><h2>④ 冒烟遇到的问题 <span class="note">自动提取自各功能点报告（失败步 / 环境挡板 / stalled / console 报错）</span></h2><ul class="plain">' + problemsHtml + '</ul></section>',
    '<section><h2>⑤ 修复情况</h2><ul class="plain">' + fixesHtml + '</ul></section>',
    '<p class="detail">本文件由 fast-smoke bin/feature.cjs 自动生成（派生件：重生成覆盖人工改动）；人工注记改功能清单（pending / issues / fixes）后重跑聚合器。</p>',
    '</div>',
    lightboxMarkup(),
    '<script>' + BACK_NAV_JS + LIGHTBOX_JS + POINT_SWITCH_JS + FROM_FEATURE_JS + FEATURE_TABLE_JS + '</script>',
    '</body></html>',
  ].filter(Boolean).join('\n')
}

export { extractProblems, renderFeatureReportHtml }
