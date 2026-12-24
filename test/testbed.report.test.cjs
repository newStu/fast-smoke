'use strict'
// testbed 分片 4/4：报告面（V3 单C R5/R6/R10/R14 场景报告 / 截图稳定化 / typeDelay 输入）。
// P1 分片并行拆分（提速方案）：内容与顺序原样搬自 testbed.test.cjs，行为零变化。
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { runTestbed } = require('../test-support/testbedHelper.cjs')

test('report-scenario：声明 scenarioTypes 进报告，expected 步带 label/message，HTML 报告渲染 chips 与可读结论', async (t) => {
  const { tmp, report, exitCode } = await runTestbed(t, 'report-scenario', {
    reportName: 'login-prod',
    envLabel: 'test',
    reportHtml: true,
  })
  assert.equal(exitCode, 0, JSON.stringify(report.steps.filter((s) => !s.ok).map((s) => ({ op: s.op, reason: s.reason, detail: s.detail }))))
  // R14：声明类型进报告（visual + interaction；推断不合并）
  assert.deepEqual(report.scenarioTypes, ['visual', 'interaction'])
  // R10：expected 步带 flow 声明的 label / message
  const expectedStep = report.steps.find((s) => s.phase === 'expected')
  assert.equal(expectedStep.label, '面板内容渲染完成')
  assert.equal(expectedStep.message, '点击加载面板后 #panel-result 出现 panel: 文案')
  // R6：报告名 / 环境标签 / 实际 URL / 场景类型
  assert.equal(report.reportName, 'login-prod')
  assert.equal(report.envLabel, 'test')
  assert.match(report.baseUrl, /^http:\/\/127\.0\.0\.1:\d+$/)
  // HTML 报告（reportName 命名）渲染标题 / 环境标签 / chips / 可读结论 / 折叠原始值
  const htmlPath = path.join(tmp, 'smoke-out', 'report-scenario', 'login-prod.report.html')
  const html = fs.readFileSync(htmlPath, 'utf8')
  assert.match(html, /<title>login-prod 冒烟报告<\/title>/)
  assert.match(html, /环境标签：<span class="mono">test<\/span>/)
  assert.match(html, /class="scenario-chips"/)
  assert.match(html, /视觉截图/)
  assert.match(html, /<td>面板内容渲染完成<\/td><td><span class="badge good">✓ 通过<\/span><\/td>/)
  assert.match(html, /检查功能介绍/)
  assert.match(html, /<summary>原始值<\/summary>/)
  // R5：lightbox 导航标记在 HTML 里
  assert.match(html, /class="nav prev" aria-label="上一张"/)
  assert.match(html, /data-lb-group="scene"/)
})

test('未声明 scenarioType 的 flow：按 op 集合推断进报告（R14 推断口径真机回归）', async (t) => {
  const { report, exitCode } = await runTestbed(t, 'basic-pass')
  assert.equal(exitCode, 0)
  // basic-pass 覆盖 request/goto/交互/内容级 assert/screenshot → 推断出五类（按内建清单顺序）
  assert.deepEqual(report.scenarioTypes, ['api-assert', 'content', 'interaction', 'navigation', 'visual'])
})

test('V3 截图稳定化：截图前复位 overflow:hidden 容器程序性滚动 + 等待有限过渡结束', async (t) => {
  const { tmp, report, exitCode } = await runTestbed(t, 'screenshot-settle')
  assert.equal(exitCode, 0, JSON.stringify(report.steps))
  assert.equal(report.pass, true)
  assert.ok(fs.existsSync(path.join(tmp, 'smoke-out', 'screenshot-settle', 'settle-shot.png')))
  const shotStep = report.steps.find((s) => s.op === 'screenshot')
  assert.equal(shotStep.ok, true)
})

test('input typeDelay：逐字输入（每字触发 input 事件）与 clear:false 末尾追加；不写保持整段 fill', async (t) => {
  const { report, exitCode } = await runTestbed(t, 'input-type-delay')
  assert.equal(exitCode, 0, JSON.stringify(report.steps.filter((s) => !s.ok)))
  assert.equal(report.pass, true)
  const inputSteps = report.steps.filter((s) => s.op === 'input')
  assert.equal(inputSteps.length, 2)
  assert.match(inputSteps[0].detail, /typeDelay=15/)
  assert.match(inputSteps[1].detail, /typeDelay=10/)
  const typeSteps = report.steps.filter((s) => s.op === 'type')
  assert.equal(typeSteps.length, 1)
  assert.match(typeSteps[0].detail, /type #name-input \(delay=10\)/)
})
