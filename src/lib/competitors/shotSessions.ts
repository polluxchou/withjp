// src/lib/competitors/shotSessions.ts
// 截图库：给每张截图标上所属「场次」键，并汇总各场的标题行信息。纯函数、不读时钟，可单测。
//
// 同一场的判据与 liveSessions.ts 文件头一致（那里是权威）：截图自报的开播时刻落在某条导入场次的
// [开播 − SHOT_MATCH_TOLERANCE_MS, 下播] 内（两端都含）即属于该场——断线重连后自报的更晚开播时刻也并进来。
// 时刻统一成 toISOString() 写法再拼键，库里读回的 +00:00 写法与导入记录的写法才能对得上。
import { SHOT_MATCH_TOLERANCE_MS, type LiveSpan } from './liveSessions.ts'
import type { CompetitorShot } from './types.ts'

export interface ShotSessionInfo {
  key: string
  competitorId: string
  /** 开播时刻（ISO）；未归场次的为 null。 */
  startedAt: string | null
  /** 下播时刻（ISO）；只有导入场次才有。 */
  endedAt: string | null
  /** 下播是否为推断值；只有截图推断（没有可靠下播）的场次为 true。 */
  approxEnd: boolean
  likes: number | null
  title: string
}

const ms = (iso: string | null | undefined): number | null => {
  if (!iso) return null
  const t = Date.parse(iso)
  return Number.isNaN(t) ? null : t
}

/**
 * historySpans：按 competitor_id 分组的导入场次（liveSpansOf 里 source 为 history 的那些）。
 * 返回的 shots 保持原顺序、原字段，只多一个 session_key；sessions 以键索引每场的信息。
 */
export function assignSessions<T extends Pick<CompetitorShot, 'competitor_id' | 'stream_started_at' | 'shot_on'>>(
  shots: T[],
  historySpans: Map<string, LiveSpan[]>,
): { shots: (T & { session_key: string })[]; sessions: Record<string, ShotSessionInfo> } {
  const sessions: Record<string, ShotSessionInfo> = {}
  const out = shots.map((shot) => {
    const cid = shot.competitor_id
    const start = ms(shot.stream_started_at)
    let info: ShotSessionInfo

    if (start === null) {
      const key = `${cid}|undated|${shot.shot_on ?? 'none'}`
      info = { key, competitorId: cid, startedAt: null, endedAt: null, approxEnd: false, likes: null, title: '' }
    } else {
      const hit = (historySpans.get(cid) ?? []).find((s) => {
        const hs = ms(s.startedAt)
        const he = ms(s.endedAt)
        return hs !== null && he !== null && start >= hs - SHOT_MATCH_TOLERANCE_MS && start <= he
      })
      if (hit) {
        const startedAt = new Date(Date.parse(hit.startedAt)).toISOString()
        const key = `${cid}|${startedAt}`
        info = {
          key,
          competitorId: cid,
          startedAt,
          endedAt: new Date(Date.parse(hit.endedAt)).toISOString(),
          approxEnd: hit.approxEnd,
          likes: hit.likes,
          title: hit.title,
        }
      } else {
        const startedAt = new Date(start).toISOString()
        const key = `${cid}|${startedAt}`
        info = { key, competitorId: cid, startedAt, endedAt: null, approxEnd: true, likes: null, title: '' }
      }
    }

    if (!sessions[info.key]) sessions[info.key] = info
    return { ...shot, session_key: info.key }
  })
  return { shots: out, sessions }
}
