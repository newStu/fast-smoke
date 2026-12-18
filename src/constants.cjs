'use strict'
/**
 * 协议层默认值单源（方案「op 原语」「报告契约」「运行模式」）：
 * 阈值 / 超时 / 心跳 / 重试间隔集中在这里，engine / executor / report 不各自硬编码。
 */

module.exports = Object.freeze({
  /** wait / waitGone / 操作类 auto-wait / request 默认超时（方案：默认 10s） */
  DEFAULT_WAIT_TIMEOUT_MS: 10000,
  /** step-waiting 心跳间隔（方案：默认每 5s 一条） */
  DEFAULT_HEARTBEAT_MS: 5000,
  /** page-error 重试前的间隔（方案：重试 1 次，间隔 500ms） */
  DEFAULT_RETRY_DELAY_MS: 500,
  /** request op 默认超时（与 wait 同档） */
  DEFAULT_REQUEST_TIMEOUT_MS: 10000,
  /** --repeat 默认遍数 */
  DEFAULT_REPEAT: 1,
  /** 诊断包：请求尾部条数 */
  REQUEST_TAIL_LIMIT: 10,
  /** request-missing：已捕获请求尾部条数 */
  REQUEST_MISSING_TAIL_LIMIT: 20,
  /** 诊断包：可见元素摘要条数 */
  VISIBLE_SUMMARY_LIMIT: 20,
  /** evaluate 返回值在 detail 中的截断长度 */
  EVALUATE_DETAIL_LIMIT: 200,
})
