/**
 * Electron 线 --video 过程录制（通用冒烟流程Electron线录屏方案 P2，2026-12-23）。
 *
 * 主路线 = CDP `Page.startScreencast`（jpeg 帧 + screencastFrameAck，帧率跟随合成器，
 * P1 spike 实测 ≈20fps / ≈1MB per 10s）；兜底 = `webContents.capturePage()` 定时采样
 * （hub 适配器已真机验证的原生抓帧链路，主路线 newCDPSession / startScreencast 抛错才退）。
 *
 * 引擎（engine/runFlow）按 `<outDir>/video.webm` 文件存在性判定 → 报告 / done 事件 /
 * HTML / MCP 链路零改动；适配器只需在 `opts.video` 时 attach、`close()` 里 finalize 归位。
 *
 * 帧缓冲落盘不落内存（方案要求的帧上限保护的流式版）：帧按到达顺序追加进
 * `<outDir>/.video-frames.mjpeg` 临时文件（WriteStream + 背压丢帧 + 总字节上限），
 * finalize 时整文件 pipe 进 playwright 精简 ffmpeg（image2pipe mjpeg → libvpx-vp9 → webm）。
 * 该 ffmpeg 构建 `-i -` 不可用（Protocol not found）必须写 `pipe:0`；无 png 解码器 /
 * 无 vp8 / 无 libx264，帧统一 JPEG（P1 已实测）。
 *
 * 降级口径（Q5）：任何一步失败 finalize 返回 null、stderr 一行提示，绝不 throw。
 * repeat / keep 语义对齐浏览器线（Q6）：repeat 每遍覆盖同一 video.webm；--keep 引擎不调
 * close()，视频不归位（video:null）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { toRelPosix } from './engine/util.cjs'
import { resolvePlaywrightFfmpeg } from './lib/ffmpeg.cjs'
import { errorMessageOf } from './errors.cjs'
import type { CDPSession, Page } from 'playwright-core'
import type { ElectronAppLike, ElectronWindowLike } from './types/internal.cjs'

const DEFAULT_QUALITY = 70
const DEFAULT_SAMPLE_INTERVAL_MS = 250
const FALLBACK_FPS = 10
const MIN_STITCH_FPS = 1
const MAX_STITCH_FPS = 30
// 帧临时文件总字节上限（≈4 分钟 @ 实测 2MB/s）：interact 卡住时封顶磁盘与内存占用
const FRAME_FILE_MAX_BYTES = 512 * 1024 * 1024

export interface FrameMeta {
  ts: number
  bytes: number
}

/**
 * 由帧到达时间戳算拼帧 fps：平均帧率（(n-1)/墙钟），钳在 [1,30]；
 * 帧不足 2 或墙钟为 0 回退 10。恒定 framerate 下产物时长 ≈ 真实墙钟。
 */
function fpsForFrames(meta: FrameMeta[]): number {
  if (!Array.isArray(meta) || meta.length < 2) return FALLBACK_FPS
  const wallMs = meta[meta.length - 1].ts - meta[0].ts
  if (!(wallMs > 0)) return FALLBACK_FPS
  const fps = Math.round(((meta.length - 1) * 1000) / wallMs)
  if (!Number.isFinite(fps)) return FALLBACK_FPS
  // 极慢（round 出 0）也钳到下限 1，只有非有限值才回退缺省
  return Math.min(MAX_STITCH_FPS, Math.max(MIN_STITCH_FPS, fps))
}

/** 把拼接好的 jpeg 帧文件 pipe 进 ffmpeg 编成 webm（真实错误从 close + stderr 尾巴看）。 */
async function stitchFrameFile(frameFile: string, outFile: string, fps: number): Promise<void> {
  const check = resolvePlaywrightFfmpeg()
  if (!check.ok) throw new Error(check.hint)
  await new Promise<void>((resolve, reject) => {
    const child = spawn(check.path, [
      '-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'mjpeg', '-i', 'pipe:0',
      '-c:v', 'libvpx-vp9', '-b:v', '1M',
      // 输出中途先落 .tmp 再原子改名，精简构建从扩展名猜 muxer，必须显式 -f webm
      '-f', 'webm', '-y', outFile,
    ], { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true })
    let stderrTail = ''
    child.stderr!.on('data', (d: Buffer) => { stderrTail = (stderrTail + String(d)).slice(-1200) })
    // ffmpeg 死掉后的继续写会 EPIPE，这里兜住，真实错误从 close 的 stderr 看
    child.stdin.on('error', () => { /* ignore */ })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0) resolve()
      else reject(new Error('ffmpeg exit ' + code + (stderrTail ? '\n' + stderrTail : '')))
    })
    // 帧文件读失败（被清 / 盘错误）必须结束 stdin，否则 ffmpeg 等 EOF 永挂、进程退不出去
    const reader = fs.createReadStream(frameFile)
    reader.on('error', (err) => { child.stdin.destroy(); reject(err) })
    reader.pipe(child.stdin)
  })
}

export interface AttachElectronVideoOptions {
  /** Electron page（_electron 首窗；适配器可传 Proxy 包装后的 page，context 透传） */
  page: Page
  /** 产物目录（引擎传的 flowOutDir）；video.webm 落这里 */
  outDir: string
  /** screencast jpeg 质量（默认 70；capturePage 兜底同用） */
  quality?: number
  /** capturePage 兜底采样间隔 ms（默认 250，对齐 P1 spike 口径） */
  intervalMs?: number
  /** electronApp（capturePage 兜底必需；不传且主路线失败 → video 保持 null） */
  electronApp?: ElectronAppLike
  /** 相对路径基准（默认 process.cwd()；测试注入用） */
  cwd?: string
  /** stderr 输出口（默认 process.stderr.write；测试捕获用） */
  write?: (msg: string) => void
  /** ffmpeg 就位检查结果（默认真实探测；测试注入缺失态用） */
  ffmpegCheck?: { ok: boolean, path: string, hint: string }
}

export interface ElectronVideoHandle {
  /** 停流 + 拼帧 + 归位 `<outDir>/video.webm`；返回相对 cwd 的 POSIX 路径，失败降级返回 null，绝不 throw。幂等。 */
  finalize(): Promise<string | null>
}

/**
 * Electron 线录屏入口。attach 异步初始化（主路线 CDP，失败退 capturePage 采样），
 * 错误一律收进 finalize 的 null 结果，不向调用方抛。
 * 用法：`opts.video` 时 `const video = attachElectronVideo({ page, outDir, electronApp })`，
 * 适配器 `close()` 里 electron 关闭前 `await video.finalize()`（detach / capturePage 要活着的 app）。
 */
function attachElectronVideo(options: AttachElectronVideoOptions): ElectronVideoHandle {
  const write = options.write || ((msg: string) => process.stderr.write(msg))
  const warn = (msg: string) => { try { write('[smoke] ' + msg + '\n') } catch (_err) { /* ignore */ } }
  const cwd = options.cwd || process.cwd()
  const outDir = options.outDir
  const quality = typeof options.quality === 'number' && options.quality > 0 ? options.quality : DEFAULT_QUALITY
  const intervalMs = typeof options.intervalMs === 'number' && options.intervalMs > 0
    ? options.intervalMs
    : DEFAULT_SAMPLE_INTERVAL_MS

  const state = {
    mode: 'idle' as 'idle' | 'screencast' | 'sampling' | 'failed',
    reason: '',
    session: null as CDPSession | null,
    timer: null as ReturnType<typeof setInterval> | null,
    keepalive: null as ReturnType<typeof setInterval> | null,
    ws: null as fs.WriteStream | null,
    frameFile: '',
    meta: [] as FrameMeta[],
    totalBytes: 0,
    dropped: 0,
    draining: false,
    lastFrame: null as Buffer | null,
  }

  const pushFrame = (data: Buffer, ts: number) => {
    state.lastFrame = data
    if (!state.ws || state.ws.destroyed || !state.ws.writable) { state.dropped++; return }
    if (state.totalBytes + data.length > FRAME_FILE_MAX_BYTES) { state.dropped++; return }
    if (state.draining) { state.dropped++; return }
    state.meta.push({ ts, bytes: data.length })
    state.totalBytes += data.length
    if (!state.ws.write(data)) {
      // 背压：drain 前到达的帧丢弃（内存有界，丢的是帧不是堆；实测 2MB/s 远够磁盘写入）
      state.draining = true
      state.dropped++
      state.ws.once('drain', () => { state.draining = false })
    }
  }

  // keepalive：screencast 只在页面重绘时出帧（damage-driven），等待 / 静止段没帧会把
  // 整条视频时间线压短（真机首跑 22.6s 流程只录出 4.5s）。每 200ms 补一帧上一帧，
  // 空闲段也占时长，产物时长 ≈ 真实墙钟（对标浏览器线 recordVideo 的真实时间录制）。
  const startKeepalive = () => {
    if (state.keepalive) return
    state.keepalive = setInterval(() => {
      if ((state.mode !== 'screencast' && state.mode !== 'sampling') || !state.lastFrame) return
      const lastTs = state.meta.length ? state.meta[state.meta.length - 1].ts : 0
      if (Date.now() - lastTs < 150) return
      pushFrame(state.lastFrame, Date.now())
    }, 200)
  }

  const init = (async () => {
    const check = options.ffmpegCheck || resolvePlaywrightFfmpeg()
    if (!check.ok) {
      state.mode = 'failed'
      state.reason = check.hint
      return
    }
    try {
      fs.mkdirSync(outDir, { recursive: true })
    } catch (err) {
      state.mode = 'failed'
      state.reason = 'outDir 无法创建: ' + errorMessageOf(err)
      return
    }
    state.frameFile = path.join(outDir, '.video-frames.mjpeg')
    // HWM 16MB：screencast 帧是突发到达的（单帧 ≈100KB > 默认 64KB HWM 必返 false 走背压丢帧，
    // 真机首跑丢帧 161 帧）；16MB 缓冲让突发与毫秒级磁盘抖动都不丢帧，真持续卡盘才降级丢帧（有界）
    state.ws = fs.createWriteStream(state.frameFile, { highWaterMark: 16 * 1024 * 1024 })
    state.ws.on('error', () => { state.ws = null })
    // 主路线：CDP screencast
    try {
      const session = await options.page.context().newCDPSession(options.page)
      session.on('Page.screencastFrame', (ev) => {
        try {
          const data = Buffer.from(String(ev && ev.data) || '', 'base64')
          if (data.length) pushFrame(data, Date.now())
          if (ev && ev.sessionId != null) {
            session.send('Page.screencastFrameAck', { sessionId: ev.sessionId }).catch(() => { /* ignore */ })
          }
        } catch (_err) { /* 单帧失败不拖垮录制 */ }
      })
      await session.send('Page.startScreencast', { format: 'jpeg', quality })
      state.mode = 'screencast'
      state.session = session
      startKeepalive()
      return
    } catch (err) {
      // 兜底：capturePage 定时采样（需要 electronApp；链路即 hub 适配器截图同款）
      if (!options.electronApp) {
        state.mode = 'failed'
        state.reason = 'CDP screencast 不可用（' + errorMessageOf(err) + '），且未提供 electronApp 无法走 capturePage 兜底'
        warn('--video 降级不录制：' + state.reason)
        return
      }
      try {
        state.mode = 'sampling'
        // 闭包里 TS 不保留外层非空收窄，先固引用（上方已判空）
        const electronApp = options.electronApp
        const shot = async () => {
          const targetUrl = (() => {
            try { return String(options.page.url()) } catch (_err) { return '' }
          })()
          const b64 = await electronApp.evaluate(async ({ BrowserWindow }: { BrowserWindow: { getAllWindows(): ElectronWindowLike[] } }, url: string) => {
            const wins = BrowserWindow.getAllWindows()
            const win = wins.find((w) => {
              try { return w.webContents.getURL() === url } catch (_err) { return false }
            }) || wins[0]
            if (!win) throw new Error('capturePage: 没有可截取的窗口')
            // 离屏 / 被遮挡窗口的合成器会被节流，先 invalidate 排一帧再抓，避免拿到陈旧画面
            try { win.webContents.invalidate() } catch (_err) { /* ignore */ }
            const image = await win.webContents.capturePage()
            return image.toJPEG(quality).toString('base64')
          }, targetUrl)
          pushFrame(Buffer.from(String(b64), 'base64'), Date.now())
        }
        await shot()
        state.timer = setInterval(() => { shot().catch(() => { /* 单次采样失败计入 dropped 链路外 */ }) }, intervalMs)
        startKeepalive()
      } catch (err2) {
        state.mode = 'failed'
        state.reason = 'capturePage 采样兜底也失败: ' + errorMessageOf(err2)
        warn('--video 降级不录制：' + state.reason)
      }
    }
  })()

  let finalized = false
  let finalResult: string | null = null
  const finalize = async (): Promise<string | null> => {
    if (finalized) return finalResult
    finalized = true
    let tmpOut = ''
    const cleanup = () => {
      try { if (state.frameFile && fs.existsSync(state.frameFile)) fs.unlinkSync(state.frameFile) } catch (_err) { /* ignore */ }
      try { if (tmpOut && fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut) } catch (_err) { /* ignore */ }
    }
    try {
      await init
    } catch (_err) { /* init 内部已兜底为 failed */ }
    try {
      if (state.keepalive) { clearInterval(state.keepalive); state.keepalive = null }
      if (state.mode === 'screencast' && state.session) {
        await state.session.send('Page.stopScreencast').catch(() => { /* ignore */ })
        await state.session.detach().catch(() => { /* ignore */ })
        state.session = null
      }
      if (state.mode === 'sampling' && state.timer) {
        clearInterval(state.timer)
        state.timer = null
      }
    } catch (_err) { /* 停流失败不影响拼帧 */ }
    try {
      if (state.ws) {
        const ws = state.ws
        state.ws = null
        await new Promise<void>((resolve) => {
          if (ws.writableEnded || ws.destroyed) { resolve(); return }
          ws.once('error', () => resolve())
          ws.end(() => resolve())
        })
      }
      if (state.mode === 'failed') {
        warn('--video Electron 线录制失败，video 保持 null：' + state.reason)
        cleanup()
        finalResult = null
        return finalResult
      }
      if (state.meta.length < 2) {
        warn('--video 未捕获到足够帧（' + state.meta.length + ' 帧' + (state.dropped ? '，丢帧 ' + state.dropped : '') + '），video 保持 null')
        cleanup()
        finalResult = null
        return finalResult
      }
      const fps = fpsForFrames(state.meta)
      const outFile = path.join(outDir, 'video.webm')
      tmpOut = outFile + '.tmp'
      await stitchFrameFile(state.frameFile, tmpOut, fps)
      fs.renameSync(tmpOut, outFile)
      tmpOut = ''
      cleanup()
      if (state.dropped) warn('--video 录制期间丢帧 ' + state.dropped + ' 帧（背压 / 上限）')
      finalResult = toRelPosix(cwd, outFile)
      return finalResult
    } catch (err) {
      warn('--video Electron 线录制失败，video 保持 null：' + errorMessageOf(err))
      cleanup()
      finalResult = null
      return finalResult
    }
  }

  return { finalize }
}

export { attachElectronVideo, fpsForFrames, stitchFrameFile }
