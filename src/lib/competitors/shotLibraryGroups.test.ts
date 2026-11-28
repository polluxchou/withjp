import { test } from 'node:test'
import assert from 'node:assert/strict'
import { firstNewShotId, lightboxDateKey, mergePage, shotsForLightbox, type ShotGroup } from './shotLibraryGroups.ts'
import { coverOf, groupShotsByDate, UNDATED_KEY } from './shotGrid.ts'
import type { SearchShot, ShotSearchPage } from './shotSearchService.ts'
import type { ShotSessionInfo } from './shotSessions.ts'
import type { QualityTier } from './quality.ts'

const A = 'comp-a'
const B = 'comp-b'

const shot = (
  id: string,
  sessionKey: string,
  extra: Partial<SearchShot> = {},
): SearchShot => ({
  id,
  competitor_id: A,
  image_url: `https://img/${id}.png`,
  shot_on: '2026-11-20',
  tag: null,
  caption: '',
  sort_order: 0,
  created_at: '2026-11-20T10:00:00Z',
  viewer_count: null,
  stream_started_at: null,
  captured_at: null,
  quality_tier: null,
  quality_auto: null,
  session_key: sessionKey,
  ...extra,
})

const dated = (cid: string, startedAt: string, extra: Partial<ShotSessionInfo> = {}): ShotSessionInfo => ({
  key: `${cid}|${startedAt}`,
  competitorId: cid,
  startedAt,
  endedAt: null,
  approxEnd: true,
  likes: null,
  title: '',
  ...extra,
})

const undated = (cid: string, shotOn: string | null): ShotSessionInfo => ({
  key: `${cid}|undated|${shotOn ?? 'none'}`,
  competitorId: cid,
  startedAt: null,
  endedAt: null,
  approxEnd: false,
  likes: null,
  title: '',
})

const page = (shots: SearchShot[], infos: ShotSessionInfo[], nextCursor: string | null = null): ShotSearchPage => ({
  shots,
  sessions: Object.fromEntries(infos.map((i) => [i.key, i])),
  nextCursor,
})

const S1 = dated(A, '2026-11-20T09:00:00.000Z', { endedAt: '2026-11-20T12:00:00.000Z', approxEnd: false, likes: 900 })
const S2 = dated(A, '2026-11-19T09:00:00.000Z')

test('两页里同一场的图并进同一个分组，分组数不变', () => {
  const p1 = page([shot('a1', S1.key), shot('a2', S1.key)], [S1], 'c1')
  const p2 = page([shot('a3', S1.key), shot('b1', S2.key, { shot_on: '2026-11-19' })], [S1, S2])
  const g1 = mergePage([], p1)
  assert.equal(g1.length, 1)
  const g2 = mergePage(g1, p2)
  assert.equal(g2.length, 2)
  assert.equal(g2[0].key, S1.key)
  assert.deepEqual(g2[0].shots.map((s) => s.id), ['a1', 'a2', 'a3'])
  assert.deepEqual(g2[0].info, S1)
  assert.equal(g2[0].startedAt, S1.startedAt)
  assert.equal(g2[0].competitorId, A)
  assert.deepEqual(g2[1].shots.map((s) => s.id), ['b1'])
})

test('同一 id 重复出现只保留一张', () => {
  const p1 = page([shot('a1', S1.key), shot('a1', S1.key)], [S1])
  const g = mergePage(mergePage([], p1), page([shot('a1', S1.key), shot('a2', S1.key)], [S1]))
  assert.deepEqual(g[0].shots.map((s) => s.id), ['a1', 'a2'])
})

test('混有 720p 与 540p 的分组按高度降序列出档位，无未知', () => {
  const tiers: QualityTier[] = ['540p', '720p', '540p']
  const g = mergePage([], page(tiers.map((t, i) => shot(`q${i}`, S1.key, { quality_tier: t })), [S1]))
  assert.deepEqual(g[0].tiers, ['720p', '540p'])
  assert.equal(g[0].hasUnknown, false)
})

test('档位自高到低：original 在前，同高度带帧率的在前（1080p60、720p60、720p……）', () => {
  const tiers: QualityTier[] = ['360p', '720p', '540p', 'original', '720p60', '1080p60']
  const g = mergePage([], page(tiers.map((t, i) => shot(`q${i}`, S1.key, { quality_tier: t })), [S1]))
  assert.deepEqual(g[0].tiers, ['original', '1080p60', '720p60', '720p', '540p', '360p'])
})

test('不在已知列表里的档位也并入分组并按序站位', () => {
  const tiers: QualityTier[] = ['720p', '480p', '1440p60']
  const g = mergePage([], page(tiers.map((t, i) => shot(`q${i}`, S1.key, { quality_tier: t })), [S1]))
  assert.deepEqual(g[0].tiers, ['1440p60', '720p', '480p'])
})

test('有 quality_tier 为 null 的图时 hasUnknown 为真；跨页后出现的档位也并入', () => {
  const g1 = mergePage([], page([shot('a1', S1.key)], [S1]))
  assert.deepEqual(g1[0].tiers, [])
  assert.equal(g1[0].hasUnknown, true)
  const g2 = mergePage(g1, page([shot('a2', S1.key, { quality_tier: '720p' })], [S1]))
  assert.deepEqual(g2[0].tiers, ['720p'])
  assert.equal(g2[0].hasUnknown, true)
})

test('未归场次键的图按 shot_on 归组', () => {
  const U20 = undated(A, '2026-11-20')
  const U19 = undated(A, '2026-11-19')
  const g = mergePage(
    [],
    page(
      [
        shot('u1', U20.key),
        shot('u2', U20.key),
        shot('u3', U19.key, { shot_on: '2026-11-19' }),
      ],
      [U20, U19],
    ),
  )
  assert.equal(g.length, 2)
  assert.deepEqual(g.map((x) => x.key), [U20.key, U19.key])
  assert.deepEqual(g[0].shots.map((s) => s.id), ['u1', 'u2'])
  assert.equal(g[0].startedAt, null)
})

test('分组按「日期、组内最新一张截图时刻」倒序，不同主播的场次交错；未归场次排在对应日期位置', () => {
  const BS = dated(B, '2026-11-20T11:00:00.000Z')
  const U19 = undated(A, '2026-11-19')
  const g = mergePage(
    [],
    page(
      [
        shot('a1', S1.key, { captured_at: '2026-11-20T10:00:00.000Z' }),
        shot('u1', U19.key, { shot_on: '2026-11-19' }),
        shot('b1', BS.key, { competitor_id: B, captured_at: '2026-11-20T11:30:00.000Z' }),
        shot('x1', S2.key, { shot_on: '2026-11-19', captured_at: '2026-11-19T10:00:00.000Z' }),
      ],
      [S1, U19, BS, S2],
    ),
  )
  // 11-20：B 最新一张 11:30 晚于 A 的 10:00；11-19：有截图时刻的组在前，没有 captured_at 的（未归场次）垫在当天最后
  assert.deepEqual(g.map((x) => x.key), [BS.key, S1.key, S2.key, U19.key])
  assert.equal(g[0].competitorId, B)
})

// 审阅发现的问题场景：接口按 captured_at 倒序分页，若组按开播时刻排，第二页带来的 B（20:00 开播）
// 会排到已渲染的 A（08:00 开播，但截图一直到 23:00）上面，插到用户滚动位置之上、永远看不到。
// 决定：按「日期、组内最新一张截图的 captured_at」倒序，这与接口的翻页顺序同向，翻页只会往后追加。
test('跨页：A（08:00 开播、截图到 23:00）先到，B（20:00–21:00）后到 → B 追加在 A 之后，已有分组相对位置不变', () => {
  const SA = dated(A, '2026-11-20T08:00:00.000Z')
  const SB = dated(B, '2026-11-20T20:00:00.000Z')
  const p1 = page(
    [
      shot('a-2300', SA.key, { captured_at: '2026-11-20T23:00:00.000Z' }),
      shot('a-2200', SA.key, { captured_at: '2026-11-20T22:00:00.000Z' }),
    ],
    [SA],
    'c1',
  )
  const p2 = page(
    [
      shot('b-2100', SB.key, { competitor_id: B, captured_at: '2026-11-20T21:00:00.000Z' }),
      shot('b-2000', SB.key, { competitor_id: B, captured_at: '2026-11-20T20:00:00.000Z' }),
      shot('a-0800', SA.key, { captured_at: '2026-11-20T08:00:00.000Z' }),
    ],
    [SA, SB],
  )
  const g1 = mergePage([], p1)
  assert.deepEqual(g1.map((x) => x.key), [SA.key])
  const g2 = mergePage(g1, p2)
  assert.deepEqual(g2.map((x) => x.key), [SA.key, SB.key])
  // 已渲染的分组仍在原位置，新分组只在末尾出现
  assert.deepEqual(g2.slice(0, g1.length).map((x) => x.key), g1.map((x) => x.key))
  assert.deepEqual(g2[0].shots.map((s) => s.id), ['a-2300', 'a-2200', 'a-0800'])
})

test('一般性质：按接口顺序（captured_at 倒序）逐页合并，新分组永远只追加在末尾', () => {
  const SA = dated(A, '2026-11-20T08:00:00.000Z')
  const SB = dated(B, '2026-11-20T20:00:00.000Z')
  const SC = dated(A, '2026-11-20T15:00:00.000Z')
  const all = [
    shot('1', SA.key, { captured_at: '2026-11-20T23:30:00.000Z' }),
    shot('2', SC.key, { captured_at: '2026-11-20T21:30:00.000Z' }),
    shot('3', SB.key, { competitor_id: B, captured_at: '2026-11-20T21:00:00.000Z' }),
    shot('4', SA.key, { captured_at: '2026-11-20T20:00:00.000Z' }),
    shot('5', SC.key, { captured_at: '2026-11-20T16:00:00.000Z' }),
    shot('6', SB.key, { competitor_id: B, captured_at: '2026-11-20T15:00:00.000Z' }),
    shot('7', 'older-session', { shot_on: '2026-11-19', captured_at: '2026-11-19T22:00:00.000Z' }),
  ]
  const infos = [SA, SB, SC]
  let groups: ShotGroup[] = []
  for (let i = 0; i < all.length; i++) {
    const before = groups.map((x) => x.key)
    groups = mergePage(groups, page([all[i]], infos))
    assert.deepEqual(groups.slice(0, before.length).map((x) => x.key), before, `第 ${i + 1} 页后既有分组位置不变`)
  }
  assert.deepEqual(groups.map((x) => x.key), [SA.key, SC.key, SB.key, 'older-session'])
})

test('同一天里最新截图时刻相同 → 按 key 字典序定先后，结果确定', () => {
  const SA = dated(A, '2026-11-20T08:00:00.000Z')
  const SB = dated(B, '2026-11-20T09:00:00.000Z')
  const t = '2026-11-20T10:00:00.000Z'
  const shots = [shot('a', SA.key, { captured_at: t }), shot('b', SB.key, { competitor_id: B, captured_at: t })]
  const one = mergePage([], page(shots, [SA, SB])).map((x) => x.key)
  const two = mergePage([], page([...shots].reverse(), [SB, SA])).map((x) => x.key)
  assert.deepEqual(one, [SA.key, SB.key].sort())
  assert.deepEqual(two, one)
})

test('没有 captured_at 的分组排在当天有 captured_at 的分组之后；组内取最新一张（不看顺序）', () => {
  const SA = dated(A, '2026-11-20T08:00:00.000Z')
  const SB = dated(B, '2026-11-20T20:00:00.000Z')
  const g = mergePage(
    [],
    page(
      [
        shot('b1', SB.key, { competitor_id: B, captured_at: null }),
        shot('a1', SA.key, { captured_at: '2026-11-20T09:00:00.000Z' }),
        shot('a2', SA.key, { captured_at: '2026-11-20T18:00:00.000Z' }),
        shot('a3', SA.key, { captured_at: null }),
      ],
      [SA, SB],
    ),
  )
  assert.deepEqual(g.map((x) => x.key), [SA.key, SB.key])
})

test('日期仍是第一排序键：较早一天里再晚的截图时刻也排在较晚一天之后', () => {
  const SA = dated(A, '2026-11-20T08:00:00.000Z')
  const SB = dated(B, '2026-11-19T20:00:00.000Z')
  const g = mergePage(
    [],
    page(
      [
        shot('b1', SB.key, { competitor_id: B, shot_on: '2026-11-19', captured_at: '2026-11-20T00:30:00.000Z' }),
        shot('a1', SA.key, { shot_on: '2026-11-20', captured_at: '2026-11-20T00:10:00.000Z' }),
      ],
      [SA, SB],
    ),
  )
  assert.deepEqual(g.map((x) => x.key), [SA.key, SB.key])
})

test('未归场次且没有日期的分组排在最后，不报错', () => {
  const UN = undated(A, null)
  const g = mergePage([], page([shot('n1', UN.key, { shot_on: null }), shot('a1', S1.key)], [UN, S1]))
  assert.deepEqual(g.map((x) => x.key), [S1.key, UN.key])
})

test('页里缺场次信息时不报错：info 为 null，主播取自截图', () => {
  const g = mergePage([], page([shot('a1', 'orphan-key', { competitor_id: B })], []))
  assert.equal(g.length, 1)
  assert.equal(g[0].info, null)
  assert.equal(g[0].competitorId, B)
  assert.equal(g[0].startedAt, null)
})

test('不修改传入的分组数组与分组对象', () => {
  const g1 = mergePage([], page([shot('a1', S1.key)], [S1]))
  const snapshot = JSON.parse(JSON.stringify(g1)) as ShotGroup[]
  mergePage(g1, page([shot('a2', S1.key, { quality_tier: '360p' })], [S1]))
  assert.deepEqual(g1, snapshot)
})

test('lightboxDateKey：取被点开那张自己的 shot_on，不取组内最新一张的（跨午夜的一场不会串日期）', () => {
  // 一场直播跨午夜：组内最新（排在最前）的一张是 11-21，被点的是 11-20 的
  const shots = [
    shot('n1', S1.key, { shot_on: '2026-11-21' }),
    shot('o1', S1.key, { shot_on: '2026-11-20' }),
  ]
  assert.equal(lightboxDateKey(shots, 'o1'), '2026-11-20')
  assert.equal(lightboxDateKey(shots, 'n1'), '2026-11-21')
})

test('lightboxDateKey：被点的图没有日期 → UNDATED_KEY；找不到 id → 退回组内第一张的日期，再没有则 UNDATED_KEY', () => {
  const shots = [shot('n1', S1.key, { shot_on: '2026-11-21' }), shot('u1', S1.key, { shot_on: null })]
  assert.equal(lightboxDateKey(shots, 'u1'), UNDATED_KEY)
  assert.equal(lightboxDateKey(shots, 'gone'), '2026-11-21')
  assert.equal(lightboxDateKey([], 'x'), UNDATED_KEY)
  assert.equal(lightboxDateKey([shot('u1', S1.key, { shot_on: null })], 'gone'), UNDATED_KEY)
})

test('图里没有 quality_tier 字段（迁移前的行，值是 undefined）按未知算：hasUnknown 为真，tiers 里不出现 undefined', () => {
  const legacy = shot('l1', S1.key)
  delete (legacy as Partial<SearchShot>).quality_tier
  delete (legacy as Partial<SearchShot>).quality_auto
  const g = mergePage([], page([legacy, shot('l2', S1.key, { quality_tier: '720p' })], [S1]))
  assert.equal(g[0].hasUnknown, true)
  assert.deepEqual(g[0].tiers, ['720p'])
  const only = mergePage([], page([legacy], [S1]))
  assert.deepEqual(only[0].tiers, [])
  assert.equal(only[0].hasUnknown, true)
})

test('firstNewShotId：按页面顺序找第一张不在旧集合里的图（新图可能并进已有分组的末尾）', () => {
  const g1 = mergePage([], page([shot('s1', S1.key), shot('s2', S1.key)], [S1], 'c'))
  const prev = new Set(g1.flatMap((g) => g.shots.map((s) => s.id)))
  const g2 = mergePage(g1, page([shot('s3', S1.key), shot('s4', S2.key, { shot_on: '2026-11-19' })], [S1, S2]))
  assert.equal(firstNewShotId(g2, prev), 's3')
  assert.equal(firstNewShotId(g1, prev), null)
  assert.equal(firstNewShotId([], new Set()), null)
})

// ---- shotsForLightbox：灯箱要时间正序，库里分组是接口顺序（最新在前） ----

const ids = (xs: readonly { id: string }[]) => xs.map((s) => s.id)

test('shotsForLightbox：最新在前的分组被翻成最早在前，末张是最新一张（封面）', () => {
  const group = [
    shot('c', 'k', { captured_at: '2026-11-20T12:00:00Z' }),
    shot('b', 'k', { captured_at: '2026-11-20T11:00:00Z' }),
    shot('a', 'k', { captured_at: '2026-11-20T10:00:00Z' }),
  ]
  const out = shotsForLightbox(group)
  assert.deepEqual(ids(out), ['a', 'b', 'c'])
  assert.equal(coverOf(out)?.id, 'c')
})

test('shotsForLightbox：Z 与 +00:00 混写、小数秒位数不一，按数值比而不是字符串比', () => {
  // 字符串比较时 '...:00Z' 与 '...:00.5+00:00' 的先后会排错；数值比较下 early < mid < late
  const early = shot('early', 'k', { captured_at: '2026-11-20T10:00:00Z' })
  const mid = shot('mid', 'k', { captured_at: '2026-11-20T10:00:00.5+00:00' })
  const late = shot('late', 'k', { captured_at: '2026-11-20T10:00:01Z' })
  assert.deepEqual(ids(shotsForLightbox([late, mid, early])), ['early', 'mid', 'late'])
  // 同一时刻的两种写法不分先后，落到 id 兜底
  const z = shot('b', 'k', { captured_at: '2026-11-20T10:00:00Z' })
  const off = shot('a', 'k', { captured_at: '2026-11-20T10:00:00+00:00' })
  assert.deepEqual(ids(shotsForLightbox([z, off])), ['a', 'b'])
})

test('shotsForLightbox：captured_at 为空时退回 created_at（与相册同口径）', () => {
  const withCapture = shot('x', 'k', { captured_at: '2026-11-20T10:30:00Z', created_at: '2026-11-21T00:00:00Z' })
  const manual = shot('y', 'k', { captured_at: null, created_at: '2026-11-20T10:00:00Z' })
  assert.deepEqual(ids(shotsForLightbox([withCapture, manual])), ['y', 'x'])
})

test('shotsForLightbox：sort_order 优先于时间；时刻相同再按 id', () => {
  const t = '2026-11-20T10:00:00Z'
  const out = shotsForLightbox([
    shot('z', 'k', { sort_order: 0, captured_at: t }),
    shot('b', 'k', { sort_order: 1, captured_at: '2026-11-20T09:00:00Z' }),
    shot('a', 'k', { sort_order: 0, captured_at: t }),
  ])
  assert.deepEqual(ids(out), ['a', 'z', 'b'])
})

test('shotsForLightbox：时刻读不出（NaN）的落到 id 兜底，不炸', () => {
  const out = shotsForLightbox([
    shot('b', 'k', { captured_at: 'not-a-time', created_at: 'also-bad' }),
    shot('a', 'k', { captured_at: 'not-a-time', created_at: 'also-bad' }),
  ])
  assert.deepEqual(ids(out), ['a', 'b'])
})

test('shotsForLightbox：不改入参（库里分组的缩略图顺序必须保持最新在前）', () => {
  const group = Object.freeze([
    shot('c', 'k', { captured_at: '2026-11-20T12:00:00Z' }),
    shot('a', 'k', { captured_at: '2026-11-20T10:00:00Z' }),
  ])
  const out = shotsForLightbox(group)
  assert.deepEqual(ids(group), ['c', 'a'])
  assert.notEqual(out, group)
})

test('shotsForLightbox：与相册 groupShotsByDate 的同日顺序逐位一致（共用同一个比较器）', () => {
  const shots = [
    shot('d', 'k', { captured_at: '2026-11-20T10:00:00.25+00:00', sort_order: 1 }),
    shot('c', 'k', { captured_at: '2026-11-20T10:00:00Z' }),
    shot('b', 'k', { captured_at: null, created_at: '2026-11-20T09:00:00Z' }),
    shot('a', 'k', { captured_at: '2026-11-20T10:00:00Z' }),
  ]
  const album = groupShotsByDate(shots).get('2026-11-20') ?? []
  assert.deepEqual(ids(shotsForLightbox(shots)), ids(album))
})

test('shotsForLightbox：点开的那张在排序后的数组里仍能按 id 找到，lightboxDateKey 取它自己的 shot_on', () => {
  const group = [
    shot('new', 'k', { shot_on: '2026-11-21', captured_at: '2026-11-21T00:30:00Z' }),
    shot('old', 'k', { shot_on: '2026-11-20', captured_at: '2026-11-20T23:30:00Z' }),
  ]
  const ordered = shotsForLightbox(group)
  assert.deepEqual(ids(ordered), ['old', 'new'])
  for (const s of group) {
    assert.equal(ordered.find((x) => x.id === s.id), s, '同一对象引用，不复制')
    assert.equal(lightboxDateKey(group, s.id), s.shot_on)
  }
})

test('同一场里既有自报开播、也有靠 captured_at 并入的图：开播时刻取自场次信息，档位汇总与最新排序照常', () => {
  const own = shot('own', S1.key, {
    stream_started_at: '2026-11-20T09:03:00+00:00',
    captured_at: '2026-11-20T09:30:00Z',
    quality_tier: '720p',
  })
  // 扩展上传：stream_started_at 为空，但 session_key 已指向导入场次
  const ext = shot('ext', S1.key, { captured_at: '2026-11-20T11:00:00Z', quality_tier: '1080p60' })
  const lone = shot('lone', undated(A, '2026-11-20').key, { captured_at: '2026-11-20T11:30:00Z' })
  const groups = mergePage([], page([lone, ext, own], [S1, undated(A, '2026-11-20')]))
  const g = groups.find((x) => x.key === S1.key)!
  assert.equal(g.startedAt, S1.startedAt, '标题行的开播时刻来自场次信息，不看各张图的 stream_started_at')
  assert.equal(g.info?.likes, 900)
  assert.deepEqual(g.tiers, ['1080p60', '720p'])
  assert.deepEqual(g.shots.map((s) => s.id), ['ext', 'own'])
  // 同一天里按组内最新 captured_at 倒序：未标开播那组（11:30）在前，场次组（最新 11:00）在后
  assert.deepEqual(groups.map((x) => x.key), [`${A}|undated|2026-11-20`, S1.key])
})
