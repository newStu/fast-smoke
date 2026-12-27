/**
 * smoke-kit 脱敏（测试交接包方案 K1，纯函数 node --test 直测）：
 * 从环境配置 profile（src/lib/envConfig.cts 的 EnvProfile）生成脱敏的 smoke-env.example.json
 * 与 .env.example 变量清单——只提取字段结构，绝不携带真实值。
 *
 * 脱敏契约（方案 §4.1 严格白名单）：
 * - baseUrl：已是 env:<名> 原样保留；否则改 env:SMOKE_BASE_URL（真实测试环境地址由测试自行填）；
 * - headers：头名保留；已是 `Bearer env:<名>` / `env:<名>` 形态的值原样保留，其余值一律替换为
 *   env:SMOKE_HEADER_<UPPER 头名>（非变量名字符折 _），绝不带真实头值；
 * - storageState：env:<名> 保留，文件路径省略（由接收方自行配置）；
 * - params：参数名命中敏感词（pass/pwd/secret/token/key/auth/cookie/user/account/phone/email）或值
 *   非空的一律改 env:SMOKE_PARAM_<UPPER>；非敏感且空串的保留；已是 env:<名> 的保留；
 * - envFiles：一律写 ['.env']（只引用模板，绝不复制原项目真实 .env 内容）。
 * 输出 envVars 是 .env.example 的待填变量清单（含用途说明），同去重、保序。
 */

import { ENV_WHOLE_REF_RE } from '../lib/envConfig.cjs'
import type { EnvProfile } from '../lib/envConfig.cjs'

/** 敏感参数名词汇（方案 §4.1）；命中即脱敏，与值无关 */
const SENSITIVE_PARAM_RE = /pass|pwd|secret|token|key|auth|cookie|user|account|phone|email/i

export interface KitEnvVar {
  /** 环境变量名（SMOKE_*） */
  name: string
  /** 一句话用途（写进 .env.example 注释与 README 待填清单） */
  purpose: string
}

export interface SanitizeEnvResult {
  /** 脱敏后的 profile（JSON.stringify 后写 smoke-env.example.json） */
  example: EnvProfile
  /** 待测试自行填写的变量清单（去重保序） */
  envVars: KitEnvVar[]
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

/** 任意字符串 → 合法环境变量名片段（大写 + 非变量名字符折 _） */
function upperEnvFragment(raw: string): string {
  return String(raw).toUpperCase().replace(/[^A-Z0-9_]/g, '_')
}

/** 值已是整值 env:<名> → 返回变量名（保留原值由调用方处理） */
function wholeEnvVarName(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const match = value.match(ENV_WHOLE_REF_RE)
  return match ? match[1] : null
}

/**
 * 头值脱敏：`Bearer env:X` / `env:X` 保留并抽出被引用变量名；其余整值替换 env:SMOKE_HEADER_<头名>。
 * 返回 { value, introduced, referenced }——introduced 是替换后新引入的待填变量；referenced 是
 * 已有 env 引用里的变量名（同样要进 .env.example 待填清单，否则测试不知道要填它）。
 */
function sanitizeHeaderValue(name: string, value: string): { value: string; introduced: KitEnvVar | null; referenced: string | null } {
  const embedded = typeof value === 'string' ? value.match(/^(?<prefix>[A-Za-z]+)\s+env:(?<var>[A-Za-z_][A-Za-z0-9_]*)$/) : null
  if (embedded) {
    return { value, introduced: null, referenced: embedded.groups ? embedded.groups.var : null }
  }
  const whole = wholeEnvVarName(value)
  if (whole) return { value, introduced: null, referenced: whole }
  const varName = 'SMOKE_HEADER_' + upperEnvFragment(name)
  return { value: 'env:' + varName, introduced: { name: varName, purpose: '请求头 ' + name + ' 的值（原项目已脱敏；按你的测试环境自行填写）' }, referenced: null }
}

/**
 * 脱敏主入口。profile 缺省 / 空 → 最小模板（envFiles ['.env'] + SMOKE_BASE_URL），
 * 让测试从零也能按 3 步填出可跑配置。
 */
function sanitizeEnvProfile(profile: EnvProfile | null | undefined): SanitizeEnvResult {
  const example: EnvProfile = { envFiles: ['.env'] }
  const envVars: KitEnvVar[] = []
  const pushVar = (v: KitEnvVar): void => {
    if (!envVars.some((existing) => existing.name === v.name)) envVars.push(v)
  }

  // baseUrl：真实地址绝不入包；已是 env:<名> 的保留该引用，并把被引用变量登记进待填清单
  const baseUrl = profile && typeof profile.baseUrl === 'string' ? profile.baseUrl.trim() : ''
  const baseWhole = baseUrl ? wholeEnvVarName(baseUrl) : null
  if (baseWhole) {
    example.baseUrl = baseUrl
    pushVar({ name: baseWhole, purpose: '测试环境地址（已在脱敏模板中引用；填你自己的测试环境地址）' })
  } else {
    example.baseUrl = 'env:SMOKE_BASE_URL'
    pushVar({ name: 'SMOKE_BASE_URL', purpose: '测试环境地址（带协议的绝对 URL，如 https://test.example.com）' })
  }

  // headers：头名保留，值见 sanitizeHeaderValue
  if (profile && isPlainObject(profile.headers)) {
    const headers: Record<string, string> = {}
    for (const name of Object.keys(profile.headers)) {
      const value = profile.headers[name]
      if (typeof value !== 'string' || !value.trim()) continue
      const sanitized = sanitizeHeaderValue(name, value)
      headers[name] = sanitized.value
      if (sanitized.introduced) pushVar(sanitized.introduced)
      if (sanitized.referenced) pushVar({ name: sanitized.referenced, purpose: '请求头 ' + name + ' 的值（已在脱敏模板中引用）' })
    }
    if (Object.keys(headers).length) example.headers = headers
  }

  // storageState：`env:<名>` 引用保留（引擎语义 = 变量里放 storageState JSON 内容）；源是文件路径的
  // 不强转 env: 占位（会逼测试把路径当内容填），直接从模板省略——README 指引测试要登录态时在
  // smoke-env.local.json 写文件路径形式。
  const storageState = profile && typeof profile.storageState === 'string' ? profile.storageState.trim() : ''
  const stateWhole = storageState ? wholeEnvVarName(storageState) : null
  if (stateWhole) {
    example.storageState = storageState
    pushVar({ name: stateWhole, purpose: '已登录 storageState 的 JSON 内容（整段粘进 .env；env: 引用语义是内容不是路径）' })
  }

  // params：敏感名 / 非空值 → 占位；非敏感空串保留；已是 env:<名> 保留
  if (profile && isPlainObject(profile.params)) {
    const params: Record<string, string | number | boolean> = {}
    for (const key of Object.keys(profile.params)) {
      const value = profile.params[key]
      const strValue = typeof value === 'string' ? value : String(value)
      const whole = wholeEnvVarName(strValue)
      if (whole) {
        params[key] = strValue
        pushVar({ name: whole, purpose: '流程参数 ' + key + ' 的值（已在脱敏模板中引用）' })
        continue
      }
      if (SENSITIVE_PARAM_RE.test(key) || strValue !== '') {
        const varName = 'SMOKE_PARAM_' + upperEnvFragment(key)
        params[key] = 'env:' + varName
        pushVar({ name: varName, purpose: '流程参数 ' + key + ' 的值（原项目已脱敏；按你的测试数据自行填写）' })
      } else {
        params[key] = ''
      }
    }
    if (Object.keys(params).length) example.params = params
  }

  return { example, envVars }
}

/** smoke-env.example.json 文件内容（稳定两空格缩进 + 尾换行） */
function renderEnvExampleJson(result: SanitizeEnvResult): string {
  return JSON.stringify(result.example, null, 2) + '\n'
}

/** .env.example 文件内容（dotenv 形态：用途注释 + 待填变量，值留空由测试填） */
function renderEnvExampleDotenv(result: SanitizeEnvResult): string {
  const lines: string[] = [
    '# smoke-kit 待填环境变量（复制为 .env 后填写真实值；.env 被 .gitignore 忽略，.env.example 是空白模板）',
    '# 报告与日志中的敏感值会自动打码为 ***。',
    '',
  ]
  if (!result.envVars.length) {
    lines.push('# （本包没有待填变量）')
  }
  for (const v of result.envVars) {
    lines.push('# ' + v.purpose)
    lines.push(v.name + '=')
    lines.push('')
  }
  // 按需开启区（2026-12-27 用户拍板：默认提供、先注释）——常见鉴权 / 登录态变量预置为注释行，
  // 不进 README 待填清单（未声明 = 未接线 = 不填也能跑）；测试遇到需要 token 的用例线时
  // 按注释说明在 smoke-env.local.json 接线，再取消注释填值。JSON 模板不支持注释，说明只写这里。
  const declared = (name: string): boolean => result.envVars.some((v) => v.name === name)
  lines.push('# ── 按需开启（默认注释；取消注释并按说明接线后才生效）──')
  if (!declared('SMOKE_API_TOKEN')) {
    lines.push('# API Bearer 令牌：需要鉴权的用例先在 smoke-env.local.json 里加')
    lines.push('#   "headers": { "Authorization": "Bearer env:SMOKE_API_TOKEN" }')
    lines.push('# SMOKE_API_TOKEN=')
    lines.push('')
  }
  if (!declared('SMOKE_STORAGE_STATE')) {
    lines.push('# 已登录会话：在 smoke-env.local.json 里加 "storageState": "env:SMOKE_STORAGE_STATE"')
    lines.push('#   （env: 引用的值是 storageState JSON 整段内容；也可直接写已登录状态文件的路径）')
    lines.push('# SMOKE_STORAGE_STATE=')
    lines.push('')
  }
  return lines.join('\n')
}

/** All exported credential-like node parameters are required and get a real profile reference.
 * Runner treats library defaults as literal strings, so never write env: references as defaults. */
function ensureKitParam(key: string, result: SanitizeEnvResult): void {
  result.example.params = result.example.params || {}
  const old = Object.prototype.hasOwnProperty.call(result.example.params, key) ? result.example.params[key] : undefined
  const varName = wholeEnvVarName(old) || 'SMOKE_PARAM_' + upperEnvFragment(key)
  if (!result.envVars.some((v) => v.name === varName)) {
    result.envVars.push({ name: varName, purpose: '流程参数 ' + key + ' 的值（已脱敏；填写自己的测试数据）' })
  }
  Object.defineProperty(result.example.params, key, { value: 'env:' + varName, enumerable: true, writable: true, configurable: true })
}

function sanitizeKitLibrary(lib: unknown, result: SanitizeEnvResult): void {
  if (!isPlainObject(lib) || !isPlainObject(lib.steps)) return
  for (const def of Object.values(lib.steps)) {
    if (!isPlainObject(def) || !isPlainObject(def.params)) continue
    for (const key of Object.keys(def.params)) {
      if (!SENSITIVE_PARAM_RE.test(key)) continue
      def.params[key] = null
      ensureKitParam(key, result)
    }
  }
}

/** Remove sensitive use overrides; the authoritative profile/env value wins at run time. */
function sanitizeKitFlow(flow: unknown, stepsByName: Record<string, unknown>, result: SanitizeEnvResult): string[] {
  const removed: string[] = []
  const walk = (ops: unknown): void => {
    if (!Array.isArray(ops)) return
    for (const entry of ops) {
      if (!isPlainObject(entry) || typeof entry.use !== 'string') continue
      const def = stepsByName[entry.use]
      const declared = isPlainObject(def) && isPlainObject(def.params) ? def.params : {}
      for (const key of Object.keys(entry)) {
        if (key === 'use') continue
        if (SENSITIVE_PARAM_RE.test(key) && Object.prototype.hasOwnProperty.call(declared, key)) {
          delete entry[key]
          if (!removed.includes(key)) removed.push(key)
          ensureKitParam(key, result)
        }
      }
    }
  }
  if (isPlainObject(flow)) {
    walk(flow.setup)
    walk(flow.steps)
  }
  return removed
}

export {
  SENSITIVE_PARAM_RE,
  sanitizeEnvProfile,
  sanitizeKitFlow,
  sanitizeKitLibrary,
  renderEnvExampleJson,
  renderEnvExampleDotenv,
}
