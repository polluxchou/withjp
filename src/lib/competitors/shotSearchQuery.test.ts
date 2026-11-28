import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  SHOT_SEARCH_PAGE_SIZE,
  parseShotSearchQuery,
  encodeCursor,
  decodeCursor,
  expandCompetitorIds,
  cursorFilter,
  MAX_COMPETITOR_PARAMS,
  MAX_EXPANDED_ACCOUNTS,
  type ShotCursor,
} from './shotSearchQuery.ts'
import { compare, evalExpr } from './postgrestOrFake.ts'

const P = '11111111-1111-4111-8111-111111111111'
const C1 = '22222222-2222-4222-8222-222222222222'
const C2 = '33333333-3333-4333-8333-333333333333'
const OTHER = '44444444-4444-4444-8444-444444444444'

const q = (s: string) => parseShotSearchQuery(new URLSearchParams(s))

test('每页 60 张', () => {
  assert.equal(SHOT_SEARCH_PAGE_SIZE, 60)
})

test('parseShotSearchQuery：无参数时全为缺省', () => {
  const r = q('')
  assert.ok(r.ok)
  assert.deepEqual(r.filters, { competitorIds: [], includeChildren: true, from: null, to: null, qualities: [] })
  assert.equal(r.cursor, null)
})

test('parseShotSearchQuery：from 晚于 to 报错', () => {
  assert.equal(q('from=2026-11-10&to=2026-11-01').ok, false)
  const same = q('from=2026-11-10&to=2026-11-10')
  assert.ok(same.ok)
  assert.equal(same.filters.from, '2026-11-10')
  assert.equal(same.filters.to, '2026-11-10')
})

test('parseShotSearchQuery：非法日期报错，空串当缺省', () => {
  assert.equal(q('from=2026-02-30').ok, false)
  assert.equal(q('to=2026-9-1').ok, false)
  const r = q('from=&to=')
  assert.ok(r.ok)
  assert.equal(r.filters.from, null)
  assert.equal(r.filters.to, null)
})

test('parseShotSearchQuery：quality 可重复，含 unknown，去重', () => {
  const r = q('quality=unknown&quality=720p&quality=720p')
  assert.ok(r.ok)
  assert.deepEqual(r.filters.qualities, ['unknown', '720p'])
  assert.equal(q('quality=1080p').ok, true)
})

test('parseShotSearchQuery：quality 认带帧率的档位并规范化；格式不对仍回 invalid quality', () => {
  const r = q('quality=1080p60&quality=720P60&quality=original&quality=UNKNOWN')
  assert.ok(r.ok)
  assert.deepEqual(r.filters.qualities, ['1080p60', '720p60', 'original', 'unknown'])
  for (const bad of ['4k', 'auto', '720p%2060', '0p', '12345p', '', '720p;drop']) {
    const x = q(`quality=${bad}`)
    assert.equal(x.ok, false, bad)
    if (!x.ok) assert.equal(x.error, 'invalid quality')
  }
})

test('parseShotSearchQuery：quality 去重后 20 个放行、21 个 → too many quality values；重复值不占名额', () => {
  const tiers = (n: number) => Array.from({ length: n }, (_, i) => `${360 + i}p`)
  const qs = (vals: string[]) => vals.map((v) => `quality=${v}`).join('&')
  const ok = q(qs(tiers(20)))
  assert.ok(ok.ok)
  assert.equal(ok.filters.qualities.length, 20)
  const over = q(qs(tiers(21)))
  assert.equal(over.ok, false)
  if (!over.ok) assert.equal(over.error, 'too many quality values')
  // unknown 也算一个：19 个档位 + unknown = 20 放行，再加 1 个就超
  assert.equal(q(qs([...tiers(19), 'unknown'])).ok, true)
  assert.equal(q(qs([...tiers(20), 'unknown'])).ok, false)
  // 重复写同一个值很多次，去重后只有 1 个，放行
  assert.equal(q(qs(Array(30).fill('720p'))).ok, true)
  // 大小写不同的同一档位规范化后算同一个
  assert.equal(q(qs([...tiers(20), '360P'])).ok, true)
})

test('parseShotSearchQuery：competitor 可重复、须是 uuid；children=0 关闭子账号', () => {
  const r = q(`competitor=${P}&competitor=${C1}&children=0`)
  assert.ok(r.ok)
  assert.deepEqual(r.filters.competitorIds, [P, C1])
  assert.equal(r.filters.includeChildren, false)
  assert.equal(q('competitor=abc),id.gt.0').ok, false)
  assert.equal(q('children=maybe').ok, false)
})

const uuidN = (n: number) => `55555555-5555-4555-8555-${String(n).padStart(12, '0')}`

test('parseShotSearchQuery：competitor 最多 50 个，51 个 → too many competitors', () => {
  assert.equal(MAX_COMPETITOR_PARAMS, 50)
  const qs = (n: number) => Array.from({ length: n }, (_, i) => `competitor=${uuidN(i + 1)}`).join('&')
  const ok = q(qs(50))
  assert.ok(ok.ok)
  assert.equal(ok.filters.competitorIds.length, 50)
  const bad = q(qs(51))
  assert.equal(bad.ok, false)
  if (!bad.ok) assert.equal(bad.error, 'too many competitors')
  // 重复值也算：上限卡的是请求里的参数个数，不是去重之后
  const dup = q(Array.from({ length: 51 }, () => `competitor=${P}`).join('&'))
  assert.equal(dup.ok, false)
})

test('MAX_EXPANDED_ACCOUNTS 为 300', () => {
  assert.equal(MAX_EXPANDED_ACCOUNTS, 300)
})

test('parseShotSearchQuery：游标解析，坏游标报错', () => {
  const c: ShotCursor = { shotOn: '2026-11-01', capturedAt: '2026-11-01T10:00:00+00:00', id: P }
  const r = q(`cursor=${encodeCursor(c)}`)
  assert.ok(r.ok)
  assert.deepEqual(r.cursor, c)
  assert.equal(q('cursor=%%%garbage').ok, false)
})

test('encodeCursor / decodeCursor 往返相等，URL 安全，乱码为 null', () => {
  const cases: ShotCursor[] = [
    { shotOn: '2026-11-01', capturedAt: '2026-11-01T10:00:00.123456+00:00', id: P },
    { shotOn: '2026-11-01', capturedAt: null, id: C1 },
    { shotOn: null, capturedAt: null, id: C2 },
  ]
  for (const c of cases) {
    const raw = encodeCursor(c)
    assert.match(raw, /^[A-Za-z0-9_-]+$/)
    assert.deepEqual(decodeCursor(raw), c)
  }
  assert.equal(decodeCursor('not-a-cursor'), null)
  assert.equal(decodeCursor(''), null)
  // 能解码但字段非法（注入尝试）也是 null
  const evil = Buffer.from(JSON.stringify(['2026-11-01', null, `${P}),id.gt.(0`])).toString('base64url')
  assert.equal(decodeCursor(evil), null)
  const badTs = Buffer.from(JSON.stringify(['2026-11-01', '2026-11-01T10:00:00Z,shot_on.is.null', P])).toString('base64url')
  assert.equal(decodeCursor(badTs), null)
})

test('expandCompetitorIds：含子账号 / 只要自己 / 空 = 不限', () => {
  const rows = [
    { id: P, parent_id: null },
    { id: C1, parent_id: P },
    { id: C2, parent_id: P },
    { id: OTHER, parent_id: null },
  ]
  assert.deepEqual(expandCompetitorIds([P], rows, true).sort(), [P, C1, C2].sort())
  assert.deepEqual(expandCompetitorIds([P], rows, false), [P])
  assert.deepEqual(expandCompetitorIds([P, C1], rows, true).sort(), [P, C1, C2].sort())
  assert.deepEqual(expandCompetitorIds([], rows, true), [])
})

// ---- cursorFilter：在内存里解释产出的 .or() 串，与全序切片对比 ----

interface Row {
  id: string
  shot_on: string | null
  captured_at: string | null
}

const applyOr = (filter: string, rows: Row[]) => rows.filter((r) => evalExpr(`or(${filter})`, r))

/** 全序：shot_on 降序、captured_at 降序（均空值排后）、id 降序。 */
function sortRows(rows: Row[]): Row[] {
  const desc = (col: 'shot_on' | 'captured_at', a: Row, b: Row) => {
    const x = a[col]
    const y = b[col]
    if (x === y) return 0
    if (x === null) return 1
    if (y === null) return -1
    return -compare(col, x, y)
  }
  return [...rows].sort((a, b) => desc('shot_on', a, b) || desc('captured_at', a, b) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
}

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

const SAMPLE: Row[] = [
  // 11-02 一天：多张同一 captured_at、一张手动上传无 captured_at
  { id: id(1), shot_on: '2026-11-02', captured_at: '2026-11-02T12:00:00+00:00' },
  { id: id(2), shot_on: '2026-11-02', captured_at: '2026-11-02T12:00:00+00:00' },
  { id: id(3), shot_on: '2026-11-02', captured_at: '2026-11-02T13:30:00.5+00:00' },
  { id: id(4), shot_on: '2026-11-02', captured_at: null },
  { id: id(5), shot_on: '2026-11-02', captured_at: null },
  { id: id(6), shot_on: '2026-11-02', captured_at: '2026-11-02T09:00:00+00:00' },
  // 11-01
  { id: id(7), shot_on: '2026-11-01', captured_at: '2026-11-01T22:00:00+00:00' },
  { id: id(8), shot_on: '2026-11-01', captured_at: null },
  { id: id(9), shot_on: '2026-11-01', captured_at: '2026-11-01T08:00:00.123456+00:00' },
  // 10-30
  { id: id(10), shot_on: '2026-10-30', captured_at: '2026-10-30T08:00:00+00:00' },
  // 无 shot_on
  { id: id(11), shot_on: null, captured_at: '2026-10-29T08:00:00+00:00' },
  { id: id(12), shot_on: null, captured_at: '2026-10-29T08:00:00+00:00' },
  { id: id(13), shot_on: null, captured_at: null },
  { id: id(14), shot_on: null, captured_at: null },
  { id: id(15), shot_on: null, captured_at: '2026-10-31T08:00:00+00:00' },
]

const cursorOf = (r: Row): ShotCursor => ({ shotOn: r.shot_on, capturedAt: r.captured_at, id: r.id })

test('cursorFilter：每一行作游标，过滤结果 = 全序里它之后的全部行', () => {
  const ordered = sortRows(SAMPLE)
  for (let i = 0; i < ordered.length; i++) {
    const got = sortRows(applyOr(cursorFilter(cursorOf(ordered[i])), SAMPLE)).map((r) => r.id)
    const want = ordered.slice(i + 1).map((r) => r.id)
    assert.deepEqual(got, want, `cursor at #${i} ${JSON.stringify(ordered[i])}`)
  }
})

test('cursorFilter：按页大小翻页，拼起来与全序一致（不漏不重）', () => {
  const ordered = sortRows(SAMPLE)
  for (const size of [1, 2, 3, 4, 5, 7]) {
    const pages: string[] = []
    let cursor: ShotCursor | null = null
    for (let guard = 0; guard < 100; guard++) {
      const pool: Row[] = cursor ? applyOr(cursorFilter(cursor), SAMPLE) : SAMPLE
      const page = sortRows(pool).slice(0, size)
      if (page.length === 0) break
      pages.push(...page.map((r) => r.id))
      // 游标走一次编码往返，与线上一致
      cursor = decodeCursor(encodeCursor(cursorOf(page[page.length - 1])))
      assert.ok(cursor)
    }
    assert.deepEqual(pages, ordered.map((r) => r.id), `page size ${size}`)
  }
})

test('cursorFilter：三种游标形状的具体串', () => {
  assert.equal(
    cursorFilter({ shotOn: '2026-11-02', capturedAt: '2026-11-02T12:00:00+00:00', id: id(2) }),
    'shot_on.lt.2026-11-02,shot_on.is.null,' +
      'and(shot_on.eq.2026-11-02,captured_at.lt."2026-11-02T12:00:00+00:00"),' +
      'and(shot_on.eq.2026-11-02,captured_at.is.null),' +
      `and(shot_on.eq.2026-11-02,captured_at.eq."2026-11-02T12:00:00+00:00",id.lt.${id(2)})`,
  )
  assert.equal(
    cursorFilter({ shotOn: '2026-11-02', capturedAt: null, id: id(4) }),
    `shot_on.lt.2026-11-02,shot_on.is.null,and(shot_on.eq.2026-11-02,captured_at.is.null,id.lt.${id(4)})`,
  )
  assert.equal(
    cursorFilter({ shotOn: null, capturedAt: null, id: id(13) }),
    `and(shot_on.is.null,captured_at.is.null,id.lt.${id(13)})`,
  )
})

test('cursorFilter：非法值直接抛错，不进过滤串', () => {
  assert.throws(() => cursorFilter({ shotOn: '2026-11-02),id.gt.(0', capturedAt: null, id: P }))
  assert.throws(() => cursorFilter({ shotOn: '2026-02-30', capturedAt: null, id: P }))
  assert.throws(() => cursorFilter({ shotOn: null, capturedAt: '2026-11-02T12:00:00Z")', id: P }))
  assert.throws(() => cursorFilter({ shotOn: null, capturedAt: '2026-02-30T12:00:00Z', id: P }))
  assert.throws(() => cursorFilter({ shotOn: null, capturedAt: null, id: 'x,shot_on.is.null' }))
})
