/**
 * 场景探测 probe —— 页内 DOM 证据收集（场景探测方案 F1）。
 * 本模块导出的 `collectDomEvidence` 会被整函数序列化后注入页面执行（page.evaluate(fn)）：
 * **自包含**——不许 import、不许引用模块级常量 / 外部闭包（同 textSelector 的注入纪律）；
 * TS 类型标注会在编译时剥离，不影响注入文本的可执行性。
 *
 * 只读红线（方案约束）：不点击、不导航、不改页面状态、不读输入框的 value（敏感面，探测不需要）；
 * 采集上限：交互元素 ≤400 个（超长列表页防 DOM 扫描爆内存，patterns 侧的懒加载启发按子节点数不按明细）。
 */

/** 单个交互元素证据（字段是 selector 构建与模式归类的全部原料） */
export interface ProbeControlEvidence {
  tag: string
  type: string | null
  role: string | null
  id: string | null
  testid: string | null
  name: string | null
  placeholder: string | null
  ariaLabel: string | null
  /** 可见文本摘要（trim + 折叠空白，≤80 字；输入类通常为空） */
  text: string
  contentEditable: boolean
  disabled: boolean
  required: boolean
  /** 是否处于 form 内（表单校验族用） */
  inForm: boolean
  /** 同类序号：同 tag+type 的可见交互元素里的序号（「同类输入 strict 歧义」兜底 nth 用） */
  nth: number
  /** 可选扩展特征（阶段二新模式识别用；旧 fixture 缺省不影响兼容） */
  targetBlank?: boolean
  hasDownload?: boolean
  draggable?: boolean
  ariaAutocomplete?: string | null
}

export interface ProbeStructEvidence {
  /** role=tab / role=tablist 计数与样本文本 */
  tabCount: number
  tabTexts: string[]
  /** 现开弹窗（可见 role=dialog / 常见弹层容器类名）计数 */
  dialogCount: number
  /** 带弹层语义类名 / aria 的按钮样本（弹窗族「现关」启发） */
  dialogTriggerTexts: string[]
  /** 可见 table / role=grid 计数与表头单元格样本 */
  tableCount: number
  tableHeaderTexts: string[]
  /** 含 required 控件的 form 计数 */
  formRequiredCount: number
  /** 分页控件启发样本（类名 / data-* / 上一页·下一页语义） */
  pagerTexts: string[]
  /** 最长列表容器直接子节点数（懒加载族阈值启发） */
  maxListChildren: number
  /** 日期语义：type=date 输入 / 日历语义类名样本 */
  dateHints: string[]
  /** 搜索语义：type=search / placeholder·aria 含搜索/search 样本 */
  searchHints: string[]
  /** 轮询语义：progressbar/meter role、progress·spinner·loading 类名、「进行中/处理中」文案样本 */
  pollTexts: string[]
  /** 可选结构扩展（阶段二新模式用；旧 fixture 缺省安全降级） */
  iframeCount?: number
  draggableCount?: number
  blankLinkCount?: number
  downloadHints?: string[]
  copyHints?: string[]
  deleteHints?: string[]
}

export interface ProbeEvidence {
  url: string
  title: string
  controls: ProbeControlEvidence[]
  structs: ProbeStructEvidence
}

/**
 * 页内扫描函数（自包含，evaluate 注入执行）：收集交互元素证据 + 结构信号。
 * 注意：本函数体 **不许引用任何模块级符号**（见文件头纪律）。
 */
function collectDomEvidence(): ProbeEvidence {
  const MAX_CONTROLS = 400
  const collapse = (value: any): string => String(value == null ? '' : value).replace(/\s+/g, ' ').trim()
  const clip = (value: string, n: number): string => (value.length > n ? value.slice(0, n) : value)

  const isVisible = (el: Element): boolean => {
    // offsetParent 对 fixed 定位容器里的元素会返回 null，补 getClientRects 兜底；display:none 元素两处都空
    if ((el as HTMLElement).offsetParent !== null) return true
    return el.getClientRects().length > 0
  }

  const controls: ProbeControlEvidence[] = []
  const nthCounter: Record<string, number> = {}
  const selector = 'a[href], button, input, textarea, select, [role=button], [role=tab], [role=option], [role=combobox], [role=checkbox], [role=switch], [role=menuitem], [contenteditable="true"], [onclick]'
  const nodes = document.querySelectorAll(selector)
  for (const el of Array.from(nodes)) {
    if (!isVisible(el)) continue
    if (controls.length >= MAX_CONTROLS) break
    const htmlEl = el as HTMLElement
    const tag = el.tagName.toLowerCase()
    const type = tag === 'input' ? (el.getAttribute('type') || 'text').toLowerCase() : null
    // 同类序号键：tag + type（input text 与 input checkbox 分别计数，nth 兜底才对得上「第几个同类输入」）
    const nthKey = tag + (type ? '[type=' + type + ']' : '')
    nthCounter[nthKey] = (nthCounter[nthKey] || 0) + 1
    const roleAttr = el.getAttribute('role')
    controls.push({
      tag,
      type,
      role: roleAttr,
      id: el.id || null,
      testid: el.getAttribute('data-testid') || null,
      name: el.getAttribute('name') || null,
      placeholder: el.getAttribute('placeholder') || null,
      ariaLabel: el.getAttribute('aria-label') || null,
      text: clip(collapse(htmlEl.innerText), 80),
      contentEditable: htmlEl.isContentEditable === true,
      disabled: (htmlEl as any).disabled === true,
      required: el.hasAttribute('required') || el.getAttribute('aria-required') === 'true',
      inForm: !!el.closest('form'),
      nth: nthCounter[nthKey],
      ...(tag === 'a' && el.getAttribute('target') === '_blank' ? { targetBlank: true } : {}),
      ...(tag === 'a' && el.hasAttribute('download') ? { hasDownload: true } : {}),
      ...(el.getAttribute('draggable') === 'true' ? { draggable: true } : {}),
      ...(el.getAttribute('aria-autocomplete') ? { ariaAutocomplete: el.getAttribute('aria-autocomplete') } : {}),
    })
  }

  const structs: ProbeStructEvidence = {
    tabCount: 0,
    tabTexts: [],
    dialogCount: 0,
    dialogTriggerTexts: [],
    tableCount: 0,
    tableHeaderTexts: [],
    formRequiredCount: 0,
    pagerTexts: [],
    maxListChildren: 0,
    dateHints: [],
    searchHints: [],
    pollTexts: [],
    iframeCount: 0,
    draggableCount: 0,
    blankLinkCount: 0,
    downloadHints: [],
    copyHints: [],
    deleteHints: [],
  }

  // tabs：role=tablist / role=tab（high）；另收分段按钮启发（同级含互斥 active/selected 类名组）到 tabTexts 一起归类
  const tabs = document.querySelectorAll('[role=tab]')
  structs.tabCount = tabs.length
  for (const tab of Array.from(tabs).slice(0, 12)) structs.tabTexts.push(clip(collapse((tab as HTMLElement).innerText), 40))

  // 现开弹窗：可见 role=dialog / aria-modal 容器 / 常见弹层类名
  const dialogNodes = document.querySelectorAll('[role=dialog], [aria-modal="true"], .modal, .dialog, .ant-modal, .n-modal')
  for (const d of Array.from(dialogNodes)) {
    if (isVisible(d)) structs.dialogCount += 1
  }
  // 弹层触发按钮启发：类名 / aria 含 dialog·modal·drawer·popup 语义的可点元素（low 置信，靠配方运行期验证）
  const triggerSample = document.querySelectorAll('[class*=dialog i], [class*=modal i], [class*=drawer i], [aria-haspopup]')
  const seenTriggers = new Set<string>()
  for (const t of Array.from(triggerSample)) {
    if (!isVisible(t) || seenTriggers.size >= 8) continue
    const el = t as HTMLElement
    const label = el.getAttribute('aria-label') || el.getAttribute('aria-haspopup') || collapse(el.innerText)
    if (label && !seenTriggers.has(label)) {
      seenTriggers.add(label)
      structs.dialogTriggerTexts.push(clip(label, 40))
    }
  }

  // 表格：可见 table / role=grid + 表头样本
  const tables = document.querySelectorAll('table, [role=grid]')
  for (const tb of Array.from(tables)) {
    if (!isVisible(tb)) continue
    structs.tableCount += 1
    const heads = tb.querySelectorAll('th, [role=columnheader]')
    for (const th of Array.from(heads).slice(0, 8)) {
      const text = clip(collapse((th as HTMLElement).innerText), 30)
      if (text) structs.tableHeaderTexts.push(text)
    }
    if (structs.tableCount >= 6) break
  }

  // 表单校验：含 required 控件的 form
  const forms = document.querySelectorAll('form')
  for (const form of Array.from(forms)) {
    if (form.querySelector('[required]')) structs.formRequiredCount += 1
  }

  // 分页启发：类名 / data-* 含 page·pager·pagination，或「上一页 / 下一页 / ‹ ›」语义按钮
  const pagerNodes = document.querySelectorAll('[class*=pagination i], [class*=pager i], [data-page]')
  const seenPager = new Set<string>()
  for (const p of Array.from(pagerNodes)) {
    if (!isVisible(p) || seenPager.size >= 6) continue
    const text = clip(collapse((p as HTMLElement).innerText), 60)
    if (text && !seenPager.has(text)) {
      seenPager.add(text)
      structs.pagerTexts.push(text)
    }
  }
  for (const c of controls) {
    if (seenPager.size >= 8) break
    if (['上一页', '下一页', 'prev', 'next', '‹', '›'].some((kw) => (c.text || '').toLowerCase() === kw || (c.ariaLabel || '').toLowerCase() === kw)) {
      const key = c.text || c.ariaLabel || ''
      if (!seenPager.has(key)) {
        seenPager.add(key)
        structs.pagerTexts.push(key)
      }
    }
  }

  // 懒加载启发：可见列表容器（ul/ol/[role=list]/tbody/长 div 列表类名）的最大直接子节点数
  const listNodes = document.querySelectorAll('ul, ol, [role=list], tbody, [class*=list i]')
  for (const list of Array.from(listNodes)) {
    if (!isVisible(list)) continue
    const n = list.children.length
    if (n > structs.maxListChildren) structs.maxListChildren = n
  }

  // 日期语义
  const dateInputs = document.querySelectorAll('input[type=date], [class*=datepicker i], [class*=calendar i], [placeholder*=日期], [aria-label*=日期]')
  for (const d of Array.from(dateInputs)) {
    if (!isVisible(d) || structs.dateHints.length >= 6) continue
    const el = d as HTMLInputElement
    const label = el.getAttribute('placeholder') || el.getAttribute('aria-label') || (el.type === 'date' ? 'type=date' : collapse(el.className).slice(0, 40))
    structs.dateHints.push(clip(label, 40))
  }

  // 搜索语义
  const searchNodes = document.querySelectorAll('input[type=search], [role=searchbox], [class*=search i]')
  for (const s of Array.from(searchNodes)) {
    if (structs.searchHints.length >= 6) break
    if (!isVisible(s)) continue
    const el = s as HTMLInputElement
    const label = el.getAttribute('placeholder') || el.getAttribute('aria-label') || 'type=search'
    structs.searchHints.push(clip(label, 40))
  }

  // 轮询语义：progressbar/meter（high）；progress·spinner·loading 类名与「进行中 / 处理中」文案（medium）；
  // 纯 skeleton/loading 占位类不收——宁漏勿误（拍板记录）
  const polls = document.querySelectorAll('[role=progressbar], [role=meter], [class*=progress i], [class*=spinner i], [class*=polling i]')
  const seenPoll = new Set<string>()
  for (const p of Array.from(polls)) {
    if (!isVisible(p) || seenPoll.size >= 6) continue
    const el = p as HTMLElement
    const label = collapse(el.innerText) || el.getAttribute('aria-label') || clip(collapse(el.className), 40)
    if (label && !seenPoll.has(label)) {
      seenPoll.add(label)
      structs.pollTexts.push(clip(label, 40))
    }
  }

  // 扩展结构信号：iframe / draggable / blankLink / download / copy / delete
  for (const ifr of Array.from(document.querySelectorAll('iframe'))) {
    if (isVisible(ifr)) structs.iframeCount = (structs.iframeCount || 0) + 1
  }
  for (const drg of Array.from(document.querySelectorAll('[draggable="true"]'))) {
    if (isVisible(drg)) structs.draggableCount = (structs.draggableCount || 0) + 1
  }
  for (const c of controls) {
    if (c.targetBlank) structs.blankLinkCount = (structs.blankLinkCount || 0) + 1
    const label = c.text || c.ariaLabel || ''
    if ((c.hasDownload || /导出|下载|export|download/i.test(label)) && (structs.downloadHints!.length < 6)) {
      if (label && !structs.downloadHints!.includes(label)) structs.downloadHints!.push(clip(label, 40))
    }
    if (/复制|copy/i.test(label) && (structs.copyHints!.length < 6)) {
      if (label && !structs.copyHints!.includes(label)) structs.copyHints!.push(clip(label, 40))
    }
    if (/删除|移除|delete|remove/i.test(label) && (structs.deleteHints!.length < 6)) {
      if (label && !structs.deleteHints!.includes(label)) structs.deleteHints!.push(clip(label, 40))
    }
  }

  return {
    url: location.href,
    title: document.title,
    controls,
    structs,
  }
}

export { collectDomEvidence }
