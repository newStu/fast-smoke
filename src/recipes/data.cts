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
  // ── 鉴权与权限族（原会话过期 401 独立成族）─────────────────────
  {
    id: 'session-expired-401',
    appliesTo: 'auth-permission',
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
      'expiredTarget 是登录跳转页元素或禁用态标记；403 另见 permission-403-deny',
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

  // ════════════════════════════════════════════════════════════════
  // 阶段二 A：承接新引擎能力的场景族（6 族 / 9 条）
  // ════════════════════════════════════════════════════════════════

  // ── 导出下载族（download）───────────────────────────────────────
  {
    id: 'export-download-verify',
    appliesTo: 'download',
    scenarioType: 'interaction',
    name: '导出文件下载校验',
    intent: '点击导出/下载触发浏览器下载，校验文件名、非空体积与可选文本内容',
    minRunnerVersion: '0.11.0',
    steps: [
      { op: 'download', target: '${selector}', filename: '${filenamePattern}', minBytes: 1, timeout: 10000, save: 'downloadedFile' },
    ],
    dataSets: [],
    notes: [
      'filenamePattern 支持子串或 /re/flags 正则；CSV/TXT 等纯文本导出可追加 containsText 校验内容',
      '下载产物自动落临时目录并在校验后清理，不污染工作区',
    ],
  },

  // ── 多页签族（multi-tab）────────────────────────────────────────
  {
    id: 'open-new-tab-and-return',
    appliesTo: 'multi-tab',
    scenarioType: 'navigation',
    name: '外链/新页签打开并返回',
    intent: '点击 target=_blank 或 window.open 入口 → 切入新页签断言内容 → 关闭并切回主页面',
    minRunnerVersion: '0.11.0',
    steps: [
      { op: 'expectPopup', target: '${selector}', urlPattern: '${popupUrlPattern}', name: 'popupTab', timeout: 10000 },
      { op: 'wait', target: '${popupContentTarget}', state: 'visible', timeout: 5000 },
      { op: 'closePage', name: 'popupTab' },
    ],
    dataSets: [],
    notes: [
      'expectPopup 默认自动切到新页签（switch: true）；closePage 后自动切回 index 0 主页签',
      '若 flow 中途失败，executor.dispose 会自动关闭所有附属页签，防止进程残留',
    ],
  },

  // ── 拖拽族（drag-drop）──────────────────────────────────────────
  {
    id: 'drag-sort-reorder',
    appliesTo: 'drag-drop',
    scenarioType: 'interaction',
    name: '列表/看板拖拽排序',
    intent: '将源项拖拽到目标位置，验证顺序变化',
    minRunnerVersion: '0.11.0',
    steps: [
      { op: 'drag', source: '${selector}', target: '${dropTarget}', steps: 8 },
      { op: 'wait', target: '${dropTarget}', state: 'visible', timeout: 5000 },
    ],
    dataSets: [],
    notes: [
      'Pointer 拖拽库（dnd-kit / Sortable）带 steps 走平滑鼠标移动；HTML5 原生 DnD 可省略 steps 走 dragTo',
      '排序结果判定按业务补 evaluate 检查 DOM 顺序或 request 断言排序持久化接口',
    ],
  },
  {
    id: 'upload-drag-drop',
    appliesTo: 'drag-drop',
    scenarioType: 'interaction',
    name: '拖放文件区上传',
    intent: '拖拽元素到拖放区或触发文件上传，验证落盘与接口请求',
    minRunnerVersion: '0.11.0',
    steps: [
      { op: 'upload', target: '${selector}', files: ['${file}'] },
      { op: 'wait', target: '${uploadedTarget}', state: 'visible', timeout: 10000 },
    ],
    dataSets: [],
    notes: ['拖放区通常内含或绑定 filechooser 入口，直接用 upload op 走真实文件选择'],
  },

  // ── 剪贴板族（clipboard）────────────────────────────────────────
  {
    id: 'copy-to-clipboard-verify',
    appliesTo: 'clipboard',
    scenarioType: 'interaction',
    name: '一键复制剪贴板校验',
    intent: '点击复制按钮 → 原生读取系统剪贴板校验内容一致',
    minRunnerVersion: '0.11.0',
    steps: [
      { op: 'click', target: '${selector}' },
      { op: 'clipboardAssert', contains: '${expectedClip}' },
    ],
    dataSets: [],
    notes: ['Chromium 自动授予 clipboard-read/write 权限；若环境拒绝权限会报 clipboard-denied'],
  },
  {
    id: 'paste-structured-text',
    appliesTo: 'clipboard',
    scenarioType: 'interaction',
    name: '剪贴板粘贴回填',
    intent: '先写入剪贴板 → 聚焦输入框按 Ctrl+V → 验证粘贴回填内容',
    minRunnerVersion: '0.11.0',
    steps: [
      { op: 'clipboardWrite', text: '${pasteText}' },
      { op: 'click', target: '${selector}' },
      { op: 'key', key: 'v', modifiers: ['Control'] },
    ],
    dataSets: [],
    notes: ['macOS 环境请将 modifiers 换为 Meta；粘贴后按业务补 evaluate 校验 value'],
  },

  // ── 原生弹窗族（native-dialog）──────────────────────────────────
  {
    id: 'native-confirm-cancel-exec',
    appliesTo: 'native-dialog',
    scenarioType: 'interaction',
    name: '原生 confirm 取消与确认',
    intent: '触发浏览器原生 confirm → 先取消不执行 → 再确认执行',
    minRunnerVersion: '0.11.0',
    steps: [
      { op: 'expectDialog', target: '${selector}', type: 'confirm', action: 'dismiss', contains: '${dialogHint}' },
      { op: 'expectDialog', target: '${selector}', type: 'confirm', action: 'accept', contains: '${dialogHint}' },
    ],
    dataSets: [],
    notes: ['带 target 的 expectDialog 原子挂监听再点击，避免 click 阻塞在原生弹窗上死锁'],
  },

  // ── 流式 / 实时推送族（realtime-stream）─────────────────────────
  {
    id: 'ai-sse-stream-complete',
    appliesTo: 'realtime-stream',
    scenarioType: 'api-assert',
    name: 'AI SSE 流式输出终态',
    intent: '触发 SSE 流式请求 → 捕获 text/event-stream → 断言关键片段与流结束',
    minRunnerVersion: '0.11.0',
    steps: [
      { op: 'streamCapture', urlPattern: '${streamApi}', kind: 'sse' },
      { op: 'click', target: '${selector}' },
      { op: 'streamAssert', urlPattern: '${streamApi}', kind: 'sse', contains: '${expectedChunk}', done: true, timeout: 15000 },
    ],
    dataSets: [],
    notes: ['SSE 捕获自动按双换行切分 data: 行；终态 UI 渲染按业务补 wait/assert'],
  },
  {
    id: 'ws-realtime-push',
    appliesTo: 'realtime-stream',
    scenarioType: 'api-assert',
    name: 'WebSocket 实时推送断言',
    intent: '监听 WebSocket 帧，验证触发动作后收到预期推送消息',
    minRunnerVersion: '0.11.0',
    steps: [
      { op: 'streamCapture', urlPattern: '${wsUrlPattern}', kind: 'ws' },
      { op: 'click', target: '${selector}' },
      { op: 'streamAssert', urlPattern: '${wsUrlPattern}', kind: 'ws', contains: '${expectedFrame}', minEvents: 1, timeout: 10000 },
    ],
    dataSets: [],
    notes: ['支持 contains 文本子串或 json 对象子集匹配两种断言口径'],
  },

  // ════════════════════════════════════════════════════════════════
  // 阶段二 B：引擎已有能力但配方库空白的场景族（7 族 / 17 条）
  // ════════════════════════════════════════════════════════════════

  // ── 弱网 / 空态 / 重试族（network-resilience）───────────────────
  {
    id: 'list-empty-state',
    appliesTo: 'network-resilience',
    scenarioType: 'error-empty',
    name: '列表空态占位渲染',
    intent: 'mock 接口返回空数组 → 空态占位可见且不残留骨架屏/旧数据',
    steps: [
      { op: 'mock', urlPattern: '${listApi}', action: 'fulfill', status: 200, json: { items: [] } },
      { op: 'click', target: '${selector}' },
      { op: 'wait', target: '${emptyTarget}', state: 'visible', timeout: 5000 },
    ],
    dataSets: [],
    notes: ['首屏列表需整页 reload（goto 带 query 参数）才能命中 mock'],
  },
  {
    id: 'slow-api-loading-state',
    appliesTo: 'network-resilience',
    scenarioType: 'interaction',
    name: '弱网慢接口三段式',
    intent: 'mock continue+delayMs 拖慢真实接口 → loading 出现 → 数据落地 → loading 消失',
    steps: [
      { op: 'mock', urlPattern: '${slowApi}', action: 'continue', delayMs: 800 },
      { op: 'click', target: '${selector}' },
      { op: 'wait', target: '${loadingTarget}', state: 'visible', timeout: 3000 },
      { op: 'waitGone', target: '${loadingTarget}', timeout: 5000 },
    ],
    dataSets: [],
    notes: ['action: continue 透传真实后端不改响应体；waitGone 超时必须大于 delayMs'],
  },
  {
    id: 'api-auto-retry-recover',
    appliesTo: 'network-resilience',
    scenarioType: 'api-assert',
    name: '接口失败自动重试恢复',
    intent: 'mock 前 2 次失败第 3 次成功 → 验证自动重试次数与终态恢复',
    steps: [
      { op: 'mock', urlPattern: '${retryApi}', failTimes: 2, status: 500, action: 'fulfill', json: { ok: true } },
      { op: 'click', target: '${selector}' },
      { op: 'request', urlPattern: '${retryApi}', count: 3, timeout: 10000 },
      { op: 'wait', target: '${recoveredTarget}', state: 'visible', timeout: 5000 },
    ],
    dataSets: [],
    notes: ['failTimes: 2 造前两次失败后恢复；总超时需覆盖前端退避重试时长'],
  },
  {
    id: 'offline-degrade-recovery',
    appliesTo: 'network-resilience',
    scenarioType: 'condition',
    name: '断网降级与手动重试恢复',
    intent: 'mock abort 模拟断网 → 降级提示出现 → 清除 mock 后点击重试恢复正常',
    steps: [
      { op: 'mock', urlPattern: '${targetApi}', action: 'abort' },
      { op: 'click', target: '${selector}' },
      { op: 'wait', target: '${offlineTarget}', state: 'visible', timeout: 5000 },
      { op: 'mock', urlPattern: '${targetApi}', action: 'abort', clear: true },
      { op: 'click', target: '${retryBtn}' },
    ],
    dataSets: [],
    notes: ['整页真断网可在 flow 顶层声明 throttle: "offline"'],
  },

  // ── 自动补全 / 命令面板族（combobox）────────────────────────────
  {
    id: 'combobox-trigger-select-close',
    appliesTo: 'combobox',
    scenarioType: 'interaction',
    name: '自动补全/命令面板三件套',
    intent: '逐字输入唤出候选项 → 选中并关闭面板 → 继续输入不丢焦点且菜单不回弹',
    steps: [
      { op: 'input', target: '${selector}', value: '${triggerText}', typeDelay: 25 },
      { op: 'wait', target: '${menuSelector}', state: 'visible', timeout: 5000 },
      { op: 'key', key: 'Enter' },
      { op: 'waitGone', target: '${menuSelector}', timeout: 3000 },
      { op: 'input', target: '${selector}', value: ' next', clear: false, typeDelay: 15 },
    ],
    dataSets: [],
    notes: [
      '必须用 typeDelay 逐字输入触发 keydown，默认 fill 不会唤出弹出菜单',
      '鼠标点选分支另验焦点是否回到输入框（防选项移除后焦点掉 body 丢字）',
    ],
  },

  // ── 路由导航与离开拦截族（navigation）───────────────────────────
  {
    id: 'route-detail-and-back',
    appliesTo: 'navigation',
    scenarioType: 'navigation',
    name: '列表进详情并返回',
    intent: '点击条目进入详情页 → 旧列表消失且详情内容渲染 → 点击返回恢复列表',
    steps: [
      { op: 'click', target: '${selector}' },
      { op: 'wait', target: '${detailTarget}', state: 'visible', timeout: 5000 },
      { op: 'click', target: '${backTarget}' },
      { op: 'wait', target: '${listTarget}', state: 'visible', timeout: 5000 },
    ],
    dataSets: [],
    notes: ['强验收按业务补 waitGone 旧界面特征，防止残留文本误判通过'],
  },
  {
    id: 'unsaved-leave-guard',
    appliesTo: 'navigation',
    scenarioType: 'navigation',
    name: '表单脏态离开拦截',
    intent: '修改表单未保存 → 触发离开弹出确认 → 取消留在原页、确认才离开',
    steps: [
      { op: 'input', target: '${selector}', value: '未保存草稿', clear: true },
      { op: 'click', target: '${leaveTrigger}' },
      { op: 'wait', target: '${guardDialog}', state: 'visible', timeout: 5000 },
      { op: 'click', target: '${stayBtn}' },
      { op: 'waitGone', target: '${guardDialog}', timeout: 3000 },
    ],
    dataSets: [],
    notes: ['若是浏览器原生 beforeunload/confirm 拦截，改用 expectDialog op'],
  },
  {
    id: 'route-404-fallback',
    appliesTo: 'navigation',
    scenarioType: 'error-empty',
    name: '无效路由 404 降级',
    intent: '访问不存在的路由 → 404 或降级提示正常渲染，不白屏不报 pageerror',
    steps: [
      { op: 'goto', path: '${notFoundPath}' },
      { op: 'wait', target: '${notFoundTarget}', state: 'visible', timeout: 5000 },
    ],
    dataSets: [],
    notes: ['notFoundPath 如 /__not_exist_smoke_404__；结合报告 consoleErrors 确认零未捕获异常'],
  },

  // ── 危险操作与 CRUD 闭环族（crud-confirm）───────────────────────
  {
    id: 'delete-confirm-cancel-exec',
    appliesTo: 'crud-confirm',
    scenarioType: 'interaction',
    name: '删除二次确认（取消+执行）',
    intent: '点删除 → 确认框点取消（不发请求、条目仍在）→ 再点确认（发请求、条目消失）',
    steps: [
      { op: 'click', target: '${selector}' },
      { op: 'wait', target: '${confirmDialog}', state: 'visible', timeout: 5000 },
      { op: 'click', target: '${cancelBtn}' },
      { op: 'waitGone', target: '${confirmDialog}', timeout: 3000 },
      { op: 'request', urlPattern: '${deleteApi}', atMost: 0, timeout: 1500 },
      { op: 'click', target: '${selector}' },
      { op: 'wait', target: '${confirmDialog}', state: 'visible', timeout: 5000 },
      { op: 'click', target: '${confirmBtn}' },
      { op: 'request', urlPattern: '${deleteApi}', atLeast: 1, timeout: 5000 },
    ],
    dataSets: [],
    notes: ['确认后按业务补 waitGone 目标条目，确保前端列表同步移除'],
  },
  {
    id: 'inline-edit-save-cancel',
    appliesTo: 'crud-confirm',
    scenarioType: 'interaction',
    name: '行内/抽屉编辑取消与保存',
    intent: '进入编辑态 → 修改后取消回滚原值 → 再修改并保存验证回显',
    steps: [
      { op: 'click', target: '${selector}' },
      { op: 'input', target: '${editInput}', value: '临时改动', clear: true },
      { op: 'click', target: '${cancelBtn}' },
      { op: 'click', target: '${selector}' },
      { op: 'input', target: '${editInput}', value: '正式更新', clear: true },
      { op: 'click', target: '${saveBtn}' },
      { op: 'request', urlPattern: '${saveApi}', atLeast: 1, timeout: 5000 },
    ],
    dataSets: [],
    notes: ['取消后按业务补 assert 文本回滚为原值，保存后补 assert 回显「正式更新」'],
  },

  // ── 性能与过渡耗时族（perf-transition）──────────────────────────
  {
    id: 'page-load-perf-budget',
    appliesTo: 'perf-transition',
    scenarioType: 'content',
    name: '首屏加载性能预算',
    intent: '整页导航并等待主内容渲染，配合 flow 顶层 perf.budget 做加载性能基线验收',
    steps: [
      { op: 'goto', path: '${entryPath}' },
      { op: 'wait', target: '${readyTarget}', state: 'visible', timeout: 10000 },
    ],
    dataSets: [],
    notes: ['在 flow 顶层开启 perf: { budget: { fcpMs: 1500, lcpMs: 2500, cls: 0.1 } } 激活预算门禁'],
  },
  {
    id: 'soft-nav-transition-budget',
    appliesTo: 'perf-transition',
    scenarioType: 'navigation',
    name: 'SPA 软导航过渡耗时预算',
    intent: '使用 transition op 测量点击触发到落定锚点可见的耗时并卡预算',
    minRunnerVersion: '0.8.0',
    steps: [
      { op: 'transition', target: '${selector}', settle: { selector: '${settleTarget}' }, budget: { settleMs: 2000 } },
    ],
    dataSets: [],
    notes: ['无后台轮询的页面可在 settle 中追加 quietMs: 500 双重落定'],
  },

  // ── 鉴权与权限族（auth-permission）──────────────────────────────
  {
    id: 'permission-403-deny',
    appliesTo: 'auth-permission',
    scenarioType: 'condition',
    name: '无权限 403 拦截',
    intent: 'mock 接口返回 403 → 无权限提示出现或受限操作不可用',
    steps: [
      { op: 'mock', urlPattern: '${protectedApi}', action: 'fulfill', status: 403, json: { error: 'forbidden' } },
      { op: 'click', target: '${selector}' },
      { op: 'wait', target: '${denyTarget}', state: 'visible', timeout: 5000 },
    ],
    dataSets: [],
    notes: ['角色级隐藏按钮场景可通过 --storage-state 注入低权限账号在 setup 构造'],
  },
  {
    id: 'logout-session-guard',
    appliesTo: 'auth-permission',
    scenarioType: 'condition',
    name: '退出登录与回访拦截',
    intent: '退出登录跳登录页 → 再次直访受保护路由被拦截（防缓存泄露）',
    steps: [
      { op: 'click', target: '${selector}' },
      { op: 'wait', target: '${loginTarget}', state: 'visible', timeout: 5000 },
      { op: 'goto', path: '${protectedPath}' },
      { op: 'wait', target: '${loginTarget}', state: 'visible', timeout: 5000 },
    ],
    dataSets: [],
    notes: ['确认退出后 localStorage/cookie 清理干净，直访受保护页不会闪现旧数据'],
  },

  // ── 响应式视口与 iframe 族（responsive / iframe）────────────────
  {
    id: 'responsive-viewport-switch',
    appliesTo: 'responsive',
    scenarioType: 'visual',
    name: '桌面/移动端视口切换',
    intent: '切换窄屏与宽屏视口，验证无水平溢出与响应式导航显隐',
    steps: [
      { op: 'setViewport', width: 375, height: 812 },
      { op: 'evaluate', js: '() => document.documentElement.scrollWidth <= document.documentElement.clientWidth ? "no-overflow" : "overflow"', save: 'mobileOverflow' },
      { op: 'screenshot', name: 'viewport-mobile' },
      { op: 'setViewport', width: 1440, height: 900 },
      { op: 'screenshot', name: 'viewport-desktop' },
    ],
    dataSets: [],
    notes: ['验收时结合 mobileOverflow 与两张截图判图，确认移动端无横向裁切'],
  },
  {
    id: 'iframe-interaction-basic',
    appliesTo: 'iframe',
    scenarioType: 'interaction',
    name: 'iframe 跨帧交互',
    intent: '在指定 iframe 作用域内定位元素并执行交互，不与主页面元素混淆',
    steps: [
      { op: 'wait', target: '${innerTarget}', frame: '${frameSelector}', state: 'visible', timeout: 5000 },
      { op: 'click', target: '${innerTarget}', frame: '${frameSelector}' },
    ],
    dataSets: [],
    notes: ['frameSelector 支持 iframe CSS 选择器、frame name 或 URL 子串/正则'],
  },

  // ── 双层滚动条视觉验收（P0-7）──────────────────────────────────
  {
    id: 'scroll-container-visual',
    appliesTo: 'list-lazy',
    scenarioType: 'visual',
    name: '滚动条观感截图验收',
    intent: '启用 screenshot.showScrollbars 还原真实滚动条，验收双层滚动与占位宽度',
    minRunnerVersion: '0.11.0',
    steps: [
      { op: 'scroll', target: '${selector}', to: 'bottom' },
      { op: 'screenshot', name: 'scrollbars-visible', showScrollbars: true },
    ],
    dataSets: [],
    notes: ['headless 默认隐藏滚动条，showScrollbars: true 截前自动注入并在截后清理，不污染页面样式'],
  },

  // ════════════════════════════════════════════════════════════════
  // 阶段三（P2-1）：现有 16 族高频变体补齐（16 条）
  // ════════════════════════════════════════════════════════════════

  {
    id: 'password-visibility-toggle',
    appliesTo: 'input-text',
    scenarioType: 'interaction',
    name: '密码明文/密文切换',
    intent: '输入密码后切换显隐眼睛按钮，type 在 password/text 间切换且不丢已输值',
    steps: [
      { op: 'input', target: '${selector}', value: 'Secret#123', clear: true },
      { op: 'click', target: '${toggleBtn}' },
      { op: 'evaluate', js: '() => { const el = document.querySelector("input[type=text], input[type=password]"); return el ? el.type : null }', save: 'pwdTypeAfterToggle' },
    ],
    dataSets: [],
    notes: ['切换后需校验输入框 value 仍等于 Secret#123'],
  },
  {
    id: 'input-clear-reset',
    appliesTo: 'input-text',
    scenarioType: 'interaction',
    name: '输入框一键清空联动',
    intent: '输入关键词后点清空按钮 → 输入框归空且触发列表/筛选重置',
    steps: [
      { op: 'input', target: '${selector}', value: '关键词', clear: true },
      { op: 'click', target: '${clearBtn}' },
      { op: 'evaluate', js: '() => String(document.activeElement ? document.activeElement.value || "" : "")', save: 'afterClear' },
    ],
    dataSets: [],
    notes: ['clearBtn 通常在输入非空或 hover 时才出现，必要时先 move 到输入框'],
  },
  {
    id: 'phone-url-input-format',
    appliesTo: 'input-text',
    scenarioType: 'interaction',
    name: '手机号/URL 格式边界',
    intent: '手机号与 URL 输入的合法/非法边界值数据表驱动',
    steps: [
      { op: 'input', target: '${selector}', value: '${caseValue}', clear: true },
    ],
    dataSets: [
      { name: '合法手机号', value: '13800138000', expectHint: '校验通过' },
      { name: '位数不足', value: '1380013', expectHint: '格式校验提示' },
      { name: '含非数字', value: '138-0013-800a', expectHint: '拒绝或校验提示' },
      { name: '合法URL', value: 'https://example.com/path?a=1', expectHint: '校验通过' },
      { name: '缺协议URL', value: 'example.com', expectHint: '按业务：自动补全或提示' },
    ],
    notes: ['按字段类型挑对应子档跑，组合表单提交校验使用'],
  },
  {
    id: 'select-multi-tag-remove',
    appliesTo: 'select',
    scenarioType: 'interaction',
    name: '多选下拉增删 Tag',
    intent: '连续选中多个选项生成 Tag → 删除其中一个 Tag → 剩余选项保持正确',
    steps: [
      { op: 'selectOption', target: '${selector}', label: '${optionA}' },
      { op: 'selectOption', target: '${selector}', label: '${optionB}' },
      { op: 'click', target: '${removeTagBtn}' },
    ],
    dataSets: [],
    notes: ['自绘多选下拉若选完自动收起，第二条 selectOption 会重新展开'],
  },
  {
    id: 'cascader-linked-select',
    appliesTo: 'select',
    scenarioType: 'api-assert',
    name: '级联选择联动清空',
    intent: '选父级触发子级数据请求 → 改选父级时清空旧子级选中值',
    steps: [
      { op: 'selectOption', target: '${selector}', label: '${parentA}' },
      { op: 'request', urlPattern: '${childApi}', atLeast: 1, timeout: 5000 },
      { op: 'selectOption', target: '${selector}', label: '${parentB}' },
      { op: 'request', urlPattern: '${childApi}', atLeast: 2, timeout: 5000 },
    ],
    dataSets: [],
    notes: ['切到 parentB 后按业务补 assert 子级控件已重置为空或新默认项'],
  },
  {
    id: 'switch-toggle-rollback',
    appliesTo: 'select',
    scenarioType: 'error-empty',
    name: 'Switch 开关失败回滚',
    intent: 'mock 切换接口 500 → 点击 Switch 开关 → 错误提示出现且开关视觉状态回滚',
    steps: [
      { op: 'mock', urlPattern: '${toggleApi}', action: 'fulfill', status: 500, json: { error: 'fail' } },
      { op: 'click', target: '${selector}' },
      { op: 'request', urlPattern: '${toggleApi}', atLeast: 1, timeout: 5000 },
      { op: 'wait', target: '${errorTarget}', state: 'visible', timeout: 5000 },
    ],
    dataSets: [],
    notes: ['乐观更新未回滚是高频 bug，按业务补 aria-checked / checked 断言确认已回滚'],
  },
  {
    id: 'popover-tooltip-hover',
    appliesTo: 'dialog',
    scenarioType: 'interaction',
    name: 'Hover 浮层显隐',
    intent: '鼠标悬停触发 Tooltip/Popover 出现 → 移出后消失',
    steps: [
      { op: 'move', target: '${selector}' },
      { op: 'wait', target: '${popoverTarget}', state: 'visible', timeout: 3000 },
      { op: 'move', x: 1, y: 1 },
      { op: 'waitGone', target: '${popoverTarget}', timeout: 3000 },
    ],
    dataSets: [],
    notes: ['移出坐标 (1,1) 若仍落在触发区上可按页面调整'],
  },
  {
    id: 'context-menu-right-click',
    appliesTo: 'dialog',
    scenarioType: 'interaction',
    name: '右键上下文菜单',
    intent: '右键点击目标弹出上下文菜单 → 点击菜单项触发操作且菜单关闭',
    steps: [
      { op: 'click', target: '${selector}', button: 'right' },
      { op: 'wait', target: '${menuTarget}', state: 'visible', timeout: 3000 },
      { op: 'click', target: '${menuItemTarget}' },
      { op: 'waitGone', target: '${menuTarget}', timeout: 3000 },
    ],
    dataSets: [],
    notes: ['右键菜单常挂在 body 末端，menuTarget 用全局角色/类名定位'],
  },
  {
    id: 'nested-dialog-esc-order',
    appliesTo: 'dialog',
    scenarioType: 'interaction',
    name: '多层弹窗 Esc 逐层关闭',
    intent: '弹窗内再开子弹窗 → 按 Esc 只关顶层子弹窗，底弹窗仍保持可见',
    steps: [
      { op: 'click', target: '${selector}' },
      { op: 'wait', target: '${outerDialog}', state: 'visible', timeout: 5000 },
      { op: 'click', target: '${innerTrigger}' },
      { op: 'wait', target: '${innerDialog}', state: 'visible', timeout: 5000 },
      { op: 'key', key: 'Escape' },
      { op: 'waitGone', target: '${innerDialog}', timeout: 3000 },
      { op: 'assert', target: '${outerDialog}', exists: true },
    ],
    dataSets: [],
    notes: ['防止全局 keydown 监听把两层弹窗一次全关掉'],
  },
  {
    id: 'form-cross-field-validate',
    appliesTo: 'form-validate',
    scenarioType: 'error-empty',
    name: '跨字段联动校验',
    intent: '如新密码与确认密码不一致 → 提交拦截并出联动校验提示',
    steps: [
      { op: 'input', target: '${fieldA}', value: 'Pass1234!', clear: true },
      { op: 'input', target: '${fieldB}', value: 'Pass9999!', clear: true },
      { op: 'click', target: '${selector}' },
      { op: 'wait', target: '${mismatchHint}', state: 'visible', timeout: 5000 },
      { op: 'request', urlPattern: '${submitApi}', atMost: 0, timeout: 1500 },
    ],
    dataSets: [],
    notes: ['同样适用于条件必填/起止数值大小联动校验'],
  },
  {
    id: 'form-422-field-error-bind',
    appliesTo: 'form-validate',
    scenarioType: 'error-empty',
    name: '服务端 422 字段级错误回填',
    intent: 'mock 提交返回 422 字段错误 → 对应字段下展示错误文案且保留用户输入',
    steps: [
      { op: 'mock', urlPattern: '${submitApi}', action: 'fulfill', status: 422, json: { errors: { field: '格式不合法' } } },
      { op: 'click', target: '${selector}' },
      { op: 'wait', target: '${fieldErrorTarget}', state: 'visible', timeout: 5000 },
    ],
    dataSets: [],
    notes: ['按后端真实 400/422 错误体结构替换 mock.json'],
  },
  {
    id: 'upload-type-size-reject',
    appliesTo: 'upload',
    scenarioType: 'error-empty',
    name: '上传非法类型/超大体积前端拦截',
    intent: '选择不合规文件 → 前端直接拦截并提示，不发出上传请求',
    steps: [
      { op: 'upload', target: '${selector}', files: ['${invalidFile}'] },
      { op: 'wait', target: '${rejectHint}', state: 'visible', timeout: 5000 },
      { op: 'request', urlPattern: '${uploadApi}', atMost: 0, timeout: 2000 },
    ],
    dataSets: [],
    notes: ['invalidFile 放测试夹具目录（如非法扩展名 .exe 或超限占位文件）'],
  },
  {
    id: 'table-filter-batch-expand',
    appliesTo: 'table-sort',
    scenarioType: 'interaction',
    name: '表格筛选重置与行展开',
    intent: '应用筛选条件 → 展开行查看子明细 → 一键重置恢复全量列表',
    steps: [
      { op: 'click', target: '${filterTarget}' },
      { op: 'request', urlPattern: '${listApi}', atLeast: 1, timeout: 5000 },
      { op: 'click', target: '${expandTrigger}' },
      { op: 'wait', target: '${expandedRow}', state: 'visible', timeout: 3000 },
      { op: 'click', target: '${resetBtn}' },
    ],
    dataSets: [],
    notes: ['批量操作场景可与 checkbox-select-all-indeterminate 组合串联'],
  },
  {
    id: 'date-range-order-guard',
    appliesTo: 'date-picker',
    scenarioType: 'interaction',
    name: '日期区间倒置拦截',
    intent: '结束日期早于开始日期时被拦截提示或自动校正',
    steps: [
      { op: 'input', target: '${selector}', value: '2026-06-15', clear: true },
      { op: 'input', target: '${endDateSelector}', value: '2026-06-01', clear: true },
      { op: 'wait', target: '${rangeHint}', state: 'visible', timeout: 3000 },
    ],
    dataSets: [],
    notes: ['若组件自动交换起止日期而非报错，将 wait 替换为 evaluate 断言两框值已自动校正'],
  },
  {
    id: 'poll-stop-on-switch',
    appliesTo: 'poll-status',
    scenarioType: 'api-assert',
    name: '切走页面/Tab 停止轮询防泄漏',
    intent: '轮询进行中切走 Tab → 推进假时钟后不再发出旧轮询请求',
    minRunnerVersion: '0.5.0',
    steps: [
      { op: 'clockInstall' },
      { op: 'click', target: '${selector}' },
      { op: 'clockRunFor', ms: 5100 },
      { op: 'click', target: '${leaveTab}' },
      { op: 'clockRunFor', ms: 15000 },
      { op: 'request', urlPattern: '${statusApi}', atMost: 2, timeout: 2000 },
    ],
    dataSets: [],
    notes: ['结合 clockRunFor 确定性推进验证组件 unmount 时 clearInterval 生效'],
  },
  {
    id: 'locale-theme-switch-keep',
    appliesTo: 'auth-permission',
    scenarioType: 'condition',
    name: '多语言/主题切换与刷新保持',
    intent: '切换语言或暗黑主题 → 界面文案/主题属性立即更新 → 刷新后保持',
    steps: [
      { op: 'click', target: '${selector}' },
      { op: 'wait', target: '${switchedMarker}', state: 'visible', timeout: 5000 },
      { op: 'goto', path: '/' },
      { op: 'wait', target: '${switchedMarker}', state: 'visible', timeout: 5000 },
    ],
    dataSets: [],
    notes: ['语言切换验证也可在 flow 顶层通过 locale 字段结合适配器 castLocale 构造初始态'],
  },
]

export { RECIPE_LIBRARY }
