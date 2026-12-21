/**
 * 进程树收尾工具（H2，2026-12-21）。2026-12-21 BC3 迁 TS（行为零变化）。
 * Windows 下只 kill 主进程会留下 Electron 的 renderer / gpu 子进程——它们继承并占住
 * stdio 管道，父 Node 进程收尾不退出（MCP 后台 run 的 run.alive 卡 true）。这里统一
 * 用 `taskkill /T /F` 杀整树；POSIX 优先杀进程组，再退回单进程。
 */

import { spawnSync } from 'node:child_process'

function pidAlive(pid: unknown): boolean {
  if (!Number.isInteger(pid) || (pid as number) <= 0) return false
  try {
    process.kill(pid as number, 0)
    return true
  } catch (err: any) {
    return err && err.code === 'EPERM'
  }
}

interface KillProcessTreeOptions {
  platform?: string
  signal?: string
  spawnSyncImpl?: typeof spawnSync
}

/**
 * 杀进程树（同步；失败不抛，返回是否发出过杀命令 / 进程已不存在）。
 */
function killProcessTree(pid: unknown, opts: KillProcessTreeOptions = {}): boolean {
  if (!Number.isInteger(pid) || (pid as number) <= 0) return false
  const platform = opts.platform || process.platform
  const spawnSyncImpl = opts.spawnSyncImpl || spawnSync
  if (platform === 'win32') {
    const r = spawnSyncImpl('taskkill', ['/PID', String(pid), '/T', '/F'], {
      windowsHide: true,
      encoding: 'utf8',
      timeout: 8000,
    })
    // taskkill：0 成功；128 进程不存在（已退出，按成功处理）
    return !!(r && (r.status === 0 || r.status === 128))
  }
  const signal = opts.signal || 'SIGKILL'
  try { process.kill(-(pid as number), signal); return true } catch (_err) { /* 非进程组组长 */ }
  try { process.kill(pid as number, signal); return true } catch (_err) { return false }
}

async function waitForPidExit(pid: number, timeoutMs = 5000, intervalMs = 100): Promise<boolean> {
  if (!pidAlive(pid)) return true
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
    if (!pidAlive(pid)) return true
  }
  return !pidAlive(pid)
}

export { killProcessTree, pidAlive, waitForPidExit }
export type { KillProcessTreeOptions }
