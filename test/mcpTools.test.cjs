'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const http = require('node:http')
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
  probeNow,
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
  assert.equal(flowOutFile(cwd, 'ok', '.json').rel, 'smoke-out/tmp/ok/ok.json')
  assert.equal(flowOutFile(cwd, 'ok', '.live.jsonl').rel, 'smoke-out/tmp/ok/ok.live.jsonl')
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
  writeFile(cwd, 'smoke-out/tmp/b-flow/b-flow.json', { kind: 'smoke-report', version: 1, pass: false, env: false, mode: 'batch', failedStep: 1, durationMs: 1234 })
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
  writeFile(cwd, 'smoke-out/tmp/demo/demo.json', report)
  writeFile(cwd, 'reports/x.json', { hello: 1 })

  const byFlow = await readReport({ flow: 'demo' }, { cwd })
  assert.equal(byFlow.path, 'smoke-out/tmp/demo/demo.json')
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
  await rejects({ flow: 'missing' }, /报告不存在: smoke-out\/tmp\/missing\/missing\.json/)
  await rejects({ path: 'reports/none.json' }, /文件不存在/)
  // 非 JSON / 超大文件
  writeFile(cwd, 'smoke-out/tmp/bad/bad.json', '{broken')
  await rejects({ flow: 'bad' }, /不是合法 JSON/)
  writeFile(cwd, 'smoke-out/tmp/big/big.json', 'x'.repeat(5 * 1024 * 1024 + 10))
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
  writeFile(cwd, 'smoke-out/tmp/demo/demo.live.jsonl', line1 + line2.slice(0, 10))
  const abs = path.join(cwd, 'smoke-out/tmp/demo/demo.live.jsonl')

  // 第一次：只有第一条是完整行（第二条半行留到下次）
  const r1 = readEvents({ flow: 'demo' }, { cwd })
  assert.equal(r1.path, 'smoke-out/tmp/demo/demo.live.jsonl')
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

test('mcp tools：工具目录八件套——P1 只读四件 + P2 执行两件 + 等待汇报一件 + 探针一件，description / inputSchema 齐全', () => {
  const tools = defineMcpTools({ cwd: '.' })
  const names = tools.map((t) => t.name)
  assert.deepEqual(names, [
    'smoke_list_flows', 'smoke_dry_run', 'smoke_read_report', 'smoke_read_events',
    'smoke_run_flow', 'smoke_wait_flow', 'smoke_feature_report', 'smoke_probe',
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
  for (const name of ['smoke_dry_run', 'smoke_run_flow', 'smoke_feature_report', 'smoke_probe']) {
    const tool = tools.find((t) => t.name === name)
    assert.equal(tool.annotations && tool.annotations.readOnlyHint, false, name + ' 不应标 readOnlyHint')
    assert.equal(tool.annotations.destructiveHint, false)
  }
  assert.equal(tools.find((t) => t.name === 'smoke_run_flow').annotations.openWorldHint, true)
  assert.equal(tools.find((t) => t.name === 'smoke_probe').annotations.openWorldHint, true)
  const feature = tools.find((t) => t.name === 'smoke_feature_report')
  assert.deepEqual(feature.inputSchema.required, ['feature'])
  // smoke_probe：url / flow 二选一，schema 无 required；产物目录不暴露入参
  const probe = tools.find((t) => t.name === 'smoke_probe')
  assert.equal(probe.inputSchema.required, undefined)
  assert.deepEqual(Object.keys(probe.inputSchema.properties).sort(), ['flow', 'headers', 'settleMs', 'skipPreflight', 'timeoutMs', 'url'])
  assert.equal(probe.inputSchema.properties.outDir, undefined)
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
  assert.equal(res.address.path, 'smoke-out/tmp/mcp-probe/mcp-probe.json')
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
  const onDisk = JSON.parse(fs.readFileSync(path.join(cwd, 'smoke-out', 'tmp', 'mcp-probe', 'mcp-probe.json'), 'utf8'))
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
    writeFile(cwd, `smoke-out/${flow}/${flow}.json`, {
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
  assert.equal(ok.htmlPath, 'smoke-out/A功能/A功能.feature.html')
  assert.equal(ok.htmlAddress.path, 'smoke-out/A功能/A功能.feature.html')
  assert.match(ok.htmlAddress.fileUrl, /^file:\/\/\//)
  assert.equal(ok.pageBaseUrl, null)
  assert.equal(fs.existsSync(path.join(cwd, 'smoke-out', 'A功能', 'A功能.feature.html')), true)
  assert.equal(fs.existsSync(path.join(cwd, 'smoke-out', 'point-1', 'point-1.report.html')), true)

  // --out 自定义报告目录（cwd 内；报告要在这个目录里，特征同 bin/feature.cjs --out）
  fs.mkdirSync(path.join(cwd, 'reports', 'out'), { recursive: true })
  fs.cpSync(path.join(cwd, 'smoke-out'), path.join(cwd, 'reports', 'out'), { recursive: true })
  const outRes = await aggregateFeature({ feature: 'a', out: 'reports/out' }, { cwd })
  assert.equal(outRes.exitCode, 0)
  assert.equal(outRes.htmlPath, 'reports/out/A功能/A功能.feature.html')
  assert.equal(fs.existsSync(path.join(cwd, 'reports', 'out', 'A功能', 'A功能.feature.html')), true)

  // 缺功能点报告 → exitCode 1，stderr 列缺失 flow，不产 html
  fs.rmSync(path.join(cwd, 'smoke-out', 'point-2', 'point-2.json'))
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
  const logAbs = writeFile(cwd, 'smoke-out/tmp/demo/demo.run.log', 'flow 校验失败: steps[0] 未知 op\n')
  const state = makeRunState()
  state.latestByFlow.set('demo', {
    runId: 'run-demo-x', flow: 'demo', pid: 4242, alive: true, exitCode: null,
    logAbs, logPath: 'smoke-out/tmp/demo/demo.run.log', exitPromise: Promise.resolve(),
  })
  // 事件流还没建：返回空批次（不报错）并附 run 状态
  const r1 = readEvents({ flow: 'demo' }, { cwd }, state)
  assert.deepEqual(r1.events, [])
  assert.equal(r1.hasDone, false)
  assert.deepEqual(r1.run, { runId: 'run-demo-x', pid: 4242, alive: true, exitCode: null, logPath: 'smoke-out/tmp/demo/demo.run.log' })

  // 进程非零退出、事件流仍未出现 done → run 带 logTail
  state.latestByFlow.get('demo').alive = false
  state.latestByFlow.get('demo').exitCode = 1
  writeFile(cwd, 'smoke-out/tmp/demo/demo.live.jsonl', JSON.stringify({ kind: 'smoke-event', version: 1, flow: 'demo', ts: 1, type: 'started' }) + '\n')
  const r2 = readEvents({ flow: 'demo' }, { cwd }, state)
  assert.equal(r2.events.length, 1)
  assert.equal(r2.run.alive, false)
  assert.equal(r2.run.exitCode, 1)
  assert.match(r2.run.logTail, /flow 校验失败/)
})

test('mcp tools：read_report 等后台 run 落完报告——事件流已有 done 且 run 还活时先等子进程退出', async (t) => {
  const cwd = tempDir(t)
  writeFile(cwd, 'smoke-out/tmp/demo/demo.live.jsonl', JSON.stringify({ kind: 'smoke-event', version: 1, flow: 'demo', ts: 1, type: 'done', pass: true }) + '\n')
  const state = makeRunState()
  let resolveExit
  const exitPromise = new Promise((resolve) => { resolveExit = resolve })
  const run = {
    runId: 'run-demo-y', flow: 'demo', pid: 4243, alive: true, exitCode: null,
    logAbs: path.join(cwd, 'smoke-out', 'tmp', 'demo', 'demo.run.log'), logPath: 'smoke-out/tmp/demo/demo.run.log', exitPromise,
  }
  state.latestByFlow.set('demo', run)
  // 模拟「done 已发、报告稍后才落盘、子进程随后退出」
  setTimeout(() => {
    fs.writeFileSync(path.join(cwd, 'smoke-out', 'tmp', 'demo', 'demo.json'), JSON.stringify({ kind: 'smoke-report', pass: true }))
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
  writeFile(cwd, 'smoke-out/tmp/bad-flow/bad-flow.live.jsonl', JSON.stringify({ kind: 'smoke-event', version: 1, flow: 'bad-flow', ts: 1, type: 'done', pass: true }) + '\n')
  writeFile(cwd, 'smoke-out/tmp/bad-flow/bad-flow.json', { kind: 'smoke-report', version: 1, pass: true })
  writeFile(cwd, 'smoke-out/tmp/bad-flow/bad-flow.report.html', '<html></html>')

  const state = makeRunState()
  const handle = await startRun({ flow: 'bad-flow', stepInterval: 30 }, { cwd }, state)
  assert.equal(handle.flow, 'bad-flow')
  assert.match(handle.hint, /未启用 report.*report: true/)
  assert.match(handle.command, /--step-interval 30/)
  assert.equal(fs.existsSync(path.join(cwd, 'smoke-out', 'tmp', 'bad-flow', 'bad-flow.live.jsonl')), false, '旧事件流应在起跑前清掉')
  assert.equal(fs.existsSync(path.join(cwd, 'smoke-out', 'tmp', 'bad-flow', 'bad-flow.json')), false, '旧报告应在起跑前清掉')
  assert.equal(fs.existsSync(path.join(cwd, 'smoke-out', 'tmp', 'bad-flow', 'bad-flow.report.html')), false)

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
  writeFile(cwd, 'smoke-out/tmp/demo/demo.json', { kind: 'smoke-report', pass: true })
  writeFile(cwd, 'smoke-out/tmp/demo/demo.report.html', '<!doctype html><html>demo report</html>')
  writeFile(cwd, 'smoke-out/tmp/demo/final.png', Buffer.from([0x89, 0x50]))
  writeFile(cwd, 'reports/x.json', { hello: 1 })
  writeFile(cwd, 'scripts/flows/a.feature.json', {
    kind: 'smoke-feature', version: 1, name: 'A功能', points: [{ file: 'demo', title: '演示' }],
  })
  const reportState = createReportState({ cwd })
  t.after(() => reportState.close())

  const res = await readReport({ flow: 'demo' }, { cwd }, undefined, reportState)
  assert.match(reportState.baseUrl(), /^http:\/\/127\.0\.0\.1:\d+\/$/)
  assert.equal(res.pageBaseUrl, reportState.baseUrl())
  assert.equal(res.address.path, 'smoke-out/tmp/demo/demo.json')
  assert.equal(res.address.absPath, path.join(cwd, 'smoke-out', 'tmp', 'demo', 'demo.json'))
  assert.match(res.address.fileUrl, /^file:\/\/\//)
  assert.equal(res.address.url, reportState.baseUrl() + 'tmp/demo/demo.json')
  assert.equal(res.reportHtml.path, 'smoke-out/tmp/demo/demo.report.html')
  assert.equal(res.reportHtml.url, reportState.baseUrl() + 'tmp/demo/demo.report.html')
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
  assert.match(indexHtml, /href="tmp\/demo\/demo\.report\.html">报告↗/)
  assert.match(indexHtml, /✓ 通过/)

  // 功能报告也有可打开地址（中文文件名走 percent-encoding）
  const feature = await aggregateFeature({ feature: 'a' }, { cwd }, reportState)
  assert.equal(feature.exitCode, 0)
  assert.equal(feature.pageBaseUrl, reportState.baseUrl())
  assert.equal(feature.htmlAddress.url, reportState.baseUrl() + encodeURIComponent('A功能') + '/' + encodeURIComponent('A功能.feature.html'))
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

test('mcp tools：smoke_probe 参数白名单——url/flow 二选一、超时上下限、headers 校验（不触浏览器先拦）', async (t) => {
  const cwd = tempDir(t)
  const rejects = async (args, pattern) => {
    await assert.rejects(() => probeNow(args, { cwd }, undefined), (err) => err instanceof McpToolError && pattern.test(err.message))
  }
  await rejects({}, /url 与 flow 必须二选一/)
  await rejects({ url: 'http://a', flow: 'demo' }, /url 与 flow 必须二选一/)
  await rejects({ url: 'ftp://x' }, /url 必须是 http\(s\) 绝对 URL/)
  await rejects({ url: 'env:NOT_DEFINED_ANYWHERE_XYZ' }, /环境变量未定义|环境配置/)
  await rejects({ flow: 'missing' }, /flow 不存在/)
  await rejects({ url: 'http://a', timeoutMs: 0 }, /timeoutMs/)
  await rejects({ url: 'http://a', timeoutMs: 999999 }, /timeoutMs/)
  await rejects({ url: 'http://a', settleMs: -1 }, /settleMs/)
  await rejects({ url: 'http://a', headers: { 'bad name': 'v' } }, /头名非法/)
  await rejects({ url: 'http://a', skipPreflight: 'yes' }, /skipPreflight/)
})

test('mcp tools：smoke_probe 端到端真 Edge（本地 http fixture）——url 与 flow 起探、精简索引与产物地址', async (t) => {
  // 本地 fixture 页：与 probe.test.cjs 同款最小可探页（text 输入 / select / tab / 表格）
  const html = '<!doctype html><html><head><title>probe mcp fixture</title></head><body>'
    + '<form><input type="text" id="user" placeholder="用户名"><select id="city"><option>北京</option></select>'
    + '<button type="submit">登 录</button></form>'
    + '<div role="tablist"><button role="tab">概览</button><button role="tab">明细</button></div>'
    + '<table id="tbl"><thead><tr><th>名称</th></tr></thead><tbody><tr><td>a</td></tr></tbody></table>'
    + '</body></html>'
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end(html)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const baseUrl = 'http://127.0.0.1:' + server.address().port + '/app.html'

  const cwd = tempDir(t)
  writeFile(cwd, 'scripts/flows/mcp-probe-src.json', { kind: 'smoke-flow', version: 1, name: 'mcp-probe-src', baseUrl, target: 'probe', steps: [] })
  const res = await probeNow({ url: baseUrl, skipPreflight: true, settleMs: 0 }, { cwd }, undefined)
  assert.equal(res.ok, true)
  assert.equal(res.title, 'probe mcp fixture')
  assert.match(res.probePath.path, /^smoke-out\/probe\/.+\.probe\.json$/)
  assert.match(res.stepsPath.path, /^smoke-out\/probe\/.+\.steps\.json$/)
  assert.ok(fs.existsSync(path.join(cwd, res.probePath.path)))
  assert.ok(fs.existsSync(path.join(cwd, res.stepsPath.path)))
  assert.equal(res.pageBaseUrl, null) // 没传 reportState → 不起报告页服务
  assert.ok(Array.isArray(res.nodes) && res.nodes.length > 0, '应有物化节点索引')
  for (const node of res.nodes.slice(0, 3)) {
    assert.ok(node.name && node.recipeId && node.patternId, '节点索引带 name / recipeId / patternId')
  }
  assert.ok(Array.isArray(res.patterns) && res.patterns.length > 0)
  for (const p of res.patterns) {
    assert.ok(p.id && p.confidence && Array.isArray(p.recipes), 'patterns 摘要带 id / confidence / recipes')
    assert.equal(typeof p.matchCount, 'number')
    assert.ok(!('matches' in p), '不回传原始 matches 证据（防塞爆上下文）')
  }
  assert.match(res.hint, /smoke_dry_run/)

  // flow 起探：借 flow.baseUrl；产物名按 host+port 区分（同 host 同端口同 slug 会覆盖，换 slug 验证第二份产物）
  const res2 = await probeNow({ flow: 'mcp-probe-src', skipPreflight: true, settleMs: 0 }, { cwd }, undefined)
  assert.equal(res2.ok, true)
  assert.equal(res2.url, baseUrl)
  // 无 baseUrl 的 flow → 用法错误
  writeFile(cwd, 'scripts/flows/mcp-probe-nobase.json', { kind: 'smoke-flow', version: 1, name: 'mcp-probe-nobase', target: 'probe', steps: [] })
  await assert.rejects(() => probeNow({ flow: 'mcp-probe-nobase', skipPreflight: true }, { cwd }, undefined), (err) => err instanceof McpToolError && /没有 baseUrl/.test(err.message))
})
