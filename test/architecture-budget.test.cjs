'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')
const root = path.resolve(__dirname, '..')
function files(rel) {
  return fs.readdirSync(path.join(root, rel), {withFileTypes: true}).flatMap(e => {
    const n = rel + '/' + e.name
    return e.isDirectory() ? files(n) : [n]
  })
}
function lines(name) {
  return fs.readFileSync(path.join(root,name), 'utf8').trimEnd().split(/\r?\n/).length
}

test('architecture: explicit TypeScript any stays within budget; core has none', () => {
  let total = 0
  const core = []
  for (const f of [...files('src'), ...files('bin')].filter(f => /\.[cm]?ts$/.test(f))) {
    const ast = ts.createSourceFile(f, fs.readFileSync(path.join(root, f), 'utf8'), ts.ScriptTarget.Latest)
    let count = 0
    function walk(n) {
      if (n.kind === ts.SyntaxKind.AnyKeyword) count++
      ts.forEachChild(n, walk)
    }
    walk(ast)
    total += count
    if (count && /^src\/(engine|executors|mcp)\//.test(f)) core.push([f,count])
  }
  assert.deepEqual(core, [])
  assert.ok(total <= 250, 'src + bin explicit any: ' + total + ' (max 250)')
})

test('architecture: executor modules and both quickstart guides stay focused', () => {
  for (const f of ['src/executors/playwright.cts', ...files('src/executors/playwright').filter(n => n.endsWith('.cts'))]) {
    assert.ok(lines(f) <= 450, f + ' exceeds 450 lines')
  }
  for (const f of ['README.md', 'README.en.md']) {
    assert.ok(lines(f) <= 120, f + ' exceeds 120 lines')
  }
})
