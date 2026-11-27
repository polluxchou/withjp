import { test } from 'node:test'
import assert from 'node:assert/strict'
import { assignSessions, sessionQueryWindow } from './shotSessions.ts'
import { SHOT_MATCH_TOLERANCE_MS, type LiveSpan } from './liveSessions.ts'

const A = 'comp-a'
const B = 'comp-b'

const span = (startedAt: string, endedAt: string, extra: Partial<LiveSpan> = {}): LiveSpan => ({
  startedAt,
  endedAt,
  approxEnd: false,
  likes: 1200,
  title: '夜场',
  source: 'history',
  ...extra,
})

const history = new Map<string, LiveSpan[]>([[A, [span('2026-11-01T09:04:00.000Z', '2026-11-01T11:44:00.000Z')]]])

test('落入导入场次容差内的两张图得到同一键，信息取自导入记录', () => {
  const { shots, sessions } = assignSessions(
    [
      // 自报开播比导入早几十秒（带秒 vs 整分钟），仍在容差内
      { competitor_id: A, stream_started_at: '2026-11-01T09:03:27+00:00', shot_on: '2026-11-01' },
      { competitor_id: A, stream_started_at: '2026-11-01T09:04:00+00:00', shot_on: '2026-11-01' },
    ],
    history,
  )
  const key = `${A}|2026-11-01T09:04:00.000Z`
  assert.equal(shots[0].session_key, key)
  assert.equal(shots[1].session_key, key)
  assert.deepEqual(sessions[key], {
    key,
    competitorId: A,
    startedAt: '2026-11-01T09:04:00.000Z',
    endedAt: '2026-11-01T11:44:00.000Z',
    approxEnd: false,
    likes: 1200,
    title: '夜场',
  })
  assert.equal(Object.keys(sessions).length, 1)
})

test('断线重连自报更晚的开播时刻，仍在导入场次内 → 并入同一场', () => {
  const { shots } = assignSessions(
    [
      { competitor_id: A, stream_started_at: '2026-11-01T09:04:10+00:00', shot_on: '2026-11-01' },
      { competitor_id: A, stream_started_at: '2026-11-01T10:11:00+00:00', shot_on: '2026-11-01' },
    ],
    history,
  )
  assert.equal(shots[0].session_key, shots[1].session_key)
  assert.equal(shots[1].session_key, `${A}|2026-11-01T09:04:00.000Z`)
})

test('导入场次之外、或别的号：按自报开播分场，信息只有开播时刻', () => {
  const { shots, sessions } = assignSessions(
    [
      // 下播之后才开播：另一场
      { competitor_id: A, stream_started_at: '2026-11-01T20:00:00+00:00', shot_on: '2026-11-01' },
      // 早于容差下沿
      { competitor_id: A, stream_started_at: '2026-11-01T08:50:00+00:00', shot_on: '2026-11-01' },
      // B 号没有导入记录，即便时刻落在 A 的场次里也不并
      { competitor_id: B, stream_started_at: '2026-11-01T10:00:00+00:00', shot_on: '2026-11-01' },
    ],
    history,
  )
  assert.equal(shots[0].session_key, `${A}|2026-11-01T20:00:00.000Z`)
  assert.equal(shots[1].session_key, `${A}|2026-11-01T08:50:00.000Z`)
  assert.equal(shots[2].session_key, `${B}|2026-11-01T10:00:00.000Z`)
  assert.deepEqual(sessions[`${B}|2026-11-01T10:00:00.000Z`], {
    key: `${B}|2026-11-01T10:00:00.000Z`,
    competitorId: B,
    startedAt: '2026-11-01T10:00:00.000Z',
    endedAt: null,
    approxEnd: true,
    likes: null,
    title: '',
  })
})

test('无 stream_started_at：键为 …|undated|<shot_on>，startedAt 为 null', () => {
  const { shots, sessions } = assignSessions(
    [
      { competitor_id: A, stream_started_at: null, shot_on: '2026-11-03', extra: 1 },
      { competitor_id: A, stream_started_at: null, shot_on: null, extra: 2 },
      { competitor_id: A, stream_started_at: 'garbage', shot_on: '2026-11-03', extra: 3 },
    ],
    history,
  )
  assert.equal(shots[0].session_key, `${A}|undated|2026-11-03`)
  assert.equal(shots[1].session_key, `${A}|undated|none`)
  assert.equal(shots[2].session_key, `${A}|undated|2026-11-03`)
  // 原字段保留
  assert.equal(shots[0].extra, 1)
  const info = sessions[`${A}|undated|2026-11-03`]
  assert.equal(info.startedAt, null)
  assert.equal(info.endedAt, null)
  assert.equal(info.competitorId, A)
  assert.equal(info.likes, null)
})

test('sessionQueryWindow：最早 − 容差 到 最晚 + 容差；没有可解析的自报开播时刻 → null', () => {
  assert.deepEqual(
    sessionQueryWindow([
      { stream_started_at: '2026-11-02T10:30:00+00:00' },
      { stream_started_at: null },
      { stream_started_at: 'garbage' },
      { stream_started_at: '2026-11-02T10:00:20+00:00' },
    ]),
    { from: '2026-11-02T09:50:20.000Z', to: '2026-11-02T10:40:00.000Z' },
  )
  assert.equal(sessionQueryWindow([]), null)
  assert.equal(sessionQueryWindow([{ stream_started_at: null }, { stream_started_at: 'x' }]), null)
})

// ---- 容差边界：区间 [开播 − SHOT_MATCH_TOLERANCE_MS, 下播]，两端都含 ----

test('容差下沿：自报开播恰好早 TOLERANCE → 并入；再早 1 毫秒 → 另起一场', () => {
  const spanStart = Date.parse('2026-11-01T09:04:00.000Z')
  const atEdge = new Date(spanStart - SHOT_MATCH_TOLERANCE_MS).toISOString()
  const justOutside = new Date(spanStart - SHOT_MATCH_TOLERANCE_MS - 1).toISOString()
  const { shots } = assignSessions(
    [
      { competitor_id: A, stream_started_at: atEdge, shot_on: '2026-11-01' },
      { competitor_id: A, stream_started_at: justOutside, shot_on: '2026-11-01' },
    ],
    history,
  )
  assert.equal(shots[0].session_key, `${A}|2026-11-01T09:04:00.000Z`)
  assert.equal(shots[1].session_key, `${A}|${justOutside}`)
})

test('上沿：自报开播恰好等于下播 → 并入；晚 1 毫秒 → 另一场（上沿不放宽）', () => {
  const spanEnd = Date.parse('2026-11-01T11:44:00.000Z')
  const justAfter = new Date(spanEnd + 1).toISOString()
  const { shots } = assignSessions(
    [
      { competitor_id: A, stream_started_at: '2026-11-01T11:44:00.000Z', shot_on: '2026-11-01' },
      { competitor_id: A, stream_started_at: justAfter, shot_on: '2026-11-01' },
    ],
    history,
  )
  assert.equal(shots[0].session_key, `${A}|2026-11-01T09:04:00.000Z`)
  assert.equal(shots[1].session_key, `${A}|${justAfter}`)
})

test('容差区间重叠的两场：first-match-wins，取 historySpans 里靠前的一条', () => {
  // 两场相隔 5 分钟（小于容差）：10:00–10:30 与 10:35–11:00；10:28 同时落在两个区间里
  const first = span('2026-11-01T10:35:00.000Z', '2026-11-01T11:00:00.000Z', { title: '后一场' })
  const second = span('2026-11-01T10:00:00.000Z', '2026-11-01T10:30:00.000Z', { title: '前一场' })
  const shot = { competitor_id: A, stream_started_at: '2026-11-01T10:28:00.000Z', shot_on: '2026-11-01' }
  // liveSpansOf 的输出是开播降序，即「后一场」在前 → 归入后一场
  const desc = assignSessions([shot], new Map([[A, [first, second]]]))
  assert.equal(desc.shots[0].session_key, `${A}|2026-11-01T10:35:00.000Z`)
  // 顺序反过来就归入前一场：规则只看传入顺序，不做「最近」之类的二次判断
  const asc = assignSessions([shot], new Map([[A, [second, first]]]))
  assert.equal(asc.shots[0].session_key, `${A}|2026-11-01T10:00:00.000Z`)
})

test('无自报开播时刻：approxEnd 为 false、startedAt 与 endedAt 都是 null（没有下播可推断）', () => {
  const { sessions } = assignSessions([{ competitor_id: A, stream_started_at: null, shot_on: '2026-11-03' }], history)
  const info = sessions[`${A}|undated|2026-11-03`]
  assert.equal(info.approxEnd, false)
  assert.equal(info.endedAt, null)
  assert.equal(info.startedAt, null)
})
