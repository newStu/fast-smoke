/**
 * 环境失败报告（拆分自 engine.cjs，2026-12-21 B3，行为零变化；BC7 迁 TS）：
 * preflight / launch / live 启动失败等环境问题（env:true、退出码 2）走这里组报告；
 * envChecks 清单归一为 { check, ok, hint }。
 */

import { buildReport } from '../report.cjs'
import type { FlowDefinition, RunMode, RunReport } from '../types/internal.cjs'

function normalizeEnvChecks(list: unknown): Array<{ check: string; ok: boolean; hint: string; skipped?: boolean }> {
  const raw: Array<Record<string, unknown>> = Array.isArray(list) ? list : []
  return raw.map((item) => ({
    check: item && item.check !== undefined ? String(item.check) : '',
    ok: !!(item && item.ok),
    hint: item && item.hint !== undefined ? String(item.hint) : '',
    // V3 R9：--skip-preflight 跳过标注（仅在 true 时出现，旧报告形状不变）
    ...(item && item.skipped ? { skipped: true } : {}),
  }))
}

interface EnvFailureArgs {
  flow: FlowDefinition
  adapter: { name: string }
  mode: RunMode
  durationMs: number
  envChecks: unknown
  /** V3 R6：环境挡板报告同样带环境标识（reportName / envLabel / authSource），按需出现 */
  identity?: { reportName?: string; envLabel?: string; authSource?: string }
}

function createEnvFailureReport({ flow, adapter, mode, durationMs, envChecks, identity }: EnvFailureArgs): RunReport {
  const id: { reportName?: string; envLabel?: string; authSource?: string } = identity && typeof identity === 'object' ? identity : {}
  return buildReport({
    flow,
    target: flow.target || adapter.name,
    pass: false,
    env: true,
    mode,
    envChecks: normalizeEnvChecks(envChecks),
    failedStep: null,
    steps: [],
    network: { total: 0, requests: [] },
    consoleErrors: [],
    screenshots: [],
    trace: null,
    durationMs,
    ...(id.reportName ? { reportName: String(id.reportName) } : {}),
    ...(id.envLabel ? { envLabel: String(id.envLabel) } : {}),
    ...(id.authSource ? { authSource: String(id.authSource) } : {}),
  })
}

export { normalizeEnvChecks, createEnvFailureReport }
export type { EnvFailureArgs }
