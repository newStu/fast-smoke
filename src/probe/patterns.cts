/**
 * 场景探测 probe —— 模式归类（场景探测方案 F1，纯函数 node --test 直测：DOM 证据进 —— 模式清单出）。
 * 14 个模式（13 基础 + poll-status 拍板追加）：每条输出 { id, confidence, matches, recipes }——
 * confidence 是**建议**不是事实（方案红线）：high = 显式语义（role / type / testid），medium = 通用启发
 * （类名 / 文案），low = 兜底 nth / 纯类名猜。选择器最终以 --dry-run 验证为准。
 * recipes 字段挂 F2 配方库的配方 id（配方增删要同步本文件与 recipes 数据、smoke-case families 三处——防漂移测试锁）。
 */

import type { ProbeControlEvidence, ProbeEvidence, ProbeStructEvidence } from './domEvidence.cjs'
import { buildSelectorCandidates, nthFallbackSelector, isInputLike, type SelectorCandidate } from './selector.cjs'

export type ProbeConfidence = 'high' | 'medium' | 'low'

export interface ProbeMatch {
  selector: string
  tag: string
  /** 可见文本摘要（≤40 字，人读用） */
  text: string
  /** 该选择器的候选构建方式（溯源 / 测试断言用） */
  kind: 'text' | 'testid' | 'id' | 'css' | 'nth'
}

export interface ProbePattern {
  id: string
  confidence: ProbeConfidence
  matches: ProbeMatch[]
  /** 挂的配方 id（F2 配方库；P1 只挂 id 不内联模板） */
  recipes: string[]
}

/** 每模式 matches 上限（控制 probe.json / stdout 体积；长列表页不刷屏） */
const MAX_MATCHES = 8
/** input-text 匹配的文本类 type 集合（password / search / email 等各自成族或归搜索族） */
const TEXT_INPUT_TYPES = new Set(['text', 'tel', 'url'])

interface ControlWithSelector {
  control: ProbeControlEvidence
  candidates: SelectorCandidate[]
  nthSelector: string
  textDup: number
}

/**
 * 归类主入口。`cssCounts`：runProbe 页内回查的 CSS 候选 matchCount 表（selector → count）；
 * 缺省（纯函数单测）按 {} 处理——CSS 候选当唯一处理（单测的 fixture 是小样本，等价于唯一）。
 */
function classifyProbeEvidence(evidence: ProbeEvidence, cssCounts?: Record<string, number>): ProbePattern[] {
  const counts = cssCounts || {}
  // 预处理：每个控件带候选列表 + 同文重复数
  const textDupMap = new Map<string, number>()
  for (const control of evidence.controls) {
    const key = control.text
    if (key) textDupMap.set(key, (textDupMap.get(key) || 0) + 1)
  }
  const enriched: ControlWithSelector[] = evidence.controls.map((control) => {
    const candidates = buildSelectorCandidates(control, control.text ? (textDupMap.get(control.text) || 1) : 1)
    return {
      control,
      candidates,
      nthSelector: nthFallbackSelector(control),
      textDup: control.text ? (textDupMap.get(control.text) || 1) : 1,
    }
  })

  /** 按候选优先级取第一个唯一候选（CSS 候选按 cssCounts 验唯一；text= 候选已按 textDup 过滤）；全不唯一退 nth。 */
  function pick(item: ControlWithSelector, opts: { cssOnly?: boolean } = {}): ProbeMatch {
    const pickCandidate = (candidate: SelectorCandidate): boolean => {
      if (opts.cssOnly && candidate.kind !== 'css') return false
      if (candidate.kind === 'text') return item.textDup === 1
      const count = counts[candidate.selector]
      return count === undefined || count === 1
    }
    const found = item.candidates.find(pickCandidate)
    if (found) return { selector: found.selector, tag: item.control.tag, text: item.control.text.slice(0, 40), kind: found.kind }
    return { selector: item.nthSelector, tag: item.control.tag, text: item.control.text.slice(0, 40), kind: 'nth' }
  }

  /** 控件过滤器快捷方式 */
  const by = (pred: (c: ProbeControlEvidence) => boolean) => enriched.filter((item) => !item.control.disabled && pred(item.control))

  const patterns: ProbePattern[] = []
  const structs: ProbeStructEvidence = evidence.structs
  const hasHint = (hints: string[]) => hints.length > 0

  // ── input-text：文本 / 电话 / URL 输入 + textarea（contenteditable 不在这里——那是 input-rich）
  const textInputs = by((c) => (c.tag === 'textarea' && !c.contentEditable) || (c.tag === 'input' && !!c.type && TEXT_INPUT_TYPES.has(c.type) && !c.contentEditable))
  if (textInputs.length) {
    patterns.push({ id: 'input-text', confidence: 'high', matches: textInputs.slice(0, MAX_MATCHES).map((item) => pick(item)), recipes: ['input-text-basics', 'input-ime-composition'] })
  }

  // ── input-rich：contenteditable（不与 input-text 重复报）
  const rich = by((c) => c.contentEditable)
  if (rich.length) {
    patterns.push({ id: 'input-rich', confidence: 'high', matches: rich.slice(0, MAX_MATCHES).map((item) => pick(item)), recipes: ['input-rich-typing'] })
  }

  // ── select：原生 select / role=combobox
  const selects = by((c) => c.tag === 'select' || c.role === 'combobox')
  if (selects.length) {
    patterns.push({ id: 'select', confidence: 'high', matches: selects.slice(0, MAX_MATCHES).map((item) => pick(item)), recipes: ['select-change-trigger'] })
  }

  // ── tab-switch：role=tab 显式（high）；分段按钮启发（medium，暂不收——互斥 active 组的页内判定易误报，宁漏勿误）
  const tabs = by((c) => c.role === 'tab')
  if (tabs.length || structs.tabCount > 0) {
    patterns.push({ id: 'tab-switch', confidence: 'high', matches: tabs.slice(0, MAX_MATCHES).map((item) => pick(item)), recipes: ['tab-switch-competition', 'tab-switch-basic'] })
  }

  // ── dialog：现开弹窗（high）；弹层语义触发按钮（low，等 deep probe 再点开验）
  // 现开弹窗里的控件已按普通控件出在各模式，这里只登记模式本身（matches 空）
  if (structs.dialogCount > 0) {
    patterns.push({ id: 'dialog', confidence: 'high', matches: [], recipes: ['dialog-open-esc-mask', 'dialog-focus-cycle'] })
  } else if (hasHint(structs.dialogTriggerTexts)) {
    patterns.push({ id: 'dialog', confidence: 'low', matches: [], recipes: ['dialog-open-esc-mask'] })
  }

  // ── upload：input[type=file]（high）；dropzone 类名启发暂不做（误报高）
  const uploads = by((c) => c.tag === 'input' && c.type === 'file')
  if (uploads.length) {
    patterns.push({ id: 'upload', confidence: 'high', matches: uploads.slice(0, MAX_MATCHES).map((item) => pick(item)), recipes: ['upload-success-fail'] })
  }

  // ── form-validate：form 含 required（high）；匹配提交按钮（form 内 button / input[type=submit]）
  if (structs.formRequiredCount > 0) {
    const submits = by((c) => c.inForm && (c.tag === 'button' || (c.tag === 'input' && c.type === 'submit')))
    patterns.push({ id: 'form-validate', confidence: 'high', matches: submits.slice(0, MAX_MATCHES).map((item) => pick(item)), recipes: ['input-text-required-submit', 'submit-double-click-guard', 'form-mock-500-error'] })
  }

  // ── table-sort：可见 table + 表头（high）；匹配表头排序入口（表头单元格本身，配方用 click + 断言序变化）
  if (structs.tableCount > 0) {
    // 表头单元格不在 controls 里（非交互元素），matches 给 table 容器的 th 文本建议（css 用 th 文本 text=）
    const matches: ProbeMatch[] = structs.tableHeaderTexts.slice(0, MAX_MATCHES).map((text) => ({ selector: 'text=' + text, tag: 'th', text, kind: 'text' as const }))
    patterns.push({ id: 'table-sort', confidence: 'high', matches, recipes: ['table-sort-toggle'] })
  }

  // ── list-lazy：长列表子节点阈值（≥50 high，≥20 medium）
  if (structs.maxListChildren >= 50) {
    patterns.push({ id: 'list-lazy', confidence: 'high', matches: [], recipes: ['list-lazy-scroll-count', 'large-list-render'] })
  } else if (structs.maxListChildren >= 20) {
    patterns.push({ id: 'list-lazy', confidence: 'medium', matches: [], recipes: ['list-lazy-scroll-count'] })
  }

  // ── search-debounce：type=search / role=searchbox / 搜索语义 placeholder·aria（high）
  const searchInputs = by((c) => {
    const hint = (c.placeholder || '') + (c.ariaLabel || '')
    return c.tag === 'input' && (c.type === 'search' || /搜索|search/i.test(hint))
  })
  if (searchInputs.length) {
    patterns.push({ id: 'search-debounce', confidence: 'high', matches: searchInputs.slice(0, MAX_MATCHES).map((item) => pick(item)), recipes: ['search-debounce-count'] })
  }

  // ── date-picker：type=date / 日历语义（high；类名启发 medium 已并入 hints 收集）
  const dateInputs = by((c) => c.tag === 'input' && c.type === 'date')
  if (dateInputs.length || hasHint(structs.dateHints)) {
    patterns.push({
      id: 'date-picker',
      confidence: dateInputs.length ? 'high' : 'medium',
      matches: dateInputs.slice(0, MAX_MATCHES).map((item) => pick(item)),
      recipes: ['date-pick-boundary'],
    })
  }

  // ── checkbox-group：≥3 个 checkbox + 至少一个「全选」语义主控（aria-label / 文本）
  const checkboxes = by((c) => (c.tag === 'input' && c.type === 'checkbox') || c.role === 'checkbox')
  const master = checkboxes.find((item) => /全选|select all|反选/i.test((item.control.ariaLabel || '') + (item.control.text || '')))
  if (checkboxes.length >= 3 && master) {
    patterns.push({
      id: 'checkbox-group',
      confidence: 'high',
      matches: [pick(master), ...checkboxes.filter((item) => item !== master).slice(0, MAX_MATCHES - 1).map((item) => pick(item))],
      recipes: ['checkbox-select-all-indeterminate'],
    })
  }

  // ── pagination：分页控件启发样本（medium——类名启发误报可能，配方运行期验证）
  if (hasHint(structs.pagerTexts)) {
    const pageButtons = by((c) => /上一页|下一页|prev|next/i.test((c.text || '') + (c.ariaLabel || '')))
    patterns.push({
      id: 'pagination',
      confidence: pageButtons.length ? 'medium' : 'low',
      matches: pageButtons.slice(0, MAX_MATCHES).map((item) => pick(item)),
      recipes: ['pagination-state-keep', 'reload-state-keep'],
    })
  }

  // ── poll-status：progressbar / meter role（high）；progress·spinner 类名 / 「进行中·处理中」文案（medium）；
  // 纯 loading·skeleton 类名不收（宁漏勿误，拍板记录）
  if (structs.pollTexts.length) {
    const rolePoll = by((c) => c.role === 'progressbar' || c.role === 'meter')
    patterns.push({
      id: 'poll-status',
      confidence: rolePoll.length ? 'high' : 'medium',
      matches: rolePoll.slice(0, MAX_MATCHES).map((item) => pick(item)),
      recipes: ['poll-until-done'],
    })
  }

  // ── combobox：带 aria-autocomplete 或自动补全语义的输入/组合框（区别于普通 select）
  const comboboxes = by((c) => (c.role === 'combobox' && !!c.ariaAutocomplete) || !!c.ariaAutocomplete)
  if (comboboxes.length) {
    patterns.push({ id: 'combobox', confidence: 'high', matches: comboboxes.slice(0, MAX_MATCHES).map((item) => pick(item)), recipes: ['combobox-trigger-select-close'] })
  }

  // ── download：带 download 属性或导出/下载语义按钮
  const downloads = by((c) => !!c.hasDownload || /导出|下载|export|download/i.test((c.text || '') + (c.ariaLabel || '')))
  if (downloads.length || hasHint(structs.downloadHints || [])) {
    patterns.push({
      id: 'download',
      confidence: downloads.some((d) => d.control.hasDownload) ? 'high' : 'medium',
      matches: downloads.slice(0, MAX_MATCHES).map((item) => pick(item)),
      recipes: ['export-download-verify'],
    })
  }

  // ── multi-tab：target=_blank 外链 / 新页签入口
  const blankLinks = by((c) => !!c.targetBlank)
  if (blankLinks.length || (structs.blankLinkCount || 0) > 0) {
    patterns.push({ id: 'multi-tab', confidence: 'high', matches: blankLinks.slice(0, MAX_MATCHES).map((item) => pick(item)), recipes: ['open-new-tab-and-return'] })
  }

  // ── drag-drop：显式 draggable="true" 元素
  const draggables = by((c) => !!c.draggable)
  if (draggables.length || (structs.draggableCount || 0) > 0) {
    patterns.push({ id: 'drag-drop', confidence: 'high', matches: draggables.slice(0, MAX_MATCHES).map((item) => pick(item)), recipes: ['drag-sort-reorder'] })
  }

  // ── clipboard：复制语义按钮
  const copyBtns = by((c) => /复制|copy/i.test((c.text || '') + (c.ariaLabel || '')))
  if (copyBtns.length || hasHint(structs.copyHints || [])) {
    patterns.push({ id: 'clipboard', confidence: 'medium', matches: copyBtns.slice(0, MAX_MATCHES).map((item) => pick(item)), recipes: ['copy-to-clipboard-verify'] })
  }

  // ── crud-confirm：删除/移除语义按钮
  const deleteBtns = by((c) => /删除|移除|delete|remove/i.test((c.text || '') + (c.ariaLabel || '')))
  if (deleteBtns.length || hasHint(structs.deleteHints || [])) {
    patterns.push({ id: 'crud-confirm', confidence: 'medium', matches: deleteBtns.slice(0, MAX_MATCHES).map((item) => pick(item)), recipes: ['delete-confirm-cancel-exec'] })
  }

  // ── iframe：可见 iframe 嵌入
  if ((structs.iframeCount || 0) > 0) {
    patterns.push({ id: 'iframe', confidence: 'high', matches: [], recipes: ['iframe-interaction-basic'] })
  }

  return patterns
}

export { classifyProbeEvidence, TEXT_INPUT_TYPES, MAX_MATCHES }
