import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_RANGE_DAYS,
  defaultRangeFilters,
  defaultRangeRedirectTarget,
  needsDefaultRange,
  readFilters,
  toQuery,
  type ShotLibraryFilters,
} from './shotLibraryUrl.ts'

const ID1 = '11111111-1111-4111-8111-111111111111'
const ID2 = '22222222-2222-4222-8222-222222222222'

const sp = (s: string) => new URLSearchParams(s)

test('空网址：不限主播、含子账号、日期不限、清晰度不限', () => {
  assert.deepEqual(readFilters(sp('')), {
    competitorIds: [],
    includeChildren: true,
    from: '',
    to: '',
    qualities: [],
  })
})

test('往返：readFilters(toQuery(f)) 还原 f（清晰度按固定顺序）', () => {
  const f: ShotLibraryFilters = {
    competitorIds: [ID1, ID2],
    includeChildren: false,
    from: '2026-11-01',
    to: '2026-11-26',
    qualities: ['unknown', '720p', 'original'],
  }
  const back = readFilters(toQuery(f))
  assert.deepEqual(back, { ...f, qualities: ['original', '720p', 'unknown'] })
  // 再走一遍结果稳定
  assert.equal(toQuery(back).toString(), toQuery(f).toString())
})

test('from / to 总是写出，空串 = 不限，往返后仍是不限', () => {
  const f: ShotLibraryFilters = { competitorIds: [], includeChildren: true, from: '', to: '', qualities: [] }
  const q = toQuery(f)
  assert.equal(q.get('from'), '')
  assert.equal(q.get('to'), '')
  assert.deepEqual(readFilters(q), f)
})

test('起止颠倒时交换后再写出', () => {
  const q = toQuery({ competitorIds: [], includeChildren: true, from: '2026-11-26', to: '2026-11-01', qualities: [] })
  assert.equal(q.get('from'), '2026-11-01')
  assert.equal(q.get('to'), '2026-11-26')
})

test('children：只有 0 / false 才关，其它写法（含缺省、空、乱写）都当含子账号', () => {
  assert.equal(readFilters(sp('children=0')).includeChildren, false)
  assert.equal(readFilters(sp('children=false')).includeChildren, false)
  for (const v of ['', '1', 'true', 'yes', 'no']) assert.equal(readFilters(sp(`children=${v}`)).includeChildren, true, v)
  assert.equal(toQuery({ competitorIds: [], includeChildren: false, from: '', to: '', qualities: [] }).get('children'), '0')
  assert.equal(toQuery({ competitorIds: [], includeChildren: true, from: '', to: '', qualities: [] }).has('children'), false)
})

test('quality=480p 这类不在已知列表里的档位原样保留，并往返', () => {
  const f = readFilters(sp('quality=480p&quality=720p'))
  assert.deepEqual(f.qualities, ['480p', '720p'])
  assert.deepEqual(toQuery(f).getAll('quality'), ['720p', '480p'])
})

test('quality：UNKNOWN 大小写不敏感、规范化为 unknown；非法档位丢掉；重复去重', () => {
  assert.deepEqual(readFilters(sp('quality=UNKNOWN')).qualities, ['unknown'])
  assert.deepEqual(readFilters(sp('quality=Unknown&quality= unknown ')).qualities, ['unknown'])
  assert.deepEqual(readFilters(sp('quality=720P&quality=720p&quality=auto&quality=4k&quality=')).qualities, ['720p'])
  assert.deepEqual(readFilters(sp('quality=ORIGINAL')).qualities, ['original'])
})

test('competitor：非法 uuid 丢掉；大小写规范化为小写；重复去重', () => {
  const up = ID1.toUpperCase()
  const f = readFilters(sp(`competitor=${up}&competitor=${ID1}&competitor=not-a-uuid&competitor=&competitor=${ID2}`))
  assert.deepEqual(f.competitorIds, [ID1, ID2])
})

test('日期：非法或不存在的日历日丢成空串，合法的保留', () => {
  const f = readFilters(sp('from=2026-02-30&to=2026-11-26'))
  assert.deepEqual([f.from, f.to], ['', '2026-11-26'])
  for (const bad of ['2026-9-13', 'abc', '20261126', '2026-13-01', '', '2026-02-29']) {
    assert.equal(readFilters(sp(`from=${bad}`)).from, '', bad)
  }
  assert.equal(readFilters(sp('from=2028-02-29')).from, '2028-02-29')
})

test('游标不进可分享的筛选与查询串：网址里带 cursor 被忽略，toQuery 也从不写 cursor', () => {
  const f = readFilters(sp('from=2026-11-01&to=2026-11-26&cursor=abc'))
  assert.equal('cursor' in f, false)
  assert.equal(toQuery(f).has('cursor'), false)
  assert.equal(toQuery(f).toString(), 'from=2026-11-01&to=2026-11-26')
})

test('toQuery 不改动入参', () => {
  const f: ShotLibraryFilters = {
    competitorIds: [ID2, ID1],
    includeChildren: true,
    from: '2026-11-26',
    to: '2026-11-01',
    qualities: ['unknown', 'original'],
  }
  const snap = structuredClone(f)
  toQuery(f)
  assert.deepEqual(f, snap)
})

test('needsDefaultRange：网址里没有 from 也没有 to 才补默认；任一出现（含空串 = 不限）都不补', () => {
  assert.equal(needsDefaultRange(sp('')), true)
  assert.equal(needsDefaultRange(sp(`competitor=${ID1}&quality=720p`)), true)
  assert.equal(needsDefaultRange(sp('from=')), false)
  assert.equal(needsDefaultRange(sp('to=2026-11-26')), false)
  assert.equal(needsDefaultRange(sp('from=&to=')), false)
})

test('defaultRangeFilters：含今天在内的最近 30 天，其它条件原样保留', () => {
  assert.equal(DEFAULT_RANGE_DAYS, 30)
  const base = readFilters(sp(`competitor=${ID1}&children=0&quality=720p`))
  const f = defaultRangeFilters(base, '2026-11-26')
  assert.equal(f.to, '2026-11-26')
  assert.equal(f.from, '2026-10-28')
  assert.deepEqual({ ...f, from: '', to: '' }, { ...base, from: '', to: '' })
  // 跨年
  assert.equal(defaultRangeFilters(base, '2027-01-10').from, '2026-12-12')
})

test('readFilters 上限：competitor 最多取前 50 个有效不重复的，超出丢掉（与接口上限一致，不会回 400）', () => {
  const ids = Array.from({ length: 60 }, (_, i) => `${String(i).padStart(8, '0')}-1111-4111-8111-111111111111`)
  const f = readFilters(sp(ids.map((id) => `competitor=${id}`).join('&')))
  assert.equal(f.competitorIds.length, 50)
  assert.deepEqual(f.competitorIds, ids.slice(0, 50))
  // 先丢非法与重复，再数：前面混着垃圾也还是取前 50 个有效的
  const noisy = readFilters(sp(['competitor=zzz', `competitor=${ids[0]}`, ...ids.map((id) => `competitor=${id}`)].join('&')))
  assert.deepEqual(noisy.competitorIds, ids.slice(0, 50))
  assert.equal(toQuery(f).getAll('competitor').length, 50)
})

test('readFilters 上限：quality 去重后最多取前 20 个', () => {
  const raw = Array.from({ length: 30 }, (_, i) => `quality=${400 + i * 10}p`)
  const f = readFilters(sp(raw.join('&')))
  assert.equal(f.qualities.length, 20)
  assert.equal(toQuery(f).getAll('quality').length, 20)
  const dup = readFilters(sp([...raw, ...raw].join('&')))
  assert.equal(dup.qualities.length, 20)
})

const dr = (search: string, today = '2026-11-26') => {
  const rec: Record<string, string | string[]> = {}
  for (const [k, v] of new URLSearchParams(search)) {
    const prev = rec[k]
    rec[k] = prev === undefined ? v : Array.isArray(prev) ? [...prev, v] : [prev, v]
  }
  return defaultRangeRedirectTarget('zh', rec, today)
}

test('defaultRangeRedirectTarget：from / to 都没有时补最近 30 天，保留语言前缀与其它参数', () => {
  assert.equal(dr(''), '/zh/competitors/shots?from=2026-10-28&to=2026-11-26')
  const target = dr(`competitor=${ID1}&competitor=${ID2}&children=0&quality=720p&foo=bar`)
  assert.ok(target)
  const [path, qs] = target.split('?')
  assert.equal(path, '/zh/competitors/shots')
  const q = new URLSearchParams(qs)
  assert.deepEqual(q.getAll('competitor'), [ID1, ID2])
  assert.equal(q.get('children'), '0')
  assert.deepEqual(q.getAll('quality'), ['720p'])
  assert.equal(q.get('foo'), 'bar')
  assert.equal(q.get('from'), '2026-10-28')
  assert.equal(q.get('to'), '2026-11-26')
})

test('defaultRangeRedirectTarget：from 或 to 任一出现（含空串 = 不限）都不跳转', () => {
  assert.equal(dr('from='), null)
  assert.equal(dr('to=2026-11-26'), null)
  assert.equal(dr('from=&to='), null)
  assert.equal(dr('from=2026-11-01'), null)
})

test('defaultRangeRedirectTarget：不会循环（目标再喂回去不再跳转），与客户端默认范围同一个函数', () => {
  const target = dr(`competitor=${ID1}`)
  assert.ok(target)
  assert.equal(dr(target.split('?')[1]), null)
  const q = new URLSearchParams(target.split('?')[1])
  const viaClient = defaultRangeFilters(readFilters(sp(`competitor=${ID1}`)), '2026-11-26')
  assert.deepEqual([q.get('from'), q.get('to')], [viaClient.from, viaClient.to])
})

test('defaultRangeRedirectTarget：locale 做 URL 转义，数组 / 缺省值的 searchParams 都能处理', () => {
  assert.equal(defaultRangeRedirectTarget('en', { a: undefined, b: ['1', '2'] }, '2026-11-26'),
    '/en/competitors/shots?b=1&b=2&from=2026-10-28&to=2026-11-26')
  assert.equal(defaultRangeRedirectTarget('a/b', {}, '2026-11-26'), '/a%2Fb/competitors/shots?from=2026-10-28&to=2026-11-26')
})
