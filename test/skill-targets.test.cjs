'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { createCliHarness } = require('../test-support/cliHarness.cjs')
const {
  SKILL_REL,
  MARKER_START,
  MARKER_END,
  POINTER_BLOCK,
  skillSource,
  parseArgs,
  detectTargets,
  upsertMarkerBlock,
  installSkill,
} = require('../dist/bin/install-skill.cjs')

const SKILL_BIN = path.join(__dirname, '..', 'dist', 'bin', 'install-skill.cjs')
const INIT_BIN = path.join(__dirname, '..', 'dist', 'bin', 'init.cjs')
const runSkill = createCliHarness(SKILL_BIN)

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-skill-target-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function runCli(args, cwd, extraEnv = {}) {
  return runSkill(args, cwd, { env: extraEnv })
}

test('skill 落点检测：按项目现有足迹（.claude / AGENTS.md / .cursor / copilot-instructions / GEMINI.md）', (t) => {
  const dir = tempDir(t)
  assert.deepEqual(detectTargets(dir), [])
  fs.mkdirSync(path.join(dir, '.claude'))
  assert.deepEqual(detectTargets(dir), ['claude'])
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# agents\n')
  fs.mkdirSync(path.join(dir, '.cursor'))
  fs.mkdirSync(path.join(dir, '.github'), { recursive: true })
  fs.writeFileSync(path.join(dir, '.github', 'copilot-instructions.md'), '# copilot\n')
  fs.writeFileSync(path.join(dir, 'GEMINI.md'), '# gemini\n')
  assert.deepEqual(detectTargets(dir), ['claude', 'agents', 'cursor', 'copilot', 'gemini'])
})

test('upsertMarkerBlock：插入 / 替换幂等，保留用户已有内容', () => {
  const first = upsertMarkerBlock('# 用户说明\n\n已有内容\n')
  assert.match(first, /^# 用户说明\n\n已有内容\n\n<!-- fast-smoke:smoke-flow:start -->/)
  assert.equal(first.split(MARKER_START).length, 2)
  // 重复插入同块 → 内容不变
  assert.equal(upsertMarkerBlock(first), first)
  // 块内被改 / 版本更新 → 只替换 marker 区间
  const edited = first.replace(POINTER_BLOCK, MARKER_START + '\n旧指针内容\n' + MARKER_END) + '\n尾部用户内容\n'
  const updated = upsertMarkerBlock(edited)
  assert.equal(updated.includes('旧指针内容'), false)
  assert.equal(updated.includes(POINTER_BLOCK), true)
  assert.equal(updated.includes('# 用户说明'), true)
  assert.equal(updated.includes('尾部用户内容'), true)
  assert.equal(upsertMarkerBlock(''), POINTER_BLOCK + '\n')
})

test('默认（无客户端足迹）：仍装 Claude Code 完整 skill（旧行为不变）', (t) => {
  const dir = tempDir(t)
  const res = installSkill(dir)
  assert.equal(res.ok, true)
  assert.deepEqual(res.detected, [])
  assert.deepEqual(res.targets, ['claude'])
  assert.equal(res.installed, true)
  assert.equal(fs.readFileSync(path.join(dir, SKILL_REL), 'utf8'), fs.readFileSync(skillSource(), 'utf8'))
  assert.equal(fs.existsSync(path.join(dir, 'AGENTS.md')), false)
  assert.equal(fs.existsSync(path.join(dir, '.cursor')), false)
})

test('只有 .cursor/ 的项目：写 Cursor rule 指针，不创建 .claude', (t) => {
  const dir = tempDir(t)
  fs.mkdirSync(path.join(dir, '.cursor'))
  const res = installSkill(dir)
  assert.equal(res.ok, true)
  assert.deepEqual(res.detected, ['cursor'])
  assert.deepEqual(res.results.map((r) => [r.rel, r.status, r.kind]), [['.cursor/rules/smoke-flow.mdc', 'installed', 'rule']])
  assert.equal(fs.existsSync(path.join(dir, '.claude')), false)
  const rule = fs.readFileSync(path.join(dir, '.cursor', 'rules', 'smoke-flow.mdc'), 'utf8')
  assert.match(rule, /^---\ndescription: UI 冒烟（fast-smoke）/)
  assert.match(rule, /alwaysApply: false/)
  assert.ok(rule.includes(MARKER_START) && rule.includes(MARKER_END))
  assert.match(rule, /node_modules\/fast-smoke\/skills\/smoke-flow\/SKILL\.md/)

  // 重跑幂等
  const again = installSkill(dir)
  assert.equal(again.installed, false)
  assert.equal(again.skipped, true)
  assert.equal(again.results[0].status, 'unchanged')

  // 用户在 marker 区块外加了内容 → 只更新/保持区块，不丢用户内容
  fs.writeFileSync(path.join(dir, '.cursor', 'rules', 'smoke-flow.mdc'), rule + '\n# 用户补充\n', 'utf8')
  const userEdited = installSkill(dir)
  assert.equal(userEdited.results[0].status, 'unchanged')
  assert.ok(fs.readFileSync(path.join(dir, '.cursor', 'rules', 'smoke-flow.mdc'), 'utf8').includes('# 用户补充'))

  // 已存在非 fast-smoke 内容的同名 rule：无 --force 跳过，--force 覆盖
  fs.writeFileSync(path.join(dir, '.cursor', 'rules', 'smoke-flow.mdc'), '---\ndescription: custom\n---\n\ncustom rule\n', 'utf8')
  const skipped = installSkill(dir)
  assert.equal(skipped.results[0].status, 'skipped')
  assert.match(skipped.results[0].message, /--force/)
  assert.equal(fs.readFileSync(path.join(dir, '.cursor', 'rules', 'smoke-flow.mdc'), 'utf8').includes('custom rule'), true)
  const forced = installSkill(dir, { force: true })
  assert.equal(forced.results[0].status, 'updated')
  assert.match(fs.readFileSync(path.join(dir, '.cursor', 'rules', 'smoke-flow.mdc'), 'utf8'), /node_modules\/fast-smoke\/skills\/smoke-flow\/SKILL\.md/)
})

test('只有 AGENTS.md / copilot-instructions / GEMINI.md：写入幂等指针区块并保留用户内容', (t) => {
  const dir = tempDir(t)
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# 项目规范\n\n- 已有规则\n', 'utf8')
  fs.mkdirSync(path.join(dir, '.github'), { recursive: true })
  fs.writeFileSync(path.join(dir, '.github', 'copilot-instructions.md'), '# Copilot\n', 'utf8')
  fs.writeFileSync(path.join(dir, 'GEMINI.md'), '# Gemini 说明\n', 'utf8')
  const res = installSkill(dir)
  assert.equal(res.ok, true)
  assert.deepEqual(res.detected, ['agents', 'copilot', 'gemini'])
  // agents 目标除 AGENTS.md 指针外还装 .agents/skills/ 全量真本（场景探测方案 F4 拍板）
  assert.deepEqual(res.results.map((r) => r.rel).sort(), [
    '.agents/skills/smoke-case/SKILL.md',
    '.agents/skills/smoke-flow/SKILL.md',
    '.github/copilot-instructions.md',
    'AGENTS.md',
    'GEMINI.md',
  ])
  assert.equal(fs.existsSync(path.join(dir, '.agents', 'skills', 'smoke-case', 'SKILL.md')), true)
  for (const rel of ['AGENTS.md', '.github/copilot-instructions.md', 'GEMINI.md']) {
    const text = fs.readFileSync(path.join(dir, rel), 'utf8')
    assert.equal(text.split(MARKER_START).length, 2, rel + ' 应只有一个 marker 区块')
    assert.ok(text.includes(POINTER_BLOCK), rel + ' 应含指针区块')
    assert.match(text, /node_modules\/fast-smoke\/skills\/smoke-flow\/SKILL\.md/)
  }
  const agents = fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8')
  assert.match(agents, /^# 项目规范\n\n- 已有规则\n/)
  assert.equal(fs.readFileSync(path.join(dir, '.github', 'copilot-instructions.md'), 'utf8').startsWith('# Copilot\n'), true)
  assert.equal(fs.existsSync(path.join(dir, '.claude')), false)

  // 重跑：skill 副本 skipped、指针 unchanged，不重复追加
  const again = installSkill(dir)
  assert.equal(again.installed, false)
  assert.equal(again.skipped, true)
  assert.deepEqual(again.results.map((r) => r.status), ['skipped', 'skipped', 'unchanged', 'unchanged', 'unchanged'])
  assert.equal(fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8'), agents)
})

test('混用项目（.claude/ + AGENTS.md）：Claude 装完整 skill、AGENTS.md 写指针', (t) => {
  const dir = tempDir(t)
  fs.mkdirSync(path.join(dir, '.claude'))
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# agents\n', 'utf8')
  const res = installSkill(dir)
  assert.deepEqual(res.targets, ['claude', 'agents'])
  assert.deepEqual(res.results.map((r) => [r.target, r.kind, r.status]), [
    ['claude', 'skill', 'installed'],
    ['claude', 'skill', 'installed'],
    ['agents', 'skill', 'installed'],
    ['agents', 'skill', 'installed'],
    ['agents', 'pointer', 'updated'],
  ])
  assert.equal(fs.readFileSync(path.join(dir, SKILL_REL), 'utf8'), fs.readFileSync(skillSource(), 'utf8'))
  assert.ok(fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8').includes(POINTER_BLOCK))
})

test('--target all / 显式目标 / --skills-dir / 未知目标', (t) => {
  const allDir = tempDir(t)
  const all = installSkill(allDir, { targets: ['all'] })
  assert.equal(all.ok, true)
  assert.deepEqual(all.targets, ['claude', 'agents', 'cursor', 'copilot', 'gemini'])
  for (const rel of [SKILL_REL, 'AGENTS.md', path.join('.cursor', 'rules', 'smoke-flow.mdc'), path.join('.github', 'copilot-instructions.md'), 'GEMINI.md']) {
    assert.equal(fs.existsSync(path.join(allDir, rel)), true, '应写入 ' + rel)
  }

  const explicitDir = tempDir(t)
  const explicit = installSkill(explicitDir, { targets: ['gemini', 'claude'] })
  assert.equal(explicit.ok, true)
  assert.deepEqual(explicit.targets, ['gemini', 'claude'])
  assert.equal(fs.existsSync(path.join(explicitDir, 'GEMINI.md')), true)
  assert.equal(fs.existsSync(path.join(explicitDir, SKILL_REL)), true)
  assert.equal(fs.existsSync(path.join(explicitDir, 'AGENTS.md')), false)
  assert.equal(fs.existsSync(path.join(explicitDir, '.cursor')), false)

  const customDir = tempDir(t)
  const custom = installSkill(customDir, { targets: ['auto'], skillsDirs: ['.myclient/skills'] })
  assert.equal(custom.ok, true)
  assert.equal(custom.targets[0], 'claude')
  const copied = path.join(customDir, '.myclient', 'skills', 'smoke-flow', 'SKILL.md')
  assert.equal(fs.existsSync(copied), true)
  assert.equal(fs.readFileSync(copied, 'utf8'), fs.readFileSync(skillSource(), 'utf8'))
  assert.ok(custom.results.some((r) => r.target === 'skills-dir' && r.rel === '.myclient/skills/smoke-flow/SKILL.md' && r.status === 'installed'))

  const bad = installSkill(tempDir(t), { targets: ['nope'] })
  assert.equal(bad.ok, false)
  assert.match(bad.error, /未知的安装目标: nope/)
})

test('smoke-skill CLI：--print / 检测输出实际安装路径 / --target / 未知目标退 2', async (t) => {
  const source = await runSkill(['--print'])
  assert.equal(source.status, 0)
  assert.equal(source.stdout.trim(), skillSource())
  assert.equal(fs.existsSync(source.stdout.trim()), true)

  const dir = tempDir(t)
  fs.mkdirSync(path.join(dir, '.cursor'))
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# agents\n', 'utf8')
  const res = await runCli([], dir)
  assert.equal(res.status, 0, res.stderr)
  assert.match(res.stdout, /检测到客户端足迹: agents, cursor/)
  assert.match(res.stdout, /已更新指针区块 → AGENTS\.md/)
  assert.match(res.stdout, /已写入Cursor rule → \.cursor\/rules\/smoke-flow\.mdc/)
  // agents 目标补 .agents/skills 全量真本（skill 清单两份在前，指针与 rule 在后）
  assert.match(res.stdout, /安装完成：\.agents\/skills\/smoke-flow\/SKILL\.md、\.agents\/skills\/smoke-case\/SKILL\.md、AGENTS\.md、\.cursor\/rules\/smoke-flow\.mdc/)
  assert.equal(fs.existsSync(path.join(dir, '.agents', 'skills', 'smoke-flow', 'SKILL.md')), true)
  assert.equal(fs.existsSync(path.join(dir, SKILL_REL)), false)

  const explicit = await runCli(['--target', 'claude'], dir)
  assert.equal(explicit.status, 0, explicit.stderr)
  assert.match(explicit.stdout, /指定目标: claude/)
  assert.match(explicit.stdout, /已安装 skill → \.claude\/skills\/smoke-flow\/SKILL\.md/)
  assert.match(explicit.stdout, /安装完成：\.claude\/skills\/smoke-flow\/SKILL\.md/)

  const bad = await runCli(['--target', 'nope'], dir)
  assert.equal(bad.status, 2)
  assert.match(bad.stderr, /未知的安装目标/)
})

test('postinstall：按目标项目足迹自动安装（非 Claude 项目也能落到对应位置）', async (t) => {
  const dir = tempDir(t)
  fs.mkdirSync(path.join(dir, '.cursor'))
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# 项目 agent 规范\n', 'utf8')
  const res = await runCli(['--postinstall'], path.join(__dirname, '..'), { INIT_CWD: dir })
  assert.equal(res.status, 0, res.stderr)
  assert.equal(fs.existsSync(path.join(dir, '.cursor', 'rules', 'smoke-flow.mdc')), true)
  assert.ok(fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8').includes(POINTER_BLOCK))
  // 包自身 cwd 不写任何东西（postinstallTarget 返回 null）
  const self = await runCli(['--postinstall'], path.join(__dirname, '..'), { INIT_CWD: path.join(__dirname, '..') })
  assert.equal(self.status, 0)
  assert.equal(self.stdout, '')
})

test('parseArgs：--target 多次 / 逗号、--skills-dir 多次、--print、错误用法', () => {
  const parsed = parseArgs(['--target', 'claude,cursor', '--target', 'gemini', '--skills-dir', 'a/skills', '--skills-dir=b/skills', '--print'])
  assert.equal(parsed.error, null)
  assert.equal(parsed.target, 'claude,cursor,gemini')
  assert.deepEqual(parsed.skillsDirs, ['a/skills', 'b/skills'])
  assert.equal(parsed.print, true)
  assert.match(parseArgs(['--target']).error, /--target/)
  assert.match(parseArgs(['--skills-dir']).error, /--skills-dir/)
})

test('smoke-init CLI：检测到 AGENTS.md 时写指针（不创建 .claude）', (t) => {
  const dir = tempDir(t)
  fs.mkdirSync(path.join(dir, 'dist'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'dist', 'index.html'), '<h1>app</h1>', 'utf8')
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# agents\n', 'utf8')
  const res = spawnSync(process.execPath, [INIT_BIN], { cwd: dir, encoding: 'utf8', timeout: 30000 })
  assert.equal(res.status, 0, res.stderr)
  assert.match(res.stdout, /AI 操作规范（检测到 agents）：/)
  assert.match(res.stdout, /AGENTS\.md: 已更新（指针区块）/)
  assert.ok(fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8').includes(POINTER_BLOCK))
  assert.equal(fs.existsSync(path.join(dir, '.claude')), false)
})
