# 配方族总表（smoke-case references）

> 包内结构化配方库（`dist/src/recipes/data.cjs`）是唯一真源；本文件是人读对照，防漂移测试锁两头（test/recipes-drift.test.cjs）。
> 24 条配方 / 16 族薄起步；配方 id 是 probe 产物 patterns[].recipes 与节点名 probe-<id>-<序号> 的锚点。

## 输入族（input-text / input-rich）

| 配方 id | 场景类型 | 一句话 |
| --- | --- | --- |
| `input-text-basics` | interaction | 文本输入数据表驱动（正常 / 空 / 超长 256 / 特殊字符 / 前后空格 / 纯换行六档） |
| `input-text-required-submit` | error-empty | 必填空提交：提示出现、请求不发（atMost 0） |
| `input-rich-typing` | interaction | contenteditable 直接 input+typeDelay 逐字 / clear:false 末尾追加（全路径支持，不再 key 绕行） |
| `input-ime-composition` | interaction | composition 事件合成三件套（组合期不提交 / 组合结束才落值） |
| `number-input-bounds` | interaction | 数字族七档（0 / 负 / 小数 / 超大 / 非数字 / 前导零） |
| `email-input-format` | interaction | 邮箱族五档（缺@ / 缺域名 / 双@ / 中文域名） |

## 选择族（select）

| 配方 id | 场景类型 | 一句话 |
| --- | --- | --- |
| `select-change-trigger` | api-assert | 选择选项后触发数据请求（自绘下拉不能走 selectOption，先 dry-run 判定） |

## 切换 / 竞争族（tab-switch）

| 配方 id | 场景类型 | 一句话 |
| --- | --- | --- |
| `tab-switch-basic` | interaction | 两 tab 来回切换面板互斥 |
| `tab-switch-competition` | request-order | 快速切 tab 旧响应不覆盖新视图（mock delayMs + responseOrder；**需 ≥0.5.0**，降级 = tab-switch-basic） |

## 连点防抖族（form-validate）

| 配方 id | 场景类型 | 一句话 |
| --- | --- | --- |
| `submit-double-click-guard` | api-assert | 提交连点三次 `request atMost 1` 只发一次（重复提交最高频线上 bug 面） |

## 弹窗族（dialog）

| 配方 id | 场景类型 | 一句话 |
| --- | --- | --- |
| `dialog-open-esc-mask` | interaction | 打开 → Esc 关闭 → 不留遮罩残骸 |
| `dialog-focus-cycle` | interaction | Tab 焦点圈闭 / Enter 触发（focus trap 按业务拍板） |
| `session-expired-401` | condition | mock 401 → 跳登录 / 禁用态（403 同款换 status） |

## 上传族（upload）

| 配方 id | 场景类型 | 一句话 |
| --- | --- | --- |
| `upload-success-fail` | interaction | 真文件上传 + mock abort 失败态两面 |

## 表单校验族（form-validate）

| 配方 id | 场景类型 | 一句话 |
| --- | --- | --- |
| `form-mock-500-error` | error-empty | mock 提交接口 500 → 错误提示、表单不丢数据 |

## 多选全选族（checkbox-group）

| 配方 id | 场景类型 | 一句话 |
| --- | --- | --- |
| `checkbox-select-all-indeterminate` | interaction | 全选 → 子项全勾；取消一个 → 主控半选 |

## 分页族（pagination）

| 配方 id | 场景类型 | 一句话 |
| --- | --- | --- |
| `pagination-state-keep` | interaction | 翻页数据变化；筛选变化页码重置 |
| `reload-state-keep` | condition | 整页刷新后筛选 / 分页状态保持（URL query）或按业务重置 |

## 懒加载 / 大数据量族（list-lazy）

| 配方 id | 场景类型 | 一句话 |
| --- | --- | --- |
| `list-lazy-scroll-count` | api-assert | 滚动触发分批加载，atLeast 递增 / atMost 封顶 |
| `large-list-render` | content | 千行列表 mock 造数 + 结构断言（可与 perf 字段同 flow） |

## 搜索防抖族（search-debounce）

| 配方 id | 场景类型 | 一句话 |
| --- | --- | --- |
| `search-debounce-count` | api-assert | 逐字三次停顿才发、`request count 1` 上界（逐字都发是要抓的反模式） |

## 日期族（date-picker）

| 配方 id | 场景类型 | 一句话 |
| --- | --- | --- |
| `date-pick-boundary` | interaction | 选择生效 + 越界值 2026-13-99 被拦（type=date 浏览器拦非法值） |

## 表格族（table-sort）

| 配方 id | 场景类型 | 一句话 |
| --- | --- | --- |
| `table-sort-toggle` | interaction | 表头排序切换升降序（首行对照） |

## 轮询任务族（poll-status）

| 配方 id | 场景类型 | 一句话 |
| --- | --- | --- |
| `poll-until-done` | api-assert | mock sequence 确定性轮询（running→done）+ atLeast 3 + 终态等待；长间隔用 clock 五 op 假时钟推进 |
