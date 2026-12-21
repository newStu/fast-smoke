/**
 * op 分发（拆分自 engine.cjs，2026-12-21 B1，行为零变化；BC7 迁 TS）：
 * 引擎自带 sleep / log / screenshot，其余一律走 executor 抽象面（见 executor.cts）。
 * evaluate 的 save 返回值写 vars；upload / goto / click 成功后由 applyAutoVars 写自动变量。
 */

import path from 'node:path'
import { SmokeError } from '../errors.cjs'
import { delay, toRelPosix } from './util.cjs'

const DISPATCH_OPS = new Set(['click', 'move', 'input', 'key', 'selectOption', 'upload', 'scroll', 'evaluate', 'request', 'mock'])

/** 逐 op 分发：engine 自带 sleep / log / screenshot，其余一律走 executor 抽象面。 */
async function dispatchOp(executor: any, op: any, ctx: any, vars: Record<string, unknown>): Promise<any> {
  switch (op.op) {
    case 'goto': return executor.goto(op, ctx)
    case 'click': return executor.click(op, ctx)
    case 'move': return executor.move(op, ctx)
    case 'input': return executor.input(op, ctx)
    case 'key': return executor.key(op, ctx)
    case 'selectOption': return executor.selectOption(op, ctx)
    case 'upload': return executor.upload(op, ctx)
    case 'scroll': return executor.scroll(op, ctx)
    case 'wait': return executor.wait(op, ctx)
    case 'waitGone': return executor.waitGone(op, ctx)
    case 'assert': return executor.assert(op, ctx)
    case 'evaluate': {
      const result = await executor.evaluate(op, ctx)
      if (result && typeof result === 'object' && !Array.isArray(result) && Object.prototype.hasOwnProperty.call(result, 'value')) {
        if (op.save) vars[op.save] = result.value
        return typeof result.detail === 'string' ? result.detail : ''
      }
      if (op.save) vars[op.save] = result
      return ''
    }
    case 'request': return executor.request(op, ctx)
    case 'mock': return executor.mock(op, ctx)
    case 'setViewport': return executor.setViewport(op, ctx)
    case 'sleep': {
      await delay(op.ms)
      return 'sleep ' + op.ms + 'ms'
    }
    case 'log': return String(op.message)
    case 'screenshot': {
      const abs = path.join(ctx.flowOutDir, op.name + '.png')
      await executor.screenshotTo(abs, { fullPage: false })
      const rel = toRelPosix(ctx.cwd, abs)
      if (Array.isArray(ctx.screenshots)) ctx.screenshots.push(rel)
      return 'screenshot ' + rel
    }
    default:
      throw new SmokeError('not-implemented', '未实现的 op: ' + op.op)
  }
}

/**
 * 步骤库自动变量（V2）：动作成功时自动写入 vars，后续步骤可直接 ${pageUrl} / ${lastFile}。
 * - goto / click 后：pageUrl = 当前页面 URL（executor 提供 currentUrl 时）
 * - upload 后：lastFile = 最后一个上传文件的 basename
 */
async function applyAutoVars(op: any, executor: any, vars: Record<string, unknown>): Promise<void> {
  try {
    if (op.op === 'upload' && Array.isArray(op.files) && op.files.length) {
      vars.lastFile = path.basename(String(op.files[op.files.length - 1]))
    }
    if ((op.op === 'goto' || op.op === 'click') && typeof executor.currentUrl === 'function') {
      const url = await executor.currentUrl()
      if (typeof url === 'string' && url) vars.pageUrl = url
    }
  } catch (_err) { /* 自动变量失败不影响步骤结果 */ }
}

export { DISPATCH_OPS, dispatchOp, applyAutoVars }
