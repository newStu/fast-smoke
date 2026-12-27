'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { scanFeatureManifests, featureMapForProject } = require('../dist/src/lib/featureMeta.cjs')
const { collectEntries } = require('../dist/bin/dashboard.cjs')

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(data), 'utf8')
}

test('featureMeta：扫 flows 根目录与需求子目录 *.feature.json → flow 归功能（V2 两段式键）；坏清单跳过；hrefFor 决定功能报告链接', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-feature-meta-'))
  t.after(() => { try { fs.rmSync(root, { recursive: true, force: true }) } catch (_err) { /* ignore */ } })
  const flowsDir = path.join(root, 'scripts', 'flows')
  writeJson(path.join(flowsDir, 'mcp.feature.json'), {
    kind: 'smoke-feature', version: 1, name: 'MCP管理页',
    points: [{ file: 'mcp-view', title: '服务器视图' }, { file: 'mcp-registry', title: '注册目录' }],
  })
  // V2 需求子目录清单：功能点键带组前缀
  writeJson(path.join(flowsDir, 'dispatch', 'dispatch.feature.json'), {
    kind: 'smoke-feature', version: 1, name: '派发框',
    points: [{ file: 'composer', title: '派发框交互' }],
  })
  writeJson(path.join(flowsDir, 'other.feature.json'), { kind: 'other', name: '坏清单', points: [{ file: 'x' }] })
  writeJson(path.join(flowsDir, 'empty.feature.json'), { kind: 'smoke-feature', name: '空清单', points: [] })
  fs.writeFileSync(path.join(flowsDir, 'broken.feature.json'), '{ not json', 'utf8')

  assert.deepEqual(scanFeatureManifests(root), [
    { name: 'MCP管理页', slug: 'mcp', group: null, flows: ['mcp-view', 'mcp-registry'] },
    { name: '派发框', slug: 'dispatch', group: 'dispatch', flows: ['dispatch/composer'] },
  ])
  const withHref = featureMapForProject(root, { hrefFor: (feature, html) => html })
  assert.deepEqual(withHref.get('mcp-view'), { name: 'MCP管理页', id: 'mcp', href: 'MCP管理页.feature.html' })
  assert.deepEqual(withHref.get('dispatch/composer'), { name: '派发框', id: 'dispatch/dispatch', href: 'dispatch/dispatch.feature.html' })
  const noHref = featureMapForProject(root)
  assert.deepEqual(noHref.get('mcp-registry'), { name: 'MCP管理页', id: 'mcp', href: null })

  // dashboard collectEntries：报告条目带所属功能 + 汇聚后的功能报告链接（仅当 feature.html 存在）
  writeJson(path.join(root, 'smoke-out', 'mcp-view.json'), {
    kind: 'smoke-report', version: 1, flow: 'mcp-view', pass: true, steps: [], durationMs: 10,
  })
  writeJson(path.join(root, 'smoke-out', 'plain-flow.json'), {
    kind: 'smoke-report', version: 1, flow: 'plain-flow', pass: true, steps: [], durationMs: 10,
  })
  let entries = collectEntries(root)
  const viewEntry = entries.find((e) => e.flow === 'mcp-view')
  assert.equal(viewEntry.feature.name, 'MCP管理页')
  assert.equal(viewEntry.feature.href, null)
  assert.equal('feature' in entries.find((e) => e.flow === 'plain-flow'), false)
  fs.writeFileSync(path.join(root, 'smoke-out', 'MCP管理页.feature.html'), '<!doctype html>', 'utf8')
  entries = collectEntries(root)
  assert.equal(entries.find((e) => e.flow === 'mcp-view').feature.href, 'reports/' +
    encodeURIComponent(path.basename(root)) + '/' + encodeURIComponent('MCP管理页') + '/' + encodeURIComponent('MCP管理页.feature.html'))
})
