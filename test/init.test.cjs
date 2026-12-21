'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { parseArgs } = require('../bin/init.cjs')
const {
  SKILL_REL,
  skillSource,
  installSkill,
  postinstallTarget,
} = require('../bin/install-skill.cjs')

const INIT_BIN = path.join(__dirname, '..', 'bin', 'init.cjs')

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-init-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('smoke-init parseArgs：--force-skill 布尔开关与参数校验', () => {
  const parsed = parseArgs(['--force-skill', '--root', 'dist', '--entry', 'home.html'])
  assert.equal(parsed.error, null)
  assert.equal(parsed.forceSkill, true)
  assert.equal(parsed.root, 'dist')
  assert.equal(parsed.entry, 'home.html')
  assert.equal(parseArgs(['--root=dist']).root, 'dist')
  assert.equal(parseArgs([]).forceSkill, false)
  assert.match(parseArgs(['--nope']).error, /未知参数/)
})

test('install-skill：装入 .claude/skills/smoke-flow/SKILL.md，已存在默认跳过、--force 覆盖', (t) => {
  const dir = tempDir(t)
  const pkgSkill = fs.readFileSync(skillSource(), 'utf8')
  const first = installSkill(dir)
  assert.equal(first.ok, true)
  assert.equal(first.installed, true)
  const dst = path.join(dir, SKILL_REL)
  assert.equal(fs.readFileSync(dst, 'utf8'), pkgSkill)

  fs.writeFileSync(dst, 'edited by user', 'utf8')
  const second = installSkill(dir)
  assert.equal(second.ok, true)
  assert.equal(second.installed, false)
  assert.equal(second.skipped, true)
  assert.equal(fs.readFileSync(dst, 'utf8'), 'edited by user')

  const forced = installSkill(dir, { force: true })
  assert.equal(forced.installed, true)
  assert.equal(fs.readFileSync(dst, 'utf8'), pkgSkill)
})

test('install-skill：postinstall 目标跳过包自身 / 全局 / node_modules / 显式关闭', (t) => {
  const dir = tempDir(t)
  assert.equal(postinstallTarget({ INIT_CWD: dir }), path.resolve(dir))
  assert.equal(postinstallTarget({ INIT_CWD: dir, SMOKE_RUNNER_NO_SKILL: '1' }), null)
  assert.equal(postinstallTarget({ INIT_CWD: dir, npm_config_global: 'true' }), null)
  assert.equal(postinstallTarget({ INIT_CWD: path.join(dir, 'node_modules', 'smoke-runner') }), null)
  assert.equal(postinstallTarget({ INIT_CWD: path.join(__dirname, '..') }), null)
  assert.equal(postinstallTarget({}), null)
})

test('smoke-init CLI：铺接入样板时同步安装 skill；重跑跳过、--force-skill 覆盖', (t) => {
  const dir = tempDir(t)
  fs.mkdirSync(path.join(dir, 'dist'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'dist', 'index.html'), '<h1>app</h1>', 'utf8')
  const run = (args) => spawnSync(process.execPath, [INIT_BIN, ...args], { cwd: dir, encoding: 'utf8', timeout: 30000 })

  const first = run([])
  assert.equal(first.status, 0, first.stderr)
  assert.match(first.stdout, /\.claude\/skills\/smoke-flow\/SKILL\.md: 已安装/)
  const dst = path.join(dir, SKILL_REL)
  assert.equal(fs.readFileSync(dst, 'utf8'), fs.readFileSync(skillSource(), 'utf8'))
  assert.equal(fs.existsSync(path.join(dir, 'scripts', 'smoke-adapter.cjs')), true)

  fs.writeFileSync(dst, 'user edit', 'utf8')
  const second = run([])
  assert.equal(second.status, 0, second.stderr)
  assert.match(second.stdout, /跳过（已存在；更新用 --force-skill）/)
  assert.equal(fs.readFileSync(dst, 'utf8'), 'user edit')

  const forced = run(['--force-skill'])
  assert.equal(forced.status, 0, forced.stderr)
  assert.match(forced.stdout, /已安装/)
  assert.equal(fs.readFileSync(dst, 'utf8'), fs.readFileSync(skillSource(), 'utf8'))
})

test('仓库 .claude/skills/smoke-flow/SKILL.md 与包内 skills/smoke-flow/SKILL.md 保持一致', () => {
  const repoSkill = path.join(__dirname, '..', '..', '..', '.claude', 'skills', 'smoke-flow', 'SKILL.md')
  assert.equal(fs.existsSync(repoSkill), true, '仓库 skill 不存在: ' + repoSkill)
  assert.equal(
    fs.readFileSync(repoSkill, 'utf8'),
    fs.readFileSync(skillSource(), 'utf8'),
    '两份 SKILL.md 不一致：以 .claude/skills/smoke-flow/SKILL.md 为准同步到 tools/smoke-runner/skills/smoke-flow/SKILL.md',
  )
})
