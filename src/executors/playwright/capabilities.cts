/**
 * playwright 执行器 · P0 能力 op 组（架构治理方案 F1，自 playwright.cts 拆出；
 * 0.11.0 引擎补齐新增的八族能力 op 集中在此，避免 actions 超长）。
 * 职责边界：
 * - download（P0-1）：filechooser 同款「等事件 + 点击」收口，临时文件校验后自动清理；
 * - 多页签（P0-2）：expectPopup 捕获并默认切焦点、switchPage 按 index/name/urlPattern 切换、
 *   closePage 关闭并回主页面（不允许关主页面）；
 * - drag（P0-3）：默认 dragTo 兼容 HTML5 DnD，带 steps 走平滑鼠标移动兼容 Pointer 拖拽库；
 * - 剪贴板（P0-4）：Chromium 自动授予剪贴板权限 + equals / contains / regex 原生断言；
 * - expectDialog（P0-5）：先等弹窗并处理再收口 click（alert/confirm/prompt 阻塞页面事件循环，
 *   click 在 dialog.accept/dismiss 之前不会 resolve，不能 Promise.all）；
 * - streamCapture / streamAssert（P0-6）：SSE / WebSocket 帧捕获断言（条目由 networkState 监听写入）。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { SmokeError } from '../../errors.cjs'
import C from '../../constants.cjs'
import { redactUrl, compileUrlPattern } from '../../lib/network.cjs'
import type { Download, Page, Dialog } from 'playwright-core'
import type { DownloadStep, ExpectPopupStep, SwitchPageStep, ClosePageStep, DragStep, ClipboardWriteStep, ClipboardAssertStep, ExpectDialogStep, StreamCaptureStep, StreamAssertStep, StepContext } from '../../types/internal.cjs'
import type { ExecutorRuntime } from './shared.cjs'
import type { SmokeExecutor, StreamEntry } from '../../types/internal.cjs'
import { delay, errorMessage, timeoutOf, wrap, frameSpecOf, frameTimeoutOf, resolveFrameHandle, locatorOf } from './shared.cjs'
import { describeTarget } from './selectorEngine.cjs'

export function capabilityMethods(rt: ExecutorRuntime): Pick<SmokeExecutor, 'download' | 'expectPopup' | 'switchPage' | 'closePage' | 'drag' | 'clipboardWrite' | 'clipboardAssert' | 'expectDialog' | 'streamCapture' | 'streamAssert'> {
  return {
    // ── P0-1：文件下载校验（download）──────────────────────────────────────────
    async download(op: DownloadStep, ctx: StepContext): Promise<{ detail: string; filename: string; size: number }> {
      const timeout = timeoutOf(op.timeout, ctx)
      const frame = await resolveFrameHandle(rt, frameSpecOf(op, ctx), timeout)
      let dl: Download
      try {
        const [downloadEvent] = (await Promise.all([
          rt.page.waitForEvent('download', { timeout }),
          (await locatorOf(rt, op.target, op.index, frame)).click({ timeout }),
        ])) as unknown as [Download]
        dl = downloadEvent
      } catch (err: unknown) {
        if (err instanceof SmokeError) throw err
        const msg = errorMessage(err)
        if (/Timeout|waiting for event "download"/i.test(msg)) {
          throw new SmokeError('download-timeout', '等待文件下载超时（' + timeout + 'ms）: ' + describeTarget(op.target, op.index), { target: op.target })
        }
        throw wrap(err, { target: op.target })
      }
      const suggested = typeof dl.suggestedFilename === 'function' ? String(dl.suggestedFilename()) : ''
      const tmpFile = path.join(os.tmpdir(), 'fast-smoke-dl-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.tmp')
      let size = 0
      let textContent: string | null = null
      try {
        await dl.saveAs(tmpFile)
        const stat = fs.statSync(tmpFile)
        size = stat.size
        if (op.containsText !== undefined) {
          textContent = fs.readFileSync(tmpFile, 'utf8')
        }
      } catch (err) {
        throw new SmokeError('download-mismatch', '下载文件落盘/读取失败: ' + errorMessage(err), { target: op.target })
      } finally {
        try { if (fs.existsSync(tmpFile)) fs.rmSync(tmpFile, { force: true }) } catch (_err) { /* ignore */ }
      }
      if (op.filename !== undefined) {
        const matcher = compileUrlPattern(op.filename)
        if (!matcher(suggested)) {
          throw new SmokeError('download-mismatch', '下载文件名不匹配: 期望 ' + op.filename + '，实际 ' + suggested, {
            target: op.target, expected: op.filename, actual: suggested,
          })
        }
      }
      if (op.minBytes !== undefined && size < op.minBytes) {
        throw new SmokeError('download-mismatch', '下载文件体积过小: 期望 ≥' + op.minBytes + ' bytes，实际 ' + size + ' bytes', {
          target: op.target, expected: op.minBytes, actual: size,
        })
      }
      if (op.containsText !== undefined && (textContent === null || !textContent.includes(op.containsText))) {
        throw new SmokeError('download-mismatch', '下载文件内容不包含期望文本: ' + op.containsText, {
          target: op.target, expected: op.containsText, actual: textContent ? textContent.slice(0, 200) : '',
        })
      }
      return { detail: 'download ' + suggested + ' (' + size + ' bytes)', filename: suggested, size }
    },

    // ── P0-2：新 Tab / 多页签切换（expectPopup / switchPage / closePage）────────
    async expectPopup(op: ExpectPopupStep, ctx: StepContext): Promise<string> {
      const timeout = timeoutOf(op.timeout, ctx)
      const frame = await resolveFrameHandle(rt, frameSpecOf(op, ctx), timeout)
      const context = typeof rt.page.context === 'function' ? rt.page.context() : null
      if (!context || typeof context.waitForEvent !== 'function') {
        throw new SmokeError('not-implemented', '当前页面 context 不支持 expectPopup 多页签捕获')
      }
      let popup: Page
      try {
        const [newPage] = (await Promise.all([
          context.waitForEvent('page', { timeout }),
          (await locatorOf(rt, op.target, op.index, frame)).click({ timeout }),
        ])) as unknown as [Page]
        popup = newPage
      } catch (err: unknown) {
        if (err instanceof SmokeError) throw err
        const msg = errorMessage(err)
        if (/Timeout|waiting for event "page"/i.test(msg)) {
          throw new SmokeError('popup-timeout', '等待新页签打开超时（' + timeout + 'ms）: ' + describeTarget(op.target, op.index), { target: op.target })
        }
        throw wrap(err, { target: op.target })
      }
      try { await popup.waitForLoadState('domcontentloaded', { timeout }) } catch (_err) { /* 尽力等 load */ }
      rt.attachPageListeners(popup)
      const popupUrl = popup.url()
      if (op.urlPattern !== undefined) {
        const matcher = compileUrlPattern(op.urlPattern)
        if (!matcher(popupUrl)) {
          rt.managedPages.push({ page: popup, name: op.name || null })
          throw new SmokeError('page-not-found', '新页签 URL 不匹配: 期望 ' + op.urlPattern + '，实际 ' + redactUrl(popupUrl), {
            target: op.target, expected: op.urlPattern, actual: redactUrl(popupUrl),
          })
        }
      }
      rt.managedPages.push({ page: popup, name: op.name || null })
      if (op.switch !== false) {
        rt.page = popup
        try { await rt.page.bringToFront() } catch (_err) { /* ignore */ }
      }
      return 'expectPopup ' + redactUrl(popupUrl) + (op.name ? ' [' + op.name + ']' : '') + (op.switch !== false ? ' (switched)' : '')
    },

    async switchPage(op: SwitchPageStep): Promise<string> {
      // 清理已关闭页签（保留索引 0 主页面）
      for (let i = rt.managedPages.length - 1; i >= 1; i -= 1) {
        try { if (typeof rt.managedPages[i].page.isClosed === 'function' && rt.managedPages[i].page.isClosed()) rt.managedPages.splice(i, 1) } catch (_err) { /* ignore */ }
      }
      let found: { page: Page; name: string | null } | undefined
      if (op.name !== undefined) {
        found = rt.managedPages.find((item) => item.name === op.name)
      } else if (op.index !== undefined) {
        found = rt.managedPages[op.index]
      } else if (op.urlPattern !== undefined) {
        const matcher = compileUrlPattern(op.urlPattern)
        found = rt.managedPages.find((item) => {
          try { return matcher(String(item.page.url())) } catch (_err) { return false }
        })
      }
      if (!found) {
        throw new SmokeError('page-not-found', 'switchPage 未找到目标页签（当前共 ' + rt.managedPages.length + ' 个页签）', {
          expected: { index: op.index, name: op.name, urlPattern: op.urlPattern },
          actual: rt.managedPages.map((p, idx) => ({ index: idx, name: p.name, url: redactUrl(p.page.url()) })),
        })
      }
      rt.page = found.page
      try { await rt.page.bringToFront() } catch (_err) { /* ignore */ }
      return 'switchPage → ' + redactUrl(rt.page.url()) + (found.name ? ' [' + found.name + ']' : '')
    },

    async closePage(op: ClosePageStep): Promise<string> {
      let idx = -1
      if (op.name !== undefined) idx = rt.managedPages.findIndex((item) => item.name === op.name)
      else if (op.index !== undefined) idx = op.index
      else idx = rt.managedPages.findIndex((item) => item.page === rt.page)
      if (idx < 0 || idx >= rt.managedPages.length) {
        throw new SmokeError('page-not-found', 'closePage 未找到目标页签')
      }
      const target = rt.managedPages[idx]
      if (target.page === rt.mainPage) {
        throw new SmokeError('page-error', 'closePage 不允许关闭主页面（index 0）')
      }
      const closedUrl = redactUrl(target.page.url())
      rt.detachPageListeners(target.page)
      try { await target.page.close() } catch (_err) { /* ignore */ }
      rt.managedPages.splice(idx, 1)
      if (rt.page === target.page) {
        rt.page = rt.mainPage
        try { await rt.page.bringToFront() } catch (_err) { /* ignore */ }
      }
      return 'closePage ' + closedUrl + ' → back to main'
    },

    // ── P0-3：拖拽交互（drag）──────────────────────────────────────────────────
    async drag(op: DragStep, ctx: StepContext): Promise<string> {
      const timeout = timeoutOf(op.waitTimeout, ctx)
      const frame = await resolveFrameHandle(rt, frameSpecOf(op, ctx), timeout)
      const srcLoc = await locatorOf(rt, op.source, op.sourceIndex, frame)
      const dstLoc = await locatorOf(rt, op.target, op.targetIndex, frame)
      try {
        if (op.steps !== undefined) {
          // Pointer/平滑拖拽路径：取两端 boundingBox，mouse.down → 分步 move → mouse.up
          await srcLoc.waitFor({ state: 'visible', timeout })
          await dstLoc.waitFor({ state: 'visible', timeout })
          const srcBox = await srcLoc.boundingBox()
          const dstBox = await dstLoc.boundingBox()
          if (!srcBox || !dstBox) {
            throw new SmokeError('drag-failed', 'drag 无法获取源或目标元素包围盒', { target: op.source + ' → ' + op.target })
          }
          const sx = srcBox.x + (op.sourceOffset ? op.sourceOffset.x : srcBox.width / 2)
          const sy = srcBox.y + (op.sourceOffset ? op.sourceOffset.y : srcBox.height / 2)
          const tx = dstBox.x + (op.targetOffset ? op.targetOffset.x : dstBox.width / 2)
          const ty = dstBox.y + (op.targetOffset ? op.targetOffset.y : dstBox.height / 2)
          await rt.page.mouse.move(sx, sy)
          await rt.page.mouse.down()
          await rt.page.mouse.move(tx, ty, { steps: op.steps })
          await rt.page.mouse.up()
        } else {
          const dragOpts: { timeout: number; sourcePosition?: { x: number; y: number }; targetPosition?: { x: number; y: number } } = { timeout }
          if (op.sourceOffset) dragOpts.sourcePosition = { x: op.sourceOffset.x, y: op.sourceOffset.y }
          if (op.targetOffset) dragOpts.targetPosition = { x: op.targetOffset.x, y: op.targetOffset.y }
          await srcLoc.dragTo(dstLoc, dragOpts)
        }
      } catch (err) {
        if (err instanceof SmokeError) throw err
        throw wrap(err, { target: op.source + ' → ' + op.target })
      }
      return 'drag ' + describeTarget(op.source, op.sourceIndex) + ' → ' + describeTarget(op.target, op.targetIndex)
    },

    // ── P0-4：系统剪贴板读写（clipboardWrite / clipboardAssert）─────────────────
    async clipboardWrite(op: ClipboardWriteStep): Promise<string> {
      try {
        if (!rt.clipboardPermGranted) {
          const context = typeof rt.page.context === 'function' ? rt.page.context() : null
          if (context && typeof context.grantPermissions === 'function') {
            try { await context.grantPermissions(['clipboard-read', 'clipboard-write']) } catch (_err) { /* Electron/部分环境不支持 grantPermissions，继续尝试 */ }
          }
          rt.clipboardPermGranted = true
        }
        await rt.page.evaluate(async (text: string) => {
          await navigator.clipboard.writeText(text)
        }, op.text)
      } catch (err) {
        throw new SmokeError('clipboard-denied', 'clipboardWrite 写入剪贴板失败: ' + errorMessage(err))
      }
      return 'clipboardWrite (' + op.text.length + ' chars)'
    },

    async clipboardAssert(op: ClipboardAssertStep): Promise<string> {
      let actual: string
      try {
        if (!rt.clipboardPermGranted) {
          const context = typeof rt.page.context === 'function' ? rt.page.context() : null
          if (context && typeof context.grantPermissions === 'function') {
            try { await context.grantPermissions(['clipboard-read', 'clipboard-write']) } catch (_err) { /* ignore */ }
          }
          rt.clipboardPermGranted = true
        }
        actual = await rt.page.evaluate(async () => String(await navigator.clipboard.readText()))
      } catch (err) {
        throw new SmokeError('clipboard-denied', 'clipboardAssert 读取剪贴板失败: ' + errorMessage(err))
      }
      if (op.equals !== undefined && actual !== op.equals) {
        throw new SmokeError('clipboard-mismatch', '剪贴板内容不等于期望值', { expected: op.equals, actual })
      }
      if (op.contains !== undefined && !actual.includes(op.contains)) {
        throw new SmokeError('clipboard-mismatch', '剪贴板内容不包含期望子串: ' + op.contains, { expected: op.contains, actual })
      }
      if (op.regex !== undefined) {
        const matcher = compileUrlPattern(op.regex)
        if (!matcher(actual)) {
          throw new SmokeError('clipboard-mismatch', '剪贴板内容不匹配正则: ' + op.regex, { expected: op.regex, actual })
        }
      }
      return 'clipboardAssert ok (' + actual.length + ' chars)'
    },

    // ── P0-5：浏览器原生弹窗接管（expectDialog）─────────────────────────────────
    async expectDialog(op: ExpectDialogStep, ctx: StepContext): Promise<string> {
      const timeout = timeoutOf(op.timeout, ctx)
      const action = op.action || 'accept'
      let dialog: Dialog
      let clickPromise: Promise<unknown> | null = null
      try {
        if (op.target !== undefined) {
          const frame = await resolveFrameHandle(rt, frameSpecOf(op, ctx), timeout)
          const loc = await locatorOf(rt, op.target, op.index, frame)
          // 不能用 Promise.all 等 click：alert/confirm/prompt 阻塞页面事件循环，
          // click 在 dialog.accept/dismiss 之前不会 resolve；先等 dialog 到达并处理，再收口 click。
          const dialogPromise = rt.page.waitForEvent('dialog', { timeout })
          // click 预算比 dialog 等待多留 EXPECT_DIALOG_CLICK_GRACE_MS：慢渲染器（CI 高负载）下
          // dialog 已到达、dismiss/accept 的渲染进程确认仍可能耗到 click 预算烧光（GitHub run19
          // 假红：dialog 4.6s 到达、dismiss 确认耗 ~10s，click 10s 先到期报 target-not-found）。
          // dialog 等待保持 timeout——不来的弹窗照旧快速 fail dialog-missing。
          clickPromise = loc.click({ timeout: timeout + C.EXPECT_DIALOG_CLICK_GRACE_MS }).catch((err: unknown) => ({ __clickErr: err }))
          dialog = await dialogPromise
        } else {
          dialog = await rt.page.waitForEvent('dialog', { timeout })
        }
      } catch (err: unknown) {
        if (err instanceof SmokeError) throw err
        const msg = errorMessage(err)
        if (/Timeout|waiting for event "dialog"/i.test(msg)) {
          throw new SmokeError('dialog-missing', '等待原生弹窗超时（' + timeout + 'ms）', { target: op.target })
        }
        throw wrap(err, { target: op.target })
      }
      const actualType = dialog.type()
      const actualMsg = dialog.message()
      // 无论断言是否通过，先处理弹窗防止页面永久阻塞
      try {
        if (action === 'dismiss') await dialog.dismiss()
        else await dialog.accept(op.promptText !== undefined ? op.promptText : undefined)
      } catch (_err) { /* ignore */ }
      if (clickPromise) {
        const clickRes = (await clickPromise) as { __clickErr?: unknown } | undefined
        if (clickRes && clickRes.__clickErr) throw wrap(clickRes.__clickErr, { target: op.target })
      }
      if (op.type !== undefined && actualType !== op.type) {
        throw new SmokeError('dialog-mismatch', '原生弹窗类型不匹配: 期望 ' + op.type + '，实际 ' + actualType, {
          target: op.target, expected: op.type, actual: actualType,
        })
      }
      if (op.contains !== undefined && !actualMsg.includes(op.contains)) {
        throw new SmokeError('dialog-mismatch', '原生弹窗文案不包含期望文本: ' + op.contains + '（实际: ' + actualMsg + '）', {
          target: op.target, expected: op.contains, actual: actualMsg,
        })
      }
      return 'expectDialog [' + actualType + '] ' + action + ' "' + actualMsg.slice(0, 40) + '"'
    },

    // ── P0-6：SSE / WebSocket 流式捕获与断言（streamCapture / streamAssert）──────
    async streamCapture(op: StreamCaptureStep): Promise<string> {
      const kind: 'sse' | 'ws' | 'all' = op.kind || 'all'
      rt.streamCaptureRules.push({ urlPattern: op.urlPattern, kind })
      return 'streamCapture ' + kind + (op.urlPattern ? ' ' + op.urlPattern : ' *')
    },

    async streamAssert(op: StreamAssertStep, ctx: StepContext): Promise<string> {
      const timeout = timeoutOf(op.timeout, ctx)
      const kind: 'sse' | 'ws' | 'all' = op.kind || 'all'
      const matcher = compileUrlPattern(op.urlPattern)
      const deadline = Date.now() + timeout

      const subsetMatch = (expected: unknown, actual: unknown): boolean => {
        if (expected === actual) return true
        if (!expected || typeof expected !== 'object' || !actual || typeof actual !== 'object') return false
        const eo = expected as Record<string, unknown>
        const ao = actual as Record<string, unknown>
        for (const k of Object.keys(eo)) {
          if (!Object.prototype.hasOwnProperty.call(ao, k)) return false
          if (!subsetMatch(eo[k], ao[k])) return false
        }
        return true
      }

      const checkStream = (entry: StreamEntry): { ok: boolean; reason?: string; detail?: string } => {
        if (op.done === true && !entry.closed) {
          return { ok: false, reason: 'stream-timeout', detail: '流尚未结束（done: true 未满足）' }
        }
        if (op.minEvents !== undefined && entry.events.length < op.minEvents) {
          return { ok: false, reason: entry.closed ? 'stream-mismatch' : 'stream-timeout', detail: '事件数不足: 期望 ≥' + op.minEvents + '，实际 ' + entry.events.length }
        }
        if (op.contains !== undefined) {
          const joined = entry.events.join('\n')
          if (!joined.includes(op.contains)) {
            return { ok: false, reason: entry.closed ? 'stream-mismatch' : 'stream-timeout', detail: '流内容不包含期望文本: ' + op.contains }
          }
        }
        if (op.json !== undefined) {
          const matchedJson = entry.events.some((raw: string) => {
            try { return subsetMatch(op.json, JSON.parse(raw)) } catch (_err) { return false }
          })
          if (!matchedJson) {
            return { ok: false, reason: entry.closed ? 'stream-mismatch' : 'stream-timeout', detail: '流事件中未找到匹配 JSON 子集的帧' }
          }
        }
        return { ok: true }
      }

      let lastFail: { reason: string; detail: string; matched?: StreamEntry } | null = null
      for (;;) {
        const matched = rt.streamEntries.filter((e) => (kind === 'all' || e.kind === kind) && matcher(e.url))
        if (matched.length > 0) {
          for (const entry of matched) {
            const res = checkStream(entry)
            if (res.ok) {
              return 'streamAssert ok [' + entry.kind + '] ' + redactUrl(entry.url) + ' (' + entry.events.length + ' events' + (entry.closed ? ', closed' : '') + ')'
            }
            lastFail = { reason: res.reason || 'stream-mismatch', detail: res.detail || '流断言未通过', matched: entry }
          }
        }
        if (Date.now() >= deadline) {
          if (!matched.length) {
            throw new SmokeError('stream-missing', '未捕获到匹配的 ' + kind + ' 流: ' + op.urlPattern, {
              target: op.urlPattern,
              expected: { urlPattern: op.urlPattern, kind },
              actual: rt.streamEntries.map((e) => ({ kind: e.kind, url: redactUrl(e.url), events: e.events.length, closed: e.closed })),
            })
          }
          const fail = lastFail || { reason: 'stream-timeout', detail: '流断言超时' }
          throw new SmokeError(fail.reason, fail.detail + ' (' + op.urlPattern + ')', {
            target: op.urlPattern,
            expected: { contains: op.contains, json: op.json, done: op.done, minEvents: op.minEvents },
            actual: fail.matched ? { kind: fail.matched.kind, url: redactUrl(fail.matched.url), eventsCount: fail.matched.events.length, closed: fail.matched.closed, sample: fail.matched.events.slice(-5) } : null,
          })
        }
        await delay(50)
      }
    },
  }
}
