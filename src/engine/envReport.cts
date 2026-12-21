/**
 * 环境失败报告（拆分自 engine.cjs，2026-12-21 B3，行为零变化；BC7 迁 TS）：
 * preflight / launch / live 启动失败等环境问题（env:true、退出码 2）走这里组报告；
 * envChecks 清单归一为 { check, ok, hint }。
 */

import { buildReport } from '../report.cjs'

function normalizeEnvChecks(list: unknown): Array<{ check: string; ok: boolean; hint: string }> {
  const raw: any[] = Array.isArray(list) ? list : []
  return raw.map((item) => ({
    check: item && item.check !== undefined ? String(item.check) : '',
    ok: !!(item && item.ok),
    hint: item && item.hint !== undefined ? String(item.hint) : '',
  }))
}

interface EnvFailureArgs {
  flow: any
  adapter: any
  mode: string
  durationMs: number
  envChecks: unknown
}

function createEnvFailureReport({ flow, adapter, mode, durationMs, envChecks }: EnvFailureArgs): any {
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
  })
}

export { normalizeEnvChecks, createEnvFailureReport }
export type { EnvFailureArgs }
