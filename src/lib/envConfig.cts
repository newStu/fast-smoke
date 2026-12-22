/**
 * 环境配置（V3 R15）：JSON 环境配置 profile + 原项目 dotenv 环境文件复用。
 * 纯函数（parseEnvFile / parseEnvProfile / mergeEnvProfiles / buildEnvLookup / expandEnvRefs）node --test 直测；
 * loadEnvConfig 做 fs 读取与字段解析（缺省自动发现 smoke-env.json + smoke-env.local.json）。
 *
 * 契约：
 * - profile 字段均可选：envFiles?[]（dotenv，相对 cwd，后者覆盖前者）、baseUrl?、headers?{}、
 *   storageState?（路径或 env:<名>）、params?{}；未知字段校验报错。
 * - env:<名> 引用可写在 profile 的 baseUrl / headers 值 / storageState / params 值里，也可嵌在字符串中；
 *   缺失变量报错列出变量名与已加载的环境文件。
 * - 优先级：显式 CLI 参数 > profile（.local > 基础）> flow；环境变量：进程环境（非空）>
 *   CLI --env-file（后者优先）> profile envFiles（后者优先）。
 */

import fs from 'node:fs'
import path from 'node:path'
import { HEADER_NAME_RE, type HeaderEntry } from './headers.cjs'
import { VAR_NAME_RE, ABSOLUTE_URL_RE } from './patterns.cjs'

const DEFAULT_ENV_PROFILE = 'smoke-env.json'
const LOCAL_ENV_PROFILE = 'smoke-env.local.json'
const PROFILE_FIELDS = ['envFiles', 'baseUrl', 'headers', 'storageState', 'params']
const ENV_REF_RE = /env:([A-Za-z_][A-Za-z0-9_]*)/g
const ENV_WHOLE_REF_RE = /^env:([A-Za-z_][A-Za-z0-9_]*)$/

export interface EnvFileError {
  line: number
  message: string
}

export interface EnvFileParseResult {
  ok: boolean
  values: Record<string, string>
  errors: EnvFileError[]
}

export interface EnvProfile {
  envFiles?: string[]
  baseUrl?: string
  headers?: Record<string, string>
  storageState?: string
  params?: Record<string, string | number | boolean>
}

export interface EnvConfigError {
  path: string
  message: string
}

function isPlainObject(value: unknown): value is Record<string, any> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

/**
 * dotenv 语法解析：KEY=VALUE / 整行 # 注释 / 单双引号 / export K=V / 未加引号值的行尾 ` # 注释`。
 * 同一文件内后出现的同名键覆盖先出现的；解析错误带行号（不静默吞行）。
 */
function parseEnvFile(text: unknown): EnvFileParseResult {
  const values: Record<string, string> = {}
  const errors: EnvFileError[] = []
  const lines = String(text == null ? '' : text).split(/\r?\n/)
  for (let i = 0; i < lines.length; i += 1) {
    let raw = lines[i].trim()
    if (!raw || raw.startsWith('#')) continue
    if (raw.startsWith('export ') || raw.startsWith('export\t')) raw = raw.slice(6).trim()
    const eq = raw.indexOf('=')
    if (eq < 0) {
      errors.push({ line: i + 1, message: '不是 KEY=VALUE 形式' })
      continue
    }
    const key = raw.slice(0, eq).trim()
    if (!VAR_NAME_RE.test(key)) {
      errors.push({ line: i + 1, message: '变量名非法: ' + JSON.stringify(key) })
      continue
    }
    let value = raw.slice(eq + 1).trim()
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
      value = value.slice(1, -1).replace(/\\(["\\nrt])/g, (_all, ch) => (ch === 'n' ? '\n' : ch === 'r' ? '\r' : ch === 't' ? '\t' : ch))
    } else if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
      value = value.slice(1, -1)
    } else {
      const commentIdx = value.search(/\s+#/)
      if (commentIdx >= 0) value = value.slice(0, commentIdx).trimEnd()
    }
    values[key] = value
  }
  return { ok: errors.length === 0, values, errors }
}

/** 是否整值就是 `env:<名>`（storageState 语义保留用）。 */
function wholeEnvRefName(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const match = value.match(ENV_WHOLE_REF_RE)
  return match ? match[1] : null
}

/** 展开字符串里的 `env:<名>` 引用（可嵌在 `Bearer env:TOKEN` 这类值中）；缺失变量收集进 missing。 */
function expandEnvRefs(value: unknown, lookup: Record<string, string | undefined> | null | undefined): { ok: boolean; value: string; missing: string[] } {
  const text = typeof value === 'string' ? value : String(value == null ? '' : value)
  if (!text.includes('env:')) return { ok: true, value: text, missing: [] }
  const missing: string[] = []
  const out = text.replace(ENV_REF_RE, (all: string, name: string) => {
    const found = lookup && Object.prototype.hasOwnProperty.call(lookup, name) ? lookup[name] : undefined
    if (found === undefined || found === '') {
      if (!missing.includes(name)) missing.push(name)
      return all
    }
    return String(found)
  })
  return { ok: missing.length === 0, value: out, missing }
}

/** 校验单个 profile 对象（结构 + 字段类型）。返回 { ok, profile, errors }。 */
function parseEnvProfile(data: unknown, pathPrefix = 'envProfile'): { ok: boolean; profile: EnvProfile; errors: EnvConfigError[] } {
  const errors: EnvConfigError[] = []
  const profile: EnvProfile = {}
  const push = (pathLabel: string, message: string): void => { errors.push({ path: pathLabel, message }) }
  if (!isPlainObject(data)) {
    push(pathPrefix, '环境配置必须是 JSON 对象')
    return { ok: false, profile, errors }
  }
  for (const key of Object.keys(data)) {
    if (!PROFILE_FIELDS.includes(key)) push(pathPrefix + '.' + key, '未知字段: ' + key + '（支持 ' + PROFILE_FIELDS.join(' / ') + '）')
  }
  if (data.envFiles !== undefined) {
    if (!Array.isArray(data.envFiles) || data.envFiles.length === 0) {
      push(pathPrefix + '.envFiles', 'envFiles 必须是非空的文件路径字符串数组')
    } else {
      const files: string[] = []
      data.envFiles.forEach((file: any, i: number) => {
        if (typeof file !== 'string' || !file.trim()) push(pathPrefix + '.envFiles[' + i + ']', 'envFiles[' + i + '] 必须是非空字符串')
        else files.push(file.trim())
      })
      if (files.length) profile.envFiles = files
    }
  }
  if (data.baseUrl !== undefined) {
    if (typeof data.baseUrl !== 'string' || !data.baseUrl.trim()) push(pathPrefix + '.baseUrl', 'baseUrl 必须是非空字符串')
    else profile.baseUrl = data.baseUrl.trim()
  }
  if (data.headers !== undefined) {
    if (!isPlainObject(data.headers)) {
      push(pathPrefix + '.headers', 'headers 必须是 { 头名: 字符串 } 对象')
    } else {
      const headers: Record<string, string> = {}
      for (const name of Object.keys(data.headers)) {
        const value = data.headers[name]
        if (!HEADER_NAME_RE.test(name)) push(pathPrefix + '.headers.' + name, '头名非法（只含 token 字符，不含空白 / 冒号）: ' + JSON.stringify(name))
        else if (typeof value !== 'string' || !value.trim()) push(pathPrefix + '.headers.' + name, 'headers.' + name + ' 必须是非空字符串')
        else headers[name] = value.trim()
      }
      if (Object.keys(headers).length) profile.headers = headers
    }
  }
  if (data.storageState !== undefined) {
    if (typeof data.storageState !== 'string' || !data.storageState.trim()) push(pathPrefix + '.storageState', 'storageState 必须是非空字符串（文件路径或 env:<名>）')
    else profile.storageState = data.storageState.trim()
  }
  if (data.params !== undefined) {
    if (!isPlainObject(data.params)) {
      push(pathPrefix + '.params', 'params 必须是 { 参数名: 字符串 / 数字 / 布尔 } 对象')
    } else {
      const params: Record<string, string | number | boolean> = {}
      for (const key of Object.keys(data.params)) {
        const value = data.params[key]
        if (!VAR_NAME_RE.test(key)) push(pathPrefix + '.params.' + key, '参数名必须能作变量名（字母 / 数字 / _，不以数字开头）')
        else if (typeof value === 'string') params[key] = value
        else if (typeof value === 'number' && Number.isFinite(value)) params[key] = value
        else if (typeof value === 'boolean') params[key] = value
        else push(pathPrefix + '.params.' + key, 'params.' + key + ' 的值必须是字符串 / 有限数字 / 布尔')
      }
      if (Object.keys(params).length) profile.params = params
    }
  }
  return { ok: errors.length === 0, profile, errors }
}

/** 合并两层 profile（override 覆盖 base）：headers 头名大小写不敏感合并、params 按名合并、envFiles 拼接。 */
function mergeEnvProfiles(base: EnvProfile, override: EnvProfile): EnvProfile {
  const merged: EnvProfile = {}
  const envFiles = [...(base.envFiles || []), ...(override.envFiles || [])]
  if (envFiles.length) merged.envFiles = envFiles
  if (override.baseUrl !== undefined) merged.baseUrl = override.baseUrl
  else if (base.baseUrl !== undefined) merged.baseUrl = base.baseUrl
  if (override.storageState !== undefined) merged.storageState = override.storageState
  else if (base.storageState !== undefined) merged.storageState = base.storageState
  const headerMap = new Map<string, { name: string; value: string }>()
  for (const source of [base.headers, override.headers]) {
    if (!source) continue
    for (const name of Object.keys(source)) {
      const lower = name.toLowerCase()
      headerMap.delete(lower)
      headerMap.set(lower, { name, value: source[name] })
    }
  }
  if (headerMap.size) {
    const headers: Record<string, string> = {}
    for (const entry of headerMap.values()) headers[entry.name] = entry.value
    merged.headers = headers
  }
  const params = { ...(base.params || {}), ...(override.params || {}) }
  if (Object.keys(params).length) merged.params = params
  return merged
}

export interface EnvLookupLayers {
  processEnv?: Record<string, string | undefined>
  cliEnvFiles?: Array<Record<string, string>>
  profileEnvFiles?: Array<Record<string, string>>
}

/** 合成环境变量查找表：profile envFiles（后者优先）→ CLI --env-file（后者优先）→ 进程环境（非空最高）。 */
function buildEnvLookup(layers: EnvLookupLayers = {}): Record<string, string> {
  const out: Record<string, string> = {}
  for (const fileValues of layers.profileEnvFiles || []) {
    for (const key of Object.keys(fileValues || {})) out[key] = String(fileValues[key])
  }
  for (const fileValues of layers.cliEnvFiles || []) {
    for (const key of Object.keys(fileValues || {})) out[key] = String(fileValues[key])
  }
  const processEnv = layers.processEnv || {}
  for (const key of Object.keys(processEnv)) {
    const value = processEnv[key]
    if (value !== undefined && value !== '') out[key] = String(value)
  }
  return out
}

/** 发现 profile 文件（绝对路径）：显式 --env 优先；否则自动发现 smoke-env.json + smoke-env.local.json；--no-env 关闭。 */
function discoverEnvProfileFiles(cwd: string, options: { profilePath?: string | null; noEnv?: boolean } = {}): string[] {
  if (options.noEnv) return []
  if (options.profilePath) return [path.resolve(cwd, options.profilePath)]
  const base = path.join(cwd, DEFAULT_ENV_PROFILE)
  const local = path.join(cwd, LOCAL_ENV_PROFILE)
  const files: string[] = []
  if (fs.existsSync(base)) files.push(base)
  if (fs.existsSync(local)) files.push(local)
  return files
}

export interface LoadEnvConfigOptions {
  cwd: string
  env?: Record<string, string | undefined>
  profilePath?: string | null
  noEnv?: boolean
  cliEnvFiles?: string[]
}

export interface LoadedEnvConfig {
  ok: boolean
  errors: EnvConfigError[]
  profiles: string[]
  envFiles: string[]
  lookup: Record<string, string>
  baseUrl?: string
  headers: HeaderEntry[]
  storageState?: string
  params: Record<string, string>
}

function toRelPosix(cwd: string, abs: string): string {
  return path.relative(cwd, abs).split(path.sep).join('/')
}

/**
 * 读取并解析环境配置（CLI 层调用；runFlow 不自动发现 profile）。
 * options.env 缺省 process.env；cliEnvFiles 为 --env-file（相对 cwd，后者优先）。
 */
function loadEnvConfig(options: LoadEnvConfigOptions): LoadedEnvConfig {
  const cwd = options.cwd
  const processEnv = options.env || process.env
  const errors: EnvConfigError[] = []
  const profiles: string[] = []
  let rawProfile: EnvProfile = {}

  for (const abs of discoverEnvProfileFiles(cwd, { profilePath: options.profilePath, noEnv: options.noEnv })) {
    const rel = toRelPosix(cwd, abs)
    if (!fs.existsSync(abs)) {
      errors.push({ path: rel, message: '环境配置不存在: ' + rel })
      continue
    }
    let data: any
    try {
      data = JSON.parse(fs.readFileSync(abs, 'utf8'))
    } catch (err: any) {
      errors.push({ path: rel, message: '读取环境配置失败 (' + rel + '): ' + (err && err.message ? err.message : String(err)) })
      continue
    }
    const parsed = parseEnvProfile(data, rel)
    for (const err of parsed.errors) errors.push(err)
    if (!parsed.ok) continue
    profiles.push(rel)
    rawProfile = mergeEnvProfiles(rawProfile, parsed.profile)
  }

  const profileEnvValues: Array<Record<string, string>> = []
  const cliEnvValues: Array<Record<string, string>> = []
  const envFiles: string[] = []
  const readEnvFiles = (list: string[], target: Array<Record<string, string>>): void => {
    for (const item of list || []) {
      const abs = path.resolve(cwd, item)
      const rel = toRelPosix(cwd, abs)
      if (!fs.existsSync(abs)) {
        errors.push({ path: rel, message: '环境文件不存在: ' + rel })
        continue
      }
      const parsed = parseEnvFile(fs.readFileSync(abs, 'utf8'))
      if (!parsed.ok) {
        for (const err of parsed.errors) errors.push({ path: rel + ':' + err.line, message: rel + ' 第 ' + err.line + ' 行: ' + err.message })
        continue
      }
      envFiles.push(rel)
      target.push(parsed.values)
    }
  }
  readEnvFiles(rawProfile.envFiles || [], profileEnvValues)
  readEnvFiles(options.cliEnvFiles || [], cliEnvValues)

  const lookup = buildEnvLookup({ processEnv, cliEnvFiles: cliEnvValues, profileEnvFiles: profileEnvValues })
  const loadedNote = envFiles.length ? '已加载的环境文件: ' + envFiles.join(', ') : '未加载任何环境文件'
  const missingError = (pathLabel: string, missing: string[], purpose: string): void => {
    for (const name of missing) {
      errors.push({
        path: pathLabel,
        message: '环境变量 ' + name + ' 未定义（用于 ' + purpose + '）；' + loadedNote + '；请设置该环境变量，或加入 --env-file / profile 的 envFiles',
      })
    }
  }

  let baseUrl: string | undefined
  if (rawProfile.baseUrl !== undefined) {
    const expanded = expandEnvRefs(rawProfile.baseUrl, lookup)
    if (!expanded.ok) missingError('envProfile.baseUrl', expanded.missing, 'baseUrl')
    else if (!ABSOLUTE_URL_RE.test(expanded.value)) errors.push({ path: 'envProfile.baseUrl', message: 'baseUrl 必须是带协议的绝对 URL: ' + expanded.value })
    else baseUrl = expanded.value
  }

  const headers: HeaderEntry[] = []
  if (rawProfile.headers) {
    for (const name of Object.keys(rawProfile.headers)) {
      const expanded = expandEnvRefs(rawProfile.headers[name], lookup)
      if (!expanded.ok) {
        missingError('envProfile.headers.' + name, expanded.missing, 'headers.' + name)
        continue
      }
      if (!expanded.value.trim()) {
        errors.push({ path: 'envProfile.headers.' + name, message: 'headers.' + name + ' 展开后为空' })
        continue
      }
      headers.push({ name, value: expanded.value })
    }
  }

  let storageState: string | undefined
  if (rawProfile.storageState !== undefined) {
    const wholeName = wholeEnvRefName(rawProfile.storageState)
    if (wholeName) {
      const found = lookup[wholeName]
      if (found === undefined || found === '') missingError('envProfile.storageState', [wholeName], 'storageState')
      else storageState = rawProfile.storageState // 保持 env:<名>，runFlow 按同一 lookup 解析
    } else {
      const expanded = expandEnvRefs(rawProfile.storageState, lookup)
      if (!expanded.ok) missingError('envProfile.storageState', expanded.missing, 'storageState')
      else storageState = expanded.value
    }
  }

  const params: Record<string, string> = {}
  if (rawProfile.params) {
    for (const key of Object.keys(rawProfile.params)) {
      const value = rawProfile.params[key]
      if (typeof value === 'string') {
        const expanded = expandEnvRefs(value, lookup)
        if (!expanded.ok) {
          missingError('envProfile.params.' + key, expanded.missing, 'params.' + key)
          continue
        }
        params[key] = expanded.value
      } else {
        params[key] = String(value)
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    profiles,
    envFiles,
    lookup,
    ...(baseUrl !== undefined ? { baseUrl } : {}),
    headers,
    ...(storageState !== undefined ? { storageState } : {}),
    params,
  }
}

/** 合并 CLI --header 与 profile headers：同名（大小写不敏感）CLI 覆盖 profile。 */
function mergeHeaderEntries(profileHeaders: HeaderEntry[], cliHeaders: HeaderEntry[]): HeaderEntry[] {
  const byLower = new Map<string, HeaderEntry>()
  for (const header of [...(profileHeaders || []), ...(cliHeaders || [])]) {
    if (!header || typeof header.name !== 'string' || !header.name.trim()) continue
    const lower = header.name.toLowerCase()
    byLower.delete(lower)
    byLower.set(lower, { name: header.name, value: String(header.value == null ? '' : header.value) })
  }
  return Array.from(byLower.values())
}

export {
  DEFAULT_ENV_PROFILE,
  LOCAL_ENV_PROFILE,
  PROFILE_FIELDS,
  ENV_REF_RE,
  ENV_WHOLE_REF_RE,
  parseEnvFile,
  parseEnvProfile,
  mergeEnvProfiles,
  buildEnvLookup,
  expandEnvRefs,
  wholeEnvRefName,
  discoverEnvProfileFiles,
  loadEnvConfig,
  mergeHeaderEntries,
}
