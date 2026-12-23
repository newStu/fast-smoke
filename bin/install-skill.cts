#!/usr/bin/env node
/**
 * smoke-flow skill 安装器（随 npm 包分发，2026-12-21；2026-12-22 加多客户端目标检测）。
 *   smoke-skill [--root <dir>] [--force] [--target <claude|agents|cursor|copilot|gemini|all|auto>] [--skills-dir <dir>] [--print]
 *   postinstall 自动调用：node bin/install-skill.cjs --postinstall
 *
 * 落点检测（缺省 auto，按项目根已有足迹）：
 *   .claude/                       → .claude/skills/smoke-flow/SKILL.md（复制完整 skill，Claude Code 自动加载）
 *   AGENTS.md                      → AGENTS.md 内 marker 指针区块（Codex CLI / OpenCode / 通用客户端）
 *   .cursor/                       → .cursor/rules/smoke-flow.mdc（Cursor rule，带 frontmatter 的指针）
 *   .github/copilot-instructions.md → 同文件 marker 指针区块（GitHub Copilot）
 *   GEMINI.md                      → 同文件 marker 指针区块（Gemini CLI）
 *   都未检测到                    → 默认装到 Claude Code（.claude/skills/smoke-flow/SKILL.md），保持旧行为
 *   --skills-dir <dir>（可多次）   → 复制完整 skill 到 <dir>/smoke-flow/SKILL.md（其它客户端自定义目录）
 *
 * 指针统一指向 node_modules/fast-smoke/skills/smoke-flow/SKILL.md（随包已存在，不把全文塞进上下文）；
 * marker 区块幂等更新不覆盖用户已有内容。完整 skill 文件已存在默认跳过（--force 覆盖）。
 * --print 只打印包内 SKILL.md 绝对路径（给任意 agent / 人手动引用）。
 */

import fs from 'node:fs'
import path from 'node:path'

const SKILL_REL = path.join('.claude', 'skills', 'smoke-flow', 'SKILL.md')
const SKILL_NAME = 'smoke-flow'
const TARGETS = ['claude', 'agents', 'cursor', 'copilot', 'gemini'] as const
type TargetName = typeof TARGETS[number]

/** 指针区块 marker：幂等更新用（同一块重复安装只替换不追加）。 */
const MARKER_START = '<!-- fast-smoke:smoke-flow:start -->'
const MARKER_END = '<!-- fast-smoke:smoke-flow:end -->'
const POINTER_BLOCK = [
  MARKER_START,
  '## UI 冒烟（fast-smoke）',
  '',
  '写 / 跑 UI 冒烟 flow、步骤库或查看报告前，先读完整规范 `node_modules/fast-smoke/skills/smoke-flow/SKILL.md`（flow JSON ops、步骤库、网络断言、场景类型、live 诊断、验收与交付选项）。该路径不存在时用 `npx smoke-skill --print` 查询。',
  MARKER_END,
].join('\n')

/** 各客户端的指针落点（相对项目根，POSIX 写法）。claude 是完整 skill 复制，不在此表。 */
const POINTER_TARGETS: Record<string, string> = {
  agents: 'AGENTS.md',
  cursor: '.cursor/rules/smoke-flow.mdc',
  copilot: '.github/copilot-instructions.md',
  gemini: 'GEMINI.md',
}

// 包自身判定用 package.json 的 name 单源，改名时不用再改这里；
// 兼容 bin/（源码仓）与 dist/bin/（安装后）两种运行位置——dist 下没有 package.json
const PKG_NAME: string = (() => {
  try {
    return require('../package.json').name
  } catch (_err) {
    return require('../../package.json').name
  }
})()

function skillSource(): string {
  // B 档构建链：本文件可能从 dist/bin/ 运行（安装后），也可能从 bin/ 运行（源码仓）——skills/ 恒在包根
  const root = fs.existsSync(path.join(__dirname, '..', 'skills'))
    ? path.join(__dirname, '..')
    : path.join(__dirname, '..', '..')
  return path.join(root, 'skills', 'smoke-flow', 'SKILL.md')
}

interface SkillArgs {
  root: string | null
  force: boolean
  postinstall: boolean
  help: boolean
  print: boolean
  target: string | null
  skillsDirs: string[]
  error: string | null
}

function parseArgs(argv: string[]): SkillArgs {
  const parsed: SkillArgs = {
    root: null, force: false, postinstall: false, help: false, print: false,
    target: null, skillsDirs: [], error: null,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--help' || arg === '-h') { parsed.help = true; continue }
    if (arg === '--force') { parsed.force = true; continue }
    if (arg === '--postinstall') { parsed.postinstall = true; continue }
    if (arg === '--print') { parsed.print = true; continue }
    if (arg === '--root' || arg.startsWith('--root=')) {
      parsed.root = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : argv[++i]
      if (!parsed.root) parsed.error = '--root 需要一个目录'
      continue
    }
    if (arg === '--target' || arg.startsWith('--target=')) {
      const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : argv[++i]
      if (!value) { parsed.error = '--target 需要一个目标名（' + TARGETS.join(' / ') + ' / all / auto）'; continue }
      parsed.target = parsed.target ? parsed.target + ',' + value : value
      continue
    }
    if (arg === '--skills-dir' || arg.startsWith('--skills-dir=')) {
      const value = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : argv[++i]
      if (!value) { parsed.error = '--skills-dir 需要一个目录'; continue }
      parsed.skillsDirs.push(value)
      continue
    }
    parsed.error = '未知参数: ' + arg
  }
  if (!parsed.error && parsed.target) {
    const check = parseTargetList(parsed.target)
    if (!check.ok) parsed.error = check.errors.join('; ')
  }
  return parsed
}

/** 按项目根已有足迹检测应安装的客户端目标（只认已存在的目录 / 文件，不猜）。 */
function detectTargets(root: string): TargetName[] {
  const found: TargetName[] = []
  const exists = (rel: string): boolean => fs.existsSync(path.join(root, rel))
  if (exists('.claude')) found.push('claude')
  if (exists(POINTER_TARGETS.agents)) found.push('agents')
  if (exists('.cursor')) found.push('cursor')
  if (exists(POINTER_TARGETS.copilot)) found.push('copilot')
  if (exists(POINTER_TARGETS.gemini)) found.push('gemini')
  return found
}

/** 解析目标名列表（--target 的值）；`all` 展开全部，未知名字报错。 */
function parseTargetList(raw: string | null | undefined): { ok: boolean; targets: TargetName[]; errors: string[] } {
  const errors: string[] = []
  const names: string[] = []
  for (const part of String(raw || '').split(',')) {
    const name = part.trim().toLowerCase()
    if (name) names.push(name)
  }
  const all = names.includes('all')
  const auto = names.includes('auto')
  if (all && auto) errors.push('--target all 与 auto 不能同时使用')
  let expanded: string[] = []
  if (all) expanded = [...TARGETS]
  else if (auto || names.length === 0) expanded = []
  else expanded = names
  for (const name of expanded) {
    if (!(TARGETS as readonly string[]).includes(name)) errors.push('未知的安装目标: ' + name + '（支持 ' + TARGETS.join(' / ') + ' / all / auto）')
  }
  return { ok: errors.length === 0, targets: expanded as TargetName[], errors }
}

/** 把 marker 区块插入 / 替换进已有文本（幂等；保留用户已有内容）。 */
function upsertMarkerBlock(existing: string, block: string = POINTER_BLOCK): string {
  const text = String(existing == null ? '' : existing)
  const start = text.indexOf(MARKER_START)
  const end = start >= 0 ? text.indexOf(MARKER_END, start) : -1
  if (start >= 0 && end > start) {
    return text.slice(0, start) + block + text.slice(end + MARKER_END.length)
  }
  const trimmed = text.replace(/\s+$/, '')
  return (trimmed ? trimmed + '\n\n' : '') + block + '\n'
}

/** Cursor rule 文件内容（frontmatter + 指针区块）。 */
function cursorRuleContent(): string {
  return [
    '---',
    'description: UI 冒烟（fast-smoke）——写 / 跑 smoke flow、步骤库或查看报告前先读 skill 规范',
    'alwaysApply: false',
    '---',
    '',
    POINTER_BLOCK,
    '',
  ].join('\n')
}

interface InstallResult {
  target: string
  kind: 'skill' | 'pointer' | 'rule'
  path: string
  rel: string
  status: 'installed' | 'updated' | 'unchanged' | 'skipped'
  message?: string
}

interface InstallSummary {
  ok: boolean
  installed: boolean
  skipped: boolean
  path: string
  results: InstallResult[]
  detected: TargetName[]
  targets: TargetName[]
  error?: string
}

interface InstallOptions {
  force?: boolean
  /** 显式目标列表（claude/agents/cursor/copilot/gemini）；缺省 null = auto 检测；['all'] 走 all */
  targets?: string[] | null
  /** 自定义完整 skill 复制目录（相对 root，如 .cursor/skills） */
  skillsDirs?: string[]
}

function relPosix(root: string, abs: string): string {
  return path.relative(root, abs).split(path.sep).join('/')
}

function installSkill(root: string | null | undefined, options: InstallOptions = {}): InstallSummary {
  const targetRoot = path.resolve(root || process.cwd())
  const src = skillSource()
  const detected = detectTargets(targetRoot)
  const requested = options.targets && options.targets.length ? parseTargetList(options.targets.join(',')) : { ok: true, targets: [] as TargetName[], errors: [] as string[] }
  if (!requested.ok) {
    return { ok: false, installed: false, skipped: false, path: path.join(targetRoot, SKILL_REL), results: [], detected, targets: [], error: requested.errors.join('; ') }
  }
  let targets: TargetName[] = requested.targets
  if (!targets.length) targets = detected.length ? detected : ['claude']
  const skillsDirs = (options.skillsDirs || []).map((dir) => String(dir || '').trim()).filter(Boolean)

  if (!fs.existsSync(src)) {
    return { ok: false, installed: false, skipped: true, path: path.join(targetRoot, SKILL_REL), results: [], detected, targets, error: '包内缺少 skills/smoke-flow/SKILL.md' }
  }
  const skillText = fs.readFileSync(src, 'utf8')
  const results: InstallResult[] = []
  const force = options.force === true

  const copyFullSkill = (dstDirAbs: string, targetName: string): void => {
    const dst = path.join(dstDirAbs, SKILL_NAME, 'SKILL.md')
    const rel = relPosix(targetRoot, dst)
    const refSrcDir = path.join(path.dirname(src), 'references')
    const refEntries = fs.existsSync(refSrcDir) ? fs.readdirSync(refSrcDir).filter((f) => f.toLowerCase().endsWith('.md')) : []
    if (fs.existsSync(dst) && !force && refEntries.every((f) => fs.existsSync(path.join(dstDirAbs, SKILL_NAME, 'references', f)))) {
      results.push({ target: targetName, kind: 'skill', path: dst, rel, status: 'skipped' })
      return
    }
    fs.mkdirSync(path.join(dstDirAbs, SKILL_NAME, 'references'), { recursive: true })
    fs.writeFileSync(dst, skillText, 'utf8')
    // SKILL.md 已拆 references/ 按需加载（渐进式披露），装包要把参考文件一起带上
    for (const f of refEntries) {
      fs.copyFileSync(path.join(refSrcDir, f), path.join(dstDirAbs, SKILL_NAME, 'references', f))
    }
    results.push({ target: targetName, kind: 'skill', path: dst, rel, status: 'installed' })
  }

  if (targets.includes('claude')) copyFullSkill(path.join(targetRoot, '.claude', 'skills'), 'claude')
  for (const dir of skillsDirs) copyFullSkill(path.resolve(targetRoot, dir), 'skills-dir')

  const installPointerFile = (targetName: TargetName, rel: string): void => {
    const abs = path.join(targetRoot, rel)
    const existed = fs.existsSync(abs)
    const existing = existed ? fs.readFileSync(abs, 'utf8') : ''
    const next = upsertMarkerBlock(existing, POINTER_BLOCK)
    if (existed && next === existing) {
      results.push({ target: targetName, kind: 'pointer', path: abs, rel, status: 'unchanged' })
      return
    }
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, next, 'utf8')
    results.push({ target: targetName, kind: 'pointer', path: abs, rel, status: existed ? 'updated' : 'installed' })
  }

  const installCursorRule = (): void => {
    const rel = POINTER_TARGETS.cursor
    const abs = path.join(targetRoot, rel)
    const existed = fs.existsSync(abs)
    if (!existed) {
      fs.mkdirSync(path.dirname(abs), { recursive: true })
      fs.writeFileSync(abs, cursorRuleContent(), 'utf8')
      results.push({ target: 'cursor', kind: 'rule', path: abs, rel, status: 'installed' })
      return
    }
    const existing = fs.readFileSync(abs, 'utf8')
    if (existing.includes(MARKER_START) && existing.includes(MARKER_END)) {
      const next = upsertMarkerBlock(existing, POINTER_BLOCK)
      if (next === existing) {
        results.push({ target: 'cursor', kind: 'rule', path: abs, rel, status: 'unchanged' })
        return
      }
      fs.writeFileSync(abs, next, 'utf8')
      results.push({ target: 'cursor', kind: 'rule', path: abs, rel, status: 'updated' })
      return
    }
    if (!force) {
      results.push({ target: 'cursor', kind: 'rule', path: abs, rel, status: 'skipped', message: '已存在非 fast-smoke 内容，跳过（--force 覆盖）' })
      return
    }
    fs.writeFileSync(abs, cursorRuleContent(), 'utf8')
    results.push({ target: 'cursor', kind: 'rule', path: abs, rel, status: 'updated' })
  }

  for (const targetName of targets) {
    if (targetName === 'claude') continue
    if (targetName === 'cursor') installCursorRule()
    else installPointerFile(targetName, POINTER_TARGETS[targetName])
  }

  const changed = results.some((r) => r.status === 'installed' || r.status === 'updated')
  const skipped = results.length > 0 && results.every((r) => r.status === 'skipped' || r.status === 'unchanged')
  return {
    ok: true,
    installed: changed,
    skipped,
    path: results.length ? results[0].path : path.join(targetRoot, SKILL_REL),
    results,
    detected,
    targets,
  }
}

function isPackageSelf(root: string): boolean {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
    // 包根判定同样兼容 bin/ 与 dist/bin/ 两种运行位置
    const pkgRoot = fs.existsSync(path.join(__dirname, '..', 'skills'))
      ? path.join(__dirname, '..')
      : path.join(__dirname, '..', '..')
    return !!pkg && pkg.name === PKG_NAME && path.resolve(root) === path.resolve(pkgRoot)
  } catch (_err) {
    return false
  }
}

/** postinstall 目标项目根：INIT_CWD 优先；包自身 / 全局安装 / 在 node_modules 内 / 显式关闭时跳过（返回 null）。 */
function postinstallTarget(env: Record<string, string | undefined> = process.env): string | null {
  if (env.SMOKE_RUNNER_NO_SKILL === '1') return null
  if (env.npm_config_global === 'true') return null
  const root = env.INIT_CWD || env.PWD || ''
  if (!root) return null
  const resolved = path.resolve(root)
  if (resolved.split(path.sep).includes('node_modules')) return null
  if (isPackageSelf(resolved)) return null
  return resolved
}

const USAGE = '用法: smoke-skill [--root <dir>] [--force] [--target <名字>] [--skills-dir <dir>] [--print]\n'
  + '  缺省按项目足迹自动检测落点：.claude/ → .claude/skills/smoke-flow/SKILL.md（完整 skill）；\n'
  + '  AGENTS.md / .cursor/ / .github/copilot-instructions.md / GEMINI.md → 对应位置写入指针区块（指向包内 SKILL.md）；\n'
  + '  都未检测到时默认装到 Claude Code（.claude/skills/smoke-flow/SKILL.md）。\n'
  + '  --target <名字>  指定目标：' + TARGETS.join(' / ') + ' / all / auto（可逗号分隔或多次）\n'
  + '  --skills-dir <目录>  复制完整 skill 到 <目录>/smoke-flow/SKILL.md（其它客户端自定义目录，可多次）\n'
  + '  --print          只打印包内 SKILL.md 绝对路径（给任意 agent / 人引用）\n'
  + '  --force          覆盖已存在的完整 skill 文件 / 非 fast-smoke 的 Cursor rule\n'
  + '  postinstall 自动运行；SMOKE_RUNNER_NO_SKILL=1 可关闭自动安装\n'

function describeResult(r: InstallResult): string {
  if (r.kind === 'skill') {
    if (r.status === 'installed') return '已安装 skill → ' + r.rel
    return '已存在，跳过：' + r.rel + '（更新用 --force）'
  }
  const label = r.kind === 'rule' ? 'Cursor rule' : '指针区块'
  if (r.status === 'installed') return '已写入' + label + ' → ' + r.rel
  if (r.status === 'updated') return '已更新' + label + ' → ' + r.rel
  if (r.status === 'unchanged') return '已是最新：' + r.rel
  return '已存在，跳过：' + r.rel + (r.message ? '（' + r.message + '）' : '（更新用 --force）')
}

function main(argv: string[]): number {
  const parsed = parseArgs(argv || [])
  if (parsed.help) { process.stdout.write(USAGE); return 0 }
  if (parsed.error) { process.stderr.write('[smoke-skill] ' + parsed.error + '\n' + USAGE); return 2 }
  if (parsed.print) {
    process.stdout.write(skillSource() + '\n')
    return 0
  }
  let root: string | null = parsed.root ? path.resolve(parsed.root) : process.cwd()
  if (parsed.postinstall) {
    root = postinstallTarget()
    if (!root) return 0
  }
  const explicitTargets = parsed.target ? [parsed.target] : null
  const res = installSkill(root, { force: parsed.force, targets: explicitTargets, skillsDirs: parsed.skillsDirs })
  if (!res.ok) {
    process.stderr.write('[smoke-skill] ' + res.error + '\n')
    return 1
  }
  if (!parsed.postinstall) {
    const how = explicitTargets
      ? '指定目标: ' + res.targets.join(', ')
      : (res.detected.length ? '检测到客户端足迹: ' + res.detected.join(', ') : '未检测到客户端足迹，默认 Claude Code')
    process.stdout.write('[smoke-skill] ' + how + '（项目根 ' + path.resolve(root || '') + '）\n')
  }
  for (const result of res.results) {
    process.stdout.write('[smoke-skill] ' + describeResult(result) + '\n')
  }
  const changedPaths = res.results.filter((r) => r.status === 'installed' || r.status === 'updated').map((r) => r.rel)
  if (changedPaths.length) {
    process.stdout.write('[smoke-skill] 安装完成：' + changedPaths.join('、') + '\n')
  } else if (res.results.length) {
    process.stdout.write('[smoke-skill] 均已就绪，无需写入\n')
  }
  return 0
}

if (require.main === module) process.exitCode = main(process.argv.slice(2))

export {
  SKILL_REL,
  TARGETS,
  POINTER_TARGETS,
  MARKER_START,
  MARKER_END,
  POINTER_BLOCK,
  skillSource,
  parseArgs,
  parseTargetList,
  detectTargets,
  upsertMarkerBlock,
  cursorRuleContent,
  installSkill,
  postinstallTarget,
  describeResult,
  main,
}
export type { SkillArgs, InstallResult, InstallSummary }
