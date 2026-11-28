// src/lib/competitors/shotSearchService.ts
// 截图库检索（GET /api/competitors/shots/search）的服务与处理函数。
// 不 import 'next/*'：库访问由 createShotSearchService(db) 注入、鉴权与检索由 createShotSearchHandler(deps) 注入，
// route.ts 只负责绑定真实依赖并转成 NextResponse，本文件由 node --test 直接跑
// （同 quickShotService.ts / site/upload-service.ts 的模式）。
import { createServerClient } from '../supabase/server.ts'
import { fetchAllRows } from '../supabase/fetchAll.ts'
import { BOARD_SHOT_COLUMNS, LIVE_SESSION_COLUMNS, httpStatusForError } from './service.ts'
import type { ServiceErrorCode, ServiceResult } from './service.ts'
import { liveSpansOf, type LiveSpan } from './liveSessions.ts'
import { assignSessions, sessionQueryWindow, type ShotSessionInfo } from './shotSessions.ts'
import {
  SHOT_SEARCH_PAGE_SIZE,
  cursorFilter,
  decodeCursor,
  encodeCursor,
  MAX_EXPANDED_ACCOUNTS,
  expandCompetitorIds,
  parseShotSearchQuery,
  type ShotCursor,
  type ShotSearchFilters,
} from './shotSearchQuery.ts'
import { withShotQuality } from './quality.ts'
import type { CompetitorShot } from './types.ts'

const ok = <T,>(data: T): ServiceResult<T> => ({ data, error: null })
const err = <T = never,>(code: ServiceErrorCode, message: string): ServiceResult<T> => ({
  data: null,
  error: { code, message },
})

export interface SearchShot extends CompetitorShot {
  /** 所属场次的键，对应 ShotSearchPage.sessions 里的条目。 */
  session_key: string
}

export interface ShotSearchPage {
  shots: SearchShot[]
  /** 本页涉及的场次，以 session_key 索引。 */
  sessions: Record<string, ShotSessionInfo>
  /** 还有下一页时为不透明游标，否则 null。 */
  nextCursor: string | null
}

export interface CompetitorOption {
  id: string
  handle: string
  display_name: string | null
  parent_id: string | null
  region: string | null
}

/** 注入的库客户端；真实实现是 createServerClient()，测试用内存替身。 */
export type ShotSearchDb = ReturnType<typeof createServerClient>

/**
 * 构造「截图检索」的那一条查询。排序与取数条数在这里一次定死，其余过滤按需叠加。
 *
 * 排序必须与 cursorFilter 的全序逐字一致：shot_on 降序、captured_at 降序（两列都空值排后）、id 降序。
 * 多取 1 行用来判断有没有下一页。
 *
 * 未经真库验证的假设：游标里的 captured_at 用 `captured_at.eq."2026-11-26T01:02:03.123456+00:00"`
 * 这种带双引号的时间戳写进 `.or()`（见 cursorFilter），本环境没有 PostgREST 可跑，只在内存替身里按语义验证过；
 * 引号语法与微秒等值比较是否被真 PostgREST 接受，需要在真库上核对一次。
 * 多个 `.or()`（清晰度混选 + 游标）靠 postgrest-js 对 `or` 参数重复 append、PostgREST 把重复参数当 AND。
 * 核对方法：在真库上只读运行 `npm run verify:shot-search`（见 scripts/verify-shot-search-live.mjs）。
 */
export function buildShotSearchQuery(
  db: ShotSearchDb,
  filters: ShotSearchFilters,
  competitorIds: string[],
  cursor: ShotCursor | null,
  /** 每页张数；只有核对脚本（scripts/verify-shot-search-live.mjs）会改它，生产调用方一律用默认值。 */
  pageSize: number = SHOT_SEARCH_PAGE_SIZE,
) {
  let q = db
    .from('competitor_shots')
    .select(BOARD_SHOT_COLUMNS)
    .order('shot_on', { ascending: false, nullsFirst: false })
    .order('captured_at', { ascending: false, nullsFirst: false })
    .order('id', { ascending: false })
    .limit(pageSize + 1)

  if (competitorIds.length > 0) q = q.in('competitor_id', competitorIds)

  // 设了 from 或 to，shot_on 为空的行天然被 gte / lte 排除（NULL 比较不为真）。
  if (filters.from !== null) q = q.gte('shot_on', filters.from)
  if (filters.to !== null) q = q.lte('shot_on', filters.to)

  // 清晰度：unknown = quality_tier 为空；与具体档位混选时并成一个 or。档位值已过 parseQualityTier 校验（只含字母数字），可裸写。
  const tiers = filters.qualities.filter((v) => v !== 'unknown')
  const wantsUnknown = filters.qualities.includes('unknown')
  if (wantsUnknown && tiers.length > 0) q = q.or(`quality_tier.is.null,quality_tier.in.(${tiers.join(',')})`)
  else if (wantsUnknown) q = q.is('quality_tier', null)
  else if (tiers.length > 0) q = q.in('quality_tier', tiers)

  if (cursor !== null) q = q.or(cursorFilter(cursor))
  return q
}

/** 要查的账号数超上限 → 400，而不是拼出一条过长的 `.in()` URL 再以 500 收场。 */
function checkExpanded(ids: string[]): ServiceResult<string[]> {
  return ids.length > MAX_EXPANDED_ACCOUNTS ? err('invalid_input', 'too many accounts') : ok(ids)
}

export function createShotSearchService(db: ShotSearchDb) {
  /**
   * 选了主播且要带子账号时才读竞品表；不限主播或不带子账号都不需要。
   * 只读 parent_id 落在所选账号里的行（主—子只有一层，与 expandCompetitorIds 看的是同一批行），不整表读取。
   * 所选账号个数已被 MAX_COMPETITOR_PARAMS 卡在 50 以内，`.in()` 的 URL 不会过长。
   */
  async function resolveCompetitorIds(filters: ShotSearchFilters): Promise<ServiceResult<string[]>> {
    if (filters.competitorIds.length === 0 || !filters.includeChildren) return checkExpanded(filters.competitorIds)
    const res = await fetchAllRows((from, to) =>
      db
        .from('competitors')
        .select('id, parent_id')
        .in('parent_id', filters.competitorIds)
        .order('id', { ascending: true })
        .range(from, to),
    )
    if (res.error) return err('db_error', res.error.message)
    const rows = (res.data ?? []) as { id: string; parent_id: string | null }[]
    return checkExpanded(expandCompetitorIds(filters.competitorIds, rows, true))
  }

  /**
   * 本页涉及账号的导入场次，按账号分组；只取导入记录（source=history），不掺截图推断的场次。
   * 只取与本页截图探针时刻窗口有交集的（探针 = 自报开播时刻，没有时用 captured_at；见 sessionQueryWindow）：开播 ≤ to，且 下播为空（视作未结束）
   * 或 下播 ≥ from 或 开播 ≥ from（后一项兜住下播早于开播的脏行：liveSpansOf 会把下播夹到不早于开播）。
   */
  async function loadHistorySpans(
    competitorIds: string[],
    window: { from: string; to: string },
  ): Promise<ServiceResult<Map<string, LiveSpan[]>>> {
    // 时间戳含 `:` `.`，进 .or() 串要用双引号包住；值来自 toISOString()，字符集固定，不会逃出引号。
    const overlapsFrom = `ended_at.is.null,ended_at.gte."${window.from}",started_at.gte."${window.from}"`
    const res = await fetchAllRows((from, to) =>
      db
        .from('competitor_live_sessions')
        .select(LIVE_SESSION_COLUMNS)
        .in('competitor_id', competitorIds)
        .lte('started_at', window.to)
        .or(overlapsFrom)
        .order('id', { ascending: true })
        .range(from, to),
    )
    if (res.error) return err('db_error', res.error.message)
    const byCompetitor = new Map<string, { started_at: string; ended_at: string; likes: number | null; title: string }[]>()
    for (const r of (res.data ?? []) as unknown as {
      competitor_id: string
      started_at: string
      ended_at: string
      likes: number | null
      title: string
    }[]) {
      const list = byCompetitor.get(r.competitor_id) ?? []
      list.push(r)
      byCompetitor.set(r.competitor_id, list)
    }
    const spans = new Map<string, LiveSpan[]>()
    byCompetitor.forEach((rows, id) => {
      spans.set(id, liveSpansOf({ live_sessions: rows, shots: null }).filter((s) => s.source === 'history'))
    })
    return ok(spans)
  }

  async function searchShots(
    filters: ShotSearchFilters,
    cursor: ShotCursor | null,
    /** 每页张数，默认 SHOT_SEARCH_PAGE_SIZE；只有核对脚本会传别的值。 */
    pageSize: number = SHOT_SEARCH_PAGE_SIZE,
  ): Promise<ServiceResult<ShotSearchPage>> {
    if (!Number.isInteger(pageSize) || pageSize < 1) return err('invalid_input', 'invalid page size')
    const ids = await resolveCompetitorIds(filters)
    if (ids.error) return err(ids.error.code, ids.error.message)

    let query: ReturnType<typeof buildShotSearchQuery>
    try {
      query = buildShotSearchQuery(db, filters, ids.data, cursor, pageSize)
    } catch (e) {
      // cursorFilter 对不合法的游标值抛错；路由层已校验过，这里是不只依赖调用方的第二道。
      return err('invalid_input', e instanceof Error ? e.message : 'invalid cursor')
    }
    const res = await query
    if (res.error) return err('db_error', res.error.message)

    // 迁移前的行没有 quality 两列（undefined）：在行进入界面的边界补成 null
    const fetched = ((res.data ?? []) as unknown as CompetitorShot[]).map(withShotQuality)
    const hasMore = fetched.length > pageSize
    const rows = hasMore ? fetched.slice(0, pageSize) : fetched

    let nextCursor: string | null = null
    if (hasMore) {
      // 游标取最后一张返回行的三个键，原样不动（captured_at 保留库里读回的微秒写法）。
      const last = rows[rows.length - 1]
      const c: ShotCursor = { shotOn: last.shot_on, capturedAt: last.captured_at, id: last.id }
      nextCursor = encodeCursor(c)
      // 下一次请求要能解得开；库里读回的写法过不了校验时宁可明确报错，也不发一个必 400 的游标。
      if (decodeCursor(nextCursor) === null) return err('db_error', 'next cursor not representable')
    }

    if (rows.length === 0) return ok({ shots: [], sessions: {}, nextCursor })

    const competitorIds = Array.from(new Set(rows.map((r) => r.competitor_id)))
    // 没有一张截图带可解析的探针时刻（自报开播时刻与 captured_at 都读不出）：没有可归的场次，省掉这条查询。
    const window = sessionQueryWindow(rows)
    let spanMap = new Map<string, LiveSpan[]>()
    if (window !== null) {
      const spans = await loadHistorySpans(competitorIds, window)
      if (spans.error) return err('db_error', spans.error.message)
      spanMap = spans.data
    }

    const assigned = assignSessions(rows, spanMap)
    return ok({ shots: assigned.shots, sessions: assigned.sessions, nextCursor })
  }

  /** 主播选择器的候选：全部竞品账号（主账号与子账号都能选）。 */
  async function listCompetitorOptions(): Promise<ServiceResult<CompetitorOption[]>> {
    const res = await fetchAllRows((from, to) =>
      db
        .from('competitors')
        .select('id, handle, display_name, parent_id, region')
        .order('handle', { ascending: true })
        .order('id', { ascending: true })
        .range(from, to),
    )
    if (res.error) return err('db_error', res.error.message)
    return ok((res.data ?? []) as CompetitorOption[])
  }

  return { searchShots, listCompetitorOptions }
}

/** 绑定真实库的便捷入口（页面与路由用）。 */
export function searchShots(filters: ShotSearchFilters, cursor: ShotCursor | null): Promise<ServiceResult<ShotSearchPage>> {
  return createShotSearchService(createServerClient()).searchShots(filters, cursor)
}

export function listCompetitorOptions(): Promise<ServiceResult<CompetitorOption[]>> {
  return createShotSearchService(createServerClient()).listCompetitorOptions()
}

// ---- 处理函数 ----

export interface ShotSearchHandlerResult {
  status: number
  body: unknown
}

export interface ShotSearchHandlerDeps {
  /** 路由层绑定 authGuard({ allowScope: COMPETITORS_SCOPE })；不通过时带上守卫原本的状态码与响应体。 */
  authGuard: () => Promise<{ ok: true } | { ok: false; status: number; body: unknown }>
  search: (filters: ShotSearchFilters, cursor: ShotCursor | null) => Promise<ServiceResult<ShotSearchPage>>
}

export function createShotSearchHandler(deps: ShotSearchHandlerDeps) {
  return async function handle(req: Request): Promise<ShotSearchHandlerResult> {
    try {
      const auth = await deps.authGuard()
      if (!auth.ok) return { status: auth.status, body: auth.body }

      const parsed = parseShotSearchQuery(new URL(req.url).searchParams)
      if (!parsed.ok) return { status: 400, body: { data: null, error: parsed.error } }

      const result = await deps.search(parsed.filters, parsed.cursor)
      if (result.error) {
        return { status: httpStatusForError(result.error.code), body: { data: null, error: result.error.message } }
      }
      return { status: 200, body: { data: result.data, error: null } }
    } catch (e) {
      console.error('[shots/search]', e)
      return { status: 500, body: { data: null, error: 'internal_error' } }
    }
  }
}
