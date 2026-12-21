/**
 * 功能级冒烟报告渲染纯函数（P6，方案「实现记录（P6）」）。2026-12-21 BC4 迁 TS（行为零变化）。
 * 功能清单 + 各功能点运行报告 → 「A功能冒烟」五板块自包含 HTML：
 * ①冒烟的整体效果 ②冒烟验收表格（功能点 | 介绍 | 最终截图 | 流程视频 | 查看详情）
 * ③待确定项 ④冒烟遇到的问题 ⑤修复情况。
 * 「查看详情」链接到单场景报告（P5b <flow>.report.html，由 bin/feature.cjs 补产）。
 * 纯函数：不读盘不写盘；报告内字符串一律 escapeHtml，图片只认 png data URI。
 */

import { escapeHtml, safeImageDataUri, fmtMs, resultBadge, BACK_NAV_JS, THEME_JS } from './reportHtml.cjs'

/** 从单场景报告提取「冒烟遇到的问题」条目（纯函数，供板块④）。 */
function extractProblems(report: any): string[] {
  const items: string[] = []
  const flow = report.flow || ''
  if (report.env) {
    const failed = (report.envChecks || []).filter((c: any) => !c.ok).map((c: any) => c.check)
    items.push(`[${flow}] 环境挡板，流程未执行${failed.length ? '：' + failed.join('；') : ''}`)
  }
  if (report.failedStep !== undefined && report.failedStep !== null && !report.env) {
    const step = (report.steps || []).find((s: any) => s.index === report.failedStep)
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
.meta { color:var(--muted); font-size:13px; margin:0 0 14px; }
.chips { display:flex; flex-wrap:wrap; gap:8px; margin-bottom:26px; }
.chip { font-size:12px; font-weight:600; padding:3px 11px; border-radius:999px; background:var(--surface); border:1px solid var(--line); }
.chip.good { color:var(--good); background:var(--good-soft); border-color:transparent; }
.chip.bad { color:var(--bad); background:var(--bad-soft); border-color:transparent; }
.badge { display:inline-block; font-size:12px; font-weight:600; padding:1px 9px; border-radius:999px; }
.badge.good { color:var(--good); background:var(--good-soft); }
.badge.bad { color:var(--bad); background:var(--bad-soft); }
section { margin-bottom:34px; }
.tablebox { overflow-x:auto; border:1px solid var(--line); border-radius:10px; background:var(--surface); margin-bottom:22px; }
table { border-collapse:collapse; width:100%; min-width:820px; }
th,td { padding:10px 14px; font-size:13px; text-align:left; vertical-align:top; border-bottom:1px solid var(--line); }
th { font-size:11px; text-transform:uppercase; letter-spacing:.06em; color:var(--muted); white-space:nowrap; }
tr:last-child td { border-bottom:none; }
tbody tr:hover td { background:var(--accent-soft); }
td img.thumb { width:100%; max-width:320px; border-radius:6px; border:1px solid var(--line); cursor:zoom-in; transition:filter .15s; }
td img.thumb:hover { filter:brightness(1.12); }
video { width:100%; max-width:320px; border-radius:6px; border:1px solid var(--line); }
.vrow { display:flex; gap:6px; margin-top:4px; }
.vrow button { font-size:11px; padding:1px 9px; border-radius:999px; border:1px solid var(--line); background:var(--surface); color:var(--muted); cursor:pointer; }
.vrow button.on { color:var(--accent); border-color:var(--accent); font-weight:600; }
a.more { color:var(--accent); font-weight:600; text-decoration:none; }
a.more:hover { text-decoration:underline; }
.detail { color:var(--muted); font-size:12.5px; word-break:break-all; }
ul.plain { padding-left:22px; } ul.plain li { margin:6px 0; }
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
  .tablebox table { min-width:720px; }
}
`

// 灯箱脚本与单场景报告同一套（缩放 / 平移 / 复位 / Esc）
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

/** 验收表格行（一个功能点一行）。 */
function pointRow(entry: any): string {
  const report = entry.report || {}
  const uri = safeImageDataUri((entry.images || {})[entry.shotRel || ''])
  const shotCell = uri
    ? '<img class="thumb" src="' + uri + '" alt="' + escapeHtml(entry.shotRel || '') + '">'
    : '<span class="detail">无截图</span>'
  const videoCell = entry.videoSrc
    ? '<video controls src="' + escapeHtml(entry.videoSrc) + '"></video>'
    : '<span class="detail">未录制</span>'
  const moreCell = entry.detailHref
    ? '<a class="more" href="' + escapeHtml(entry.detailHref) + '">查看详情 →</a>'
    : '<span class="detail">详情未生成</span>'
  const desc = entry.desc ? '<div>' + escapeHtml(entry.desc) + '</div>' : ''
  const stat = resultBadge(report) + ' <span class="mono">' + (report.steps || []).length + ' 步 · ' + escapeHtml(fmtMs(report.durationMs)) + '</span>'
  return '<tr><td><strong>' + escapeHtml(entry.title || entry.file) + '</strong><br><span class="detail mono">' +
    escapeHtml(entry.file) + '</span></td><td>' + desc + stat + '</td><td>' + shotCell + '</td><td>' +
    videoCell + '</td><td>' + moreCell + '</td></tr>'
}

export interface FeatureHtmlOptions {
  generatedAt?: string
}

/**
 * 渲染功能级冒烟报告（五板块）。
 * feature: { name, pending?, issues?, fixes? }
 * entries: [{ file, title?, desc?, report, images?: {rel: dataUri}, videoSrc?, detailHref? }]
 * opts: { generatedAt? }
 */
function renderFeatureReportHtml(feature: any, entries: any, opts: FeatureHtmlOptions = {}): string {
  const list: any[] = Array.isArray(entries) ? entries : []
  const passN = list.filter((e) => e.report && e.report.pass && !e.report.env).length
  const envN = list.filter((e) => e.report && e.report.env).length
  const failN = list.filter((e) => e.report && !e.report.pass && !e.report.env).length
  const totalSteps = list.reduce((s: number, e: any) => s + ((e.report && e.report.steps) || []).length, 0)
  const totalMs = list.reduce((s: number, e: any) => s + ((e.report && e.report.durationMs) || 0), 0)

  const chips = [
    '<span class="chip">功能点 <span class="mono">' + list.length + '</span></span>',
    '<span class="chip good">✓ 通过 <span class="mono">' + passN + '</span></span>',
    failN ? '<span class="chip bad">✕ 失败 <span class="mono">' + failN + '</span></span>' : '',
    envN ? '<span class="chip bad">⏸ 环境挡板 <span class="mono">' + envN + '</span></span>' : '',
    '<span class="chip">总步骤 <span class="mono">' + totalSteps + '</span></span>',
    '<span class="chip">累计 <span class="mono">' + escapeHtml(fmtMs(totalMs)) + '</span></span>',
  ].filter(Boolean)

  // 板块① 冒烟的整体效果
  const overview = failN || envN
    ? '本次冒烟存在未全绿的功能点（' +
      [failN ? failN + ' 个失败' : '', envN ? envN + ' 个环境挡板' : ''].filter(Boolean).join('、') +
      '），逐点结论见验收表格；失败原因与修复状态见板块④⑤。'
    : '本次冒烟全部功能点通过：' + list.length + ' 个功能点 / ' + totalSteps + ' 步 / 累计 ' + fmtMs(totalMs) + '。'

  // 板块② 冒烟验收表格
  const table = '<div class="tablebox"><table>' +
    '<thead><tr><th>功能点</th><th>功能点介绍</th><th>最终截图</th><th>流程视频</th><th>查看详情</th></tr></thead>' +
    '<tbody>' + list.map(pointRow).join('') + '</tbody></table></div>'

  // 板块③④⑤
  const notes = (arr: any, empty: string) => (Array.isArray(arr) && arr.length
    ? arr.map((n: any) => '<li>' + escapeHtml(n) + '</li>').join('')
    : '<li>' + empty + '</li>')
  const autoProblems: string[] = list.flatMap((e) => (e.report ? extractProblems(e.report) : []))
  const manifestIssues: any[] = Array.isArray(feature.issues) ? feature.issues : []
  const problemsHtml = (autoProblems.length || manifestIssues.length)
    ? autoProblems.map((n) => '<li>' + escapeHtml(n) + '</li>').join('') +
      manifestIssues.map((n: any) => '<li>' + escapeHtml(n) + '</li>').join('')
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
    '<style>' + FEATURE_STYLE + '</style></head><body><div class="wrap">',
    '<div class="topbar"><a class="back" href="../../../">← 返回列表</a></div>',
    '<h1>' + escapeHtml(name) + '冒烟</h1>',
    '<p class="meta">来源：<span class="mono">fast-smoke</span> 功能级聚合（bin/feature.cjs）' +
      (opts.generatedAt ? ' · 生成：' + escapeHtml(String(opts.generatedAt).replace('T', ' ').slice(0, 16)) : '') + '</p>',
    '<div class="chips">' + chips.join('') + '</div>',
    '<section><h2>① 冒烟的整体效果</h2><p>' + overview + '</p></section>',
    '<section><h2>② 冒烟验收表格 <span class="note">点缩略图放大：滚轮缩放 / 拖拽平移 / 双击复位；「查看详情」打开单场景报告</span></h2>' + table + '</section>',
    '<section><h2>③ 待确定项</h2><ul class="plain">' + pendingHtml + '</ul></section>',
    '<section><h2>④ 冒烟遇到的问题 <span class="note">自动提取自各功能点报告（失败步 / 环境挡板 / stalled / console 报错）</span></h2><ul class="plain">' + problemsHtml + '</ul></section>',
    '<section><h2>⑤ 修复情况</h2><ul class="plain">' + fixesHtml + '</ul></section>',
    '<p class="detail">本文件由 fast-smoke bin/feature.cjs 自动生成（派生件：重生成覆盖人工改动）；人工注记改功能清单（pending / issues / fixes）后重跑聚合器。</p>',
    '</div>',
    '<div id="lb" role="dialog" aria-label="图片放大查看"><span class="close" title="关闭">×</span><img id="lb-img" src="" alt=""><div class="hint">滚轮缩放 · 拖拽平移 · 双击复位 · Esc 或点空白关闭</div></div>',
    '<script>' + BACK_NAV_JS + LIGHTBOX_JS + '</script>',
    '</body></html>',
  ].filter(Boolean).join('\n')
}

export { extractProblems, renderFeatureReportHtml }
