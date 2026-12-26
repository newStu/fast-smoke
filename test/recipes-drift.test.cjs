'use strict'
/**
 * 防漂移测试（场景探测方案 F4，Q3 拍板：包内结构化数据是唯一真源，文档加锚点）：
 * - 安装器 skill 清单 ↔ skills/ 目录实有 skill 一致；
 * - 配方库每个 id ↔ smoke-flow recipes.md「结构化配方库对照」节 ↔ smoke-case families.md 三头锚点齐全；
 * - smoke-case SKILL.md 引用的 smoke-flow references 文件真实存在（skill 间单源引用不复制）；
 * - families.md 的表格 id 与包内库完全一致（无多无漏）。
 */
const { test } = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const PKG_ROOT = path.join(__dirname, '..')
const { SKILL_NAMES } = require('../dist/bin/install-skill.cjs')
const { RECIPE_LIBRARY } = require('../dist/src/recipes/data.cjs')
const { OP_DEFS } = require('../dist/src/flowSchema.cjs')
const { KNOWN_SCENARIO_TYPES } = require('../dist/src/lib/scenarioTypes.cjs')

const recipeIds = RECIPE_LIBRARY.map((r) => r.id)

test('安装器 skill 清单与 skills/ 目录一致（新加 skill 同步改清单）', () => {
  const dirs = fs.readdirSync(path.join(PKG_ROOT, 'skills')).filter((d) => {
    try { return fs.statSync(path.join(PKG_ROOT, 'skills', d, 'SKILL.md')).isFile() } catch (_err) { return false }
  }).sort()
  assert.deepStrictEqual([...SKILL_NAMES].sort(), dirs, 'SKILL_NAMES 与 skills/ 目录实有不一致')
})

test('配方 id 三头锚点：包内库 ↔ smoke-flow recipes.md ↔ smoke-case families.md', () => {
  const recipesMd = fs.readFileSync(path.join(PKG_ROOT, 'skills', 'smoke-flow', 'references', 'recipes.md'), 'utf8')
  const familiesMd = fs.readFileSync(path.join(PKG_ROOT, 'skills', 'smoke-case', 'references', 'families.md'), 'utf8')
  const anchorSection = recipesMd.slice(recipesMd.indexOf('## 结构化配方库对照'))
  for (const id of recipeIds) {
    assert.ok(anchorSection.includes('`' + id + '`'), 'recipes.md 对照节缺锚点: ' + id)
    assert.ok(familiesMd.includes('`' + id + '`'), 'families.md 缺锚点: ' + id)
  }
  // families.md 里反引号 id 无多余（防止改 id 后旧名残留）
  const mentioned = [...familiesMd.matchAll(/`([a-z][a-z0-9-]+[a-z0-9])`/g)].map((m) => m[1])
  const recipeSet = new Set(recipeIds)
  for (const id of mentioned) {
    assert.ok(recipeSet.has(id), 'families.md 提到库外 id（改名后残留？）: ' + id)
  }
})

test('smoke-case SKILL.md 的 smoke-flow 单源引用文件真实存在', () => {
  const skill = fs.readFileSync(path.join(PKG_ROOT, 'skills', 'smoke-case', 'SKILL.md'), 'utf8')
  const refs = [...skill.matchAll(/skills\/smoke-flow\/references\/([a-z-]+\.md)/g)].map((m) => m[1])
  assert.ok(refs.length >= 3, '单源引用不足（skill 间引用不复制，应指 smoke-flow references）: ' + refs.join(','))
  for (const ref of [...new Set(refs)]) {
    assert.ok(fs.existsSync(path.join(PKG_ROOT, 'skills', 'smoke-flow', 'references', ref)), '引用的 smoke-flow references 不存在: ' + ref)
  }
  // 不复制红线：smoke-case 里不应内嵌 flow 契约正文（op 表 / 步骤库契约全文）
  assert.ok(skill.length < 6000, 'smoke-case SKILL.md 过长（疑似复制了 smoke-flow 内容），保持指针化')
})

test('安装器实际装两份：临时根 --target claude 装齐 smoke-flow + smoke-case', (t) => {
  const { installSkill } = require('../dist/bin/install-skill.cjs')
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-skill-install-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const res = installSkill(tmp, { targets: ['claude'], force: true })
  assert.strictEqual(res.ok, true, res.error)
  for (const name of SKILL_NAMES) {
    const skillPath = path.join(tmp, '.claude', 'skills', name, 'SKILL.md')
    assert.ok(fs.existsSync(skillPath), '缺 skill: ' + name)
    // 与包源逐字节一致
    const src = fs.readFileSync(path.join(PKG_ROOT, 'skills', name, 'SKILL.md'), 'utf8')
    assert.strictEqual(fs.readFileSync(skillPath, 'utf8'), src, name + ' 装机副本与包源不一致')
  }
})

test('P2-2 防漂移强化：OP_DEFS 与 flow-contract.md 文档一致，且配方 scenarioType 全在白名单内', () => {
  const contractMd = fs.readFileSync(path.join(PKG_ROOT, 'skills', 'smoke-flow', 'references', 'flow-contract.md'), 'utf8')
  // 校验所有核心/新增 op 在 flow-contract.md 里都有文档记录（upload/order/forbid/paramDep 在其余小节或表里，这里核对新增 P0 op 与表内 op）
  const mustDocumentOps = [
    'download', 'expectPopup', 'switchPage', 'closePage', 'drag',
    'clipboardWrite', 'clipboardAssert', 'expectDialog', 'streamCapture', 'streamAssert',
    'transition', 'mockRelease', 'clockInstall', 'addInitScript',
  ]
  for (const op of mustDocumentOps) {
    assert.ok(Object.prototype.hasOwnProperty.call(OP_DEFS, op), 'OP_DEFS 缺少 op: ' + op)
    assert.ok(contractMd.includes('`' + op + '`'), 'flow-contract.md 缺 op 文档: ' + op)
  }
  const knownTypes = new Set(KNOWN_SCENARIO_TYPES)
  for (const recipe of RECIPE_LIBRARY) {
    assert.ok(knownTypes.has(recipe.scenarioType), '配方 ' + recipe.id + ' 使用了未登记 scenarioType: ' + recipe.scenarioType)
  }
})
