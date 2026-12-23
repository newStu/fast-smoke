'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { parseArgs } = require('../dist/bin/init.cjs')
const {
  SKILL_REL,
  skillSource,
  installSkill,
  postinstallTarget,
} = require('../dist/bin/install-skill.cjs')

const INIT_BIN = path.join(__dirname, '..', 'dist', 'bin', 'init.cjs')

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
  // SKILL.md 拆出 references/ 按需加载后，装包要把参考文件一起带上
  const pkgRefDir = path.join(path.dirname(skillSource()), 'references')
  const pkgRefs = fs.readdirSync(pkgRefDir).filter((f) => f.endsWith('.md'))
  assert.ok(pkgRefs.length > 0, '包内应有 references/*.md')
  for (const f of pkgRefs) {
    assert.equal(
      fs.readFileSync(path.join(dir, '.claude', 'skills', 'smoke-flow', 'references', f), 'utf8'),
      fs.readFileSync(path.join(pkgRefDir, f), 'utf8'),
      'references/' + f + ' 应随 SKILL.md 一起安装',
    )
  }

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
  assert.equal(postinstallTarget({ INIT_CWD: path.join(dir, 'node_modules', 'fast-smoke') }), null)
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

test('包内分发用 SKILL.md 不含项目专属信息（通用版）且含交付提醒', () => {
  const text = fs.readFileSync(skillSource(), 'utf8')
  const forbidden = [
    'agent-console', 'learning-hub', 'mycompany', 'MyCompany', 'agent-smoke',
    'agent-service', 'WeKnora', 'tools/docs', 'tools/smoke-runner',
    'projects/snake-game', 'projects/2048-game', 'fnm', '26.11.1', '本仓库',
  ]
  for (const token of forbidden) {
    assert.equal(text.includes(token), false, 'npm 分发 skill 不应含项目专属信息: ' + token)
  }
  assert.match(text, /--report/)
  assert.match(text, /--step-interval/)
  assert.match(text, /report: true/)
  assert.match(text, /screenshot/)
})
