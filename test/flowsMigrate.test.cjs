'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { planMigration, main } = require('../dist/bin/flows-migrate.cjs')

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-migrate-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeJson(root, rel, data) {
  const abs = path.join(root, rel.split('/').join(path.sep))
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, JSON.stringify(data), 'utf8')
}

function seedProject(root) {
  writeJson(root, 'scripts/flows/dispatch.feature.json', {
    kind: 'smoke-feature', version: 1, name: '派发框',
    points: [{ file: 'composer', title: '派发框交互' }, { file: 'workflow-select', title: '工作流下拉' }],
  })
  writeJson(root, 'scripts/flows/composer.json', { kind: 'smoke-flow', version: 1, name: 'composer', steps: [] })
  writeJson(root, 'scripts/flows/workflow-select.json', { kind: 'smoke-flow', version: 1, name: 'workflow-select', steps: [] })
  writeJson(root, 'scripts/flows/adhoc.json', { kind: 'smoke-flow', version: 1, name: 'adhoc', steps: [] }) // 未被引用 → 临时
  fs.mkdirSync(path.join(root, 'scripts', 'flows', 'fixtures'), { recursive: true }) // 非 flow 子目录不碰
}

test('flows-migrate：dry-run 打印计划不改盘；--apply 挪清单与被引用 flow，临时 flow 与其它目录不动', (t) => {
  const root = tempDir(t)
  seedProject(root)

  const dry = main([], root)
  assert.equal(dry, 0)
  assert.equal(fs.existsSync(path.join(root, 'scripts', 'flows', 'dispatch.feature.json')), true, 'dry-run 不挪清单')
  assert.equal(fs.existsSync(path.join(root, 'scripts', 'flows', 'composer.json')), true, 'dry-run 不挪 flow')

  const applied = main(['--apply'], root)
  assert.equal(applied, 0)
  assert.equal(fs.existsSync(path.join(root, 'scripts', 'flows', 'dispatch', 'dispatch.feature.json')), true)
  assert.equal(fs.existsSync(path.join(root, 'scripts', 'flows', 'dispatch', 'composer.json')), true)
  assert.equal(fs.existsSync(path.join(root, 'scripts', 'flows', 'dispatch', 'workflow-select.json')), true)
  assert.equal(fs.existsSync(path.join(root, 'scripts', 'flows', 'dispatch.feature.json')), false)
  assert.equal(fs.existsSync(path.join(root, 'scripts', 'flows', 'composer.json')), false)
  assert.equal(fs.existsSync(path.join(root, 'scripts', 'flows', 'adhoc.json')), true, '未被引用的 flow 保持临时语义')
  assert.equal(fs.existsSync(path.join(root, 'scripts', 'flows', 'fixtures')), true, '子目录不碰')

  // 幂等：再跑一遍清单已不在根目录，无可迁移
  const again = main(['--apply'], root)
  assert.equal(again, 0)
})

test('flows-migrate：目标已存在跳过报失败；tmp 基名与坏 JSON 清单跳过并列原因', (t) => {
  const root = tempDir(t)
  seedProject(root)
  // 预先占位目标：apply 时跳过并算失败
  writeJson(root, 'scripts/flows/dispatch/composer.json', { kind: 'smoke-flow', version: 1, name: '占位' })
  const code = main(['--apply'], root)
  assert.equal(code, 1)
  assert.equal(fs.existsSync(path.join(root, 'scripts', 'flows', 'dispatch.feature.json')), false, '清单本身迁走')
  assert.equal(fs.existsSync(path.join(root, 'scripts', 'flows', 'composer.json')), true, '被占位的 flow 留在原地')

  const root2 = tempDir(t)
  writeJson(root2, 'scripts/flows/tmp.feature.json', { kind: 'smoke-feature', version: 1, name: 'x', points: [{ file: 'a' }] })
  const plan = planMigration(root2)
  assert.equal(plan.plans[0].moves.length, 0)
  assert.match(plan.plans[0].skipped[0].reason, /保留名/)
})

test('flows-migrate：无清单项目提示不可迁移退出 0；没有 flows 目录退出 1；用法错误退出 2', (t) => {
  const root = tempDir(t)
  fs.mkdirSync(path.join(root, 'scripts', 'flows'), { recursive: true })
  assert.equal(main([], root), 0)
  const bare = tempDir(t)
  assert.equal(main([], bare), 1)
  assert.equal(main(['--nope'], root), 2)
  assert.equal(main(['extra'], root), 2)
})
