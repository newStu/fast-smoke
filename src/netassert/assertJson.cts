/**
 * 网络断言板块 · JSON / 头 / 文本契约断言纯函数（接口契约断言方案 P1，与 V3 R2/R4 合并落地）。
 * - expectedToSchema(value, mode)：期望 JSON → JSON Schema（subset 对象子集 + 数组位置前缀 / exact 完全匹配）；
 * - validateJsonExpected(actual, expected, mode)：Ajv 校验 → 规范化 mismatch（路径 $.runs[0].status）；
 * - matchHeaders：头名大小写不敏感 + 值「实际包含期望」不区分大小写；
 * - matchTextContains：原始文本子串（大小写敏感）。
 * mismatch 统一形状：{ path, kind, expected?, actual? }，kind 枚举见 API_MISMATCH_KIND 说明。
 */

import AjvModule from 'ajv'

const AjvCtor: any = (AjvModule as any) && (AjvModule as any).default ? (AjvModule as any).default : AjvModule
const ajv = new AjvCtor({ allErrors: true, strict: false })

export type JsonMatchMode = 'subset' | 'exact'

export interface Mismatch {
  path: string
  kind: string
  expected?: unknown
  actual?: unknown
  message?: string
  /** 断言侧标注（契约文档着色用）：headers / requestHeaders / request / response；由 evaluateExchangeAgainstSpec 填 */
  side?: string
}

export interface JsonAssertResult {
  ok: boolean
  mismatches: Mismatch[]
  totalMismatches: number
}

const MISMATCH_LIMIT = 50

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

/** 期望 JSON 值 → JSON Schema（两档）。纯函数，可在校验期预编译。 */
function expectedToSchema(value: unknown, mode: JsonMatchMode = 'subset'): any {
  const exact = mode === 'exact'
  if (Array.isArray(value)) {
    const schemas = value.map((item) => expectedToSchema(item, mode))
    if (schemas.length === 0) {
      return exact
        ? { type: 'array', minItems: 0, maxItems: 0 }
        : { type: 'array' }
    }
    if (exact) {
      return { type: 'array', minItems: schemas.length, maxItems: schemas.length, items: schemas, additionalItems: false }
    }
    return { type: 'array', minItems: schemas.length, items: schemas, additionalItems: true }
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value)
    const properties: Record<string, unknown> = {}
    for (const key of keys) properties[key] = expectedToSchema(value[key], mode)
    if (keys.length === 0) {
      return exact ? { type: 'object', additionalProperties: false } : { type: 'object' }
    }
    const schema: any = { type: 'object', required: keys, properties }
    if (exact) schema.additionalProperties = false
    return schema
  }
  // 原始值（string / number / boolean / null）
  if (value === null) return { const: null }
  return { const: value }
}

/** JSON Pointer（Ajv instancePath：`/runs/0/status`）→ 可读路径（`$.runs[0].status`）。 */
function pointerToPath(pointer: unknown): string {
  const raw = String(pointer == null ? '' : pointer)
  if (!raw) return '$'
  const segments = raw.split('/').slice(1).map((seg) => seg.replace(/~1/g, '/').replace(/~0/g, '~'))
  let out = '$'
  for (const seg of segments) {
    if (/^(0|[1-9]\d*)$/.test(seg)) out += '[' + seg + ']'
    else if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(seg)) out += '.' + seg
    else out += '[' + JSON.stringify(seg) + ']'
  }
  return out
}

/** 按 JSON Pointer 从实际值取子值（拿不到返回 undefined）。 */
function valueAtPointer(root: unknown, pointer: unknown): unknown {
  const raw = String(pointer == null ? '' : pointer)
  if (!raw) return root
  let current: any = root
  for (const rawSeg of raw.split('/').slice(1)) {
    const seg = rawSeg.replace(/~1/g, '/').replace(/~0/g, '~')
    if (current === null || current === undefined) return undefined
    if (Array.isArray(current)) {
      const idx = Number(seg)
      if (!Number.isInteger(idx) || idx < 0 || idx >= current.length) return undefined
      current = current[idx]
    } else if (typeof current === 'object') {
      if (!Object.prototype.hasOwnProperty.call(current, seg)) return undefined
      current = (current as any)[seg]
    } else {
      return undefined
    }
  }
  return current
}

/** Ajv 错误 → 规范化 mismatch（missing / unexpected / type-mismatch / value-mismatch / length）。 */
function ajvErrorToMismatch(err: any, actualRoot: unknown): Mismatch {
  const keyword = String((err && err.keyword) || '')
  const basePath = pointerToPath(err && err.instancePath)
  const params = (err && err.params) || {}
  if (keyword === 'required') {
    const missing = String(params.missingProperty || '')
    const path = basePath === '$' ? '$.' + missing : basePath + '.' + missing
    return { path, kind: 'missing', expected: missing }
  }
  if (keyword === 'additionalProperties') {
    const extra = String(params.additionalProperty || '')
    const path = basePath === '$' ? '$.' + extra : basePath + '.' + extra
    return { path, kind: 'unexpected', actual: valueAtPointer(actualRoot, (err.instancePath || '') + '/' + extra.replace(/~/g, '~0').replace(/\//g, '~1')) }
  }
  const actual = valueAtPointer(actualRoot, err && err.instancePath)
  if (keyword === 'type') {
    return { path: basePath, kind: 'type-mismatch', expected: params.type, actual: typeNameOf(actual) }
  }
  if (keyword === 'const') {
    return { path: basePath, kind: 'value-mismatch', expected: params.allowedValue, actual }
  }
  if (keyword === 'enum') {
    return { path: basePath, kind: 'value-mismatch', expected: params.allowedValues, actual }
  }
  if (keyword === 'minItems' || keyword === 'maxItems' || keyword === 'additionalItems') {
    return { path: basePath, kind: 'length', expected: keyword === 'minItems' ? { minItems: params.limit } : keyword === 'maxItems' ? { maxItems: params.limit } : 'no extra items', actual: Array.isArray(actual) ? actual.length : actual }
  }
  return { path: basePath, kind: 'value-mismatch', expected: (err && err.message) || undefined, actual }
}

function typeNameOf(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  return typeof value
}

/** 预编译期望值的 schema（校验期 / 运行时共用；失败抛错由调用方转校验错误）。 */
function compileExpectedSchema(expected: unknown, mode: JsonMatchMode = 'subset'): { validate: (data: unknown) => boolean; errors: () => any[] } {
  const schema = expectedToSchema(expected, mode)
  let validate: any
  try {
    validate = ajv.compile(schema)
  } catch (err: any) {
    const message = err && err.message ? err.message : String(err)
    throw new Error('期望 JSON 无法生成 schema: ' + message)
  }
  return {
    validate: (data: unknown) => !!validate(data),
    errors: () => (Array.isArray(validate.errors) ? validate.errors : []),
  }
}

/** 校验实际 JSON 与期望值（两档），返回规范化 mismatch（按路径字典序，>50 条截断附 totalMismatches）。 */
function validateJsonExpected(actualJson: unknown, expected: unknown, mode: JsonMatchMode = 'subset'): JsonAssertResult {
  let compiled: { validate: (data: unknown) => boolean; errors: () => any[] }
  try {
    compiled = compileExpectedSchema(expected, mode)
  } catch (err: any) {
    return { ok: false, mismatches: [{ path: '$', kind: 'value-mismatch', expected: expectedToSchema(expected, mode), actual: (err && err.message) || String(err) }], totalMismatches: 1 }
  }
  if (compiled.validate(actualJson)) return { ok: true, mismatches: [], totalMismatches: 0 }
  const errors = compiled.errors()
  const seen = new Set<string>()
  const all: Mismatch[] = []
  for (const err of errors) {
    const mismatch = ajvErrorToMismatch(err, actualJson)
    const key = mismatch.path + '|' + mismatch.kind
    if (seen.has(key)) continue
    seen.add(key)
    all.push(mismatch)
  }
  all.sort((a, b) => a.path.localeCompare(b.path))
  return {
    ok: false,
    mismatches: all.slice(0, MISMATCH_LIMIT),
    totalMismatches: all.length,
  }
}

function headerValueString(value: unknown): string {
  if (Array.isArray(value)) return value.map((v) => String(v)).join(', ')
  return value == null ? '' : String(value)
}

/** 头断言：头名大小写不敏感；期望值为实际头值的子串包含（大小写不敏感）。 */
function matchHeaders(actualHeaders: Record<string, unknown> | null | undefined, expectedHeaders: Record<string, unknown> | null | undefined, label = 'headers'): Mismatch[] {
  const expected = isPlainObject(expectedHeaders) ? expectedHeaders : {}
  const actualRaw = isPlainObject(actualHeaders) ? actualHeaders : {}
  const actualLower: Record<string, string> = {}
  for (const key of Object.keys(actualRaw)) actualLower[key.toLowerCase()] = headerValueString(actualRaw[key])
  const mismatches: Mismatch[] = []
  for (const name of Object.keys(expected)) {
    const want = String(expected[name] == null ? '' : expected[name])
    const key = name.toLowerCase()
    const got = actualLower[key]
    const path = label + '.' + key
    if (got === undefined) {
      mismatches.push({ path, kind: 'header-missing', expected: want })
      continue
    }
    if (!got.toLowerCase().includes(want.toLowerCase())) {
      mismatches.push({ path, kind: 'header-mismatch', expected: want, actual: got })
    }
  }
  return mismatches
}

/** 文本子串断言（大小写敏感）。 */
function matchTextContains(actualText: string | null | undefined, expected: string, path = '$'): Mismatch[] {
  const text = actualText == null ? '' : String(actualText)
  if (text.includes(String(expected))) return []
  const preview = text.length > 160 ? text.slice(0, 160) + '…' : text
  return [{ path, kind: 'value-mismatch', expected: String(expected), actual: preview }]
}

export {
  MISMATCH_LIMIT,
  expectedToSchema,
  pointerToPath,
  valueAtPointer,
  ajvErrorToMismatch,
  compileExpectedSchema,
  validateJsonExpected,
  matchHeaders,
  matchTextContains,
}
