/**
 * flow / op 定义与校验（纯函数，node --test 直测）。2026-12-21 BC5 迁 TS（行为零变化）。
 * 契约 v1 见方案「流程文件格式（契约 v1）」「op 原语（V1 清单）」。
 * 校验期整体拒绝：未知 op / 未知字段 / 缺必填字段 / 类型不符 / 未定义 ${var} 引用 /
 * evaluate 的 js 编译不过（new Function 只编译不执行；含 ${var} 占位时先替换成占位标识再编译）。
 */

import { classifyEvaluateJs, isValidVarName, findVarRefs, isVarPlaceholder, INTERPOLATED_FIELDS, INTERPOLATED_ARRAY_FIELDS, AUTO_VARS } from './lib/vars.cjs'
import { SAFE_FILE_NAME_RE, ABSOLUTE_URL_RE } from './lib/patterns.cjs'
import { validateTarget } from './lib/targetSelector.cjs'
import { validateUrlPattern } from './lib/network.cjs'
import { EXPECTED_NETWORK_CHECK_OPS, validateNetAssertOp, validateRequestCountFields, validateMockPlanFields } from './netassert/schema.cjs'
import { normalizeScenarioTypes } from './lib/scenarioTypes.cjs'

export interface ValidationError {
  path: string
  message: string
}

const FLOW_KIND = 'smoke-flow'
const FLOW_VERSION = 1

const FLOW_NAME_RE = SAFE_FILE_NAME_RE
const SHOT_NAME_RE = SAFE_FILE_NAME_RE
const TOP_LEVEL_FIELDS = ['kind', 'version', 'name', 'description', 'target', 'locale', 'baseUrl', 'viewport', 'frame', 'stopOnFailure', 'waitTimeout', 'stallAfter', 'settledQuiet', 'stepInterval', 'expected', 'expectedChecks', 'scenarioType', 'trace', 'setup', 'steps']
/** expectedChecks 条目额外面（V3 R10）：label 短结论 / message 说明，报告优先展示可读结论。 */
const EXPECTED_CHECK_EXTRA_FIELDS = ['label', 'message']
const KEY_MODIFIERS = ['Control', 'Ctrl', 'Shift', 'Alt', 'Meta']
/** 用例预期结果检查允许的只读 op（assert 内容级 / evaluate 自定义谓词 / request 接口检查 / 网络断言 order·forbid·paramDep）。 */
const EXPECTED_CHECK_OPS = ['assert', 'evaluate', 'request', ...EXPECTED_NETWORK_CHECK_OPS]

/** 每个 op 允许的字段（不含 op 自身）。新增原语先在这里与 validateOp 补定义，再补方案表格。 */
/** frame（V3 R1）：定位类 op / evaluate / request / screenshot 的可选 frame 作用域；mock 是 page 级不支持。 */
const OP_DEFS: Record<string, { fields: string[] }> = {
  goto: { fields: ['url', 'path', 'waitTimeout'] },
  click: { fields: ['target', 'button', 'double', 'offset', 'waitTimeout', 'index', 'frame'] },
  move: { fields: ['target', 'x', 'y', 'waitTimeout', 'index', 'frame'] },
  input: { fields: ['target', 'value', 'clear', 'pressEnter', 'typeDelay', 'waitTimeout', 'index', 'frame'] },
  type: { fields: ['target', 'value', 'clear', 'pressEnter', 'delay', 'waitTimeout', 'index', 'frame'] },
  key: { fields: ['key', 'modifiers'] },
  selectOption: { fields: ['target', 'label', 'optionTarget', 'waitTimeout', 'index', 'frame'] },
  upload: { fields: ['target', 'files', 'waitTimeout', 'index', 'frame'] },
  scroll: { fields: ['target', 'to', 'x', 'y', 'index', 'frame'] },
  wait: { fields: ['target', 'state', 'timeout', 'index', 'frame'] },
  waitGone: { fields: ['target', 'timeout', 'index', 'frame'] },
  assert: { fields: ['target', 'exists', 'hidden', 'text', 'contains', 'count', 'index', 'frame'] },
  evaluate: { fields: ['js', 'save', 'frame'] },
  request: { fields: ['urlPattern', 'method', 'status', 'atLeast', 'timeout', 'frame', 'count', 'atMost', 'not'] },
  mock: { fields: ['urlPattern', 'action', 'status', 'json', 'bodyFile', 'clear', 'delayMs', 'sequence', 'failTimes'] },
  // 网络断言板块（V3 R2/R4）：校验委托 netassert/schema.cts
  apiCapture: { fields: ['urlPattern', 'method'] },
  apiAssert: { fields: ['urlPattern', 'method', 'status', 'atLeast', 'timeout', 'mode', 'responseJson', 'requestJson', 'responseContains', 'requestContains', 'headers', 'requestHeaders'] },
  order: { fields: ['urls', 'strict', 'frame'] },
  forbid: { fields: ['urlPattern', 'method', 'frame'] },
  paramDep: { fields: ['request', 'from', 'field', 'in', 'frame'] },
  sleep: { fields: ['ms'] },
  screenshot: { fields: ['name', 'frame'] },
  setViewport: { fields: ['width', 'height'] },
  log: { fields: ['message'] },
}

function isPlainObject(value: unknown): value is Record<string, any> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function pushError(errors: ValidationError[], path: string, message: string): void {
  errors.push({ path, message })
}

function checkPositiveNumber(value: unknown, path: string, errors: ValidationError[], label: string, allowPlaceholder = false): boolean {
  if (allowPlaceholder && isVarPlaceholder(value)) return true
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    pushError(errors, path, label + ' 必须是正数')
    return false
  }
  return true
}

function checkNonNegativeInteger(value: unknown, path: string, errors: ValidationError[], label: string, allowPlaceholder = false): boolean {
  if (allowPlaceholder && isVarPlaceholder(value)) return true
  if (!Number.isInteger(value) || (value as number) < 0) {
    pushError(errors, path, label + ' 必须是非负整数')
    return false
  }
  return true
}

function checkBoolean(value: unknown, path: string, errors: ValidationError[], label: string, allowPlaceholder = false): boolean {
  if (allowPlaceholder && isVarPlaceholder(value)) return true
  if (typeof value !== 'boolean') {
    pushError(errors, path, label + ' 必须是布尔值')
    return false
  }
  return true
}

function checkNonEmptyString(value: unknown, path: string, errors: ValidationError[], label: string): boolean {
  if (typeof value !== 'string' || !value.trim()) {
    pushError(errors, path, label + ' 必须是非空字符串')
    return false
  }
  return true
}

function checkTargetField(op: any, path: string, errors: ValidationError[], allowPlaceholder = false): void {
  const target = op.target
  if (target === undefined) {
    pushError(errors, path + '.target', '缺少必填字段 target')
    return
  }
  // V3 R11：步骤库参数占位（target: "${target}"）校验期放行，展开后再按同一规则校验
  if (allowPlaceholder && isVarPlaceholder(target)) return
  const problem = validateTarget(target)
  if (problem) pushError(errors, path + '.target', problem)
}

function checkIndexField(op: any, path: string, errors: ValidationError[]): void {
  if (op.index !== undefined) checkNonNegativeInteger(op.index, path + '.index', errors, 'index')
}

/** frame 字段（V3 R1）：非空字符串；move 只允许 target 形式配 frame（x/y 坐标是主 frame 鼠标事件）。 */
function checkFrameField(op: any, path: string, errors: ValidationError[]): void {
  if (op.frame === undefined) return
  checkNonEmptyString(op.frame, path + '.frame', errors, 'frame')
  if (op.op === 'move' && op.target === undefined) {
    pushError(errors, path + '.frame', 'move 的 frame 只能配 target 形式（x/y 坐标是主 frame 鼠标事件）')
  }
}

function validateOp(op: any, path: string, errors: ValidationError[], extraFields: string[] = [], opts: { allowPlaceholders?: boolean } = {}): void {
  if (!isPlainObject(op)) {
    pushError(errors, path, 'op 必须是对象')
    return
  }
  const name = op.op
  if (typeof name !== 'string' || !name) {
    pushError(errors, path + '.op', '缺少必填字段 op')
    return
  }
  const def = OP_DEFS[name]
  if (!def) {
    pushError(errors, path + '.op', '未知 op: ' + name)
    return
  }
  for (const key of Object.keys(op)) {
    if (key === 'op') continue
    if (!def.fields.includes(key) && !extraFields.includes(key)) {
      pushError(errors, path + '.' + key, 'op "' + name + '" 不支持未知字段 ' + key)
    }
  }
  // V3 R11：步骤库参数占位（字段值恰好一个 ${参数名}）校验期放行，展开期代入并按值转型后
  // 再过同一份校验；inline flow 不允许占位（没有参数来源语义，${var} 由 evaluate.save 定义）
  const ph = (field: string): boolean => opts.allowPlaceholders === true && isVarPlaceholder(op[field])
  if (op.index !== undefined) checkIndexField(op, path, errors)
  checkFrameField(op, path, errors)

  switch (name) {
    case 'goto': {
      const hasUrl = op.url !== undefined
      const hasPath = op.path !== undefined
      if (!hasUrl && !hasPath) pushError(errors, path, 'goto 需要 url 或 path 其一')
      else if (hasUrl && hasPath) pushError(errors, path, 'goto 的 url 与 path 不能同时出现')
      if (hasUrl) checkNonEmptyString(op.url, path + '.url', errors, 'url')
      if (hasPath) checkNonEmptyString(op.path, path + '.path', errors, 'path')
      if (op.waitTimeout !== undefined) checkPositiveNumber(op.waitTimeout, path + '.waitTimeout', errors, 'waitTimeout', opts.allowPlaceholders === true)
      break
    }
    case 'click': {
      checkTargetField(op, path, errors, opts.allowPlaceholders === true)
      if (op.button !== undefined && !ph('button') && op.button !== 'left' && op.button !== 'right') {
        pushError(errors, path + '.button', 'button 只能是 left 或 right')
      }
      if (op.double !== undefined) checkBoolean(op.double, path + '.double', errors, 'double', opts.allowPlaceholders === true)
      if (op.offset !== undefined) {
        if (!isPlainObject(op.offset)) pushError(errors, path + '.offset', 'offset 必须是 { x, y } 对象')
        else {
          for (const axis of ['x', 'y']) {
            if (typeof op.offset[axis] !== 'number' || !Number.isFinite(op.offset[axis])) {
              pushError(errors, path + '.offset.' + axis, 'offset.' + axis + ' 必须是数字')
            }
          }
          for (const key of Object.keys(op.offset)) {
            if (key !== 'x' && key !== 'y') pushError(errors, path + '.offset.' + key, 'offset 不支持未知字段 ' + key)
          }
        }
      }
      if (op.waitTimeout !== undefined) checkPositiveNumber(op.waitTimeout, path + '.waitTimeout', errors, 'waitTimeout', opts.allowPlaceholders === true)
      break
    }
    case 'move': {
      const hasTarget = op.target !== undefined
      const hasCoords = op.x !== undefined || op.y !== undefined
      if (!hasTarget && !hasCoords) pushError(errors, path, 'move 需要 target 或 x/y 坐标')
      if (hasTarget && hasCoords) pushError(errors, path, 'move 的 target 与 x/y 不能同时出现')
      if (hasTarget) checkTargetField(op, path, errors, opts.allowPlaceholders === true)
      if (hasCoords) {
        if (!ph('x') && (typeof op.x !== 'number' || !Number.isFinite(op.x))) pushError(errors, path + '.x', 'x 必须是数字（与 y 成对）')
        if (!ph('y') && (typeof op.y !== 'number' || !Number.isFinite(op.y))) pushError(errors, path + '.y', 'y 必须是数字（与 x 成对）')
      }
      if (op.waitTimeout !== undefined) checkPositiveNumber(op.waitTimeout, path + '.waitTimeout', errors, 'waitTimeout', opts.allowPlaceholders === true)
      break
    }
    case 'input': {
      checkTargetField(op, path, errors, opts.allowPlaceholders === true)
      if (op.value === undefined) pushError(errors, path + '.value', '缺少必填字段 value')
      else if (typeof op.value !== 'string') pushError(errors, path + '.value', 'value 必须是字符串')
      if (op.clear !== undefined) checkBoolean(op.clear, path + '.clear', errors, 'clear', opts.allowPlaceholders === true)
      if (op.pressEnter !== undefined) checkBoolean(op.pressEnter, path + '.pressEnter', errors, 'pressEnter', opts.allowPlaceholders === true)
      if (op.typeDelay !== undefined) checkNonNegativeInteger(op.typeDelay, path + '.typeDelay', errors, 'typeDelay', opts.allowPlaceholders === true)
      if (op.waitTimeout !== undefined) checkPositiveNumber(op.waitTimeout, path + '.waitTimeout', errors, 'waitTimeout', opts.allowPlaceholders === true)
      break
    }
    case 'type': {
      // 新 op：逐字输入（每字触发 keydown/input）；input 原样保留（默认整段 fill）
      checkTargetField(op, path, errors, opts.allowPlaceholders === true)
      if (op.value === undefined) pushError(errors, path + '.value', '缺少必填字段 value')
      else if (typeof op.value !== 'string') pushError(errors, path + '.value', 'value 必须是字符串')
      if (op.clear !== undefined) checkBoolean(op.clear, path + '.clear', errors, 'clear', opts.allowPlaceholders === true)
      if (op.pressEnter !== undefined) checkBoolean(op.pressEnter, path + '.pressEnter', errors, 'pressEnter', opts.allowPlaceholders === true)
      if (op.delay !== undefined) checkNonNegativeInteger(op.delay, path + '.delay', errors, 'delay', opts.allowPlaceholders === true)
      if (op.waitTimeout !== undefined) checkPositiveNumber(op.waitTimeout, path + '.waitTimeout', errors, 'waitTimeout', opts.allowPlaceholders === true)
      break
    }
    case 'key': {
      checkNonEmptyString(op.key, path + '.key', errors, 'key')
      if (op.modifiers !== undefined) {
        if (!Array.isArray(op.modifiers)) pushError(errors, path + '.modifiers', 'modifiers 必须是字符串数组')
        else {
          for (let i = 0; i < op.modifiers.length; i += 1) {
            const modifier = op.modifiers[i]
            if (typeof modifier !== 'string' || !KEY_MODIFIERS.includes(modifier)) {
              pushError(errors, path + '.modifiers[' + i + ']', 'modifiers 只接受 ' + KEY_MODIFIERS.join(' / '))
            }
          }
        }
      }
      break
    }
    case 'selectOption': {
      checkTargetField(op, path, errors, opts.allowPlaceholders === true)
      checkNonEmptyString(op.label, path + '.label', errors, 'label')
      if (op.optionTarget !== undefined) checkNonEmptyString(op.optionTarget, path + '.optionTarget', errors, 'optionTarget')
      if (op.waitTimeout !== undefined) checkPositiveNumber(op.waitTimeout, path + '.waitTimeout', errors, 'waitTimeout', opts.allowPlaceholders === true)
      break
    }
    case 'upload': {
      // 文件上传（V2）：点击 target 触发文件选择器（filechooser），再把 files 里的文件设进去。
      // files 路径相对 flow 运行 cwd（与 mock bodyFile 同规则），绝对路径原样。
      checkTargetField(op, path, errors, opts.allowPlaceholders === true)
      if (!Array.isArray(op.files) || op.files.length === 0) {
        pushError(errors, path + '.files', 'files 必须是非空字符串数组（至少一个文件路径，相对 cwd 或绝对路径）')
      } else {
        for (let i = 0; i < op.files.length; i += 1) {
          if (typeof op.files[i] !== 'string' || !op.files[i].trim()) {
            pushError(errors, path + '.files[' + i + ']', 'files[' + i + '] 必须是非空字符串')
          }
        }
      }
      if (op.waitTimeout !== undefined) checkPositiveNumber(op.waitTimeout, path + '.waitTimeout', errors, 'waitTimeout', opts.allowPlaceholders === true)
      break
    }
    case 'scroll': {
      checkTargetField(op, path, errors, opts.allowPlaceholders === true)
      const hasTo = op.to !== undefined
      const hasCoords = op.x !== undefined || op.y !== undefined
      if (hasTo && hasCoords) pushError(errors, path, 'scroll 的 to 与 x/y 不能同时出现')
      if (!hasTo && !hasCoords) pushError(errors, path, 'scroll 需要 to（top/bottom）或 x/y 其一')
      if (hasTo && !ph('to') && op.to !== 'top' && op.to !== 'bottom') pushError(errors, path + '.to', 'to 只能是 top 或 bottom')
      for (const axis of ['x', 'y']) {
        if (op[axis] !== undefined && !ph(axis) && (typeof op[axis] !== 'number' || !Number.isFinite(op[axis]))) {
          pushError(errors, path + '.' + axis, axis + ' 必须是数字')
        }
      }
      break
    }
    case 'wait': {
      checkTargetField(op, path, errors, opts.allowPlaceholders === true)
      if (op.state !== undefined && !ph('state') && op.state !== 'visible' && op.state !== 'existent') {
        pushError(errors, path + '.state', 'state 只能是 visible 或 existent')
      }
      if (op.timeout !== undefined) checkPositiveNumber(op.timeout, path + '.timeout', errors, 'timeout', opts.allowPlaceholders === true)
      break
    }
    case 'waitGone': {
      checkTargetField(op, path, errors, opts.allowPlaceholders === true)
      if (op.timeout !== undefined) checkPositiveNumber(op.timeout, path + '.timeout', errors, 'timeout', opts.allowPlaceholders === true)
      break
    }
    case 'assert': {
      checkTargetField(op, path, errors, opts.allowPlaceholders === true)
      const hasCheck = ['exists', 'hidden', 'text', 'contains', 'count'].some((key) => op[key] !== undefined)
      if (!hasCheck) pushError(errors, path, 'assert 需要 exists / hidden / text / contains / count 至少其一')
      if (op.exists !== undefined) checkBoolean(op.exists, path + '.exists', errors, 'exists', opts.allowPlaceholders === true)
      if (op.hidden !== undefined) checkBoolean(op.hidden, path + '.hidden', errors, 'hidden', opts.allowPlaceholders === true)
      if (op.text !== undefined && typeof op.text !== 'string') pushError(errors, path + '.text', 'text 必须是字符串')
      if (op.contains !== undefined && typeof op.contains !== 'string') pushError(errors, path + '.contains', 'contains 必须是字符串')
      if (op.count !== undefined) checkNonNegativeInteger(op.count, path + '.count', errors, 'count', opts.allowPlaceholders === true)
      break
    }
    case 'evaluate': {
      if (typeof op.js !== 'string' || !op.js.trim()) {
        pushError(errors, path + '.js', '缺少必填字段 js（非空字符串）')
      } else {
        // ${var} 占位先替换成合法标识再编译，否则含插值的合法 js 会被误报语法错。
        const probe = op.js.replace(/\$\{[A-Za-z_][A-Za-z0-9_]*\}/g, '__SMOKE_VAR__')
        const compiled = classifyEvaluateJs(probe)
        if (!compiled.ok) pushError(errors, path + '.js', 'evaluate 的 js 编译失败: ' + compiled.error)
      }
      if (op.save !== undefined && !isValidVarName(op.save)) {
        pushError(errors, path + '.save', 'save 必须是合法变量名（字母 / 下划线开头，仅字母数字下划线）')
      }
      break
    }
    case 'request': {
      if (op.urlPattern === undefined) pushError(errors, path + '.urlPattern', '缺少必填字段 urlPattern')
      else {
        const problem = validateUrlPattern(op.urlPattern)
        if (problem) pushError(errors, path + '.urlPattern', problem)
      }
      if (op.method !== undefined) checkNonEmptyString(op.method, path + '.method', errors, 'method')
      if (op.status !== undefined && !ph('status') && (!Number.isInteger(op.status) || op.status < 0)) {
        pushError(errors, path + '.status', 'status 必须是非负整数')
      }
      if (op.atLeast !== undefined && !ph('atLeast') && (!Number.isInteger(op.atLeast) || op.atLeast < 1)) {
        pushError(errors, path + '.atLeast', 'atLeast 必须是 ≥ 1 的整数')
      }
      if (op.timeout !== undefined) checkPositiveNumber(op.timeout, path + '.timeout', errors, 'timeout', opts.allowPlaceholders === true)
      validateRequestCountFields(op, path, errors, opts)
      break
    }
    case 'mock': {
      if (op.urlPattern === undefined) pushError(errors, path + '.urlPattern', '缺少必填字段 urlPattern')
      else {
        const problem = validateUrlPattern(op.urlPattern)
        if (problem) pushError(errors, path + '.urlPattern', problem)
      }
      // sequence（V3 R4）按命中次序自携 action，顶层 action 可省；其余情况必填
      const hasSequence = Array.isArray(op.sequence) && op.sequence.length > 0
      if (op.action !== 'abort' && op.action !== 'fulfill' && !hasSequence && !ph('action')) {
        pushError(errors, path + '.action', 'action 只能是 abort 或 fulfill（或用 sequence 按命中次数分支）')
      }
      if (op.status !== undefined && !ph('status') && (!Number.isInteger(op.status) || op.status < 0)) {
        pushError(errors, path + '.status', 'status 必须是非负整数')
      }
      if (op.bodyFile !== undefined) checkNonEmptyString(op.bodyFile, path + '.bodyFile', errors, 'bodyFile')
      if (op.json !== undefined && op.bodyFile !== undefined) {
        pushError(errors, path, 'mock 的 json 与 bodyFile 不能同时出现')
      }
      if (op.clear !== undefined) checkBoolean(op.clear, path + '.clear', errors, 'clear', opts.allowPlaceholders === true)
      validateMockPlanFields(op, path, errors, opts)
      break
    }
    case 'apiCapture':
    case 'apiAssert':
    case 'order':
    case 'forbid':
    case 'paramDep':
      validateNetAssertOp(op, path, errors, opts)
      break
    case 'sleep': {
      if (!ph('ms') && (typeof op.ms !== 'number' || !Number.isFinite(op.ms) || op.ms < 0)) {
        pushError(errors, path + '.ms', 'ms 必须是非负数')
      }
      break
    }
    case 'screenshot': {
      // V3 R7：name 允许 ${var} 占位（步骤库参数 / inline --param），占位的变量来源由 validateOps 的
      // 未定义变量检查兜底；展开后在 dispatch 校验安全文件名（非法值 → invalid-screenshot-name）
      const hasPlaceholder = typeof op.name === 'string' && /\$\{[A-Za-z_][A-Za-z0-9_]*\}/.test(op.name)
      if (!ph('name') && !hasPlaceholder && (typeof op.name !== 'string' || !SHOT_NAME_RE.test(op.name))) {
        pushError(errors, path + '.name', 'name 必须是非空字符串且只含字母 / 数字 / . _ -（作文件名；可写 ${var} 占位）')
      }
      break
    }
    case 'setViewport': {
      if (!ph('width') && (!Number.isInteger(op.width) || op.width <= 0)) pushError(errors, path + '.width', 'width 必须是正整数')
      if (!ph('height') && (!Number.isInteger(op.height) || op.height <= 0)) pushError(errors, path + '.height', 'height 必须是正整数')
      break
    }
    case 'log': {
      if (typeof op.message !== 'string') pushError(errors, path + '.message', 'message 必须是字符串')
      break
    }
    default:
      break
  }
}

function validateOps(ops: any, prefix: string, errors: ValidationError[], savedVars: Set<string>, extraFields: string[] = [], opts: { allowPlaceholders?: boolean } = {}): void {
  if (ops === undefined) return
  if (!Array.isArray(ops)) {
    pushError(errors, prefix, prefix + ' 必须是 op 数组')
    return
  }
  for (let i = 0; i < ops.length; i += 1) {
    const op = ops[i]
    const path = prefix + '[' + i + ']'
    validateOp(op, path, errors, extraFields, opts)
    if (!isPlainObject(op)) continue
    for (const field of INTERPOLATED_FIELDS) {
      const value = op[field]
      if (typeof value !== 'string') continue
      for (const ref of findVarRefs(value)) {
        if (!savedVars.has(ref)) {
          // V3 R7：错误区分「未传参数」——提示三种提供方式
          pushError(errors, path + '.' + field, '引用了未定义的流程变量 ${' + ref + '}（需由前面的 evaluate.save 定义；inline flow 也可运行时 --param ' + ref + '=值 注入）')
        }
      }
    }
    for (const field of INTERPOLATED_ARRAY_FIELDS) {
      const value = op[field]
      if (!Array.isArray(value)) continue
      for (const item of value) {
        if (typeof item !== 'string') continue
        for (const ref of findVarRefs(item)) {
          if (!savedVars.has(ref)) {
            pushError(errors, path + '.' + field, '引用了未定义的流程变量 ${' + ref + '}（需由前面的 evaluate.save 定义；inline flow 也可运行时 --param ' + ref + '=值 注入）')
          }
        }
      }
    }
    if (op.op === 'evaluate' && isValidVarName(op.save)) savedVars.add(op.save)
  }
}

export interface ValidateFlowOptions {
  adapterName?: string
  adapterHasCastLocale?: boolean
  /** V3 R7：--param 提供的键（inline flow）在校验期视为已定义变量 */
  paramKeys?: string[]
}

export interface ValidationResult {
  ok: boolean
  errors: ValidationError[]
}

/**
 * 校验整份 flow。
 * options: { adapterName?: string, adapterHasCastLocale?: boolean, paramKeys?: string[] }
 * 返回 { ok, errors: [{ path, message }] }。
 */
function validateFlow(flow: any, options: ValidateFlowOptions = {}): ValidationResult {
  const errors: ValidationError[] = []
  if (!isPlainObject(flow)) {
    pushError(errors, '', 'flow 必须是 JSON 对象')
    return { ok: false, errors }
  }
  for (const key of Object.keys(flow)) {
    if (!TOP_LEVEL_FIELDS.includes(key)) pushError(errors, key, '未知顶层字段: ' + key)
  }
  if (flow.kind !== FLOW_KIND) pushError(errors, 'kind', 'kind 必须是 "' + FLOW_KIND + '"')
  if (flow.version !== FLOW_VERSION) pushError(errors, 'version', 'version 必须是 ' + FLOW_VERSION)
  if (typeof flow.name !== 'string' || !FLOW_NAME_RE.test(flow.name)) {
    pushError(errors, 'name', 'name 必须是字符串且只含字母 / 数字 / . _ -（作输出文件名）')
  }
  if (flow.target !== undefined) {
    if (typeof flow.target !== 'string' || !flow.target.trim()) pushError(errors, 'target', 'target 必须是非空字符串')
    else if (options.adapterName !== undefined && flow.target !== options.adapterName) {
      pushError(errors, 'target', 'flow.target "' + flow.target + '" 与适配器 "' + options.adapterName + '" 不一致')
    }
  }
  if (flow.locale !== undefined) {
    if (typeof flow.locale !== 'string' || !flow.locale.trim()) pushError(errors, 'locale', 'locale 必须是非空字符串')
    else if (options.adapterHasCastLocale === false) {
      pushError(errors, 'locale', 'flow 指定了 locale，但适配器未实现 castLocale')
    }
  }
  if (flow.baseUrl !== undefined) {
    if (typeof flow.baseUrl !== 'string' || !ABSOLUTE_URL_RE.test(flow.baseUrl)) {
      pushError(errors, 'baseUrl', 'baseUrl 必须是带协议的绝对 URL')
    }
  }
  if (flow.viewport !== undefined) {
    if (!isPlainObject(flow.viewport)) pushError(errors, 'viewport', 'viewport 必须是 { width, height } 对象')
    else {
      for (const key of Object.keys(flow.viewport)) {
        if (key !== 'width' && key !== 'height') pushError(errors, 'viewport.' + key, 'viewport 不支持未知字段 ' + key)
      }
      if (!Number.isInteger(flow.viewport.width) || flow.viewport.width <= 0) pushError(errors, 'viewport.width', 'viewport.width 必须是正整数')
      if (!Number.isInteger(flow.viewport.height) || flow.viewport.height <= 0) pushError(errors, 'viewport.height', 'viewport.height 必须是正整数')
    }
  }
  if (flow.frame !== undefined) checkNonEmptyString(flow.frame, 'frame', errors, 'frame')
  if (flow.stopOnFailure !== undefined) checkBoolean(flow.stopOnFailure, 'stopOnFailure', errors, 'stopOnFailure')
  if (flow.waitTimeout !== undefined) checkPositiveNumber(flow.waitTimeout, 'waitTimeout', errors, 'waitTimeout')
  if (flow.stallAfter !== undefined) checkPositiveNumber(flow.stallAfter, 'stallAfter', errors, 'stallAfter')
  if (flow.settledQuiet !== undefined) checkPositiveNumber(flow.settledQuiet, 'settledQuiet', errors, 'settledQuiet')
  if (flow.stepInterval !== undefined) checkNonNegativeInteger(flow.stepInterval, 'stepInterval', errors, 'stepInterval')
  if (flow.scenarioType !== undefined && normalizeScenarioTypes(flow.scenarioType) === null) {
    pushError(errors, 'scenarioType', 'scenarioType 必须是非空字符串或非空字符串数组（可多选，如 "request-order"）')
  }
  if (flow.description !== undefined) checkNonEmptyString(flow.description, 'description', errors, 'description')
  if (flow.expected !== undefined) checkNonEmptyString(flow.expected, 'expected', errors, 'expected')
  if (flow.expectedChecks !== undefined) {
    if (!Array.isArray(flow.expectedChecks) || flow.expectedChecks.length === 0) {
      pushError(errors, 'expectedChecks', 'expectedChecks 必须是非空检查 op 数组（assert / evaluate / request）')
    } else {
      flow.expectedChecks.forEach((check: any, index: number) => {
        if (!isPlainObject(check)) {
          pushError(errors, 'expectedChecks[' + index + ']', 'expectedChecks 每项必须是检查 op 对象')
        } else if (!EXPECTED_CHECK_OPS.includes(check.op)) {
          pushError(errors, 'expectedChecks[' + index + ']', 'expectedChecks 只允许只读检查 op（assert / evaluate / request）')
        }
      })
    }
  }
  if (flow.trace !== undefined) checkBoolean(flow.trace, 'trace', errors, 'trace')

  // 自动变量（pageUrl / lastFile，引擎运行时写入）视为已定义；V3 R7：--param 键同样视为已定义；
  // 步骤库参数已在展开期代入
  const savedVars = new Set<string>(AUTO_VARS)
  for (const key of options.paramKeys || []) {
    if (isValidVarName(key)) savedVars.add(key)
  }
  validateOps(flow.setup, 'setup', errors, savedVars)
  if (flow.steps === undefined) pushError(errors, 'steps', '缺少必填字段 steps')
  else if (!Array.isArray(flow.steps)) pushError(errors, 'steps', 'steps 必须是 op 数组')
  else if (flow.steps.length === 0) pushError(errors, 'steps', 'steps 不能为空数组')
  else validateOps(flow.steps, 'steps', errors, savedVars)
  if (Array.isArray(flow.expectedChecks)) {
    // V3 R10：expectedChecks 条目额外允许 label / message（可读结论），steps / setup 不允许
    for (let i = 0; i < flow.expectedChecks.length; i += 1) {
      const check: any = flow.expectedChecks[i]
      if (!isPlainObject(check)) continue
      for (const field of EXPECTED_CHECK_EXTRA_FIELDS) {
        if (check[field] !== undefined) checkNonEmptyString(check[field], 'expectedChecks[' + i + '].' + field, errors, field)
      }
    }
    validateOps(flow.expectedChecks, 'expectedChecks', errors, savedVars, EXPECTED_CHECK_EXTRA_FIELDS)
  }

  return { ok: errors.length === 0, errors }
}

/**
 * 校验单个 expectedChecks / 步骤库 checks 条目（V3 R10/R11）：
 * 只读检查 op 白名单 + label / message 额外面；allowPlaceholders 供步骤库参数占位放行。
 */
function validateExpectedCheckEntry(check: any, pathPrefix = 'check', opts: { allowPlaceholders?: boolean } = {}): ValidationResult {
  const errors: ValidationError[] = []
  if (!isPlainObject(check)) {
    pushError(errors, pathPrefix, '检查项必须是 op 对象')
    return { ok: false, errors }
  }
  if (!EXPECTED_CHECK_OPS.includes(check.op)) {
    pushError(errors, pathPrefix + '.op', '只允许只读检查 op（assert / evaluate / request / order / forbid / paramDep）')
    return { ok: false, errors }
  }
  for (const field of EXPECTED_CHECK_EXTRA_FIELDS) {
    if (check[field] !== undefined) checkNonEmptyString(check[field], pathPrefix + '.' + field, errors, field)
  }
  validateOp(check, pathPrefix, errors, EXPECTED_CHECK_EXTRA_FIELDS, opts)
  return { ok: errors.length === 0, errors }
}

/** 校验单个 op（live 控制通道临时插 op 复用同一份定义；步骤库定义传 allowPlaceholders 放行参数占位）。 */
function validateSingleOp(op: any, pathPrefix = 'op', opts: { allowPlaceholders?: boolean } = {}): ValidationResult {
  const errors: ValidationError[] = []
  validateOp(op, pathPrefix, errors, [], opts)
  return { ok: errors.length === 0, errors }
}

/** 校验失败时格式化成可读多行文本。 */
function formatValidationErrors(errors: ValidationError[] | null | undefined): string {
  return (errors || []).map((e) => '  - ' + (e.path || '(root)') + ': ' + e.message).join('\n')
}

export {
  FLOW_KIND,
  FLOW_VERSION,
  OP_DEFS,
  TOP_LEVEL_FIELDS,
  SAFE_FILE_NAME_RE,
  EXPECTED_CHECK_OPS,
  SHOT_NAME_RE,
  validateFlow,
  validateSingleOp,
  validateExpectedCheckEntry,
  formatValidationErrors,
}
