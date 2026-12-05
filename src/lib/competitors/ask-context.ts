// src/lib/competitors/ask-context.ts
// 纯函数：把竞品看板压成一份喂给对话模型的结构化上下文包。
//
// 设计前提（见 docs/superpowers/specs/2026-08-20-competitor-ask-design.md）：
// 模型只负责挑数据和措辞，一次算术都不做。所以所有聚合值、差值、置信度
// 门槛都必须在这里算完——模型拿不到能自由推论的原料，就推不出错的结论。
//
// 零 IO、零时钟：now 由调用方注入，才能把跨日、跨时区的行为钉死在单测里。
import { liveSessionRows } from './liveSessionPack.ts'
import { liveStartsOf } from './liveSessions.ts'
import { recentSessionStarts, summarizeLiveHabit } from './liveSlots.ts'
import { checkProfileLanguage } from './profileLanguage.ts'
import { RULER_WINDOW_DAYS } from './regionRuler.ts'
import { STALE_DAYS, competitorName, daysBetween } from './summary.ts'
import { shotUptimeParts } from './types.ts'
import type { AskShot, CompetitorBoard, CompetitorWithHistory, HistoryPoint } from './types.ts'

const DAY_MS = 86_400_000

/**
 * 数据包里的日期与时刻一律用 UTC（pollux 2026-12-05 定）：问答的客户端（后台网页、
 * 桌宠）分布在不同时区的设备上，统一 UTC 才不会各自换算出不同的日子。
 * 用户口中的"今天/昨天"是设备时间，由 meta.deviceDays 预先换算成 UTC 起止，
 * 模型只做比对、不做时区换算。
 */
const UTC = 'UTC'

/** 「今天」往前给几天的设备日 → UTC 起止对照（含今天）。 */
export const DEVICE_DAYS = 8

/** liveSeenAtUtc 最多列几条（按采集时刻降序）。 */
export const LIVE_SEEN_AT_LIMIT = 20

export const CAPTURE_NOTE =
  '主页指标为每周人工触发采集；直播截图为半自动采集，仅在人工发起时抓取。'
  + '因此某一天没有截图记录，只代表当天没有采集，不代表未开播。'

export type Confidence = 'ok' | 'insufficient'

export interface AskCoverage {
  competitors: number
  roots: number
  withMetrics: number
  metricsDays: number
  shotDays: number
  /**
   * 已采到开播时刻的场次总数：导入的开播记录与截图推断合并去重后，各账号场次数之和
   * （与各账号 liveHabit.sessionsAllTime 同口径，未来时刻不计）。
   */
  sessionsWithStartTime: number
}

/** 设备上的某一天（设备时区的日历日）对应的 UTC 区间，左闭右开。 */
export interface AskDeviceDay {
  /** 0 = 设备上的今天，1 = 昨天…… */
  daysAgo: number
  /** 设备时区下的日期 YYYY-MM-DD。 */
  date: string
  /** 这一天 00:00（设备时间）对应的 UTC 时刻，YYYY-MM-DD HH:mm。 */
  utcFrom: string
  /** 下一天 00:00（设备时间）对应的 UTC 时刻（不含）。 */
  utcTo: string
}

export interface AskMeta {
  /** 现在的 UTC 时刻 YYYY-MM-DD HH:mm。 */
  nowUtc: string
  /** UTC 日历的今天。数据包里所有日期都在 UTC 日历上。 */
  todayUtc: string
  /** 提问设备的 IANA 时区（请求里带的；没带或非法时为 UTC）。 */
  deviceTimeZone: string
  /** 设备上的最近 DEVICE_DAYS 天 → UTC 区间，用来把"今天/昨天/某天"换成 UTC 再查。 */
  deviceDays: AskDeviceDay[]
  coverage: AskCoverage
  captureNote: string
}

export interface AskContext {
  meta: AskMeta
  competitors: AskCompetitor[]
}

export interface AskFollowers {
  latest: number | null
  on: string | null
  prev: number | null
  prevOn: string | null
  delta: number | null
  spanDays: number | null
  confidence: Confidence
}

export interface AskLiveSlot {
  /** HH:mm（UTC）。 */
  at: string
  sessions: number
}

export interface AskLiveHabit {
  slots: AskLiveSlot[]
  /**
   * 窗口内（windowDays 天）去重后的场次数——这是推论侧的证据，决定 slots
   * 能不能成档。不是账号总共播过多少场，那是 sessionsAllTime。
   */
  sessionsInWindow: number
  /**
   * 不设窗口、去重后的总场次数（只挡未来时刻的脏数据）。单独放在账号层级，
   * 是为了让 sessionsInWindow 的 0（或任何比它小的数）不必去 meta.coverage
   * 里找解释——两个数字并排放着，"窗口内 vs 全部"这件事自己就说清楚了。
   */
  sessionsAllTime: number
  /**
   * 最近一场开播时刻（YYYY-MM-DD HH:mm，UTC）——
   * 这是硬事实，不受 windowDays 门槛限制，只挡未来时刻的脏数据（t <= now）。
   * 哪怕半年前才播过一次、早就够不上"规律"，"上一次是什么时候"这件事本身
   * 依然存在，不能因为推不出规律就连事实都不说——那会让这个字段和
   * meta.coverage.sessionsWithStartTime 在同一份数据包里自相矛盾。
   */
  latestStartedAtUtc: string | null
  confidence: Confidence
  /**
   * 门槛窗口天数，直接复用 regionRuler.ts 的 RULER_WINDOW_DAYS——同一张卡片上
   * 「开播作息」与「同地区标尺」两处对同一件事的新鲜度判断绝不能各定义一份、各自跑偏。
   */
  windowDays: number
  /**
   * 窗口内去重后最近几场的时刻（YYYY-MM-DD HH:mm，UTC，降序），给人核对
   * 这个档次是不是「新鲜」的证据。
   */
  recentSessionsUtc: string[]
}

export interface AskShots {
  total: number
  /**
   * 已采集到截图的日期（UTC 日历：按 captured_at 取 UTC 日，缺 captured_at 的老数据
   * 退回 shot_on），降序去重，**不截断**。
   * 这是「某天没记录只代表没采集」这条口径的物证：模型必须能看到完整的
   * 采集日历，才能如实回答"那天有没有采到"，而不是被迫猜"有没有开播"。
   */
  capturedDates: string[]
  lastOn: string | null
  /**
   * **正向证据**：截图里带着直播间在线人数或开播时刻的日期（UTC 日历，同 capturedDates），降序去重。这类截图只能
   * 在直播进行中采到（自动巡检 / 扩展在直播间里抓的），所以出现在这里的那天
   * **确定在播**。人工上传、两项都读不出的截图不进这里（可能是主页截图）。
   * 与 capturedDates 的区别：那个只回答"采到了什么"，这个能回答"那天在播"。
   * 不在这里依然不代表没播（规则 3 照旧）。
   */
  liveSeenDates: string[]
  /**
   * 直播中截图的采集时刻（YYYY-MM-DD HH:mm，UTC），降序去重，最多 LIVE_SEEN_AT_LIMIT 条。
   * 问"设备上的某天有没有开播"时拿它和 meta.deviceDays 的 UTC 区间比对——
   * 设备日与 UTC 日不重合，只看 liveSeenDates 会差一天。
   */
  liveSeenAtUtc: string[]
  /** 全部截图里的在线人数峰值（不是最近一场的峰值——这是全量历史最大值）。 */
  peakViewersAllTime: number | null
  /**
   * 「已播时长」——某一张截图那一刻已经播了多久，不是这场直播总共播了多久
   * （后续可能还在播，这只是一个下限）。归属的采集时刻见 lastShotUptimeAtUtc，
   * **不一定是 lastOn 那天**：lastOn 是最新有日期的截图，这个时长取的是全部
   * 截图里 captured_at 最大的那张——如果最新那张恰好没有开播时刻算不出时长，
   * 这里会落到更早一张身上。两个字段没有绑定关系，不能默认配对。
   */
  lastShotUptimeMinutes: number | null
  /**
   * lastShotUptimeMinutes 所属那张截图的采集时刻（YYYY-MM-DD HH:mm，UTC），
   * 供核对它到底是哪一次采集。
   */
  lastShotUptimeAtUtc: string | null
}

export interface AskHealth {
  /** 距最近一次主页指标采集的天数；从未采集为 null。 */
  metricsAgeDays: number | null
  stale: boolean
}

export interface AskCompetitor {
  handle: string
  name: string
  /** 人工登记的地区代码；null = 还没登记（脚本建档的号，等人在卡片上补）。 */
  region: string | null
  /**
   * 主页语言观测值（原样，未观测为 null）——只是辅助参考，不是权威地区。
   * 权威值仍是 region；见 profileLanguage.ts 顶部注释。
   */
  observedLanguage: string | null
  /**
   * 语言能明确推出地区、且与人工填的 region 冲突时为 true。生产库真实事故：
   * 23 个顶层竞品全被人工填成 JP，其中 3 个其实是韩国团，错了一个月没人发现
   * （见 migrations/20260819000000_competitor_snapshot_language.sql）。
   * 模型不能只拿到裸 region、把这类冲突悄悄说圆——必须能看到这面交叉校验。
   */
  regionMismatch: boolean
  isChild: boolean
  parentHandle: string | null
  members: number | null
  followers: AskFollowers
  liveHabit: AskLiveHabit
  shots: AskShots
  health: AskHealth
}

/** Date → 指定时区的 YYYY-MM-DD。不用 toISOString（那是 UTC）。 */
export function dayIn(date: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(date)
  const at = (type: string) => parts.find((p) => p.type === type)?.value ?? ''
  return `${at('year')}-${at('month')}-${at('day')}`
}

/**
 * 时刻（ISO）→ 指定时区的「YYYY-MM-DD HH:mm」（24 小时制，含年份）。
 * 数据包里只用 UTC；设备时区只用于 deviceDays 的日期标签。
 * 年份不能省：latestStartedAtUtc 可能是几个月甚至跨年前的记录，省略年份
 * 会把两个不同年份的同一个月日读成同一天——而这里的读者是模型，不会像人
 * 一样自动脑补"当然是今年"。
 *
 * 时刻非法或缺失返回 null。
 */
function localDateTime(iso: string | null, timeZone: string): string | null {
  if (!iso) return null
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return null
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit',
    hourCycle: 'h23', // 不用 hour12:false —— 那在部分实现里会把 0 点渲染成 24
  }).formatToParts(d)
  const at = (type: string) => parts.find((p) => p.type === type)?.value
  const [yyyy, mm, dd, hh, mi] = [at('year'), at('month'), at('day'), at('hour'), at('minute')]
  if (!yyyy || !mm || !dd || !hh || !mi) return null
  return `${yyyy}-${mm}-${dd} ${hh}:${mi}`
}

/** 时刻（ISO）→ UTC 日历日 YYYY-MM-DD；非法为 null。 */
function utcDay(iso: string | null): string | null {
  if (!iso) return null
  const t = Date.parse(iso)
  return Number.isNaN(t) ? null : new Date(t).toISOString().slice(0, 10)
}

/** 截图归哪一天（UTC 日历）：有 captured_at 按它，老数据没有时退回 shot_on。 */
function shotDayUtc(s: { captured_at: string | null; shot_on: string | null }): string | null {
  return utcDay(s.captured_at) ?? s.shot_on
}

/** 合法的 IANA 时区名（Intl 认得）原样返回，否则回落 UTC。 */
export function safeTimeZone(tz: unknown): string {
  if (typeof tz !== 'string' || tz.length === 0 || tz.length > 64) return UTC
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: tz }).resolvedOptions().timeZone
  } catch {
    return UTC
  }
}

/** timeZone 在 utcMs 这一刻相对 UTC 的偏移（毫秒，东正西负）。 */
function offsetMs(utcMs: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(utcMs))
  const n = (type: string) => Number(parts.find((p) => p.type === type)?.value)
  const asUtc = Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second'))
  return asUtc - Math.floor(utcMs / 1000) * 1000
}

/** 设备时区的日期 YYYY-MM-DD 的 00:00 → UTC 毫秒（DST 当天也对：按那一刻的偏移再校一次）。 */
function startOfDayUtc(date: string, timeZone: string): number {
  const [y, m, d] = date.split('-').map(Number)
  const guess = Date.UTC(y, m - 1, d)
  const first = guess - offsetMs(guess, timeZone)
  return guess - offsetMs(first, timeZone)
}

/** 设备上的最近 count 天（含今天）各自的 UTC 区间。 */
export function deviceDaysOf(now: Date, timeZone: string, count: number = DEVICE_DAYS): AskDeviceDay[] {
  const today = dayIn(now, timeZone)
  const [y, m, d] = today.split('-').map(Number)
  const out: AskDeviceDay[] = []
  for (let i = 0; i < count; i++) {
    const date = new Date(Date.UTC(y, m - 1, d - i)).toISOString().slice(0, 10)
    const next = new Date(Date.UTC(y, m - 1, d - i + 1)).toISOString().slice(0, 10)
    out.push({
      daysAgo: i,
      date,
      utcFrom: localDateTime(new Date(startOfDayUtc(date, timeZone)).toISOString(), UTC)!,
      utcTo: localDateTime(new Date(startOfDayUtc(next, timeZone)).toISOString(), UTC)!,
    })
  }
  return out
}

/**
 * 两个快照之间的跨度超过这个天数就不算「最近变化」——三个采集周期
 * （主页指标周采一次）。生产库实测全部 21 个有 ≥2 条快照的账号跨度都
 * 没超过 7 天，这个上限今天不吃掉任何真实数据，只挡未来数据断档后
 * 冒出的「跨度 309 天」这种会被读成"最近涨了六万"的假近况。
 */
export const FOLLOWERS_MAX_SPAN_DAYS = 21

const EMPTY_FOLLOWERS: AskFollowers = {
  latest: null, on: null, prev: null, prevOn: null,
  delta: null, spanDays: null, confidence: 'insufficient',
}

/**
 * history 按 captured_on 升序是 assemble.ts 的约定，但这里不依赖调用方保证——
 * 本地重新排序一次，谁传乱序进来都不会把 latest/prev 认反。
 */
export function followersOf(history: HistoryPoint[]): AskFollowers {
  const pts = history
    .filter((p): p is HistoryPoint & { followers: number } => p.followers != null)
    .slice()
    .sort((a, b) => a.captured_on.localeCompare(b.captured_on))
  if (pts.length === 0) return EMPTY_FOLLOWERS

  const last = pts[pts.length - 1]
  if (pts.length === 1) {
    return { ...EMPTY_FOLLOWERS, latest: last.followers, on: last.captured_on }
  }

  const prev = pts[pts.length - 2]
  const spanDays = daysBetween(prev.captured_on, last.captured_on)
  return {
    latest: last.followers,
    on: last.captured_on,
    prev: prev.followers,
    prevOn: prev.captured_on,
    delta: last.followers - prev.followers,
    spanDays,
    // 跨度太长时 delta/prev 仍然原样保留（事实性问题可能还想用到它们）——
    // 只是 confidence 降级，prompt 层会据此挡掉"最近怎么样"这类比较结论。
    confidence: spanDays > FOLLOWERS_MAX_SPAN_DAYS ? 'insufficient' : 'ok',
  }
}

/**
 * 一个账号「已采到开播时刻」的全部场次（ISO，降序）：导入的开播记录与截图推断合并去重，
 * 只挡未来时刻的脏数据（<= now），不设下限。
 *
 * 账号层的 liveHabit.sessionsAllTime 与全局的 meta.coverage.sessionsWithStartTime 都从这里取数，
 * 两处才不会各算各的——这个数据包整份交给模型，一处说「播过 3 场」、另一处说「0 场有开播时刻」
 * 是模型没法调和的矛盾。
 */
function startsUpTo(c: CompetitorWithHistory<AskShot>, nowMs: number): string[] {
  return liveStartsOf({ live_sessions: liveSessionRows(c), shots: c.shots }).filter((iso) => Date.parse(iso) <= nowMs)
}

/**
 * 开播作息。窗口只挡"这是不是规律"这一层推论（slots/sessionsInWindow/
 * recentSessionsUtc），不挡"上一次是什么时候/总共播过几场"这两个硬事实
 * （latestStartedAtUtc/sessionsAllTime）——半年前连播三场、之后再没开播过
 * 的账号，"够不上规律"是真的，但"上一次开播是 2 月"也是真的，两者不能因为
 * 共用一次过滤就被同一刀切掉。
 * 推论侧与 regionRuler.ts 的标尺共用同一条窗口规则，两处对"新鲜"的定义
 * 不能各跑各的；事实侧只挡未来时刻的脏数据（t <= now），不设下限。
 *
 * 给模型直接读的时刻字段（latestStartedAtUtc/recentSessionsUtc，以及 shotsOf 里的
 * lastShotUptimeAtUtc/liveSeenAtUtc）一律格式化成 UTC——设备时区不同的客户端
 * 拿到的是同一份时刻；"设备上的哪一天"由 meta.deviceDays 给出 UTC 区间去比对。
 */
function liveHabitOf(c: CompetitorWithHistory<AskShot>, now: Date): AskLiveHabit {
  const timeZone = UTC
  const nowMs = now.getTime()
  const cutoff = nowMs - RULER_WINDOW_DAYS * DAY_MS

  // 硬事实：只挡未来时刻的脏数据，不设下限——半年前的一场开播依然是「事实」。
  // 场次来源是导入的开播记录与截图合并后的（同一场只计一次，见 liveSessions.ts），
  // 与卡片、地区标尺同源，模型读到的场次数才和页面上看到的一致。
  const allStarts = startsUpTo(c, nowMs)
  // ISO 8601 定长同格式，字符串比较即时刻比较（同 liveSlots.ts 的做法）。
  // 排序/取最大值都在格式化之前对原始 ISO 做——格式化后的字符串在固定时区下
  // 恰好也保序，但排序逻辑不该依赖这个巧合。
  const distinctAllStarts = Array.from(new Set(allStarts))
  const latestStartedAt = distinctAllStarts.length
    ? distinctAllStarts.reduce((a, b) => (b > a ? b : a))
    : null

  // 推论：窗口内的场次才够格谈"规律"，镜像 regionRuler.ts 的窗口过滤。
  const windowedStarts = allStarts.filter((iso) => Date.parse(iso) >= cutoff)
  const habit = summarizeLiveHabit(windowedStarts, timeZone)

  return {
    slots: habit.slots.map((s) => ({ at: s.label, sessions: s.count })),
    sessionsInWindow: habit.sessions,
    sessionsAllTime: distinctAllStarts.length,
    latestStartedAtUtc: localDateTime(latestStartedAt, timeZone),
    confidence: habit.slots.length > 0 ? 'ok' : 'insufficient',
    windowDays: RULER_WINDOW_DAYS,
    recentSessionsUtc: recentSessionStarts(windowedStarts, 5).map((iso) => localDateTime(iso, timeZone)!),
  }
}

/**
 * 只收截图列表本身——测试也就不用为了几张图造出整棵档案树（同 summary.ts 的取舍）。
 * 入参只要求问答列（AskShot），完整的 CompetitorShot 也照收。
 */
export function shotsOf(shots: AskShot[]): AskShots {
  const timeZone = UTC
  const dates = Array.from(
    new Set(shots.map(shotDayUtc).filter((d): d is string => d != null)),
  ).sort((a, b) => b.localeCompare(a))

  const viewers = shots.map((s) => s.viewer_count).filter((v): v is number => v != null)

  // 按 captured_at（采集时刻）取最大值，不按数组顺序或 shot_on（那只精确到天）——
  // shot_on 相同的同一天可能有多张截图，写入时 sort_order 恒为 0，数组顺序不可信。
  // 取最大值这一步用原始 ISO 比较，格式化留到最后一步。
  // 正向证据：带在线人数或开播时刻的截图只能在直播中采到
  const liveShots = shots.filter((s) => s.viewer_count != null || s.stream_started_at != null)
  const liveSeenDates = Array.from(
    new Set(liveShots.map(shotDayUtc).filter((d): d is string => d != null)),
  ).sort((a, b) => b.localeCompare(a))
  const liveSeenAtUtc = Array.from(new Set(
    liveShots.map((s) => localDateTime(s.captured_at, timeZone)).filter((t): t is string => t != null),
  )).sort((a, b) => b.localeCompare(a)).slice(0, LIVE_SEEN_AT_LIMIT)

  let last: { at: string; minutes: number } | null = null
  for (const s of shots) {
    const parts = shotUptimeParts(s.stream_started_at, s.captured_at)
    if (!parts || s.captured_at == null) continue
    if (last == null || s.captured_at > last.at) last = { at: s.captured_at, minutes: parts.h * 60 + parts.m }
  }

  return {
    total: shots.length,
    capturedDates: dates,
    lastOn: dates[0] ?? null,
    liveSeenDates,
    liveSeenAtUtc,
    peakViewersAllTime: viewers.length ? Math.max(...viewers) : null,
    lastShotUptimeMinutes: last?.minutes ?? null,
    lastShotUptimeAtUtc: localDateTime(last?.at ?? null, timeZone),
  }
}

interface FlatEntry {
  c: CompetitorWithHistory<AskShot>
  parentHandle: string | null
}

/**
 * 把 related 里的子主播摊平成独立条目——它们各有自己的粉丝与开播数据，
 * 嵌套结构会让模型难以做跨账号比较。父子关系用 parentHandle 保留。
 *
 * 递归不做防环处理：依赖 assemble.ts 保证 related 是一棵无环树
 * （下探发现的子账号 parent_id 只会指向顶层竞品，不会反过来指回子孙），
 * 这个前提一旦被打破这里会死循环——这是文档而非代码修复。
 */
function flatten(list: CompetitorWithHistory<AskShot>[], parentHandle: string | null): FlatEntry[] {
  const out: FlatEntry[] = []
  for (const c of list) {
    out.push({ c, parentHandle })
    out.push(...flatten(c.related ?? [], c.handle))
  }
  return out
}

/**
 * 新鲜度看 c.latest.captured_on（最后一次采集，不管有没有解析出粉丝数），
 * 而不是 followers.on（最后一条有粉丝数的记录）——两者在 parseCount 解析失败、
 * 写出 followers:null 的行时会分岔。看板自己的「待更新」徽标（summary.ts 的
 * summarizeBoard）用的就是前者，这里必须对齐，否则同一屏对同一个账号
 * 新鲜不新鲜会给出两个矛盾的答案。
 */
function healthOf(latestCapturedOn: string | null, todayUtc: string): AskHealth {
  if (latestCapturedOn == null) return { metricsAgeDays: null, stale: true }
  const age = daysBetween(latestCapturedOn, todayUtc)
  return { metricsAgeDays: age, stale: age > STALE_DAYS }
}

/**
 * deviceTimeZone：提问设备的 IANA 时区，只用来生成 meta.deviceDays；数据本身一律 UTC。
 * 非法或缺失回落 UTC（见 safeTimeZone）。
 */
export function buildAskContext(board: CompetitorBoard<AskShot>, now: Date, deviceTimeZone: string = UTC): AskContext {
  const deviceTz = safeTimeZone(deviceTimeZone)
  const todayUtc = dayIn(now, UTC)
  const flat = flatten(board.competitors, null)
  const nowMs = now.getTime()

  const competitors: AskCompetitor[] = flat.map(({ c, parentHandle }) => {
    const followers = followersOf(c.history)
    return {
      handle: c.handle,
      name: competitorName(c),
      region: c.region,
      observedLanguage: c.latest?.language ?? null,
      regionMismatch: checkProfileLanguage(c.latest?.language, c.region)?.mismatch ?? false,
      isChild: parentHandle != null,
      parentHandle,
      members: c.member_count,
      followers,
      liveHabit: liveHabitOf(c, now),
      shots: shotsOf(c.shots),
      health: healthOf(c.latest?.captured_on ?? null, todayUtc),
    }
  })

  const metricsDays = new Set<string>()
  const shotDays = new Set<string>()
  // 已采到开播时刻的场次总数 = 逐号合并后的场次数之和（与各账号 liveHabit.sessionsAllTime 同口径）。
  // 场次的身份是 (竞品, 开播时刻)，不是裸时刻——两个竞品凑巧在同一秒开播是真实可能发生的巧合，
  // 不该被去重塌成一场；逐号计数再求和天然保持这一点。
  let sessionsWithStartTime = 0
  for (const { c } of flat) {
    for (const p of c.history) metricsDays.add(p.captured_on)
    for (const s of c.shots) {
      const day = shotDayUtc(s)
      if (day != null) shotDays.add(day)
    }
    sessionsWithStartTime += startsUpTo(c, nowMs).length
  }

  return {
    meta: {
      nowUtc: localDateTime(now.toISOString(), UTC)!,
      todayUtc,
      deviceTimeZone: deviceTz,
      deviceDays: deviceDaysOf(now, deviceTz),
      coverage: {
        competitors: competitors.length,
        roots: board.competitors.length,
        withMetrics: competitors.filter((x) => x.followers.latest != null).length,
        metricsDays: metricsDays.size,
        shotDays: shotDays.size,
        sessionsWithStartTime,
      },
      captureNote: CAPTURE_NOTE,
    },
    competitors,
  }
}
