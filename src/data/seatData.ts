// 座位区域配置
export interface SeatZone {
  name: string
  color: string
  rows: number
  cols: number
  startRow: number
}

export const SEAT_ZONES: SeatZone[] = [
  { name: 'VIP区', color: '#f1c40f', rows: 2, cols: 12, startRow: 1 },
  { name: 'A区', color: '#3498db', rows: 3, cols: 12, startRow: 3 },
  { name: 'B区', color: '#2ecc71', rows: 3, cols: 12, startRow: 6 },
  { name: 'C区', color: '#9b59b6', rows: 3, cols: 12, startRow: 9 },
  { name: 'D区', color: '#e67e22', rows: 3, cols: 12, startRow: 12 },
]

// 员工名单记录
export interface SeatRecord {
  id: string           // 唯一ID，如 "R3C5"
  employeeId: string   // 工号
  name: string         // 姓名
  row: number          // 排
  col: number          // 座
  zone: string         // 区域名称
  tableNo: number      // 桌号
}

// 远程 JSON 中的原始条目（不含 zone/tableNo，由前端计算）
export interface RawSeatEntry {
  employeeId: string
  name: string
  row: number
  col: number
}

// ===== 远程配置（以后改这里的 URL 就行） =====
// ⚠️ 微信小程序要求 HTTPS，需要在微信公众平台配置"服务器域名"
// 支持两种格式：直接数组 或 { "records": [...] }
// 留空字符串则不远程下载、只用内置 mock
export const REMOTE_JSON_URL = 'https://raw.githubusercontent.com/wangddb/zrydb/main/seats.json'

// 缓存 key
const CACHE_KEY = 'seat_records_v1'
const CACHE_TIME_KEY = 'seat_records_time_v1'
const CACHE_TTL = 60 * 60 * 1000  // 缓存有效期 1 小时

// 生成完整座位图
export function generateAllSeats (): { row: number; col: number; zone: string }[] {
  const seats: { row: number; col: number; zone: string }[] = []
  SEAT_ZONES.forEach((zone) => {
    for (let r = 0; r < zone.rows; r++) {
      for (let c = 0; c < zone.cols; c++) {
        seats.push({
          row: zone.startRow + r,
          col: c + 1,
          zone: zone.name,
        })
      }
    }
  })
  return seats
}

// 从原始条目转换为完整记录（计算 zone 和 tableNo）
export function rawToRecord (entry: RawSeatEntry): SeatRecord {
  let zone = '未知区'
  for (const z of SEAT_ZONES) {
    if (entry.row >= z.startRow && entry.row < z.startRow + z.rows) {
      zone = z.name
      break
    }
  }
  const tableNo = Math.floor((entry.col - 1) / 8) + 1 + (SEAT_ZONES.findIndex((z) => z.name === zone) * 10)

  return {
    id: `R${entry.row}C${entry.col}`,
    employeeId: String(entry.employeeId).trim(),
    name: String(entry.name).trim(),
    row: entry.row,
    col: entry.col,
    zone,
    tableNo,
  }
}

// 解析 CSV
export function parseCSV (csvText: string): SeatRecord[] {
  const lines = csvText.trim().split(/\r?\n/)
  const records: SeatRecord[] = []

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim()
    if (!line) continue
    // 跳过表头（包含中文"工号"或"姓名"或英文 header）
    if (i === 0 && /工号|姓名|employee|name/i.test(line)) continue

    const parts = line.split(/[,\s，;]+/).filter(Boolean)
    if (parts.length < 4) continue

    const [employeeId, name, rowStr, colStr] = parts
    const row = parseInt(rowStr, 10)
    const col = parseInt(colStr, 10)
    if (isNaN(row) || isNaN(col)) continue

    records.push(rawToRecord({ employeeId, name, row, col }))
  }

  return records
}

// 解析远程 JSON
export function parseRemoteJson (data: any): SeatRecord[] {
  let entries: RawSeatEntry[] = []
  if (Array.isArray(data)) {
    entries = data
  } else if (data && Array.isArray(data.records)) {
    entries = data.records
  } else if (data && Array.isArray(data.data)) {
    entries = data.data
  }
  return entries
    .filter((e) => e && e.employeeId && e.name && e.row && e.col)
    .map((e) => rawToRecord({
      employeeId: String(e.employeeId),
      name: String(e.name),
      row: Number(e.row),
      col: Number(e.col),
    }))
}

// 查询座位
export function searchSeat (records: SeatRecord[], keyword: string): SeatRecord | null {
  if (!keyword) return null
  const kw = keyword.trim().toLowerCase()
  return (
    records.find((r) => r.employeeId.toLowerCase() === kw) ||
    records.find((r) => r.name.toLowerCase() === kw) ||
    null
  )
}

// ===== 远程加载 =====
export async function fetchRecordsFromUrl (): Promise<SeatRecord[] | null> {
  if (!REMOTE_JSON_URL) return null

  return new Promise((resolve) => {
    // 动态 import Taro，避免 h5 环境 process 问题
    const Taro = require('@tarojs/taro').default || require('@tarojs/taro')

    Taro.request({
      url: REMOTE_JSON_URL,
      method: 'GET',
      timeout: 8000,
      success: (res: any) => {
        try {
          const records = parseRemoteJson(res.data)
          resolve(records.length > 0 ? records : null)
        } catch (e) {
          console.warn('远程 JSON 解析失败', e)
          resolve(null)
        }
      },
      fail: (err: any) => {
        console.warn('远程名单下载失败', err)
        resolve(null)
      },
    })
  })
}

// ===== 主入口：获取名单（远程优先 → 本地缓存 → mock 兜底）=====
export async function loadRecords (): Promise<{
  records: SeatRecord[]
  source: 'remote' | 'cache' | 'mock'
}> {
  const Taro = require('@tarojs/taro').default || require('@tarojs/taro')
  const now = Date.now()

  // 1. 尝试远程下载（URL 为空则跳过）
  if (REMOTE_JSON_URL) {
    const remote = await fetchRecordsFromUrl()
    if (remote && remote.length > 0) {
      Taro.setStorageSync(CACHE_KEY, remote)
      Taro.setStorageSync(CACHE_TIME_KEY, now)
      return { records: remote, source: 'remote' }
    }
  }

  // 2. 本地缓存（1 小时内有效）
  const cached: SeatRecord[] | null = Taro.getStorageSync(CACHE_KEY)
  const cachedTime: number = Taro.getStorageSync(CACHE_TIME_KEY) || 0

  if (cached && cached.length > 0 && (now - cachedTime) < CACHE_TTL) {
    return { records: cached, source: 'cache' }
  }
  // 缓存过期但有数据也先用着，别让用户白屏
  if (cached && cached.length > 0) {
    return { records: cached, source: 'cache' }
  }

  // 3. 降级用 mock
  const mock = parseCSV(MOCK_CSV)
  Taro.setStorageSync(CACHE_KEY, mock)
  Taro.setStorageSync(CACHE_TIME_KEY, now)
  return { records: mock, source: 'mock' }
}

// ===== Mock 数据 =====
export const MOCK_CSV = `工号,姓名,排,座
ZR001,张伟,1,6
ZR002,李娜,1,7
ZR003,王芳,1,5
ZR004,刘洋,1,8
ZR005,陈静,2,6
ZR006,杨勇,2,7
ZR007,赵敏,3,3
ZR008,孙强,3,4
ZR009,周婷,3,5
ZR010,吴磊,3,6
ZR011,郑雪,3,7
ZR012,王浩,3,8
ZR013,冯丽,3,9
ZR014,朱军,3,10
ZR015,胡敏,4,3
ZR016,郭峰,4,4
ZR017,林涛,4,5
ZR018,何颖,4,6
ZR019,高明,4,7
ZR020,罗静,4,8
ZR021,梁鹏,5,3
ZR022,宋佳,5,4
ZR023,唐艺,5,5
ZR024,韩雷,5,6
ZR025,曹伟,6,3
ZR026,许梦,6,4
ZR027,邓超,6,5
ZR028,冯欣,6,6
ZR029,曾强,6,7
ZR030,彭宇,6,8
ZR031,吕瑶,7,3
ZR032,苏明,7,4
ZR033,蒋琳,7,5
ZR034,蔡军,7,6
ZR035,贾玲,8,3
ZR036,丁浩,8,4
ZR037,魏薇,8,5
ZR038,薛洋,8,6
ZR039,叶倩,9,3
ZR040,阎明,9,4
ZR041,余枫,9,5
ZR042,潘婷,9,6
ZR043,杜飞,10,3
ZR044,戴丽,10,4
ZR045,夏杰,10,5
ZR046,钟慧,10,6
ZR047,汪涛,11,3
ZR048,田甜,11,4
ZR049,任强,11,5
ZR050,姜琳,11,6`
