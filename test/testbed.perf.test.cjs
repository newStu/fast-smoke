'use strict'
// testbed 分片：页面加载性能（perf 方案 F1/F2 + V2 F-A/F-B）真页面回归——静态页采全指标 /
// budget 超标判 fail / slow-3g 节流对照 / CLS·INP·longtask 交互采集。
// 采集走真 Chromium 导航（Navigation Timing / PerformanceObserver / CDP 仿真），不是 mock 执行器。
const test = require('node:test')
const assert = require('node:assert/strict')
const { runTestbed } = require('../test-support/testbedHelper.cjs')

test('perf-pass：perf:true 只采集不断言——两次 goto 各记一条导航、指标齐全、slowest 形状完整', async (t) => {
  const { report, exitCode } = await runTestbed(t, 'perf-pass')
  assert.equal(exitCode, 0)
  assert.equal(report.pass, true)
  assert.equal(report.failedStep, null)
  const perf = report.perf
  assert.ok(perf, '带 perf 的 flow 报告应有 perf 字段')
  // perf:true 等价 {}：只采集，无 budget 键
  assert.equal('budget' in perf, false)
  assert.equal(perf.clockDistorted, false)
  assert.equal(typeof perf.transferKBApprox, 'boolean')
  assert.equal(perf.navigations.length, 2, '两次 goto 各记一条导航')
  for (const [i, stepIndex] of [[0, 0], [1, 2]]) {
    const nav = perf.navigations[i]
    assert.equal(nav.stepIndex, stepIndex, '导航按 goto 步 index 归位')
    assert.ok(nav.url.includes('/fixture.html'), nav.url)
    assert.equal(typeof nav.ttfbMs, 'number')
    assert.ok(nav.dclMs > 0, 'dclMs > 0: ' + JSON.stringify(nav))
    assert.ok(nav.loadMs > 0, 'loadMs > 0: ' + JSON.stringify(nav))
    // FCP / LCP 依赖 buffered observer 在静态页采到（数值 >= 0；采不到为 null 不硬性断言存在）
    assert.ok(nav.fcpMs === null || nav.fcpMs >= 0)
    assert.ok(nav.lcpMs === null || nav.lcpMs >= 0)
    assert.ok(nav.resourceCount >= 1, 'resourceCount >= 1（含 iframe 子文档）: ' + nav.resourceCount)
    assert.ok(Array.isArray(nav.slowest) && nav.slowest.length >= 1, 'slowest 非空')
    for (const row of nav.slowest) {
      assert.equal(typeof row.url, 'string')
      assert.equal(typeof row.ms, 'number')
      assert.equal(typeof row.kb, 'number')
      assert.equal(typeof row.type, 'string')
    }
    assert.equal('violations' in nav, false, '无 budget 不产 violations')
  }
})

test('perf-budget-fail：budget 0.001 级不可能值——goto 步判 fail、failedStep 归位、诊断带 violations', async (t) => {
  const { report, exitCode, events } = await runTestbed(t, 'perf-budget-fail')
  assert.equal(exitCode, 1, '预算超标归功能失败（exit 1，不新增退出码）')
  assert.equal(report.pass, false)
  assert.equal(report.failedStep, 0, 'failedStep 指到 goto 步')
  assert.equal(report.steps.length, 1, 'stopOnFailure 默认中止，后续步不跑')
  const step = report.steps[0]
  assert.equal(step.op, 'goto')
  assert.equal(step.ok, false)
  assert.equal(step.reason, 'perf-budget')
  assert.equal(step.expected.ttfbMs, 0.001)
  assert.ok(Array.isArray(step.actual.violations) && step.actual.violations.length >= 1, '诊断带 violations 明细')
  const perf = report.perf
  assert.ok(perf)
  assert.deepEqual(perf.budget, { ttfbMs: 0.001, loadMs: 0.001 })
  assert.equal(perf.navigations.length, 1)
  assert.ok(Array.isArray(perf.navigations[0].violations) && perf.navigations[0].violations.length >= 1)
  const metrics = new Set(perf.navigations[0].violations.map((v) => v.metric))
  assert.ok(metrics.has('loadMs'), 'loadMs 超标')
  for (const v of perf.navigations[0].violations) {
    assert.ok(v.actual > v.budget, v.metric + ' actual > budget')
    assert.equal(typeof v.budget, 'number')
  }
  const failEvent = events.find((e) => e.type === 'step-fail')
  assert.ok(failEvent, '事件流有 step-fail')
  assert.equal(failEvent.reason, 'perf-budget')
})

test('perf-throttle-slow3g（perf V2 F-A）：slow-3g 档位下 ttfb/load 显著大于无节流基线，报告署名档位', async (t) => {
  const baseline = await runTestbed(t, 'perf-pass')
  assert.equal(baseline.exitCode, 0)
  const throttled = await runTestbed(t, 'perf-throttle-slow3g')
  assert.equal(throttled.exitCode, 0)
  assert.equal(throttled.report.pass, true)
  // 报告顶层署名：规格化后的档位参数（未声明 throttle 的基线报告不出现，旧形状零变化）
  assert.equal('throttle' in baseline.report, false)
  assert.deepEqual(throttled.report.throttle, { profile: 'slow-3g', latency: 400, download: 51200, upload: 51200 })
  const nav = throttled.report.perf.navigations[0]
  const baseNav = baseline.report.perf.navigations[0]
  // 400ms RTT 仿真下 TTFB 至少要数百 ms；本地基线一般是两位数 ms。断言留余量防偶发
  assert.ok(nav.ttfbMs !== null && nav.ttfbMs >= 200, 'slow-3g 下 ttfbMs >= 200，实际 ' + nav.ttfbMs)
  assert.ok(nav.loadMs !== null && nav.loadMs > baseNav.loadMs, 'slow-3g 下 load (' + nav.loadMs + ') > 基线 (' + baseNav.loadMs + ')')
})

test('perf-interaction（perf V2 F-B）：点击注入布局抖动 / 长任务后采到 cls > 0、inpMs >= 40、longTasks >= 1', async (t) => {
  const { report, exitCode } = await runTestbed(t, 'perf-interaction')
  assert.equal(exitCode, 0)
  assert.equal(report.pass, true)
  const interaction = report.perf.interaction
  assert.ok(interaction && typeof interaction === 'object', '采到 interaction 对象：' + JSON.stringify(report.perf.interaction))
  assert.ok(typeof interaction.cls === 'number' && interaction.cls > 0, '延迟注入的布局抖动被采到（hadRecentInput=false），cls=' + interaction.cls)
  assert.ok(typeof interaction.inpMs === 'number' && interaction.inpMs >= 40, '长任务点击的事件 duration 进 INP（p75），inpMs=' + interaction.inpMs)
  assert.ok(interaction.longTasks >= 1, 'longtask 计数 >= 1，实际 ' + interaction.longTasks)
  assert.equal('violations' in interaction, false, '未设交互预算不产 violations')
})

test('perf-interaction-budget-fail（perf V2 F-B）：cls budget 0.001 判 fail——pass 翻失败、violations 挂 interaction、failedStep 不占位', async (t) => {
  const { report, exitCode } = await runTestbed(t, 'perf-interaction-budget-fail')
  assert.equal(exitCode, 1, '交互预算超标也是功能失败（exit 1）')
  assert.equal(report.pass, false)
  assert.equal(report.failedStep, null, '交互预算无步骤可归，不占 failedStep')
  const interaction = report.perf.interaction
  assert.ok(interaction && typeof interaction.cls === 'number' && interaction.cls > 0.001, 'cls=' + (interaction && interaction.cls))
  assert.ok(Array.isArray(interaction.violations) && interaction.violations.length >= 1, 'violations 挂 perf.interaction')
  assert.deepEqual(interaction.violations[0], { metric: 'cls', budget: 0.001, actual: interaction.cls })
})
