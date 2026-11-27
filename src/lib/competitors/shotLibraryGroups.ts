// src/lib/competitors/shotLibraryGroups.ts
// 截图库：把检索接口一页页返回的截图合并成「按场次分组」的列表。纯函数、不读时钟，可单测。
//
// 一场直播的截图会跨页（接口按 shot_on、captured_at 倒序分页），所以合并时同一 session_key 的图
// 并进已有分组，不另起标题行；同一张图（id）重复出现只留一张。
//
// 分组顺序：先按分组所在日期倒序（与接口的 shot_on 倒序一致，翻页追加的分组不会插到已看过的内容上方），
// 同一天里按开播时刻倒序；未归场次（没有开播时刻）的分组垫在当天最后，没有日期的排在全表最后。
// 绝大多数场次的「所在日期」与开播时刻同序，这样排出来的就是开播时刻倒序；只有跨午夜的场次，
// 会按它最近一张截图的日期站位。
import { compareQualityTier, shotQualityTier, type QualityTier } from './quality.ts'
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

const startMs = (g: ShotGroup): number | null => {
  if (g.startedAt === null) return null
  const t = Date.parse(g.startedAt)
  return Number.isNaN(t) ? null : t
}

function compareGroups(a: ShotGroup, b: ShotGroup): number {
  const da = groupDay(a)
  const db = groupDay(b)
  if (da !== db) {
    if (da === null) return 1
    if (db === null) return -1
    return da > db ? -1 : 1
  }
  const sa = startMs(a)
  const sb = startMs(b)
  if (sa !== sb) {
    if (sa === null) return 1
    if (sb === null) return -1
    return sb - sa
  }
  // 兜底：键的字典序，保证排序结果确定。
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0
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
