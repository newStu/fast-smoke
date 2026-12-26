/**
 * 流程变量与 evaluate 编译（纯函数，node --test 直测）。2026-12-21 BC2 迁 TS（行为零变化）。
 * 契约（方案「流程文件格式」）：evaluate 带 save 把返回值存为流程变量；后续 op 的
 * url / path / target / value / label / js / name / message 可写 ${var} 引用；
 * 校验期用 new Function 只编译不执行，抓 evaluate 的语法错。
 * V3 R7：插值字段补 urlPattern / bodyFile / method；--param 键在校验期视为已定义变量，
 * 错误信息区分「未传参数」（校验期拒绝）与「非法值」（运行期步骤失败）。
 * V3 R11：步骤库参数支持整项占位（字段值恰好一个 ${参数名}）切换类型化字段，
 * 展开后按值内容自动转型（数字样 → 数字、true/false → 布尔）。
 */

import { VAR_NAME_RE } from './patterns.cjs'
const VAR_REF_RE = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g

/** 允许做 ${var} 插值的 op 字段（方案明文清单；frame 为 V3 R1；urlPattern/bodyFile/method 为 V3 R7；P0 新 op 字段随增）。 */
const INTERPOLATED_FIELDS: readonly string[] = Object.freeze([
  'url', 'path', 'target', 'source', 'value', 'label', 'js', 'name', 'message', 'frame', 'urlPattern', 'bodyFile', 'method',
  'filename', 'containsText', 'text', 'equals', 'contains', 'promptText',
])
/** 允许做 ${var} 插值的字符串数组字段（upload.files；order.urls，V3 R7）。 */
const INTERPOLATED_ARRAY_FIELDS: readonly string[] = Object.freeze(['files', 'urls'])
/** 引擎运行时自动写入的变量（V2 步骤库）：不需要流程/参数提供，校验期视为已定义。 */
const AUTO_VARS: readonly string[] = Object.freeze(['pageUrl', 'lastFile', 'lastDownload'])

/** 流程变量表（evaluate.save / 步骤库参数都存这里）。 */
type Vars = Record<string, unknown>
/** op / 步骤条目的宽松形状（字段契约见 flowSchema）。 */
interface StepLike {
  [key: string]: unknown
}

function isValidVarName(name: unknown): name is string {
  return typeof name === 'string' && VAR_NAME_RE.test(name)
}

/** 列出字符串里引用到的流程变量名（去重，保持出现顺序）。 */
function findVarRefs(value: unknown): string[] {
  if (typeof value !== 'string') return []
  const seen = new Set<string>()
  const names: string[] = []
  for (const match of value.matchAll(VAR_REF_RE)) {
    const name = match[1]
    if (!seen.has(name)) {
      seen.add(name)
      names.push(name)
    }
  }
  return names
}

function interpolateString(value: unknown, vars: Vars | null | undefined): unknown {
  if (typeof value !== 'string') return value
  return value.replace(VAR_REF_RE, (_all: string, name: string) => {
    if (!vars || !Object.prototype.hasOwnProperty.call(vars, name)) {
      // V3 R7：区分「未传参数」（可由 --param / evaluate.save / 步骤库参数提供）
      throw new Error('未定义的流程变量 ${' + name + '}（可由前面的 evaluate.save 定义，或运行时 --param ' + name + '=值 注入）')
    }
    return String(vars[name])
  })
}

/** 按契约字段清单对单个 op 做插值，返回新对象（不改入参）。 */
function interpolateStep(step: StepLike | null | undefined, vars: Vars | null | undefined): StepLike | null | undefined {
  if (!step || typeof step !== 'object') return step
  const out: StepLike = { ...step }
  for (const field of INTERPOLATED_FIELDS) {
    if (typeof out[field] === 'string') out[field] = interpolateString(out[field], vars)
  }
  for (const field of INTERPOLATED_ARRAY_FIELDS) {
    if (Array.isArray(out[field])) {
      out[field] = (out[field] as unknown[]).map((item) => (typeof item === 'string' ? interpolateString(item, vars) : item))
    }
  }
  return out
}

/** 只替换已知参数引用的字符串（未知 ${x} 原样保留，留给运行时/后续校验）。步骤库展开用。 */
function substituteKnownString(value: unknown, params: Vars | null | undefined): unknown {
  if (typeof value !== 'string') return value
  return value.replace(VAR_REF_RE, (all: string, name: string) => (
    params && Object.prototype.hasOwnProperty.call(params, name) && params[name] !== undefined
      ? String(params[name])
      : all
  ))
}

/** 整项占位判定：字符串恰好是一个 ${name}（V3 R11 步骤库类型占位用）。 */
function isVarPlaceholder(value: unknown): boolean {
  if (typeof value !== 'string') return false
  const match = value.match(/^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/)
  return !!match
}

/** 占位展开值按内容自动转型：数字样 → 数字、true/false → 布尔、其余 → 字符串。 */
function coerceParamPrimitive(text: string): unknown {
  if (/^-?\d+(\.\d+)?$/.test(text)) return Number(text)
  if (text === 'true') return true
  if (text === 'false') return false
  return text
}

/**
 * 同 interpolateStep，但覆盖面是步骤库参数（V3 R11 扩展）：
 * - 契约插值字段（INTERPOLATED_FIELDS / ARRAY）做部分替换（未知 ${x} 原样保留）；
 * - 其余字符串字段也替换已知参数引用（行为零变化：不带 ${} 的旧步骤库原样通过）；
 * - 整项占位 `${name}` 解析后按值内容转型（可切换 status 等类型化字段）；解析不了的占位原样保留，
 *   展开后的 flow 校验会报类型错（明确的「非法值」信息）。
 */
function substituteStepParams(step: StepLike | null | undefined, params: Vars | null | undefined): StepLike | null | undefined {
  if (!step || typeof step !== 'object') return step
  const out: StepLike = { ...step }
  for (const key of Object.keys(out)) {
    if (key === 'op') continue
    const value = out[key]
    if (typeof value === 'string') {
      const placeholder = value.match(/^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/)
      if (placeholder && params && Object.prototype.hasOwnProperty.call(params, placeholder[1]) && params[placeholder[1]] !== undefined) {
        out[key] = coerceParamPrimitive(String(params[placeholder[1]]))
      } else {
        out[key] = substituteKnownString(value, params)
      }
      continue
    }
    if (Array.isArray(value)) {
      out[key] = value.map((item) => (typeof item === 'string' ? substituteKnownString(item, params) : item))
    }
  }
  return out
}

export interface EvaluateJsOk {
  ok: true
  mode: 'expression' | 'statements'
}
export interface EvaluateJsFail {
  ok: false
  mode: null
  error: string
}

/**
 * 判断 evaluate 的 js 写法并做只编译不执行检查：
 * - expression：表达式 / 箭头函数字面量 / IIFE（`() => ...`、`(() => ...)()`、`document.title`）；
 * - statements：语句体（`const x = 1; return x`），运行时包进 async IIFE。
 * 两种都编译不过才算语法错。
 */
function classifyEvaluateJs(js: unknown): EvaluateJsOk | EvaluateJsFail {
  const source = String(js == null ? '' : js)
  try {
    // 只编译不执行（new Function 不调用即不跑）；顶层裸 return 会在这里抛 SyntaxError。
    // eslint-disable-next-line no-new-func
    new Function('"use strict"; return (' + source + '\n)')
    return { ok: true, mode: 'expression' }
  } catch (_expressionErr) {
    try {
      // eslint-disable-next-line no-new-func
      new Function(source)
      return { ok: true, mode: 'statements' }
    } catch (statementErr: any) {
      return { ok: false, mode: null, error: statementErr && statementErr.message ? statementErr.message : String(statementErr) }
    }
  }
}

/**
 * 生成 page.evaluate 用的表达式字符串：
 * Playwright 对字符串表达式 `() => 1` 只求值不调用，因此统一包成「求值 → 若是函数则调用」的 IIFE；
 * 语句体则包进 async IIFE，让 `return` / `await` 可用。
 */
function buildEvaluateExpression(js: unknown): string {
  const source = String(js == null ? '' : js)
  const classified = classifyEvaluateJs(source)
  if (!classified.ok) throw new Error('evaluate 的 js 编译失败: ' + classified.error)
  if (classified.mode === 'statements') {
    return '(async () => {\n' + source + '\n})()'
  }
  return '(() => { const __smokeValue = (' + source + '\n); return typeof __smokeValue === "function" ? __smokeValue() : __smokeValue })()'
}

export {
  VAR_NAME_RE,
  VAR_REF_RE,
  INTERPOLATED_FIELDS,
  INTERPOLATED_ARRAY_FIELDS,
  AUTO_VARS,
  isValidVarName,
  findVarRefs,
  interpolateString,
  interpolateStep,
  substituteKnownString,
  substituteStepParams,
  isVarPlaceholder,
  classifyEvaluateJs,
  buildEvaluateExpression,
}
export type { Vars, StepLike }
