/**
 * playwright 执行器 · 基础交互 op 组（架构治理方案 F1，自 playwright.cts 拆出）。
 * 职责边界：把交互类 op 映射成 locator / page API——click / move(hover) / input / type /
 * key / selectOption / upload / scroll / wait / waitGone / assert / evaluate，以及
 * input 与 type 共用的 doInputOp（mode='fill' 整段 fill；mode='type' 逐字 pressSequentially）。
 * goto 在 control.cts（含节流 / perf 收口）；mock 与网络断言各自独立模块。
 * 每个 op 抛 SmokeError（错误分类经 errors.classifyPlaywrightError，wrap 在 shared）。
 */

import fs from 'node:fs'
import path from 'node:path'
import { SmokeError } from '../../errors.cjs'
import { normalizeText } from '../../lib/textSelector.cjs'
import { buildEvaluateExpression } from '../../lib/vars.cjs'
import { describeValue } from '../../report.cjs'
import C from '../../constants.cjs'
import type { Page, Frame, FileChooser } from 'playwright-core'
import type { StepContext, AssertStep, ClickStep, EvaluateStep, InputStep, KeyStep, MoveStep, ScrollStep, SelectOptionStep, TypeStep, UploadStep, WaitGoneStep, WaitStep } from '../../types/internal.cjs'
import type { ExecutorRuntime } from './shared.cjs'
import type { SmokeExecutor } from '../../types/internal.cjs'
import { delay, timeoutOf, wrap, frameSpecOf, frameTimeoutOf, resolveFrameHandle, locatorOf } from './shared.cjs'
import { describeTarget } from './selectorEngine.cjs'

export function buildKeyCombo(key: string, modifiers?: string[]): string {
  const mods = (modifiers || []).map((modifier: string) => (modifier === 'Ctrl' ? 'Control' : modifier))
  return mods.concat([key]).join('+')
}

/** input / type 共用实现：mode='fill' 整段 fill；mode='type' 逐字 pressSequentially（每字触发 keydown/input）。 */
async function doInputOp(rt: ExecutorRuntime, op: InputStep | TypeStep, ctx: StepContext, mode: 'fill' | 'type', perCharDelay: number): Promise<void> {
  const timeout = timeoutOf(op.waitTimeout, ctx)
  const frame = await resolveFrameHandle(rt, frameSpecOf(op, ctx), frameTimeoutOf(op, ctx))
  try {
    const locator = await locatorOf(rt, op.target, op.index, frame)
    // contenteditable 富文本没有 .value，locator.inputValue 直接报「Node is not an <input>」（富文本逐字输入修复单，
    // 2026-12-26）：两条辅助路径都以 inputValue 作快路径，元素无 .value 时退化键盘操作；input/textarea 仍走
    // 原路径，行为零变化。键盘手法已真机验证（msedge headless）：全选+Backspace 清空、全选+ArrowRight 折叠
    // 选区到末尾不改内容——contenteditable focus() 后光标落在开头（Chromium 实测），不能只靠 focus 置尾。
    const inputValueOrNone = async (): Promise<string | null> => {
      try {
        return await locator.inputValue({ timeout })
      } catch (_err) {
        return null // 无 .value 的元素（contenteditable 等）
      }
    }
    if (mode === 'type') {
      if (op.clear === false) {
        await locator.focus({ timeout })
        // 光标置末尾：input/textarea 用 setSelectionRange（与旧版一致，零额外按键）；contenteditable
        // 没有 setSelectionRange，退化键盘全选 + ArrowRight（折叠到末尾，不改内容）
        let ranged = false
        try {
          ranged = await locator.evaluate((el: HTMLElement) => {
            try {
              const host = el as HTMLInputElement
              if (el && typeof host.setSelectionRange === 'function' && typeof host.value === 'string') {
                host.setSelectionRange(host.value.length, host.value.length)
                return true
              }
            } catch (_err) { /* 非文本输入控件忽略 */ }
            return false
          })
        } catch (_err) { /* evaluate 失败按下面键盘兜底 */ }
        if (!ranged) {
          await rt.page.keyboard.press('ControlOrMeta+a')
          await rt.page.keyboard.press('ArrowRight')
        }
      } else {
        // 默认清空：input/textarea 走读现值 + fill('') 快路径；无 .value 时键盘全选 + 删除
        const current = await inputValueOrNone()
        if (current === null) {
          await locator.focus({ timeout })
          await rt.page.keyboard.press('ControlOrMeta+a')
          await rt.page.keyboard.press('Backspace')
        } else if (current) {
          await locator.fill('', { timeout })
        }
      }
      const text = String(op.value)
      if (text.length > 0) await locator.pressSequentially(text, { delay: perCharDelay })
    } else {
      let value = String(op.value)
      if (op.clear === false) {
        // 追加：input/textarea 保持读现值拼接 + fill（行为零变化）；contenteditable 无 .value，
        // 改 focus 后键盘置尾逐字敲——追加语义靠键盘而非拼接，不读现值
        const current = await inputValueOrNone()
        if (current !== null) {
          value = current + value
          await locator.fill(value, { timeout })
        } else {
          await locator.focus({ timeout })
          await rt.page.keyboard.press('ControlOrMeta+a')
          await rt.page.keyboard.press('ArrowRight')
          await locator.pressSequentially(value, { delay: 0 })
        }
      } else {
        await locator.fill(value, { timeout })
      }
    }
    if (op.pressEnter) await locator.press('Enter', { timeout })
  } catch (err) {
    throw wrap(err, { target: op.target })
  }
}

export function actionMethods(rt: ExecutorRuntime): Pick<SmokeExecutor, 'click' | 'move' | 'input' | 'type' | 'key' | 'selectOption' | 'upload' | 'scroll' | 'wait' | 'waitGone' | 'assert' | 'evaluate'> {
  return {
    async click(op: ClickStep, ctx: StepContext): Promise<string> {
      const frame = await resolveFrameHandle(rt, frameSpecOf(op, ctx), frameTimeoutOf(op, ctx))
      const options: { timeout: number; button?: 'left' | 'right' | 'middle'; clickCount?: number; position?: { x: number; y: number } } = { timeout: timeoutOf(op.waitTimeout, ctx) }
      if (op.button) options.button = op.button
      if (op.double) options.clickCount = 2
      if (op.offset) options.position = { x: op.offset.x, y: op.offset.y }
      try {
        await (await locatorOf(rt, op.target, op.index, frame)).click(options)
      } catch (err) {
        throw wrap(err, { target: op.target })
      }
      return 'click ' + describeTarget(op.target, op.index)
    },

    async move(op: MoveStep, ctx: StepContext): Promise<string> {
      if (op.target !== undefined) {
        const frame = await resolveFrameHandle(rt, frameSpecOf(op, ctx), frameTimeoutOf(op, ctx))
        try {
          await (await locatorOf(rt, op.target, op.index, frame)).hover({ timeout: timeoutOf(op.waitTimeout, ctx) })
        } catch (err) {
          throw wrap(err, { target: op.target })
        }
        return 'hover ' + describeTarget(op.target, op.index)
      }
      try {
        await rt.page.mouse.move(op.x as number, op.y as number)
      } catch (err) {
        throw wrap(err)
      }
      return 'move ' + op.x + ',' + op.y
    },

    async input(op: InputStep, ctx: StepContext): Promise<string> {
      // typeDelay：设置后 input 走逐字输入；不写保持整段 fill（旧行为不变）
      const typeDelay = typeof op.typeDelay === 'number' && Number.isFinite(op.typeDelay) ? Math.max(0, op.typeDelay) : null
      if (typeDelay !== null) {
        await doInputOp(rt, op, ctx, 'type', typeDelay)
        return 'input ' + describeTarget(op.target, op.index) + ' (typeDelay=' + typeDelay + ')'
      }
      await doInputOp(rt, op, ctx, 'fill', 0)
      return 'input ' + describeTarget(op.target, op.index)
    },

    async type(op: TypeStep, ctx: StepContext): Promise<string> {
      const perCharDelay = typeof op.delay === 'number' && Number.isFinite(op.delay) ? Math.max(0, op.delay) : 0
      await doInputOp(rt, op, ctx, 'type', perCharDelay)
      return 'type ' + describeTarget(op.target, op.index) + ' (delay=' + perCharDelay + ')'
    },

    async key(op: KeyStep): Promise<string> {
      const combo = buildKeyCombo(op.key, op.modifiers)
      try {
        await rt.page.keyboard.press(combo)
      } catch (err) {
        throw wrap(err)
      }
      return 'key ' + combo
    },

    async selectOption(op: SelectOptionStep, ctx: StepContext): Promise<string> {
      const timeout = timeoutOf(op.waitTimeout, ctx)
      const frame = await resolveFrameHandle(rt, frameSpecOf(op, ctx), frameTimeoutOf(op, ctx))
      // 选项容器与触发元素同 frame：指定 frame 时选项也在该 Frame 内找（page.locator 换成 frame.locator）
      const optionScope: Frame | Page = frame || rt.page
      const optionSelector = op.optionTarget || '[role="option"]'
      const wanted = normalizeText(op.label)
      const deadline = Date.now() + timeout
      try {
        await (await locatorOf(rt, op.target, op.index, frame)).click({ timeout })
        for (;;) {
          const visibleMatches: number[] = await optionScope.locator(optionSelector).evaluateAll((els: HTMLElement[], label: string) => {
            const norm = (v: unknown) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim()
            const out: number[] = []
            for (let i = 0; i < els.length; i += 1) {
              const el = els[i]
              const rect = el.getBoundingClientRect()
              if (!(rect.width > 0 && rect.height > 0)) continue
              const style = getComputedStyle(el)
              if (style.visibility === 'hidden' || style.visibility === 'collapse') continue
              if (norm(el.innerText) === label) out.push(i)
            }
            return out
          }, wanted)
          if (visibleMatches.length > 1) {
            throw new SmokeError('target-ambiguous', 'selectOption "' + op.label + '" 匹配到 ' + visibleMatches.length + ' 个可见选项（' + optionSelector + '）', { target: op.target })
          }
          if (visibleMatches.length === 1) {
            const remaining = Math.max(1, deadline - Date.now())
            await optionScope.locator(optionSelector).nth(visibleMatches[0]).click({ timeout: remaining })
            break
          }
          if (Date.now() >= deadline) {
            throw new SmokeError('target-not-found', 'selectOption 等待选项 "' + op.label + '" 超时（' + timeout + 'ms）', { target: op.target })
          }
          await delay(50)
        }
      } catch (err) {
        throw wrap(err, { target: op.target })
      }
      return 'selectOption ' + describeTarget(op.target, op.index) + ' → ' + op.label
    },

    async upload(op: UploadStep, ctx: StepContext): Promise<string> {
      const timeout = timeoutOf(op.waitTimeout, ctx)
      const frame = await resolveFrameHandle(rt, frameSpecOf(op, ctx), frameTimeoutOf(op, ctx))
      const base = ctx && ctx.cwd ? ctx.cwd : process.cwd()
      const files: string[] = op.files.map((file: string) => (path.isAbsolute(file) ? file : path.resolve(base, file)))
      for (const file of files) {
        if (!fs.existsSync(file)) {
          throw new SmokeError('upload-file-missing', 'upload 文件不存在: ' + file + '（相对 cwd: ' + base + '）', { target: op.target })
        }
      }
      try {
        // Playwright 原生 filechooser：点 target 弹出文件选择器 → setFiles 灌入真实文件
        // （不走 DataTransfer 伪造；页面 change/files 处理与用户选文件一致；filechooser 是 page 级事件，iframe 内触发同样收到）。
        const [chooser] = (await Promise.all([
          rt.page.waitForEvent('filechooser', { timeout }),
          (await locatorOf(rt, op.target, op.index, frame)).click({ timeout }),
        ])) as FileChooser[]
        await chooser.setFiles(files)
      } catch (err) {
        throw wrap(err, { target: op.target })
      }
      return 'upload ' + files.length + ' file(s) → ' + describeTarget(op.target, op.index)
    },

    async scroll(op: ScrollStep, ctx: StepContext): Promise<string> {
      const frame = await resolveFrameHandle(rt, frameSpecOf(op, ctx), frameTimeoutOf(op, ctx))
      try {
        const locator = await locatorOf(rt, op.target, op.index, frame)
        if (op.to) {
          await locator.evaluate((el: HTMLElement, to: string) => {
            el.scrollTop = to === 'top' ? 0 : el.scrollHeight
          }, op.to)
          return 'scroll ' + describeTarget(op.target, op.index) + ' to ' + op.to
        }
        await locator.hover({ timeout: timeoutOf(undefined, ctx) })
        await rt.page.mouse.wheel(op.x || 0, op.y || 0)
        return 'scroll ' + describeTarget(op.target, op.index) + ' by ' + (op.x || 0) + ',' + (op.y || 0)
      } catch (err) {
        throw wrap(err, { target: op.target })
      }
    },

    async wait(op: WaitStep, ctx: StepContext): Promise<string> {
      const timeout = timeoutOf(op.timeout, ctx)
      const state = op.state || 'visible'
      const frame = await resolveFrameHandle(rt, frameSpecOf(op, ctx), timeout)
      try {
        await (await locatorOf(rt, op.target, op.index, frame)).waitFor({
          state: state === 'existent' ? 'attached' : 'visible',
          timeout,
        })
      } catch (err) {
        const wrapped = wrap(err, { target: op.target }) as SmokeError
        if (wrapped.kind === 'target-not-found') {
          wrapped.message = 'wait 等待超时（state=' + state + ', timeout=' + timeout + 'ms）: ' + wrapped.message
        }
        throw wrapped
      }
      return 'wait ' + state + ' ' + describeTarget(op.target, op.index)
    },

    async waitGone(op: WaitGoneStep, ctx: StepContext): Promise<string> {
      const timeout = timeoutOf(op.timeout, ctx)
      const frame = await resolveFrameHandle(rt, frameSpecOf(op, ctx), timeout)
      const deadline = Date.now() + timeout
      try {
        const locator = await locatorOf(rt, op.target, op.index, frame)
        for (;;) {
          const visible: number = await locator.evaluateAll((els: HTMLElement[]) => {
            let count = 0
            for (const el of els) {
              const rect = el.getBoundingClientRect()
              if (!(rect.width > 0 && rect.height > 0)) continue
              const style = getComputedStyle(el)
              if (style.visibility === 'hidden' || style.visibility === 'collapse') continue
              count += 1
            }
            return count
          })
          if (visible === 0) return 'waitGone ' + describeTarget(op.target, op.index)
          if (Date.now() >= deadline) {
            throw new SmokeError('target-not-found', 'waitGone 等待超时（timeout=' + timeout + 'ms），仍有 ' + visible + ' 个可见匹配: ' + op.target, { target: op.target })
          }
          await delay(50)
        }
      } catch (err) {
        throw wrap(err, { target: op.target })
      }
    },

    async assert(op: AssertStep, ctx: StepContext): Promise<string> {
      const frame = await resolveFrameHandle(rt, frameSpecOf(op, ctx), frameTimeoutOf(op, ctx))
      let info: { count: number; visibleTexts: string[] }
      try {
        info = await (await locatorOf(rt, op.target, op.index, frame)).evaluateAll((els: HTMLElement[]) => {
          const visibleTexts: string[] = []
          for (const el of els) {
            const rect = el.getBoundingClientRect()
            if (!(rect.width > 0 && rect.height > 0)) continue
            const style = getComputedStyle(el)
            if (style.visibility === 'hidden' || style.visibility === 'collapse') continue
            visibleTexts.push(el.innerText || '')
          }
          return { count: els.length, visibleTexts }
        })
      } catch (err) {
        throw wrap(err, { target: op.target })
      }
      const visibleTexts: string[] = info.visibleTexts.map((text: string) => normalizeText(text))
      const mismatch = (label: string, expected: unknown, actual: unknown): SmokeError => new SmokeError(
        'assert-mismatch',
        'assert ' + label + ' 不符: expected ' + JSON.stringify(expected) + ', actual ' + JSON.stringify(actual) + ' (target: ' + op.target + ')',
        { expected, actual, target: op.target },
      )
      const actualText = visibleTexts.length === 0
        ? '(no visible match)'
        : (visibleTexts.length === 1 ? visibleTexts[0] : visibleTexts)

      if (op.exists !== undefined) {
        const actual = info.count > 0
        if (actual !== op.exists) throw mismatch('exists', op.exists, actual)
      }
      if (op.hidden !== undefined) {
        const actual = visibleTexts.length === 0
        if (actual !== op.hidden) throw mismatch('hidden', op.hidden, actual)
      }
      if (op.text !== undefined) {
        const expected = normalizeText(op.text)
        if (visibleTexts.length !== 1 || visibleTexts[0] !== expected) throw mismatch('text', expected, actualText)
      }
      if (op.contains !== undefined) {
        const expected = normalizeText(op.contains)
        if (visibleTexts.length !== 1 || !visibleTexts[0].includes(expected)) throw mismatch('contains', expected, actualText)
      }
      if (op.count !== undefined) {
        if (info.count !== op.count) throw mismatch('count', op.count, info.count)
      }
      return 'assert ok ' + describeTarget(op.target, op.index)
    },

    async evaluate(op: EvaluateStep, ctx: StepContext): Promise<{ detail: string; value: unknown }> {
      let expression: string
      try {
        expression = buildEvaluateExpression(op.js)
      } catch (err: unknown) {
        const e = err as { message?: string }
        throw new SmokeError('page-error', e && e.message ? e.message : String(err))
      }
      const frame = await resolveFrameHandle(rt, frameSpecOf(op, ctx), frameTimeoutOf(op, ctx))
      try {
        // 指定 frame 时在子 Frame 的执行上下文里跑（document / window 都是该 frame 的）
        const value = await (frame ? frame.evaluate(expression) : rt.page.evaluate(expression))
        return { detail: 'evaluate → ' + describeValue(value, C.EVALUATE_DETAIL_LIMIT), value }
      } catch (err) {
        throw wrap(err, { target: 'evaluate' })
      }
    },
  }
}
