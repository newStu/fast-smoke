# 配方族总表（smoke-case references）

> 包内结构化配方库（`dist/src/recipes/data.cjs`）是唯一真源；本文件是人读对照，防漂移测试锁多头（test/recipes-drift.test.cjs）。
> 66 条配方；配方 id 是 probe 产物 patterns[].recipes 与节点名 probe-<id>-<序号> 的锚点。

## 输入族（input-text / input-rich）

| 配方 id | 场景类型 | 一句话 |
| --- | --- | --- |
| `input-text-basics` | interaction | 文本输入数据表驱动（正常 / 空 / 超长 256 / 特殊字符 / 前后空格 / 纯换行六档） |
| `input-text-required-submit` | error-empty | 必填空提交：提示出现、请求不发（atMost 0） |
| `input-rich-typing` | interaction | contenteditable 直接 input+typeDelay 逐字 / clear:false 末尾追加（全路径支持，不再 key 绕行） |
| `input-ime-composition` | interaction | composition 事件合成三件套（组合期不提交 / 组合结束才落值） |
| `number-input-bounds` | interaction | 数字族七档（0 / 负 / 小数 / 超大 / 非数字 / 前导零） |
| `email-input-format` | interaction | 邮箱族五档（缺@ / 缺域名 / 双@ / 中文域名） |
| `password-visibility-toggle` | interaction | 密码明文/密文切换且不丢已输值 |
| `input-clear-reset` | interaction | 输入框一键清空按钮联动重置 |
| `phone-url-input-format` | interaction | 手机号与 URL 格式五档边界数据表 |

## 选择族（select）

| 配方 id | 场景类型 | 一句话 |
| --- | --- | --- |
| `select-change-trigger` | api-assert | 选择选项后触发数据请求（自绘下拉不能走 selectOption，先 dry-run 判定） |
| `select-multi-tag-remove` | interaction | 多选下拉增删 Tag 后剩余选项正确 |
| `cascader-linked-select` | api-assert | 级联选择联动拉子级，改父级清空旧子级 |
| `switch-toggle-rollback` | error-empty | Switch 开关接口 500 失败后错误提示并视觉回滚 |

## 切换 / 竞争族（tab-switch）

| 配方 id | 场景类型 | 一句话 |
| --- | --- | --- |
| `tab-switch-basic` | interaction | 两 tab 来回切换面板互斥 |
| `tab-switch-competition` | request-order | 快速切 tab 旧响应不覆盖新视图（mock delayMs + responseOrder；**需 ≥0.5.0**，降级 = tab-switch-basic） |

## 弹窗 / 浮层族（dialog）

| 配方 id | 场景类型 | 一句话 |
| --- | --- | --- |
| `dialog-open-esc-mask` | interaction | 打开 → Esc 关闭 → 不留遮罩残骸 |
| `dialog-focus-cycle` | interaction | Tab 焦点圈闭 / Enter 触发（focus trap 按业务拍板） |
| `popover-tooltip-hover` | interaction | Hover 悬停触发 Tooltip/Popover 显隐，移出消失 |
| `context-menu-right-click` | interaction | 右键弹出上下文菜单 → 点击菜单项关闭 |
| `nested-dialog-esc-order` | interaction | 多层弹窗按 Esc 仅关顶层子弹窗，底弹窗保持可见 |

## 表单校验与连点防抖族（form-validate）

| 配方 id | 场景类型 | 一句话 |
| --- | --- | --- |
| `submit-double-click-guard` | api-assert | 提交连点三次 `request atMost 1` 只发一次（重复提交最高频线上 bug 面） |
| `form-mock-500-error` | error-empty | mock 提交接口 500 → 错误提示、表单不丢数据 |
| `form-cross-field-validate` | error-empty | 跨字段联动校验（如确认密码不一致拦截提交） |
| `form-422-field-error-bind` | error-empty | 服务端 422 字段级错误正确回填到对应输入框下 |

## 上传族（upload）

| 配方 id | 场景类型 | 一句话 |
| --- | --- | --- |
| `upload-success-fail` | interaction | 真文件上传 + mock abort 失败态两面 |
| `upload-type-size-reject` | error-empty | 非法文件类型 / 超大体积前端拦截（`request atMost 0`） |

## 多选全选族（checkbox-group）

| 配方 id | 场景类型 | 一句话 |
| --- | --- | --- |
| `checkbox-select-all-indeterminate` | interaction | 全选 → 子项全勾；取消一个 → 主控半选 |

## 分页族（pagination）

| 配方 id | 场景类型 | 一句话 |
| --- | --- | --- |
| `pagination-state-keep` | interaction | 翻页数据变化；筛选变化页码重置 |
| `reload-state-keep` | condition | 整页刷新后筛选 / 分页状态保持（URL query）或按业务重置 |

## 懒加载 / 大数据量 / 滚动族（list-lazy）

| 配方 id | 场景类型 | 一句话 |
| --- | --- | --- |
| `list-lazy-scroll-count` | api-assert | 滚动触发分批加载，atLeast 递增 / atMost 封顶 |
| `large-list-render` | content | 千行列表 mock 造数 + 结构断言（可与 perf 字段同 flow） |
| `scroll-container-visual` | visual | `screenshot.showScrollbars` 还原真实滚动条观感验收（**需 ≥0.11.0**） |

## 搜索防抖族（search-debounce）

| 配方 id | 场景类型 | 一句话 |
| --- | --- | --- |
| `search-debounce-count` | api-assert | 逐字三次停顿才发、`request count 1` 上界（逐字都发是要抓的反模式） |

## 日期族（date-picker）

| 配方 id | 场景类型 | 一句话 |
| --- | --- | --- |
| `date-pick-boundary` | interaction | 选择生效 + 越界值 2026-13-99 被拦（type=date 浏览器拦非法值） |
| `date-range-order-guard` | interaction | 日期区间结束早于开始被拦截提示或自动校正 |

## 表格族（table-sort）

| 配方 id | 场景类型 | 一句话 |
| --- | --- | --- |
| `table-sort-toggle` | interaction | 表头排序切换升降序（首行对照） |
| `table-filter-batch-expand` | interaction | 表格筛选、行展开明细与一键重置 |

## 轮询任务族（poll-status）

| 配方 id | 场景类型 | 一句话 |
| --- | --- | --- |
| `poll-until-done` | api-assert | mock sequence 确定性轮询（running→done）+ atLeast 3 + 终态等待；长间隔用 clock 五 op 假时钟推进 |
| `poll-stop-on-switch` | api-assert | 切走页面/Tab 后停止旧轮询防泄漏（clockRunFor + atMost） |

## 导出下载族（download）

| 配方 id | 场景类型 | 一句话 |
| --- | --- | --- |
| `export-download-verify` | interaction | download op 校验导出文件名、非空体积与可选文本内容（**需 ≥0.11.0**） |

## 多页签族（multi-tab）

| 配方 id | 场景类型 | 一句话 |
| --- | --- | --- |
| `open-new-tab-and-return` | navigation | `expectPopup` 捕获新页签断言内容，`closePage` 切回主页面（**需 ≥0.11.0**） |

## 拖拽族（drag-drop）

| 配方 id | 场景类型 | 一句话 |
| --- | --- | --- |
| `drag-sort-reorder` | interaction | drag op（支持 steps 平滑移动）验证列表/看板拖拽排序（**需 ≥0.11.0**） |
| `upload-drag-drop` | interaction | 拖放文件区真实文件上传与结果可见校验（**需 ≥0.11.0**） |

## 剪贴板族（clipboard）

| 配方 id | 场景类型 | 一句话 |
| --- | --- | --- |
| `copy-to-clipboard-verify` | interaction | 点击复制按钮 → `clipboardAssert` 原生校验剪贴板内容（**需 ≥0.11.0**） |
| `paste-structured-text` | interaction | `clipboardWrite` 写剪贴板 → 聚焦输入框 Ctrl+V 粘贴回填（**需 ≥0.11.0**） |

## 原生弹窗族（native-dialog）

| 配方 id | 场景类型 | 一句话 |
| --- | --- | --- |
| `native-confirm-cancel-exec` | interaction | `expectDialog` 覆盖原生 confirm 取消与确认两条路径（**需 ≥0.11.0**） |

## 流式 / 实时推送族（realtime-stream）

| 配方 id | 场景类型 | 一句话 |
| --- | --- | --- |
| `ai-sse-stream-complete` | api-assert | `streamCapture` + `streamAssert` 校验 SSE 流式输出关键片段与终态结束（**需 ≥0.11.0**） |
| `ws-realtime-push` | api-assert | `streamCapture` + `streamAssert` 校验 WebSocket 实时推送帧（**需 ≥0.11.0**） |

## 弱网 / 空态 / 重试族（network-resilience）

| 配方 id | 场景类型 | 一句话 |
| --- | --- | --- |
| `list-empty-state` | error-empty | mock 空数组 → 空态占位渲染、无骨架屏/旧数据残留 |
| `slow-api-loading-state` | interaction | `mock continue + delayMs` 弱网三段式（loading 出现 → 落地 → 消失） |
| `api-auto-retry-recover` | api-assert | `mock failTimes` 造前 N 次失败自动重试恢复 + `request count` 断言 |
| `offline-degrade-recovery` | condition | `mock abort` 断网降级提示 → 恢复并点击重试成功 |

## 自动补全 / 命令面板族（combobox）

| 配方 id | 场景类型 | 一句话 |
| --- | --- | --- |
| `combobox-trigger-select-close` | interaction | 逐字 `typeDelay` 唤出 → 选中 → `waitGone` 菜单关闭 → 追加输入不丢焦点不回弹 |

## 路由导航与离开拦截族（navigation）

| 配方 id | 场景类型 | 一句话 |
| --- | --- | --- |
| `route-detail-and-back` | navigation | 列表进详情页 → 内容渲染 → 返回恢复列表 |
| `unsaved-leave-guard` | navigation | 表单修改未保存触发离开 → 拦截确认取消留原页 |
| `route-404-fallback` | error-empty | 访问无效路由 → 404/降级页渲染，无白屏无 pageerror |

## 危险操作与 CRUD 闭环族（crud-confirm）

| 配方 id | 场景类型 | 一句话 |
| --- | --- | --- |
| `delete-confirm-cancel-exec` | interaction | 删除确认框取消（`atMost 0`）→ 再确认发删除请求 |
| `inline-edit-save-cancel` | interaction | 行内/抽屉编辑取消回滚原值 → 再保存落库回显 |

## 性能与过渡耗时族（perf-transition）

| 配方 id | 场景类型 | 一句话 |
| --- | --- | --- |
| `page-load-perf-budget` | content | 整页加载配合 flow 顶层 `perf.budget` 验收加载性能基线 |
| `soft-nav-transition-budget` | navigation | transition op 验收 SPA 软导航/弹窗打开的 settleMs 耗时预算（**需 ≥0.8.0**） |

## 鉴权与权限族（auth-permission）

| 配方 id | 场景类型 | 一句话 |
| --- | --- | --- |
| `session-expired-401` | condition | mock 401 → 跳登录 / 禁用态 |
| `permission-403-deny` | condition | mock 403 → 无权限提示 / 受限操作禁用 |
| `logout-session-guard` | condition | 退出登录跳登录页 → 再直访受保护路由被拦截 |
| `locale-theme-switch-keep` | condition | 多语言 / 暗黑主题切换生效且刷新后保持 |

## 响应式视口与 iframe 族（responsive / iframe）

| 配方 id | 场景类型 | 一句话 |
| --- | --- | --- |
| `responsive-viewport-switch` | visual | `setViewport` 切换桌面/移动端验证无横向溢出与视觉截图 |
| `iframe-interaction-basic` | interaction | 在指定 frame 作用域内定位并操作 iframe 内元素 |
