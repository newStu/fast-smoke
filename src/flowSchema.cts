/**
 * flow / op 定义与校验（纯函数，node --test 直测）。2026-12-21 BC5 迁 TS（行为零变化）。
 * 契约 v1 见方案「流程文件格式（契约 v1）」「op 原语（V1 清单）」。
 * 校验期整体拒绝：未知 op / 未知字段 / 缺必填字段 / 类型不符 / 未定义 ${var} 引用 /
 * evaluate 的 js 编译不过（new Function 只编译不执行；含 ${var} 占位时先替换成占位标识再编译）。
 */

import { classifyEvaluateJs, isValidVarName, findVarRefs, INTERPOLATED_FIELDS, INTERPOLATED_ARRAY_FIELDS, AUTO_VARS } from './lib/vars.cjs'
import { validateTarget } from './lib/targetSelector.cjs'
import { validateUrlPattern } from './lib/network.cjs'

export interface ValidationError {
  path: string
  message: string
}

const FLOW_KIND = 'smoke-flow'
const FLOW_VERSION = 1

const FLOW_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const SHOT_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const TOP_LEVEL_FIELDS = ['kind', 'version', 'name', 'target', 'locale', 'baseUrl', 'viewport', 'stopOnFailure', 'waitTimeout', 'stallAfter', 'settledQuiet', 'stepInterval', 'expected', 'expectedChecks', 'trace', 'setup', 'steps']
const KEY_MODIFIERS = ['Control', 'Ctrl', 'Shift', 'Alt', 'Meta']
/** 用例预期结果检查允许的只读 op（assert 内容级 / evaluate 自定义谓词 / request 接口检查）。 */
const EXPECTED_CHECK_OPS = ['assert', 'evaluate', 'request']

/** 每个 op 允许的字段（不含 op 自身）。新增原语先在这里与 validateOp 补定义，再补方案表格。 */
const OP_DEFS: Record<string, { fields: string[] }> = {
  goto: { fields: ['url', 'path', 'waitTimeout'] },
  click: { fields: ['target', 'button', 'double', 'offset', 'waitTimeout', 'index'] },
  move: { fields: ['target', 'x', 'y', 'waitTimeout', 'index'] },
  input: { fields: ['target', 'value', 'clear', 'pressEnter', 'waitTimeout', 'index'] },
  key: { fields: ['key', 'modifiers'] },
  selectOption: { fields: ['target', 'label', 'optionTarget', 'waitTimeout', 'index'] },
  upload: { fields: ['target', 'files', 'waitTimeout', 'index'] },
  scroll: { fields: ['target', 'to', 'x', 'y', 'index'] },
  wait: { fields: ['target', 'state', 'timeout', 'index'] },
  waitGone: { fields: ['target', 'timeout', 'index'] },
  assert: { fields: ['target', 'exists', 'hidden', 'text', 'contains', 'count', 'index'] },
  evaluate: { fields: ['js', 'save'] },
  request: { fields: ['urlPattern', 'method', 'status', 'atLeast', 'timeout'] },
  mock: { fields: ['urlPattern', 'action', 'status', 'json', 'bodyFile', 'clear'] },
  sleep: { fields: ['ms'] },
  screenshot: { fields: ['name'] },
  setViewport: { fields: ['width', 'height'] },
  log: { fields: ['message'] },
}

function isPlainObject(value: unknown): value is Record<string, any> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function pushError(errors: ValidationError[], path: string, message: string): void {
  errors.push({ path, message })
}

function checkPositiveNumber(value: unknown, path: string, errors: ValidationError[], label: string): boolean {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    pushError(errors, path, label + ' 必须是正数')
    return false
  }
  return true
}

function checkNonNegativeInteger(value: unknown, path: string, errors: ValidationError[], label: string): boolean {
  if (!Number.isInteger(value) || (value as number) < 0) {
    pushError(errors, path, label + ' 必须是非负整数')
    return false
  }
  return true
}

function checkBoolean(value: unknown, path: string, errors: ValidationError[], label: string): boolean {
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

function checkTargetField(op: any, path: string, errors: ValidationError[]): void {
  const target = op.target
  if (target === undefined) {
    pushError(errors, path + '.target', '缺少必填字段 target')
    return
  }
  const problem = validateTarget(target)
  if (problem) pushError(errors, path + '.target', problem)
}

function checkIndexField(op: any, path: string, errors: ValidationError[]): void {
  if (op.index !== undefined) checkNonNegativeInteger(op.index, path + '.index', errors, 'index')
}

function validateOp(op: any, path: string, errors: ValidationError[]): void {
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
    if (!def.fields.includes(key)) pushError(errors, path + '.' + key, 'op "' + name + '" 不支持未知字段 ' + key)
  }
  if (op.index !== undefined) checkIndexField(op, path, errors)

  switch (name) {
    case 'goto': {
      const hasUrl = op.url !== undefined
      const hasPath = op.path !== undefined
      if (!hasUrl && !hasPath) pushError(errors, path, 'goto 需要 url 或 path 其一')
      else if (hasUrl && hasPath) pushError(errors, path, 'goto 的 url 与 path 不能同时出现')
      if (hasUrl) checkNonEmptyString(op.url, path + '.url', errors, 'url')
      if (hasPath) checkNonEmptyString(op.path, path + '.path', errors, 'path')
      if (op.waitTimeout !== undefined) checkPositiveNumber(op.waitTimeout, path + '.waitTimeout', errors, 'waitTimeout')
      break
    }
    case 'click': {
      checkTargetField(op, path, errors)
      if (op.button !== undefined && op.button !== 'left' && op.button !== 'right') {
        pushError(errors, path + '.button', 'button 只能是 left 或 right')
      }
      if (op.double !== undefined) checkBoolean(op.double, path + '.double', errors, 'double')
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
      if (op.waitTimeout !== undefined) checkPositiveNumber(op.waitTimeout, path + '.waitTimeout', errors, 'waitTimeout')
      break
    }
    case 'move': {
      const hasTarget = op.target !== undefined
      const hasCoords = op.x !== undefined || op.y !== undefined
      if (!hasTarget && !hasCoords) pushError(errors, path, 'move 需要 target 或 x/y 坐标')
      if (hasTarget && hasCoords) pushError(errors, path, 'move 的 target 与 x/y 不能同时出现')
      if (hasTarget) checkTargetField(op, path, errors)
      if (hasCoords) {
        if (typeof op.x !== 'number' || !Number.isFinite(op.x)) pushError(errors, path + '.x', 'x 必须是数字（与 y 成对）')
        if (typeof op.y !== 'number' || !Number.isFinite(op.y)) pushError(errors, path + '.y', 'y 必须是数字（与 x 成对）')
      }
      if (op.waitTimeout !== undefined) checkPositiveNumber(op.waitTimeout, path + '.waitTimeout', errors, 'waitTimeout')
      break
    }
    case 'input': {
      checkTargetField(op, path, errors)
      if (op.value === undefined) pushError(errors, path + '.value', '缺少必填字段 value')
      else if (typeof op.value !== 'string') pushError(errors, path + '.value', 'value 必须是字符串')
      if (op.clear !== undefined) checkBoolean(op.clear, path + '.clear', errors, 'clear')
      if (op.pressEnter !== undefined) checkBoolean(op.pressEnter, path + '.pressEnter', errors, 'pressEnter')
      if (op.waitTimeout !== undefined) checkPositiveNumber(op.waitTimeout, path + '.waitTimeout', errors, 'waitTimeout')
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
      checkTargetField(op, path, errors)
      checkNonEmptyString(op.label, path + '.label', errors, 'label')
      if (op.optionTarget !== undefined) checkNonEmptyString(op.optionTarget, path + '.optionTarget', errors, 'optionTarget')
      if (op.waitTimeout !== undefined) checkPositiveNumber(op.waitTimeout, path + '.waitTimeout', errors, 'waitTimeout')
      break
    }
    case 'upload': {
      // 文件上传（V2）：点击 target 触发文件选择器（filechooser），再把 files 里的文件设进去。
      // files 路径相对 flow 运行 cwd（与 mock bodyFile 同规则），绝对路径原样。
      checkTargetField(op, path, errors)
      if (!Array.isArray(op.files) || op.files.length === 0) {
        pushError(errors, path + '.files', 'files 必须是非空字符串数组（至少一个文件路径，相对 cwd 或绝对路径）')
      } else {
        for (let i = 0; i < op.files.length; i += 1) {
          if (typeof op.files[i] !== 'string' || !op.files[i].trim()) {
            pushError(errors, path + '.files[' + i + ']', 'files[' + i + '] 必须是非空字符串')
          }
        }
      }
      if (op.waitTimeout !== undefined) checkPositiveNumber(op.waitTimeout, path + '.waitTimeout', errors, 'waitTimeout')
      break
    }
    case 'scroll': {
      checkTargetField(op, path, errors)
      const hasTo = op.to !== undefined
      const hasCoords = op.x !== undefined || op.y !== undefined
      if (hasTo && hasCoords) pushError(errors, path, 'scroll 的 to 与 x/y 不能同时出现')
      if (!hasTo && !hasCoords) pushError(errors, path, 'scroll 需要 to（top/bottom）或 x/y 其一')
      if (hasTo && op.to !== 'top' && op.to !== 'bottom') pushError(errors, path + '.to', 'to 只能是 top 或 bottom')
      for (const axis of ['x', 'y']) {
        if (op[axis] !== undefined && (typeof op[axis] !== 'number' || !Number.isFinite(op[axis]))) {
          pushError(errors, path + '.' + axis, axis + ' 必须是数字')
        }
      }
      break
    }
    case 'wait': {
      checkTargetField(op, path, errors)
      if (op.state !== undefined && op.state !== 'visible' && op.state !== 'existent') {
        pushError(errors, path + '.state', 'state 只能是 visible 或 existent')
      }
      if (op.timeout !== undefined) checkPositiveNumber(op.timeout, path + '.timeout', errors, 'timeout')
      break
    }
    case 'waitGone': {
      checkTargetField(op, path, errors)
      if (op.timeout !== undefined) checkPositiveNumber(op.timeout, path + '.timeout', errors, 'timeout')
      break
    }
    case 'assert': {
      checkTargetField(op, path, errors)
      const hasCheck = ['exists', 'hidden', 'text', 'contains', 'count'].some((key) => op[key] !== undefined)
      if (!hasCheck) pushError(errors, path, 'assert 需要 exists / hidden / text / contains / count 至少其一')
      if (op.exists !== undefined) checkBoolean(op.exists, path + '.exists', errors, 'exists')
      if (op.hidden !== undefined) checkBoolean(op.hidden, path + '.hidden', errors, 'hidden')
      if (op.text !== undefined && typeof op.text !== 'string') pushError(errors, path + '.text', 'text 必须是字符串')
      if (op.contains !== undefined && typeof op.contains !== 'string') pushError(errors, path + '.contains', 'contains 必须是字符串')
      if (op.count !== undefined) checkNonNegativeInteger(op.count, path + '.count', errors, 'count')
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
      if (op.status !== undefined && (!Number.isInteger(op.status) || op.status < 0)) {
        pushError(errors, path + '.status', 'status 必须是非负整数')
      }
      if (op.atLeast !== undefined && (!Number.isInteger(op.atLeast) || op.atLeast < 1)) {
        pushError(errors, path + '.atLeast', 'atLeast 必须是 ≥ 1 的整数')
      }
      if (op.timeout !== undefined) checkPositiveNumber(op.timeout, path + '.timeout', errors, 'timeout')
      break
    }
    case 'mock': {
      if (op.urlPattern === undefined) pushError(errors, path + '.urlPattern', '缺少必填字段 urlPattern')
      else {
        const problem = validateUrlPattern(op.urlPattern)
        if (problem) pushError(errors, path + '.urlPattern', problem)
      }
      if (op.action !== 'abort' && op.action !== 'fulfill') {
        pushError(errors, path + '.action', 'action 只能是 abort 或 fulfill')
      }
      if (op.status !== undefined && (!Number.isInteger(op.status) || op.status < 0)) {
        pushError(errors, path + '.status', 'status 必须是非负整数')
      }
      if (op.bodyFile !== undefined) checkNonEmptyString(op.bodyFile, path + '.bodyFile', errors, 'bodyFile')
      if (op.json !== undefined && op.bodyFile !== undefined) {
        pushError(errors, path, 'mock 的 json 与 bodyFile 不能同时出现')
      }
      if (op.clear !== undefined) checkBoolean(op.clear, path + '.clear', errors, 'clear')
      break
    }
    case 'sleep': {
      if (typeof op.ms !== 'number' || !Number.isFinite(op.ms) || op.ms < 0) {
        pushError(errors, path + '.ms', 'ms 必须是非负数')
      }
      break
    }
    case 'screenshot': {
      if (typeof op.name !== 'string' || !SHOT_NAME_RE.test(op.name)) {
        pushError(errors, path + '.name', 'name 必须是非空字符串且只含字母 / 数字 / . _ -（作文件名）')
      }
      break
    }
    case 'setViewport': {
      if (!Number.isInteger(op.width) || op.width <= 0) pushError(errors, path + '.width', 'width 必须是正整数')
      if (!Number.isInteger(op.height) || op.height <= 0) pushError(errors, path + '.height', 'height 必须是正整数')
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

function validateOps(ops: any, prefix: string, errors: ValidationError[], savedVars: Set<string>): void {
  if (ops === undefined) return
  if (!Array.isArray(ops)) {
    pushError(errors, prefix, prefix + ' 必须是 op 数组')
    return
  }
  for (let i = 0; i < ops.length; i += 1) {
    const op = ops[i]
    const path = prefix + '[' + i + ']'
    validateOp(op, path, errors)
    if (!isPlainObject(op)) continue
    for (const field of INTERPOLATED_FIELDS) {
      const value = op[field]
      if (typeof value !== 'string') continue
      for (const ref of findVarRefs(value)) {
        if (!savedVars.has(ref)) {
          pushError(errors, path + '.' + field, '引用了未定义的流程变量 ${' + ref + '}（需由前面的 evaluate.save 定义）')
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
            pushError(errors, path + '.' + field, '引用了未定义的流程变量 ${' + ref + '}（需由前面的 evaluate.save 定义）')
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
}

export interface ValidationResult {
  ok: boolean
  errors: ValidationError[]
}

/**
 * 校验整份 flow。
 * options: { adapterName?: string, adapterHasCastLocale?: boolean }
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
    if (typeof flow.baseUrl !== 'string' || !/^[a-z][a-z0-9+.-]*:\/\//i.test(flow.baseUrl)) {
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
  if (flow.stopOnFailure !== undefined) checkBoolean(flow.stopOnFailure, 'stopOnFailure', errors, 'stopOnFailure')
  if (flow.waitTimeout !== undefined) checkPositiveNumber(flow.waitTimeout, 'waitTimeout', errors, 'waitTimeout')
  if (flow.stallAfter !== undefined) checkPositiveNumber(flow.stallAfter, 'stallAfter', errors, 'stallAfter')
  if (flow.settledQuiet !== undefined) checkPositiveNumber(flow.settledQuiet, 'settledQuiet', errors, 'settledQuiet')
  if (flow.stepInterval !== undefined) checkNonNegativeInteger(flow.stepInterval, 'stepInterval', errors, 'stepInterval')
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

  // 自动变量（pageUrl / lastFile，引擎运行时写入）视为已定义；参数已由步骤库展开期代入
  const savedVars = new Set<string>(AUTO_VARS)
  validateOps(flow.setup, 'setup', errors, savedVars)
  if (flow.steps === undefined) pushError(errors, 'steps', '缺少必填字段 steps')
  else if (!Array.isArray(flow.steps)) pushError(errors, 'steps', 'steps 必须是 op 数组')
  else if (flow.steps.length === 0) pushError(errors, 'steps', 'steps 不能为空数组')
  else validateOps(flow.steps, 'steps', errors, savedVars)
  if (Array.isArray(flow.expectedChecks)) validateOps(flow.expectedChecks, 'expectedChecks', errors, savedVars)

  return { ok: errors.length === 0, errors }
}

/** 校验单个 op（live 控制通道临时插 op 复用同一份定义）。 */
function validateSingleOp(op: any, pathPrefix = 'op'): ValidationResult {
  const errors: ValidationError[] = []
  validateOp(op, pathPrefix, errors)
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
  validateFlow,
  validateSingleOp,
  formatValidationErrors,
}
