// src/lib/competitors/shotSearchQuery.ts
// 截图库检索（GET /api/competitors/shots/search）的参数解析、游标编解码与游标过滤串。
// 纯函数、不读时钟、不依赖 next/*，可单测。
//
// 排序（全序）：shot_on 降序、captured_at 降序（两列都空值排后）、id 降序。
// 游标 = 上一页最后一行的这三个键；下一页取「全序里严格位于游标之后」的行，见 cursorFilter。
import { isValidShotDate } from './shotGrid.ts'
import { parseQualityTier, type QualityTier } from './quality.ts'

/** 每页张数。 */
export const SHOT_SEARCH_PAGE_SIZE = 60

/** 请求里 `competitor=` 参数个数上限（按参数个数，不按去重后）。 */
export const MAX_COMPETITOR_PARAMS = 50
/** 请求里 `quality=` 去重后的值个数上限（已知档位只有六七个，留足余量；超过按错误请求处理）。 */
export const MAX_QUALITY_VALUES = 20
/**
 * 展开子账号之后要查的 competitor_id 个数上限。每个 uuid 进 `.in()` 约占 37 字符的 URL，
 * 超过这个量级会把请求撑过网关的 URL 长度上限，表现为一个说不清的 500；改成明确的 400。
 */
export const MAX_EXPANDED_ACCOUNTS = 300

export interface ShotSearchFilters {
  /** 空数组 = 不限主播。 */
  competitorIds: string[]
  /** 选中主账号时是否连同子账号一起查。 */
  includeChildren: boolean
  /** shot_on 下限（含）；null = 不限。 */
  from: string | null
  /** shot_on 上限（含当天）；null = 不限。 */
  to: string | null
  /** 空数组 = 不限；'unknown' 对应 quality_tier 为空。 */
  qualities: (QualityTier | 'unknown')[]
}

export interface ShotCursor {
  shotOn: string | null
  /** 原样保留库里读回的写法（可能带微秒、+00:00），等值比较才不会因截断精度而失配。 */
  capturedAt: string | null
  id: string
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// 只认 ISO 8601 的规范写法：字符集限死在数字、T、:、.、Z、+、-，进过滤串不可能逃出双引号。
const TS_RE = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d{1,6})?(Z|[+-]\d{2}:\d{2})$/

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value)
}

/**
 * 时间戳是否可安全进过滤串：格式卡死在 ISO 写法 + Date.parse 能读 + 日期部分与时分秒回读比对。
 * Date.parse 会把 2026-02-30 静默进位成 3 月 2 日，所以日期部分另走 isValidShotDate 回读比对。
 */
export function isValidCursorTimestamp(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const m = TS_RE.exec(value)
  if (!m) return false
  if (!isValidShotDate(m[1])) return false
  if (Number(m[2]) > 23 || Number(m[3]) > 59 || Number(m[4]) > 59) return false
  return !Number.isNaN(Date.parse(value))
}

const isValidCursorDate = (v: unknown): v is string => typeof v === 'string' && isValidShotDate(v)

function isValidCursor(c: { shotOn: unknown; capturedAt: unknown; id: unknown }): boolean {
  return (
    (c.shotOn === null || isValidCursorDate(c.shotOn)) &&
    (c.capturedAt === null || isValidCursorTimestamp(c.capturedAt)) &&
    isUuid(c.id)
  )
}

// base64url，不用 Buffer：浏览器端也可能要解读游标。
function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let bin = ''
  for (const b of Array.from(bytes)) bin += String.fromCharCode(b)
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromBase64Url(raw: string): string | null {
  if (!/^[A-Za-z0-9_-]+$/.test(raw)) return null
  try {
    const bin = atob(raw.replace(/-/g, '+').replace(/_/g, '/'))
    const bytes = Uint8Array.from(bin, (ch) => ch.charCodeAt(0))
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return null
  }
}

/** 游标 → URL 安全的不透明串（base64url 编码的 [shotOn, capturedAt, id]）。 */
export function encodeCursor(c: ShotCursor): string {
  return toBase64Url(JSON.stringify([c.shotOn, c.capturedAt, c.id]))
}

/** 解不开、形状不对或字段过不了校验，一律 null。 */
export function decodeCursor(raw: string): ShotCursor | null {
  const text = fromBase64Url(raw)
  if (text === null) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }
  if (!Array.isArray(parsed) || parsed.length !== 3) return null
  const [shotOn, capturedAt, id] = parsed as unknown[]
  const c = { shotOn, capturedAt, id }
  return isValidCursor(c) ? (c as ShotCursor) : null
}

/** 空串当缺省：表单清空日期框时浏览器会带上 `from=`。 */
const optional = (v: string | null): string | null => (v === null || v === '' ? null : v)

export function parseShotSearchQuery(
  params: URLSearchParams,
): { ok: true; filters: ShotSearchFilters; cursor: ShotCursor | null } | { ok: false; error: string } {
  const competitorIds: string[] = []
  const rawCompetitors = params.getAll('competitor')
  if (rawCompetitors.length > MAX_COMPETITOR_PARAMS) return { ok: false, error: 'too many competitors' }
  for (const raw of rawCompetitors) {
    if (!isUuid(raw)) return { ok: false, error: 'invalid competitor' }
    const id = raw.toLowerCase()
    if (!competitorIds.includes(id)) competitorIds.push(id)
  }

  const childrenRaw = params.get('children')
  let includeChildren: boolean
  if (childrenRaw === null || childrenRaw === '' || childrenRaw === '1' || childrenRaw === 'true') includeChildren = true
  else if (childrenRaw === '0' || childrenRaw === 'false') includeChildren = false
  else return { ok: false, error: 'invalid children' }

  const from = optional(params.get('from'))
  const to = optional(params.get('to'))
  if (!isValidShotDate(from)) return { ok: false, error: 'invalid from' }
  if (!isValidShotDate(to)) return { ok: false, error: 'invalid to' }
  if (from !== null && to !== null && from > to) return { ok: false, error: 'from after to' }

  const qualities: (QualityTier | 'unknown')[] = []
  for (const raw of params.getAll('quality')) {
    const v: QualityTier | 'unknown' | null = raw.trim().toLowerCase() === 'unknown' ? 'unknown' : parseQualityTier(raw)
    if (v === null) return { ok: false, error: 'invalid quality' }
    if (!qualities.includes(v)) qualities.push(v)
    if (qualities.length > MAX_QUALITY_VALUES) return { ok: false, error: 'too many quality values' }
  }

  const cursorRaw = optional(params.get('cursor'))
  let cursor: ShotCursor | null = null
  if (cursorRaw !== null) {
    cursor = decodeCursor(cursorRaw)
    if (cursor === null) return { ok: false, error: 'invalid cursor' }
  }

  return { ok: true, filters: { competitorIds, includeChildren, from, to, qualities }, cursor }
}

/**
 * 选中的主播 → 实际要查的 competitor_id 列表（去重）。
 * includeChildren 时把 parent_id 指向所选账号的子账号一并加入（主—子只有一层）。
 * ids 为空返回空数组，表示「不限」，调用方据此不加 competitor_id 过滤。
 */
export function expandCompetitorIds(
  ids: string[],
  rows: { id: string; parent_id: string | null }[],
  includeChildren: boolean,
): string[] {
  const out = new Set(ids)
  if (includeChildren && ids.length > 0) {
    const picked = new Set(ids)
    for (const r of rows) if (r.parent_id !== null && picked.has(r.parent_id)) out.add(r.id)
  }
  return Array.from(out)
}

/**
 * PostgREST `.or()` 过滤串：排序「shot_on 降序、captured_at 降序（均 NULLS LAST）、id 降序」下
 * 严格位于游标之后的行。按游标哪几列为空逐种展开，全部摊平成一层 or，每项至多一层 and：
 *
 * - shot_on 有值 s：之后的行 = shot_on < s；或 shot_on 为空（空值排在所有日期之后）；
 *   或 shot_on = s 且 (captured_at, id) 在游标之后——
 *     - captured_at 有值 c：captured_at < c；或 captured_at 为空；或 captured_at = c 且 id < 游标 id
 *     - captured_at 为空：只剩 captured_at 为空且 id < 游标 id（空值段已在最后）
 * - shot_on 为空：之后的行都在 shot_on 为空的段里，同上展开 captured_at / id 两级。
 *
 * 注入防护：每个值进串前都过校验（日期 isValidShotDate、时间戳 isValidCursorTimestamp、id 限 uuid），
 * 不合法直接抛错。时间戳含 `:` `.`，是 PostgREST 逻辑树的保留字符，用双引号包住；日期与 uuid 无保留字符，
 * 与 shotWindow.ts 的 loadedRangeOrFilter 一样裸写。
 */
export function cursorFilter(c: ShotCursor): string {
  if (!isValidCursor(c)) throw new Error('cursorFilter: invalid cursor')
  const idPart = `id.lt.${c.id}`

  // 同一 shot_on 段内（由 scope 限定），(captured_at, id) 在游标之后的条件，每项各自是一组 and 条件。
  const tail = (scope: string): string[] => {
    if (c.capturedAt === null) return [`and(${scope},captured_at.is.null,${idPart})`]
    const ts = `"${c.capturedAt}"`
    return [
      `and(${scope},captured_at.lt.${ts})`,
      `and(${scope},captured_at.is.null)`,
      `and(${scope},captured_at.eq.${ts},${idPart})`,
    ]
  }

  if (c.shotOn === null) return tail('shot_on.is.null').join(',')
  return [`shot_on.lt.${c.shotOn}`, 'shot_on.is.null', ...tail(`shot_on.eq.${c.shotOn}`)].join(',')
}
