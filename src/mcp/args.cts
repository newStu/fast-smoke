/**
 * MCP 工具层 · 公共入参校验与 CLI 参数组装（V3 补齐，按功能分块）。
 * 覆盖 params / headers / url / envLabel / envProfile / envFiles / skipPreflight / storageState，
 * 以及各工具共用的小型校验（bool / steps）。全部路径参数走 cwd 白名单。
 */

import fs from 'node:fs'
import { McpToolError } from './protocol.cjs'
import { HEADER_NAME_RE } from '../lib/headers.cjs'
import { VAR_NAME_RE, SAFE_FILE_NAME_RE, HTTP_URL_RE } from '../lib/patterns.cjs'
import { wholeEnvRefName } from '../lib/envConfig.cjs'
import { resolveWithinCwd } from './paths.cjs'
import { DEFAULT_ADAPTER_REL, requireFlowParam, requireAdapterParam } from './shared.cjs'
import type { McpToolArgs } from '../types/internal.cjs'

/** 可选 steps 参数：cwd 内相对路径的 *.steps.json 数组（显式指定步骤库，避免加载无关库 / 解决重名隔离）。 */
function readStepsArg(value: unknown, cwd: string, name = 'steps'): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || !item.trim())) {
    throw new McpToolError(name + ' 需要 cwd 内相对路径字符串数组（*.steps.json）')
  }
  const files: string[] = []
  for (const item of value as string[]) {
    const target = resolveWithinCwd(cwd, item)
    if (!target.ok) throw new McpToolError(target.error)
    if (!target.rel.endsWith('.steps.json')) throw new McpToolError(name + ' 只接受 *.steps.json: ' + target.rel)
    files.push(target.rel)
  }
  return files
}
// ---------- V3 补齐：MCP 公共入参（params / headers / url / envLabel / envProfile / envFiles / skipPreflight / storageState） ----------

/** params：{ 名: 字符串 / 数字 / 布尔 } → [[名, 字符串值]]。 */
function readParamsArg(value: unknown): Array<[string, string]> {
  if (value === undefined) return []
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new McpToolError('params 需要 { 名: 值 } 对象')
  const out: Array<[string, string]> = []
  for (const key of Object.keys(value as Record<string, unknown>)) {
    if (!VAR_NAME_RE.test(key)) throw new McpToolError('params 的键必须是合法变量名（字母 / 数字 / _，不以数字开头）: ' + key)
    const v = (value as Record<string, unknown>)[key]
    if (typeof v === 'string') out.push([key, v])
    else if (typeof v === 'number' && Number.isFinite(v)) out.push([key, String(v)])
    else if (typeof v === 'boolean') out.push([key, String(v)])
    else throw new McpToolError('params.' + key + ' 的值必须是字符串 / 有限数字 / 布尔')
  }
  return out
}

/** headers：{ 头名: 值 } → [{ name, value }]（头名 token 校验、值非空；值可写 env:<名> 交给 CLI 解析）。 */
function readHeadersObjectArg(value: unknown): Array<{ name: string; value: string }> {
  if (value === undefined) return []
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new McpToolError('headers 需要 { 头名: 值 } 对象')
  const out: Array<{ name: string; value: string }> = []
  for (const name of Object.keys(value as Record<string, unknown>)) {
    if (!HEADER_NAME_RE.test(name)) throw new McpToolError('headers 的头名非法（只含 token 字符，不含空白 / 冒号）: ' + JSON.stringify(name))
    const raw = (value as Record<string, unknown>)[name]
    if (typeof raw !== 'string' || !raw.trim()) throw new McpToolError('headers.' + name + ' 的值必须是非空字符串')
    out.push({ name, value: raw.trim() })
  }
  return out
}

/** url：http(s) 绝对 URL 或 env:<名>（远程线；给了就不传 --adapter）。 */
function readUrlArg(value: unknown): string | null {
  if (value === undefined) return null
  if (typeof value !== 'string' || !value.trim()) throw new McpToolError('url 必须是 http(s) 绝对 URL 或 env:<变量名>')
  const text = value.trim()
  if (!HTTP_URL_RE.test(text) && !wholeEnvRefName(text)) throw new McpToolError('url 必须是 http(s) 绝对 URL 或 env:<变量名>: ' + text)
  return text
}

function readEnvLabelArg(value: unknown): string | null {
  if (value === undefined) return null
  if (typeof value !== 'string' || !value.trim()) throw new McpToolError('envLabel 必须是非空字符串')
  return value.trim()
}

function readReportNameArg(value: unknown): string | null {
  if (value === undefined) return null
  if (typeof value !== 'string' || !SAFE_FILE_NAME_RE.test(value)) {
    throw new McpToolError('reportName 需要安全文件名（字母 / 数字开头，只含字母 数字 . _ -）')
  }
  return value
}

/** cwd 内已存在文件（envProfile 等）：走白名单校验并确认存在。 */
function readExistingRelPathArg(cwd: string, value: unknown, name: string): { abs: string; rel: string } | null {
  if (value === undefined) return null
  const target = resolveWithinCwd(cwd, value)
  if (!target.ok) throw new McpToolError(name + ': ' + target.error)
  if (!fs.existsSync(target.abs)) throw new McpToolError(name + ' 文件不存在: ' + target.rel)
  return { abs: target.abs, rel: target.rel }
}

/** envFiles：cwd 内已存在的环境文件路径数组。 */
function readEnvFilesArg(cwd: string, value: unknown): Array<{ abs: string; rel: string }> {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || !item.trim())) {
    throw new McpToolError('envFiles 需要 cwd 内相对路径字符串数组')
  }
  return (value as string[]).map((item) => {
    const target = resolveWithinCwd(cwd, item)
    if (!target.ok) throw new McpToolError('envFiles: ' + target.error)
    if (!fs.existsSync(target.abs)) throw new McpToolError('envFiles 文件不存在: ' + target.rel)
    return { abs: target.abs, rel: target.rel }
  })
}

/** storageState：cwd 内相对路径（须存在）或 env:<名>。 */
function readStorageStateArg(cwd: string, value: unknown): string | null {
  if (value === undefined) return null
  if (typeof value !== 'string' || !value.trim()) throw new McpToolError('storageState 需要 cwd 内相对路径或 env:<变量名>')
  const text = value.trim()
  if (wholeEnvRefName(text)) return text
  const target = resolveWithinCwd(cwd, text)
  if (!target.ok) throw new McpToolError('storageState: ' + target.error)
  if (!fs.existsSync(target.abs)) throw new McpToolError('storageState 文件不存在: ' + target.rel + '（先跑登录 flow --save-state 生成，或写 env:<变量名>）')
  return target.rel
}

/** 组装公共 CLI 参数（除 --adapter / flow 路径外）；返回 --env-label 值供出参回显。 */
function buildCommonCliArgs(args: McpToolArgs, cwd: string): { cliArgs: string[]; url: string | null; envLabel: string | null } {
  const cliArgs: string[] = []
  const url = readUrlArg(args.url)
  if (url) {
    if (args.adapter !== undefined && args.adapter !== null && args.adapter !== '') {
      throw new McpToolError('url（远程线）与 adapter 不能同时给：远程线不需要适配器')
    }
    cliArgs.push('--url', url)
  }
  for (const [key, val] of readParamsArg(args.params)) cliArgs.push('--param', key + '=' + val)
  for (const header of readHeadersObjectArg(args.headers)) cliArgs.push('--header', header.name + ': ' + header.value)
  const envLabel = readEnvLabelArg(args.envLabel)
  if (envLabel) cliArgs.push('--env-label', envLabel)
  const envProfile = readExistingRelPathArg(cwd, args.envProfile, 'envProfile')
  if (envProfile) cliArgs.push('--env', envProfile.rel)
  for (const file of readEnvFilesArg(cwd, args.envFiles)) cliArgs.push('--env-file', file.rel)
  if (readBoolArg(args.skipPreflight, 'skipPreflight')) cliArgs.push('--skip-preflight')
  const storageState = readStorageStateArg(cwd, args.storageState)
  if (storageState) cliArgs.push('--storage-state', storageState)
  return { cliArgs, url, envLabel }
}

/** flow + 适配器/远程线 + 公共参数 → 完整 CLI 参数（flow 路径放最后）。 */
function buildRunCliArgs(args: McpToolArgs, cwd: string): { cliArgs: string[]; flow: { abs: string; rel: string }; common: { cliArgs: string[]; url: string | null; envLabel: string | null } } {
  const flow = requireFlowParam(cwd, args.flow)
  const common = buildCommonCliArgs(args, cwd)
  const cliArgs: string[] = []
  if (!common.url) {
    const adapter = requireAdapterParam(cwd, args.adapter)
    cliArgs.push('--adapter', adapter.rel)
  }
  cliArgs.push(...common.cliArgs, flow.rel)
  return { cliArgs, flow, common }
}

/** 布尔参数校验：未给 → false；给了必须真是布尔。 */
function readBoolArg(value: unknown, name: string): boolean {
  if (value === undefined) return false
  if (typeof value !== 'boolean') throw new McpToolError(name + ' 需要布尔值')
  return value
}

export {
  readBoolArg,
  readStepsArg,
  readParamsArg,
  readHeadersObjectArg,
  readUrlArg,
  readEnvLabelArg,
  readReportNameArg,
  readExistingRelPathArg,
  readEnvFilesArg,
  readStorageStateArg,
  buildCommonCliArgs,
  buildRunCliArgs,
}
