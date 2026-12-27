/**
 * smoke-kit 零依赖 zip 写入器（测试交接包方案 K2，纯函数 node --test 直测）：
 * 用 Node 内置 zlib.deflateRawSync 手拼最小 ZIP（local header + central directory + EOCD），
 * 不调系统 zip / PowerShell（系统调用在 CI 与跨平台上行为不确定，且要再养一条降级分支）——
 * 纯 Node 单路线：行为确定、测试可解析校验、Windows / Linux 一致。
 *
 * 覆盖范围（交接包场景足够）：UTF-8 文件名（general purpose bit 11）、deflate 压缩、
 * 目录条目以 `name/` 形式携带（data 为空）；不支持 zip64（交接包远小于 4GB / 65535 条）。
 * 时间戳用固定 DOS 时间（不传 date 时取 epoch 基准）保证同输入同输出，便于测试与重导出 diff。
 */

import zlib from 'node:zlib'

export interface ZipEntry {
  /** zip 内路径（一律正斜杠；目录以 / 结尾） */
  name: string
  data: Buffer
}

// ---- CRC-32（IEEE 802.3 多项式，ZIP 规范要求；查表实现） ----
const CRC_TABLE: number[] = (() => {
  const table = new Array<number>(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    }
    table[n] = c >>> 0
  }
  return table
})()

function crc32(buf: Buffer): number {
  let crc = 0xffffffff
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

/** 固定 DOS 时间（2026-01-01 00:00:00 本地语义；交接包不需要真实 mtime，重导出可 diff） */
const DOS_TIME = 0
const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1

/** zip 内路径规范化：反斜杠 → 正斜杠、去开头 / */
function normalizeZipName(name: string): string {
  return String(name).replace(/\\/g, '/').replace(/^\/+/, '')
}

/**
 * 打 ZIP。entries 顺序即包内顺序（同名条目不查重——buildKit 层保证唯一）。
 * 返回完整 .zip 字节流。
 */
function createZip(entries: ZipEntry[]): Buffer {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0

  for (const entry of entries) {
    const name = normalizeZipName(entry.name)
    const nameBuf = Buffer.from(name, 'utf8')
    const isDir = name.endsWith('/')
    const rawData = isDir ? Buffer.alloc(0) : entry.data
    // 空内容直接 store（deflate 空串反而占字节）；其余 deflateRaw
    const compressed = rawData.length > 0 ? zlib.deflateRawSync(rawData) : Buffer.alloc(0)
    const useDeflate = rawData.length > 0 && compressed.length < rawData.length
    const stored = useDeflate ? compressed : rawData
    const method = useDeflate ? 8 : 0
    const crc = crc32(rawData)

    const local = Buffer.alloc(30 + nameBuf.length)
    local.writeUInt32LE(0x04034b50, 0)          // local file header signature
    local.writeUInt16LE(20, 4)                  // version needed
    local.writeUInt16LE(0x0800, 6)              // flags: bit 11 UTF-8 文件名
    local.writeUInt16LE(method, 8)
    local.writeUInt16LE(DOS_TIME, 10)
    local.writeUInt16LE(DOS_DATE, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(stored.length, 18)      // compressed size
    local.writeUInt32LE(rawData.length, 22)     // uncompressed size
    local.writeUInt16LE(nameBuf.length, 26)
    local.writeUInt16LE(0, 28)                  // extra length
    nameBuf.copy(local, 30)

    const central = Buffer.alloc(46 + nameBuf.length)
    central.writeUInt32LE(0x02014b50, 0)        // central directory header signature
    central.writeUInt16LE(20, 4)                // version made by
    central.writeUInt16LE(20, 6)                // version needed
    central.writeUInt16LE(0x0800, 8)            // flags: UTF-8
    central.writeUInt16LE(method, 10)
    central.writeUInt16LE(DOS_TIME, 12)
    central.writeUInt16LE(DOS_DATE, 14)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(stored.length, 20)
    central.writeUInt32LE(rawData.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt16LE(0, 30)                // extra
    central.writeUInt16LE(0, 32)                // comment
    central.writeUInt16LE(0, 34)                // disk number start
    central.writeUInt16LE(0, 36)                // internal attrs
    central.writeUInt32LE(isDir ? 0x10 : 0, 38) // external attrs（目录位）
    central.writeUInt32LE(offset, 42)           // local header 相对偏移
    nameBuf.copy(central, 46)

    locals.push(local, stored)
    centrals.push(central)
    offset += local.length + stored.length
  }

  const centralStart = offset
  let centralSize = 0
  for (const central of centrals) centralSize += central.length
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)             // end of central directory signature
  eocd.writeUInt16LE(0, 4)                      // disk number
  eocd.writeUInt16LE(0, 6)                      // central dir 起始盘
  eocd.writeUInt16LE(centrals.length, 8)        // 本盘条目数
  eocd.writeUInt16LE(centrals.length, 10)       // 总条目数
  eocd.writeUInt32LE(centralSize, 12)
  eocd.writeUInt32LE(centralStart, 16)
  eocd.writeUInt16LE(0, 20)                     // comment length

  return Buffer.concat([...locals, ...centrals, eocd])
}

export { createZip, crc32, normalizeZipName }
