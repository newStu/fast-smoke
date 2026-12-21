/**
 * 引擎小工具（拆分自 engine.cjs，2026-12-21 B1，行为零变化；BC7 迁 TS）。
 * 无依赖纯函数，供 engine/ 各文件共用；不放任何业务判断。
 */

import path from 'node:path'

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

function toRelPosix(cwd: string, absPath: string): string {
  const rel = path.relative(cwd, absPath) || path.basename(absPath)
  return rel.split(path.sep).join('/')
}

export { delay, toRelPosix }
