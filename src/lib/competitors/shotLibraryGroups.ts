// src/lib/competitors/shotLibraryGroups.ts
// 截图库：把检索接口一页页返回的截图合并成「按场次分组」的列表。纯函数、不读时钟，可单测。
//
// 一场直播的截图会跨页（接口按 shot_on、captured_at 倒序分页），所以合并时同一 session_key 的图
// 并进已有分组，不另起标题行；同一张图（id）重复出现只留一张。
//
// 分组顺序（定案，别改回按开播时刻排）：先按分组所在日期倒序，同一天里按「组内最新一张截图的 captured_at」倒序，
// 没有 captured_at 的分组垫在当天最后，最后以 key 字典序兜底。没有日期的分组排在全表最后。
// 为什么不按开播时刻：接口是按 captured_at 倒序分页的，一场 08:00 开播、截图到 23:00 的直播 A 会先在第一页出现；
// 若按开播时刻排，第二页带来的 B（20:00–21:00 开播）会排到 A 上面，插进用户已滚过的位置、永远看不到。
// 按「最新一张截图时刻」排则与翻页同向：一个分组的最新一张在它首次出现时就已确定（后续页只带来更早的图），
// 所以后到的分组只会排在已有分组之后——翻页只追加，不会插队。分组标题行上仍显示开播时刻（startedAt 不变）。
import { compareQualityTier, shotQualityTier, type QualityTier } from './quality.ts'
import { compareShotsChronological, UNDATED_KEY } from './shotGrid.ts'
import type { SearchShot, ShotSearchPage } from './shotSearchService.ts'
import type { ShotSessionInfo } from './shotSessions.ts'

export interface ShotGroup {
  key: string
  competitorId: string
  /** 开播时刻（ISO）；未归场次为 null。 */
  startedAt: string | null
  /** 接口返回的场次信息；页里缺这一条时为 null。 */
  info: ShotSessionInfo | null
  shots: SearchShot[]
  /** 出现过的档位，按 compareQualityTier 排序（original 在前，其余自高到低，如 1080p60、720p60、720p）；档位集合因直播间而异，不限于固定几档。 */
  tiers: QualityTier[]
  /** 有清晰度未知（quality_tier 为空）的图。 */
  hasUnknown: boolean
}

function summarize(shots: SearchShot[]): { tiers: QualityTier[]; hasUnknown: boolean } {
  const seen = new Set<QualityTier>()
  let hasUnknown = false
  for (const s of shots) {
    // 字段缺失（迁移前的行，undefined）与 null 一样算未知
    const tier = shotQualityTier(s)
    if (tier === null) hasUnknown = true
    else seen.add(tier)
  }
  return { tiers: Array.from(seen).sort(compareQualityTier), hasUnknown }
}

/** 分组所在日期：组内最晚的 shot_on；都没有时退回开播时刻的日期部分；再没有为 null。 */
function groupDay(g: ShotGroup): string | null {
  let day: string | null = null
  for (const s of g.shots) if (s.shot_on !== null && (day === null || s.shot_on > day)) day = s.shot_on
  return day ?? (g.startedAt ? g.startedAt.slice(0, 10) : null)
}

/** 组内最新一张截图的 captured_at（毫秒）；一张都没有可解析的时刻时为 null。 */
const newestMs = (g: ShotGroup): number | null => {
  let best: number | null = null
  for (const s of g.shots) {
    if (s.captured_at === null) continue
    const t = Date.parse(s.captured_at)
    if (!Number.isNaN(t) && (best === null || t > best)) best = t
  }
  return best
}

function compareGroups(a: ShotGroup, b: ShotGroup): number {
  const da = groupDay(a)
  const db = groupDay(b)
  if (da !== db) {
    if (da === null) return 1
    if (db === null) return -1
    return da > db ? -1 : 1
  }
  const sa = newestMs(a)
  const sb = newestMs(b)
  if (sa !== sb) {
    if (sa === null) return 1
    if (sb === null) return -1
    return sb - sa
  }
  // 兜底：键的字典序，保证排序结果确定。
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0
}

/**
 * 灯箱的 dateKey（下载压缩包名等的日期兜底）：取被点开那张自己的 shot_on。
 * 一场直播可能跨午夜，组内最新一张的日期不是被点那张的日期；找不到该 id 时才退回组内第一张，
 * 都没有日期则为 UNDATED_KEY。
 */
export function lightboxDateKey(shots: readonly Pick<SearchShot, 'id' | 'shot_on'>[], shotId: string): string {
  const clicked = shots.find((s) => s.id === shotId) ?? shots[0]
  return clicked?.shot_on ?? UNDATED_KEY
}

/**
 * 喂给灯箱的截图顺序：时间正序（最早在前、末张最新）。
 * 灯箱沿用相册的约定——末张是封面、左箭头 = 更早、胶片条与「n / N」、下载序号 _1 都按这个正序——
 * 而分组里的 shots 是接口顺序（最新在前，缩略图网格照此显示，别改）。所以只在传给灯箱时重排，
 * 比较器与相册 groupShotsByDate 共用 compareShotsChronological。返回新数组，不改入参。
 */
export function shotsForLightbox<T extends Pick<SearchShot, 'sort_order' | 'captured_at' | 'created_at' | 'id'>>(
  shots: readonly T[],
): T[] {
  return [...shots].sort(compareShotsChronological)
}

/**
 * 把一页检索结果并进已有分组，返回新数组（不改动入参，便于直接放进 React state）。
 */
export function mergePage(groups: ShotGroup[], page: ShotSearchPage): ShotGroup[] {
  const seenIds = new Set<string>()
  for (const g of groups) for (const s of g.shots) seenIds.add(s.id)

  const byKey = new Map<string, ShotGroup>()
  for (const g of groups) byKey.set(g.key, g)
  const touched = new Map<string, SearchShot[]>()

  for (const s of page.shots) {
    if (seenIds.has(s.id)) continue
    seenIds.add(s.id)
    const list = touched.get(s.session_key) ?? [...(byKey.get(s.session_key)?.shots ?? [])]
    list.push(s)
    touched.set(s.session_key, list)
  }

  touched.forEach((shots, key) => {
    const prev = byKey.get(key)
    const info = page.sessions[key] ?? prev?.info ?? null
    byKey.set(key, {
      key,
      competitorId: info?.competitorId ?? prev?.competitorId ?? shots[0].competitor_id,
      startedAt: info?.startedAt ?? prev?.startedAt ?? null,
      info,
      shots,
      ...summarize(shots),
    })
  })

  return Array.from(byKey.values()).sort(compareGroups)
}

/**
 * 按页面上的先后顺序（分组顺序、组内顺序）找第一张不在 prevIds 里的截图 id；没有则 null。
 * 翻页后把焦点送到第一张新加载的缩略图用：新图可能并进已有分组的末尾，不一定是最后一组。
 */
export function firstNewShotId(groups: readonly ShotGroup[], prevIds: ReadonlySet<string>): string | null {
  for (const g of groups) for (const s of g.shots) if (!prevIds.has(s.id)) return s.id
  return null
}
