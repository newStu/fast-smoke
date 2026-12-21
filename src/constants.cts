/**
 * 协议层默认值单源（方案「op 原语」「报告契约」「运行模式」）。2026-12-21 BC6 迁 TS（行为零变化）。
 * 阈值 / 超时 / 心跳 / 重试间隔集中在这里，engine / executor / report 不各自硬编码。
 */

const DEFAULTS = Object.freeze({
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
  /** adapter.close() 收尾等待上限（H2，2026-12-21）：超时后不再等（避免 run 卡死不退出） */
  DEFAULT_CLOSE_TIMEOUT_MS: 15000,
  /** 步骤结束后等网络事件（response / requestfailed）落定的上限（H4，2026-12-21） */
  DEFAULT_NETWORK_SETTLE_TIMEOUT_MS: 1000,
  /** 诊断包：请求尾部条数 */
  REQUEST_TAIL_LIMIT: 10,
  /** request-missing：已捕获请求尾部条数 */
  REQUEST_MISSING_TAIL_LIMIT: 20,
  /** 诊断包：可见元素摘要条数 */
  VISIBLE_SUMMARY_LIMIT: 20,
  /** evaluate 返回值在 detail 中的截断长度 */
  EVALUATE_DETAIL_LIMIT: 200,
  /** 卡死检测：某步进行中超过该时长无进展（无新网络请求 + DOM 无变化）→ stalled（默认 20s） */
  DEFAULT_STALL_AFTER_MS: 20000,
  /** dry-run 0 matches 判据：`settledQuiet` 内刚有请求完成视为仍在 loading（默认 2s） */
  DEFAULT_SETTLED_QUIET_MS: 2000,
  /** 卡死检测轮询间隔上下限（随 stallAfter 收紧：poll = clamp(stallAfter/3, 50, 500)） */
  STALL_POLL_MIN_MS: 50,
  STALL_POLL_MAX_MS: 500,
  /** live 控制通道端口段起点（未指定 --control-port 时从 39800 向后扫 100 个） */
  DEFAULT_CONTROL_PORT_START: 39800,
  CONTROL_PORT_RANGE: 100,
  /** 控制通道请求体上限（字节） */
  CONTROL_MAX_BODY_BYTES: 256 * 1024,
})

export = DEFAULTS
