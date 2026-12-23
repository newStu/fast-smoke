'use strict'
// testbed 分片 2/4：功能面（mock / locale / trace / stalled / dry-run / upload / iframe）。
// P1 分片并行拆分（提速方案）：内容与顺序原样搬自 testbed.test.cjs，行为零变化。
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { runFlow } = require('../dist/src/engine.cjs')
const { testbedAdapter, runTestbed } = require('../test-support/testbedHelper.cjs')

test('mock-fulfill：fulfill 伪造响应 → clear 恢复真实响应（网络记录仍分层捕获）', async (t) => {
  const { report, exitCode } = await runTestbed(t, 'mock-fulfill')
  assert.equal(exitCode, 0, JSON.stringify(report.steps.filter((s) => !s.ok)))
  assert.equal(report.pass, true)
  assert.equal(report.steps.find((s) => s.op === 'mock').detail, 'mock fulfill /api/mock-target 200')
  const mocked = report.network.requests.find((r) => r.url.includes('/api/mock-target'))
  assert.ok(mocked, 'mock 请求仍进网络捕获清单: ' + JSON.stringify(report.network.requests))
  assert.equal(mocked.status, 200)
  assert.equal(mocked.count, 2)
})

test('mock-abort：abort 拦截 → 页面 fetch 失败走错误态', async (t) => {
  const { report, exitCode } = await runTestbed(t, 'mock-abort')
  assert.equal(exitCode, 0, JSON.stringify(report.steps.filter((s) => !s.ok)))
  assert.equal(report.pass, true)
  assert.equal(report.steps.find((s) => s.op === 'mock').detail, 'mock abort /api/mock-target')
  const failedReq = report.network.requests.find((r) => r.url.includes('/api/mock-target'))
  assert.ok(failedReq, '失败请求也记录: ' + JSON.stringify(report.network.requests))
  assert.equal(failedReq.status, 0)
})

test('mock bodyFile：按 cwd 读文件伪造 JSON 响应（Content-Type 由扩展名推导）', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-mock-body-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  fs.writeFileSync(path.join(tmp, 'mock-body.json'), JSON.stringify({ title: '文件标题' }))
  const flow = {
    kind: 'smoke-flow',
    version: 1,
    name: 'mock-bodyfile',
    target: 'testbed',
    steps: [
      { op: 'goto', path: '/fixture.html' },
      { op: 'wait', target: '#mock-btn', timeout: 2000 },
      { op: 'mock', urlPattern: '/api/mock-target', action: 'fulfill', bodyFile: 'mock-body.json' },
      { op: 'click', target: 'text=加载伪数据' },
      { op: 'wait', target: 'text=data:文件标题', timeout: 2000 },
      { op: 'assert', target: '#mock-result', text: 'data:文件标题' },
    ],
  }
  const result = await runFlow(flow, {
    adapter: testbedAdapter,
    cwd: tmp,
    outDir: path.join(tmp, 'smoke-out'),
    stream: null,
    heartbeatMs: 0,
    retryDelayMs: 5,
  })
  assert.equal(result.exitCode, 0, JSON.stringify(result.report.steps.filter((s) => !s.ok)))
  assert.equal(result.report.pass, true)
})

test('locale 锁：flow.locale 经 adapter.castLocale 在 steps 前生效（reload 后读新语言）', async (t) => {
  const { report, exitCode } = await runTestbed(t, 'locale')
  assert.equal(exitCode, 0, JSON.stringify(report.steps.filter((s) => !s.ok)))
  assert.equal(report.pass, true)
  const assertStep = report.steps.find((s) => s.op === 'assert')
  assert.equal(assertStep.ok, true)
})

test('trace：flow.trace 产 smoke-out/<name>/trace.zip，路径写进报告与 done 事件', async (t) => {
  const { tmp, report, exitCode, events } = await runTestbed(t, 'trace')
  assert.equal(exitCode, 0, JSON.stringify(report.steps.filter((s) => !s.ok)))
  assert.equal(report.trace, 'smoke-out/trace/trace.zip')
  const zip = path.join(tmp, report.trace)
  assert.ok(fs.existsSync(zip), 'trace.zip 应存在')
  assert.ok(fs.statSync(zip).size > 0)
  const done = events.find((e) => e.type === 'done')
  assert.equal(done.trace, 'smoke-out/trace/trace.zip')
})

test('stalled-batch：batch 模式下长时间无进展发 stalled 事件并记入报告，不打断流程', async (t) => {
  const { report, exitCode, events } = await runTestbed(t, 'stalled-batch')
  assert.equal(exitCode, 0, JSON.stringify(report.steps.filter((s) => !s.ok)))
  assert.equal(report.pass, true)
  assert.ok(Array.isArray(report.stalled) && report.stalled.length >= 1, JSON.stringify(report.stalled))
  const stall = report.stalled[0]
  assert.equal(stall.op, 'sleep')
  assert.equal(stall.stepIndex, 1)
  assert.ok(stall.snapshot && typeof stall.snapshot.url === 'string')
  assert.ok(stall.snapshot.visibleSummary.length > 0)
  assert.ok(stall.snapshot.screenshot.startsWith('smoke-out/stalled-batch/stall-step'))
  assert.equal(report.steps[1].stalled, true)
  const stallEvent = events.find((e) => e.type === 'stalled')
  assert.ok(stallEvent)
  assert.equal(stallEvent.stepIndex, 1)
  assert.equal(stallEvent.op, 'sleep')
  assert.ok(stallEvent.snapshot && stallEvent.snapshot.step === 1)
})

test('dry-run：found visible + pending (loading)，只找不点、只读 op 照常、pass 仅代表选择器校验通过', async (t) => {
  const { tmp, report, exitCode, events } = await runTestbed(t, 'dry-run-loading', { mode: 'dry-run' })
  assert.equal(exitCode, 0, JSON.stringify(report.steps.filter((s) => !s.ok)))
  assert.equal(report.mode, 'dry-run')
  assert.equal(report.pass, true)
  assert.equal(report.steps[1].detail, 'would click: found 1 (visible)')
  assert.equal(report.steps[1].dryRun.classification, 'found')
  assert.match(report.steps[2].detail, /pending \(loading\): click 0 matches for #no-such-target/)
  assert.equal(report.steps[2].dryRun.classification, 'pending')
  assert.equal(report.pending.length, 1)
  assert.equal(report.pending[0].index, 2)
  assert.equal(report.pending[0].classification, 'loading')
  // 只读 screenshot 照常执行
  assert.ok(report.screenshots.includes('smoke-out/dry-run-loading/dry-run-shot.png'))
  assert.ok(fs.existsSync(path.join(tmp, 'smoke-out/dry-run-loading/dry-run-shot.png')))
  assert.equal(events[0].mode, 'dry-run')
})

test('dry-run 三分判据②：cascade（前序派发已 0 matches，网络静默后仍 pending 不判 suspect）', async (t) => {
  const { report, exitCode } = await runTestbed(t, 'dry-run-cascade', { mode: 'dry-run' })
  assert.equal(exitCode, 0, JSON.stringify(report.steps.filter((s) => !s.ok)))
  assert.equal(report.pass, true)
  assert.deepEqual(report.pending.map((p) => p.classification), ['loading', 'cascade'])
  assert.match(report.steps[1].detail, /pending \(loading\)/)
  assert.match(report.steps[3].detail, /pending \(cascade\)/)
})

test('dry-run 三分判据③：网络静默且更早派发全命中 → 0 matches (suspect) 判失败', async (t) => {
  const { report, exitCode, events } = await runTestbed(t, 'dry-run-suspect', { mode: 'dry-run' })
  assert.equal(exitCode, 1)
  assert.equal(report.pass, false)
  assert.equal(report.mode, 'dry-run')
  assert.equal(report.failedStep, 2)
  assert.equal(report.steps[2].reason, 'selector-suspect')
  assert.match(report.steps[2].detail, /0 matches \(suspect\) for #missing-suspect/)
  assert.equal(report.steps[2].dryRun.classification, 'suspect')
  assert.deepEqual(report.pending, [])
  const failEvent = events.find((e) => e.type === 'step-fail')
  assert.equal(failEvent.reason, 'selector-suspect')
})

test('dry-run：mock / evaluate / request 等无目标派发 op 整条跳过、不注册路由', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-dryrun-skip-'))
  try {
    const flow = {
      kind: 'smoke-flow',
      version: 1,
      name: 'dry-run-skip',
      target: 'testbed',
      steps: [
        { op: 'goto', path: '/fixture.html' },
        { op: 'mock', urlPattern: '/api/mock-target', action: 'fulfill', json: { title: 'x' } },
        { op: 'evaluate', js: '() => 1', save: 'dryVal' },
        { op: 'log', message: 'dryVal=${dryVal}' },
        { op: 'request', urlPattern: '/api/echo', status: 200, timeout: 100 },
        { op: 'key', key: 'Escape' },
        { op: 'screenshot', name: 'skip-shot' },
      ],
    }
    const result = await runFlow(flow, {
      adapter: testbedAdapter,
      cwd: tmp,
      outDir: path.join(tmp, 'smoke-out'),
      stream: null,
      heartbeatMs: 0,
      retryDelayMs: 5,
      mode: 'dry-run',
    })
    assert.equal(result.exitCode, 0, JSON.stringify(result.report.steps.filter((s) => !s.ok)))
    assert.equal(result.report.pass, true)
    assert.equal(result.report.steps[1].detail, 'skipped (dry-run): mock（不注册路由）')
    assert.match(result.report.steps[2].detail, /skipped \(dry-run\): evaluate/)
    assert.equal(result.report.steps[3].detail, 'dryVal=<dry-run>')
    assert.match(result.report.steps[4].detail, /skipped \(dry-run\): request/)
    assert.match(result.report.steps[5].detail, /skipped \(dry-run\): key/)
    assert.ok(fs.existsSync(path.join(tmp, 'smoke-out', 'dry-run-skip', 'skip-shot.png')))
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('upload：filechooser 原生上传（点触发按钮 → setFiles → change 处理显示文件名）', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-testbed-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  fs.writeFileSync(path.join(tmp, 'upload-a.txt'), 'hello-a')
  fs.writeFileSync(path.join(tmp, 'upload-b.txt'), 'hello-b')
  const flow = {
    kind: 'smoke-flow',
    version: 1,
    name: 'upload-pass',
    target: 'testbed',
    steps: [
      { op: 'goto', path: '/fixture.html' },
      { op: 'upload', target: '#upload-btn', files: ['upload-a.txt', 'upload-b.txt'] },
      { op: 'assert', target: '#upload-result', text: 'uploaded:upload-a.txt,upload-b.txt' },
    ],
  }
  const result = await runFlow(flow, {
    adapter: testbedAdapter,
    cwd: tmp,
    outDir: path.join(tmp, 'smoke-out'),
    stream: null,
    heartbeatMs: 0,
    retryDelayMs: 5,
  })
  assert.equal(result.exitCode, 0, JSON.stringify(result.report.steps.filter((s) => !s.ok)))
  assert.equal(result.report.pass, true)
  const step = result.report.steps[1]
  assert.match(step.detail, /upload 2 file\(s\)/)
})

test('upload：文件不存在判 upload-file-missing（step-fail + 提示路径）', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-testbed-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const flow = {
    kind: 'smoke-flow',
    version: 1,
    name: 'upload-missing',
    target: 'testbed',
    steps: [
      { op: 'goto', path: '/fixture.html' },
      { op: 'upload', target: '#upload-btn', files: ['nope.txt'] },
    ],
  }
  const result = await runFlow(flow, {
    adapter: testbedAdapter,
    cwd: tmp,
    outDir: path.join(tmp, 'smoke-out'),
    stream: null,
    heartbeatMs: 0,
    retryDelayMs: 5,
  })
  assert.equal(result.exitCode, 1)
  const step = result.report.steps[1]
  assert.equal(step.ok, false)
  assert.equal(step.reason, 'upload-file-missing')
  assert.match(step.detail, /nope\.txt/)
})

test('iframe：frame 作用域内 wait / assert / input / click / evaluate / request 过滤 + 显式 main 回主 frame', async (t) => {
  const { tmp, report, exitCode, events } = await runTestbed(t, 'iframe')
  assert.equal(exitCode, 0, 'iframe flow 失败: ' + JSON.stringify(report.steps.map((s) => ({ op: s.op, ok: s.ok, reason: s.reason, detail: s.detail }))))
  assert.equal(report.pass, true)
  for (const step of report.steps) assert.equal(step.ok, true, 'step ' + step.op + ': ' + step.detail)
  // evaluate 在 iframe 内执行：save 变量取到子 frame 文本，插值进 log
  const logs = report.steps.filter((s) => s.op === 'log').map((s) => s.detail)
  assert.ok(logs.includes('iframeTitle=内嵌页面'), 'iframe 内 evaluate.save 生效: ' + JSON.stringify(logs))
  // request 按 frame 过滤：/api/iframe-echo 只在 iframe 内发出，request op 命中 1 条（detail 带 matched 数）
  const requestStep = report.steps.find((s) => s.op === 'request')
  assert.ok(requestStep && requestStep.ok, 'request(frame) 断言通过: ' + (requestStep && requestStep.detail))
  assert.match(requestStep.detail, /matched 1$/)
  const iframeEcho = report.network.requests.find((r) => r.url.includes('/api/iframe-echo'))
  assert.ok(iframeEcho, '网络汇总也捕获到 iframe 内请求')
  assert.equal(iframeEcho.status, 200)
  assert.ok(events.some((e) => e.type === 'done' && e.pass === true))
  assert.ok(fs.existsSync(path.join(tmp, 'smoke-out/iframe/final.png')))
})

test('iframe-default：flow 顶层 frame 设默认作用域，未写 frame 的 op 都落 iframe 内', async (t) => {
  const { report, exitCode } = await runTestbed(t, 'iframe-default')
  assert.equal(exitCode, 0, 'iframe-default 失败: ' + JSON.stringify(report.steps.map((s) => ({ op: s.op, ok: s.ok, reason: s.reason, detail: s.detail }))))
  assert.equal(report.pass, true)
  // 第二步 assert 的目标是 iframe 内元素（#iframe-title 主 frame 不存在），默认作用域生效才可能过
  for (const step of report.steps) assert.equal(step.ok, true, 'step ' + step.op + ': ' + step.detail)
})

test('iframe-fail：iframe 内元素缺失 → target-not-found，诊断包 frames[] 带各 frame 现场', async (t) => {
  const { tmp, report, exitCode, events } = await runTestbed(t, 'iframe-fail')
  assert.equal(exitCode, 1)
  assert.equal(report.pass, false)
  assert.equal(report.failedStep, 1)
  const failed = report.steps[1]
  assert.equal(failed.reason, 'target-not-found')
  const snap = failed.snapshot
  assert.ok(snap)
  assert.ok(Array.isArray(snap.frames), 'snapshot 带 frames[]')
  assert.ok(snap.frames.length >= 2, '至少主 frame + iframe 两个条目')
  const mainEntry = snap.frames.find((f) => f.main)
  assert.ok(mainEntry, '有 main 标记的主 frame 条目')
  assert.ok(mainEntry.url.endsWith('/fixture.html'))
  assert.equal(mainEntry.visible, true)
  assert.ok(mainEntry.visibleCount > 0)
  assert.equal(mainEntry.targetMatched, false, '目标不在主 frame（命中信息按 target 判定）')
  const iframeEntry = snap.frames.find((f) => !f.main)
  assert.ok(iframeEntry, '有子 frame 条目')
  assert.ok(iframeEntry.url.endsWith('/iframe-page.html'))
  assert.equal(iframeEntry.visible, true)
  assert.ok(iframeEntry.visibleCount > 0)
  assert.ok(iframeEntry.visibleSummary.some((line) => line.includes('iframe')), '子 frame 元素摘要含 iframe 内容')
  assert.equal(iframeEntry.targetMatched, false, '目标文本在子 frame 也不存在')
  const failEvent = events.find((e) => e.type === 'step-fail')
  assert.ok(failEvent.snapshot.frames.length >= 2)
  assert.ok(fs.existsSync(path.join(tmp, 'smoke-out/iframe-fail/fail-step1.png')))
})
