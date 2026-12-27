/**
 * op 分发（拆分自 engine.cjs，2026-12-21 B1，行为零变化；BC7 迁 TS）：
 * 引擎自带 sleep / log / screenshot，其余一律走 executor 抽象面（见 executor.cts）。
 * evaluate 的 save 返回值写 vars；upload / goto / click 成功后由 applyAutoVars 写自动变量。
 */

import path from 'node:path'
import { SmokeError } from '../errors.cjs'
import { SHOT_NAME_RE } from '../flowSchema.cjs'
import { validateUrlPattern } from '../lib/network.cjs'
import { delay, toRelPosix } from './util.cjs'
import type { FlowStep, SmokeExecutor, StepContext } from '../types/internal.cjs'

const DISPATCH_OPS = new Set([
  'click', 'move', 'input', 'type', 'key', 'selectOption', 'upload', 'scroll', 'evaluate', 'request', 'mock',
  // 网络断言板块（V3 R2/R4）：apiCapture / apiAssert / order / forbid / paramDep
  'apiCapture', 'apiAssert', 'order', 'forbid', 'paramDep',
  // 竞态确定性（V4 F2）：mockRelease 释放 mock hold 挂起的请求
  'mockRelease',
  // SPA 软导航度量（方案 F1/F4）：transition 显式圈定一次软导航；dry-run 只跳过不执行（不起真实导航）
  'transition',
  // 假时钟（V4 F3）：透出 Playwright page.clock（install / fastForward / runFor / pauseAt / resume）
  'clockInstall', 'clockFastForward', 'clockRunFor', 'clockPauseAt', 'clockResume',
  // 导航前注入（V4 F4）：addInitScript
  'addInitScript',
  // P0 引擎能力补齐：下载 / 多页签 / 拖拽 / 剪贴板 / 原生弹窗 / 流式断言
  'download', 'expectPopup', 'switchPage', 'closePage', 'drag',
  'clipboardWrite', 'clipboardAssert', 'expectDialog',
  'streamCapture', 'streamAssert',
])

/**
 * V3 R7「非法值」运行期守卫：插值后的 urlPattern / screenshot.name 再过一次校验——
 * 校验期放行 ${var} 占位，这里拦展开后的非法结果（报 invalid-url-pattern / invalid-screenshot-name，
 * 区别于校验期的「未传参数」）。
 */
function validateResolvedOp(op: object): void {
  const o = op as { op?: string; name?: unknown; urlPattern?: unknown; request?: unknown; from?: unknown }
  if (o.op === 'screenshot' && typeof o.name === 'string' && !SHOT_NAME_RE.test(o.name)) {
    throw new SmokeError('invalid-screenshot-name', 'screenshot.name 展开后不是安全文件名（只含字母 / 数字 / . _ -）: ' + o.name)
  }
  const patterns: Array<[string, unknown]> = [
    ['urlPattern', o.urlPattern],
    ['request', o.op === 'paramDep' ? o.request : undefined],
    ['from', o.op === 'paramDep' ? o.from : undefined],
  ]
  for (const [field, value] of patterns) {
    if (value === undefined || value === null) continue
    const problem = validateUrlPattern(value)
    if (problem) throw new SmokeError('invalid-url-pattern', field + ' 展开后非法: ' + problem + '（原值: ' + String(value) + '）')
  }
}

/** 逐 op 分发：engine 自带 sleep / log / screenshot，其余一律走 executor 抽象面。 */
async function dispatchOp(executor: SmokeExecutor, op: FlowStep, ctx: StepContext, vars: Record<string, unknown>): Promise<string> {
  validateResolvedOp(op)
  switch (op.op) {
    case 'goto': return executor.goto(op, ctx)
    case 'click': return executor.click(op, ctx)
    case 'transition': return executor.transition!(op, ctx)
    case 'move': return executor.move(op, ctx)
    case 'input': return executor.input(op, ctx)
    case 'type': return executor.type(op, ctx)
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
    case 'mockRelease': return executor.mockRelease!(op, ctx)
    case 'clockInstall': return executor.clockInstall!(op, ctx)
    case 'clockFastForward': return executor.clockFastForward!(op, ctx)
    case 'clockRunFor': return executor.clockRunFor!(op, ctx)
    case 'clockPauseAt': return executor.clockPauseAt!(op, ctx)
    case 'clockResume': return executor.clockResume!(ctx)
    case 'addInitScript': return executor.addInitScript!(op, ctx)
    case 'download': {
      if (typeof executor.download !== 'function') throw new SmokeError('not-implemented', '当前执行器不支持 download')
      const result = await executor.download(op, ctx)
      if (result && typeof result === 'object') {
        if (result.filename) vars.lastDownload = result.filename
        if (op.save) vars[op.save] = result.filename || ''
        return typeof result.detail === 'string' ? result.detail : ''
      }
      return String(result || '')
    }
    case 'expectPopup':
    case 'switchPage':
    case 'closePage':
    case 'drag':
    case 'clipboardWrite':
    case 'clipboardAssert':
    case 'expectDialog':
    case 'streamCapture':
    case 'streamAssert':
    case 'apiCapture':
    case 'apiAssert': {
      const fn = (executor as unknown as Record<string, unknown>)[op.op]
      if (typeof fn !== 'function') throw new SmokeError('not-implemented', '当前执行器不支持 ' + op.op)
      return (fn as (o: FlowStep, c: StepContext) => Promise<string>)(op, ctx)
    }
    case 'order':
    case 'forbid':
    case 'paramDep':
    case 'responseOrder': {
      if (typeof executor.netAssert !== 'function') throw new SmokeError('not-implemented', '当前执行器不支持网络断言检查 ' + op.op)
      return executor.netAssert!(op, ctx)
    }
    case 'setViewport': return executor.setViewport(op, ctx)
    case 'sleep': {
      await delay(op.ms)
      return 'sleep ' + op.ms + 'ms'
    }
    case 'log': return String(op.message)
    case 'screenshot': {
      const abs = path.join(ctx.flowOutDir, op.name + '.png')
      // frame 作用域（V3 R1）：指定 frame（或 flow 级默认）截 iframe 元素本身；缺省保持整页截图
      const frameSpec = op.frame !== undefined ? op.frame : (ctx && ctx.frameDefault)
      const shotOptions: { fullPage: boolean; frame?: unknown; showScrollbars?: boolean } = { fullPage: false }
      if (frameSpec !== undefined) shotOptions.frame = frameSpec
      if (op.showScrollbars === true) shotOptions.showScrollbars = true
      await executor.screenshotTo(abs, shotOptions)
      const rel = toRelPosix(ctx.cwd, abs)
      if (Array.isArray(ctx.screenshots)) ctx.screenshots.push(rel)
      return 'screenshot ' + rel
    }
    default:
      throw new SmokeError('not-implemented', '未实现的 op: ' + (op as { op: string }).op)
  }
}

/**
 * 步骤库自动变量（V2）：动作成功时自动写入 vars，后续步骤可直接 ${pageUrl} / ${lastFile}。
 * - goto / click 后：pageUrl = 当前页面 URL（executor 提供 currentUrl 时）
 * - upload 后：lastFile = 最后一个上传文件的 basename
 */
async function applyAutoVars(op: FlowStep, executor: SmokeExecutor, vars: Record<string, unknown>): Promise<void> {
  try {
    const files = (op as { files?: unknown }).files
    if (op.op === 'upload' && Array.isArray(files) && files.length) {
      vars.lastFile = path.basename(String(files[files.length - 1]))
    }
    if ((op.op === 'goto' || op.op === 'click' || op.op === 'expectPopup' || op.op === 'switchPage' || op.op === 'closePage') && typeof executor.currentUrl === 'function') {
      const url = await executor.currentUrl()
      if (typeof url === 'string' && url) vars.pageUrl = url
    }
  } catch (_err) { /* 自动变量失败不影响步骤结果 */ }
}

export { DISPATCH_OPS, dispatchOp, applyAutoVars }
