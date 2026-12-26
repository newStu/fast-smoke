'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { discoverSiblingProjects, defaultSyncRoots, resolveSyncRoots, fastSmokePin, tgzFileName, verifyInstalledFastSmoke } = require('../dist/src/lib/skillSync.cjs')

test('defaultSyncRoots / discoverSiblingProjects：workspace 根 + tools/ 下已装 smoke-flow 副本的兄弟项目（按名排序，fast-smoke 自身与未装副本目录排除）', () => {
  const workspaceRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-skill-sync-'))
  try {
    const repoRoot = path.join(workspaceRoot, 'tools', 'fast-smoke')
    fs.mkdirSync(path.join(repoRoot, '.claude', 'skills', 'smoke-flow'), { recursive: true })
    fs.writeFileSync(path.join(repoRoot, '.claude', 'skills', 'smoke-flow', 'SKILL.md'), 'x', 'utf8')
    for (const name of ['zeta-app', 'alpha-app', 'no-skill']) {
      const skillDir = path.join(workspaceRoot, 'tools', name, '.claude', 'skills', 'smoke-flow')
      if (name !== 'no-skill') {
        fs.mkdirSync(skillDir, { recursive: true })
        fs.writeFileSync(path.join(skillDir, 'SKILL.md'), 'x', 'utf8')
      } else {
        fs.mkdirSync(path.join(workspaceRoot, 'tools', name), { recursive: true })
      }
    }
    const { workspaceRoot: ws, roots } = defaultSyncRoots(repoRoot)
    assert.equal(ws, workspaceRoot)
    assert.deepEqual(roots, [
      workspaceRoot,
      path.join(workspaceRoot, 'tools', 'alpha-app'),
      path.join(workspaceRoot, 'tools', 'zeta-app'),
    ])
    assert.deepEqual(discoverSiblingProjects(path.join(workspaceRoot, 'missing')), [])
  } finally {
    fs.rmSync(workspaceRoot, { recursive: true, force: true })
  }
})

test('resolveSyncRoots：缺省回退兄弟项目；逗号 / 多次 / 相对路径解析', () => {
  const repoRoot = path.resolve('/work', 'tools', 'fast-smoke')
  const cwd = path.resolve('/somewhere')
  assert.deepEqual(resolveSyncRoots(repoRoot, [], cwd), defaultSyncRoots(repoRoot).roots)
  assert.deepEqual(
    resolveSyncRoots(repoRoot, ['a,b', ' c'], cwd),
    [path.resolve(cwd, 'a'), path.resolve(cwd, 'b'), path.resolve(cwd, 'c')],
  )
  assert.deepEqual(resolveSyncRoots(repoRoot, ['/abs/root'], cwd), [path.resolve('/abs/root')])
  // 显式空白值不产生空条目
  assert.deepEqual(resolveSyncRoots(repoRoot, ['  '], cwd), defaultSyncRoots(repoRoot).roots)
})

test('fastSmokePin：file: tgz 版本解析 / 普通 spec / 未声明', () => {
  assert.deepEqual(fastSmokePin({ devDependencies: { 'fast-smoke': 'file:../fast-smoke/fast-smoke-0.4.1.tgz' } }),
    { state: 'file-tgz', raw: 'file:../fast-smoke/fast-smoke-0.4.1.tgz', version: '0.4.1' })
  assert.deepEqual(fastSmokePin({ dependencies: { 'fast-smoke': 'file:../fast-smoke/fast-smoke-0.4.2-beta.1.tgz' } }),
    { state: 'file-tgz', raw: 'file:../fast-smoke/fast-smoke-0.4.2-beta.1.tgz', version: '0.4.2-beta.1' })
  assert.deepEqual(fastSmokePin({ devDependencies: { 'fast-smoke': '^0.4.0' } }),
    { state: 'spec', raw: '^0.4.0', version: null })
  assert.deepEqual(fastSmokePin({ devDependencies: { other: 'file:../fast-smoke/fast-smoke-0.4.1.tgz' } }),
    { state: 'absent', raw: null, version: null })
  assert.deepEqual(fastSmokePin({}), { state: 'absent', raw: null, version: null })
  assert.deepEqual(fastSmokePin(null), { state: 'absent', raw: null, version: null })
})

test('tgzFileName：<name>-<version>.tgz', () => {
  assert.equal(tgzFileName({ name: 'fast-smoke', version: '0.4.2' }), 'fast-smoke-0.4.2.tgz')
})

test('verifyInstalledFastSmoke：版本一致 + 包内 skill 内容一致才 ok（同版本跳过防护）', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-verify-'))
  try {
    const expected = { version: '0.4.6', skillText: 'skill-source-content' }
    assert.deepEqual(verifyInstalledFastSmoke(root, expected), { ok: false, reason: 'not-installed', detail: 'node_modules/fast-smoke/package.json 不存在或读不了' })
    const pkgDir = path.join(root, 'node_modules', 'fast-smoke')
    fs.mkdirSync(path.join(pkgDir, 'skills', 'smoke-flow'), { recursive: true })
    fs.writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({ name: 'fast-smoke', version: '0.4.5' }), 'utf8')
    fs.writeFileSync(path.join(pkgDir, 'skills', 'smoke-flow', 'SKILL.md'), 'skill-source-content', 'utf8')
    const vm = verifyInstalledFastSmoke(root, expected)
    assert.equal(vm.ok, false)
    assert.equal(vm.reason, 'version-mismatch')
    assert.equal(vm.actualVersion, '0.4.5')
    fs.writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({ name: 'fast-smoke', version: '0.4.6' }), 'utf8')
    fs.writeFileSync(path.join(pkgDir, 'skills', 'smoke-flow', 'SKILL.md'), 'stale-skill-content', 'utf8')
    const sc = verifyInstalledFastSmoke(root, expected)
    assert.equal(sc.ok, false)
    assert.equal(sc.reason, 'skill-content-mismatch')
    assert.match(sc.detail, /同版本 tgz 未重装/)
    fs.writeFileSync(path.join(pkgDir, 'skills', 'smoke-flow', 'SKILL.md'), 'skill-source-content', 'utf8')
    assert.deepEqual(verifyInstalledFastSmoke(root, expected), { ok: true, reason: 'ok', actualVersion: '0.4.6' })
    fs.rmSync(path.join(pkgDir, 'skills', 'smoke-flow', 'SKILL.md'))
    const missing = verifyInstalledFastSmoke(root, expected)
    assert.equal(missing.ok, false)
    assert.equal(missing.reason, 'skill-content-mismatch')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
