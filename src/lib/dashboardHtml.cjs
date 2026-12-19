'use strict'
/**
 * 冒烟数据看板聚合 + 渲染纯函数（冒烟报告看板方案 P1）：
 * 各项目 smoke-out 报告条目 → 看板数据（按项目分组）→ 自包含双主题 HTML。
 * 版式基准原 report/template-dashboard.html（DATA 手填模板，已删除、版式搬进本文件）。
 * 纯函数：不读盘不写盘，node --test 直测；读盘 / 落盘胶水在 bin/dashboard.cjs。
 * 报告内字符串一律 escapeHtml；详情链接只渲染调用方给的可信相对路径。
 */

const { escapeHtml, fmtMs } = require('./reportHtml.cjs')

/** 报告 JSON → 看板单条运行行（纯函数；t 取报告文件 mtime，报告自身无时间戳字段）。 */
function runOf(entry) {
  const report = entry.report || {}
  const flow = report.flow || entry.flow || ''
  const steps = Array.isArray(report.steps) ? report.steps.length : 0
  return {
    p: entry.project || '',
    flow,
    mode: report.mode || 'batch',
    steps,
    ms: Math.max(0, Math.round(Number(report.durationMs) || 0)),
    t: entry.mtimeMs ? new Date(entry.mtimeMs).toISOString() : '',
    pass: !!report.pass,
    env: !!report.env,
    href: typeof entry.reportHref === 'string' && entry.reportHref ? entry.reportHref : null,
  }
}

/** env:true 的说明行：环境挡板 + 未通过预检清单。 */
function envFailOf(entry, run) {
  const checks = (entry.report.envChecks || []).map((c) => [c.check, !!c.ok, c.hint || ''])
  const failed = checks.filter((c) => !c[1]).map((c) => c[0])
  const note = '环境挡板：流程未执行（0 步退出）' + (failed.length ? '——未通过：' + failed.join('；') : '')
  return { project: run.p, flow: run.flow, t: run.t, note, checks }
}

/** 功能失败的说明行：失败步 + reason / expected / actual。 */
function stepFailOf(entry, run) {
  const report = entry.report
  const idx = report.failedStep
  const step = Array.isArray(report.steps) ? report.steps.find((s) => s.index === idx) : null
  const bits = ['失败于 #' + (idx === null || idx === undefined ? '?' : idx) + '（' + (step ? step.op : '?') + '）']
  if (step && step.reason) bits.push('reason=' + step.reason)
  if (step && step.expected !== undefined) bits.push('expected=' + JSON.stringify(step.expected))
  if (step && step.actual !== undefined) bits.push('actual=' + JSON.stringify(step.actual))
  return { project: run.p, flow: run.flow, t: run.t, note: bits.join('，'), checks: [] }
}

const SLOW_TOP = 8

/**
 * 聚合看板数据。entries: [{ project, report, mtimeMs?, reportHref? }]（project 决定分组与顺序）。
 * 返回 { updated, projects, runs, ops, slow, fails }；runs 同项目内按时间新→旧。
 */
function aggregateDashboardData(entries, opts = {}) {
  const list = Array.isArray(entries) ? entries : []
  const runs = list.map(runOf)
  // 项目按首次出现顺序去重（拍板 Q3：看板按项目分组，不分就乱）
  const projects = []
  for (const run of runs) if (run.p && !projects.includes(run.p)) projects.push(run.p)
  for (const run of runs) if (!run.p) run.p = '(未知项目)'
  if (projects.includes('(未知项目)') === false && runs.some((r) => r.p === '(未知项目)')) projects.push('(未知项目)')
  for (const run of runs) run.t = run.t || ''
  runs.sort((a, b) => {
    if (a.p !== b.p) return projects.indexOf(a.p) - projects.indexOf(b.p)
    return (b.t || '').localeCompare(a.t || '')
  })
  // op 分布：全部报告的 steps[] 计数，降序（同数按名稳定）
  const opCount = new Map()
  for (const entry of list) {
    for (const step of entry.report && entry.report.steps || []) {
      const op = step.op || '?'
      opCount.set(op, (opCount.get(op) || 0) + 1)
    }
  }
  const ops = Array.from(opCount.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  // 最慢步骤：跨报告取前 N（label = op #index）
  const slow = []
  for (const entry of list) {
    for (const step of entry.report && entry.report.steps || []) {
      if (typeof step.ms !== 'number' || !Number.isFinite(step.ms)) continue
      slow.push([`${step.op || '?'} #${step.index}`, entry.project || '(未知项目)', entry.report.flow || entry.flow || '', step.ms])
    }
  }
  slow.sort((a, b) => b[3] - a[3])
  // 未通过 / 挡板：env 报告带完整 envChecks；功能失败带失败步明细
  const fails = []
  for (const entry of list) {
    const report = entry.report || {}
    if (report.pass) continue
    const run = runs.find((r) => r.flow === (report.flow || entry.flow || '') && r.p === (entry.project || '(未知项目)')) || runOf(entry)
    fails.push(report.env ? envFailOf(entry, run) : stepFailOf(entry, run))
  }
  return {
    updated: opts.now || new Date().toISOString(),
    projects,
    runs,
    ops,
    slow: slow.slice(0, SLOW_TOP),
    fails,
  }
}

/** 北京时间短格式（同模板 fmtT 口径：MM/DD HH:mm）。 */
function fmtTime(iso) {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(d)
}

/** 秒值格式（耗时图表用）。 */
function fmtSec(sec) {
  return sec >= 60 ? (sec / 60).toFixed(1) + ' min' : Number(sec).toFixed(1) + ' s'
}

/* 版式基准：template-dashboard.html 的样式零改动搬入（双主题令牌同 reportHtml）。 */
const STYLE = `
:root {
  --bg: #f5f6f8; --surface: #ffffff; --fg: #1a2230; --muted: #5b6675;
  --line: #e1e5eb; --accent: #2f6fd0; --accent-soft: rgba(47,111,208,.13);
  --good: #1d8f66; --good-soft: rgba(29,143,102,.14);
  --bad: #bf4038; --bad-soft: rgba(191,64,56,.13);
  color-scheme: light;
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
    --bg: #12161d; --surface: #1a202b; --fg: #e6eaf1; --muted: #94a0b0;
    --line: #2a323f; --accent: #6ba2ee; --accent-soft: rgba(107,162,238,.16);
    --good: #3ecf9a; --good-soft: rgba(62,207,154,.15);
    --bad: #ef7b72; --bad-soft: rgba(239,123,114,.15);
    color-scheme: dark;
  }
}
:root[data-theme="dark"] {
  --bg: #12161d; --surface: #1a202b; --fg: #e6eaf1; --muted: #94a0b0;
  --line: #2a323f; --accent: #6ba2ee; --accent-soft: rgba(107,162,238,.16);
  --good: #3ecf9a; --good-soft: rgba(62,207,154,.15);
  --bad: #ef7b72; --bad-soft: rgba(239,123,114,.15);
  color-scheme: dark;
}
* { box-sizing: border-box; }
body {
  margin: 0; background: var(--bg); color: var(--fg);
  font: 14px/1.55 "Inter","PingFang SC","Microsoft YaHei",system-ui,sans-serif;
  padding: 26px max(18px, env(safe-area-inset-right, 0px)) 48px max(18px, env(safe-area-inset-left, 0px));
}
.wrap { max-width: 1040px; margin: 0 auto; }
.mono { font-family: "JetBrains Mono", Consolas, monospace; font-variant-numeric: tabular-nums; }
h1 { font-size: 22px; margin: 0 0 4px; }
.sub { color: var(--muted); font-size: 13px; margin: 0 0 24px; }
.tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 12px; margin-bottom: 32px; }
.tile { background: var(--surface); border: 1px solid var(--line); border-radius: 10px; padding: 14px 16px; }
.tile .k { font-size: 12px; color: var(--muted); margin-bottom: 4px; }
.tile .v { font-size: 24px; font-weight: 700; letter-spacing: -.02em; }
.tile.fail .v { color: var(--bad); }
section { margin: 0 0 36px; }
h2 { font-size: 15px; margin: 0 0 12px; }
h2 .note { font-size: 12px; font-weight: 400; color: var(--muted); margin-left: 8px; }
.tablebox { overflow-x: auto; border: 1px solid var(--line); border-radius: 10px; background: var(--surface); }
table { border-collapse: collapse; width: 100%; min-width: 640px; }
th, td { text-align: left; padding: 9px 14px; font-size: 13px; border-bottom: 1px solid var(--line); }
th { font-size: 11px; text-transform: uppercase; letter-spacing: .06em; color: var(--muted); white-space: nowrap; }
tr:last-child td { border-bottom: none; }
tbody tr:hover td { background: var(--accent-soft); }
tr.group td { font-size: 12px; font-weight: 650; color: var(--muted); background: var(--accent-soft); }
td.num, th.num { text-align: right; }
.chart { display: flex; flex-direction: column; gap: 7px; background: var(--surface); border: 1px solid var(--line); border-radius: 10px; padding: 16px 18px; }
.barrow { display: grid; grid-template-columns: 190px 1fr 78px; align-items: center; gap: 10px; }
.barrow .lbl { font-size: 12.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.track { height: 16px; background: var(--accent-soft); border-radius: 3px; position: relative; min-width: 0; }
.fill { position: absolute; inset: 0 auto 0 0; background: var(--accent); border-radius: 3px 4px 4px 3px; min-width: 2px; }
.barrow:hover .fill { filter: brightness(1.18); }
.val { font-size: 12px; color: var(--muted); text-align: right; }
.badge { display: inline-block; font-size: 12px; font-weight: 600; padding: 1px 9px; border-radius: 999px; white-space: nowrap; }
.badge.good { color: var(--good); background: var(--good-soft); }
.badge.bad { color: var(--bad); background: var(--bad-soft); }
a.more { color: var(--accent); font-weight: 600; text-decoration: none; }
a.more:hover { text-decoration: underline; }
.toolbar { display: flex; align-items: center; gap: 10px; margin: 0 0 18px; }
.toolbar[hidden] { display: none; }
.act-btn { font: inherit; font-size: 12px; padding: 4px 10px; border-radius: 7px; border: 1px solid var(--line); background: var(--surface); color: var(--fg); cursor: pointer; }
.act-btn:hover { border-color: var(--accent); color: var(--accent); }
.act-btn:disabled { opacity: .55; cursor: default; }
.act-status { color: var(--muted); font-size: 12px; }
.ai-box { background: var(--surface); border: 1px solid var(--line); border-radius: 10px; padding: 14px 16px; margin: 0 0 24px; }
.ai-box[hidden] { display: none; }
.ai-head { display: flex; justify-content: space-between; align-items: center; font-size: 13px; font-weight: 600; margin-bottom: 8px; }
.ai-out { margin: 0; white-space: pre-wrap; word-break: break-word; font: 12.5px/1.6 "JetBrains Mono", Consolas, monospace; color: var(--fg); max-height: 480px; overflow: auto; }
.col-actions { display: none; }
body.can-manage .col-actions { display: table-cell; }
.checkrow { display: flex; gap: 9px; padding: 7px 0; border-bottom: 1px solid var(--line); align-items: baseline; }
.checkrow:last-child { border-bottom: none; }
.checkrow .ic { font-weight: 700; flex: 0 0 16px; }
.checkrow.ok .ic { color: var(--good); }
.checkrow.ng .ic { color: var(--bad); }
.checkrow .name { font-weight: 550; flex: 0 0 300px; }
.checkrow .hint { color: var(--muted); font-size: 12.5px; min-width: 0; }
.failcard { background: var(--surface); border: 1px solid var(--line); border-left: 3px solid var(--bad); border-radius: 10px; padding: 16px 18px; }
.empty { color: var(--muted); }
@media (max-width: 640px) { .barrow { grid-template-columns: 120px 1fr 64px; } .checkrow { flex-wrap: wrap; } .checkrow .name { flex: 1 1 100%; } }
`

/* P3 管理交互脚本：仅在能拿到令牌（console 壳注入 / 同源 localStorage）时
   显示按钮；file:// 直开或无令牌时保持纯静态只读。API 相对当前页路径
   （/agent/console/smoke/api/*），令牌经 window.parent 或 localStorage 取。 */
const MANAGE_JS = `
(function () {
  if (!/^https?:$/.test(location.protocol)) return;
  var tk = '';
  try {
    if (window.parent && window.parent !== window && window.parent.__agentConsoleToken) {
      tk = window.parent.__agentConsoleToken;
    }
  } catch (e) { /* 跨源父页：忽略 */ }
  if (!tk) {
    try { tk = localStorage.getItem('agentConsoleToken') || ''; } catch (e) { tk = ''; }
  }
  if (!tk) return;
  document.body.classList.add('can-manage');
  var bar = document.getElementById('manageBar');
  if (bar) bar.hidden = false;
  var statusEl = document.getElementById('manageStatus');
  function setStatus(s) { if (statusEl) statusEl.textContent = s || ''; }
  function api(path, init) {
    var opts = init || {};
    var headers = { Authorization: 'Bearer ' + tk };
    if (opts.headers) { for (var k in opts.headers) headers[k] = opts.headers[k]; }
    opts.headers = headers;
    return fetch(path, opts);
  }
  function errText(body, status) {
    if (body && body.error && body.error.message) return body.error.message;
    return 'HTTP ' + status;
  }
  document.addEventListener('click', async function (ev) {
    var t = ev.target;
    if (!t || !t.closest) return;
    var btn = t.closest('button');
    if (!btn) return;
    if (btn.id === 'btn-ai-close') {
      var box0 = document.getElementById('aiBox');
      if (box0) box0.hidden = true;
      return;
    }
    if (btn.id === 'btn-rebuild') {
      btn.disabled = true; setStatus('重新聚合中…');
      try {
        var r = await api('api/rebuild', { method: 'POST' });
        var body = await r.json().catch(function () { return {}; });
        if (!r.ok) throw new Error(errText(body, r.status));
        setStatus('已重新聚合（' + (body.runs != null ? body.runs + ' 份报告' : '完成') + '），刷新中…');
        location.reload();
      } catch (e) {
        setStatus('重聚合失败：' + (e && e.message ? e.message : e));
        btn.disabled = false;
      }
      return;
    }
    if (btn.classList.contains('del-btn')) {
      var project = btn.getAttribute('data-project') || '';
      var flow = btn.getAttribute('data-flow') || '';
      if (!window.confirm('删除 ' + project + ' / ' + flow + ' 的冒烟报告源（smoke-out 下该 flow 的报告与产物目录）？')) return;
      btn.disabled = true; setStatus('删除中…');
      try {
        var dr = await api('api/report?project=' + encodeURIComponent(project) + '&flow=' + encodeURIComponent(flow), { method: 'DELETE' });
        var db = await dr.json().catch(function () { return {}; });
        if (!dr.ok) throw new Error(errText(db, dr.status));
        location.reload();
      } catch (e) {
        setStatus('删除失败：' + (e && e.message ? e.message : e));
        btn.disabled = false;
      }
      return;
    }
    if (btn.id === 'btn-summarize') {
      var box = document.getElementById('aiBox');
      var out = document.getElementById('aiOut');
      if (box) box.hidden = false;
      if (out) out.textContent = 'AI 分析中（生成迭代优化建议）…';
      btn.disabled = true; setStatus('提交 AI 总结…');
      try {
        var sr = await api('api/summarize', { method: 'POST' });
        var sb = await sr.json().catch(function () { return {}; });
        if (!sr.ok) throw new Error(errText(sb, sr.status));
        var runId = sb.runId;
        setStatus('AI 分析中（run ' + runId + '）…');
        var started = Date.now();
        while (Date.now() - started < 240000) {
          await new Promise(function (res) { setTimeout(res, 1500); });
          var pr = await api('api/summarize/' + encodeURIComponent(runId));
          var pb = await pr.json().catch(function () { return {}; });
          if (!pr.ok) throw new Error(errText(pb, pr.status));
          if (pb.status === 'done') {
            if (out) out.textContent = pb.final || '（无输出）';
            setStatus('AI 总结完成');
            btn.disabled = false;
            return;
          }
          if (pb.status === 'error' || pb.status === 'cancelled') {
            throw new Error(pb.error || ('run ' + pb.status));
          }
        }
        throw new Error('AI 总结超时（4 分钟）');
      } catch (e) {
        if (out) out.textContent = '总结失败：' + (e && e.message ? e.message : e);
        setStatus('');
        btn.disabled = false;
      }
    }
  });
})();
`

/** 条形图单行（服务端渲染替掉模板的 barChart 内联脚本）。 */
function barRow(label, value, maxValue, fmtVal, tip) {
  const pct = maxValue > 0 ? Math.max(2, Math.round((value / maxValue) * 100)) : 2
  return `<div class="barrow" title="${escapeHtml(tip)}">
      <div class="lbl">${escapeHtml(label)}</div>
      <div class="track"><div class="fill" style="width:${pct}%"></div></div>
      <div class="val mono">${escapeHtml(fmtVal(value))}</div></div>`
}

function badgeFor(run) {
  if (run.env) return '<span class="badge bad">✕ 环境挡板</span>'
  return run.pass ? '<span class="badge good">✓ 通过</span>' : '<span class="badge bad">✕ 失败</span>'
}

/**
 * 渲染看板 HTML（双主题自包含单文件）。data = aggregateDashboardData 的返回值。
 * opts.emptyHint：runs 为空时的占位文案（CLI 会按 roots 提示怎么跑出数据）。
 * opts.title（缺省「冒烟数据看板」）/ opts.sub（缺省副标题文案）/ opts.extraHtml（可信 HTML，追加在末尾板块之后）：
 *   MCP 本机报告页服务复用本渲染器做「报告列表首页」时用（title 带项目名、extraHtml 放功能级报告链接）。
 */
function renderDashboardHtml(data, opts = {}) {
  const runs = data.runs || []
  const totalSteps = runs.reduce((s, r) => s + r.steps, 0)
  const totalMs = runs.reduce((s, r) => s + r.ms, 0)
  const passN = runs.filter((r) => r.pass).length
  const envN = runs.filter((r) => r.env).length
  const heading = opts.title ? String(opts.title) : '冒烟数据看板'
  const subText = opts.sub !== undefined
    ? String(opts.sub)
    : `smoke-runner flow 运行记录 · 更新于 ${fmtTime(data.updated)} · 来源：各项目 smoke-out/ 报告（不入库）`
  const sub = escapeHtml(subText)
  const extraHtml = typeof opts.extraHtml === 'string' ? opts.extraHtml : ''

  // 运行明细：按项目分组（拍板 Q3）；模板原样搬，列加「报告」详情链接 + 管理列（P3）
  const rows = []
  if (!runs.length) {
    rows.push(`<tr><td colspan="8" class="empty">${escapeHtml(opts.emptyHint || '暂无报告——先在任一项目跑 npm run smoke 再聚合。')}</td></tr>`)
  } else {
    for (const p of data.projects || []) {
      const rs = runs.filter((r) => r.p === p)
      if (!rs.length) continue
      rows.push(`<tr class="group"><td colspan="8">${escapeHtml(p)} · ${rs.length} 条 · 步骤 ${rs.reduce((s, r) => s + r.steps, 0)}</td></tr>`)
      for (const r of rs) {
        const link = r.href ? ` <a class="more" href="${escapeHtml(r.href)}">报告↗</a>` : ''
        rows.push(`<tr>
    <td class="mono">${escapeHtml(r.flow)}${link}</td><td>${escapeHtml(r.mode)}</td>
    <td>${badgeFor(r)}</td>
    <td class="num mono">${r.steps}</td><td class="num mono">${escapeHtml(fmtMs(r.ms))}</td><td class="mono">${escapeHtml(fmtTime(r.t))}</td>
    <td class="col-actions"><button type="button" class="act-btn del-btn" data-project="${escapeHtml(r.p)}" data-flow="${escapeHtml(r.flow)}">删除</button></td></tr>`)
      }
    }
  }

  // 耗时图：秒；环境挡板 0 步退出无意义（ms 极小）→ 仅保留 ms>1000 的 env 行（同模板口径）
  const durData = runs
    .filter((r) => !r.env || r.ms > 1000)
    .map((r) => ({ label: `${r.flow} · ${r.p}`, sec: r.ms / 1000, tip: `${r.flow}（${r.p}）：${fmtSec(r.ms / 1000)}` }))
    .sort((a, b) => b.sec - a.sec)
  const durMax = Math.max(0, ...durData.map((d) => d.sec))
  const durHtml = durData.length
    ? durData.map((d) => barRow(d.label, d.sec, durMax, fmtSec, d.tip)).join('')
    : '<p class="empty">暂无数据。</p>'

  const opMax = Math.max(0, ...(data.ops || []).map((d) => d[1]))
  const opHtml = (data.ops || []).length
    ? data.ops.map((d) => barRow(d[0], d[1], opMax, (v) => String(v), d[0])).join('')
    : '<p class="empty">暂无数据。</p>'

  const slowMax = Math.max(0, ...(data.slow || []).map((d) => d[3]))
  const slowHtml = (data.slow || []).length
    ? data.slow.map((d) => {
      const label = `${d[0]} · ${d[2] ? d[2] + '/' : ''}${d[1]}`
      return barRow(label, d[3], slowMax, (v) => v + ' ms', `${d[1]}/${d[2]} ${d[0]}：${d[3]} ms`)
    }).join('')
    : '<p class="empty">暂无数据。</p>'

  const failHtml = (data.fails || []).length
    ? (data.fails || []).map((f) => `
  <div class="failcard" style="margin-bottom:14px">
    <p style="margin:0 0 8px"><span class="mono">${escapeHtml(f.project)} / ${escapeHtml(f.flow)}</span> · ${escapeHtml(fmtTime(f.t))}</p>
    <p style="margin:0 0 6px;color:var(--muted);font-size:13px">${escapeHtml(f.note)}</p>
    ${(f.checks || []).map(([n, ok, h]) => `<div class="checkrow ${ok ? 'ok' : 'ng'}"><span class="ic">${ok ? '✓' : '✕'}</span><span class="name">${escapeHtml(n)}</span><span class="hint">${escapeHtml(h)}</span></div>`).join('')}
  </div>`).join('')
    : '<p class="empty">当前无未通过记录。</p>'

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${escapeHtml(heading)}</title>
<style>${STYLE}</style>
</head>
<body>
<div class="wrap">
  <h1>${escapeHtml(heading)}</h1>
  <p class="sub" id="sub">${sub}</p>
  <div class="toolbar" id="manageBar" hidden>
    <button type="button" id="btn-rebuild" class="act-btn">⟳ 重新聚合</button>
    <button type="button" id="btn-summarize" class="act-btn">🤖 AI 总结</button>
    <span id="manageStatus" class="act-status"></span>
  </div>
  <div class="ai-box" id="aiBox" hidden>
    <div class="ai-head"><span>AI 迭代优化建议</span><button type="button" id="btn-ai-close" class="act-btn">收起</button></div>
    <pre id="aiOut" class="ai-out"></pre>
  </div>
  <div class="tiles" id="tiles">${[
    ['总运行', runs.length, ''], ['通过', passN, ''], ['环境挡板', envN, 'fail'],
    ['总步骤', totalSteps, ''], ['累计耗时', Math.round(totalMs / 1000) + ' s', ''],
  ].map(([k, v, c]) => `<div class="tile ${c}"><div class="k">${escapeHtml(k)}</div><div class="v mono">${escapeHtml(String(v))}</div></div>`).join('')}</div>
  <section><h2>运行明细 <span class="note">按项目分组，时间为北京时间</span></h2>
    <div class="tablebox"><table id="tbl">
      <thead><tr><th>Flow</th><th>模式</th><th>结果</th><th class="num">步骤数</th><th class="num">耗时</th><th>运行时间</th><th class="col-actions">操作</th></tr></thead>
      <tbody>${rows.join('')}</tbody>
    </table></div>
  </section>
  <section><h2>单次运行耗时 <span class="note">秒；Electron 真机线含启动</span></h2><div class="chart" id="durChart">${durHtml}</div></section>
  <section><h2>步骤操作分布</h2><div class="chart" id="opChart">${opHtml}</div></section>
  <section><h2>最慢步骤 <span class="note">单步毫秒</span></h2><div class="chart" id="slowChart">${slowHtml}</div></section>
  <section><h2>未通过 / 挡板记录</h2><div id="failcard">${failHtml}</div></section>
  ${extraHtml}
</div>
<script>${MANAGE_JS}</script>
</body>
</html>`
}

module.exports = { aggregateDashboardData, renderDashboardHtml, fmtTime, runOf }
