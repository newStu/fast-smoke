'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { McpToolError } = require('../src/mcp/protocol.cjs')
const {
  resolveWithinCwd,
  resolveFlowFile,
  flowOutFile,
  isSafeFlowName,
} = require('../src/mcp/paths.cjs')
const { defineMcpTools, listFlows, readReport, readEvents, dryRunFlow } = require('../src/mcp/tools.cjs')

const TESTBED_ADAPTER = path.join(__dirname, '..', 'src', 'testbed', 'adapter.cjs')

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-mcp-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function writeFile(root, rel, content) {
  const abs = path.join(root, rel)
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, typeof content === 'string' ? content : JSON.stringify(content, null, 2))
  return abs
}

test('mcp paths：cwd 白名单——拒绝 ../ 穿越、绝对路径；合法相对路径归一为 POSIX', () => {
  const cwd = path.resolve('/tmp/proj')
  assert.deepEqual(resolveWithinCwd(cwd, 'smoke-out/a.json'), { ok: true, abs: path.join(cwd, 'smoke-out', 'a.json'), rel: 'smoke-out/a.json' })
  assert.deepEqual(resolveWithinCwd(cwd, './scripts/flows/x.json').rel, 'scripts/flows/x.json')
  const cases = ['../x', 'a/../../x', 'smoke-out/../x', 'C:\\Windows\\win.ini', '/etc/passwd', 'C:/x', '', null, 42]
  for (const bad of cases) {
    const res = resolveWithinCwd(cwd, bad)
    assert.equal(res.ok, false, '应当拒绝: ' + String(bad))
    assert.equal(typeof res.error, 'string')
  }
  // flow 名白名单：只允许安全文件名
  assert.equal(isSafeFlowName('runs-score-filter'), true)
  assert.equal(isSafeFlowName('a.b_c-1'), true)
  assert.equal(isSafeFlowName('../evil'), false)
  assert.equal(isSafeFlowName('a/b'), false)
  assert.equal(isSafeFlowName('.hidden'), false)
  assert.equal(isSafeFlowName(''), false)
  assert.equal(resolveFlowFile(cwd, '../evil').ok, false)
  assert.equal(resolveFlowFile(cwd, 'ok').rel, 'scripts/flows/ok.json')
  assert.equal(flowOutFile(cwd, 'ok', '.json').rel, 'smoke-out/ok.json')
  assert.equal(flowOutFile(cwd, 'ok', '.live.jsonl').rel, 'smoke-out/ok.live.jsonl')
  assert.equal(flowOutFile(cwd, '..', '.json').ok, false)
})

test('mcp tools：smoke_list_flows 扫 scripts/flows/*.json，flow 与 feature 清单分开标注并带最近报告摘要', (t) => {
  const cwd = tempDir(t)
  writeFile(cwd, 'scripts/flows/b-flow.json', {
    kind: 'smoke-flow', version: 1, name: 'b-flow', target: 'agent-console', steps: [{ op: 'goto', url: '/' }, { op: 'wait', target: '#x' }],
  })
  writeFile(cwd, 'scripts/flows/a.feature.json', {
    kind: 'smoke-feature', version: 1, name: 'A功能', points: [{ file: 'b-flow', title: '点1' }, { file: 'c-flow', title: '点2' }],
  })
  writeFile(cwd, 'scripts/flows/broken.json', '{not json')
  writeFile(cwd, 'scripts/flows/other.json', { kind: 'smoke-thing' })
  writeFile(cwd, 'scripts/flows/README.md', 'not a flow')
  writeFile(cwd, 'smoke-out/b-flow.json', { kind: 'smoke-report', version: 1, pass: false, env: false, mode: 'batch', failedStep: 1, durationMs: 1234 })

  const res = listFlows({}, { cwd })
  assert.equal(res.cwd, cwd)
  assert.equal(res.count, 4)
  const byFile = Object.fromEntries(res.flows.map((f) => [f.file, f]))
  assert.equal(byFile['README.md'], undefined)
  assert.equal(byFile['a.feature.json'].kind, 'smoke-feature')
  assert.equal(byFile['a.feature.json'].points, 2)
  assert.equal(byFile['b-flow.json'].kind, 'smoke-flow')
  assert.equal(byFile['b-flow.json'].target, 'agent-console')
  assert.equal(byFile['b-flow.json'].steps, 2)
  assert.equal(byFile['b-flow.json'].latestReport.pass, false)
  assert.equal(byFile['b-flow.json'].latestReport.failedStep, 1)
  assert.equal(byFile['b-flow.json'].latestReport.durationMs, 1234)
  assert.equal(byFile['a.feature.json'].latestReport, null)
  assert.equal(byFile['broken.json'].error, 'parse-failed')
  assert.equal(byFile['other.json'].error, 'unknown-kind')
  // 无 scripts/flows 目录不炸
  const empty = tempDir(t)
  const res2 = listFlows({}, { cwd: empty })
  assert.equal(res2.count, 0)
  assert.deepEqual(res2.flows, [])
  assert.match(res2.note, /scripts\/flows/)
})

test('mcp tools：smoke_read_report 按 flow 名或 cwd 内 path 读取；穿越 / 缺失 / 非法参数报 McpToolError', (t) => {
  const cwd = tempDir(t)
  const report = { kind: 'smoke-report', version: 1, flow: 'demo', pass: true, steps: [] }
  writeFile(cwd, 'smoke-out/demo.json', report)
  writeFile(cwd, 'reports/x.json', { hello: 1 })

  const byFlow = readReport({ flow: 'demo' }, { cwd })
  assert.equal(byFlow.path, 'smoke-out/demo.json')
  assert.deepEqual(byFlow.report, report)
  const byPath = readReport({ path: 'reports/x.json' }, { cwd })
  assert.equal(byPath.path, 'reports/x.json')
  assert.deepEqual(byPath.report, { hello: 1 })

  const throws = (args, pattern) => {
    assert.throws(() => readReport(args, { cwd }), (err) => err instanceof McpToolError && pattern.test(err.message))
  }
  throws({ flow: '../demo' }, /flow 名|拒绝/)
  throws({ path: '../outside.json' }, /拒绝路径穿越/)
  throws({ path: path.join(cwd, 'reports', 'x.json') }, /拒绝绝对路径/)
  throws({}, /flow.*path.*之一/)
  throws({ flow: 'demo', path: 'reports/x.json' }, /只能给一个/)
  throws({ flow: 'missing' }, /报告不存在: smoke-out\/missing\.json/)
  throws({ path: 'reports/none.json' }, /文件不存在/)
  // 非 JSON / 超大文件
  writeFile(cwd, 'smoke-out/bad.json', '{broken')
  throws({ flow: 'bad' }, /不是合法 JSON/)
  writeFile(cwd, 'smoke-out/big.json', 'x'.repeat(5 * 1024 * 1024 + 10))
  throws({ flow: 'big' }, /超过.*上限/)
})

test('mcp tools：smoke_read_events 增量游标 / 半行保留 / limit 截断但游标推进 / 非法参数', (t) => {
  const cwd = tempDir(t)
  const events = [
    { kind: 'smoke-event', version: 1, flow: 'demo', ts: 1, type: 'started' },
    { kind: 'smoke-event', version: 1, flow: 'demo', ts: 2, type: 'step-ok', stepIndex: 0 },
  ]
  const line1 = JSON.stringify(events[0]) + '\n'
  const line2 = JSON.stringify(events[1]) + '\n'
  // 第二条只写到一半（写入进行中）
  writeFile(cwd, 'smoke-out/demo.live.jsonl', line1 + line2.slice(0, 10))
  const abs = path.join(cwd, 'smoke-out/demo.live.jsonl')

  // 第一次：只有第一条是完整行（第二条半行留到下次）
  const r1 = readEvents({ flow: 'demo' }, { cwd })
  assert.equal(r1.path, 'smoke-out/demo.live.jsonl')
  assert.equal(r1.events.length, 1)
  assert.equal(r1.events[0].type, 'started')
  assert.equal(r1.nextOffset, Buffer.byteLength(line1))
  assert.equal(r1.hasDone, false)
  assert.equal(r1.truncated, false)

  // 追加第二条剩余半行 + 第三条完整（done）
  fs.appendFileSync(abs, line2.slice(10) + JSON.stringify({ kind: 'smoke-event', version: 1, flow: 'demo', ts: 3, type: 'done', pass: true }) + '\n')
  const r2 = readEvents({ flow: 'demo', offset: r1.nextOffset }, { cwd })
  assert.equal(r2.events.length, 2)
  assert.equal(r2.events[1].type, 'done')
  assert.equal(r2.hasDone, true)
  assert.equal(r2.nextOffset, fs.statSync(abs).size)

  // 读到头：空数组、游标不动
  const r3 = readEvents({ flow: 'demo', offset: r2.nextOffset }, { cwd })
  assert.deepEqual(r3.events, [])
  assert.equal(r3.nextOffset, r2.nextOffset)
  assert.equal(r3.hasDone, false)

  // limit 截断：只回一批，游标推进到已解析的所有完整行末尾
  const r4 = readEvents({ flow: 'demo', limit: 1 }, { cwd })
  assert.equal(r4.events.length, 1)
  assert.equal(r4.truncated, true)
  assert.equal(r4.nextOffset, r2.nextOffset)
  assert.equal(r4.hasDone, true)

  const throws = (args, pattern) => {
    assert.throws(() => readEvents(args, { cwd }), (err) => err instanceof McpToolError && pattern.test(err.message))
  }
  throws({ flow: 'missing' }, /事件流不存在/)
  throws({ path: '../x.live.jsonl' }, /拒绝路径穿越/)
  throws({}, /flow.*path.*之一/)
  throws({ flow: 'demo', path: 'x' }, /只能给一个/)
  throws({ flow: 'demo', offset: -1 }, /offset/)
  throws({ flow: 'demo', offset: 'abc' }, /offset/)
  throws({ flow: 'demo', limit: 0 }, /limit/)
})

test('mcp tools：smoke_dry_run 参数校验（flow 缺失 / 穿越 / 适配器缺失 / timeoutMs 非法）', (t) => {
  const cwd = tempDir(t)
  writeFile(cwd, 'scripts/flows/demo.json', { kind: 'smoke-flow', version: 1, name: 'demo', steps: [{ op: 'log', message: 'x' }] })
  writeFile(cwd, 'scripts/smoke-adapter.cjs', 'module.exports = {}')
  const throws = (args, pattern) => {
    assert.throws(() => dryRunFlow(args, { cwd }), (err) => err instanceof McpToolError && pattern.test(err.message))
  }
  throws({}, /flow 名/)
  throws({ flow: '../x' }, /flow 名/)
  throws({ flow: 'missing' }, /flow 不存在: scripts\/flows\/missing\.json/)
  throws({ flow: 'demo', adapter: '../adapter.cjs' }, /拒绝路径穿越/)
  throws({ flow: 'demo', adapter: 'scripts/nope.cjs' }, /适配器不存在/)
  throws({ flow: 'demo', adapter: 'C:\\abs.cjs' }, /拒绝绝对路径/)
  throws({ flow: 'demo', timeoutMs: 10 }, /timeoutMs/)
})

test('mcp tools：P1 只读面工具目录四件，description / inputSchema 齐全', () => {
  const tools = defineMcpTools({ cwd: '.' })
  const names = tools.map((t) => t.name)
  assert.deepEqual(names, ['smoke_list_flows', 'smoke_dry_run', 'smoke_read_report', 'smoke_read_events'])
  for (const tool of tools) {
    assert.equal(typeof tool.description, 'string')
    assert.ok(tool.description.length > 10)
    assert.equal(tool.inputSchema.type, 'object')
    assert.equal(typeof tool.handler, 'function')
  }
  const dryRun = tools.find((t) => t.name === 'smoke_dry_run')
  assert.deepEqual(dryRun.inputSchema.required, ['flow'])
})

test('mcp tools：smoke_dry_run 端到端真 Edge testbed（离线）——mode dry-run 报告落盘并原样回传', (t) => {
  const cwd = tempDir(t)
  writeFile(cwd, 'scripts/smoke-adapter.cjs', 'module.exports = require(' + JSON.stringify(TESTBED_ADAPTER) + ')\n')
  writeFile(cwd, 'scripts/flows/mcp-probe.json', {
    kind: 'smoke-flow',
    version: 1,
    name: 'mcp-probe',
    target: 'testbed',
    steps: [
      // quiet=1 静止模式：无启动请求，dry-run 能稳定判 found（带 loading 请求时按设计会判 pending）
      { op: 'goto', path: '/fixture.html?quiet=1' },
      { op: 'wait', target: '#title' },
      { op: 'click', target: '#mock-btn' },
    ],
  })
  const res = dryRunFlow({ flow: 'mcp-probe' }, { cwd })
  assert.equal(res.exitCode, 0)
  assert.equal(res.report.kind, 'smoke-report')
  assert.equal(res.report.mode, 'dry-run')
  assert.equal(res.report.pass, true)
  assert.equal(res.report.flow, 'mcp-probe')
  assert.ok(Array.isArray(res.report.pending))
  assert.equal(res.report.steps.length, 3)
  assert.match(res.report.steps[2].detail, /would click: found 1 \(visible\)/)
  // 与磁盘报告逐字段一致
  const onDisk = JSON.parse(fs.readFileSync(path.join(cwd, 'smoke-out', 'mcp-probe.json'), 'utf8'))
  assert.deepEqual(res.report, onDisk)
})
