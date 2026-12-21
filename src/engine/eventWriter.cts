/**
 * 事件写入器（拆分自 engine.cjs，2026-12-21 B1，行为零变化；BC7 迁 TS）：
 * 逐条同步 append 落盘（进程崩了已发生事件不丢），同时镜像到 stdout（可空）。
 * 每条事件必带 { kind: 'smoke-event', version: 1, flow, ts, type }；
 * repeat（totalRuns > 1）时缺省补 run 序号。
 */

import fs from 'node:fs'
import path from 'node:path'

const EVENT_KIND = 'smoke-event'
const EVENT_VERSION = 1

interface EventWriterOptions {
  flowName: string
  livePath: string
  stream?: { write: (chunk: string) => unknown } | null
  append?: boolean
  runIndex?: number
  totalRuns?: number
}

interface EventWriter {
  emit: (payload: Record<string, unknown>) => void
  close: () => void
}

function createEventWriter({ flowName, livePath, stream, append = false, runIndex = 0, totalRuns = 1 }: EventWriterOptions): EventWriter {
  fs.mkdirSync(path.dirname(livePath), { recursive: true })
  const fd = fs.openSync(livePath, append ? 'a' : 'w')
  let closed = false
  return {
    emit(payload: Record<string, unknown>) {
      if (closed) return
      const event: Record<string, unknown> = { kind: EVENT_KIND, version: EVENT_VERSION, flow: flowName, ts: Date.now(), ...payload }
      if (totalRuns > 1 && event.run === undefined) event.run = runIndex
      const line = JSON.stringify(event) + '\n'
      try {
        fs.writeSync(fd, line)
      } catch (_err) { /* 落盘失败不拖垮执行 */ }
      if (stream) {
        try {
          stream.write(line)
        } catch (_err) { /* stdout 被关（EPIPE）不拖垮执行 */ }
      }
    },
    close() {
      if (closed) return
      closed = true
      try { fs.closeSync(fd) } catch (_err) { /* ignore */ }
    },
  }
}

export { EVENT_KIND, EVENT_VERSION, createEventWriter }
export type { EventWriter, EventWriterOptions }
