/**
 * 定位 Playwright 录制视频（`--video`）所需的 ffmpeg。2026-12-21 BC3 迁 TS（行为零变化）。
 *
 * Playwright 只认自己 browsers.json 里钉的 ffmpeg revision（如 1013），目录是
 * `<browsers 根>/ffmpeg-<revision>/<平台可执行文件>`；旧版本留下的 ffmpeg-1011 等目录
 * 不会被使用。之前 `test/cli.test.cjs` 只看「ms-playwright 下有没有 ffmpeg-* 目录 + .exe」，
 * 存在旧 revision 时会误判为可用（真跑录制却失败降级），检测不准。
 * 本模块按 Playwright 的规则（browsers.json revision + PLAYWRIGHT_BROWSERS_PATH / 平台默认目录）
 * 算出它实际要找的可执行文件并检查存在性，供测试跳过判据与适配器降级提示共用。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** 平台/架构 → ffmpeg 可执行文件名（对齐 Playwright registry 内置表）。 */
function ffmpegExeName(platform: string, arch: string): string {
  if (platform === 'win32') return arch === 'x64' ? 'ffmpeg-win64.exe' : ''
  if (platform === 'linux') return arch === 'x64' || arch === 'arm64' ? 'ffmpeg-linux' : ''
  if (platform === 'darwin') return arch === 'x64' || arch === 'arm64' ? 'ffmpeg-mac' : ''
  return ''
}

interface BrowsersRootOptions {
  env?: Record<string, string | undefined>
  platform: string
  packageDir: string
}

/** Playwright browsers 根目录（与 registry 同规则）。 */
function browsersRoot({ env, platform, packageDir }: BrowsersRootOptions): string {
  const custom = String((env && env.PLAYWRIGHT_BROWSERS_PATH) || '').trim()
  if (custom) {
    if (custom === '0') return path.join(packageDir, '.local-browsers')
    return path.resolve(custom)
  }
  if (platform === 'win32') {
    const base = (env && env.LOCALAPPDATA) || path.join(os.homedir(), 'AppData', 'Local')
    return path.join(base, 'ms-playwright')
  }
  if (platform === 'darwin') return path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright')
  const cacheBase = (env && env.XDG_CACHE_HOME) || path.join(os.homedir(), '.cache')
  return path.join(cacheBase, 'ms-playwright')
}

/** 读 playwright-core 的 browsers.json，取 ffmpeg revision。 */
function ffmpegRevision(packageDir: string): string {
  try {
    const raw = fs.readFileSync(path.join(packageDir, 'browsers.json'), 'utf8')
    const data = JSON.parse(raw)
    const entry = (data.browsers || []).find((item: any) => item && item.name === 'ffmpeg')
    return entry && entry.revision ? String(entry.revision) : ''
  } catch (_err) {
    return ''
  }
}

export interface FfmpegResolveOptions {
  env?: Record<string, string | undefined>
  platform?: string
  arch?: string
  packageDir?: string
  exists?: (file: string) => boolean
}

export interface FfmpegResolution {
  ok: boolean
  path: string
  expected: string
  revision: string
  dir: string
  hint: string
}

/**
 * 检查 Playwright 录制所需的 ffmpeg 是否就位。
 * options（主要给测试注入）：{ env, platform, arch, packageDir, exists }。
 * 返回 { ok, path, expected, revision, dir, hint }；ok:false 时 hint 可直接打给用户/测试跳过说明。
 */
function resolvePlaywrightFfmpeg(options: FfmpegResolveOptions = {}): FfmpegResolution {
  const env = options.env || process.env
  const platform = options.platform || process.platform
  const arch = options.arch || process.arch
  const exists = options.exists || ((file: string) => {
    try { return fs.statSync(file).isFile() } catch (_err) { return false }
  })
  let packageDir = options.packageDir || ''
  if (!packageDir) {
    try { packageDir = path.dirname(require.resolve('playwright-core/package.json')) } catch (_err) { packageDir = '' }
  }
  const installHint = '安装：在 playwright-core 所在项目根执行 node node_modules/playwright-core/cli.js install ffmpeg'
  const revision = packageDir ? ffmpegRevision(packageDir) : ''
  const exeName = ffmpegExeName(platform, arch)
  const dir = packageDir ? browsersRoot({ env, platform, packageDir }) : ''
  const expected = revision && exeName && dir ? path.join(dir, 'ffmpeg-' + revision, exeName) : ''
  const ok = !!expected && exists(expected)
  const missingWhat = revision ? 'ffmpeg-' + revision : 'ffmpeg（未读到 browsers.json revision）'
  return {
    ok,
    path: ok ? expected : '',
    expected,
    revision,
    dir,
    hint: ok ? '' : '未找到 Playwright 录制用 ' + missingWhat + (expected ? '（期望 ' + expected + '）' : '') + '；' + installHint,
  }
}

export { ffmpegExeName, browsersRoot, ffmpegRevision, resolvePlaywrightFfmpeg }
