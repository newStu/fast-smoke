'use strict'
/**
 * 结构化配方库测试（场景探测方案 F2）：
 * - 配方库 schema 全绿 + 数量锚点（24 条薄起步，加配方时改锚点顺带核对族覆盖）；
 * - 防漂移：probe patterns 引用的配方 id 必须在库内（patterns ↔ data 两头）；
 * - 实例化契约：每条配方 × 桩选择器物化 → 步骤库校验零错误 → use 展开 → validateFlow 零错误；
 * - 代入语义：${selector} 烘焙不占参数、${caseValue} 首档默认、其余占位声明 null 参数。
 */
const { test } = require('node:test')
const assert = require('node:assert')

const { RECIPE_LIBRARY } = require('../dist/src/recipes/data.cjs')
const { validateRecipeLibrary, collectPlaceholders } = require('../dist/src/recipes/schema.cjs')
const { materializeProbeRecipes } = require('../dist/src/recipes/materialize.cjs')
const { validateStepLibrary, mergeStepLibraries, expandFlowSteps } = require('../dist/src/lib/stepLibrary.cjs')
const { validateFlow } = require('../dist/src/flowSchema.cjs')

test('配方库：schema 全绿、id 唯一、66 条锚点', () => {
  const check = validateRecipeLibrary(RECIPE_LIBRARY)
  assert.strictEqual(check.ok, true, JSON.stringify(check.errors, null, 2))
  assert.strictEqual(RECIPE_LIBRARY.length, 66, '配方数锚点（加配方时同步改）')
})

test('防漂移：probe patterns 引用的配方 id 都在库内，且 appliesTo 对得上模式', () => {
  const patternsModule = require('../dist/src/probe/patterns.cjs')
  // 直接从源构造引用面：读 patterns 源码里的 recipes 字段最可靠——改为对 classifyProbeEvidence 的产物断言
  // 这里用纯证据驱动：给一组覆盖 14 模式的证据，归类后核对每条 recipes 引用存在 + appliesTo === pattern.id
  const ids = new Set(RECIPE_LIBRARY.map((r) => r.id))
  const samplePatterns = patternsModule.classifyProbeEvidence({
    url: 'http://t/x', title: 't',
    controls: [
      { tag: 'textarea', type: null, role: null, id: null, testid: null, name: null, placeholder: '备注', ariaLabel: null, text: '', contentEditable: false, disabled: false, required: false, inForm: false, nth: 1 },
      { tag: 'div', type: null, role: null, id: null, testid: null, name: null, placeholder: null, ariaLabel: null, text: '', contentEditable: true, disabled: false, required: false, inForm: false, nth: 1 },
      { tag: 'select', type: null, role: null, id: null, testid: null, name: null, placeholder: null, ariaLabel: null, text: '', contentEditable: false, disabled: false, required: false, inForm: false, nth: 1 },
      { tag: 'button', type: null, role: 'tab', id: null, testid: null, name: null, placeholder: null, ariaLabel: null, text: '概览', contentEditable: false, disabled: false, required: false, inForm: false, nth: 1 },
      { tag: 'input', type: 'file', role: null, id: null, testid: null, name: null, placeholder: null, ariaLabel: null, text: '', contentEditable: false, disabled: false, required: false, inForm: false, nth: 1 },
      { tag: 'input', type: 'date', role: null, id: null, testid: null, name: null, placeholder: null, ariaLabel: null, text: '', contentEditable: false, disabled: false, required: false, inForm: false, nth: 1 },
      { tag: 'input', type: 'search', role: null, id: null, testid: null, name: null, placeholder: '搜索', ariaLabel: null, text: '', contentEditable: false, disabled: false, required: false, inForm: false, nth: 1 },
      { tag: 'input', type: 'checkbox', role: null, id: null, testid: null, name: null, placeholder: null, ariaLabel: '全选', text: '', contentEditable: false, disabled: false, required: false, inForm: false, nth: 1 },
      { tag: 'input', type: 'checkbox', role: null, id: null, testid: null, name: null, placeholder: null, ariaLabel: null, text: '', contentEditable: false, disabled: false, required: false, inForm: false, nth: 2 },
      { tag: 'input', type: 'checkbox', role: null, id: null, testid: null, name: null, placeholder: null, ariaLabel: null, text: '', contentEditable: false, disabled: false, required: false, inForm: false, nth: 3 },
      { tag: 'input', type: 'checkbox', role: null, id: null, testid: null, name: null, placeholder: null, ariaLabel: null, text: '', contentEditable: false, disabled: false, required: false, inForm: false, nth: 4 },
      { tag: 'button', type: null, role: null, id: null, testid: null, name: null, placeholder: null, ariaLabel: '下一页', text: '', contentEditable: false, disabled: false, required: false, inForm: false, nth: 1 },
      { tag: 'button', type: null, role: null, id: null, testid: null, name: null, placeholder: null, ariaLabel: null, text: '提交', contentEditable: false, disabled: false, required: false, inForm: true, nth: 2 },
      { tag: 'div', type: null, role: 'progressbar', id: null, testid: null, name: null, placeholder: null, ariaLabel: '处理中', text: '', contentEditable: false, disabled: false, required: false, inForm: false, nth: 1 },
      { tag: 'input', type: 'text', role: 'combobox', id: null, testid: null, name: null, placeholder: '输入命令', ariaLabel: null, text: '', contentEditable: false, disabled: false, required: false, inForm: false, nth: 1, ariaAutocomplete: 'list' },
      { tag: 'a', type: null, role: null, id: null, testid: null, name: null, placeholder: null, ariaLabel: null, text: '导出CSV', contentEditable: false, disabled: false, required: false, inForm: false, nth: 1, hasDownload: true },
      { tag: 'a', type: null, role: null, id: null, testid: null, name: null, placeholder: null, ariaLabel: null, text: '新页签打开', contentEditable: false, disabled: false, required: false, inForm: false, nth: 2, targetBlank: true },
      { tag: 'div', type: null, role: 'button', id: null, testid: null, name: null, placeholder: null, ariaLabel: null, text: '卡片1', contentEditable: false, disabled: false, required: false, inForm: false, nth: 1, draggable: true },
      { tag: 'button', type: null, role: null, id: null, testid: null, name: null, placeholder: null, ariaLabel: null, text: '复制链接', contentEditable: false, disabled: false, required: false, inForm: false, nth: 3 },
      { tag: 'button', type: null, role: null, id: null, testid: null, name: null, placeholder: null, ariaLabel: null, text: '删除条目', contentEditable: false, disabled: false, required: false, inForm: false, nth: 4 },
    ],
    structs: {
      tabCount: 1, tabTexts: ['概览'], dialogCount: 0, dialogTriggerTexts: ['新建'], tableCount: 1, tableHeaderTexts: ['名称'],
      formRequiredCount: 1, pagerTexts: ['1 2 3'], maxListChildren: 60, dateHints: [], searchHints: [], pollTexts: ['处理中'],
      iframeCount: 1, draggableCount: 1, blankLinkCount: 1, downloadHints: ['导出CSV'], copyHints: ['复制链接'], deleteHints: ['删除条目'],
    },
  })
  assert.ok(samplePatterns.length >= 18, '覆盖面锚点: ' + samplePatterns.map((p) => p.id).join(','))
  for (const pattern of samplePatterns) {
    assert.ok(pattern.recipes.length, pattern.id + ' 未挂配方')
    for (const recipeId of pattern.recipes) {
      assert.ok(ids.has(recipeId), pattern.id + ' 引用了库外配方: ' + recipeId)
      const recipe = RECIPE_LIBRARY.find((r) => r.id === recipeId)
      assert.strictEqual(recipe.appliesTo, pattern.id, '配方 ' + recipeId + ' appliesTo(' + recipe.appliesTo + ') 与模式 ' + pattern.id + ' 不符')
    }
  }
})

/** 每条配方 × 桩选择器 → 物化节点；返回展开所需的桩参数。 */
function stubFlowFor(library, nodeName) {
  const params = {}
  const declared = library.steps[nodeName].params || {}
  for (const [key, value] of Object.entries(declared)) {
    params[key] = value === null ? 'stub-' + key : value
  }
  return {
    kind: 'smoke-flow',
    version: 1,
    name: 'recipe-smoke-' + nodeName.replace(/[^A-Za-z0-9]/g, '-').slice(0, 60),
    scenarioType: 'interaction',
    steps: [{ use: nodeName, ...params }],
  }
}

test('实例化契约：每条配方物化 → 步骤库校验 → use 展开 → validateFlow 全链零错误', () => {
  // 24 条配方各物化一个节点（桩选择器 text=桩），全库一次校验
  const fakePatterns = RECIPE_LIBRARY.map((recipe) => ({
    id: recipe.appliesTo,
    confidence: 'high',
    matches: [{ selector: 'text=桩', tag: 'button', text: '桩', kind: 'text' }],
    recipes: [recipe.id],
  }))
  const { library, nodes } = materializeProbeRecipes(fakePatterns)
  assert.strictEqual(nodes.length, RECIPE_LIBRARY.length)
  const check = mergeStepLibraries([{ path: 'probe.steps.json', lib: library }])
  assert.strictEqual(check.ok, true, JSON.stringify(check.errors, null, 2))

  // 每节点：use 展开 → validateFlow 零错误（含空数据表 / 单条数据边界）
  for (const node of nodes) {
    const flow = stubFlowFor(library, node.name)
    const expanded = expandFlowSteps(flow, check.library, {})
    assert.strictEqual(expanded.ok, true, node.name + ' 展开失败: ' + JSON.stringify(expanded.errors))
    const validation = validateFlow(expanded.flow)
    assert.strictEqual(validation.ok, true, node.name + ' flow 校验失败: ' + JSON.stringify(validation.errors))
  }
})

test('代入语义：selector 烘焙不占参数；caseValue 首档默认；其余占位 null 参数', () => {
  const { library, nodes } = materializeProbeRecipes([
    { id: 'input-text', confidence: 'high', matches: [{ selector: '#username', tag: 'input', text: '', kind: 'id' }], recipes: ['input-text-basics'] },
    { id: 'tab-switch', confidence: 'high', matches: [{ selector: 'text=A', tag: 'button', text: 'A', kind: 'text' }], recipes: ['tab-switch-competition'] },
  ])
  const basics = nodes.find((n) => n.recipeId === 'input-text-basics')
  const def = library.steps[basics.name]
  assert.ok(!JSON.stringify(def.steps).includes('${selector}'), 'selector 应烘焙进 steps')
  assert.strictEqual(def.params.caseValue, '普通文案', 'caseValue 首档默认')
  // 竞争配方：selector 烘焙（text=A 同时进 target 与 urlPattern 无关——urlPattern 是 tabA/B 桩参数）
  const competition = nodes.find((n) => n.recipeId === 'tab-switch-competition')
  const compDef = library.steps[competition.name]
  assert.ok(!JSON.stringify(compDef.steps).includes('${selector}'))
  assert.ok(!JSON.stringify(compDef.steps).includes('${caseValue}'))
  for (const key of ['tabA', 'tabB', 'apiA', 'apiB']) {
    assert.strictEqual(compDef.params[key], null, key + ' 应是 null 参数')
  }
  assert.strictEqual(compDef.meta.probe.recipeId, 'tab-switch-competition')
  assert.strictEqual(compDef.meta.probe.selector, 'text=A')
})

test('物化节点库整体可过 --steps 引用（mergeStepLibraries 重名防护）', () => {
  const { library } = materializeProbeRecipes([
    { id: 'input-text', confidence: 'high', matches: [{ selector: '#a', tag: 'input', text: '', kind: 'id' }, { selector: '#b', tag: 'input', text: '', kind: 'id' }], recipes: ['input-text-basics'] },
  ])
  // 同配方两个匹配 → 两个节点、名字唯一
  const names = Object.keys(library.steps)
  assert.strictEqual(names.length, 2)
  assert.notStrictEqual(names[0], names[1])
  const check = validateStepLibrary(library)
  assert.strictEqual(check.ok, true, JSON.stringify(check.errors))
})

test('模式级配方（matches 空）物化：${selector} 不烘焙、声明 null 参数，步骤库校验仍绿', () => {
  const { library, nodes } = materializeProbeRecipes([
    { id: 'pagination', confidence: 'low', matches: [], recipes: ['pagination-state-keep'] },
  ])
  const def = library.steps[nodes[0].name]
  assert.strictEqual(JSON.stringify(def.steps).includes('${selector}'), true, '无 match 保留占位')
  assert.strictEqual(def.params.selector, null, 'selector 声明为 null 参数（flow 必须给）')
  const check = validateStepLibrary(library)
  assert.strictEqual(check.ok, true, JSON.stringify(check.errors))
})
