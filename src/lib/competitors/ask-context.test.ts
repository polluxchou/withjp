// src/lib/competitors/ask-context.test.ts
import assert from 'node:assert/strict'
import test from 'node:test'

import { DEVICE_DAYS, LIVE_SEEN_AT_LIMIT, buildAskContext, dayIn, deviceDaysOf, followersOf, shotsOf } from './ask-context.ts'
import { packLiveSessions } from './liveSessionPack.ts'
import { RULER_WINDOW_DAYS } from './regionRuler.ts'
import type { CompetitorBoard, CompetitorShot, CompetitorSnapshot, CompetitorWithHistory, HistoryPoint } from './types.ts'

/** 造一条字段齐全的快照，只覆盖测试关心的部分。 */
function snap(over: Partial<CompetitorSnapshot> = {}): CompetitorSnapshot {
  const captured_on = over.captured_on ?? '2026-08-17'
  return {
    id: over.id ?? 'snap-1',
    competitor_id: over.competitor_id ?? 'id-1',
    captured_on,
    followers: over.followers ?? null,
    likes: over.likes ?? null,
    videos: over.videos ?? null,
    following: over.following ?? null,
    display_name: over.display_name ?? null,
    bio: over.bio ?? null,
    language: over.language ?? null,
    region: over.region ?? null,
    verified: over.verified ?? null,
    raw: over.raw ?? null,
    captured_at: over.captured_at ?? `${captured_on}T00:00:00Z`,
  }
}

/**
 * 真实数据里 latest 与 history 的最后一条永远来自同一行（assemble.ts 从同一批
 * rows 里同时算出两者）。测试只声明 history 时，latest 照此规则自动派生，
 * 而不是各写各的、悄悄制造出两者不一致的假数据——除非显式传 over.latest 来
 * 测的就是"两者不一致"这件事本身（例如最新一条 followers 为 null 时）。
 */
function latestFromHistory(history: HistoryPoint[]): CompetitorSnapshot | null {
  if (history.length === 0) return null
  const last = [...history].sort((a, b) => a.captured_on.localeCompare(b.captured_on)).at(-1)!
  return snap({ captured_on: last.captured_on, followers: last.followers, likes: last.likes, videos: last.videos })
}

/** 造一个字段齐全的竞品，只覆盖测试关心的部分。 */
function comp(over: Partial<CompetitorWithHistory> = {}): CompetitorWithHistory {
  const history = over.history ?? []
  return {
    id: over.id ?? 'id-1',
    platform: 'tiktok',
    handle: over.handle ?? 'alpha',
    profile_url: '',
    display_name: over.display_name ?? null,
    note: '',
    created_at: '2026-07-01T00:00:00Z',
    parent_id: over.parent_id ?? null,
    avatar_url: null,
    region: over.region ?? '日本',
    member_count: over.member_count ?? null,
    composition: null,
    launch_city: null,
    launched_on: null,
    mc_note: null,
    online_note: null,
    latest_videos: null,
    latest: over.latest ?? latestFromHistory(history),
    history,
    shots: over.shots ?? [],
    sessionShots: over.sessionShots ?? [],
    weekly: over.weekly ?? [],
    related: over.related ?? [],
    descriptions: over.descriptions ?? [],
    liveSessionPack: over.liveSessionPack ?? packLiveSessions([]),
  }
}

function board(competitors: CompetitorWithHistory[]): CompetitorBoard {
  return { competitors, canEdit: true, shotAxis: [], shotsLoadedFrom: null }
}

test('meta.todayUtc / nowUtc 按 UTC 日历，不随设备时区变', () => {
  // UTC 15:30 == 东京次日 00:30；数据包一律 UTC，仍是 08-19。
  const now = new Date('2026-08-19T15:30:00Z')
  for (const tz of ['UTC', 'Asia/Tokyo', 'America/Los_Angeles']) {
    const ctx = buildAskContext(board([]), now, tz)
    assert.equal(ctx.meta.todayUtc, '2026-08-19')
    assert.equal(ctx.meta.nowUtc, '2026-08-19 15:30')
  }
})

test('meta.deviceTimeZone：合法 IANA 原样，缺失/非法回落 UTC', () => {
  const now = new Date('2026-08-19T15:30:00Z')
  assert.equal(buildAskContext(board([]), now, 'Asia/Shanghai').meta.deviceTimeZone, 'Asia/Shanghai')
  assert.equal(buildAskContext(board([]), now).meta.deviceTimeZone, 'UTC')
  assert.equal(buildAskContext(board([]), now, 'zh').meta.deviceTimeZone, 'UTC')
  assert.equal(buildAskContext(board([]), now, 'Not/AZone').meta.deviceTimeZone, 'UTC')
})

test('meta.deviceDays：设备上的今天/昨天换成 UTC 区间（东京跨日）', () => {
  // UTC 15:30 == 东京 08-20 00:30：设备上的今天是 08-20，对应 UTC 08-19 15:00 ~ 08-20 15:00
  const days = buildAskContext(board([]), new Date('2026-08-19T15:30:00Z'), 'Asia/Tokyo').meta.deviceDays
  assert.equal(days.length, DEVICE_DAYS)
  assert.deepEqual(days[0], { daysAgo: 0, date: '2026-08-20', utcFrom: '2026-08-19 15:00', utcTo: '2026-08-20 15:00' })
  assert.deepEqual(days[1], { daysAgo: 1, date: '2026-08-19', utcFrom: '2026-08-18 15:00', utcTo: '2026-08-19 15:00' })
})

test('meta.deviceDays：西半球 + 夏令时切换那天是 23 小时', () => {
  // 2026-03-08 美西进入夏令时：当天 00:00 PST = 08:00Z，次日 00:00 PDT = 07:00Z
  const days = deviceDaysOf(new Date('2026-03-09T20:00:00Z'), 'America/Los_Angeles', 2)
  assert.deepEqual(days[0], { daysAgo: 0, date: '2026-03-09', utcFrom: '2026-03-09 07:00', utcTo: '2026-03-10 07:00' })
  assert.deepEqual(days[1], { daysAgo: 1, date: '2026-03-08', utcFrom: '2026-03-08 08:00', utcTo: '2026-03-09 07:00' })
})

test('meta.deviceDays：设备在 UTC 时与 UTC 日历重合', () => {
  const days = deviceDaysOf(new Date('2026-12-05T03:00:00Z'), 'UTC', 1)
  assert.deepEqual(days[0], { daysAgo: 0, date: '2026-12-05', utcFrom: '2026-12-05 00:00', utcTo: '2026-12-06 00:00' })
})

test('meta.captureNote 始终存在且点明「缺席只代表未采集」', () => {
  const ctx = buildAskContext(board([]), new Date('2026-08-19T15:30:00Z'), 'zh')
  assert.ok(ctx.meta.captureNote.includes('不代表未开播'))
})

test('dayIn: 跨越 America/Los_Angeles 夏令时切换日,按当地日历而非固定偏移换算', () => {
  // 切换前(PST, UTC-8):当地 01:30 == UTC 09:30,仍是 03-08。
  assert.equal(dayIn(new Date('2026-03-08T09:30:00Z'), 'America/Los_Angeles'), '2026-03-08')
  // 切换后次日(PDT, UTC-7):当地 00:00 == UTC 07:00。若误用固定 -8 偏移会
  // 算成本地 2026-03-07 23:00,错报前一天。
  assert.equal(dayIn(new Date('2026-03-09T07:00:00Z'), 'America/Los_Angeles'), '2026-03-09')
})

test('空看板不抛异常，competitors 为空数组', () => {
  const ctx = buildAskContext(board([]), new Date('2026-08-19T15:30:00Z'), 'zh')
  assert.deepEqual(ctx.competitors, [])
  assert.equal(ctx.meta.coverage.competitors, 0)
  assert.equal(ctx.meta.coverage.roots, 0)
})

function point(captured_on: string, followers: number | null) {
  return { captured_on, followers, likes: null, videos: null }
}

test('followers: 两个及以上快照给出 delta 与 spanDays，confidence 为 ok', () => {
  const ctx = buildAskContext(
    board([comp({
      handle: 'solulune',
      history: [point('2026-08-10', 241000), point('2026-08-17', 246200)],
    })]),
    new Date('2026-08-20T01:00:00Z'),
    'zh',
  )
  const f = ctx.competitors[0].followers
  assert.equal(f.latest, 246200)
  assert.equal(f.on, '2026-08-17')
  assert.equal(f.prev, 241000)
  assert.equal(f.prevOn, '2026-08-10')
  assert.equal(f.delta, 5200)
  assert.equal(f.spanDays, 7)
  assert.equal(f.confidence, 'ok')
})

test('followers: 只有一个快照时 delta 为 null 且 confidence 为 insufficient', () => {
  const ctx = buildAskContext(
    board([comp({ history: [point('2026-08-17', 246200)] })]),
    new Date('2026-08-20T01:00:00Z'),
    'zh',
  )
  const f = ctx.competitors[0].followers
  assert.equal(f.latest, 246200)
  assert.equal(f.prev, null)
  assert.equal(f.prevOn, null)
  assert.equal(f.delta, null)
  assert.equal(f.spanDays, null)
  assert.equal(f.confidence, 'insufficient')
})

test('followers: followers 为 null 的快照不参与计算', () => {
  const ctx = buildAskContext(
    board([comp({
      history: [point('2026-08-10', 241000), point('2026-08-17', null)],
    })]),
    new Date('2026-08-20T01:00:00Z'),
    'zh',
  )
  const f = ctx.competitors[0].followers
  assert.equal(f.latest, 241000)
  assert.equal(f.on, '2026-08-10')
  assert.equal(f.confidence, 'insufficient')
})

test('followers: 完全没有快照时全为 null', () => {
  const ctx = buildAskContext(board([comp({})]), new Date('2026-08-20T01:00:00Z'), 'zh')
  const f = ctx.competitors[0].followers
  assert.deepEqual(f, {
    latest: null, on: null, prev: null, prevOn: null,
    delta: null, spanDays: null, confidence: 'insufficient',
  })
})

test('followers: 跨度超过 FOLLOWERS_MAX_SPAN_DAYS(21 天/三个采集周期)时 confidence 降级,但仍保留 delta 与 prev', () => {
  // 309 天跨度：真实生产库里的一个反例——两条快照隔了近一年，delta 依然会算出来，
  // 但那读起来像"最近涨了 6 万"，实际是近一年的累计,必须挡掉才能进比较结论。
  const ctx = buildAskContext(
    board([comp({ history: [point('2025-10-15', 200000), point('2026-08-20', 260000)] })]),
    new Date('2026-08-20T01:00:00Z'),
    'zh',
  )
  const f = ctx.competitors[0].followers
  assert.equal(f.spanDays, 309)
  assert.equal(f.confidence, 'insufficient')
  assert.equal(f.delta, 60000)
  assert.equal(f.prev, 200000)
})

test('followers: 跨度边界——正好 21 天仍是 ok，22 天降级为 insufficient（与 STALE_DAYS「正好等于不算」同一约定）', () => {
  const now = new Date('2026-08-20T01:00:00Z')

  const exactly21 = buildAskContext(
    board([comp({ history: [point('2026-07-30', 200000), point('2026-08-20', 210000)] })]), now, 'zh',
  )
  const f21 = exactly21.competitors[0].followers
  assert.equal(f21.spanDays, 21)
  assert.equal(f21.confidence, 'ok')

  const at22 = buildAskContext(
    board([comp({ history: [point('2026-07-29', 200000), point('2026-08-20', 210000)] })]), now, 'zh',
  )
  const f22 = at22.competitors[0].followers
  assert.equal(f22.spanDays, 22)
  assert.equal(f22.confidence, 'insufficient')
})

test('followers: delta 为 0 时必须是数字 0,不能读成 null(持平也是数据)', () => {
  const ctx = buildAskContext(
    board([comp({ history: [point('2026-08-10', 240000), point('2026-08-17', 240000)] })]),
    new Date('2026-08-20T01:00:00Z'),
    'zh',
  )
  const f = ctx.competitors[0].followers
  assert.equal(f.delta, 0)
  assert.notEqual(f.delta, null)
  assert.equal(f.confidence, 'ok')
})

test('顺序无关: history 与 shots 倒序输入,followers/capturedDates/lastOn 结果不变', () => {
  const now = new Date('2026-08-20T01:00:00Z')
  const history = [point('2026-08-10', 241000), point('2026-08-17', 246200)]
  const shots = [
    shot({ id: 'a', shot_on: '2026-08-19' }),
    shot({ id: 'b', shot_on: '2026-08-17' }),
  ]

  const forward = buildAskContext(board([comp({ history, shots })]), now, 'zh')
  const reversed = buildAskContext(
    board([comp({ history: [...history].reverse(), shots: [...shots].reverse() })]),
    now, 'zh',
  )

  assert.deepEqual(reversed.competitors[0].followers, forward.competitors[0].followers)
  assert.deepEqual(reversed.competitors[0].shots.capturedDates, forward.competitors[0].shots.capturedDates)
  assert.equal(reversed.competitors[0].shots.lastOn, forward.competitors[0].shots.lastOn)
})

test('followersOf: 直接单测，不必经过 buildAskContext/comp()/board() 造出整棵档案树', () => {
  const f = followersOf([point('2026-08-10', 241000), point('2026-08-17', 246200)])
  assert.equal(f.latest, 246200)
  assert.equal(f.on, '2026-08-17')
  assert.equal(f.delta, 5200)
  assert.equal(f.spanDays, 7)
  assert.equal(f.confidence, 'ok')
})

function shot(over: Partial<CompetitorShot> = {}): CompetitorShot {
  return {
    id: over.id ?? 'shot-1',
    competitor_id: 'id-1',
    image_url: 'https://example.test/a.jpg',
    shot_on: over.shot_on ?? null,
    tag: null,
    caption: '',
    sort_order: over.sort_order ?? 0,
    created_at: '2026-08-19T13:00:00Z',
    viewer_count: over.viewer_count ?? null,
    stream_started_at: over.stream_started_at ?? null,
    captured_at: over.captured_at ?? null,
    quality_tier: null,
    quality_auto: null,
  }
}

test('liveHabit: 三场同档达到门槛，confidence 为 ok', () => {
  // 三场都在 UTC 12:2x → 数据包一律 UTC，档位显示 12:2x。
  const ctx = buildAskContext(
    board([comp({
      shots: [
        shot({ id: 's1', stream_started_at: '2026-08-19T12:28:00Z' }),
        shot({ id: 's2', stream_started_at: '2026-08-18T12:30:00Z' }),
        shot({ id: 's3', stream_started_at: '2026-08-17T12:26:00Z' }),
      ],
    })]),
    new Date('2026-08-20T01:00:00Z'),
    'zh',
  )
  const h = ctx.competitors[0].liveHabit
  assert.equal(h.confidence, 'ok')
  assert.equal(h.slots.length, 1)
  assert.equal(h.slots[0].at, '12:28')
  assert.equal(h.slots[0].sessions, 3)
  assert.equal(h.sessionsInWindow, 3)
  assert.equal(h.sessionsAllTime, 3)
  assert.equal(h.latestStartedAtUtc, '2026-08-19 12:28')
})

/** 导入的开播记录（LIVE History），只覆盖测试关心的字段。 */
function importedSession(started_at: string, ended_at: string, competitor_id = 'id-1') {
  return {
    id: `${competitor_id}|${started_at}`, competitor_id, started_at, ended_at, title: '', likes: null,
    source: 'tiktok_history' as const, created_at: started_at, updated_at: started_at,
  }
}

test('liveHabit: 只有导入的开播记录（没有截图）也能成档——场次来源是导入与截图合并后的', () => {
  // 之前 liveHabit 只吃截图的 stream_started_at：一个号导入了 3 场开播记录、却一张截图都没有，
  // 模型会读到「0 场、证据不足」。现在合并两个来源，这三场都算。
  // 三场都在 03:0x UTC，档位显示 03:0x（UTC）。
  const session = importedSession
  const ctx = buildAskContext(
    board([comp({
      shots: [],
      liveSessionPack: packLiveSessions([
        session('2026-08-19T03:04:00Z', '2026-08-19T05:00:00Z'),
        session('2026-08-18T03:06:00Z', '2026-08-18T05:00:00Z'),
        session('2026-08-17T03:02:00Z', '2026-08-17T05:00:00Z'),
      ]),
    })]),
    new Date('2026-08-20T01:00:00Z'),
    'ja',
  )
  const h = ctx.competitors[0].liveHabit
  assert.equal(h.sessionsInWindow, 3)
  assert.equal(h.slots[0].sessions, 3)
  assert.equal(h.slots[0].at, '03:04')
  assert.equal(h.confidence, 'ok')
  // 数据包里两处说的是同一件事：账号层 sessionsAllTime 与全局 coverage 必须同口径，
  // 不能出现「这个号播过 3 场、覆盖面却说 0 场有开播时刻」的自相矛盾。
  assert.equal(h.sessionsAllTime, 3)
  assert.equal(ctx.meta.coverage.sessionsWithStartTime, 3)
})

test('coverage: 导入的场次与同一场的截图只算一场（截图开播时刻落在导入场次的起止之内）', () => {
  const ctx = buildAskContext(
    board([comp({
      liveSessionPack: packLiveSessions([importedSession('2026-08-19T03:04:00Z', '2026-08-19T05:00:00Z')]),
      // 直播间自报的开播时刻比导入的整分钟晚 30 秒，落在导入场次区间内 → 同一场。
      shots: [shot({ id: 's1', stream_started_at: '2026-08-19T03:04:30Z', captured_at: '2026-08-19T04:00:00Z' })],
    })]),
    new Date('2026-08-20T01:00:00Z'),
    'zh',
  )
  assert.equal(ctx.meta.coverage.sessionsWithStartTime, 1)
  assert.equal(ctx.competitors[0].liveHabit.sessionsAllTime, 1)
})

test('coverage: 两个竞品的导入场次恰好同一时刻开播，按 (竞品,时刻) 计 2 场，不会塌成 1', () => {
  const ctx = buildAskContext(
    board([
      comp({ id: 'id-1', handle: 'alpha', liveSessionPack: packLiveSessions([importedSession('2026-08-19T03:00:00Z', '2026-08-19T05:00:00Z', 'id-1')]) }),
      comp({ id: 'id-2', handle: 'beta', liveSessionPack: packLiveSessions([importedSession('2026-08-19T03:00:00Z', '2026-08-19T05:00:00Z', 'id-2')]) }),
    ]),
    new Date('2026-08-20T01:00:00Z'),
    'zh',
  )
  assert.equal(ctx.meta.coverage.sessionsWithStartTime, 2)
})

test('coverage: 与逐号 sessionsAllTime 之和恒等（导入与截图混合，未来时刻两边都不算）', () => {
  const ctx = buildAskContext(
    board([
      comp({
        id: 'id-1', handle: 'alpha',
        liveSessionPack: packLiveSessions([
          importedSession('2026-08-19T03:00:00Z', '2026-08-19T05:00:00Z', 'id-1'),
          importedSession('2026-08-25T03:00:00Z', '2026-08-25T05:00:00Z', 'id-1'), // 晚于 now（脏数据）
        ]),
        // 第一张落在导入场次里（同一场）；第二张是另一场；第三张在未来。
        shots: [
          shot({ id: 'a1', stream_started_at: '2026-08-19T03:02:00Z', captured_at: '2026-08-19T04:00:00Z' }),
          shot({ id: 'a2', stream_started_at: '2026-08-17T12:00:00Z', captured_at: '2026-08-17T13:00:00Z' }),
          shot({ id: 'a3', stream_started_at: '2026-08-30T12:00:00Z', captured_at: '2026-08-30T13:00:00Z' }),
        ],
      }),
      comp({ id: 'id-2', handle: 'beta', shots: [shot({ id: 'b1', stream_started_at: '2026-08-18T12:00:00Z' })] }),
    ]),
    new Date('2026-08-20T01:00:00Z'),
    'zh',
  )
  const perAccount = ctx.competitors.map((x) => x.liveHabit.sessionsAllTime)
  assert.deepEqual(perAccount, [2, 1])
  assert.equal(ctx.meta.coverage.sessionsWithStartTime, 3)
})

test('liveHabit: 同一场的多张截图只算一次场次', () => {
  const ctx = buildAskContext(
    board([comp({
      shots: [
        shot({ id: 's1', stream_started_at: '2026-08-19T12:28:00Z' }),
        shot({ id: 's2', stream_started_at: '2026-08-19T12:28:00Z' }),
      ],
    })]),
    new Date('2026-08-20T01:00:00Z'),
    'zh',
  )
  assert.equal(ctx.competitors[0].liveHabit.sessionsInWindow, 1)
})

test('liveHabit: 不足三场时 slots 为空且 confidence 为 insufficient，但保留最近一场', () => {
  const ctx = buildAskContext(
    board([comp({ shots: [shot({ stream_started_at: '2026-08-19T12:28:00Z' })] })]),
    new Date('2026-08-20T01:00:00Z'),
    'zh',
  )
  const h = ctx.competitors[0].liveHabit
  assert.equal(h.confidence, 'insufficient')
  assert.deepEqual(h.slots, [])
  assert.equal(h.latestStartedAtUtc, '2026-08-19 12:28')
})

test('liveHabit: 钟点一律 UTC，不随设备时区变', () => {
  const shots = [
    shot({ id: 's1', stream_started_at: '2026-08-19T12:28:00Z' }),
    shot({ id: 's2', stream_started_at: '2026-08-18T12:30:00Z' }),
    shot({ id: 's3', stream_started_at: '2026-08-17T12:26:00Z' }),
  ]
  const now = new Date('2026-08-20T01:00:00Z')
  const sh = buildAskContext(board([comp({ shots })]), now, 'Asia/Shanghai')
  const la = buildAskContext(board([comp({ shots })]), now, 'America/Los_Angeles')
  assert.equal(sh.competitors[0].liveHabit.slots[0].at, '12:28')
  assert.equal(la.competitors[0].liveHabit.slots[0].at, '12:28')
})

test('liveHabit: 窗口只挡"规律"不挡"事实"——场次太旧时 slots/sessionsInWindow 归零，但 latestStartedAtUtc 仍如实报告', () => {
  // 三场都在 2026-02，now 是 2026-08-20：早就过了 RULER_WINDOW_DAYS，
  // 场次数够但太旧，不能说这就是「现在」的作息——这一半是推论，该被窗口挡住。
  // 但"上一次开播是什么时候"是硬事实，不该被同一道窗口连带删掉：
  // 那会让 liveHabit 说"没有记录"，同时 coverage.sessionsWithStartTime 说"有三场"，
  // 同一份数据包自相矛盾。
  const ctx = buildAskContext(
    board([comp({
      shots: [
        shot({ id: 's1', stream_started_at: '2026-02-19T12:28:00Z' }),
        shot({ id: 's2', stream_started_at: '2026-02-18T12:30:00Z' }),
        shot({ id: 's3', stream_started_at: '2026-02-17T12:26:00Z' }),
      ],
    })]),
    new Date('2026-08-20T01:00:00Z'),
    'zh',
  )
  const h = ctx.competitors[0].liveHabit
  assert.equal(h.confidence, 'insufficient')
  assert.deepEqual(h.slots, [])
  assert.equal(h.sessionsInWindow, 0)
  assert.equal(h.sessionsAllTime, 3)
  assert.equal(h.latestStartedAtUtc, '2026-02-19 12:28')
})

test('liveHabit: 未来时刻的开播记录（脏数据）被排除，不会成为 latestStartedAtUtc', () => {
  const ctx = buildAskContext(
    board([comp({
      shots: [
        shot({ id: 'future', stream_started_at: '2026-08-25T12:00:00Z' }), // now 之后
        shot({ id: 's1', stream_started_at: '2026-08-19T12:28:00Z' }),
      ],
    })]),
    new Date('2026-08-20T01:00:00Z'),
    'zh',
  )
  assert.equal(ctx.competitors[0].liveHabit.latestStartedAtUtc, '2026-08-19 12:28')
})

test('liveHabit: recentSessionsUtc 只取窗口内的场次，窗口外的旧场次不会混进来', () => {
  const ctx = buildAskContext(
    board([comp({
      shots: [
        shot({ id: 'old', stream_started_at: '2026-02-01T12:00:00Z' }), // 远在窗口外
        shot({ id: 'recent', stream_started_at: '2026-08-19T12:00:00Z' }),
      ],
    })]),
    new Date('2026-08-20T01:00:00Z'), 'zh',
  )
  assert.deepEqual(ctx.competitors[0].liveHabit.recentSessionsUtc, ['2026-08-19 12:00'])
})

test('liveHabit: windowDays 与 regionRuler 的 RULER_WINDOW_DAYS 是同一个值(导入复用,不是抄一份字面量)', () => {
  const ctx = buildAskContext(board([comp({})]), new Date('2026-08-20T01:00:00Z'), 'zh')
  assert.equal(ctx.competitors[0].liveHabit.windowDays, RULER_WINDOW_DAYS)
})

test('liveHabit: 窗口边界——恰好落在 cutoff 那一刻的场次仍算窗口内(>=，不是 >)', () => {
  const now = new Date('2026-08-20T01:00:00Z')
  // RULER_WINDOW_DAYS=14 天，cutoff = now - 14 天 = 2026-08-06T01:00:00Z，精确落在边界上。
  const atCutoff = '2026-08-06T01:00:00Z'
  const ctx = buildAskContext(
    board([comp({ shots: [shot({ stream_started_at: atCutoff })] })]),
    now, 'zh',
  )
  assert.deepEqual(ctx.competitors[0].liveHabit.recentSessionsUtc, ['2026-08-06 01:00'])
})

test('liveHabit.latestStartedAtUtc: 原样给 UTC 时刻，设备在东京也不换算成次日', () => {
  // UTC 15:30 == 东京次日 00:30；数据包给 UTC，换算交给 meta.deviceDays 的区间比对。
  const ctx = buildAskContext(
    board([comp({ shots: [shot({ stream_started_at: '2026-08-19T15:30:00Z' })] })]),
    new Date('2026-08-21T00:00:00Z'), 'Asia/Tokyo',
  )
  assert.equal(ctx.competitors[0].liveHabit.latestStartedAtUtc, '2026-08-19 15:30')
})

test('liveHabit.latestStartedAtUtc: 跨年记录带正确的年份，不会被读成今年', () => {
  const ctx = buildAskContext(
    board([comp({ shots: [shot({ stream_started_at: '2025-11-03T12:00:00Z' })] })]),
    new Date('2026-08-20T01:00:00Z'), 'zh',
  )
  assert.equal(ctx.competitors[0].liveHabit.latestStartedAtUtc, '2025-11-03 12:00')
})

test('liveHabit.recentSessionsUtc: 保持按时刻降序（新的在前）', () => {
  const ctx = buildAskContext(
    board([comp({
      shots: [
        shot({ id: 's1', stream_started_at: '2026-08-17T12:00:00Z' }),
        shot({ id: 's2', stream_started_at: '2026-08-19T12:00:00Z' }),
        shot({ id: 's3', stream_started_at: '2026-08-18T12:00:00Z' }),
      ],
    })]),
    new Date('2026-08-20T01:00:00Z'), 'zh',
  )
  assert.deepEqual(ctx.competitors[0].liveHabit.recentSessionsUtc, [
    '2026-08-19 12:00', '2026-08-18 12:00', '2026-08-17 12:00',
  ])
})

test('liveHabit: sessionsAllTime 不设窗口，sessionsInWindow 只数窗口内，未来时刻两边都不算', () => {
  const ctx = buildAskContext(
    board([comp({
      shots: [
        shot({ id: 'old', stream_started_at: '2026-02-01T12:00:00Z' }), // 窗口外
        shot({ id: 'recent', stream_started_at: '2026-08-19T12:00:00Z' }), // 窗口内
        shot({ id: 'future', stream_started_at: '2026-08-25T12:00:00Z' }), // 未来,两边都不算
      ],
    })]),
    new Date('2026-08-20T01:00:00Z'), 'zh',
  )
  const h = ctx.competitors[0].liveHabit
  assert.equal(h.sessionsAllTime, 2)
  assert.equal(h.sessionsInWindow, 1)
})

test('shots: capturedDates 去重降序，不截断，null 日期不进列表', () => {
  const ctx = buildAskContext(
    board([comp({
      shots: [
        shot({ id: 'a', shot_on: '2026-08-19' }),
        shot({ id: 'b', shot_on: '2026-08-19' }),
        shot({ id: 'c', shot_on: '2026-08-17' }),
        shot({ id: 'd', shot_on: null }),
      ],
    })]),
    new Date('2026-08-20T01:00:00Z'),
    'zh',
  )
  const s = ctx.competitors[0].shots
  assert.equal(s.total, 4)
  assert.deepEqual(s.capturedDates, ['2026-08-19', '2026-08-17'])
  assert.equal(s.lastOn, '2026-08-19')
})

test('shots: peakViewersAllTime 取最大值，全 null 时为 null', () => {
  const withViewers = buildAskContext(
    board([comp({
      shots: [shot({ id: 'a', viewer_count: 312 }), shot({ id: 'b', viewer_count: 934 })],
    })]),
    new Date('2026-08-20T01:00:00Z'), 'zh',
  )
  assert.equal(withViewers.competitors[0].shots.peakViewersAllTime, 934)

  const none = buildAskContext(
    board([comp({ shots: [shot({ id: 'a' })] })]),
    new Date('2026-08-20T01:00:00Z'), 'zh',
  )
  assert.equal(none.competitors[0].shots.peakViewersAllTime, null)
})

test('shots: lastShotUptimeMinutes 只认 captured_at 的最大值，与数组顺序无关', () => {
  // 同一场（都是 11:30 开播），两张截图的采集时刻不同：40 分钟那张与 200 分钟那张。
  // shot_on 精度只到天，同一天多张截图在库里的相对顺序不保证
  // （两条写入路径的 sort_order 都硬编码 0，见 record-live-shot.mjs / service.ts）。
  const early = shot({ id: 'a', shot_on: '2026-08-19', stream_started_at: '2026-08-19T11:30:00Z', captured_at: '2026-08-19T12:10:00Z' })
  const late = shot({ id: 'b', shot_on: '2026-08-19', stream_started_at: '2026-08-19T11:30:00Z', captured_at: '2026-08-19T14:50:00Z' })

  const orderA = buildAskContext(board([comp({ shots: [early, late] })]), new Date('2026-08-20T01:00:00Z'), 'zh')
  const orderB = buildAskContext(board([comp({ shots: [late, early] })]), new Date('2026-08-20T01:00:00Z'), 'zh')

  assert.equal(orderA.competitors[0].shots.lastShotUptimeMinutes, 200)
  assert.equal(orderB.competitors[0].shots.lastShotUptimeMinutes, 200)
})

test('shots: 采集时刻最新但未标日期的截图仍参与 lastShotUptimeMinutes 判定', () => {
  const dated = shot({ id: 'a', shot_on: '2026-08-19', stream_started_at: '2026-08-19T11:30:00Z', captured_at: '2026-08-19T12:10:00Z' })
  const undatedNewest = shot({ id: 'b', shot_on: null, stream_started_at: '2026-08-19T11:30:00Z', captured_at: '2026-08-19T15:00:00Z' })

  const ctx = buildAskContext(board([comp({ shots: [dated, undatedNewest] })]), new Date('2026-08-20T01:00:00Z'), 'zh')
  assert.equal(ctx.competitors[0].shots.lastShotUptimeMinutes, 210)
})

test('shots: lastShotUptimeAtUtc 标注 lastShotUptimeMinutes 所属的采集时刻,不能默认等于 lastOn', () => {
  // 最新一张(08-19)没有开播时刻算不出时长；上一张(08-12)才算得出 180 分钟。
  // 数据包里若只有 lastShotUptimeMinutes 没有归属时刻,模型会默认把这个数字
  // 配到 lastOn(08-19)头上,读成"8/19 已经播了 3 小时"——实际差了 7 天。
  const newestNoStart = shot({ id: 'a', shot_on: '2026-08-19', stream_started_at: null, captured_at: '2026-08-19T13:00:00Z' })
  const olderWithStart = shot({ id: 'b', shot_on: '2026-08-12', stream_started_at: '2026-08-12T11:00:00Z', captured_at: '2026-08-12T14:00:00Z' })

  const ctx = buildAskContext(board([comp({ shots: [newestNoStart, olderWithStart] })]), new Date('2026-08-20T01:00:00Z'), 'zh')
  const s = ctx.competitors[0].shots
  assert.equal(s.lastOn, '2026-08-19')
  assert.equal(s.lastShotUptimeMinutes, 180)
  assert.equal(s.lastShotUptimeAtUtc, '2026-08-12 14:00')
})

test('shots.lastShotUptimeAtUtc: 原样给 UTC 时刻，设备在东京也不换算成次日', () => {
  const s = shot({ id: 'a', shot_on: '2026-08-20', stream_started_at: '2026-08-19T12:00:00Z', captured_at: '2026-08-19T16:00:00Z' })
  const ctx = buildAskContext(board([comp({ shots: [s] })]), new Date('2026-08-20T02:00:00Z'), 'Asia/Tokyo')
  assert.equal(ctx.competitors[0].shots.lastShotUptimeAtUtc, '2026-08-19 16:00')
})

test('shots: 没有任何截图时形状完整且不抛异常', () => {
  const ctx = buildAskContext(board([comp({})]), new Date('2026-08-20T01:00:00Z'), 'zh')
  assert.deepEqual(ctx.competitors[0].shots, {
    total: 0, capturedDates: [], lastOn: null, liveSeenDates: [], liveSeenAtUtc: [],
    peakViewersAllTime: null, lastShotUptimeMinutes: null, lastShotUptimeAtUtc: null,
  })
})

test('shotsOf: 直接单测，不必经过 buildAskContext/comp()/board() 造出整棵档案树', () => {
  const s = shotsOf([
    shot({ id: 'a', shot_on: '2026-08-19', viewer_count: 300 }),
    shot({ id: 'b', shot_on: '2026-08-17', viewer_count: 900 }),
  ])
  assert.deepEqual(s.capturedDates, ['2026-08-19', '2026-08-17'])
  assert.equal(s.lastOn, '2026-08-19')
  assert.equal(s.peakViewersAllTime, 900)
})

test('shots.liveSeenDates: 只收带在线人数或开播时刻的截图（直播中才采得到），人工无数字的图不算', () => {
  const s = shotsOf([
    shot({ id: 'a', shot_on: '2026-12-04', viewer_count: 52, stream_started_at: null, captured_at: '2026-12-04T10:30:00Z' }),
    shot({ id: 'b', shot_on: '2026-12-03', viewer_count: null, stream_started_at: null, captured_at: null }),
    shot({ id: 'c', shot_on: '2026-11-30', viewer_count: null, stream_started_at: '2026-11-30T10:51:00Z', captured_at: '2026-11-30T11:00:00Z' }),
  ])
  assert.deepEqual(s.capturedDates, ['2026-12-04', '2026-12-03', '2026-11-30'])
  assert.deepEqual(s.liveSeenDates, ['2026-12-04', '2026-11-30'])
  assert.deepEqual(s.liveSeenAtUtc, ['2026-12-04 10:30', '2026-11-30 11:00'])
})

test('shots 日期按 captured_at 的 UTC 日：东京已跨日的 shot_on 不再让日期多一天', () => {
  // 真实案例（@kittybell.jp）：captured_at 2026-11-30T15:13Z，shot_on 按东京记成 12-01。
  const s = shotsOf([
    shot({ id: 'a', shot_on: '2026-12-01', viewer_count: 54, captured_at: '2026-11-30T15:13:41Z' }),
  ])
  assert.deepEqual(s.capturedDates, ['2026-11-30'])
  assert.deepEqual(s.liveSeenDates, ['2026-11-30'])
  assert.deepEqual(s.liveSeenAtUtc, ['2026-11-30 15:13'])
})

test('shots.liveSeenAtUtc：同一分钟去重、降序、最多 LIVE_SEEN_AT_LIMIT 条', () => {
  const many = Array.from({ length: LIVE_SEEN_AT_LIMIT + 5 }, (_, i) =>
    shot({ id: `s${i}`, viewer_count: 10, captured_at: new Date(Date.UTC(2026, 10, 1 + i, 10)).toISOString() }))
  const dup = shot({ id: 'dup', viewer_count: 10, captured_at: '2026-11-25T10:00:30Z' })
  const s = shotsOf([...many, dup])
  assert.equal(s.liveSeenAtUtc.length, LIVE_SEEN_AT_LIMIT)
  assert.equal(s.liveSeenAtUtc[0], '2026-11-25 10:00')
  assert.equal(new Set(s.liveSeenAtUtc).size, s.liveSeenAtUtc.length)
})

test('身份字段：显示名三级回退 快照名 → 竞品名 → handle', () => {
  const now = new Date('2026-08-20T01:00:00Z')
  const bare = buildAskContext(board([comp({ handle: 'alpha' })]), now, 'zh')
  assert.equal(bare.competitors[0].name, 'alpha')

  const named = buildAskContext(
    board([comp({ handle: 'alpha', display_name: 'Alpha 团' })]), now, 'zh',
  )
  assert.equal(named.competitors[0].name, 'Alpha 团')
})

test('health: 超过 7 天未采集算陈旧，正好 7 天不算', () => {
  const now = new Date('2026-08-20T01:00:00Z') // 东京 2026-08-20
  const fresh = buildAskContext(
    board([comp({ history: [point('2026-08-13', 100)] })]), now, 'zh',
  )
  assert.equal(fresh.competitors[0].health.metricsAgeDays, 7)
  assert.equal(fresh.competitors[0].health.stale, false)

  const stale = buildAskContext(
    board([comp({ history: [point('2026-08-12', 100)] })]), now, 'zh',
  )
  assert.equal(stale.competitors[0].health.metricsAgeDays, 8)
  assert.equal(stale.competitors[0].health.stale, true)
})

test('health: 从未采集过指标时 age 为 null 且算陈旧', () => {
  const ctx = buildAskContext(board([comp({})]), new Date('2026-08-20T01:00:00Z'), 'zh')
  assert.deepEqual(ctx.competitors[0].health, { metricsAgeDays: null, stale: true })
})

test('health: 最新快照 followers 为 null 时仍以 latest.captured_on 算新鲜度，不退回上一条有粉丝数的记录', () => {
  // parseCount 解析失败会写出 followers:null 的行（record-profile-snapshot.mjs）——
  // 这一行仍然是"采集过"，新鲜度要认它，不能因为它没有粉丝数就当没采集过、
  // 退回去用上一条有数字的旧记录（那正是看板徽标与这里曾经的分歧所在）。
  const ctx = buildAskContext(
    board([comp({ history: [point('2026-08-05', 240000), point('2026-08-19', null)] })]),
    new Date('2026-08-20T01:00:00Z'),
    'zh',
  )
  assert.equal(ctx.competitors[0].health.metricsAgeDays, 1)
  assert.equal(ctx.competitors[0].health.stale, false)
  // followers 块是另一套口径，仍然指向最后一条有粉丝数的记录——两者刻意不同步。
  assert.equal(ctx.competitors[0].followers.on, '2026-08-05')
})

test('regionMismatch: 主页语言能推出地区且与人工地区冲突时为 true', () => {
  // 生产事故原型：_k.queens 在库里被填成 JP，主页语言其实是 ko。
  const ctx = buildAskContext(
    board([comp({
      region: 'JP',
      history: [point('2026-08-17', 50000)],
      latest: snap({ captured_on: '2026-08-17', followers: 50000, language: 'ko' }),
    })]),
    new Date('2026-08-20T01:00:00Z'), 'zh',
  )
  const c = ctx.competitors[0]
  assert.equal(c.observedLanguage, 'ko')
  assert.equal(c.regionMismatch, true)
})

test('regionMismatch: 语言与地区一致、或语言推不出地区、或从未观测到语言时都为 false', () => {
  const now = new Date('2026-08-20T01:00:00Z')

  const consistent = buildAskContext(
    board([comp({
      region: 'JP',
      history: [point('2026-08-17', 50000)],
      latest: snap({ captured_on: '2026-08-17', followers: 50000, language: 'ja' }),
    })]),
    now, 'zh',
  )
  assert.equal(consistent.competitors[0].regionMismatch, false)

  const crossRegionLanguage = buildAskContext(
    board([comp({
      region: 'JP',
      history: [point('2026-08-17', 50000)],
      latest: snap({ captured_on: '2026-08-17', followers: 50000, language: 'en' }),
    })]),
    now, 'zh',
  )
  assert.equal(crossRegionLanguage.competitors[0].regionMismatch, false)

  const noObservation = buildAskContext(
    board([comp({ region: 'JP', history: [point('2026-08-17', 50000)] })]),
    now, 'zh',
  )
  assert.equal(noObservation.competitors[0].regionMismatch, false)
  assert.equal(noObservation.competitors[0].observedLanguage, null)
})

test('父子：子主播独立成条目并带 parentHandle，isChild 为 true', () => {
  const child = comp({ id: 'c-1', handle: 'kid', parent_id: 'id-1' })
  const ctx = buildAskContext(
    board([comp({ handle: 'alpha', related: [child] })]),
    new Date('2026-08-20T01:00:00Z'), 'zh',
  )
  assert.equal(ctx.competitors.length, 2)
  assert.equal(ctx.competitors[0].handle, 'alpha')
  assert.equal(ctx.competitors[0].isChild, false)
  assert.equal(ctx.competitors[0].parentHandle, null)
  assert.equal(ctx.competitors[1].handle, 'kid')
  assert.equal(ctx.competitors[1].isChild, true)
  assert.equal(ctx.competitors[1].parentHandle, 'alpha')
})

test('coverage: 主竞品与子主播都计入 competitors，roots 只数顶层', () => {
  const child = comp({
    id: 'c-1', handle: 'kid', parent_id: 'id-1',
    shots: [shot({ id: 'k1', shot_on: '2026-08-18', stream_started_at: '2026-08-18T12:00:00Z' })],
  })
  const ctx = buildAskContext(
    board([comp({
      handle: 'alpha',
      history: [point('2026-08-17', 1000)],
      shots: [shot({ id: 'a1', shot_on: '2026-08-19', stream_started_at: '2026-08-19T12:00:00Z' })],
      related: [child],
    })]),
    new Date('2026-08-20T01:00:00Z'), 'zh',
  )
  assert.deepEqual(ctx.meta.coverage, {
    competitors: 2, roots: 1, withMetrics: 1,
    metricsDays: 1, shotDays: 2, sessionsWithStartTime: 2,
  })
})

test('coverage: 两个不同竞品共享同一开播时刻时按 (竞品,时刻) 计数,不会被去重成 1', () => {
  const ctx = buildAskContext(
    board([
      comp({ id: 'id-1', handle: 'alpha', shots: [shot({ id: 'a1', stream_started_at: '2026-08-19T12:00:00Z' })] }),
      comp({ id: 'id-2', handle: 'beta', shots: [shot({ id: 'b1', stream_started_at: '2026-08-19T12:00:00Z' })] }),
    ]),
    new Date('2026-08-20T01:00:00Z'), 'zh',
  )
  assert.equal(ctx.meta.coverage.sessionsWithStartTime, 2)
})
