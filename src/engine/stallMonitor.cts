/**
 * 卡死检测（拆分自 engine.cjs，2026-12-21 B2，行为零变化；BC7 迁 TS；方案「卡死检测（主动求助）」）：
 * 步骤进行中超过 stallAfter 无进展（无新网络请求 + DOM 无变化 + URL 不变）→
 * 发 stalled 事件并附全量 snapshot；live 模式调 live.noteStall() 就地暂停，
 * batch 只记录不打断；live.rearm() 视为有进展。
 */

import C from '../constants.cjs'
import { captureSnapshot } from './diagnostics.cjs'
import type { FlowStep, SmokeExecutor, StepContext, StepPhase, EventWriterLike, LiveControllerLike, StallRecord, ProgressProbeResult, NetworkStateSnapshot } from '../types/internal.cjs'

interface StallMonitorArgs {
  executor: SmokeExecutor
  ctx: StepContext
  writer: EventWriterLike
  index: number
  phase: StepPhase
  totalSteps: number
  opName: string
  targetField: Record<string, unknown>
  stallAfter: number
  live: LiveControllerLike | null
  startedAt: number
  op?: FlowStep
  vars?: Record<string, unknown>
}

function createStallMonitor({ executor, ctx, writer, index, phase, totalSteps, opName, targetField, stallAfter, live, startedAt, op, vars }: StallMonitorArgs): { stop: () => Promise<void>; records: () => StallRecord[] } {
  if (!(stallAfter > 0)) {
    return { stop: async () => {}, records: () => [] }
  }
  let stopped = false
  let stallReported = false
  let lastProgressAt = Date.now()
  let lastUrl: string | null = null
  let lastMutations: number | null = null
  let lastNetActivity: number | null = null
  let tickPromise: Promise<void> | null = null
  const records: StallRecord[] = []
  const pollMs = Math.max(C.STALL_POLL_MIN_MS, Math.min(C.STALL_POLL_MAX_MS, Math.floor(stallAfter / 3) || C.STALL_POLL_MIN_MS))

  const readProbe = async (): Promise<ProgressProbeResult | null> => {
    if (typeof executor.progressProbe !== 'function') return null
    try { return await executor.progressProbe() } catch (_err) { return null }
  }
  const readNet = async (): Promise<NetworkStateSnapshot | null> => {
    if (typeof executor.getNetworkState !== 'function') return null
    try { return await executor.getNetworkState() } catch (_err) { return null }
  }
  const baseline = (async () => {
    const probe = await readProbe()
    if (probe) { lastUrl = probe.url; lastMutations = probe.mutations }
    const net = await readNet()
    if (net) lastNetActivity = net.lastActivityAt
  })()

  const timer = setInterval(() => {
    if (stopped || tickPromise) return
    tickPromise = (async () => {
      try {
        await baseline.catch(() => {})
        if (stopped) return
        if (live && typeof live.consumeRearm === 'function' && live.consumeRearm()) {
          lastProgressAt = Date.now()
          stallReported = false
          const probe = await readProbe()
          if (probe) { lastUrl = probe.url; lastMutations = probe.mutations }
          const net = await readNet()
          if (net) lastNetActivity = net.lastActivityAt
          return
        }
        const now = Date.now()
        const probe = await readProbe()
        const net = await readNet()
        let progressed = false
        if (probe) {
          if (lastMutations === null) {
            lastUrl = probe.url
            lastMutations = probe.mutations
          } else if (probe.url !== lastUrl || probe.mutations !== lastMutations) {
            progressed = true
            lastUrl = probe.url
            lastMutations = probe.mutations
          }
        }
        if (net && net.lastActivityAt != null && net.lastActivityAt !== lastNetActivity) {
          progressed = true
          lastNetActivity = net.lastActivityAt
        }
        if (progressed) {
          lastProgressAt = now
          stallReported = false
        }
        if (stopped) return
        if (now - lastProgressAt >= stallAfter && !stallReported) {
          stallReported = true
          const snapshot = await captureSnapshot(executor, ctx, index, 'stall-step' + index + '.png', op, vars)
          if (stopped) return
          const record: StallRecord = {
            stepIndex: index,
            op: opName,
            phase,
            atMs: now - startedAt,
            stallAfterMs: stallAfter,
            snapshot,
          }
          records.push(record)
          writer.emit({
            type: 'stalled',
            stepIndex: index,
            totalSteps,
            op: opName,
            phase,
            ...targetField,
            atMs: record.atMs,
            stallAfterMs: stallAfter,
            snapshot,
          })
          if (live && typeof live.noteStall === 'function') live.noteStall(record)
        }
      } finally {
        tickPromise = null
      }
    })()
  }, pollMs)
  if (typeof timer.unref === 'function') timer.unref()

  return {
    records: () => records,
    async stop() {
      stopped = true
      clearInterval(timer)
      if (tickPromise) {
        try { await tickPromise } catch (_err) { /* ignore */ }
      }
    },
  }
}

export { createStallMonitor }
export type { StallMonitorArgs }
