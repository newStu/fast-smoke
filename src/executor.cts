/**
 * 执行器抽象面 + 适配器契约（defineAdapter）。2026-12-21 BC6 迁 TS（行为零变化）。
 *
 * 反向依赖：runner 不认识任何项目；各项目在自己的 `scripts/smoke-adapter.cjs` 里 require
 * `defineAdapter` 并导出适配器对象：
 *   {
 *     name: string,
 *     baseUrl?: string,
 *     preflight?(): Promise<{ check, ok, hint }[]>,
 *     launch(opts): Promise<{ page, close(): Promise<void>|void, baseUrl? }>,
 *     castLocale?(page, locale): Promise<void>,
 *   }
 * launch(opts) 的 opts = { flow, keep, mode, video?, outDir? }；launch 负责起浏览器 / Electron 并返回已连的 page，
 * close() 杀整树 + 清临时目录。executor 拿到 page 后只走 Playwright page API。
 * video:true（--video）时浏览器线适配器给 context 加 recordVideo（dir 用 <outDir>/video-tmp），close() 里
 * context 关闭后把最新 webm 归位为 <outDir>/video.webm；Electron 适配器挂 src/electronVideo 的
 * attachElectronVideo，close() 里 electron 关闭前 finalize 归位（失败降级 video:null，不判环境错）。
 *
 * executor 抽象面（engine 只面对这些方法；Playwright 实现见 executors/playwright.cjs）：
 *   goto / click / move / input / key / selectOption / scroll / wait / waitGone / assert /
 *   evaluate(→ { detail, value }) / request / setViewport / screenshotTo(absPath, { fullPage }) /
 *   diagnostics() / getNetworkSummary() / getConsoleErrors()
 * 除 evaluate 返回 { detail, value } 外，其余动作方法返回 detail 字符串（可空）。
 * 动作失败抛 SmokeError（或由 executor 用 classifyPlaywrightError 归一）。
 */

import { SAFE_FILE_NAME_RE } from './lib/patterns.cjs'

const ADAPTER_NAME_RE = SAFE_FILE_NAME_RE

/** executor 必须实现的方法（测试 / 降级注入可按此核对）。 */
import type { SmokeExecutor } from './types/internal.cjs'

const EXECUTOR_METHODS: readonly string[] = Object.freeze([
  'goto',
  'click',
  'move',
  'input',
  'type',
  'key',
  'selectOption',
  'upload',
  'scroll',
  'wait',
  'waitGone',
  'assert',
  'evaluate',
  'request',
  'mock',
  'inspectTarget',
  'progressProbe',
  'getNetworkState',
  'startTracing',
  'stopTracing',
  'setViewport',
  'screenshotTo',
  'diagnostics',
  'getNetworkSummary',
  'getConsoleErrors',
])

/** 定义 / 校验一个适配器（项目侧入口，可 node --test 直测）。 */
function defineAdapter<T extends Record<string, unknown>>(spec: T): Readonly<T & { preflight: (...args: unknown[]) => Promise<unknown> }> {
  if (!spec || typeof spec !== 'object') throw new Error('defineAdapter: 需要传入适配器对象')
  if (typeof spec.name !== 'string' || !ADAPTER_NAME_RE.test(spec.name)) {
    throw new Error('defineAdapter: name 必须是字母 / 数字 / . _ - 组成的非空字符串')
  }
  if (typeof spec.launch !== 'function') throw new Error('defineAdapter: 缺少 launch(opts) 方法')
  if (spec.preflight !== undefined && typeof spec.preflight !== 'function') {
    throw new Error('defineAdapter: preflight 必须是函数（可选）')
  }
  if (spec.castLocale !== undefined && typeof spec.castLocale !== 'function') {
    throw new Error('defineAdapter: castLocale 必须是函数（可选）')
  }
  const adapter: Record<string, unknown> = {
    name: spec.name,
    launch: spec.launch,
    preflight: spec.preflight || (async () => []),
  }
  if (spec.baseUrl !== undefined) adapter.baseUrl = spec.baseUrl
  if (spec.castLocale !== undefined) adapter.castLocale = spec.castLocale
  // anyTarget（V2 远程线）：适配器与具体项目无关（如内置远程适配器），flow.target 不参与一致性校验。
  if (spec.anyTarget === true) adapter.anyTarget = true
  return Object.freeze(adapter) as unknown as Readonly<T & { preflight: (...args: unknown[]) => Promise<unknown> }>
}

function isAdapterShape(value: unknown): boolean {
  const v = value as { name?: unknown; launch?: unknown }
  return !!v && typeof v === 'object'
    && typeof v.name === 'string' && ADAPTER_NAME_RE.test(v.name)
    && typeof v.launch === 'function'
}

function assertExecutorShape(executor: SmokeExecutor): void {
  if (!executor || typeof executor !== 'object') throw new Error('executor 必须是对象')
  const shape = executor as unknown as Record<string, unknown>
  const missing = EXECUTOR_METHODS.filter((name) => typeof shape[name] !== 'function')
  if (missing.length) throw new Error('executor 缺少方法: ' + missing.join(', '))
}

export {
  ADAPTER_NAME_RE,
  EXECUTOR_METHODS,
  defineAdapter,
  isAdapterShape,
  assertExecutorShape,
}
