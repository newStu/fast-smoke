/**
 * smoke-kit 导出编排（测试交接包方案 K2/K3）：
 * 收集步骤库（显式 --steps 或自动发现 scripts/steps/*.steps.json；--url 先跑 probe 物化并入）→
 * 逐库 validateStepLibrary 校验 → 脱敏配置模板 → 渲染 README / NODES → 装配包目录 →
 * 黑名单安检（方案 §4.1：命中真实凭据文件 / 明文 token 即中止）→ 压 zip → manifest。
 *
 * 错误三态：errorKind 'usage'（用法 / 校验 / 安检拦截，exit 1）/ 'env'（目标不可达等，exit 2）。
 * zip 用 src/kit/zip.cts 纯 Node 写入器（零依赖、确定性输出；不调系统 zip）。
 */

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { parseEnvProfile } from '../lib/envConfig.cjs'
import { discoverStepLibraries, validateStepLibrary, mergeStepLibraries } from '../lib/stepLibrary.cjs'
import { SAFE_FILE_NAME_RE } from '../lib/patterns.cjs'
import { runProbe } from '../probe/runProbe.cjs'
import { sanitizeEnvProfile, sanitizeKitFlow, sanitizeKitLibrary, renderEnvExampleJson, renderEnvExampleDotenv, type KitEnvVar } from './sanitizeEnv.cjs'
import { renderNodesMd } from './renderNodesMd.cjs'
import { renderReadme } from './renderReadme.cjs'
import { securityScan, walkEntries, fingerprint, publishKit } from './handoffSafety.cjs'

const FAST_SMOKE_VERSION: string = (() => {
  try {
    // dist/src/kit/buildKit.cjs：up3 = 发布包根；src/kit/buildKit.cts：up2 = 仓库根。两布局各查一次。
    for (const candidate of [
      path.resolve(__dirname, '..', '..', '..'),
      path.resolve(__dirname, '..', '..'),
    ]) {
      const pkgPath = path.join(candidate, 'package.json')
      if (fs.existsSync(pkgPath)) {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
        if (pkg && typeof pkg.version === 'string') return pkg.version
      }
    }
  } catch (_err) { /* 读不到按 unknown */ }
  return 'unknown'
})()

export interface BuildKitOptions {
  cwd: string
  /** 输出根目录（缺省 <cwd>/smoke-out/kit） */
  outDir?: string
  /** 包基名（缺省 <pkg.name>-smoke-kit-<YYYYMMDD>；过 SAFE_FILE_NAME_RE） */
  name?: string
  /** 显式步骤库文件（相对 cwd 或绝对；给了就不再自动发现） */
  steps?: string[]
  /** 显式示例 flow（相对 cwd 或绝对；给了就不再自动挑选） */
  flows?: string[]
  /** 脱敏模板来源（缺省 <cwd>/smoke-env.json；只取字段结构，绝不拷贝真实值） */
  envProfilePath?: string
  /** 现场探测 URL（可多条；probe 物化节点库并入导出包） */
  urls?: string[]
  /** 透传给 probe：跳过可达性预检 */
  skipPreflight?: boolean
  /** 只出目录不打 zip */
  noZip?: boolean
  /** 测试注入：替换 runProbe 实现 */
  runProbeFn?: typeof runProbe
}

export interface BuildKitResult {
  ok: boolean
  /** 'usage' = 用法 / 校验 / 安检拦截（exit 1）；'env' = 环境（probe 不可达，exit 2） */
  errorKind?: 'usage' | 'env'
  message?: string
  /** 装配好的包目录（--no-zip 时交付物） */
  dir?: string
  zipPath?: string
  manifest?: Record<string, any>
  nodeCount?: number
  /** 待测试自行填写的变量名清单 */
  pendingVars?: string[]
  /** 黑名单命中清单（安检拦截时给） */
  blocked?: string[]
}

function isPlainObject(value: unknown): value is Record<string, any> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function toPosix(p: string): string {
  return p.split(path.sep).join('/')
}

/** 校验错误 → 人读清单（最多 8 条，防刷屏） */
function formatErrors(errors: any[]): string {
  return (errors || []).slice(0, 8).map((e) => '- ' + (e.path ? e.path + ': ' : '') + e.message).join('\n')
}

function fail(errorKind: 'usage' | 'env', message: string, extra: Record<string, any> = {}): BuildKitResult {
  return { ok: false, errorKind, message, ...extra }
}

function localDateStamp(now: Date): string {
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return '' + y + m + d
}

/** 读 package.json 拿项目名（缺省 project） */
function projectSlug(cwd: string): string {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8'))
    if (typeof pkg.name === 'string' && SAFE_FILE_NAME_RE.test(pkg.name)) return pkg.name
  } catch (_err) { /* 无 package.json 用缺省 */ }
  return 'project'
}

interface LoadedLib {
  /** 包内路径 scripts/steps/<file>.steps.json */
  rel: string
  lib: any
  source: string
  probe: boolean
}

/** 读 + 校验一个步骤库文件；非法返回错误（不静默跳过） */
function loadAndValidateLib(abs: string, relInKit: string): { ok: true; lib: any } | { ok: false; errors: any[] } {
  let lib: any
  try {
    lib = JSON.parse(fs.readFileSync(abs, 'utf8'))
  } catch (err: any) {
    return { ok: false, errors: [{ path: relInKit, message: '读取步骤库失败（请检查文件和 JSON 语法）' }] }
  }
  const checked = validateStepLibrary(lib, relInKit)
  return checked.ok ? { ok: true, lib } : { ok: false, errors: checked.errors }
}

/** --url 现场探测：跑 runProbe，成功返回物化节点库路径（probe 产物落 <outRoot>/probe/，不进包） */
async function probeToLibFile(options: BuildKitOptions, url: string, probeOutRoot: string): Promise<{ ok: true; stepsPath: string } | { ok: false; errorKind: 'usage' | 'env'; message: string }> {
  const runFn = options.runProbeFn || runProbe
  const result = await runFn({ url, cwd: options.cwd, outDir: probeOutRoot, skipPreflight: !!options.skipPreflight })
  if (!result.ok) {
    return { ok: false, errorKind: result.errorKind === 'usage' ? 'usage' : 'env', message: 'probe 探测失败 (' + url + '): ' + (result.message || '未知错误') }
  }
  if (!result.stepsPath || !fs.existsSync(result.stepsPath)) {
    return { ok: false, errorKind: 'usage', message: 'probe 探测成功但未产出节点库（' + url + '）' }
  }
  return { ok: true, stepsPath: result.stepsPath }
}

/** Reject malformed examples or use entries no longer available in the selected libraries. */
function exampleProblem(flow: unknown, steps: Record<string, { requires?: string[] }>): string | undefined {
  if (!isPlainObject(flow) || flow.kind !== 'smoke-flow' || flow.version !== 1 || !Array.isArray(flow.steps) || !flow.steps.length) {
    return '示例 flow 结构无效'
  }
  const used = new Set<string>()
  for (const entry of [...(Array.isArray(flow.setup) ? flow.setup : []), ...flow.steps]) {
    if (!isPlainObject(entry) || typeof entry.use !== 'string') continue
    const def = Object.prototype.hasOwnProperty.call(steps, entry.use) ? steps[entry.use] : undefined
    if (!def || (def.requires || []).some((req) => !used.has(req))) return '示例 flow 缺失步骤库节点或前置依赖: ' + entry.use
    used.add(entry.use)
  }
  return undefined
}

/** 自动挑可用示例：优先含 use 的，再按步骤数排序；所选库不含节点的候选不进入包。 */
function pickExampleFlows(cwd: string, max: number, definitions: Record<string, { requires?: string[] }>): string[] {
  const dir = path.join(cwd, 'scripts', 'flows')
  let names: string[] = []
  try {
    names = fs.readdirSync(dir).filter((n) => n.endsWith('.json') && !n.endsWith('.feature.json'))
  } catch (_err) {
    return []
  }
  const ranked: Array<{ rel: string; score: number }> = []
  for (const name of names) {
    try {
      const flow = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'))
      if (exampleProblem(flow, definitions)) continue
      const steps: any[] = Array.isArray(flow.steps) ? flow.steps : []
      const usesSteps = steps.some((s) => isPlainObject(s) && typeof s.use === 'string')
      ranked.push({ rel: 'scripts/flows/' + name, score: (usesSteps ? 0 : 1000) + steps.length })
    } catch (_err) { /* 读不了的 flow 不进示例 */ }
  }
  ranked.sort((a, b) => a.score - b.score || a.rel.localeCompare(b.rel))
  return ranked.slice(0, max).map((r) => r.rel)
}

/** 无 flow 可挑时生成最小骨架：能演示 use 就演示 use，否则最简可跑访问流 */
function skeletonFlow(cwd: string, libs: LoadedLib[]): { rel: string; content: any } {
  let demoNode: string | null = null
  for (const input of libs) {
    for (const name of Object.keys(input.lib.steps || {})) {
      const def = input.lib.steps[name]
      const declared = isPlainObject(def.params) ? def.params : {}
      const allHaveDefaults = Object.keys(declared).every((key) => declared[key] !== null && declared[key] !== undefined)
      if (allHaveDefaults && !(Array.isArray(def.requires) && def.requires.length)) { demoNode = name; break }
    }
    if (demoNode) break
  }
  if (demoNode) {
    return {
      rel: 'scripts/flows/example.json',
      content: {
        kind: 'smoke-flow',
        version: 1,
        name: 'example',
        description: 'smoke-kit 示例：演示 use 节点组合（照抄本结构写自己的用例；节点说明见 NODES.md）',
        expected: '节点执行通过且页面可达',
        expectedChecks: [{ op: 'request', urlPattern: '**', status: 200, atLeast: 1 }],
        steps: [{ use: demoNode }],
      },
    }
  }
  return {
    rel: 'scripts/flows/example.json',
    content: {
      kind: 'smoke-flow',
      version: 1,
      name: 'example',
      description: 'smoke-kit 示例：最简访问流（用 NODES.md 里的节点替换 steps 写真实用例）',
      expected: '页面可访问且返回 200',
      expectedChecks: [{ op: 'request', urlPattern: '**', status: 200, atLeast: 1 }],
      steps: [{ op: 'goto', path: '/' }, { op: 'wait', state: 'load' }],
    },
  }
}

const KIT_GITIGNORE = [
  '# smoke-kit：本地真实凭据与产物不入库',
  '.env',
  '.env.*',
  '!.env.example',
  'smoke-env.local.json',
  'smoke-out/',
  '*storageState*',
  'node_modules/',
  '',
].join('\n')

function kitPackageJson(name: string, fastSmokeVersion: string): Record<string, any> {
  return {
    name,
    version: '0.0.0',
    private: true,
    description: 'smoke-kit 冒烟测试交接包（结构说明见 README.md）',
    scripts: {
      smoke: 'smoke-run',
      'dry-run': 'smoke-run --dry-run',
      report: 'smoke-run --report',
      probe: 'smoke-probe',
      'list-steps': 'smoke-run --list-steps',
    },
    dependencies: {
      'fast-smoke': fastSmokeVersion,
    },
  }
}

/**
 * 导出主入口。成功返回 { ok:true, dir, zipPath?, manifest, nodeCount, pendingVars }。
 */
async function buildKit(options: BuildKitOptions): Promise<BuildKitResult> {
  const cwd = options.cwd
  const outRoot = path.resolve(cwd, options.outDir || path.join('smoke-out', 'kit'))
  const name = options.name || (projectSlug(cwd) + '-smoke-kit-' + localDateStamp(new Date()))
  if (!SAFE_FILE_NAME_RE.test(name) || /\.$/.test(name) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) return fail('usage', '--name 只允许字母 / 数字 / . _ -（作目录与 zip 文件名）: ' + name)

  // 1. 收集步骤库：显式 --steps 优先，否则自动发现 scripts/steps/；--url 先跑 probe 并入
  const loaded: LoadedLib[] = []
  const usedRel = new Map<string, string>()
  const registerLib = (abs: string, probe: boolean): BuildKitResult | undefined => {
    const base = path.basename(abs)
    if (!base.endsWith('.steps.json')) return fail('usage', '步骤库文件必须以 .steps.json 结尾')
    const rel = 'scripts/steps/' + base
    const key = rel.toLowerCase()
    const source = path.resolve(abs)
    const previous = usedRel.get(key)
    if (previous !== undefined) {
      if (!probe && previous === source && loaded.some((l) => l.source === source && !l.probe)) return undefined
      return fail('usage', '步骤库输出文件名冲突: ' + rel + '（请重命名后导出）')
    }
    const checked = loadAndValidateLib(abs, rel)
    if (!checked.ok) return fail('usage', '步骤库校验失败（' + rel + '）：\n' + formatErrors(checked.errors))
    usedRel.set(key, source)
    loaded.push({ rel, lib: checked.lib, probe, source })
    return undefined
  }
  if (options.urls?.length) {
    const probeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-kit-probe-'))
    try {
      for (const [i, url] of options.urls.entries()) {
        const probed = await probeToLibFile(options, url, path.join(probeRoot, String(i)))
        if (!probed.ok) return fail(probed.errorKind, probed.message)
        const failure = registerLib(probed.stepsPath, true)
        if (failure) return failure
      }
    } finally { fs.rmSync(probeRoot, { recursive: true, force: true }) }
  }

  const stepFiles = options.steps && options.steps.length ? options.steps : discoverStepLibraries(cwd)
  for (const file of stepFiles) {
    const abs = path.isAbsolute(file) ? file : path.resolve(cwd, file)
    if (!fs.existsSync(abs)) return fail('usage', '步骤库不存在: ' + file)
    const failure = registerLib(abs, false)
    if (failure) return failure
  }
  const merged = mergeStepLibraries(loaded.map((entry) => ({ path: entry.rel, lib: entry.lib })))
  if (!merged.ok) return fail('usage', '步骤库合并校验失败：\n' + formatErrors(merged.errors))

  // 2. 示例 flow：显式 --flow 优先，否则自动挑 1–2 条；都没有生成骨架
  const flows: Array<{ rel: string; content: any }> = []
  const seenFlows = new Map<string, string>()
  const flowFiles = options.flows && options.flows.length ? options.flows : pickExampleFlows(cwd, 2, merged.library?.steps || {})
  for (const file of flowFiles) {
    const abs = path.isAbsolute(file) ? file : path.resolve(cwd, file)
    if (!fs.existsSync(abs)) return fail('usage', '示例 flow 不存在: ' + file)
    try {
      const base = path.basename(abs)
      if (!base.endsWith('.json') || base.endsWith('.feature.json')) return fail('usage', '示例必须为 flow JSON 文件: ' + base)
      const rel = 'scripts/flows/' + base
      const known = seenFlows.get(rel.toLowerCase())
      if (known === path.resolve(abs)) continue
      if (known !== undefined) return fail('usage', '示例 flow 输出文件名冲突: ' + rel)
      const content: unknown = JSON.parse(fs.readFileSync(abs, 'utf8'))
      const problem = exampleProblem(content, merged.library?.steps || {})
      if (problem || !isPlainObject(content)) return fail('usage', (problem || '示例 flow 结构无效') + ': ' + rel)
      // 收件人用自己的环境配置，不把源项目的地址（包括 query/token）带出。
      delete content.baseUrl
      seenFlows.set(rel.toLowerCase(), path.resolve(abs))
      flows.push({ rel, content })
    } catch (err: any) {
      return fail('usage', '读取示例 flow 失败（请检查文件和 JSON 语法）: ' + path.basename(file))
    }
  }
  // 3. 脱敏配置模板：--env 指定来源，缺省 <cwd>/smoke-env.json；没有源文件用最小模板
  let sourceProfile: any = null
  const envPath = options.envProfilePath || 'smoke-env.json'
  const envAbs = path.isAbsolute(envPath) ? envPath : path.resolve(cwd, envPath)
  if (options.envProfilePath && !fs.existsSync(envAbs)) return fail('usage', '明确指定的环境配置模板不存在')
  if (fs.existsSync(envAbs)) {
    try {
      const parsedProfile = parseEnvProfile(JSON.parse(fs.readFileSync(envAbs, 'utf8')))
      if (!parsedProfile.ok) return fail('usage', '环境配置模板格式无效，请检查字段与类型')
      sourceProfile = parsedProfile.profile
    } catch (err: any) {
      return fail('usage', '读取环境配置模板来源失败（请检查 JSON 语法）')
    }
  }
  const sanitized = sanitizeEnvProfile(sourceProfile)
  for (const input of loaded) sanitizeKitLibrary(input.lib, sanitized)
  if (!flows.length) flows.push(skeletonFlow(cwd, loaded))

  // 示例 flow 脱敏：use 条目里的敏感参数（测试密码等）移除，改走 SMOKE_PARAM_* 待填变量
  const stepsByName: Record<string, unknown> = Object.create(null)
  for (const input of loaded) {
    Object.assign(stepsByName, input.lib.steps || {})
  }
  for (const flow of flows) sanitizeKitFlow(flow.content, stepsByName, sanitized)
  const pendingVars: string[] = sanitized.envVars.map((v: KitEnvVar) => v.name)

  // 4. 装配包目录
  const outputDir = path.join(outRoot, name)
  fs.mkdirSync(outRoot, { recursive: true })
  const dir = fs.mkdtempSync(path.join(outRoot, '.' + name + '.stage-'))
  try {
    for (const input of loaded) {
      fs.mkdirSync(path.join(dir, path.dirname(input.rel)), { recursive: true })
      fs.writeFileSync(path.join(dir, input.rel), JSON.stringify(input.lib, null, 2) + '\n')
    }
    for (const flow of flows) {
      fs.mkdirSync(path.join(dir, path.dirname(flow.rel)), { recursive: true })
      fs.writeFileSync(path.join(dir, flow.rel), JSON.stringify(flow.content, null, 2) + '\n')
    }
    fs.writeFileSync(path.join(dir, 'README.md'), renderReadme({
      name,
      date: localDateStamp(new Date()).replace(/(\d{4})(\d{2})(\d{2})/, '$1-$2-$3'),
      fastSmokeVersion: FAST_SMOKE_VERSION,
      stepLibraries: loaded.map((l) => l.rel),
      nodeCount: loaded.reduce((sum, l) => sum + Object.keys(l.lib.steps || {}).length, 0),
      hasProbeNodes: loaded.some((l) => l.probe),
      flows: flows.map((f) => f.rel),
      envVars: sanitized.envVars,
    }))
    fs.writeFileSync(path.join(dir, 'NODES.md'), renderNodesMd(loaded.map((l) => ({ path: l.rel, lib: l.lib }))))
    fs.writeFileSync(path.join(dir, 'smoke-env.example.json'), renderEnvExampleJson(sanitized))
    fs.writeFileSync(path.join(dir, '.env.example'), renderEnvExampleDotenv(sanitized))
    fs.writeFileSync(path.join(dir, '.gitignore'), KIT_GITIGNORE)
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(kitPackageJson(name, FAST_SMOKE_VERSION), null, 2) + '\n')

    const nodeCount = loaded.reduce((sum, l) => sum + Object.keys(l.lib.steps || {}).length, 0)
    const manifest = {
      kind: 'smoke-kit',
      version: 1,
      name,
      generator: 'smoke-kit',
      fastSmokeVersion: FAST_SMOKE_VERSION,
      exportedAt: new Date().toISOString(),
      nodeCount,
      hasProbeNodes: loaded.some((l) => l.probe),
      stepLibraries: loaded.map((l) => ({ path: l.rel, nodes: Object.keys(l.lib.steps || {}).length, source: l.probe ? 'probe' : 'project' })),
      flows: flows.map((f) => f.rel),
      pendingVars,
      fileHashes: fingerprint(walkEntries(dir)),
    }
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')

    // 5. 黑名单安检：命中即中止、不留脏包
    const blocked = securityScan(dir)
    if (blocked.length) {
      return fail('usage', '安检拦截：待打包内容命中黑名单，不产出脏包。命中清单：\n- ' + blocked.join('\n- '), { blocked })
    }

    const zipPath = publishKit(outRoot, name, dir, !!options.noZip)
    return { ok: true, dir: outputDir, zipPath, manifest, nodeCount, pendingVars }
  } catch (err) {
    return fail('usage', '交接包未导出: ' + (err instanceof Error ? err.message : String(err)))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

export { buildKit, FAST_SMOKE_VERSION, securityScan, KIT_GITIGNORE, kitPackageJson }
