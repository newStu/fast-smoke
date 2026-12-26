/**
 * 场景探测 probe —— selector 建议构建（场景探测方案 F1，纯函数 node --test 直测）。
 * 优先级（方案明文）：`text=` → `[data-testid=…]` → `#id` → 稳定 CSS（**输入类带 placeholder / aria-label /
 * name / type 属性段消歧**）→ `tag >> nth=` 同类序号兜底。
 * 每个候选带 `kind`，调用方（runProbe）可用页内 matchCount 验证唯一性后按序取第一个唯一候选；
 * 全部不唯一时退 `>> nth=`（置信度由 patterns 侧降为 low）。
 *
 * 「同类输入 strict 歧义」坑（上次实现走查实录）：同 type 的多个 input 用裸 `input[type=text]` 会命中
 * strict 冲突——输入类候选必须尽量带属性段消歧，消歧段也撞车才允许 nth 兜底。
 */

import type { ProbeControlEvidence } from './domEvidence.cjs'

export interface SelectorCandidate {
  selector: string
  kind: 'text' | 'testid' | 'id' | 'css'
}

/** CSS 属性值转义：反斜杠与双引号（属性选择器用双引号包裹）。 */
function escapeAttr(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

/** id / 类名作 CSS 标识符的安全性：字母（含国际化）或 - _ 开头，后续字母数字 - _。 */
function isSafeCssIdentifier(value: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_-]*$/.test(value) || /^-[A-Za-z_][A-Za-z0-9_-]*$/.test(value)
}

/** 文本是否适合 text= 候选：非空、非纯符号（纯图标按钮的 text= 容易撞车且可读性差）。 */
function isMeaningfulText(text: string): boolean {
  if (!text) return false
  // 至少含一个字母 / 数字 / CJK（「‹ ›」「···」这类纯符号不生成 text= 候选）
  return /[\p{L}\p{N}]/u.test(text)
}

/**
 * 为单个交互元素证据生成候选列表（按优先级排序）。
 * `textDupCount`：同归一化文本的控件总数（调用方从整份证据统计传入）——text= 候选只在 =1 时唯一。
 */
function buildSelectorCandidates(control: ProbeControlEvidence, textDupCount: number): SelectorCandidate[] {
  const candidates: SelectorCandidate[] = []
  const tag = control.tag || 'div'
  if (control.text && isMeaningfulText(control.text) && textDupCount === 1) {
    candidates.push({ selector: 'text=' + control.text, kind: 'text' })
  }
  if (control.testid) {
    candidates.push({ selector: '[data-testid="' + escapeAttr(control.testid) + '"]', kind: 'testid' })
  }
  if (control.id && isSafeCssIdentifier(control.id)) {
    candidates.push({ selector: '#' + control.id, kind: 'id' })
  }
  // 稳定 CSS：属性段消歧（placeholder / aria-label / name / type），段按信息量排序、全部并入提高唯一率
  const attrSegments: string[] = []
  if (control.placeholder) attrSegments.push('[placeholder="' + escapeAttr(control.placeholder) + '"]')
  if (control.ariaLabel) attrSegments.push('[aria-label="' + escapeAttr(control.ariaLabel) + '"]')
  if (control.name) attrSegments.push('[name="' + escapeAttr(control.name) + '"]')
  if (control.type && (tag === 'input')) attrSegments.push('[type="' + escapeAttr(control.type) + '"]')
  // 逐段累加：单段 → 全段（matchCount 验证时取第一个唯一的；段越多越唯一但越脆，先短后长）
  if (attrSegments.length) {
    for (let i = 1; i <= attrSegments.length; i += 1) {
      candidates.push({ selector: tag + attrSegments.slice(0, i).join(''), kind: 'css' })
    }
  }
  if (!attrSegments.length && control.type && tag === 'input') {
    candidates.push({ selector: 'input[type="' + escapeAttr(control.type) + '"]', kind: 'css' })
  }
  return candidates
}

/**
 * 兜底 selector：`tag >> nth=k`（Playwright 链式 nth；k = 同 tag+type 可见控件里的序号-1）。
 * 永远可用但脆弱（DOM 顺序变化即漂移），置信度按 low 处理。
 */
function nthFallbackSelector(control: ProbeControlEvidence): string {
  const tag = control.tag || 'div'
  const typeSuffix = control.type && tag === 'input' ? '[type="' + escapeAttr(control.type) + '"]' : ''
  return tag + typeSuffix + ' >> nth=' + Math.max(0, control.nth - 1)
}

/** 控件是否「输入类」（strict 歧义高发面：消歧段不足时才允许 nth 兜底并显著降置信）。 */
function isInputLike(control: ProbeControlEvidence): boolean {
  return control.tag === 'input' || control.tag === 'textarea' || control.tag === 'select'
}

export { buildSelectorCandidates, nthFallbackSelector, isInputLike, escapeAttr, isSafeCssIdentifier }
