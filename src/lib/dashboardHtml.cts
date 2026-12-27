/**
 * 冒烟数据看板聚合 + 渲染纯函数（冒烟报告看板方案 P1）。2026-12-21 BC4 迁 TS（行为零变化）。
 * 各项目 smoke-out 报告条目 → 看板数据（按项目分组）→ 自包含双主题 HTML。
 * 版式基准原 report/template-dashboard.html（DATA 手填模板，已删除、版式搬进本文件）。
 * 纯函数：不读盘不写盘，node --test 直测；读盘 / 落盘胶水在 bin/dashboard.cjs。
 * 报告内字符串一律 escapeHtml；详情链接只渲染调用方给的可信相对路径。
 *
 * 2026-12-19 UI 走查修订：全宽铺满（贴合 console 壳层背景与令牌）、响应式（大屏图表多列 /
 * 小屏单列 + 表格横向滚动）、项目筛选（服务端预渲染「全部 + 各项目」视图，前端只切显隐）、
 * AI 总结 Markdown 渲染（renderMarkdown 纯函数单源，注入客户端脚本）。
 */

import { escapeHtml, fmtMs, flowDescriptionOf } from './reportHtml.cjs'
import { netChainSummary } from '../netassert/reportSection.cjs'
import { isManageableFlowId } from './dashboardSources.cjs'

import type { ReportLike } from './reportHtml.cjs'
import type { FlowFeatureInfo } from './featureMeta.cjs'

export interface DashboardEntry {
  project?: string
  flow?: string
  report: ReportLike
  mtimeMs?: number
  reportHref?: string | null
  manageable?: boolean
  feature?: FlowFeatureInfo | null
}
type RunRow = ReturnType<typeof runOf>
type GroupRow = RunRow & { _featureStart?: boolean; _featureCount?: number; _featureSteps?: number }
type FailRow = ReturnType<typeof envFailOf>
type ProjectStats = { ops: ReturnType<typeof computeOps>; slow: ReturnType<typeof computeSlow> }
type View = ProjectStats & { key: string; runs: RunRow[]; projects: string[]; fails: FailRow[] }

/** 报告 JSON → 看板单条运行行（纯函数；t 取报告文件 mtime，报告自身无时间戳字段）。 */
function flowOf(entry: DashboardEntry): string {
  return entry.flow || entry.report?.flow || ''
}

function runOf(entry: DashboardEntry, rowIndex = 0) {
  const report = entry.report || {}
  const flow = flowOf(entry)
  const stepList = Array.isArray(report.steps) ? report.steps : []
  // F5 数据档计数（use 溯源记录过 X/N 档；无 use 记录 null → 行渲染零变化）
  const useSteps = stepList.filter((s) => s && s.use)
  const datasets = useSteps.length
    ? { total: useSteps.length, passed: useSteps.filter((s) => s.ok === true).length }
    : null
  return {
    p: entry.project || '',
    flow,
    rowKey: String(rowIndex),
    manageable: entry.manageable !== false && isManageableFlowId(flow),
    mode: report.mode || 'batch',
    steps: stepList.length,
    datasets,
    ms: Math.max(0, Math.round(Number(report.durationMs) || 0)),
    t: entry.mtimeMs ? new Date(entry.mtimeMs).toISOString() : '',
    pass: !!report.pass,
    env: !!report.env,
    href: typeof entry.reportHref === 'string' && entry.reportHref ? entry.reportHref : null,
    // 所属功能（scripts/flows/*.feature.json）：列表按功能分组，组头链到功能级报告详情
    feature: entry.feature && typeof entry.feature.name === 'string' ? entry.feature.name : '',
    featureId: entry.feature?.id || entry.feature?.name || '',
    featureHref: entry.feature && typeof entry.feature.href === 'string' && entry.feature.href ? entry.feature.href : null,
    // 用例说明（flow 的 expected）：运行明细在 flow 名下方显示，回答「这条在测什么」；旧报告无字段为空
    expected: typeof report.expected === 'string' ? report.expected : '',
    // 内容介绍（flow.description → expected → log / 步骤自动摘要）：列表「内容介绍」列与详情页共用
    description: flowDescriptionOf(report),
    // V3 R14：场景类型跟随各自运行行展示（无 scenarioTypes 的旧报告不渲染）
    types: Array.isArray(report.scenarioTypes) ? report.scenarioTypes.map(String) : [],
    // 网络断言跟随各自运行行（V3 R3/R13：不在看板顶部堆全局网络表）
    netChain: report.requestSequence ? netChainSummary(report.requestSequence, 5) : '',
    // 步骤明细（看板点选单个运行行 → 在下方替换步骤表；带失败步 reason / expected / actual）
    stepDetails: stepList.map((s) => ({
      index: s.index,
      phase: s.phase || '',
      op: s.op || '',
      ok: s.ok !== false,
      ms: s.ms,
      detail: s.detail || '',
      ...(s.reason ? { reason: s.reason } : {}),
      ...(s.expected !== undefined ? { expected: s.expected } : {}),
      ...(s.actual !== undefined ? { actual: s.actual } : {}),
    })),
  }
}

/** env:true 的说明行：环境挡板 + 未通过预检清单。 */
function envFailOf(entry: DashboardEntry, run: RunRow) {
  const checks: Array<[string, boolean, string]> = (entry.report.envChecks || []).map((c) => [c.check, !!c.ok, c.hint || ''])
  const failed = checks.filter((c) => !c[1]).map((c) => c[0])
  const note = '环境挡板：流程未执行（0 步退出）' + (failed.length ? '——未通过：' + failed.join('；') : '')
  return { project: run.p, flow: run.flow, t: run.t, note, checks }
}

/** 功能失败的说明行：失败步 + reason / expected / actual。 */
function stepFailOf(entry: DashboardEntry, run: RunRow) {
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
/** 运行明细每页行数（2026-12-21：表格固定高度 + 分页，不再随报告数无限拉长）。 */
const RUNS_PAGE_SIZE = 8

/** op 分布：给定报告条目列表的 steps[] 计数，降序（同数按名稳定）。 */
function computeOps(entries: DashboardEntry[]): Array<[string, number]> {
  const opCount = new Map<string, number>()
  for (const entry of entries) {
    for (const step of (entry.report && entry.report.steps) || []) {
      const op = step.op || '?'
      opCount.set(op, (opCount.get(op) || 0) + 1)
    }
  }
  return Array.from(opCount.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
}

/** 最慢步骤（未截断）：[label, project, flow, ms] 按 ms 降序。 */
function computeSlow(entries: DashboardEntry[]): Array<[string, string, string, number]> {
  const slow: Array<[string, string, string, number]> = []
  for (const entry of entries) {
    for (const step of (entry.report && entry.report.steps) || []) {
      if (typeof step.ms !== 'number' || !Number.isFinite(step.ms)) continue
      slow.push([
        `${step.op || '?'} #${step.index}`,
        entry.project || '(未知项目)',
        flowOf(entry),
        step.ms,
      ])
    }
  }
  slow.sort((a, b) => b[3] - a[3])
  return slow
}

/**
 * 聚合看板数据。entries: [{ project, report, mtimeMs?, reportHref? }]（project 决定分组与顺序）。
 * 返回 { updated, projects, runs, ops, slow, fails, byProject }；runs 同项目内按时间新→旧。
 * byProject 给项目筛选提供各项目的 op 分布 / 最慢步骤（按项目独立聚合，不是全局 top 截断后的子集）。
 */
function aggregateDashboardData(entries: DashboardEntry[], opts: { now?: string } = {}) {
  const list: DashboardEntry[] = Array.isArray(entries) ? entries : []
  const runs: RunRow[] = list.map(runOf)
  // 项目按首次出现顺序去重（看板按项目分组）
  const projects: string[] = []
  for (const run of runs) if (run.p && !projects.includes(run.p)) projects.push(run.p)
  for (const run of runs) if (!run.p) run.p = '(未知项目)'
  if (projects.includes('(未知项目)') === false && runs.some((r) => r.p === '(未知项目)')) projects.push('(未知项目)')
  for (const run of runs) run.t = run.t || ''
  runs.sort((a, b) => {
    if (a.p !== b.p) return projects.indexOf(a.p) - projects.indexOf(b.p)
    return (b.t || '').localeCompare(a.t || '')
  })
  // 注意：runOf 已在排序前生成 stepDetails；排序只重排 runs 数组不影响字段
  // op 分布：全部报告的 steps[] 计数，降序（同数按名稳定）
  const ops = computeOps(list)
  // 最慢步骤：跨报告取前 N（label = op #index）
  const slow = computeSlow(list).slice(0, SLOW_TOP)
  // 未通过 / 挡板：env 报告带完整 envChecks；功能失败带失败步明细
  const fails: FailRow[] = []
  for (const entry of list) {
    const report = entry.report || {}
    if (report.pass) continue
    const run = runOf(entry)
    fails.push(report.env ? envFailOf(entry, run) : stepFailOf(entry, run))
  }
  // 项目维度切片（筛选视图用）：ops / slow 各自独立聚合
  const byProject: Record<string, ProjectStats> = {}
  for (const p of projects) {
    const es = list.filter((entry) => (entry.project || '(未知项目)') === p)
    byProject[p] = {
      ops: computeOps(es),
      slow: computeSlow(es).slice(0, SLOW_TOP),
    }
  }
  return {
    updated: opts.now || new Date().toISOString(),
    projects,
    runs,
    ops,
    slow,
    fails,
    byProject,
  }
}

/** 北京时间短格式（同模板 fmtT 口径：MM/DD HH:mm）。 */
function fmtTime(iso: unknown): string {
  if (!iso) return '—'
  const d = new Date(iso as string)
  if (Number.isNaN(d.getTime())) return '—'
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(d)
}

/** 秒值格式（耗时图表用）。 */
function fmtSec(sec: number): string {
  return sec >= 60 ? (sec / 60).toFixed(1) + ' min' : Number(sec).toFixed(1) + ' s'
}

/**
 * 轻量安全 Markdown → HTML（AI 迭代建议展示用；纯函数、不依赖 DOM，单源注入客户端脚本）。
 * 先整体转义 HTML 再解析，链接只放行 http(s) / 相对路径 / 锚点；支持标题、段落、粗斜体、
 * 行内代码、围栏代码块、无序 / 有序列表、引用、分隔线。
 */
function renderMarkdown(src: unknown): string {
  const esc = (s: unknown): string => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;')
  const inline = (text: string): string => {
    const codes: string[] = []
    let s = text.replace(/`([^`]+)`/g, (_m: string, code: string) => {
      codes.push(code)
      return '\u0000C' + (codes.length - 1) + '\u0000'
    })
    s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    s = s.replace(/__([^_\n]+)__/g, '<strong>$1</strong>')
    s = s.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>')
    s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m: string, label: string, url: string) => {
      const safe = /^(https?:\/\/|\/|\.\.?\/|#)/.test(url) ? url : '#'
      return '<a href="' + safe + '" target="_blank" rel="noopener">' + label + '</a>'
    })
    s = s.replace(/\u0000C(\d+)\u0000/g, (_m: string, idx: string) => '<code>' + codes[Number(idx)] + '</code>')
    return s
  }
  const lines = String(src == null ? '' : src).replace(/\r\n?/g, '\n').split('\n')
  const out: string[] = []
  let para: string[] = []
  let fence: string[] | null = null
  let list: { tag: string; items: string[] } | null = null
  let quote: string[] = []
  const flushPara = () => {
    if (para.length) { out.push('<p>' + inline(para.join(' ')) + '</p>'); para = [] }
  }
  const flushList = () => {
    if (list) { out.push('<' + list.tag + '>' + list.items.map((x) => '<li>' + inline(x) + '</li>').join('') + '</' + list.tag + '>'); list = null }
  }
  const flushQuote = () => {
    if (quote.length) { out.push('<blockquote>' + quote.map((x) => '<p>' + inline(x) + '</p>').join('') + '</blockquote>'); quote = [] }
  }
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i]
    if (/^\s*```/.test(raw)) {
      flushPara(); flushList(); flushQuote()
      if (fence === null) { fence = [] } else {
        out.push('<pre><code>' + fence.map(esc).join('\n') + '</code></pre>')
        fence = null
      }
      continue
    }
    if (fence !== null) { fence.push(raw); continue }
    if (/^\s*$/.test(raw)) { flushPara(); flushList(); flushQuote(); continue }
    const h = /^(#{1,6})\s+(.*)$/.exec(raw)
    if (h) {
      flushPara(); flushList(); flushQuote()
      const lvl = h[1].length
      out.push('<h' + lvl + '>' + inline(esc(h[2].replace(/\s+#+\s*$/, ''))) + '</h' + lvl + '>')
      continue
    }
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(raw)) {
      flushPara(); flushList(); flushQuote(); out.push('<hr>'); continue
    }
    const qm = /^\s*>\s?(.*)$/.exec(raw)
    if (qm) { flushPara(); flushList(); quote.push(esc(qm[1])); continue }
    const ulm = /^\s*[-*+]\s+(.*)$/.exec(raw)
    if (ulm) {
      flushPara(); flushQuote()
      if (!list || list.tag !== 'ul') { flushList(); list = { tag: 'ul', items: [] } }
      list.items.push(esc(ulm[1])); continue
    }
    const olm = /^\s*(\d+)[.)]\s+(.*)$/.exec(raw)
    if (olm) {
      flushPara(); flushQuote()
      if (!list || list.tag !== 'ol') { flushList(); list = { tag: 'ol', items: [] } }
      list.items.push(esc(olm[2])); continue
    }
    flushList(); flushQuote()
    para.push(esc(raw))
  }
  flushList(); flushQuote()
  if (fence !== null) out.push('<pre><code>' + (fence as string[]).map(esc).join('\n') + '</code></pre>')
  flushPara()
  return out.join('\n')
}

/* 版式基准：全宽 + 贴合 console 壳层令牌（--am-* 亮 / 暗同源）；响应式适配大屏与小屏。 */
const STYLE = `
:root {
  --bg: #f5f7fa; --surface: #ffffff; --surface2: #f0f4f8; --fg: #1f2d3d; --muted: #6b7a90;
  --line: #e6eaf2; --accent: #2f6fed; --accent-soft: rgba(47,111,237,.13);
  --good: #16a34a; --good-soft: rgba(22,163,74,.14);
  --bad: #e5484d; --bad-soft: rgba(229,72,77,.13);
  color-scheme: light;
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
    --bg: #101418; --surface: #161d26; --surface2: #1d2632; --fg: #dce3ec; --muted: #8b98a5;
    --line: #2a3542; --accent: #5a8ff7; --accent-soft: rgba(90,143,247,.16);
    --good: #3dbe7b; --good-soft: rgba(61,190,123,.15);
    --bad: #e66a6a; --bad-soft: rgba(230,106,106,.15);
    color-scheme: dark;
  }
}
:root[data-theme="dark"] {
  --bg: #101418; --surface: #161d26; --surface2: #1d2632; --fg: #dce3ec; --muted: #8b98a5;
  --line: #2a3542; --accent: #5a8ff7; --accent-soft: rgba(90,143,247,.16);
  --good: #3dbe7b; --good-soft: rgba(61,190,123,.15);
  --bad: #e66a6a; --bad-soft: rgba(230,106,106,.15);
  color-scheme: dark;
}
* { box-sizing: border-box; }
body {
  margin: 0; background: var(--bg); color: var(--fg);
  font: 14px/1.55 "Inter","PingFang SC","Microsoft YaHei",system-ui,sans-serif;
  padding: 24px 28px 48px;
}
.wrap { width: 100%; max-width: none; margin: 0; }
.mono { font-family: "JetBrains Mono", Consolas, monospace; font-variant-numeric: tabular-nums; }
h1 { font-size: 22px; margin: 0 0 4px; }
.sub { color: var(--muted); font-size: 13px; margin: 0 0 20px; }
.tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; margin-bottom: 28px; }
.tile { background: var(--surface); border: 1px solid var(--line); border-radius: 10px; padding: 14px 16px; }
.tile .k { font-size: 12px; color: var(--muted); margin-bottom: 4px; }
.tile .v { font-size: 24px; font-weight: 700; letter-spacing: -.02em; }
.tile.fail .v { color: var(--bad); }
section { margin: 0 0 28px; }
h2 { font-size: 15px; margin: 0 0 12px; }
h2 .note { font-size: 12px; font-weight: 400; color: var(--muted); margin-left: 8px; }
.tablebox { overflow-x: auto; border: 1px solid var(--line); border-radius: 10px; background: var(--surface); }
/* 运行明细表：固定高度（页高不再随报告数无限拉长）+ 表头 sticky + 页签分页 */
.runs-tablebox { height: 480px; overflow: auto; }
.runs-tablebox thead th { position: sticky; top: 0; z-index: 1; background: var(--surface); border-bottom: 1px solid var(--line); }
.runs-pager { display: flex; align-items: center; gap: 8px; margin-top: 10px; }
.pager-nums { display: inline-flex; align-items: center; gap: 4px; flex-wrap: wrap; }
.pager-num {
  font: inherit; font-size: 12px; min-width: 26px; height: 26px; padding: 0 6px;
  border-radius: 6px; border: 1px solid var(--line); background: var(--surface); color: var(--fg); cursor: pointer;
}
.pager-num:hover { border-color: var(--accent); color: var(--accent); }
.pager-num.active { border-color: transparent; background: var(--accent-soft); color: var(--accent); font-weight: 600; }
.pager-btn:disabled { opacity: .45; cursor: default; }
.pager-info { margin-left: auto; font-size: 12px; color: var(--muted); }
table { border-collapse: collapse; width: 100%; min-width: 720px; }
th, td { text-align: left; padding: 9px 14px; font-size: 13px; border-bottom: 1px solid var(--line); }
th { font-size: 11px; text-transform: uppercase; letter-spacing: .06em; color: var(--muted); white-space: nowrap; }
tr:last-child td { border-bottom: none; }
tbody tr:hover td { background: var(--accent-soft); }
tr.group td { font-size: 12px; font-weight: 650; color: var(--muted); background: var(--accent-soft); }
tr.group.feature-group td { background: var(--surface); border-left: 3px solid var(--accent); color: var(--fg); font-weight: 600; }
tr.run-row { cursor: pointer; }
tr.run-row.active td { background: var(--accent-soft); }
tr.run-row.active td:first-child { box-shadow: inset 3px 0 0 var(--accent); }
tr.step-detail-row td { padding: 0; background: var(--surface); }
tbody tr.step-detail-row:hover td { background: var(--surface); }
.step-panel { padding: 14px 16px; background: var(--surface); }
.step-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 10px; font-size: 13px; font-weight: 600; }
.step-panel .tablebox { border-radius: 8px; margin: 0; }
.step-panel .steps-table { min-width: 680px; }
.step-panel .detail { color: var(--muted); font-size: 12.5px; word-break: break-all; }
.run-desc-cell { min-width: 220px; max-width: 460px; }
.run-desc { color: var(--muted); font-size: 12px; line-height: 1.5; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.run-desc-cell .detail { color: var(--muted); font-size: 12.5px; }
td.num, th.num { text-align: right; }
/* 三张图并排等高三栏（窄屏两栏 / 单栏），图卡内超长列表自己滚，不再一条长列把页面拉歪 */
.charts { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; align-items: stretch; }
.charts > section { display: flex; flex-direction: column; min-width: 0; }
.chart { flex: 1 1 auto; min-height: 0; max-height: 420px; overflow-y: auto; display: flex; flex-direction: column; gap: 7px; background: var(--surface); border: 1px solid var(--line); border-radius: 10px; padding: 16px 18px; }
.barrow { display: grid; grid-template-columns: minmax(110px, 190px) 1fr 78px; align-items: center; gap: 10px; }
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
.toolbar { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; margin: 0 0 14px; }
.toolbar[hidden] { display: none; }
.act-btn { font: inherit; font-size: 12px; padding: 4px 10px; border-radius: 7px; border: 1px solid var(--line); background: var(--surface); color: var(--fg); cursor: pointer; }
.act-btn:hover { border-color: var(--accent); color: var(--accent); }
.act-btn:disabled { opacity: .55; cursor: default; }
.act-status { color: var(--muted); font-size: 12px; }
.filterbar { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin: 0 0 18px; }
.filter-label { font-size: 12px; color: var(--muted); margin-right: 2px; }
.filter-chip {
  display: inline-flex; align-items: center; gap: 6px; font: inherit; font-size: 12px;
  padding: 4px 12px; border-radius: 999px; border: 1px solid var(--line);
  background: var(--surface); color: var(--fg); cursor: pointer;
}
.filter-chip:hover { border-color: var(--accent); color: var(--accent); }
.filter-chip.active { border-color: transparent; background: var(--accent-soft); color: var(--accent); font-weight: 600; }
.filter-chip .count { font-size: 11px; opacity: .75; }
.filter-view[hidden] { display: none; }
.ai-box { background: var(--surface); border: 1px solid var(--line); border-radius: 10px; padding: 14px 18px; margin: 0 0 24px; }
.ai-box[hidden] { display: none; }
.ai-head { display: flex; justify-content: space-between; align-items: center; font-size: 13px; font-weight: 600; margin-bottom: 8px; }
.ai-md { font-size: 13px; line-height: 1.65; color: var(--fg); max-height: 560px; overflow: auto; }
.ai-md h1 { font-size: 18px; margin: 2px 0 10px; }
.ai-md h2 { font-size: 15px; margin: 16px 0 8px; }
.ai-md h3 { font-size: 13.5px; margin: 12px 0 6px; }
.ai-md h4 { font-size: 13px; margin: 10px 0 4px; }
.ai-md p { margin: 6px 0; }
.ai-md ul, .ai-md ol { margin: 6px 0; padding-left: 20px; }
.ai-md li { margin: 4px 0; }
.ai-md code { font-family: "JetBrains Mono", Consolas, monospace; font-size: 12px; background: var(--surface2); padding: 1px 5px; border-radius: 4px; }
.ai-md pre { background: var(--surface2); padding: 10px 12px; border-radius: 8px; overflow: auto; }
.ai-md pre code { background: transparent; padding: 0; }
.ai-md hr { border: 0; border-top: 1px solid var(--line); margin: 12px 0; }
.ai-md blockquote { margin: 8px 0; padding: 2px 0 2px 12px; border-left: 3px solid var(--accent); color: var(--muted); }
.ai-md blockquote p { margin: 4px 0; }
.ai-md a { color: var(--accent); }
.col-actions { display: none; }
body.can-manage .col-actions { display: table-cell; }
/* 未通过 / 挡板记录：固定宽度的自适应卡片列；带环境检查明细的卡缩两列（不再挤成窄高条） */
.failgrid { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 14px; align-items: start; }
.failgrid > * { min-width: 0; }
.failcard.rich { grid-column: span 2; }
@media (max-width: 860px) { .failgrid { grid-template-columns: 1fr; } .failcard.rich { grid-column: span 1; } }
.checkrow { display: flex; gap: 9px; padding: 7px 0; border-bottom: 1px solid var(--line); align-items: baseline; min-width: 0; }
.checkrow:last-child { border-bottom: none; }
.checkrow .ic { font-weight: 700; flex: 0 0 16px; }
.checkrow.ok .ic { color: var(--good); }
.checkrow.ng .ic { color: var(--bad); }
.checkrow .name { font-weight: 550; flex: 0 1 200px; min-width: 0; overflow-wrap: anywhere; }
.checkrow .hint { color: var(--muted); font-size: 12.5px; min-width: 0; flex: 1 1 120px; overflow-wrap: anywhere; }
.failcard { background: var(--surface); border: 1px solid var(--line); border-left: 3px solid var(--bad); border-radius: 10px; padding: 16px 18px; min-width: 0; overflow-wrap: anywhere; }
.fail-title { margin: 0 0 8px; }
.fail-note { margin: 0 0 6px; color: var(--muted); font-size: 13px; }
.empty { color: var(--muted); }
@media (max-width: 1180px) {
  .charts { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 760px) {
  body { padding: 14px 12px 40px; }
  h1 { font-size: 20px; }
  .charts { grid-template-columns: 1fr; }
  .failgrid { grid-template-columns: 1fr; }
  .barrow { grid-template-columns: 120px 1fr 64px; }
  .checkrow { flex-wrap: wrap; }
  .checkrow .name { flex: 1 1 100%; }
  .runs-pager { flex-wrap: wrap; }
}
`

/* 主题同步：console iframe 同源共享 localStorage（agentConsoleTheme）时跟随壳层亮暗；
   独立打开按 prefers-color-scheme 兜底。 */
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

/* 客户端脚本：项目筛选（常驻、不依赖令牌）+ 管理交互（需令牌）+ AI 总结 Markdown 渲染。
   __RENDER_MARKDOWN__ 在渲染时替换为 renderMarkdown 源码（纯函数单源）。 */
const MANAGE_JS = `
__RENDER_MARKDOWN__
(function () {
  // 项目筛选：服务端已预渲染「全部 + 各项目」视图，这里只切显隐（file:// 直开也可用）
  var filter = document.getElementById('projectFilter');
  if (filter) {
    filter.addEventListener('click', function (ev) {
      var btn = ev.target && ev.target.closest ? ev.target.closest('button[data-project-filter]') : null;
      if (!btn) return;
      var key = btn.getAttribute('data-project-filter') || '__all__';
      filter.querySelectorAll('button[data-project-filter]').forEach(function (b) {
        var on = b === btn;
        b.classList.toggle('active', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      document.querySelectorAll('[data-filter-view]').forEach(function (v) {
        v.hidden = v.getAttribute('data-filter-view') !== key;
      });
    });
  }
  // 运行明细分页：每页一个 tbody，切换只切 hidden（不改 DOM；步骤明细行随所在 tbody 隐藏）
  function setRunsPage(pager, page) {
    var scope = pager.closest('section') || document;
    var bodies = scope.querySelectorAll('tbody[data-runs-page]');
    if (!bodies.length) return;
    var max = bodies.length;
    page = Math.max(1, Math.min(max, Number(page) || 1));
    bodies.forEach(function (tb) {
      tb.hidden = Number(tb.getAttribute('data-runs-page')) !== page;
    });
    pager.querySelectorAll('[data-page-btn]').forEach(function (b) {
      var on = Number(b.getAttribute('data-page-btn')) === page;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    var prev = pager.querySelector('[data-page-prev]');
    var next = pager.querySelector('[data-page-next]');
    if (prev) prev.disabled = page <= 1;
    if (next) next.disabled = page >= max;
    pager.setAttribute('data-current-page', String(page));
    var info = pager.querySelector('[data-page-info]');
    if (info) info.textContent = page + ' / ' + max;
  }
  document.addEventListener('click', function (ev) {
    var t = ev.target;
    if (!t || !t.closest) return;
    var pager = t.closest('.runs-pager');
    if (!pager) return;
    var cur = Number(pager.getAttribute('data-current-page') || '1');
    var num = t.closest('[data-page-btn]');
    if (num) setRunsPage(pager, Number(num.getAttribute('data-page-btn')));
    else if (t.closest('[data-page-prev]')) setRunsPage(pager, cur - 1);
    else if (t.closest('[data-page-next]')) setRunsPage(pager, cur + 1);
  });
  // 运行行点选 → 下方「步骤明细」替换成该单个任务的步骤（数据随看板内嵌，file:// 也可用）
  function escHtml(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function fmtMsJs(ms) {
    var n = Number(ms) || 0;
    return n >= 60000 ? (n / 60000).toFixed(1) + ' min' : n >= 1000 ? (n / 1000).toFixed(1) + ' s' : n + ' ms';
  }
  var stepData = {};
  try {
    var sdEl = document.getElementById('stepData');
    if (sdEl) stepData = JSON.parse(sdEl.textContent || '{}');
  } catch (e) { stepData = {}; }
  function renderStepPanel(td, project, flow, rowKey, href) {
    var steps = (stepData[project] && stepData[project][rowKey]) || [];
    var rowsHtml = '';
    if (!steps.length) {
      rowsHtml = '<tr><td colspan="7" class="empty">该报告没有步骤记录。</td></tr>';
    } else {
      rowsHtml = steps.map(function (s) {
        var badge = s.ok ? '<span class="badge good">✓</span>' : '<span class="badge bad">✕</span>';
        var reason = '';
        if (!s.ok && (s.reason || s.expected !== undefined || s.actual !== undefined)) {
          var bits = [];
          if (s.reason) bits.push('reason: ' + s.reason);
          if (s.expected !== undefined) bits.push('expected: ' + JSON.stringify(s.expected));
          if (s.actual !== undefined) bits.push('actual: ' + JSON.stringify(s.actual));
          reason = bits.join(' · ');
        }
        return '<tr><td class="mono">' + escHtml(s.index) + '</td><td>' + escHtml(s.phase || '') + '</td>' +
          '<td class="mono">' + escHtml(s.op || '') + '</td><td>' + badge + '</td>' +
          '<td class="num mono">' + escHtml(fmtMsJs(s.ms)) + '</td>' +
          '<td><div class="detail">' + escHtml(s.detail || '') + '</div></td>' +
          '<td><div class="detail">' + escHtml(reason) + '</div></td></tr>';
      }).join('');
    }
    var linkHtml = href
      ? '<a class="more step-report" href="' + escHtml(href) + '" target="_blank" rel="noopener">完整报告↗</a>'
      : '';
    td.innerHTML = '<div class="step-panel">' +
      '<div class="step-head"><span class="step-title">步骤明细 · ' + escHtml(project) + ' / ' + escHtml(flow) + ' · ' + steps.length + ' 步</span>' + linkHtml + '</div>' +
      '<div class="tablebox"><table class="steps-table"><thead><tr><th>#</th><th>phase</th><th>op</th><th>结果</th><th class="num">耗时</th><th>detail</th><th>失败原因</th></tr></thead>' +
      '<tbody>' + rowsHtml + '</tbody></table></div></div>';
  }
  document.addEventListener('click', function (ev) {
    var t = ev.target;
    if (!t || !t.closest) return;
    if (t.closest('a,button')) return;
    var tr = t.closest('tr.run-row');
    if (!tr) return;
    var view = tr.closest('.filter-view');
    if (!view) return;
    var wasActive = tr.classList.contains('active');
    view.querySelectorAll('tr.run-row.active').forEach(function (r) { r.classList.remove('active'); });
    view.querySelectorAll('tr.step-detail-row').forEach(function (r) { r.remove(); });
    if (wasActive) return; // 再点一次同一行 = 收起
    tr.classList.add('active');
    var row = document.createElement('tr');
    row.className = 'step-detail-row';
    var td = document.createElement('td');
    td.colSpan = tr.children.length || 8;
    row.appendChild(td);
    tr.parentNode.insertBefore(row, tr.nextSibling);
    var hrefEl = tr.querySelector('a.more');
    renderStepPanel(td, tr.getAttribute('data-project') || '', tr.getAttribute('data-flow') || '', tr.getAttribute('data-run-key') || '', hrefEl ? hrefEl.getAttribute('href') : '');
  });
  if (document.body.hasAttribute('data-read-only') || !/^https?:$/.test(location.protocol)) return;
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
      if (!window.confirm('删除 ' + project + ' / ' + flow + ' 的冒烟报告源（该场景全部报告版本及产物目录）？')) return;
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
            if (out) out.innerHTML = renderMarkdown(pb.final || '（无输出）');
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
function barRow(label: string, value: number, maxValue: number, fmtVal: (v: number) => string, tip: string): string {
  const pct = maxValue > 0 ? Math.max(2, Math.round((value / maxValue) * 100)) : 2
  return `<div class="barrow" title="${escapeHtml(tip)}">
      <div class="lbl">${escapeHtml(label)}</div>
      <div class="track"><div class="fill" style="width:${pct}%"></div></div>
      <div class="val mono">${escapeHtml(fmtVal(value))}</div></div>`
}

function badgeFor(run: RunRow): string {
  if (run.env) return '<span class="badge bad">✕ 环境挡板</span>'
  return run.pass ? '<span class="badge good">✓ 通过</span>' : '<span class="badge bad">✕ 失败</span>'
}

/** 运行明细展示顺序：同项目内所属功能的运行连续成组（放在该功能首次出现的位置），未归功能的行保持原顺序。 */
function groupRunsByFeature(runs: RunRow[]): GroupRow[] {
  const out: GroupRow[] = []
  const emitted = new Set<string>()
  for (const run of runs) {
    if (!run.feature) { out.push(run); continue }
    const key = JSON.stringify([run.p, run.featureId])
    if (emitted.has(key)) continue
    emitted.add(key)
    const members = runs.filter((x) => x.p === run.p && x.featureId === run.featureId)
    out.push({ ...members[0], _featureStart: true, _featureCount: members.length, _featureSteps: members.reduce((s: number, x) => s + x.steps, 0) })
    for (let i = 1; i < members.length; i += 1) out.push(members[i])
  }
  return out
}

/** 视图内四块内容（tiles / 运行明细 / 三张图 / 未通过）——「全部」与各项目视图共用。 */
function renderViewContent(view: View, first: boolean, emptyHint?: string): string {
  const runs: RunRow[] = view.runs
  const totalSteps = runs.reduce((s: number, r) => s + r.steps, 0)
  const totalMs = runs.reduce((s: number, r) => s + r.ms, 0)
  const passN = runs.filter((r) => r.pass).length
  const envN = runs.filter((r) => r.env).length
  const id = (name: string) => (first ? ` id="${name}"` : '')

  const tiles = `<div class="tiles"${id('tiles')}>${[
    ['总运行', runs.length, ''], ['通过', passN, ''], ['环境挡板', envN, 'fail'],
    ['总步骤', totalSteps, ''], ['累计耗时', Math.round(totalMs / 1000) + ' s', ''],
  ].map(([k, v, c]) => `<div class="tile ${c}"><div class="k">${escapeHtml(k)}</div><div class="v mono">${escapeHtml(String(v))}</div></div>`).join('')}</div>`

  // 运行明细分页：每页最多 RUNS_PAGE_SIZE 行（页内按项目变化补组头），
  // 每个页面一个 tbody；表格容器固定高度，页签切换只切 hidden（2026-12-21）。
  let runPages: string[]
  if (!runs.length) {
    runPages = [`<tr><td colspan="8" class="empty">${escapeHtml(emptyHint || '暂无报告——先在任一项目跑 npm run smoke 再聚合。')}</td></tr>`]
  } else {
    runPages = []
    let cur: string[] = []
    let count = 0
    let lastP: string | null = null
    let lastFeature: string | null = null
    for (const r of groupRunsByFeature(runs)) {
      if (count >= RUNS_PAGE_SIZE) {
        runPages.push(cur.join(''))
        cur = []
        count = 0
        lastP = null
        lastFeature = null
      }
      if (r.p !== lastP) {
        const rs = runs.filter((x) => x.p === r.p)
        cur.push(`<tr class="group"><td colspan="8">${escapeHtml(r.p)} · ${rs.length} 条 · 步骤 ${rs.reduce((s: number, x) => s + x.steps, 0)}</td></tr>`)
        lastP = r.p
        lastFeature = null
      }
      if (r.feature && lastFeature !== r.featureId) {
        const countN = r._featureCount != null ? r._featureCount : runs.filter((x) => x.p === r.p && x.featureId === r.featureId).length
        const stepsN = r._featureSteps != null ? r._featureSteps : runs.filter(x => x.p === r.p && x.featureId === r.featureId).reduce((sum, x) => sum + x.steps, 0)
        const fLink = r.featureHref ? ` <a class="more" href="${escapeHtml(r.featureHref)}">功能报告↗</a>` : ''
        cur.push(`<tr class="group feature-group" data-feature="${escapeHtml(r.feature)}" data-feature-id="${escapeHtml(r.featureId)}"><td colspan="8">功能：${escapeHtml(r.feature)} · ${countN} 条 · 步骤 ${stepsN}${fLink}</td></tr>`)
        lastFeature = r.featureId
      } else if (!r.feature) {
        lastFeature = null
      }
      const link = r.href ? ` <a class="more" href="${escapeHtml(r.href)}">报告↗</a>` : ''
      const netChain = r.netChain ? `<div class="detail mono net-chain">请求时序：${escapeHtml(r.netChain)}</div>` : ''
      const descText = r.description || r.expected || ''
      const descCell = descText
        ? `<td class="run-desc-cell" data-label="内容介绍"><div class="run-desc" title="${escapeHtml(descText)}">${escapeHtml(descText)}</div></td>`
        : '<td class="run-desc-cell" data-label="内容介绍"><span class="detail">—</span></td>'
      const typeChips = (r.types || []).length
        ? ` <span class="badge">${(r.types || []).map((t: string) => escapeHtml(t)).join(' / ')}</span>` : ''
      const datasetChip = r.datasets && r.datasets.total
        ? ` <span class="badge" title="数据档（use 溯源逐档跑）">档 ${r.datasets.passed}/${r.datasets.total}</span>` : ''
      cur.push(`<tr class="run-row" data-project="${escapeHtml(r.p)}" data-flow="${escapeHtml(r.flow)}" data-run-key="${escapeHtml(r.rowKey)}" title="点击查看步骤明细">
    <td class="mono">${escapeHtml(r.flow)}${typeChips}${datasetChip}${link}${netChain}</td>${descCell}<td>${escapeHtml(r.mode)}</td>
    <td>${badgeFor(r)}</td>
    <td class="num mono">${r.steps}</td><td class="num mono">${escapeHtml(fmtMs(r.ms))}</td><td class="mono">${escapeHtml(fmtTime(r.t))}</td>
    <td class="col-actions"><button type="button" class="act-btn del-btn" data-project="${escapeHtml(r.p)}" data-flow="${escapeHtml(r.flow)}"${r.manageable ? '' : ' disabled title="报告路径不唯一或不符合管理 ID 约定，仅可查看"'}>删除</button></td></tr>`)
      count += 1
    }
    if (cur.length) runPages.push(cur.join(''))
  }
  const tbodies = runPages
    .map((rowsHtml, i) => `<tbody data-runs-page="${i + 1}"${i ? ' hidden' : ''}>${rowsHtml}</tbody>`)
    .join('')
  const pagerHtml = runPages.length > 1
    ? `<div class="runs-pager" data-current-page="1">
      <button type="button" class="act-btn pager-btn" data-page-prev disabled>‹ 上一页</button>
      <span class="pager-nums">${runPages.map((_, i) => `<button type="button" class="pager-num${i === 0 ? ' active' : ''}" data-page-btn="${i + 1}" aria-pressed="${i === 0 ? 'true' : 'false'}">${i + 1}</button>`).join('')}</span>
      <button type="button" class="act-btn pager-btn" data-page-next${runPages.length <= 1 ? ' disabled' : ''}>下一页 ›</button>
      <span class="pager-info mono" data-page-info>1 / ${runPages.length}</span>
    </div>`
    : ''
  const table = `<section><h2>运行明细 <span class="note">按项目分组，时间为北京时间 · 点击运行行查看该任务的步骤明细</span></h2>
    <div class="tablebox runs-tablebox"><table${id('tbl')}>
      <thead><tr><th>Flow</th><th>内容介绍</th><th>模式</th><th>结果</th><th class="num">步骤数</th><th class="num">耗时</th><th>运行时间</th><th class="col-actions">操作</th></tr></thead>
      ${tbodies}
    </table></div>
    ${pagerHtml}
  </section>`

  // 耗时图：秒；环境挡板 0 步退出无意义（ms 极小）→ 仅保留 ms>1000 的 env 行（同模板口径）
  const durData = runs
    .filter((r) => !r.env || r.ms > 1000)
    .map((r) => ({ label: `${r.flow} · ${r.p}`, sec: r.ms / 1000, tip: `${r.flow}（${r.p}）：${fmtSec(r.ms / 1000)}` }))
    .sort((a, b) => b.sec - a.sec)
  const durMax = Math.max(0, ...durData.map((d) => d.sec))
  const durHtml = durData.length
    ? durData.map((d) => barRow(d.label, d.sec, durMax, fmtSec, d.tip)).join('')
    : '<p class="empty">暂无数据。</p>'

  const ops: ProjectStats["ops"] = view.ops || []
  const opMax = Math.max(0, ...ops.map((d) => d[1]))
  const opHtml = ops.length
    ? ops.map((d) => barRow(d[0], d[1], opMax, (v: number) => String(v), d[0])).join('')
    : '<p class="empty">暂无数据。</p>'

  const slow: ProjectStats["slow"] = view.slow || []
  const slowMax = Math.max(0, ...slow.map((d) => d[3]))
  const slowHtml = slow.length
    ? slow.map((d) => {
      const label = `${d[0]} · ${d[2] ? d[2] + '/' : ''}${d[1]}`
      return barRow(label, d[3], slowMax, (v: number) => v + ' ms', `${d[1]}/${d[2]} ${d[0]}：${d[3]} ms`)
    }).join('')
    : '<p class="empty">暂无数据。</p>'

  const fails: FailRow[] = view.fails || []
  const failHtml = fails.length
    ? '<div class="failgrid">' + fails.map((f) => `
  <div class="failcard${(f.checks || []).length ? ' rich' : ''}" data-project="${escapeHtml(f.project)}">
    <p class="fail-title"><span class="mono">${escapeHtml(f.project)} / ${escapeHtml(f.flow)}</span> · ${escapeHtml(fmtTime(f.t))}</p>
    <p class="fail-note">${escapeHtml(f.note)}</p>
    ${(f.checks || []).map(([n, ok, h]: [string, boolean, string]) => `<div class="checkrow ${ok ? 'ok' : 'ng'}"><span class="ic">${ok ? '✓' : '✕'}</span><span class="name">${escapeHtml(n)}</span><span class="hint">${escapeHtml(h)}</span></div>`).join('')}
  </div>`).join('') + '</div>'
    : '<p class="empty">当前无未通过记录。</p>'

  return `${tiles}
  ${table}
  <div class="charts">
    <section><h2>单次运行耗时 <span class="note">秒；Electron 真机线含启动</span></h2><div class="chart"${id('durChart')}>${durHtml}</div></section>
    <section><h2>步骤操作分布</h2><div class="chart"${id('opChart')}>${opHtml}</div></section>
    <section><h2>最慢步骤 <span class="note">单步毫秒</span></h2><div class="chart"${id('slowChart')}>${slowHtml}</div></section>
  </div>
  <section><h2>未通过 / 挡板记录</h2><div${id('failcard')}>${failHtml}</div></section>`
}

export interface DashboardRenderOptions {
  emptyHint?: string
  title?: string
  sub?: string
  extraHtml?: string
  readOnly?: boolean
}

/**
 * 渲染看板 HTML（双主题自包含单文件）。data = aggregateDashboardData 的返回值。
 * opts.emptyHint：runs 为空时的占位文案（CLI 会按 roots 提示怎么跑出数据）。
 * opts.title（缺省「冒烟数据看板」）/ opts.sub（缺省副标题文案）/ opts.extraHtml（可信 HTML，追加在末尾板块之后）：
 *   MCP 本机报告页服务复用本渲染器做「报告列表首页」时用（title 带项目名、extraHtml 放功能级报告链接）。
 */
function renderDashboardHtml(data: ReturnType<typeof aggregateDashboardData>, opts: DashboardRenderOptions = {}): string {
  const runs: RunRow[] = data.runs || []
  const projects: string[] = data.projects || []
  const fails: FailRow[] = data.fails || []
  const heading = opts.title ? String(opts.title) : '冒烟数据看板'
  const subText = opts.sub !== undefined
    ? String(opts.sub)
    : `fast-smoke flow 运行记录 · 更新于 ${fmtTime(data.updated)} · 来源：各项目 smoke-out/ 报告（不入库）`
  const sub = escapeHtml(subText)
  const extraHtml = typeof opts.extraHtml === 'string' ? opts.extraHtml : ''

  // 视图：「全部项目」+ 每个项目各一份（仅多项目时生成项目视图）；筛选只切 hidden
  const views: View[] = [{ key: '__all__', runs, projects, ops: data.ops || [], slow: data.slow || [], fails }]
  if (projects.length > 1) {
    for (const p of projects) {
      const bp = (data.byProject && data.byProject[p]) || {}
      views.push({
        key: p,
        runs: runs.filter((r) => r.p === p),
        projects: [p],
        ops: bp.ops || [],
        slow: bp.slow || [],
        fails: fails.filter((f) => f.project === p),
      })
    }
  }

  const filterHtml = projects.length > 1
    ? `<div class="filterbar" id="projectFilter" role="group" aria-label="项目筛选">
    <span class="filter-label">项目筛选</span>
    <button type="button" class="filter-chip active" data-project-filter="__all__" aria-pressed="true">全部项目 <span class="count">${runs.length}</span></button>
    ${projects.map((p) => `<button type="button" class="filter-chip" data-project-filter="${escapeHtml(p)}" aria-pressed="false">${escapeHtml(p)} <span class="count">${runs.filter((r) => r.p === p).length}</span></button>`).join('\n    ')}
  </div>`
    : ''

  const viewsHtml = views.map((v, idx) => `<div class="filter-view" data-filter-view="${escapeHtml(v.key)}"${idx ? ' hidden' : ''}>
${renderViewContent(v, idx === 0, opts.emptyHint)}
</div>`).join('\n')

  // 步骤明细数据：按项目 → flow 内嵌 JSON（< 转义防 </script> 逃逸）
  const stepData: Record<string, Record<string, RunRow["stepDetails"]>> = Object.create(null)
  for (const r of runs) {
    if (!stepData[r.p]) stepData[r.p] = Object.create(null)
    stepData[r.p][r.rowKey] = r.stepDetails || []
  }
  const stepDataJson = JSON.stringify(stepData).replace(/</g, '\\u003c')
  const manageJs = MANAGE_JS.replace('__RENDER_MARKDOWN__', renderMarkdown.toString())

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${escapeHtml(heading)}</title>
<script>${THEME_JS}</script>
<style>${STYLE}</style>
</head>
<body${opts.readOnly ? ' data-read-only' : ''}>
<div class="wrap">
  <h1>${escapeHtml(heading)}</h1>
  <p class="sub" id="sub">${sub}</p>
  <div class="toolbar" id="manageBar" hidden>
    <button type="button" id="btn-rebuild" class="act-btn">⟳ 重新聚合</button>
    <button type="button" id="btn-summarize" class="act-btn">🤖 AI 总结</button>
    <span id="manageStatus" class="act-status"></span>
  </div>
  ${filterHtml}
  <div class="ai-box" id="aiBox" hidden>
    <div class="ai-head"><span>AI 迭代优化建议</span><button type="button" id="btn-ai-close" class="act-btn">收起</button></div>
    <div id="aiOut" class="ai-md"></div>
  </div>
  ${viewsHtml}
  ${extraHtml}
</div>
<script type="application/json" id="stepData">${stepDataJson}</script>
<script>${manageJs}</script>
</body>
</html>`
}

export { aggregateDashboardData, renderDashboardHtml, renderMarkdown, fmtTime, runOf }
