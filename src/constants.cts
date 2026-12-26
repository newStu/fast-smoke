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
  /** 诊断包：单个 frame 采集（frameElement / evaluate）的兜底超时（V3 R12，防 detach frame 拖死诊断） */
  DIAGNOSTICS_FRAME_TIMEOUT_MS: 2000,
  /** 诊断包 frames[]：每个 frame 的可见元素摘要条数（比主 frame 短，报告可展开即可） */
  FRAME_SUMMARY_LIMIT: 8,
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
  /** 网络断言（V3 R2/R4 + 接口契约断言）：apiAssert 默认等待超时 */
  API_ASSERT_TIMEOUT_MS: 10000,
  /** apiAssert 轮询间隔 */
  API_ASSERT_POLL_MS: 50,
  /** apiAssert mismatch 列表上限（超出附 totalMismatches） */
  API_MISMATCH_LIMIT: 50,
  /** 流量体大/巨大小标记阈值（字节；只标记不截断，V3/契约方案） */
  LARGE_BODY_BYTES: 1024 * 1024,
  HUGE_BODY_WARN_BYTES: 100 * 1024 * 1024,
  /** 请求时间轴报告节流：requestSequence.entries 上限（防止长会话报告爆炸） */
  REQUEST_SEQUENCE_LIMIT: 200,
  /** 页面加载性能（perf 方案 F2）：slowest 资源表默认条数（flow.perf.slowestTopN 未配时） */
  DEFAULT_PERF_SLOWEST_TOP_N: 5,
  /** 页面加载性能（perf 方案 F1）：goto 后 paint 指标（FCP / LCP）未出现时的补采等待上限——
   * 脚本渲染的 SPA 首屏常在 load 事件之后才绘制，即刻采集会漏；有限等待不拖死流程 */
  PERF_PAINT_WAIT_MS: 1500,
  /** 节流仿真（perf V2 方案 F-A）：内置档位单源，对齐 Chrome DevTools 弱网预设。
   * 吞吐单位字节/秒（400kbps = 400 * 1024 / 8；1.6Mbps ≈ 200000，上传取 DevTools Fast 3G 的 750kbps ≈ 93750）；
   * offline 是真断网语义（Network.emulateNetworkConditions offline:true），mock abort 只挡被 mock 的请求。 */
  THROTTLE_PROFILES: {
    'slow-3g': { latency: 400, download: 51200, upload: 51200 },
    'fast-3g': { latency: 150, download: 200000, upload: 93750 },
    'offline': { offline: true },
  },
  /** SPA 软导航（方案 F2）：settle.quietMs 静默窗口的轮询间隔——网络静默（无 in-flight / 无新活动）
   * 与 DOM 静默（progressProbe 的 mutation 计数不变）双条件满 quietMs 即落定 */
  TRANSITION_QUIET_POLL_MS: 100,
  /** expectDialog 触发点击的宽限期（P0 CI 假红修复单 2026-12-26）：click 与 dialog 等待共用同一
   * 预算时没有余量——慢渲染器（CI 高负载）下 dialog 已到达、dismiss/accept 的渲染进程确认
   * 仍可能耗到 click 预算烧光，弹窗明明处理了却报 target-not-found。dialog 等待保持 timeout
   * 不变（不来的弹窗照旧快速 fail dialog-missing），只有 click 在 dialog 处理后多给这么多毫秒。 */
  EXPECT_DIALOG_CLICK_GRACE_MS: 10000,
})

export = DEFAULTS
