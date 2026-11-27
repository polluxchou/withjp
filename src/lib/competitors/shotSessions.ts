// src/lib/competitors/shotSessions.ts
// 截图库：给每张截图标上所属「场次」键，并汇总各场的标题行信息。纯函数、不读时钟，可单测。
//
// 同一场的判据与 liveSessions.ts 文件头一致（那里是权威）：截图自报的开播时刻落在某条导入场次的
// [开播 − SHOT_MATCH_TOLERANCE_MS, 下播] 内（两端都含）即属于该场——断线重连后自报的更晚开播时刻也并进来。
// 时刻统一成 toISOString() 写法再拼键，库里读回的 +00:00 写法与导入记录的写法才能对得上。
import { SHOT_MATCH_TOLERANCE_MS, ms, type LiveSpan } from './liveSessions.ts'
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

/**
 * 本页截图要用到的导入场次的时间窗口：[最早自报开播 − 容差, 最晚自报开播 + 容差]，ISO 写法。
 * 一条导入场次只有满足「开播 ≤ to」且「下播 ≥ 最早自报开播」才可能收下某张截图（见文件头判据），
 * 所以按 开播 ≤ to、下播 ≥ from 取场次，归场结果与不设窗口的全量取法完全一致，只是少读无关的历史场次。
 * from 比判据实际需要的下沿（最早自报开播本身）多留了一个容差：只会多取、不会少取。
 * 没有任何一张截图带可解析的自报开播时刻 → null（没有可归的场次，调用方不必查）。
 */
export function sessionQueryWindow(
  shots: Pick<CompetitorShot, 'stream_started_at'>[],
): { from: string; to: string } | null {
  let min = Infinity
  let max = -Infinity
  for (const shot of shots) {
    const t = ms(shot.stream_started_at)
    if (t === null) continue
    if (t < min) min = t
    if (t > max) max = t
  }
  if (min === Infinity) return null
  return {
    from: new Date(min - SHOT_MATCH_TOLERANCE_MS).toISOString(),
    to: new Date(max + SHOT_MATCH_TOLERANCE_MS).toISOString(),
  }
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
      // 没有（或读不出）自报开播时刻：归不进任何场次，按 shot_on 日期归成「未标开播」一组。
      // approxEnd 在这里是 false：它表示「下播是推断值」，而这组没有开播也没有下播，不存在可推断的下播
      // （endedAt 与 startedAt 都是 null）。下游据 startedAt === null 识别这一组，不要靠 approxEnd。
      const key = `${cid}|undated|${shot.shot_on ?? 'none'}`
      info = { key, competitorId: cid, startedAt: null, endedAt: null, approxEnd: false, likes: null, title: '' }
    } else {
      // 多条导入场次的容差区间重叠时（相邻两场间隔不足一个容差），取 historySpans 里排在前面的那条：
      // first-match-wins。liveSpansOf 的输出是开播时刻降序，所以重叠时归入开播较晚的那场。
      // 判据与 liveSessions.ts 的去重判据一致，两处的结果才对得上。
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
