/**
 * 网络断言板块 · 校验层（V3 R2/R4 + 接口契约断言方案）：flowSchema.cts 的校验委托到这里。
 * 校验期整体拒绝：未知字段（OP_DEFS 白名单在 flowSchema）/ 类型不符 / 缺必填 / 互斥字段 /
 * 非法 urlPattern / apiAssert 期望 JSON 预编译 schema 失败 / paramDep.in 选择器非法。
 */

import { validateUrlPattern } from '../lib/network.cjs'
import { isVarPlaceholder } from '../lib/vars.cjs'
import { compileExpectedSchema } from './assertJson.cjs'
import { parseInSelector } from './order.cjs'

export interface SchemaError {
  path: string
  message: string
}

export const NETWORK_OPS: readonly string[] = Object.freeze(['apiCapture', 'apiAssert', 'order', 'forbid', 'paramDep'])
/** expectedChecks 允许的网络断言检查 op（只读：不派发动作，只判定）。 */
export const EXPECTED_NETWORK_CHECK_OPS: readonly string[] = Object.freeze(['order', 'forbid', 'paramDep'])

function isPlainObject(value: unknown): value is Record<string, any> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function err(errors: SchemaError[], path: string, message: string): void {
  errors.push({ path, message })
}

function checkNonEmptyString(value: unknown, path: string, errors: SchemaError[], label: string): boolean {
  if (typeof value !== 'string' || !value.trim()) {
    err(errors, path, label + ' 必须是非空字符串')
    return false
  }
  return true
}

function checkPositiveNumber(value: unknown, path: string, errors: SchemaError[], label: string): boolean {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    err(errors, path, label + ' 必须是正数')
    return false
  }
  return true
}

function checkNonNegativeNumber(value: unknown, path: string, errors: SchemaError[], label: string): boolean {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    err(errors, path, label + ' 必须是非负数')
    return false
  }
  return true
}

function checkNonNegativeInteger(value: unknown, path: string, errors: SchemaError[], label: string): boolean {
  if (!Number.isInteger(value) || (value as number) < 0) {
    err(errors, path, label + ' 必须是非负整数')
    return false
  }
  return true
}

function checkBoolean(value: unknown, path: string, errors: SchemaError[], label: string): boolean {
  if (typeof value !== 'boolean') {
    err(errors, path, label + ' 必须是布尔值')
    return false
  }
  return true
}

function checkUrlPatternField(op: any, path: string, errors: SchemaError[], required: boolean): void {
  if (op.urlPattern === undefined) {
    if (required) err(errors, path + '.urlPattern', '缺少必填字段 urlPattern')
    return
  }
  const problem = validateUrlPattern(op.urlPattern)
  if (problem) err(errors, path + '.urlPattern', problem)
}

function checkHeadersField(op: any, field: 'headers' | 'requestHeaders', path: string, errors: SchemaError[]): void {
  const value = op[field]
  if (value === undefined) return
  if (!isPlainObject(value)) {
    err(errors, path + '.' + field, field + ' 必须是 { 头名: 字符串 } 对象')
    return
  }
  for (const key of Object.keys(value)) {
    if (typeof value[key] !== 'string' || !value[key].trim()) {
      err(errors, path + '.' + field + '.' + key, field + '.' + key + ' 必须是非空字符串')
    }
  }
}

/** request op 次数断言字段校验（V3 R4：count / atMost / not；opts 允许步骤库参数占位放行）。 */
function validateRequestCountFields(op: any, path: string, errors: SchemaError[], opts: { allowPlaceholders?: boolean } = {}): void {
  const ph = (field: string): boolean => opts.allowPlaceholders === true && isVarPlaceholder(op[field])
  if (op.count !== undefined) {
    if (!ph('count') && (!Number.isInteger(op.count) || op.count < 0)) err(errors, path + '.count', 'count 必须是非负整数（恰好命中次数）')
  }
  if (op.atMost !== undefined) {
    if (!ph('atMost') && (!Number.isInteger(op.atMost) || op.atMost < 0)) err(errors, path + '.atMost', 'atMost 必须是非负整数（命中次数上限）')
  }
  if (op.not !== undefined && !ph('not')) checkBoolean(op.not, path + '.not', errors, 'not')
  if (op.count !== undefined && op.atLeast !== undefined) err(errors, path, 'request 的 count 与 atLeast 不能同时出现（count 已是精确次数）')
  if (op.count !== undefined && op.atMost !== undefined) err(errors, path, 'request 的 count 与 atMost 不能同时出现')
  if (op.not === true && (op.count !== undefined || op.atLeast !== undefined || op.atMost !== undefined)) {
    err(errors, path, 'request 的 not（禁止请求）不能与 count / atLeast / atMost 同时出现')
  }
}

const MOCK_SEQUENCE_ENTRY_FIELDS = ['action', 'status', 'json', 'bodyFile', 'delayMs']

/** mock 延迟与按命中次数分支校验（V3 R4：delayMs / sequence / failTimes；opts 允许步骤库参数占位放行）。 */
function validateMockPlanFields(op: any, path: string, errors: SchemaError[], opts: { allowPlaceholders?: boolean } = {}): void {
  const ph = (field: string): boolean => opts.allowPlaceholders === true && isVarPlaceholder(op[field])
  if (op.delayMs !== undefined && !ph('delayMs')) checkNonNegativeNumber(op.delayMs, path + '.delayMs', errors, 'delayMs')
  if (op.failTimes !== undefined) {
    if (!ph('failTimes')) checkNonNegativeInteger(op.failTimes, path + '.failTimes', errors, 'failTimes')
    if (op.sequence !== undefined) err(errors, path, 'mock 的 sequence 与 failTimes 不能同时出现')
  }
  if (op.sequence === undefined) return
  if (op.sequence !== null && !Array.isArray(op.sequence)) {
    err(errors, path + '.sequence', 'sequence 必须是响应计划数组（按命中次序）')
    return
  }
  if (!Array.isArray(op.sequence) || op.sequence.length === 0) {
    err(errors, path + '.sequence', 'sequence 必须是非空数组')
    return
  }
  if (op.json !== undefined || op.bodyFile !== undefined) {
    err(errors, path, 'mock 的 sequence 与顶层 json / bodyFile 不能同时出现（各项自带响应体）')
  }
  op.sequence.forEach((entry: any, i: number) => {
    const p = path + '.sequence[' + i + ']'
    if (!isPlainObject(entry)) { err(errors, p, 'sequence 项必须是对象'); return }
    for (const key of Object.keys(entry)) {
      if (!MOCK_SEQUENCE_ENTRY_FIELDS.includes(key)) err(errors, p + '.' + key, 'sequence 项不支持未知字段 ' + key)
    }
    if (entry.action !== 'abort' && entry.action !== 'fulfill') err(errors, p + '.action', 'sequence 项的 action 只能是 abort 或 fulfill')
    if (entry.status !== undefined && (!Number.isInteger(entry.status) || entry.status < 0)) err(errors, p + '.status', 'sequence 项的 status 必须是非负整数')
    if (entry.bodyFile !== undefined) checkNonEmptyString(entry.bodyFile, p + '.bodyFile', errors, 'bodyFile')
    if (entry.json !== undefined && entry.bodyFile !== undefined) err(errors, p, 'sequence 项的 json 与 bodyFile 不能同时出现')
    if (entry.delayMs !== undefined) checkNonNegativeNumber(entry.delayMs, p + '.delayMs', errors, 'delayMs')
  })
}

const API_ASSERT_CONDITION_FIELDS = ['status', 'responseJson', 'requestJson', 'responseContains', 'requestContains', 'headers', 'requestHeaders']

/** 校验网络断言 op（apiCapture / apiAssert / order / forbid / paramDep；opts 允许步骤库参数占位放行）。 */
function validateNetAssertOp(op: any, path: string, errors: SchemaError[], opts: { allowPlaceholders?: boolean } = {}): void {
  const ph = (field: string): boolean => opts.allowPlaceholders === true && isVarPlaceholder(op[field])
  switch (op.op) {
    case 'apiCapture': {
      checkUrlPatternField(op, path, errors, false)
      if (op.method !== undefined) checkNonEmptyString(op.method, path + '.method', errors, 'method')
      break
    }
    case 'apiAssert': {
      checkUrlPatternField(op, path, errors, true)
      if (op.method !== undefined) checkNonEmptyString(op.method, path + '.method', errors, 'method')
      if (op.status !== undefined && !ph('status') && (!Number.isInteger(op.status) || op.status < 0)) err(errors, path + '.status', 'status 必须是非负整数')
      if (op.atLeast !== undefined && !ph('atLeast') && (!Number.isInteger(op.atLeast) || op.atLeast < 1)) err(errors, path + '.atLeast', 'atLeast 必须是 ≥ 1 的整数')
      if (op.timeout !== undefined && !ph('timeout')) checkPositiveNumber(op.timeout, path + '.timeout', errors, 'timeout')
      if (op.mode !== undefined && op.mode !== 'subset' && op.mode !== 'exact') err(errors, path + '.mode', 'mode 只能是 subset 或 exact')
      if (op.responseContains !== undefined) checkNonEmptyString(op.responseContains, path + '.responseContains', errors, 'responseContains')
      if (op.requestContains !== undefined) checkNonEmptyString(op.requestContains, path + '.requestContains', errors, 'requestContains')
      checkHeadersField(op, 'headers', path, errors)
      checkHeadersField(op, 'requestHeaders', path, errors)
      if (!API_ASSERT_CONDITION_FIELDS.some((field) => op[field] !== undefined)) {
        err(errors, path, 'apiAssert 至少需要一个断言条件字段（' + API_ASSERT_CONDITION_FIELDS.join(' / ') + '）')
      }
      const mode = op.mode === 'exact' ? 'exact' : 'subset'
      for (const field of ['responseJson', 'requestJson']) {
        if (op[field] === undefined) continue
        try {
          compileExpectedSchema(op[field], mode)
        } catch (e: any) {
          err(errors, path + '.' + field, 'apiAssert 期望 JSON 预编译失败: ' + (e && e.message ? e.message : String(e)))
        }
      }
      break
    }
    case 'order': {
      if (!Array.isArray(op.urls)) {
        err(errors, path + '.urls', 'order 需要 urls 字符串数组（≥2 项，按依赖顺序）')
      } else if (op.urls.length < 2) {
        err(errors, path + '.urls', 'order 的 urls 至少需要 2 项（链式展开成逐对约束）')
      } else {
        op.urls.forEach((url: any, i: number) => {
          const problem = validateUrlPattern(url)
          if (problem) err(errors, path + '.urls[' + i + ']', problem)
        })
      }
      if (op.strict !== undefined) checkBoolean(op.strict, path + '.strict', errors, 'strict')
      if (op.frame !== undefined) checkNonEmptyString(op.frame, path + '.frame', errors, 'frame')
      break
    }
    case 'forbid': {
      checkUrlPatternField(op, path, errors, true)
      if (op.method !== undefined) checkNonEmptyString(op.method, path + '.method', errors, 'method')
      if (op.frame !== undefined) checkNonEmptyString(op.frame, path + '.frame', errors, 'frame')
      break
    }
    case 'paramDep': {
      const reqProblem = validateUrlPattern(op.request)
      if (op.request === undefined) err(errors, path + '.request', '缺少必填字段 request（目标请求 urlPattern）')
      else if (reqProblem) err(errors, path + '.request', reqProblem)
      if (op.from === undefined) err(errors, path + '.from', '缺少必填字段 from（来源请求 urlPattern）')
      else {
        const fromProblem = validateUrlPattern(op.from)
        if (fromProblem) err(errors, path + '.from', fromProblem)
      }
      if (checkNonEmptyString(op.field, path + '.field', errors, 'field')) {
        if (!/^[A-Za-z0-9_$.[\]-]+$/.test(op.field) || op.field.startsWith('.') || op.field.endsWith('.')) {
          err(errors, path + '.field', 'field 必须是点路径 / 下标路径（如 items[0].id）')
        }
      }
      if (op.in === undefined) err(errors, path + '.in', '缺少必填字段 in（query.<名> / body.<路径> / body）')
      else {
        const selector = parseInSelector(op.in)
        if (selector.kind === 'invalid') err(errors, path + '.in', selector.error)
      }
      if (op.frame !== undefined) checkNonEmptyString(op.frame, path + '.frame', errors, 'frame')
      break
    }
    default:
      break
  }
}

export {
  validateNetAssertOp,
  validateRequestCountFields,
  validateMockPlanFields,
}
