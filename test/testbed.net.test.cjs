'use strict'
// testbed 分片 3/4：网络断言板块（V3 R2/R3/R4/R13 + 接口契约断言线）真机回归。
// P1 分片并行拆分（提速方案）：内容与顺序原样搬自 testbed.test.cjs，行为零变化。
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { runTestbed } = require('../test-support/testbedHelper.cjs')

test('net-order-pass：依赖序 order + paramDep + forbid 通过，报告带 requestSequence（请求时序 / mock 摘要 / checks）', async (t) => {
  const { report, exitCode, reportPath } = await runTestbed(t, 'net-order-pass')
  assert.equal(exitCode, 0, 'step 失败: ' + JSON.stringify(report.steps.filter((s) => !s.ok).map((s) => ({ op: s.op, reason: s.reason, detail: s.detail }))))
  assert.equal(report.pass, true)
  const orderStep = report.steps.find((s) => s.op === 'order')
  const paramStep = report.steps.find((s) => s.op === 'paramDep')
  const forbidStep = report.steps.find((s) => s.op === 'forbid')
  assert.ok(orderStep && paramStep && forbidStep, '三个 expectedChecks 都有步骤记录')
  for (const s of [orderStep, paramStep, forbidStep]) {
    assert.equal(s.phase, 'expected')
    assert.equal(s.ok, true, s.op + ' 失败: ' + s.detail)
  }
  const seq = report.requestSequence
  assert.ok(seq, '报告带 requestSequence')
  assert.ok(Array.isArray(seq.entries) && seq.entries.length >= 2)
  const listEntry = seq.entries.find((e) => e.url.includes('/api/list') && !e.url.includes('slow'))
  const detailEntry = seq.entries.find((e) => e.url.includes('/api/detail'))
  assert.ok(listEntry && detailEntry, '捕获到 list 与 detail 请求')
  assert.equal(listEntry.mockHit, true, 'list 命中 mock')
  assert.equal(listEntry.mockPattern, '/api/list')
  assert.equal(detailEntry.mockHit, undefined, 'detail 未命中 mock')
  assert.ok(detailEntry.ts >= listEntry.finishedAt, 'detail 发起时间晚于 list 响应完成')
  const mockRule = seq.mocks.find((m) => m.urlPattern === '/api/list')
  assert.ok(mockRule, 'mock 摘要含 /api/list 规则')
  assert.equal(mockRule.delayMs, 150)
  assert.equal(mockRule.action, 'fulfill')
  assert.ok(mockRule.hits >= 1, 'mock 命中次数记录')
  assert.ok(seq.checks.length >= 3, 'checks 记录 order/forbid/paramDep')
  assert.ok(seq.checks.every((c) => c.ok === true))
  assert.ok(seq.environment && /^http:\/\/127\.0\.0\.1:\d+$/.test(seq.environment.targetUrl), 'R13 顶部记录目标 URL')
  // 落盘 JSON 与内存报告一致
  assert.deepEqual(JSON.parse(fs.readFileSync(reportPath, 'utf8')).requestSequence, seq)
})

test('net-order-fail：竞速场景 order 违规 → request-order-violation，输出实际请求序列与时间差', async (t) => {
  const { report, exitCode } = await runTestbed(t, 'net-order-fail')
  assert.equal(exitCode, 1)
  assert.equal(report.pass, false)
  const orderStep = report.steps.find((s) => s.op === 'order')
  assert.ok(orderStep && orderStep.ok === false)
  assert.equal(orderStep.phase, 'expected')
  assert.equal(orderStep.reason, 'request-order-violation')
  assert.match(orderStep.detail, /实际请求序列/)
  const violation = orderStep.actual.violations[0]
  assert.equal(violation.kind, 'order-violated')
  assert.equal(violation.before, '/api/list-slow')
  assert.equal(violation.after, '/api/detail')
  assert.equal(typeof violation.deltaMs, 'number')
  assert.ok(violation.deltaMs < 0, 'detail 早于 list-slow 完成发起: ' + violation.deltaMs)
  assert.ok(orderStep.actual.actualSequence.some((line) => line.includes('/api/detail')))
  assert.ok(report.requestSequence)
  assert.ok(report.requestSequence.checks.some((c) => c.op === 'order' && c.ok === false))
})

test('net-forbid-fail：禁止请求出现 → request-forbidden，actual 带命中条目', async (t) => {
  const { report, exitCode } = await runTestbed(t, 'net-forbid-fail')
  assert.equal(exitCode, 1)
  const forbidStep = report.steps.find((s) => s.op === 'forbid')
  assert.ok(forbidStep && forbidStep.ok === false)
  assert.equal(forbidStep.reason, 'request-forbidden')
  assert.equal(forbidStep.actual.matchedCount, 1)
  assert.ok(forbidStep.actual.matched[0].url.includes('/api/deprecated-check'))
  assert.ok(forbidStep.actual.actualSequence.some((line) => line.includes('/api/deprecated-check')))
})

test('net-count-retry：mock sequence 前两次失败第三次成功 → 自动重试，count=3 / atMost=3 / not 全过', async (t) => {
  const { report, exitCode } = await runTestbed(t, 'net-count-retry')
  assert.equal(exitCode, 0, JSON.stringify(report.steps.filter((s) => !s.ok).map((s) => ({ op: s.op, reason: s.reason, detail: s.detail }))))
  assert.equal(report.pass, true)
  const reqSteps = report.steps.filter((s) => s.op === 'request')
  assert.equal(reqSteps.length, 3)
  assert.match(reqSteps[0].detail, /matched 3$/)
  assert.match(reqSteps[1].detail, /matched 3$/)
  assert.match(reqSteps[2].detail, /\(not\)$/)
  const seq = report.requestSequence
  const saves = seq.entries.filter((e) => e.url.includes('/api/save'))
  assert.equal(saves.length, 3, '恰好 3 次 /api/save')
  assert.deepEqual(saves.map((e) => e.status), [0, 0, 200], '前两次 abort(status 0)、第三次 200')
  assert.ok(saves.every((e) => e.mockHit === true))
  // 重试标注：前次失败后的同 URL 再发标为重试（第 1/2 次重试，retryOf 指向前一条）
  assert.equal(saves[0].retryAttempt, undefined)
  assert.equal(saves[1].retryOf, saves[0].seq)
  assert.equal(saves[1].retryAttempt, 1)
  assert.equal(saves[2].retryOf, saves[1].seq)
  assert.equal(saves[2].retryAttempt, 2)
  assert.equal(saves[1].occurrence, 2)
  assert.equal(saves[2].occurrence, 3)
  // 次数断言进入网络板块检查表（重试次数要求与时间轴对照）
  const countChecks = seq.checks.filter((c) => c.op === 'request')
  assert.equal(countChecks.length, 3)
  const count3 = countChecks.find((c) => c.expected && c.expected.count === 3)
  assert.ok(count3 && count3.ok === true)
  assert.match(count3.detail, /matched 3/)
  const atMost3 = countChecks.find((c) => c.expected && c.expected.atMost === 3)
  assert.ok(atMost3 && atMost3.ok === true)
  const notCheck = countChecks.find((c) => c.expected && c.expected.not === true)
  assert.ok(notCheck && notCheck.ok === true)
  const mockRule = seq.mocks.find((m) => m.urlPattern === '/api/save')
  assert.equal(mockRule.action, 'sequence')
  assert.equal(mockRule.sequence, 3)
  assert.equal(mockRule.hits, 3)
})

test('net-duplicate：同 URL 连续两次请求 → 第 2 次标为重复（duplicateOf / occurrence），request count 进检查表', async (t) => {
  const { report, exitCode } = await runTestbed(t, 'net-duplicate')
  assert.equal(exitCode, 0, JSON.stringify(report.steps.filter((s) => !s.ok).map((s) => ({ op: s.op, reason: s.reason, detail: s.detail }))))
  const seq = report.requestSequence
  assert.ok(seq, '报告带 requestSequence')
  const echoes = seq.entries.filter((e) => e.url.includes('/api/echo'))
  assert.equal(echoes.length, 2)
  assert.equal(echoes[0].duplicateOf, undefined)
  assert.equal(echoes[0].retryAttempt, undefined)
  assert.equal(echoes[1].duplicateOf, echoes[0].seq)
  assert.equal(echoes[1].occurrence, 2)
  assert.equal(echoes[1].retryAttempt, undefined)
  const check = seq.checks.find((c) => c.op === 'request')
  assert.ok(check && check.ok === true && check.expected.count === 2, 'request count 2 进网络板块检查表')
})

test('net-mock-delay：mock delayMs 500 延迟响应，加载态先出现再渲染数据', async (t) => {
  const { report, exitCode } = await runTestbed(t, 'net-mock-delay')
  assert.equal(exitCode, 0, JSON.stringify(report.steps.filter((s) => !s.ok).map((s) => ({ op: s.op, reason: s.reason, detail: s.detail }))))
  const waitStep = report.steps.find((s) => s.op === 'wait')
  assert.ok(waitStep.ms >= 400, 'wait 等数据渲染至少约 500ms 延迟，实际 ' + waitStep.ms)
  const seq = report.requestSequence
  const rule = seq.mocks.find((m) => m.urlPattern === '/api/panel-a')
  assert.equal(rule.delayMs, 500)
  assert.equal(rule.hits, 1)
  const entry = seq.entries.find((e) => e.url.includes('/api/panel-a'))
  assert.equal(entry.mockHit, true)
  assert.equal(entry.status, 200)
})

test('net-api-assert-pass：apiCapture + apiAssert（subset JSON + content-type 头）通过，流量完整落盘且 URL 打码', async (t) => {
  const { tmp, report, exitCode } = await runTestbed(t, 'net-api-assert-pass')
  assert.equal(exitCode, 0, JSON.stringify(report.steps.filter((s) => !s.ok).map((s) => ({ op: s.op, reason: s.reason, detail: s.detail }))))
  const apiStep = report.steps.find((s) => s.op === 'apiAssert')
  assert.ok(apiStep && apiStep.ok)
  assert.match(apiStep.detail, /matched 1 passed 1 \(subset, 3 assertions\)/)
  assert.ok(report.requestSequence)
  assert.ok(report.requestSequence.checks.some((c) => c.op === 'apiAssert' && c.ok === true), 'apiAssert 结果进 requestSequence.checks')
  // 流量落盘：traffic/run-1/ 下有 meta + 响应体；meta 的 url query 值打码，不含原 token
  const trafficDir = path.join(tmp, 'smoke-out', 'net-api-assert-pass', 'traffic', 'run-1')
  const files = fs.readdirSync(trafficDir)
  const metas = files.filter((f) => f.endsWith('-meta.json'))
  assert.ok(metas.length >= 1, '有 meta 文件: ' + files.join(','))
  const echoMeta = metas.map((f) => JSON.parse(fs.readFileSync(path.join(trafficDir, f), 'utf8'))).find((m) => m.url.includes('/api/echo'))
  assert.ok(echoMeta, '有 /api/echo 的流量 meta')
  assert.match(echoMeta.url, /\/api\/echo\?token=\*\*\*&q=\*\*\*$/)
  assert.equal(echoMeta.responseStatus, 200)
  assert.equal(echoMeta.method, 'GET')
  assert.equal(echoMeta.large, false)
  assert.ok(echoMeta.responseBodyFile && fs.existsSync(path.join(trafficDir, echoMeta.responseBodyFile)))
  const resBody = fs.readFileSync(path.join(trafficDir, echoMeta.responseBodyFile), 'utf8')
  assert.equal(JSON.parse(resBody).ok, true)
  assert.equal(fs.readFileSync(path.join(trafficDir, metas[0]), 'utf8').includes('secret-token'), false, 'meta 不得含 query 原值 token')
  // 契约文档（P2）：smoke-out 根产 <name>.api.json / .api.html，断言结论与字段着色齐备
  const apiJsonPath = path.join(tmp, 'smoke-out', 'net-api-assert-pass', 'net-api-assert-pass.api.json')
  const apiHtmlPath = path.join(tmp, 'smoke-out', 'net-api-assert-pass', 'net-api-assert-pass.api.html')
  assert.ok(fs.existsSync(apiJsonPath), '契约 JSON 存在')
  assert.ok(fs.existsSync(apiHtmlPath), '契约 HTML 存在')
  const apiDoc = JSON.parse(fs.readFileSync(apiJsonPath, 'utf8'))
  assert.equal(apiDoc.kind, 'api-contract')
  assert.equal(apiDoc.summary.asserts.total, 1)
  assert.equal(apiDoc.summary.asserts.passed, 1)
  const echoEntry = apiDoc.exchanges.find((e) => e.url.includes('/api/echo'))
  assert.ok(echoEntry, '契约文档含 /api/echo 流量')
  assert.ok(echoEntry.responseAssertedPaths.includes('$.ok'))
  assert.ok(!echoEntry.url.includes('secret-token'), '契约文档 URL 打码')
  assert.ok(echoEntry.trafficFiles.meta && echoEntry.trafficFiles.meta.startsWith('net-api-assert-pass/traffic/run-1/'))
  const apiHtml = fs.readFileSync(apiHtmlPath, 'utf8')
  assert.ok(apiHtml.includes('🟢 已断言') && apiHtml.includes('🟠 未断言'), 'HTML 图例齐全')
})

test('net-api-assert-fail：apiAssert 不符 → api-assert-mismatch 带路径诊断，失败也落流量', async (t) => {
  const { tmp, report, exitCode } = await runTestbed(t, 'net-api-assert-fail')
  assert.equal(exitCode, 1)
  const apiStep = report.steps.find((s) => s.op === 'apiAssert')
  assert.ok(apiStep && apiStep.ok === false)
  assert.equal(apiStep.reason, 'api-assert-mismatch')
  assert.equal(apiStep.actual.matched, 1)
  assert.equal(apiStep.actual.passed, 0)
  const mismatch = apiStep.actual.mismatches.find((m) => m.path === '$.q')
  assert.ok(mismatch, 'mismatches 含 $.q: ' + JSON.stringify(apiStep.actual.mismatches))
  assert.equal(mismatch.kind, 'value-mismatch')
  assert.equal(mismatch.expected, 'wrong')
  assert.equal(mismatch.actual, 'hello')
  assert.match(apiStep.actual.trafficFile, /traffic\/run-1\//)
  // 失败也落盘 traffic（meta 文件存在）
  const trafficDir = path.join(tmp, 'smoke-out', 'net-api-assert-fail', 'traffic', 'run-1')
  assert.ok(fs.existsSync(trafficDir) && fs.readdirSync(trafficDir).some((f) => f.endsWith('-meta.json')))
  // 失败也产契约文档（P2）：断言结论 ok=false，不符字段进 doc，HTML 打红
  const apiJsonPath = path.join(tmp, 'smoke-out', 'net-api-assert-fail', 'net-api-assert-fail.api.json')
  assert.ok(fs.existsSync(apiJsonPath), '失败也产契约 JSON')
  const apiDoc = JSON.parse(fs.readFileSync(apiJsonPath, 'utf8'))
  assert.equal(apiDoc.summary.asserts.total, 1)
  assert.equal(apiDoc.summary.asserts.passed, 0)
  assert.equal(apiDoc.summary.mismatchExchanges, 1)
  const apiHtml = fs.readFileSync(path.join(tmp, 'smoke-out', 'net-api-assert-fail', 'net-api-assert-fail.api.html'), 'utf8')
  assert.ok(apiHtml.includes('🔴'), '不符字段红色标注')
})

test('net-api-request-missing：apiAssert 等不到匹配请求 → api-request-missing 带 requestsTail', async (t) => {
  const { report, exitCode } = await runTestbed(t, 'net-api-request-missing')
  assert.equal(exitCode, 1)
  assert.equal(report.failedStep, 0)
  const step = report.steps[0]
  assert.equal(step.reason, 'api-request-missing')
  assert.equal(step.actual.matched, 0)
  assert.ok(Array.isArray(step.actual.requestsTail))
})

test('net-mock-method：mock 匹配面 method + headers（V4 F1）——GET 透传真实、带指定头的 POST 接管', async (t) => {
  const { report, exitCode } = await runTestbed(t, 'net-mock-method')
  assert.equal(exitCode, 0, JSON.stringify(report.steps.filter((s) => !s.ok).map((s) => ({ op: s.op, reason: s.reason, detail: s.detail }))))
  const seq = report.requestSequence
  const rule = seq.mocks.find((m) => m.urlPattern === '/api/mock-target')
  assert.equal(rule.method, 'POST')
  assert.equal(rule.hasHeaders, true)
  const gets = seq.entries.filter((e) => e.url.includes('/api/mock-target') && e.method === 'GET')
  const posts = seq.entries.filter((e) => e.url.includes('/api/mock-target') && e.method === 'POST')
  assert.equal(gets.length, 1)
  assert.equal(posts.length, 1)
  assert.equal(gets[0].mockHit, undefined, 'GET 未命中（method 门放行）')
  assert.equal(posts[0].mockHit, true, 'POST + 指定头命中')
  assert.equal(posts[0].status, 200)
})

test('net-mock-occurrence：occurrence 2（V4 F1）——第 1 次放行真实后端、第 2 次接管伪响应', async (t) => {
  const { report, exitCode } = await runTestbed(t, 'net-mock-occurrence')
  assert.equal(exitCode, 0, JSON.stringify(report.steps.filter((s) => !s.ok).map((s) => ({ op: s.op, reason: s.reason, detail: s.detail }))))
  const seq = report.requestSequence
  const echoes = seq.entries.filter((e) => e.url.includes('/api/echo'))
  assert.equal(echoes.length, 2)
  assert.equal(echoes[0].mockHit, undefined, '第 1 次命中 passthrough 不标 mockHit')
  assert.equal(echoes[1].mockHit, true, '第 2 次命中接管')
  assert.equal(echoes[1].status, 200)
  const rule = seq.mocks.find((m) => m.urlPattern === '/api/echo')
  assert.equal(rule.occurrence, 2)
  assert.equal(rule.hits, 2, 'hits 记本规则全部匹配命中（含 passthrough）')
})

test('net-mock-continue：action continue（V4 F1）——延迟透传真实后端，响应体为真实数据', async (t) => {
  const { report, exitCode } = await runTestbed(t, 'net-mock-continue')
  assert.equal(exitCode, 0, JSON.stringify(report.steps.filter((s) => !s.ok).map((s) => ({ op: s.op, reason: s.reason, detail: s.detail }))))
  const seq = report.requestSequence
  const entry = seq.entries.find((e) => e.url.includes('/api/list'))
  assert.equal(entry.mockHit, true)
  const elapsedMs = entry.finishedAt - entry.ts
  assert.ok(elapsedMs >= 180, '延迟生效（delayMs 200，实际 ' + elapsedMs + 'ms）')
  const rule = seq.mocks.find((m) => m.urlPattern === '/api/list')
  assert.equal(rule.action, 'continue')
  assert.equal(rule.delayMs, 200)
  // expectedChecks 的 apiAssert 已断言真实响应体 { items:[{id:7,...}] } 通过——透传不改体
  const apiCheck = seq.checks.find((c) => c.op === 'apiAssert')
  assert.ok(apiCheck && apiCheck.ok === true)
})

test('net-mock-query：query 匹配面（V4 F1）——只有 id=7 的 detail 接管，id=1 透传；apiAssert 按 query 断言', async (t) => {
  const { report, exitCode } = await runTestbed(t, 'net-mock-query')
  assert.equal(exitCode, 0, JSON.stringify(report.steps.filter((s) => !s.ok).map((s) => ({ op: s.op, reason: s.reason, detail: s.detail }))))
  const seq = report.requestSequence
  const details = seq.entries.filter((e) => e.url.includes('/api/detail'))
  assert.equal(details.length, 2)
  // 报告 URL query 值已打码（id=***），按发起顺序断言：先点 parallel（id=1 真实）后点 dep（id=7 接管）
  // （重复标注按原始 URL 含 query 值算 key，两次请求 query 不同不算重复，无 occurrence 标注）
  const id1 = details[0]
  const id7 = details[1]
  assert.equal(id1.occurrence, undefined)
  assert.equal(id1.mockHit, undefined, 'id=1 未命中（query 门放行）')
  assert.equal(id7.mockHit, true, 'id=7 命中')
  const rule = seq.mocks.find((m) => m.urlPattern === '/api/detail')
  assert.equal(rule.hasQuery, true)
  const apiCheck = seq.checks.find((c) => c.op === 'apiAssert')
  assert.ok(apiCheck && apiCheck.ok === true, 'apiAssert query 条件通过')
})

test('旧 flow（basic-pass）报告不带 requestSequence（回归：旧报告形状不变）', async (t) => {
  const { report } = await runTestbed(t, 'basic-pass')
  assert.equal('requestSequence' in report, false)
})

test('net-mock-hold-release：mock hold 挂起 + mockRelease 双模式（透传 / 带响应）+ 挂起徽章（V4 F2）', async (t) => {
  const { report, exitCode } = await runTestbed(t, 'net-mock-hold-release')
  assert.equal(exitCode, 0, JSON.stringify(report.steps.filter((s) => !s.ok).map((s) => ({ op: s.op, reason: s.reason, detail: s.detail }))))
  assert.equal(report.pass, true)
  const releaseSteps = report.steps.filter((s) => s.op === 'mockRelease')
  assert.equal(releaseSteps.length, 2, 'mockRelease 步骤进时间轴')
  const seq = report.requestSequence
  assert.ok(seq, '报告带 requestSequence')
  const entries = seq.entries.filter((e) => e.url.includes('/api/mock-target'))
  assert.equal(entries.length, 2)
  for (const entry of entries) {
    assert.equal(entry.held, true, '挂起条目标 held')
    assert.equal(entry.heldId, 'hold-a')
    assert.equal(entry.released, true)
    assert.equal(entry.status, 200)
    assert.ok(typeof entry.finishedAt === 'number', '释放后补 finishedAt')
  }
  const rule = seq.mocks.find((m) => m.urlPattern === '/api/mock-target')
  assert.equal(rule.action, 'hold')
  assert.equal(rule.id, 'hold-a')
  assert.equal(rule.hits, 2)
})

test('net-mock-hold-unreleased：flow 结束未释放 → 照常通过，收尾放行 + released:false（V4 F2）', async (t) => {
  const { report, exitCode } = await runTestbed(t, 'net-mock-hold-unreleased')
  assert.equal(exitCode, 0, '收尾放行不应挂死也不应失败: ' + JSON.stringify(report.steps.filter((s) => !s.ok)))
  const seq = report.requestSequence
  const entry = seq.entries.find((e) => e.url.includes('/api/mock-target'))
  assert.ok(entry, '捕获到挂起请求')
  assert.equal(entry.held, true)
  assert.equal(entry.heldId, 'hold-x')
  assert.equal(entry.released, false, '未走 mockRelease 标 released:false')
})

test('net-mock-hold-order：order 遇挂起等释放再判（V4 F2）——释放补响应后 detail 才发起', async (t) => {
  const { report, exitCode } = await runTestbed(t, 'net-mock-hold-order')
  assert.equal(exitCode, 0, JSON.stringify(report.steps.filter((s) => !s.ok).map((s) => ({ op: s.op, reason: s.reason, detail: s.detail }))))
  const orderStep = report.steps.find((s) => s.op === 'order')
  assert.ok(orderStep && orderStep.ok === true, 'order 依赖序通过')
  const seq = report.requestSequence
  const listEntry = seq.entries.find((e) => e.url.includes('/api/list'))
  const detailEntry = seq.entries.find((e) => e.url.includes('/api/detail'))
  assert.equal(listEntry.held, true)
  assert.equal(listEntry.released, true)
  assert.ok(detailEntry.ts >= listEntry.finishedAt, 'detail 在释放响应落地后才发起')
})

test('net-mock-release-empty：无挂起可释放 → no-held-request（V4 F2）', async (t) => {
  const { report, exitCode } = await runTestbed(t, 'net-mock-release-empty')
  assert.equal(exitCode, 1)
  assert.equal(report.failedStep, 0)
  const step = report.steps[0]
  assert.equal(step.op, 'mockRelease')
  assert.equal(step.ok, false)
  assert.equal(step.reason, 'no-held-request')
})

test('net-clock-poll：顶层 clock install + runFor 一拍一拍（V4 F3）——真实时间不触发被控 interval', async (t) => {
  const { report, exitCode } = await runTestbed(t, 'net-clock-poll')
  assert.equal(exitCode, 0, JSON.stringify(report.steps.filter((s) => !s.ok).map((s) => ({ op: s.op, reason: s.reason, detail: s.detail }))))
  const runForSteps = report.steps.filter((s) => s.op === 'clockRunFor')
  assert.equal(runForSteps.length, 2)
  const seq = report.requestSequence
  const polls = seq.entries.filter((e) => e.url.includes('/api/poll-state'))
  assert.equal(polls.length, 3, '恰好三拍轮询（首拍 + 两次 runFor）')
})

test('net-clock-fastforward：fastForward 3500 → interval 只触发一拍（V4 F3）', async (t) => {
  const { report, exitCode } = await runTestbed(t, 'net-clock-fastforward')
  assert.equal(exitCode, 0, JSON.stringify(report.steps.filter((s) => !s.ok).map((s) => ({ op: s.op, reason: s.reason, detail: s.detail }))))
  const seq = report.requestSequence
  const polls = seq.entries.filter((e) => e.url.includes('/api/poll-state'))
  assert.equal(polls.length, 2, 'fastForward 每定时器只走一拍（不是 3 拍）')
})

test('net-clock-pause-resume：clockInstall op + pauseAt 钉死 + resume 恢复（V4 F3）', async (t) => {
  const { report, exitCode } = await runTestbed(t, 'net-clock-pause-resume')
  assert.equal(exitCode, 0, JSON.stringify(report.steps.filter((s) => !s.ok).map((s) => ({ op: s.op, reason: s.reason, detail: s.detail }))))
  const evaluates = report.steps.filter((s) => s.op === 'evaluate')
  assert.equal(evaluates.length, 3)
  assert.match(evaluates[1].detail, /paused-ok/)
})

test('net-clock-hold-overwrite：hold + clockRunFor 推进 + 释放补答（V4 F3 推荐节奏）', async (t) => {
  const { report, exitCode } = await runTestbed(t, 'net-clock-hold-overwrite')
  assert.equal(exitCode, 0, JSON.stringify(report.steps.filter((s) => !s.ok).map((s) => ({ op: s.op, reason: s.reason, detail: s.detail }))))
  const seq = report.requestSequence
  const polls = seq.entries.filter((e) => e.url.includes('/api/poll-state'))
  assert.equal(polls.length, 2)
  assert.ok(polls.every((e) => e.held === true && e.released === true))
})

test('net-init-inline：addInitScript 内联（V4 F4）——导航前主世界生效、替换 Date.now、刷新不丢', async (t) => {
  const { report, exitCode } = await runTestbed(t, 'net-init-inline')
  assert.equal(exitCode, 0, JSON.stringify(report.steps.filter((s) => !s.ok).map((s) => ({ op: s.op, reason: s.reason, detail: s.detail }))))
  const evalStep = report.steps.find((s) => s.op === 'evaluate')
  assert.ok(evalStep && /date-stub-ok/.test(evalStep.detail))
  const initStep = report.steps.find((s) => s.op === 'addInitScript')
  assert.ok(initStep && initStep.ok)
})

test('net-init-file：顶层 initScripts .js 文件（V4 F4）——相对 cwd 读取、导航前生效', async (t) => {
  const fs = require('node:fs')
  const os = require('node:os')
  const path = require('node:path')
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-init-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  fs.writeFileSync(path.join(tmp, 'init-stub.js'), "window.__BOOT_STUB = 'file-ok'\n", 'utf8')
  const { report, exitCode } = await runTestbed(t, 'net-init-file', { cwd: tmp, outDir: path.join(tmp, 'smoke-out') })
  assert.equal(exitCode, 0, JSON.stringify(report.steps.filter((s) => !s.ok).map((s) => ({ op: s.op, reason: s.reason, detail: s.detail }))))
  // 顶层 initScripts 是引擎级注入（不产生步骤记录），生效由 #init-stub 文本断言证明
  assert.equal(report.steps.some((s) => s.op === 'addInitScript'), false, '顶层注入不产生步骤记录')
  const gotoStep = report.steps.find((s) => s.op === 'goto')
  assert.ok(gotoStep && gotoStep.ok)
})

test('net-response-order-pass：hold + 后发先回 + overlap 三令牌全绿（V4 F5）', async (t) => {
  const { report, exitCode } = await runTestbed(t, 'net-response-order-pass')
  assert.equal(exitCode, 0, JSON.stringify(report.steps.filter((s) => !s.ok).map((s) => ({ op: s.op, reason: s.reason, detail: s.detail }))))
  const roStep = report.steps.find((s) => s.op === 'responseOrder')
  assert.ok(roStep && roStep.ok === true, 'responseOrder 通过')
  assert.equal(roStep.phase, 'expected')
  assert.ok(roStep.label, '可读结论随步进记录')
  const seq = report.requestSequence
  assert.ok(seq.checks.some((c) => c.op === 'responseOrder' && c.ok === true), '进网络板块检查表')
})

test('net-response-order-fail：逆序完成不成立 → response-order-violation 带锚点对照（V4 F5）', async (t) => {
  const { report, exitCode } = await runTestbed(t, 'net-response-order-fail')
  assert.equal(exitCode, 1)
  const roStep = report.steps.find((s) => s.op === 'responseOrder')
  assert.ok(roStep && roStep.ok === false)
  assert.equal(roStep.reason, 'response-order-violation')
  assert.ok(roStep.actual.first && typeof roStep.actual.first.finishedAt === 'number', '违规给 first 锚点对照')
  assert.ok(roStep.actual.second && typeof roStep.actual.second.finishedAt === 'number', '违规给 second 锚点对照')
  assert.ok(roStep.actual.violations[0].token === 'second-finishes-before-first')
  assert.ok(roStep.actual.actualSequence.some((l) => l.includes('/api/detail')))
})
