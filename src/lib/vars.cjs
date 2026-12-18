'use strict'
/**
 * 流程变量与 evaluate 编译（纯函数，node --test 直测）。
 * 契约（方案「流程文件格式」）：evaluate 带 save 把返回值存为流程变量；后续 op 的
 * url / path / target / value / label / js / name / message 可写 ${var} 引用；
 * 校验期用 new Function 只编译不执行，抓 evaluate 的语法错。
 */

const VAR_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/
const VAR_REF_RE = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g

/** 允许做 ${var} 插值的 op 字段（方案明文清单）。 */
const INTERPOLATED_FIELDS = Object.freeze(['url', 'path', 'target', 'value', 'label', 'js', 'name', 'message'])

function isValidVarName(name) {
  return typeof name === 'string' && VAR_NAME_RE.test(name)
}

/** 列出字符串里引用到的流程变量名（去重，保持出现顺序）。 */
function findVarRefs(value) {
  if (typeof value !== 'string') return []
  const seen = new Set()
  const names = []
  for (const match of value.matchAll(VAR_REF_RE)) {
    const name = match[1]
    if (!seen.has(name)) {
      seen.add(name)
      names.push(name)
    }
  }
  return names
}

function interpolateString(value, vars) {
  if (typeof value !== 'string') return value
  return value.replace(VAR_REF_RE, (_all, name) => {
    if (!vars || !Object.prototype.hasOwnProperty.call(vars, name)) {
      throw new Error('未定义的流程变量: ' + name)
    }
    return String(vars[name])
  })
}

/** 按契约字段清单对单个 op 做插值，返回新对象（不改入参）。 */
function interpolateStep(step, vars) {
  if (!step || typeof step !== 'object') return step
  const out = { ...step }
  for (const field of INTERPOLATED_FIELDS) {
    if (typeof out[field] === 'string') out[field] = interpolateString(out[field], vars)
  }
  return out
}

/**
 * 判断 evaluate 的 js 写法并做只编译不执行检查：
 * - expression：表达式 / 箭头函数字面量 / IIFE（`() => ...`、`(() => ...)()`、`document.title`）；
 * - statements：语句体（`const x = 1; return x`），运行时包进 async IIFE。
 * 两种都编译不过才算语法错。
 */
function classifyEvaluateJs(js) {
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
    } catch (statementErr) {
      return { ok: false, mode: null, error: statementErr && statementErr.message ? statementErr.message : String(statementErr) }
    }
  }
}

/**
 * 生成 page.evaluate 用的表达式字符串：
 * Playwright 对字符串表达式 `() => 1` 只求值不调用，因此统一包成「求值 → 若是函数则调用」的 IIFE；
 * 语句体则包进 async IIFE，让 `return` / `await` 可用。
 */
function buildEvaluateExpression(js) {
  const source = String(js == null ? '' : js)
  const classified = classifyEvaluateJs(source)
  if (!classified.ok) throw new Error('evaluate 的 js 编译失败: ' + classified.error)
  if (classified.mode === 'statements') {
    return '(async () => {\n' + source + '\n})()'
  }
  return '(() => { const __smokeValue = (' + source + '\n); return typeof __smokeValue === "function" ? __smokeValue() : __smokeValue })()'
}

module.exports = {
  VAR_NAME_RE,
  VAR_REF_RE,
  INTERPOLATED_FIELDS,
  isValidVarName,
  findVarRefs,
  interpolateString,
  interpolateStep,
  classifyEvaluateJs,
  buildEvaluateExpression,
}
