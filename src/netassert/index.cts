/**
 * 网络断言板块（V3 R2/R3/R4/R13 + 接口契约断言线合并）唯一入口。
 * 与其他场景类型（定位 / 交互 / 路由 / 视觉）分开成板块：
 *   order.cts        依赖序 / 禁止请求 / 次数 / paramDep 判定（纯函数）
 *   mockPlan.cts     mock 延迟与按命中次数分支计划（纯函数）
 *   assertJson.cts   Ajv 两档 JSON 匹配 + 头 / 文本断言 + mismatch 规范化（纯函数）
 *   traffic.cts      流量落盘（敏感头打码 / large·huge 标记 / run-<n> 目录）+ apiAssert 评估
 *   reportSection.cts 报告 requestSequence / 独立「网络断言」板块 / 场景行精简时序链（纯函数）
 *   apiDoc.cts       接口契约文档（<name>.api.json / 彩色 <name>.api.html：已断言-未断言-不符着色）
 * 执行器胶水在 executors/playwright.cts；校验在 flowSchema.cts 的 validateNetAssertOp。
 */

export * from './order.cjs'
export * from './mockPlan.cjs'
export * from './assertJson.cjs'
export * from './traffic.cjs'
export * from './reportSection.cjs'
export * from './apiDoc.cjs'
