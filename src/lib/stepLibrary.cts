/**
 * 步骤库（冒烟Runner步骤库方案）：开发提供的独立文件（*.steps.json）定义命名步骤。
 * 2026-12-21 BC5 迁 TS（行为零变化）。
 * flow 用 { "use": "<步骤名>", ...参数覆盖 } 组合复用，路径/文件等参数默认全自动。
 *
 * 契约：
 * - 文件：{ kind: 'smoke-steps', version: 1, steps: { <name>: { description?, params?, requires?, steps: [op...] } } }
 * - params: { <name>: <默认值字符串 | null> }（null = 无默认，须由 flow 条目 / --param / 环境变量给）
 * - requires: 使用本步骤前必须已 use 过的步骤名（按展开顺序检查）
 * - 参数解析优先级：use 条目字段 > --param > SMOKE_PARAM_<NAME> 环境变量 > 步骤库默认值 > 自动变量（留 ${name} 给运行时）
 * - 纯函数，node --test 直测；未知/缺参数/requires 未满足全部在校验期报错。
 */

import fs from 'node:fs'
import path from 'node:path'
import { AUTO_VARS, isValidVarName, substituteStepParams, type StepLike } from './vars.cjs'
import { SAFE_FILE_NAME_RE } from './patterns.cjs'
import { validateSingleOp, validateExpectedCheckEntry, type ValidationError } from '../flowSchema.cjs'

type JsonMap = Record<string, unknown>
interface StepDefinition {
  description?: string; params?: Record<string, string | null>; requires?: string[]
  steps: StepLike[]; checks?: StepLike[]; meta?: {probe?: JsonMap}
}
interface StepLibrary { kind: string; version: number; steps: Record<string, StepDefinition> }
type RawFlow = JsonMap & {steps?: unknown; setup?: unknown; expectedChecks?: unknown}

const STEP_LIB_KIND = 'smoke-steps'
const STEP_LIB_VERSION = 1
const STEP_NAME_RE = SAFE_FILE_NAME_RE
const STEP_LIB_TOP_FIELDS = ['kind', 'version', 'name', 'description', 'steps']
/** 项目步骤库固定目录（smoke-kit 导出与 run --list-steps 自动发现共用一个单源） */
const STEPS_DIR = 'scripts/steps'

/** 自动发现项目 scripts/steps/*.steps.json（按文件名排序，相对 cwd 的 POSIX 路径；目录不存在返回空）。 */
function discoverStepLibraries(cwd: string): string[] {
  try {
    return fs.readdirSync(path.join(cwd, STEPS_DIR))
      .filter((name: string) => name.endsWith('.steps.json'))
      .sort()
      .map((name: string) => STEPS_DIR + '/' + name)
  } catch (_err) {
    return []
  }
}
/** checks（V3 R11）：步骤定义内声明的只读校验 op，use 展开时追加进 flow 的 expectedChecks。
 *  meta（场景探测方案 F2）：节点可选元数据（现仅 meta.probe 溯源：recipeId / patternId / selector），
 *  引擎零消费、报告渲染层读取做「probe 节点 · 配方 <id>」来源标注。 */
const STEP_DEF_FIELDS = ['description', 'params', 'requires', 'checks', 'steps', 'meta']

function isPlainObject(value: unknown): value is JsonMap {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function pushError(errors: ValidationError[], path: string, message: string): void {
  errors.push({ path, message })
}

function envParamName(name: unknown): string {
  return 'SMOKE_PARAM_' + String(name).toUpperCase()
}

/** 校验单个步骤库文件内容。返回 { ok, errors: [{ path, message }] }。 */
function validateStepLibrary(lib: unknown, pathPrefix = 'stepsLib'): { ok: boolean; errors: ValidationError[] } {
  const errors: ValidationError[] = []
  if (!isPlainObject(lib)) {
    pushError(errors, pathPrefix, '步骤库必须是 JSON 对象')
    return { ok: false, errors }
  }
  for (const key of Object.keys(lib)) {
    if (!STEP_LIB_TOP_FIELDS.includes(key)) pushError(errors, pathPrefix + '.' + key, '未知顶层字段: ' + key)
  }
  if (lib.kind !== STEP_LIB_KIND) pushError(errors, pathPrefix + '.kind', 'kind 必须是 "' + STEP_LIB_KIND + '"')
  if (lib.version !== STEP_LIB_VERSION) pushError(errors, pathPrefix + '.version', 'version 必须是 ' + STEP_LIB_VERSION)
  if (lib.name !== undefined && (typeof lib.name !== 'string' || !STEP_NAME_RE.test(lib.name))) {
    pushError(errors, pathPrefix + '.name', 'name 必须是只含字母 / 数字 / . _ - 的字符串')
  }
  if (lib.description !== undefined && typeof lib.description !== 'string') {
    pushError(errors, pathPrefix + '.description', 'description 必须是字符串')
  }
  if (!isPlainObject(lib.steps)) {
    pushError(errors, pathPrefix + '.steps', 'steps 必须是 { 步骤名: 步骤定义 } 对象')
    return { ok: false, errors }
  }
  const names = Object.keys(lib.steps)
  if (names.length === 0) pushError(errors, pathPrefix + '.steps', 'steps 不能为空对象')
  for (const name of names) {
    const defPath = pathPrefix + '.steps.' + name
    const def = lib.steps[name]
    if (!STEP_NAME_RE.test(name)) pushError(errors, defPath, '步骤名必须只含字母 / 数字 / . _ - 且非空')
    if (!isPlainObject(def)) {
      pushError(errors, defPath, '步骤定义必须是对象')
      continue
    }
    for (const key of Object.keys(def)) {
      if (!STEP_DEF_FIELDS.includes(key)) pushError(errors, defPath + '.' + key, '未知字段: ' + key)
    }
    if (def.description !== undefined && typeof def.description !== 'string') {
      pushError(errors, defPath + '.description', 'description 必须是字符串')
    }
    if (def.params !== undefined) {
      if (!isPlainObject(def.params)) pushError(errors, defPath + '.params', 'params 必须是 { 参数名: 默认值 } 对象')
      else {
        for (const key of Object.keys(def.params)) {
          if (!isValidVarName(key)) pushError(errors, defPath + '.params.' + key, '参数名必须能作变量名（字母 / 数字 / _，不以数字开头）')
          const value = def.params[key]
          if (value !== null && typeof value !== 'string') {
            pushError(errors, defPath + '.params.' + key, '参数默认值必须是字符串或 null（无默认，须由 flow / --param 给）')
          }
        }
      }
    }
    if (def.requires !== undefined) {
      if (!Array.isArray(def.requires)) pushError(errors, defPath + '.requires', 'requires 必须是步骤名字符串数组')
      else {
        for (let i = 0; i < def.requires.length; i += 1) {
          const req = def.requires[i]
          if (typeof req !== 'string' || !req.trim()) {
            pushError(errors, defPath + '.requires[' + i + ']', 'requires[' + i + '] 必须是非空步骤名')
          } else if (req === name) {
            pushError(errors, defPath + '.requires[' + i + ']', 'requires 不能引用自己')
          } else if (!Object.prototype.hasOwnProperty.call(lib.steps, req)) {
            pushError(errors, defPath + '.requires[' + i + ']', 'requires 引用了不存在的步骤 "' + req + '"')
          }
        }
      }
    }
    if (!Array.isArray(def.steps) || def.steps.length === 0) {
      pushError(errors, defPath + '.steps', 'steps 必须是非空 op 数组')
    } else {
      for (let i = 0; i < def.steps.length; i += 1) {
        const op = def.steps[i]
        const opPath = defPath + '.steps[' + i + ']'
        if (op && typeof op === 'object' && (typeof op.use === 'string' || op.op === 'use')) {
          pushError(errors, opPath, '步骤库内不支持嵌套 use（步骤定义里只写 op）')
          continue
        }
        // V3 R11：步骤定义允许 ${参数名} 整项占位（status: "${statusCode}" 等），展开期代入后转型
        const result = validateSingleOp(op, opPath, { allowPlaceholders: true })
        for (const err of result.errors) errors.push(err)
      }
    }
    // meta（场景探测方案 F2）：现只认 meta.probe 溯源形状；引擎零消费、报告层标注用
    if (def.meta !== undefined) {
      if (!isPlainObject(def.meta)) {
        pushError(errors, defPath + '.meta', 'meta 必须是对象')
      } else {
        for (const key of Object.keys(def.meta)) {
          if (key !== 'probe') pushError(errors, defPath + '.meta.' + key, 'meta 未知字段: ' + key + '（现只支持 probe 溯源）')
        }
        if (def.meta.probe !== undefined) {
          const probeMeta = def.meta.probe
          if (!isPlainObject(probeMeta)) {
            pushError(errors, defPath + '.meta.probe', 'meta.probe 必须是对象（recipeId 必填）')
          } else if (typeof probeMeta.recipeId !== 'string' || !probeMeta.recipeId.trim()) {
            pushError(errors, defPath + '.meta.probe.recipeId', 'meta.probe.recipeId 必须是非空配方 id')
          }
        }
      }
    }
    if (def.checks !== undefined) {
      if (!Array.isArray(def.checks) || def.checks.length === 0) {
        pushError(errors, defPath + '.checks', 'checks 必须是非空检查 op 数组（assert / evaluate / request / order / forbid / paramDep）')
      } else {
        for (let i = 0; i < def.checks.length; i += 1) {
          const result = validateExpectedCheckEntry(def.checks[i], defPath + '.checks[' + i + ']', { allowPlaceholders: true })
          for (const checkErr of result.errors) errors.push(checkErr)
        }
      }
    }
  }
  return { ok: errors.length === 0, errors }
}

/**
 * 合并多个步骤库文件（--steps 可给多次）：逐库校验 + 重名步骤报错。
 * inputs: [{ path, lib }]（path 仅用于错误信息）
 * 返回 { ok, library?: { kind, version, steps }, errors }。
 */
function mergeStepLibraries(inputs: Array<{path?: string; lib: unknown}>): { ok: boolean; library?: StepLibrary; errors: ValidationError[] } {
  const errors: ValidationError[] = []
  const merged: StepLibrary['steps'] = {}
  for (const input of inputs || []) {
    const label = input && input.path ? input.path : 'stepsLib'
    const check = validateStepLibrary(input && input.lib, label)
    for (const err of check.errors) errors.push(err)
    if (!check.ok) continue
    // validateStepLibrary checked this raw JSON above.
    const source = (input.lib as StepLibrary).steps
    for (const name of Object.keys(source)) {
      if (Object.prototype.hasOwnProperty.call(merged, name)) {
        pushError(errors, label + '.steps.' + name, '步骤 "' + name + '" 在多个步骤库文件里重复定义')
        continue
      }
      merged[name] = source[name]
    }
  }
  if (errors.length) return { ok: false, errors }
  return { ok: true, library: { kind: STEP_LIB_KIND, version: STEP_LIB_VERSION, steps: merged }, errors }
}

function coerceParamValue(value: unknown): string | null {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return null
}

export interface ExpandFlowStepsOptions {
  paramOverrides?: JsonMap
  /** V3 R15：环境配置 profile 的 params（低于 SMOKE_PARAM_* 环境变量，高于步骤库默认值） */
  defaultParams?: JsonMap
  env?: Record<string, string | undefined>
}

/** 展开溯源（场景探测方案 F5）：一条展开后 op 由哪个 use 条目产出；非 use 产出的 op 是 null。
 *  seq 是 use 条目的全局序号（同参相邻两条 use 也算两档）；meta 透传节点 meta（probe 溯源用）。 */
export interface StepProvenanceEntry {
  use: string
  seq: number
  params: Record<string, string>
  meta?: {probe: JsonMap}
}

/**
 * 把 flow 里 setup / steps 的 { use: 步骤名, ...参数 } 展开成纯 op 数组。
 * options: { paramOverrides?: {k:String}, env?: object }
 * 返回 { ok, flow: 展开后的 flow, provenance: { setup, steps }（与展开后数组同长逐位对齐）, errors: [{ path, message }] }。
 */
function expandFlowSteps(flow: RawFlow, library: StepLibrary | null | undefined, options: ExpandFlowStepsOptions = {}): { ok: boolean; flow: RawFlow; provenance: { setup: Array<StepProvenanceEntry | null>; steps: Array<StepProvenanceEntry | null> }; errors: ValidationError[] } {
  const errors: ValidationError[] = []
  const stepsLib: StepLibrary['steps'] = library && library.steps ? library.steps : {}
  const paramOverrides = options.paramOverrides || {}
  const defaultParams = options.defaultParams || {}
  const env: Record<string, string | undefined> = options.env || {}
  const usedSteps = new Set<string>()
  let useEntrySeq = 0

  function expandEntry(entry: unknown, path: string): { ops: unknown[]; checks: unknown[]; prov: Array<StepProvenanceEntry | null> } {
    if (!isPlainObject(entry) || typeof entry.use !== 'string') return { ops: [entry], checks: [], prov: [null] }
    const name = entry.use
    const def = stepsLib[name]
    if (!def) {
      pushError(errors, path + '.use', '未知步骤 "' + name + '"（步骤库未定义；用 --steps <file> 提供步骤库）')
      return { ops: [], checks: [], prov: [] }
    }
    for (const req of def.requires || []) {
      if (!usedSteps.has(req)) {
        pushError(errors, path + '.use', '步骤 "' + name + '" 需要先执行前置步骤 "' + req + '"（requires）')
      }
    }
    const declared: JsonMap = isPlainObject(def.params) ? def.params : {}
    const entryFields = Object.keys(entry).filter((key) => key !== 'use')
    for (const key of entryFields) {
      if (!Object.prototype.hasOwnProperty.call(declared, key)) {
        pushError(errors, path + '.' + key, '步骤 "' + name + '" 未声明参数 "' + key + '"（已声明：' + (Object.keys(declared).join(', ') || '无') + '）')
      }
    }
    const paramMap: Record<string, string> = {}
    for (const key of Object.keys(declared)) {
      let value: string | undefined
      if (Object.prototype.hasOwnProperty.call(entry, key)) {
        const coerced = coerceParamValue(entry[key])
        if (coerced === null) {
          pushError(errors, path + '.' + key, '参数 "' + key + '" 的值必须是字符串或数字')
          continue
        }
        value = coerced
      } else if (Object.prototype.hasOwnProperty.call(paramOverrides, key)) {
        value = String(paramOverrides[key])
      } else if (env[envParamName(key)] !== undefined && env[envParamName(key)] !== '') {
        value = String(env[envParamName(key)])
      } else if (Object.prototype.hasOwnProperty.call(defaultParams, key) && defaultParams[key] !== undefined && defaultParams[key] !== null) {
        // V3 R15：环境配置 profile 的 params（低于本地环境变量，高于步骤库默认值）
        value = String(defaultParams[key])
      } else if (declared[key] !== null && declared[key] !== undefined) {
        value = String(declared[key])
      } else if (AUTO_VARS.includes(key)) {
        // 自动变量：不代入，留给运行时插值（${pageUrl} / ${lastFile}）
        value = '${' + key + '}'
      } else {
        pushError(errors, path + '.' + key, '步骤 "' + name + '" 缺少参数 "' + key + '"（可在 use 条目写 ' + key + ': 值 / --param ' + key + '=值 / 环境变量 ' + envParamName(key) + '）')
        continue
      }
      paramMap[key] = value
    }
    usedSteps.add(name)
    const seq = ++useEntrySeq
    const meta = isPlainObject(def.meta) && isPlainObject(def.meta.probe) ? { probe: { ...def.meta.probe } } : undefined
    const prov: StepProvenanceEntry = { use: name, seq, params: { ...paramMap }, ...(meta ? { meta } : {}) }
    // checks（V3 R11）：节点内声明的只读校验随参数一起代入，按 use 出现顺序追加进 expectedChecks
    const checks = Array.isArray(def.checks)
      ? def.checks.map((check) => substituteStepParams(check, paramMap))
      : []
    const ops = def.steps.map((op) => substituteStepParams(op, paramMap))
    return { ops, checks, prov: ops.map(() => prov) }
  }

  function expandOps(ops: unknown, prefix: string): { out: unknown[]; checks: unknown[]; prov: Array<StepProvenanceEntry | null> } {
    const out: unknown[] = []
    const checks: unknown[] = []
    const prov: Array<StepProvenanceEntry | null> = []
    if (!Array.isArray(ops)) return { out, checks, prov }
    for (let i = 0; i < ops.length; i += 1) {
      const expanded = expandEntry(ops[i], prefix + '[' + i + ']')
      for (const op of expanded.ops) out.push(op)
      for (const check of expanded.checks) checks.push(check)
      for (const entry of expanded.prov) prov.push(entry)
    }
    return { out, checks, prov }
  }

  const expandedFlow: RawFlow = { ...flow }
  const checksFromLib: unknown[] = []
  let setupProv: Array<StepProvenanceEntry | null> = []
  let stepsProv: Array<StepProvenanceEntry | null> = []
  if (flow && Array.isArray(flow.setup)) {
    const setupResult = expandOps(flow.setup, 'setup')
    expandedFlow.setup = setupResult.out
    setupProv = setupResult.prov
  }
  if (flow && Array.isArray(flow.steps)) {
    const stepsResult = expandOps(flow.steps, 'steps')
    expandedFlow.steps = stepsResult.out
    stepsProv = stepsResult.prov
    for (const check of stepsResult.checks) checksFromLib.push(check)
  }
  // 节点 checks（V3 R11）追加在 flow 自带 expectedChecks 之后，按 use 出现顺序
  if (checksFromLib.length) {
    expandedFlow.expectedChecks = [...(Array.isArray(flow.expectedChecks) ? flow.expectedChecks : []), ...checksFromLib]
  }
  return { ok: errors.length === 0, flow: expandedFlow, provenance: { setup: setupProv, steps: stepsProv }, errors }
}

/** --list-steps 输出：步骤名 + 说明 + 参数默认 + requires。 */
function describeStepLibrary(library: StepLibrary | null | undefined): string {
  const steps: StepLibrary['steps'] = (library && library.steps) || {}
  const names = Object.keys(steps)
  const lines = ['步骤库步骤（' + names.length + '）：']
  for (const name of names) {
    const def: Partial<StepDefinition> = steps[name] || {}
    lines.push('  ' + name + (def.description ? ' — ' + def.description : ''))
    const declared: JsonMap = isPlainObject(def.params) ? def.params : {}
    const paramKeys = Object.keys(declared)
    if (paramKeys.length) {
      lines.push('    params: ' + paramKeys.map((key) => (declared[key] === null ? key + '（无默认，须提供）' : key + '（默认 ' + declared[key] + '）')).join('，'))
    }
    if (Array.isArray(def.requires) && def.requires.length) {
      lines.push('    requires: ' + def.requires.join('、'))
    }
    if (Array.isArray(def.checks) && def.checks.length) {
      lines.push('    checks: ' + def.checks.length + ' 项随节点执行的校验')
    }
  }
  return lines.join('\n')
}

export {
  STEP_LIB_KIND,
  STEP_LIB_VERSION,
  STEP_NAME_RE,
  STEPS_DIR,
  discoverStepLibraries,
  validateStepLibrary,
  mergeStepLibraries,
  expandFlowSteps,
  describeStepLibrary,
  envParamName,
}
