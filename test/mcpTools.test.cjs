'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { McpToolError } = require('../dist/src/mcp/protocol.cjs')
const { createReportState } = require('../dist/src/mcp/reportServer.cjs')
const {
  resolveWithinCwd,
  resolveFlowFile,
  flowOutFile,
  isSafeFlowName,
} = require('../dist/src/mcp/paths.cjs')
const {
  defineMcpTools,
  listFlows,
  readReport,
  readEvents,
  waitFlow,
  dryRunFlow,
  startRun,
  aggregateFeature,
  makeRunState,
} = require('../dist/src/mcp/tools.cjs')

const TESTBED_ADAPTER = path.join(__dirname, '..', 'dist', 'src', 'testbed', 'adapter.cjs')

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

test('mcp tools：smoke_list_flows 扫 scripts/flows/*.json，flow 与 feature 清单分开标注并带最近报告摘要', async (t) => {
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
  writeFile(cwd, 'scripts/steps/demo.steps.json', {
    kind: 'smoke-steps', version: 1, name: 'demo',
    steps: {
      'open-modal': {
        description: '打开弹窗',
        params: { row: '第一行' },
        steps: [{ op: 'click', target: '#open' }],
      },
    },
  })

  const res = await listFlows({}, { cwd })
  assert.equal(res.cwd, cwd)
  assert.equal(res.pageBaseUrl, null) // 没传 reportState → 不起报告页服务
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
  // 步骤库可见性：smoke_list_flows 返回 scripts/steps/*.steps.json 摘要（可用步骤名/参数/requires）
  assert.equal(res.stepLibraries.length, 1)
  assert.equal(res.stepLibraries[0].file, 'scripts/steps/demo.steps.json')
  assert.equal(res.stepLibraries[0].name, 'demo')
  assert.equal(res.stepLibraries[0].ok, true)
  assert.deepEqual(res.stepLibraries[0].steps, [{
    name: 'open-modal', description: '打开弹窗', requires: [], params: { row: '第一行' },
  }])
  // 无 scripts/flows 目录不炸
  const empty = tempDir(t)
  const res2 = await listFlows({}, { cwd: empty })
  assert.equal(res2.count, 0)
  assert.deepEqual(res2.flows, [])
  assert.deepEqual(res2.stepLibraries, [])
  assert.match(res2.note, /scripts\/flows/)
})

test('mcp tools：smoke_read_report 按 flow 名或 cwd 内 path 读取；穿越 / 缺失 / 非法参数报 McpToolError', async (t) => {
  const cwd = tempDir(t)
  const report = { kind: 'smoke-report', version: 1, flow: 'demo', pass: true, steps: [] }
  writeFile(cwd, 'smoke-out/demo.json', report)
  writeFile(cwd, 'reports/x.json', { hello: 1 })

  const byFlow = await readReport({ flow: 'demo' }, { cwd })
  assert.equal(byFlow.path, 'smoke-out/demo.json')
  assert.deepEqual(byFlow.report, report)
  const byPath = await readReport({ path: 'reports/x.json' }, { cwd })
  assert.equal(byPath.path, 'reports/x.json')
  assert.deepEqual(byPath.report, { hello: 1 })

  const rejects = async (args, pattern) => {
    await assert.rejects(() => readReport(args, { cwd }), (err) => err instanceof McpToolError && pattern.test(err.message))
  }
  await rejects({ flow: '../demo' }, /flow 名|拒绝/)
  await rejects({ path: '../outside.json' }, /拒绝路径穿越/)
  await rejects({ path: path.join(cwd, 'reports', 'x.json') }, /拒绝绝对路径/)
  await rejects({}, /flow.*path.*之一/)
  await rejects({ flow: 'demo', path: 'reports/x.json' }, /只能给一个/)
  await rejects({ flow: 'missing' }, /报告不存在: smoke-out\/missing\.json/)
  await rejects({ path: 'reports/none.json' }, /文件不存在/)
  // 非 JSON / 超大文件
  writeFile(cwd, 'smoke-out/bad.json', '{broken')
  await rejects({ flow: 'bad' }, /不是合法 JSON/)
  writeFile(cwd, 'smoke-out/big.json', 'x'.repeat(5 * 1024 * 1024 + 10))
  await rejects({ flow: 'big' }, /超过.*上限/)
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

test('mcp tools：smoke_dry_run 参数校验（flow 缺失 / 穿越 / 适配器缺失 / timeoutMs 非法）', async (t) => {
  const cwd = tempDir(t)
  writeFile(cwd, 'scripts/flows/demo.json', { kind: 'smoke-flow', version: 1, name: 'demo', steps: [{ op: 'log', message: 'x' }] })
  writeFile(cwd, 'scripts/smoke-adapter.cjs', 'module.exports = {}')
  const rejects = async (args, pattern) => {
    await assert.rejects(() => dryRunFlow(args, { cwd }), (err) => err instanceof McpToolError && pattern.test(err.message))
  }
  await rejects({}, /flow 名/)
  await rejects({ flow: '../x' }, /flow 名/)
  await rejects({ flow: 'missing' }, /flow 不存在: scripts\/flows\/missing\.json/)
  await rejects({ flow: 'demo', adapter: '../adapter.cjs' }, /拒绝路径穿越/)
  await rejects({ flow: 'demo', adapter: 'scripts/nope.cjs' }, /适配器不存在/)
  await rejects({ flow: 'demo', adapter: 'C:\\abs.cjs' }, /拒绝绝对路径/)
  await rejects({ flow: 'demo', timeoutMs: 10 }, /timeoutMs/)
})

test('mcp tools：工具目录七件套——P1 只读四件 + P2 执行两件 + 等待汇报一件，description / inputSchema 齐全', () => {
  const tools = defineMcpTools({ cwd: '.' })
  const names = tools.map((t) => t.name)
  assert.deepEqual(names, [
    'smoke_list_flows', 'smoke_dry_run', 'smoke_read_report', 'smoke_read_events',
    'smoke_run_flow', 'smoke_wait_flow', 'smoke_feature_report',
  ])
  for (const tool of tools) {
    assert.equal(typeof tool.description, 'string')
    assert.ok(tool.description.length > 10)
    assert.equal(tool.inputSchema.type, 'object')
    assert.equal(typeof tool.handler, 'function')
  }
  const dryRun = tools.find((t) => t.name === 'smoke_dry_run')
  assert.deepEqual(dryRun.inputSchema.required, ['flow'])
  const runFlow = tools.find((t) => t.name === 'smoke_run_flow')
  assert.deepEqual(runFlow.inputSchema.required, ['flow'])
  const commonProps = ['params', 'headers', 'url', 'envLabel', 'envProfile', 'envFiles', 'skipPreflight', 'storageState']
  for (const prop of commonProps) {
    assert.ok(runFlow.inputSchema.properties[prop], 'smoke_run_flow 缺少入参 ' + prop)
    assert.ok(dryRun.inputSchema.properties[prop], 'smoke_dry_run 缺少入参 ' + prop)
  }
  assert.ok(runFlow.inputSchema.properties.reportName, 'smoke_run_flow 缺少 reportName')
  const wait = tools.find((t) => t.name === 'smoke_wait_flow')
  assert.deepEqual(Object.keys(wait.inputSchema.properties).sort(), ['flow', 'offset', 'path', 'pollIntervalMs', 'timeoutMs'])
  // V3 能力标记：只读工具带 annotations.readOnlyHint；会起浏览器 / 写盘的执行工具不带只读标
  for (const name of ['smoke_list_flows', 'smoke_read_report', 'smoke_read_events', 'smoke_wait_flow']) {
    const tool = tools.find((t) => t.name === name)
    assert.equal(tool.annotations && tool.annotations.readOnlyHint, true, name + ' 应标 readOnlyHint')
    assert.equal(tool.annotations.destructiveHint, false)
  }
  for (const name of ['smoke_dry_run', 'smoke_run_flow', 'smoke_feature_report']) {
    const tool = tools.find((t) => t.name === name)
    assert.equal(tool.annotations && tool.annotations.readOnlyHint, false, name + ' 不应标 readOnlyHint')
    assert.equal(tool.annotations.destructiveHint, false)
  }
  assert.equal(tools.find((t) => t.name === 'smoke_run_flow').annotations.openWorldHint, true)
  const feature = tools.find((t) => t.name === 'smoke_feature_report')
  assert.deepEqual(feature.inputSchema.required, ['feature'])
})

test('mcp tools：smoke_dry_run 端到端真 Edge testbed（离线）——mode dry-run 报告落盘并原样回传', async (t) => {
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
  const res = await dryRunFlow({ flow: 'mcp-probe' }, { cwd })
  assert.equal(res.exitCode, 0)
  assert.equal(res.address.path, 'smoke-out/mcp-probe.json')
  assert.equal(res.address.url, null)
  assert.match(res.address.fileUrl, /^file:\/\/\/.*mcp-probe\.json$/)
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

test('mcp tools：smoke_run_flow 参数校验（flow / adapter / 布尔开关 / repeat）', async (t) => {
  const cwd = tempDir(t)
  writeFile(cwd, 'scripts/flows/demo.json', { kind: 'smoke-flow', version: 1, name: 'demo', steps: [{ op: 'log', message: 'x' }] })
  writeFile(cwd, 'scripts/smoke-adapter.cjs', 'module.exports = {}')
  const state = makeRunState()
  const rejects = async (args, pattern) => {
    await assert.rejects(() => startRun(args, { cwd }, state), (err) => err instanceof McpToolError && pattern.test(err.message))
  }
  await rejects({}, /flow 名/)
  await rejects({ flow: '../x' }, /flow 名/)
  await rejects({ flow: 'missing' }, /flow 不存在/)
  await rejects({ flow: 'demo', adapter: '../a.cjs' }, /拒绝路径穿越/)
  await rejects({ flow: 'demo', adapter: 'scripts/nope.cjs' }, /适配器不存在/)
  await rejects({ flow: 'demo', report: 'yes' }, /report 需要布尔值/)
  await rejects({ flow: 'demo', video: 1 }, /video 需要布尔值/)
  await rejects({ flow: 'demo', repeat: 0 }, /repeat/)
  await rejects({ flow: 'demo', repeat: 1.5 }, /repeat/)
  await rejects({ flow: 'demo', stepInterval: -1 }, /stepInterval/)
  await rejects({ flow: 'demo', stepInterval: 1.5 }, /stepInterval/)
  await rejects({ flow: 'demo', requireSteps: 'yes' }, /requireSteps 需要布尔值/)
  await rejects({ flow: 'demo', steps: 'x' }, /steps 需要 cwd 内相对路径字符串数组/)
  await rejects({ flow: 'demo', steps: ['../x.steps.json'] }, /拒绝路径穿越/)
  await rejects({ flow: 'demo', steps: ['scripts/flows/a.json'] }, /只接受 \*\.steps\.json/)
  // 校验失败不产生 run 记录 / 不 spawn
  assert.equal(state.latestByFlow.size, 0)
})

test('mcp tools：smoke_feature_report 聚合功能清单（真 bin/feature.cjs 子进程）与参数校验', async (t) => {
  const cwd = tempDir(t)
  const PNG_BYTES = Buffer.from('89504e470d0a1a0a0000000d494844520000000100000001080600000' + '01f15c4890000000d49444154789c626001000000ffff03000006000557bfabd40000000049454e44ae426082', 'hex')
  for (const flow of ['point-1', 'point-2']) {
    fs.mkdirSync(path.join(cwd, 'smoke-out', flow), { recursive: true })
    fs.writeFileSync(path.join(cwd, 'smoke-out', flow, 'final.png'), PNG_BYTES)
    writeFile(cwd, `smoke-out/${flow}.json`, {
      kind: 'smoke-report', version: 1, flow, target: 'testbed', pass: true, env: false, mode: 'batch',
      envChecks: [], failedStep: null, steps: [], network: { total: 0, requests: [] }, consoleErrors: [],
      screenshots: [`smoke-out/${flow}/final.png`], trace: null, video: null, durationMs: 100,
    })
  }
  writeFile(cwd, 'scripts/flows/a.feature.json', {
    kind: 'smoke-feature', version: 1, name: 'A功能',
    points: [{ file: 'point-1', title: '功能点1' }, { file: 'point-2', title: '功能点2' }],
  })

  const ok = await aggregateFeature({ feature: 'a' }, { cwd })
  assert.equal(ok.exitCode, 0)
  assert.equal(ok.feature, 'A功能')
  assert.equal(ok.htmlPath, 'smoke-out/A功能.feature.html')
  assert.equal(ok.htmlAddress.path, 'smoke-out/A功能.feature.html')
  assert.match(ok.htmlAddress.fileUrl, /^file:\/\/\//)
  assert.equal(ok.pageBaseUrl, null)
  assert.equal(fs.existsSync(path.join(cwd, 'smoke-out', 'A功能.feature.html')), true)
  assert.equal(fs.existsSync(path.join(cwd, 'smoke-out', 'point-1.report.html')), true)

  // --out 自定义报告目录（cwd 内；报告要在这个目录里，特征同 bin/feature.cjs --out）
  fs.mkdirSync(path.join(cwd, 'reports', 'out'), { recursive: true })
  fs.cpSync(path.join(cwd, 'smoke-out'), path.join(cwd, 'reports', 'out'), { recursive: true })
  const outRes = await aggregateFeature({ feature: 'a', out: 'reports/out' }, { cwd })
  assert.equal(outRes.exitCode, 0)
  assert.equal(outRes.htmlPath, 'reports/out/A功能.feature.html')
  assert.equal(fs.existsSync(path.join(cwd, 'reports', 'out', 'A功能.feature.html')), true)

  // 缺功能点报告 → exitCode 1，stderr 列缺失 flow，不产 html
  fs.rmSync(path.join(cwd, 'smoke-out', 'point-2.json'))
  const missing = await aggregateFeature({ feature: 'a' }, { cwd })
  assert.equal(missing.exitCode, 1)
  assert.match(missing.stderr, /point-2/)

  const rejects = async (args, pattern) => {
    await assert.rejects(() => aggregateFeature(args, { cwd }), (err) => err instanceof McpToolError && pattern.test(err.message))
  }
  await rejects({}, /feature 名/)
  await rejects({ feature: '../x' }, /feature 名/)
  await rejects({ feature: 'nope' }, /功能清单不存在: scripts\/flows\/nope\.feature\.json/)
  await rejects({ feature: 'a', out: '../x' }, /拒绝路径穿越/)
  writeFile(cwd, 'scripts/flows/demo.json', { kind: 'smoke-flow', version: 1, name: 'demo', steps: [] })
  await rejects({ feature: 'demo' }, /功能清单不存在/)
  writeFile(cwd, 'scripts/flows/bad.feature.json', { kind: 'other' })
  await rejects({ feature: 'bad' }, /smoke-feature/)
})

test('mcp tools：read_events 关联后台 run 状态——未建事件流回空批 + run；非零退出无 done 带 logTail', (t) => {
  const cwd = tempDir(t)
  const logAbs = writeFile(cwd, 'smoke-out/demo.run.log', 'flow 校验失败: steps[0] 未知 op\n')
  const state = makeRunState()
  state.latestByFlow.set('demo', {
    runId: 'run-demo-x', flow: 'demo', pid: 4242, alive: true, exitCode: null,
    logAbs, logPath: 'smoke-out/demo.run.log', exitPromise: Promise.resolve(),
  })
  // 事件流还没建：返回空批次（不报错）并附 run 状态
  const r1 = readEvents({ flow: 'demo' }, { cwd }, state)
  assert.deepEqual(r1.events, [])
  assert.equal(r1.hasDone, false)
  assert.deepEqual(r1.run, { runId: 'run-demo-x', pid: 4242, alive: true, exitCode: null, logPath: 'smoke-out/demo.run.log' })

  // 进程非零退出、事件流仍未出现 done → run 带 logTail
  state.latestByFlow.get('demo').alive = false
  state.latestByFlow.get('demo').exitCode = 1
  writeFile(cwd, 'smoke-out/demo.live.jsonl', JSON.stringify({ kind: 'smoke-event', version: 1, flow: 'demo', ts: 1, type: 'started' }) + '\n')
  const r2 = readEvents({ flow: 'demo' }, { cwd }, state)
  assert.equal(r2.events.length, 1)
  assert.equal(r2.run.alive, false)
  assert.equal(r2.run.exitCode, 1)
  assert.match(r2.run.logTail, /flow 校验失败/)
})

test('mcp tools：read_report 等后台 run 落完报告——事件流已有 done 且 run 还活时先等子进程退出', async (t) => {
  const cwd = tempDir(t)
  writeFile(cwd, 'smoke-out/demo.live.jsonl', JSON.stringify({ kind: 'smoke-event', version: 1, flow: 'demo', ts: 1, type: 'done', pass: true }) + '\n')
  const state = makeRunState()
  let resolveExit
  const exitPromise = new Promise((resolve) => { resolveExit = resolve })
  const run = {
    runId: 'run-demo-y', flow: 'demo', pid: 4243, alive: true, exitCode: null,
    logAbs: path.join(cwd, 'smoke-out', 'demo.run.log'), logPath: 'smoke-out/demo.run.log', exitPromise,
  }
  state.latestByFlow.set('demo', run)
  // 模拟「done 已发、报告稍后才落盘、子进程随后退出」
  setTimeout(() => {
    fs.writeFileSync(path.join(cwd, 'smoke-out', 'demo.json'), JSON.stringify({ kind: 'smoke-report', pass: true }))
  }, 60)
  setTimeout(() => {
    run.alive = false
    run.exitCode = 0
    resolveExit({ code: 0 })
  }, 120)
  const res = await readReport({ flow: 'demo' }, { cwd }, state)
  assert.deepEqual(res.report, { kind: 'smoke-report', pass: true })
  assert.match(res.reportHtmlHint, /未找到同名 \.report\.html/)
})

test('mcp tools：smoke_run_flow 起跑前清掉同名旧产物（防轮询误读旧 done）；坏 flow 无 done 退出带 logTail', async (t) => {
  const cwd = tempDir(t)
  writeFile(cwd, 'scripts/smoke-adapter.cjs', 'module.exports = require(' + JSON.stringify(TESTBED_ADAPTER) + ')\n')
  writeFile(cwd, 'scripts/flows/bad-flow.json', {
    kind: 'smoke-flow', version: 1, name: 'bad-flow', target: 'testbed', steps: [{ op: 'not-an-op' }],
  })
  // 上一次 run 的残留产物（真机验收踩到的窗口：新 run 还没截断 .live.jsonl 时旧 done 仍在盘上）
  writeFile(cwd, 'smoke-out/bad-flow.live.jsonl', JSON.stringify({ kind: 'smoke-event', version: 1, flow: 'bad-flow', ts: 1, type: 'done', pass: true }) + '\n')
  writeFile(cwd, 'smoke-out/bad-flow.json', { kind: 'smoke-report', version: 1, pass: true })
  writeFile(cwd, 'smoke-out/bad-flow.report.html', '<html></html>')

  const state = makeRunState()
  const handle = await startRun({ flow: 'bad-flow', stepInterval: 30 }, { cwd }, state)
  assert.equal(handle.flow, 'bad-flow')
  assert.match(handle.hint, /未启用 report.*report: true/)
  assert.match(handle.command, /--step-interval 30/)
  assert.equal(fs.existsSync(path.join(cwd, 'smoke-out', 'bad-flow.live.jsonl')), false, '旧事件流应在起跑前清掉')
  assert.equal(fs.existsSync(path.join(cwd, 'smoke-out', 'bad-flow.json')), false, '旧报告应在起跑前清掉')
  assert.equal(fs.existsSync(path.join(cwd, 'smoke-out', 'bad-flow.report.html')), false)

  // 坏 flow 校验失败：子进程退出 1、不写事件流 / 报告；轮询拿到 run 非零退出 + logTail
  let chunk = null
  const deadline = Date.now() + 15000
  while (Date.now() < deadline) {
    chunk = readEvents({ flow: 'bad-flow' }, { cwd }, state)
    if (chunk.run && !chunk.run.alive) break
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  assert.equal(chunk.run.alive, false)
  assert.equal(chunk.run.exitCode, 1)
  assert.equal(chunk.events.length, 0)
  assert.equal(chunk.hasDone, false)
  assert.match(chunk.run.logTail, /flow 校验失败/)
  // 旧报告已清、新报告未产生：read_report 不返回旧报告
  await assert.rejects(
    () => readReport({ flow: 'bad-flow' }, { cwd }, state),
    (err) => err instanceof McpToolError && /报告不存在/.test(err.message),
  )
})

test('mcp tools：产物地址对象——fileUrl 恒有；reportState 起本机报告页服务给 http 地址且真能打开', async (t) => {
  const cwd = tempDir(t)
  writeFile(cwd, 'smoke-out/demo.json', { kind: 'smoke-report', pass: true })
  writeFile(cwd, 'smoke-out/demo.report.html', '<!doctype html><html>demo report</html>')
  writeFile(cwd, 'smoke-out/sub/final.png', Buffer.from([0x89, 0x50]))
  writeFile(cwd, 'reports/x.json', { hello: 1 })
  writeFile(cwd, 'scripts/flows/a.feature.json', {
    kind: 'smoke-feature', version: 1, name: 'A功能', points: [{ file: 'demo', title: '演示' }],
  })
  const reportState = createReportState({ cwd })
  t.after(() => reportState.close())

  const res = await readReport({ flow: 'demo' }, { cwd }, undefined, reportState)
  assert.match(reportState.baseUrl(), /^http:\/\/127\.0\.0\.1:\d+\/$/)
  assert.equal(res.pageBaseUrl, reportState.baseUrl())
  assert.equal(res.address.path, 'smoke-out/demo.json')
  assert.equal(res.address.absPath, path.join(cwd, 'smoke-out', 'demo.json'))
  assert.match(res.address.fileUrl, /^file:\/\/\//)
  assert.equal(res.address.url, reportState.baseUrl() + 'demo.json')
  assert.equal(res.reportHtml.path, 'smoke-out/demo.report.html')
  assert.equal(res.reportHtml.url, reportState.baseUrl() + 'demo.report.html')
  assert.equal(res.reportHtmlHint, null)
  // 地址真能打开：报告 JSON / HTML 报告 / 首页索引
  const jsonResp = await fetch(res.address.url)
  assert.equal(jsonResp.status, 200)
  assert.equal((await jsonResp.json()).pass, true)
  const htmlResp = await fetch(res.reportHtml.url)
  assert.equal(htmlResp.status, 200)
  assert.match(htmlResp.headers.get('content-type'), /text\/html/)
  assert.match(await htmlResp.text(), /demo report/)
  const indexResp = await fetch(res.pageBaseUrl)
  assert.equal(indexResp.status, 200)
  const indexHtml = await indexResp.text()
  // 首页 = 看板式报告列表（复用 dashboardHtml）：flow 行 + 报告↗ 直链单场景报告 HTML
  assert.match(indexHtml, /冒烟数据看板/)
  assert.match(indexHtml, /href="demo\.report\.html">报告↗/)
  assert.match(indexHtml, /✓ 通过/)

  // 功能报告也有可打开地址（中文文件名走 percent-encoding）
  const feature = await aggregateFeature({ feature: 'a' }, { cwd }, reportState)
  assert.equal(feature.exitCode, 0)
  assert.equal(feature.pageBaseUrl, reportState.baseUrl())
  assert.equal(feature.htmlAddress.url, reportState.baseUrl() + encodeURIComponent('A功能.feature.html'))
  const featureResp = await fetch(feature.htmlAddress.url)
  assert.equal(featureResp.status, 200)
  assert.match(await featureResp.text(), /A功能冒烟/)

  // listFlows 带报告页首页
  const list = await listFlows({}, { cwd }, reportState)
  assert.equal(list.pageBaseUrl, reportState.baseUrl())

  // 不在 smoke-out 下的 path：只给 fileUrl，不给 http url
  const outside = await readReport({ path: 'reports/x.json' }, { cwd }, undefined, reportState)
  assert.deepEqual(outside.report, { hello: 1 })
  assert.equal(outside.address.url, null)
  assert.equal(outside.reportHtml, null)
  assert.match(outside.reportHtmlHint, /未找到同名 \.report\.html/)
  assert.match(outside.address.fileUrl, /^file:\/\/\//)
})

test('mcp tools：V3 入参校验——params / headers / url / envLabel / reportName / envProfile / envFiles / skipPreflight / storageState', async (t) => {
  const cwd = tempDir(t)
  writeFile(cwd, 'scripts/flows/demo.json', { kind: 'smoke-flow', version: 1, name: 'demo', target: 'testbed', steps: [{ op: 'log', message: 'x' }] })
  writeFile(cwd, 'scripts/smoke-adapter.cjs', 'module.exports = {}')
  writeFile(cwd, '.env.test', 'X=1\n')
  writeFile(cwd, 'env.json', { params: { a: 'b' } })
  const state = makeRunState()
  const rejects = async (args, pattern) => {
    await assert.rejects(() => startRun(args, { cwd }, state), (err) => err instanceof McpToolError && pattern.test(err.message))
  }
  await rejects({ flow: 'demo', params: [] }, /params 需要/)
  await rejects({ flow: 'demo', params: { '1bad': 'x' } }, /合法变量名/)
  await rejects({ flow: 'demo', params: { a: { x: 1 } } }, /字符串 \/ 有限数字 \/ 布尔/)
  await rejects({ flow: 'demo', headers: 'x' }, /headers 需要/)
  await rejects({ flow: 'demo', headers: { 'Bad Name': 'v' } }, /头名非法/)
  await rejects({ flow: 'demo', headers: { 'X-A': '' } }, /非空字符串/)
  await rejects({ flow: 'demo', url: 'ftp://x' }, /http\(s\) 绝对 URL/)
  await rejects({ flow: 'demo', url: 'https://x.example.com', adapter: 'scripts/smoke-adapter.cjs' }, /不能同时给/)
  await rejects({ flow: 'demo', envLabel: '  ' }, /envLabel/)
  await rejects({ flow: 'demo', reportName: '../x' }, /reportName/)
  await rejects({ flow: 'demo', envProfile: '../x.json' }, /envProfile/)
  await rejects({ flow: 'demo', envProfile: 'nope.json' }, /envProfile 文件不存在/)
  await rejects({ flow: 'demo', envFiles: ['../.env'] }, /envFiles/)
  await rejects({ flow: 'demo', envFiles: ['nope.env'] }, /envFiles 文件不存在/)
  await rejects({ flow: 'demo', skipPreflight: 'yes' }, /skipPreflight 需要布尔值/)
  await rejects({ flow: 'demo', storageState: '../s.json' }, /storageState/)
  await rejects({ flow: 'demo', storageState: 'nope.json' }, /storageState 文件不存在/)
  // URL 形态 / storageState env 形态放行（不 spawn 到完成，仅确认参数层通过 → 进入 run 记录后再清理不可行，改用 dry_run 校验参数层）
  assert.equal(state.latestByFlow.size, 0)
  await assert.rejects(() => dryRunFlow({ flow: 'demo', url: 'https://x.example.com', adapter: 'scripts/smoke-adapter.cjs' }, { cwd }), (err) => err instanceof McpToolError && /不能同时给/.test(err.message))
  await assert.rejects(() => dryRunFlow({ flow: 'demo', params: { '1bad': 'x' } }, { cwd }), (err) => err instanceof McpToolError && /合法变量名/.test(err.message))
  await assert.rejects(() => dryRunFlow({ flow: 'demo', timeoutMs: 10 }, { cwd }), (err) => err instanceof McpToolError && /timeoutMs/.test(err.message))
})

test('mcp tools：V3 e2e——run_flow 带 params / headers / envFiles / envLabel / reportName + wait_flow 等到 done 并汇报', async (t) => {
  const cwd = tempDir(t)
  writeFile(cwd, 'scripts/smoke-adapter.cjs', 'module.exports = require(' + JSON.stringify(TESTBED_ADAPTER) + ')\n')
  writeFile(cwd, '.env.test', 'MCP_TOKEN=mcp-token-abc\n')
  writeFile(cwd, 'scripts/flows/mcp-gap-flow.json', {
    kind: 'smoke-flow', version: 1, name: 'mcp-gap-flow', target: 'testbed',
    steps: [
      { op: 'goto', path: '/fixture.html' },
      { op: 'evaluate', js: "async () => { const r = await fetch('/api/headers'); const j = await r.json(); document.querySelector('#title').textContent = (j.headers['authorization'] || 'none') + '|' + (j.headers['x-smoke-test'] || 'none') }" },
      { op: 'assert', target: '#title', text: 'Bearer mcp-token-abc|mcp-hdr' },
      { op: 'click', target: '#fetch-btn' },
      { op: 'request', urlPattern: '${apiPattern}', status: 200 },
      { op: 'screenshot', name: '${shotName}' },
    ],
  })
  const state = makeRunState()
  const handle = await startRun({
    flow: 'mcp-gap-flow',
    params: { apiPattern: '/api/echo', shotName: 'mcp-param-shot' },
    headers: { Authorization: 'Bearer env:MCP_TOKEN', 'X-Smoke-Test': 'mcp-hdr' },
    envFiles: ['.env.test'],
    envLabel: 'mcp-env',
    reportName: 'mcp-run-named',
    report: true,
  }, { cwd }, state)
  assert.equal(handle.reportBase, 'mcp-run-named')
  assert.equal(handle.reportName, 'mcp-run-named')
  assert.equal(handle.envLabel, 'mcp-env')
  assert.equal(handle.reportPath, 'smoke-out/mcp-run-named.json')
  assert.equal(handle.eventsPath, 'smoke-out/mcp-run-named.live.jsonl')
  assert.equal(handle.reportHtmlPath, 'smoke-out/mcp-run-named.report.html')
  assert.match(handle.command, /--param apiPattern=\/api\/echo/)
  assert.match(handle.command, /--env-label mcp-env/)
  assert.match(handle.command, /--report-name mcp-run-named/)
  assert.match(handle.command, /--env-file \.env\.test/)
  // V3 优化：命令回显里 --header 值打码（不出现明文 / env: 引用原值）
  assert.ok(handle.command.includes('Authorization: ***'), 'command 应打码 header 值: ' + handle.command)
  assert.equal(handle.command.includes('mcp-token-abc'), false)
  assert.equal(handle.command.includes('env:MCP_TOKEN'), false)

  const waited = await waitFlow({ flow: 'mcp-gap-flow', timeoutMs: 30000, pollIntervalMs: 100 }, { cwd }, state)
  assert.equal(waited.hasDone, true)
  assert.equal(waited.timedOut, false)
  assert.equal(waited.done.type, 'done')
  assert.equal(waited.done.pass, true)
  assert.equal(waited.report.pass, true)
  assert.equal(waited.report.env, false)
  assert.equal(waited.report.failedStep, null)
  assert.equal(waited.report.reportPath, 'smoke-out/mcp-run-named.json')
  assert.equal(waited.report.reportHtml.path, 'smoke-out/mcp-run-named.report.html')
  assert.equal(waited.report.reportHtmlHint, null)
  assert.ok(Array.isArray(waited.events) && waited.events.some((e) => e.type === 'step-start'))
  assert.ok(fs.existsSync(path.join(cwd, 'smoke-out', 'mcp-gap-flow', 'mcp-param-shot.png')), 'params 注入的 screenshot.name 应落盘')

  const reportRaw = fs.readFileSync(path.join(cwd, 'smoke-out', 'mcp-run-named.json'), 'utf8')
  const report = JSON.parse(reportRaw)
  assert.equal(report.reportName, 'mcp-run-named')
  assert.equal(report.envLabel, 'mcp-env')
  assert.deepEqual(report.extraHeaders, [
    { name: 'Authorization', value: '***' },
    { name: 'X-Smoke-Test', value: '***' },
  ])
  for (const secret of ['mcp-token-abc', 'mcp-hdr']) {
    assert.equal(reportRaw.includes(secret), false, '报告不得出现明文 ' + secret)
  }
  const liveRaw = fs.readFileSync(path.join(cwd, 'smoke-out', 'mcp-run-named.live.jsonl'), 'utf8')
  assert.equal(liveRaw.includes('mcp-token-abc'), false)

  // reportName 改基名后，按 flow 名读事件流 / 报告仍能通过 tracked run 回查
  const eventsByFlow = readEvents({ flow: 'mcp-gap-flow' }, { cwd }, state)
  assert.equal(eventsByFlow.path, 'smoke-out/mcp-run-named.live.jsonl')
  assert.equal(eventsByFlow.hasDone, true)
  const reportByFlow = await readReport({ flow: 'mcp-gap-flow' }, { cwd }, state)
  assert.equal(reportByFlow.path, 'smoke-out/mcp-run-named.json')
  assert.equal(reportByFlow.report.pass, true)
})

test('mcp tools：smoke_wait_flow 超时返回 timedOut + nextOffset，可续等；无 tracked run 时读已有事件流', async (t) => {
  const cwd = tempDir(t)
  writeFile(cwd, 'scripts/smoke-adapter.cjs', 'module.exports = require(' + JSON.stringify(TESTBED_ADAPTER) + ')\n')
  writeFile(cwd, 'scripts/flows/slow-wait.json', {
    kind: 'smoke-flow', version: 1, name: 'slow-wait', target: 'testbed',
    steps: [{ op: 'goto', path: '/fixture.html?quiet=1' }, { op: 'sleep', ms: 1200 }],
  })
  const state = makeRunState()
  await startRun({ flow: 'slow-wait' }, { cwd }, state)
  const first = await waitFlow({ flow: 'slow-wait', timeoutMs: 1000, pollIntervalMs: 1000 }, { cwd }, state)
  assert.equal(first.timedOut, true)
  assert.equal(first.hasDone, false)
  assert.match(first.next, /offset=/)
  const second = await waitFlow({ flow: 'slow-wait', offset: first.nextOffset, timeoutMs: 10000, pollIntervalMs: 100 }, { cwd }, state)
  assert.equal(second.hasDone, true)
  assert.equal(second.timedOut, false)
  assert.equal(second.report.pass, true)
  assert.ok(second.nextOffset >= first.nextOffset)

  // 无 tracked run：已有事件流文件也能等（外部 CLI 写入场景）
  const cwd2 = tempDir(t)
  writeFile(cwd2, 'smoke-out/ext-flow.live.jsonl', JSON.stringify({ kind: 'smoke-event', version: 1, flow: 'ext-flow', ts: 1, type: 'started' }) + '\n' + JSON.stringify({ kind: 'smoke-event', version: 1, flow: 'ext-flow', ts: 2, type: 'done', pass: false, env: false, failedStep: 0, durationMs: 5 }) + '\n')
  writeFile(cwd2, 'smoke-out/ext-flow.json', { kind: 'smoke-report', version: 1, pass: false, env: false, failedStep: 0, durationMs: 5 })
  const ext = await waitFlow({ flow: 'ext-flow', pollIntervalMs: 50 }, { cwd: cwd2 }, makeRunState())
  assert.equal(ext.hasDone, true)
  assert.equal(ext.done.pass, false)
  assert.equal(ext.events.length, 2)
  assert.equal(ext.report.pass, false)
  assert.equal(ext.report.failedStep, 0)
  assert.equal(ext.report.reportPath, 'smoke-out/ext-flow.json')
  await assert.rejects(() => waitFlow({ flow: 'nope' }, { cwd: cwd2 }, makeRunState()), (err) => err instanceof McpToolError && /事件流不存在/.test(err.message))
})

test('mcp tools：smoke_wait_flow 异常退出提前返回带 logTail；参数校验', async (t) => {
  const cwd = tempDir(t)
  writeFile(cwd, 'scripts/smoke-adapter.cjs', 'module.exports = require(' + JSON.stringify(TESTBED_ADAPTER) + ')\n')
  writeFile(cwd, 'scripts/flows/wait-bad.json', { kind: 'smoke-flow', version: 1, name: 'wait-bad', target: 'testbed', steps: [{ op: 'not-an-op' }] })
  const state = makeRunState()
  await startRun({ flow: 'wait-bad' }, { cwd }, state)
  const t0 = Date.now()
  const res = await waitFlow({ flow: 'wait-bad', timeoutMs: 15000, pollIntervalMs: 50 }, { cwd }, state)
  assert.equal(res.timedOut, false)
  assert.equal(res.hasDone, false)
  assert.equal(res.run.alive, false)
  assert.equal(res.run.exitCode, 1)
  assert.match(res.run.logTail, /flow 校验失败/)
  assert.ok(Date.now() - t0 < 10000, '异常退出应提前返回，不等满超时')
  assert.equal(res.report, undefined)

  const rejects = (args, pattern) => assert.rejects(() => waitFlow(args, { cwd }, state), (err) => err instanceof McpToolError && pattern.test(err.message))
  await rejects({}, /需要 flow/)
  await rejects({ flow: 'x', path: 'smoke-out/x.live.jsonl' }, /只能给一个/)
  await rejects({ flow: 'wait-bad', offset: -1 }, /offset/)
  await rejects({ flow: 'wait-bad', timeoutMs: 500 }, /timeoutMs/)
  await rejects({ flow: 'wait-bad', timeoutMs: 999999 }, /timeoutMs/)
  await rejects({ flow: 'wait-bad', pollIntervalMs: 10 }, /pollIntervalMs/)
  await rejects({ flow: 'wait-bad', pollIntervalMs: 9999 }, /pollIntervalMs/)
})

test('mcp tools：smoke_dry_run 带 params / headers / envLabel 走 CLI 新入参（inline ${var} 插值生效）', async (t) => {
  const cwd = tempDir(t)
  writeFile(cwd, 'scripts/smoke-adapter.cjs', 'module.exports = require(' + JSON.stringify(TESTBED_ADAPTER) + ')\n')
  writeFile(cwd, 'scripts/flows/dry-param.json', {
    kind: 'smoke-flow', version: 1, name: 'dry-param', target: 'testbed',
    steps: [
      { op: 'goto', path: '/fixture.html?quiet=1&case=${caseId}' },
      { op: 'wait', target: '#title' },
      { op: 'screenshot', name: '${shot}' },
    ],
  })
  const res = await dryRunFlow({ flow: 'dry-param', params: { caseId: 'c1', shot: 'dry-param-shot' }, headers: { 'X-Smoke-Test': 'dry-hdr' }, envLabel: 'dry-env' }, { cwd })
  assert.equal(res.exitCode, 0)
  assert.equal(res.report.mode, 'dry-run')
  assert.equal(res.report.pass, true)
  assert.equal(res.report.envLabel, 'dry-env')
  assert.deepEqual(res.report.extraHeaders, [{ name: 'X-Smoke-Test', value: '***' }])
})


test('mcp tools：smoke_wait_flow 事件超上限被截断时仍从事件流尾部取回 done 摘要', async (t) => {
  const cwd = tempDir(t)
  const many = []
  for (let i = 0; i < 5000; i += 1) {
    many.push(JSON.stringify({ kind: 'smoke-event', version: 1, flow: 'many-events', ts: i, type: 'step-start', stepIndex: i, totalSteps: 5001, op: 'log', phase: 'steps' }))
  }
  many.push(JSON.stringify({ kind: 'smoke-event', version: 1, flow: 'many-events', ts: 9999, type: 'done', pass: true, env: false, failedStep: null, durationMs: 12 }))
  writeFile(cwd, 'smoke-out/many-events.live.jsonl', many.join('\n') + '\n')
  writeFile(cwd, 'smoke-out/many-events.json', { kind: 'smoke-report', version: 1, pass: true, env: false, failedStep: null, durationMs: 12 })
  const res = await waitFlow({ flow: 'many-events', pollIntervalMs: 50 }, { cwd }, makeRunState())
  assert.equal(res.hasDone, true)
  assert.equal(res.events.length, 5000)
  assert.equal(res.done.type, 'done')
  assert.equal(res.done.pass, true, 'done 摘要应来自尾部兜底读取，而非空占位')
  assert.equal(res.report.pass, true)
})

test('mcp tools：不同 flow 可同时后台跑（各自句柄与产物互不干扰），同一 flow 并发被拒', async (t) => {
  const cwd = tempDir(t)
  writeFile(cwd, 'scripts/smoke-adapter.cjs', 'module.exports = require(' + JSON.stringify(TESTBED_ADAPTER) + ')\n')
  writeFile(cwd, 'scripts/flows/par-a.json', {
    kind: 'smoke-flow', version: 1, name: 'par-a', target: 'testbed',
    steps: [{ op: 'goto', path: '/fixture.html?quiet=1' }, { op: 'sleep', ms: 700 }],
  })
  writeFile(cwd, 'scripts/flows/par-b.json', {
    kind: 'smoke-flow', version: 1, name: 'par-b', target: 'testbed',
    steps: [{ op: 'goto', path: '/fixture.html?quiet=1' }, { op: 'sleep', ms: 700 }],
  })
  const state = makeRunState()
  const handleA = await startRun({ flow: 'par-a' }, { cwd }, state)
  const handleB = await startRun({ flow: 'par-b' }, { cwd }, state)
  assert.notEqual(handleA.runId, handleB.runId)
  assert.equal(handleA.eventsPath, 'smoke-out/par-a.live.jsonl')
  assert.equal(handleB.eventsPath, 'smoke-out/par-b.live.jsonl')
  assert.equal(state.latestByFlow.get('par-a').alive, true, 'A 在 B 启动时仍应存活（真并行）')
  assert.equal(state.latestByFlow.get('par-b').alive, true)
  // 同一 flow 并发被拒
  await assert.rejects(
    () => startRun({ flow: 'par-a' }, { cwd }, state),
    (err) => err instanceof McpToolError && /已有后台 run 在跑/.test(err.message),
  )
  const [resA, resB] = await Promise.all([
    waitFlow({ flow: 'par-a', timeoutMs: 30000, pollIntervalMs: 100 }, { cwd }, state),
    waitFlow({ flow: 'par-b', timeoutMs: 30000, pollIntervalMs: 100 }, { cwd }, state),
  ])
  assert.equal(resA.hasDone, true)
  assert.equal(resB.hasDone, true)
  assert.equal(resA.report.pass, true)
  assert.equal(resB.report.pass, true)
  assert.equal(resA.report.reportPath, 'smoke-out/par-a.json')
  assert.equal(resB.report.reportPath, 'smoke-out/par-b.json')
  assert.ok(fs.existsSync(path.join(cwd, 'smoke-out', 'par-a.json')))
  assert.ok(fs.existsSync(path.join(cwd, 'smoke-out', 'par-b.json')))
})
