'use strict'
// testbed 分片：SPA 软导航度量（SPA软导航度量方案 F1/F2/F3）真页面回归——
// fixture 路由切换（点击 → 拉接口 → 渲染 .settings-panel）上验三种 settle 形状 /
// budget 超标判 fail / settle 永不满足超时 / dry-run 跳过。采集走真 Chromium，不是 mock 执行器。
const test = require('node:test')
const assert = require('node:assert/strict')
const { runTestbed } = require('../test-support/testbedHelper.cjs')

test('transition-pass：selector-only / quietMs-only / 双条件三种 settle 各采到 settleMs > 0，报告形状完整', async (t) => {
  const { report, exitCode, events } = await runTestbed(t, 'transition-pass')
  assert.equal(exitCode, 0)
  assert.equal(report.pass, true)
  assert.equal(report.failedStep, null)
  const transitions = report.transitions
  assert.ok(Array.isArray(transitions) && transitions.length === 3, '三条 transition 各记一条')
  // 条目按步 index 归位：goto 占 0，transition 是 1/2/3
  for (const [i, stepIndex] of [[0, 1], [1, 2], [2, 3]]) {
    const item = transitions[i]
    assert.equal(item.stepIndex, stepIndex, 'transition 按步 index 归位')
    assert.equal(item.trigger, '#route-btn')
    assert.equal(typeof item.settleMs, 'number')
    assert.ok(item.settleMs > 0, 'settleMs > 0: ' + JSON.stringify(item))
    assert.equal('clockDistorted' in item, false, '无假时钟不标失真')
  }
  // settle 条件逐条对上 flow 声明
  assert.deepEqual(transitions[0].settle, { selector: '.settings-panel' })
  assert.deepEqual(transitions[1].settle, { quietMs: 300 })
  assert.deepEqual(transitions[2].settle, { quietMs: 300, selector: '.settings-panel' })
  assert.equal('budget' in transitions[0], false, '不带 budget 不产预算字段')
  assert.equal(transitions[2].budget, 5000)
  assert.equal('violation' in transitions[2], false, '达标不出 violation')
  // 双条件的落定 = max(selector 出现, quiet 满)。不与纯 selector 那条跨步比较：两条是独立测量，
  // CI 低核机器上纯 selector 步可能偶发更慢（GitHub run16 假红），没有确定性；改锚确定下限——
  // waitForQuiet 进门即起表、quiet 窗口计入 settleMs（契约注记），双条件落定必不早于 quietMs。
  assert.ok(transitions[2].settleMs >= transitions[2].settle.quietMs, '双条件落定不少于 quietMs 窗口: ' + JSON.stringify(transitions[2]))
  const okEvents = events.filter((e) => e.type === 'step-ok' && e.op === 'transition')
  assert.equal(okEvents.length, 3, '事件流三条 transition step-ok')
  assert.match(okEvents[0].detail, /settle \d+ms/, 'detail 带落定耗时')
})

test('transition-budget-fail：budget 0.001 级不可能值——transition 步判 fail、failedStep 归位、诊断带预算明细', async (t) => {
  const { report, exitCode, events } = await runTestbed(t, 'transition-budget-fail')
  assert.equal(exitCode, 1, '预算超标归功能失败（exit 1，不新增退出码）')
  assert.equal(report.pass, false)
  assert.equal(report.failedStep, 1, 'failedStep 指到 transition 步')
  assert.equal(report.steps.length, 2, 'stopOnFailure 默认中止，goto 之后不再跑')
  const step = report.steps[1]
  assert.equal(step.op, 'transition')
  assert.equal(step.ok, false)
  assert.equal(step.reason, 'transition-budget')
  assert.equal(step.expected.settleMs, 0.001)
  assert.ok(step.actual.settleMs > 0.001, '诊断带实际耗时')
  assert.ok(Array.isArray(report.transitions) && report.transitions.length === 1, '超标条目仍进报告')
  const item = report.transitions[0]
  assert.equal(item.budget, 0.001)
  assert.ok(item.violation && item.violation.actual > item.violation.budget)
  const failEvent = events.find((e) => e.type === 'step-fail')
  assert.ok(failEvent, '事件流有 step-fail')
  assert.equal(failEvent.reason, 'transition-budget')
})

test('transition-timeout：settle 永不满足——transition-settle-timeout 超时判 fail', async (t) => {
  const { report, exitCode } = await runTestbed(t, 'transition-timeout')
  assert.equal(exitCode, 1)
  assert.equal(report.pass, false)
  assert.equal(report.failedStep, 1)
  const step = report.steps[1]
  assert.equal(step.op, 'transition')
  assert.equal(step.reason, 'transition-settle-timeout')
  assert.match(step.detail, /#never-appears/, '超时诊断带未出现的 selector')
})

test('transition dry-run：只做 schema 校验，不起真实导航不执行（skipped）', async (t) => {
  const { report, exitCode } = await runTestbed(t, 'transition-pass', { mode: 'dry-run' })
  assert.equal(exitCode, 0)
  assert.equal(report.pass, true)
  assert.equal('transitions' in report, false, 'dry-run 不产出 transition 数据')
  const trStep = report.steps.find((s) => s.op === 'transition')
  assert.ok(trStep, 'dry-run 步进记录含 transition')
  assert.match(trStep.detail, /skipped \(dry-run\)/, 'transition 在 dry-run 按 skipped 记账')
})
