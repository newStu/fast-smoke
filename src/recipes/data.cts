/**
 * 结构化配方库 —— 配方数据（场景探测方案 F2，随包分发的唯一真源，Q3 拍板）。
 * 24 条配方 / 16 族薄起步；坑注记随骨架走（notes 引 recipes.md 已沉淀的坑，物化进节点后 AI 不用读注记）。
 * 防漂移三处锚点：本数据 ↔ smoke-flow recipes.md「结构化配方库对照」节 ↔ smoke-case references/families.md
 * （test/recipes-drift.test.cjs 锁两头）。
 * 版本门槛：引用 0.5.0 引擎新 op（responseOrder / mock hold）的配方带 minRunnerVersion + fallbackRecipe 降级引用。
 */

import type { Recipe } from './schema.cjs'

const RECIPE_LIBRARY: Recipe[] = [
  // ── 输入族（text / number / email 数据表在各自配方）─────────────────────
  {
    id: 'input-text-basics',
    appliesTo: 'input-text',
    scenarioType: 'interaction',
    name: '文本输入基础面',
    intent: '数据表驱动验证文本输入的接受 / 清空 / 边界行为（逐档跑，档名即用例名）',
    steps: [
      { op: 'input', target: '${selector}', value: '${caseValue}', clear: true },
    ],
    dataSets: [
      { name: '正常值', value: '普通文案', expectHint: '正常接受并回显' },
      { name: '空值', value: '', expectHint: '必填校验提示，或按业务允许空' },
      { name: '超长256字', value: '超'.repeat(256), expectHint: '截断 / 限制提示 / 正常接受，按业务' },
      { name: '特殊字符', value: '<>&"\' 😀', expectHint: '转义正确、不破坏布局' },
      { name: '前后空格', value: '  x  ', expectHint: 'trim 或保留，按业务' },
      { name: '纯换行', value: '\n\n', expectHint: '按业务处理（单行输入通常不接受换行）' },
    ],
    notes: [
      'input 后按业务补 evaluate/assert 校验 value 回显（interaction 纪律，见 smoke-flow recipes.md）',
      '同 type 多个输入用 probe 已消歧的 selector；改前跑 --dry-run 验 strict 唯一',
    ],
  },
  {
    id: 'input-text-required-submit',
    appliesTo: 'form-validate',
    scenarioType: 'error-empty',
    name: '必填空提交',
    intent: '必填项留空提交 → 校验提示出现、请求不发',
    steps: [
      { op: 'input', target: '${selector}', value: '', clear: true },
      { op: 'click', target: '${selector}' },
      { op: 'wait', target: '${hintTarget}', state: 'visible', timeout: 5000 },
      { op: 'request', urlPattern: '${submitApi}', atMost: 0, timeout: 2000 },
    ],
    dataSets: [],
    notes: [
      'hintTarget 是校验提示容器，probe 探不到业务语义——由 AI 按页面结构挑，dry-run 验证',
      'submitApi 不确定时先用 apiCapture 摸真实流量再写 urlPattern（契约方案坑：boot 期请求要整页 reload 后再断言）',
    ],
  },
  {
    id: 'input-rich-typing',
    appliesTo: 'input-rich',
    scenarioType: 'interaction',
    name: '富文本输入',
    intent: 'contenteditable composer 的键盘输入与内容落定',
    steps: [
      { op: 'click', target: '${selector}' },
      { op: 'input', target: '${selector}', value: 'hi', typeDelay: 15 },
      { op: 'input', target: '${selector}', value: ' there', typeDelay: 10, clear: false },
      { op: 'evaluate', js: '() => { const el = document.activeElement; return el && el.isContentEditable ? (el.innerText || "").trim() : null }', save: 'richText' },
    ],
    dataSets: [],
    notes: [
      '富文本 composer（contenteditable）input/type 全路径支持（2026-12-26 富文本修复单）：逐字 input+typeDelay、末尾追加 clear:false（runner 键盘置尾）、默认清空是全选删除——不再需要 key op 逐字绕行，CJK 文案照常可用',
      '中文输入法组合期行为不要在这里测（IME 组合三件套见 input-ime-composition 与 coding-style §15）',
    ],
  },
  {
    id: 'input-ime-composition',
    appliesTo: 'input-text',
    scenarioType: 'interaction',
    name: 'IME 组合期三件套',
    intent: '合成 composition 事件验证组合期不提交 / 组合结束才落值（v-model composing 守卫）',
    steps: [
      { op: 'click', target: '${selector}' },
      { op: 'evaluate', js: '() => { const el = document.activeElement; if (!el) return "no-focus"; const opts = { bubbles: true, cancelable: true }; el.dispatchEvent(new Event("compositionstart", opts)); el.dispatchEvent(new CompositionEvent("compositionupdate", { ...opts, data: "nihong" })); el.dispatchEvent(new Event("input", opts)); el.dispatchEvent(new CompositionEvent("compositionend", { ...opts, data: "nihongo" })); return "dispatched" }', save: 'imeState' },
      { op: 'evaluate', js: '() => String(document.activeElement ? document.activeElement.value : "")', save: 'afterIme' },
    ],
    dataSets: [],
    notes: [
      '组合期（isComposing）状态不应更新、textarea 的 value attribute 应为 null——判定按业务框架（Vue v-model 守卫是样板，coding-style §15）',
      'headless 里合成的 CompositionEvent 走的是事件合成不是真 IME——测的是前端监听纪律，不是输入法本体',
    ],
  },
  {
    id: 'number-input-bounds',
    appliesTo: 'input-text',
    scenarioType: 'interaction',
    name: '数字输入边界',
    intent: '数字输入框的等价类 / 边界值数据表驱动',
    steps: [
      { op: 'input', target: '${selector}', value: '${caseValue}', clear: true },
    ],
    dataSets: [
      { name: '正常值', value: '42', expectHint: '正常接受' },
      { name: '零', value: '0', expectHint: '接受（注意与「未填」的区分）' },
      { name: '负数', value: '-7', expectHint: '按业务：接受 / 拒绝 / 提示' },
      { name: '小数', value: '3.14', expectHint: '按精度要求处理' },
      { name: '超大值', value: '99999999999999', expectHint: '上限截断 / 提示 / 正常接受' },
      { name: '非数字字符', value: 'abc', expectHint: '拒绝输入或校验提示' },
      { name: '前导零', value: '007', expectHint: '按业务保留或归一' },
    ],
    notes: ['number 类型输入在 headless 里 value 会被浏览器拦非法字符——非数字档的判定看前端校验层'],
  },
  {
    id: 'email-input-format',
    appliesTo: 'input-text',
    scenarioType: 'interaction',
    name: '邮箱输入格式',
    intent: '邮箱输入的格式族数据表驱动',
    steps: [
      { op: 'input', target: '${selector}', value: '${caseValue}', clear: true },
    ],
    dataSets: [
      { name: '正常邮箱', value: 'user@example.com', expectHint: '接受' },
      { name: '缺@', value: 'user.example.com', expectHint: '校验提示' },
      { name: '缺域名', value: 'user@', expectHint: '校验提示' },
      { name: '双@', value: 'a@b@c', expectHint: '校验提示' },
      { name: '中文域名', value: '用户@例子.中国', expectHint: '按业务：国际化邮箱支持面' },
    ],
    notes: ['type=email 浏览器有内建校验，提交态判定要过 form-validate 族配套用例'],
  },
  // ── 选择族 ─────────────────────────────────────────────────────
  {
    id: 'select-change-trigger',
    appliesTo: 'select',
    scenarioType: 'api-assert',
    name: '选择触发请求',
    intent: '选择选项后触发对应数据请求（选项即触发的联动面）',
    steps: [
      { op: 'selectOption', target: '${selector}', label: '${optionLabel}' },
      { op: 'request', urlPattern: '${loadUrlPattern}', atLeast: 1, timeout: 5000 },
    ],
    dataSets: [],
    notes: [
      'optionLabel 用可见文本；自绘下拉（role=combobox）不能走 selectOption——先 dry-run 判定再改 click 路线',
      'loadUrlPattern 从 apiCapture / 报告请求尾部抄（boot 期请求要先 reload 再断言）',
    ],
  },
  // ── 切换 / 竞争族 ────────────────────────────────────────────────
  {
    id: 'tab-switch-basic',
    appliesTo: 'tab-switch',
    scenarioType: 'interaction',
    name: 'Tab 基础切换',
    intent: '两个 tab 来回切换，面板可见性互斥',
    steps: [
      { op: 'click', target: '${tabA}' },
      { op: 'wait', target: '${panelA}', state: 'visible', timeout: 5000 },
      { op: 'click', target: '${tabB}' },
      { op: 'wait', target: '${panelB}', state: 'visible', timeout: 5000 },
    ],
    dataSets: [],
    notes: ['panelA / panelB 是两个 tab 对应的面板容器，probe 只探到 tab 本身——面板选择器由 AI 按页面结构挑'],
  },
  {
    id: 'tab-switch-competition',
    appliesTo: 'tab-switch',
    scenarioType: 'request-order',
    name: 'Tab 快速切换接口竞争',
    intent: '连续切 tab 时慢接口的旧响应不得覆盖新视图（竞态面）',
    minRunnerVersion: '0.5.0',
    fallbackRecipe: 'tab-switch-basic',
    steps: [
      { op: 'mock', urlPattern: '${apiA}', action: 'fulfill', status: 200, json: { view: 'A' }, delayMs: 800, id: 'probeTabA' },
      { op: 'mock', urlPattern: '${apiB}', action: 'fulfill', status: 200, json: { view: 'B' }, delayMs: 300, id: 'probeTabB' },
      { op: 'click', target: '${tabA}' },
      { op: 'click', target: '${tabB}' },
      { op: 'responseOrder', first: { urlPattern: '${apiA}' }, second: { urlPattern: '${apiB}' }, expect: ['second-finishes-before-first'] },
    ],
    dataSets: [],
    notes: [
      '语义：先点的 A 接口慢（800ms）、后点的 B 快（300ms）→ B 必须先完成；A 后到时前端必须丢弃旧响应',
      'A 旧响应覆盖判定要按业务补 evaluate/assert（检查面板内容仍是 B 视图）——本骨架只断言完成时序',
      '需 fast-smoke ≥0.5.0（responseOrder）；低版本用 fallbackRecipe',
    ],
  },
  // ── 连点防抖族 ───────────────────────────────────────────────────
  {
    id: 'submit-double-click-guard',
    appliesTo: 'form-validate',
    scenarioType: 'api-assert',
    name: '提交按钮连点防抖',
    intent: '提交按钮快速连点 N 次只发一次请求（重复提交是最高频线上 bug 面）',
    steps: [
      { op: 'mock', urlPattern: '${submitApi}', action: 'fulfill', status: 200, json: { ok: true }, delayMs: 300 },
      { op: 'click', target: '${selector}' },
      { op: 'click', target: '${selector}' },
      { op: 'click', target: '${selector}' },
      { op: 'request', urlPattern: '${submitApi}', atMost: 1, timeout: 3000 },
    ],
    dataSets: [],
    notes: [
      '连点间隔为 0（三条 click 连发）；真实用户间隔更大时按业务放宽断言（atMost 2）',
      '若按钮有 loading 禁动态，第三下可能点不到——那也是防抖生效的证据，看 click 是否报 disabled',
    ],
  },
  // ── 弹窗族 ─────────────────────────────────────────────────────
  {
    id: 'dialog-open-esc-mask',
    appliesTo: 'dialog',
    scenarioType: 'interaction',
    name: '弹窗开关三态',
    intent: '打开弹窗 → Esc 关闭 → 不留遮罩残骸',
    steps: [
      { op: 'click', target: '${selector}' },
      { op: 'wait', target: '${dialogSelector}', state: 'visible', timeout: 5000 },
      { op: 'key', key: 'Escape' },
      { op: 'waitGone', target: '${dialogSelector}', timeout: 3000 },
    ],
    dataSets: [],
    notes: [
      'probe 探到弹层触发按钮（aria-haspopup / 语义类名）；dialogSelector 由 AI 按页面挑（role=dialog / 弹层容器）',
      '遮罩残骸检查：waitGone 后按业务补 assert body overflow 样式复位（弹窗族常见坑）',
    ],
  },
  {
    id: 'dialog-focus-cycle',
    appliesTo: 'dialog',
    scenarioType: 'interaction',
    name: '弹窗键盘焦点圈闭',
    intent: 'Tab 在弹窗内循环、Esc 可退、Enter 触发焦点元素',
    steps: [
      { op: 'click', target: '${selector}' },
      { op: 'wait', target: '${dialogSelector}', state: 'visible', timeout: 5000 },
      { op: 'key', key: 'Tab' },
      { op: 'key', key: 'Tab' },
      { op: 'evaluate', js: '() => { const el = document.activeElement; const dlg = document.querySelector("[role=dialog]"); return dlg && el && dlg.contains(el) ? "inside" : "outside" }', save: 'focusWhere' },
      { op: 'key', key: 'Escape' },
    ],
    dataSets: [],
    notes: ['focusWhere 的判定按业务：焦点圈闭（focus trap）是弹窗可及性面，不是所有实现都做——按业务拍板'],
  },
  // ── 上传族 ─────────────────────────────────────────────────────
  {
    id: 'upload-success-fail',
    appliesTo: 'upload',
    scenarioType: 'interaction',
    name: '上传成功 / 失败态',
    intent: '真文件上传成功 + mock abort 失败态两面',
    steps: [
      { op: 'upload', target: '${selector}', files: ['${file}'] },
      { op: 'request', urlPattern: '${uploadApi}', atLeast: 1, timeout: 10000 },
    ],
    dataSets: [],
    notes: [
      'files 相对 flow 运行 cwd；失败态另写一条 flow：mock uploadApi action abort 后断言错误提示（error-empty 族）',
      '超限文件（大小 / 数量）是业务校验面，probe 探不到——按业务补数据',
    ],
  },
  // ── 表单校验族（错误态）──────────────────────────────────────────
  {
    id: 'form-mock-500-error',
    appliesTo: 'form-validate',
    scenarioType: 'error-empty',
    name: '表单提交服务端 500',
    intent: 'mock 提交接口 500 → 错误提示出现、表单不丢数据',
    steps: [
      { op: 'mock', urlPattern: '${submitApi}', action: 'fulfill', status: 500, json: { error: 'server error' } },
      { op: 'click', target: '${selector}' },
      { op: 'wait', target: '${errorTarget}', state: 'visible', timeout: 5000 },
    ],
    dataSets: [],
    notes: ['errorTarget 是错误提示容器；「表单不丢数据」按业务补 input 值断言'],
  },
  // ── 多选全选族 ──────────────────────────────────────────────────
  {
    id: 'checkbox-select-all-indeterminate',
    appliesTo: 'checkbox-group',
    scenarioType: 'interaction',
    name: '全选 / 反选 / indeterminate',
    intent: '主控全选 → 子项全勾；取消一个子项 → 主控半选态',
    steps: [
      { op: 'click', target: '${selector}' },
      { op: 'evaluate', js: '() => { const boxes = [...document.querySelectorAll("input[type=checkbox]")]; return boxes.every(b => b.checked) ? "all-checked" : "not-all" }', save: 'allState' },
      { op: 'click', target: '${childSelector}' },
      { op: 'evaluate', js: '() => { const boxes = [...document.querySelectorAll("input[type=checkbox]")]; const master = boxes[0]; return JSON.stringify({ masterChecked: master.checked, masterIndeterminate: master.indeterminate, childCount: boxes.length - 1 }) }', save: 'partialState' },
    ],
    dataSets: [],
    notes: [
      'selector 是 probe 代入的全选主控；childSelector 在 flow 里从 probe 匹配里挑任一子项',
      'self-rendered 多选（role=checkbox 无 input）读不到 checked——按页面实现改 evaluate 取 aria-checked',
    ],
  },
  // ── 分页族 ─────────────────────────────────────────────────────
  {
    id: 'pagination-state-keep',
    appliesTo: 'pagination',
    scenarioType: 'interaction',
    name: '翻页与筛选重置',
    intent: '翻页后数据变化；筛选变化时页码重置回第 1 页',
    steps: [
      { op: 'click', target: '${selector}' },
      { op: 'request', urlPattern: '${listApi}', atLeast: 1, timeout: 5000 },
      { op: 'click', target: '${filterSelector}' },
      { op: 'request', urlPattern: '${listApi}', atLeast: 1, timeout: 5000 },
    ],
    dataSets: [],
    notes: [
      '「页码重置」的判定按业务补（读页码高亮态或列表首项）——骨架只断言翻页 / 筛选各发了一次列表请求',
      'selector 是 probe 代入的下一页语义按钮；filterSelector 在 flow 里按业务挑筛选控件',
    ],
  },
  // ── 懒加载族 ───────────────────────────────────────────────────
  {
    id: 'list-lazy-scroll-count',
    appliesTo: 'list-lazy',
    scenarioType: 'api-assert',
    name: '滚动懒加载次数',
    intent: '滚动到底触发分批加载，次数有上界（不死循环）',
    steps: [
      { op: 'scroll', target: '${listSelector}', to: 'bottom' },
      { op: 'request', urlPattern: '${loadApi}', atLeast: 1, timeout: 5000 },
      { op: 'scroll', target: '${listSelector}', to: 'bottom' },
      { op: 'request', urlPattern: '${loadApi}', atLeast: 2, timeout: 5000 },
    ],
    dataSets: [],
    notes: [
      'atLeast 递增是「每滚一次加载一批」的口径；「全部加载完不再发」的口径用 atMost 封顶（第 N 次滚动后）',
      'listSelector 给滚动容器（长列表本体或其滚动父级），probe 长列表启发只给「存在长列表」信号',
    ],
  },
  // ── 搜索防抖族 ──────────────────────────────────────────────────
  {
    id: 'search-debounce-count',
    appliesTo: 'search-debounce',
    scenarioType: 'api-assert',
    name: '搜索防抖次数上界',
    intent: '逐字输入多次、停顿后才发请求——请求次数有上界（不逐字发）',
    steps: [
      { op: 'mock', urlPattern: '${searchApi}', action: 'fulfill', status: 200, json: { items: [] }, delayMs: 50 },
      { op: 'input', target: '${selector}', value: 'a', clear: true, typeDelay: 60 },
      { op: 'input', target: '${selector}', value: 'ab', clear: false, typeDelay: 60 },
      { op: 'input', target: '${selector}', value: 'abc', clear: false, typeDelay: 60 },
      { op: 'request', urlPattern: '${searchApi}', count: 1, timeout: 3000 },
    ],
    dataSets: [],
    notes: [
      'count:1 = 三次输入只发一次（停顿后防抖合并）；防抖窗口比 typeDelay 长是前提，按业务调 count 上界',
      '「逐字都发」的实现在这里会 fail——那正是要抓的反模式',
    ],
  },
  // ── 日期族 ─────────────────────────────────────────────────────
  {
    id: 'date-pick-boundary',
    appliesTo: 'date-picker',
    scenarioType: 'interaction',
    name: '日期选择与越界值',
    intent: '选择日期生效；越界 / 非法值被拦或提示',
    steps: [
      { op: 'input', target: '${selector}', value: '2026-01-15', clear: true },
      { op: 'evaluate', js: '() => String(document.activeElement ? document.activeElement.value : "")', save: 'picked' },
      { op: 'input', target: '${selector}', value: '2026-13-99', clear: true },
    ],
    dataSets: [],
    notes: [
      'type=date 浏览器拦非法值（value 回空）——越界档判定看业务校验层提示',
      '自绘日历（类名启发）不能走 input op——先 dry-run，再走 click 路线（日历格通常是 text= 可点）',
    ],
  },
  // ── 刷新保持族 ──────────────────────────────────────────────────
  {
    id: 'reload-state-keep',
    appliesTo: 'pagination',
    scenarioType: 'condition',
    name: '刷新保持',
    intent: '筛选 / 分页状态整页 reload 后保持（URL query 持久化）或按业务重置',
    steps: [
      { op: 'click', target: '${selector}' },
      { op: 'evaluate', js: '() => location.href', save: 'beforeReload' },
      { op: 'goto', path: '/' },
      { op: 'evaluate', js: '() => location.href', save: 'afterReload' },
    ],
    dataSets: [],
    notes: [
      '保持语义：afterReload 仍带状态 query（或页面恢复到第 2 页）——按业务补断言；重置语义：回到默认页也算过',
      'goto path 是「回到入口」不是 reload——要真刷新语义用 goto 同 URL（引擎 goto 是整页导航）',
    ],
  },
  // ── 会话过期族 ──────────────────────────────────────────────────
  {
    id: 'session-expired-401',
    appliesTo: 'dialog',
    scenarioType: 'condition',
    name: '会话过期 401',
    intent: '任意接口 mock 401 → 跳登录 / 禁用态（会话过期处理面）',
    steps: [
      { op: 'mock', urlPattern: '${anyApi}', action: 'fulfill', status: 401, json: { error: 'unauthorized' } },
      { op: 'click', target: '${selector}' },
      { op: 'wait', target: '${expiredTarget}', state: 'visible', timeout: 5000 },
    ],
    dataSets: [],
    notes: [
      'expiredTarget 是登录跳转页元素或禁用态标记；403 同款换 status',
      'setup 期（登录态构造）放 flow.setup，不混进本配方',
    ],
  },
  // ── 大数据量族 ──────────────────────────────────────────────────
  {
    id: 'large-list-render',
    appliesTo: 'list-lazy',
    scenarioType: 'content',
    name: '大数据量渲染',
    intent: '千行级列表渲染结构完整（不空屏 / 不错位），可与 perf 字段同 flow 衔接',
    steps: [
      { op: 'mock', urlPattern: '${listApi}', action: 'fulfill', status: 200, json: { items: 'LARGE_ARRAY_PLACEHOLDER' } },
      { op: 'wait', target: '${rowSelector}', state: 'visible', timeout: 10000 },
      { op: 'evaluate', js: '() => document.querySelectorAll("[role=row], tbody tr, li").length', save: 'renderedRows' },
    ],
    dataSets: [],
    notes: [
      'LARGE_ARRAY_PLACEHOLDER 换成真实造数（mock json 里写死千行样例，或 bodyFile 挂大 JSON）',
      '要测加载性能加 flow 顶层 perf.budget（性能分析单的板块，判定口径分开）',
    ],
  },
  // ── 表格族 ─────────────────────────────────────────────────────
  {
    id: 'table-sort-toggle',
    appliesTo: 'table-sort',
    scenarioType: 'interaction',
    name: '表头排序切换',
    intent: '点表头排序切换（升 / 降序），数据顺序跟着变',
    steps: [
      { op: 'click', target: '${selector}' },
      { op: 'evaluate', js: '() => { const rows = [...document.querySelectorAll("tbody tr, [role=row]")]; return rows.slice(0, 3).map(r => (r.innerText || "").split("\\n")[0]).join("|") }', save: 'orderAsc' },
      { op: 'click', target: '${selector}' },
      { op: 'evaluate', js: '() => { const rows = [...document.querySelectorAll("tbody tr, [role=row]")]; return rows.slice(0, 3).map(r => (r.innerText || "").split("\\n")[0]).join("|") }', save: 'orderDesc' },
    ],
    dataSets: [],
    notes: [
      '排序判定：orderAsc 与 orderDesc 首行不同（数据够多时）；只有一两行的表排不出——按业务选数据面',
      'selector 是 probe 代入的表头文本 text= 选择器（表头单元格本身就是排序入口）',
    ],
  },
  // ── 轮询任务族 ──────────────────────────────────────────────────
  {
    id: 'poll-until-done',
    appliesTo: 'poll-status',
    scenarioType: 'api-assert',
    name: '轮询到终态',
    intent: 'mock sequence 确定性轮询流（running→done）+ 次数断言 + 终态等待',
    steps: [
      { op: 'mock', urlPattern: '${statusApi}', action: 'fulfill', status: 200, sequence: [{ action: 'fulfill', json: { state: 'running' } }, { action: 'fulfill', json: { state: 'running' } }, { action: 'fulfill', json: { state: 'done' } }] },
      { op: 'click', target: '${selector}' },
      { op: 'request', urlPattern: '${statusApi}', atLeast: 3, timeout: 10000 },
      { op: 'wait', target: '${doneTarget}', state: 'visible', timeout: 10000 },
    ],
    dataSets: [],
    notes: [
      'sequence 按命中次序改答（第 3 次 done）——确定性轮询流不靠 sleep 对时间',
      '长间隔轮询（30s / 1min）用 clock 五 op 假时钟确定性推进（V4 P3）：clockInstall → 触发 → clockFastForward 逐档推',
    ],
  },
]

export { RECIPE_LIBRARY }
