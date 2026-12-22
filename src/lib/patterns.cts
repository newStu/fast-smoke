/**
 * 通用校验模式常量单源（coding-style §5）：CLI / flowSchema / envConfig / MCP 入参校验共用，
 * 不在各处各写一份正则。
 */
const VAR_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/
/** 安全文件名（flow 名 / screenshot 名 / report-name 共用）：字母数字开头，仅字母数字 . _ - */
const SAFE_FILE_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
/** 带协议的绝对 URL（任意 scheme） */
const ABSOLUTE_URL_RE = /^[a-z][a-z0-9+.-]*:\/\//i
/** http(s) 绝对 URL（远程线目标） */
const HTTP_URL_RE = /^https?:\/\/[^\s]+$/i

export { VAR_NAME_RE, SAFE_FILE_NAME_RE, ABSOLUTE_URL_RE, HTTP_URL_RE }
