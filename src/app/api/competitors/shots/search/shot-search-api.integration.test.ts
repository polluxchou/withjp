import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createShotSearchHandler,
  createShotSearchService,
  type ShotSearchDb,
  type ShotSearchHandlerDeps,
  type ShotSearchPage,
} from '../../../../../lib/competitors/shotSearchService.ts'
import { SHOT_SEARCH_PAGE_SIZE, decodeCursor, encodeCursor, expandCompetitorIds } from '../../../../../lib/competitors/shotSearchQuery.ts'
import { COMPETITORS_SCOPE, scopeAllows } from '../../../../../lib/auth/access-scope.ts'
import { compare, evalExpr } from '../../../../../lib/competitors/postgrestOrFake.ts'
import { liveSpansOf, type LiveSpan } from '../../../../../lib/competitors/liveSessions.ts'
import { assignSessions } from '../../../../../lib/competitors/shotSessions.ts'

// ============================================================
// 覆盖范围：GET /api/competitors/shots/search 的服务与处理函数。
//   1. 未登录 401（不查库）；受限帐号（access_scope=competitors）200；别的受限范围 403
//   2. 参数非法 / 游标非法 → 400，不查库
//   3. 日期范围：设了 from 或 to 就不返回 shot_on 为空的行，都没设则包含
//   4. 清晰度过滤：unknown = quality_tier 为空；单独、与具体档位混选
//   5. 主播展开：主账号连同子账号；children=0 只查自己；不限主播不加 competitor_id 过滤
//   6. 游标翻页：130 行（同一天多张、同一 captured_at 并列、captured_at 为空、shot_on 为空、
//      微秒时间戳）连续翻页，拼起来恰好等于全集、无重复；下一页游标 = 最后一行库里读回的原样值
//   7. 任何一条查询失败 → db_error（500），不返回半页
//   8. 场次：只拿导入场次（history）算；没有导入场次的截图按自己的开播时刻归类
//   9. listCompetitorOptions
//
// 没有真库：下面的 FakeDb 是 PostgREST 查询构造器的内存替身，按真实语义执行
// order（含 nullsFirst）、gte/lte/in/is、range/limit，以及 .or() 串（直接解释 cursorFilter 产出的串，
// 多次 .or() 之间是 AND，与 postgrest-js 重复 append `or` 参数一致）。
// 它只能证明「我们发出的查询在 PostgREST 语义下是对的」；引号时间戳语法本身（captured_at.eq."…"）
// 是否被真 PostgREST 接受，需要在真库上核对一次。
// ============================================================

// ---------- FakeDb ----------

type Row = Record<string, unknown>
type Tables = Record<string, Row[]>

interface OrderSpec {
  col: string
  ascending: boolean
  nullsFirst: boolean
}

interface QueryLog {
  table: string
  select: string
  ors: string[]
  limit: number | null
  range: [number, number] | null
  orders: OrderSpec[]
  filters: string[]
  /** 本条查询实际返回的行（失败时为 null）。 */
  returned: Row[] | null
}

class FakeQuery implements PromiseLike<{ data: Row[] | null; error: { message: string } | null }> {
  private preds: ((r: Row) => boolean)[] = []
  private orders: OrderSpec[] = []
  private limitN: number | null = null
  private rangeArgs: [number, number] | null = null
  log: QueryLog
  private rows: Row[]
  private failure: string | null

  constructor(rows: Row[], failure: string | null, table: string) {
    this.rows = rows
    this.failure = failure
    this.log = { table, select: '', ors: [], limit: null, range: null, orders: this.orders, filters: [], returned: null }
  }

  select(cols: string) {
    this.log.select = cols
    return this
  }
  in(col: string, values: unknown[]) {
    this.log.filters.push(`${col} in ${values.length}`)
    this.preds.push((r) => r[col] !== null && r[col] !== undefined && values.includes(r[col]))
    return this
  }
  eq(col: string, value: unknown) {
    this.log.filters.push(`${col} = ${String(value)}`)
    this.preds.push((r) => r[col] === value)
    return this
  }
  gte(col: string, value: string) {
    this.log.filters.push(`${col} >= ${value}`)
    this.preds.push((r) => r[col] !== null && r[col] !== undefined && compare(col, r[col], value) >= 0)
    return this
  }
  lte(col: string, value: string) {
    this.log.filters.push(`${col} <= ${value}`)
    this.preds.push((r) => r[col] !== null && r[col] !== undefined && compare(col, r[col], value) <= 0)
    return this
  }
  is(col: string, value: null) {
    assert.equal(value, null)
    this.log.filters.push(`${col} is null`)
    this.preds.push((r) => r[col] === null || r[col] === undefined)
    return this
  }
  or(expr: string) {
    this.log.ors.push(expr)
    this.preds.push((r) => evalExpr(`or(${expr})`, r))
    return this
  }
  order(col: string, opts: { ascending?: boolean; nullsFirst?: boolean } = {}) {
    const ascending = opts.ascending ?? true
    // PostgreSQL 默认：升序空值排后，降序空值排前；postgrest-js 不传 nullsFirst 就不带 nulls 参数。
    this.orders.push({ col, ascending, nullsFirst: opts.nullsFirst ?? !ascending })
    return this
  }
  limit(n: number) {
    this.limitN = n
    this.log.limit = n
    return this
  }
  range(from: number, to: number) {
    this.rangeArgs = [from, to]
    this.log.range = [from, to]
    return this
  }

  private run(): { data: Row[] | null; error: { message: string } | null } {
    if (this.failure) return { data: null, error: { message: this.failure } }
    let out = this.rows.filter((r) => this.preds.every((p) => p(r)))
    out = [...out].sort((a, b) => {
      for (const o of this.orders) {
        const x = a[o.col] ?? null
        const y = b[o.col] ?? null
        if (x === null && y === null) continue
        if (x === null) return o.nullsFirst ? -1 : 1
        if (y === null) return o.nullsFirst ? 1 : -1
        const c = compare(o.col, x, y)
        if (c !== 0) return o.ascending ? c : -c
      }
      return 0
    })
    if (this.rangeArgs) out = out.slice(this.rangeArgs[0], this.rangeArgs[1] + 1)
    if (this.limitN !== null) out = out.slice(0, this.limitN)
    this.log.returned = out
    return { data: out, error: null }
  }

  then<A, B>(
    onfulfilled?: ((v: { data: Row[] | null; error: { message: string } | null }) => A | PromiseLike<A>) | null,
    onrejected?: ((e: unknown) => B | PromiseLike<B>) | null,
  ): PromiseLike<A | B> {
    return Promise.resolve(this.run()).then(onfulfilled, onrejected)
  }
}

function makeDb(tables: Tables, failing: Record<string, string> = {}) {
  const queries: QueryLog[] = []
  const db = {
    from(table: string) {
      const q = new FakeQuery(tables[table] ?? [], failing[table] ?? null, table)
      queries.push(q.log)
      return q
    },
  }
  return { db: db as unknown as ShotSearchDb, queries }
}

// ---------- 数据 ----------

const uid = (prefix: string, n: number) => `${prefix}-0000-4000-8000-${String(n).padStart(12, '0')}`
const PARENT = uid('aaaaaaaa', 1)
const CHILD = uid('aaaaaaaa', 2)
const LONE = uid('aaaaaaaa', 3)

const COMPETITORS = [
  { id: PARENT, handle: 'parent.main', display_name: 'Parent', parent_id: null, region: 'JP' },
  { id: CHILD, handle: 'parent.sub', display_name: null, parent_id: PARENT, region: 'JP' },
  { id: LONE, handle: 'lone.one', display_name: 'Lone', parent_id: null, region: null },
]

function shot(n: number, over: Row = {}): Row {
  return {
    id: uid('bbbbbbbb', n),
    competitor_id: PARENT,
    image_url: `https://x/${n}.webp`,
    shot_on: '2026-11-02',
    tag: null,
    caption: '',
    sort_order: 0,
    created_at: '2026-11-02T00:00:00+00:00',
    viewer_count: null,
    stream_started_at: null,
    captured_at: null,
    quality_tier: null,
    quality_auto: null,
    created_by: null,
    uploader: null,
    ...over,
  }
}

/** 130 行：覆盖同一天多张、captured_at 并列、captured_at 为空、shot_on 为空、微秒、多账号、多档位。 */
function bigDataset(): Row[] {
  const rows: Row[] = []
  const tiers = ['original', '720p', '540p', '360p', null]
  let n = 1
  // 11-01..11-05，每天 20 张，其中：4 张同一 captured_at（并列），3 张 captured_at 为空，其余带微秒的不同时刻
  for (let d = 1; d <= 5; d++) {
    const day = `2026-11-0${d}`
    for (let k = 0; k < 20; k++) {
      let captured: string | null
      if (k < 4) captured = `${day}T10:00:00+00:00`
      else if (k < 7) captured = null
      else captured = `${day}T11:${String(k).padStart(2, '0')}:00.${String(100000 + k * 7).padStart(6, '0')}+00:00`
      rows.push(shot(n, { shot_on: day, captured_at: captured, competitor_id: k % 2 ? CHILD : PARENT, quality_tier: tiers[k % 5] }))
      n++
    }
  }
  // 无 shot_on：30 张，一半 captured_at 为空、一半并列
  for (let k = 0; k < 30; k++) {
    rows.push(shot(n, { shot_on: null, captured_at: k % 2 ? null : '2026-10-29T08:00:00+00:00', competitor_id: LONE, quality_tier: tiers[k % 5] }))
    n++
  }
  assert.equal(rows.length, 130)
  return rows
}

/** 与数据库一致的全序：shot_on 降序、captured_at 降序（均空值排后）、id 降序。 */
function expectedOrder(rows: Row[]): string[] {
  const desc = (col: string, a: Row, b: Row) => {
    const x = a[col] as string | null
    const y = b[col] as string | null
    if (x === y) return 0
    if (x === null) return 1
    if (y === null) return -1
    return -compare(col, x, y)
  }
  return [...rows]
    .sort((a, b) => desc('shot_on', a, b) || desc('captured_at', a, b) || compare('id', b.id, a.id))
    .map((r) => r.id as string)
}

// ---------- handler 装配 ----------

type Auth = ShotSearchHandlerDeps['authGuard']
const authAs = (scope: string | null | 'anon'): Auth => async () => {
  if (scope === 'anon') return { ok: false, status: 401, body: { error: 'Unauthorized' } }
  // 与 authGuard({ allowScope: COMPETITORS_SCOPE }) 同一判定函数
  return scopeAllows(scope, COMPETITORS_SCOPE) ? { ok: true } : { ok: false, status: 403, body: { data: null, error: 'Forbidden' } }
}

function setup(tables: Tables, opts: { scope?: string | null | 'anon'; failing?: Record<string, string> } = {}) {
  const { db, queries } = makeDb(tables, opts.failing)
  const service = createShotSearchService(db)
  let searches = 0
  const handler = createShotSearchHandler({
    authGuard: authAs(opts.scope === undefined ? null : opts.scope),
    search: async (f, c) => {
      searches += 1
      return service.searchShots(f, c)
    },
  })
  const get = (qs = '') => handler(new Request(`http://localhost/api/competitors/shots/search${qs ? `?${qs}` : ''}`))
  return { get, service, queries, searchCount: () => searches }
}

const pageOf = (body: unknown) => (body as { data: ShotSearchPage }).data
const idsOf = (p: ShotSearchPage) => p.shots.map((s) => s.id)

// ---------- 1. 鉴权 ----------

test('未登录 → 401，不查库', async () => {
  const t = setup({ competitor_shots: bigDataset() }, { scope: 'anon' })
  const r = await t.get()
  assert.equal(r.status, 401)
  assert.equal(t.searchCount(), 0)
  assert.equal(t.queries.length, 0)
})

test('受限帐号（access_scope=competitors）→ 200', async () => {
  const t = setup({ competitor_shots: [shot(1)], competitors: COMPETITORS }, { scope: COMPETITORS_SCOPE })
  const r = await t.get()
  assert.equal(r.status, 200)
  assert.equal(pageOf(r.body).shots.length, 1)
  assert.equal((r.body as { error: unknown }).error, null)
})

test('别的受限范围 → 403，不查库', async () => {
  const t = setup({ competitor_shots: [shot(1)] }, { scope: 'finance-only' })
  const r = await t.get()
  assert.equal(r.status, 403)
  assert.equal(t.queries.length, 0)
})

// ---------- 2. 参数 ----------

test('非法游标 → 400，不查库', async () => {
  const t = setup({ competitor_shots: [shot(1)] })
  const r = await t.get('cursor=%%%garbage')
  assert.equal(r.status, 400)
  assert.equal((r.body as { data: unknown }).data, null)
  assert.equal(t.queries.length, 0)
})

for (const qs of ['competitor=not-a-uuid', 'from=2026-02-30', 'from=2026-11-10&to=2026-11-01', 'quality=4k', 'children=maybe']) {
  test(`非法参数 ${qs} → 400，不查库`, async () => {
    const t = setup({ competitor_shots: [shot(1)] })
    const r = await t.get(qs)
    assert.equal(r.status, 400)
    assert.equal(t.queries.length, 0)
  })
}

// ---------- 3. 日期范围 ----------

const DATE_ROWS = (): Row[] => [
  shot(1, { shot_on: '2026-11-03', captured_at: '2026-11-03T01:00:00+00:00' }),
  shot(2, { shot_on: '2026-11-02', captured_at: '2026-11-02T01:00:00+00:00' }),
  shot(3, { shot_on: '2026-11-01', captured_at: '2026-11-01T01:00:00+00:00' }),
  shot(4, { shot_on: null, captured_at: '2026-10-30T01:00:00+00:00' }),
  shot(5, { shot_on: null, captured_at: null }),
]

test('没设日期范围：包含 shot_on 为空的行（排在最后）', async () => {
  const t = setup({ competitor_shots: DATE_ROWS() })
  const p = pageOf((await t.get()).body)
  assert.deepEqual(idsOf(p), [1, 2, 3, 4, 5].map((n) => uid('bbbbbbbb', n)))
})

test('from 与 to 都设：闭区间，不返回 shot_on 为空的行', async () => {
  const t = setup({ competitor_shots: DATE_ROWS() })
  const p = pageOf((await t.get('from=2026-11-01&to=2026-11-02')).body)
  assert.deepEqual(idsOf(p), [2, 3].map((n) => uid('bbbbbbbb', n)))
})

test('只设 from 或只设 to 也不返回 shot_on 为空的行', async () => {
  const t = setup({ competitor_shots: DATE_ROWS() })
  const onlyFrom = pageOf((await t.get('from=2026-11-02')).body)
  assert.deepEqual(idsOf(onlyFrom), [1, 2].map((n) => uid('bbbbbbbb', n)))
  const onlyTo = pageOf((await t.get('to=2026-11-02')).body)
  assert.deepEqual(idsOf(onlyTo), [2, 3].map((n) => uid('bbbbbbbb', n)))
})

// ---------- 4. 清晰度 ----------

const QUALITY_ROWS = (): Row[] => [
  shot(1, { shot_on: '2026-11-05', quality_tier: 'original', quality_auto: false }),
  shot(2, { shot_on: '2026-11-04', quality_tier: '720p', quality_auto: true }),
  shot(3, { shot_on: '2026-11-03', quality_tier: null }),
  shot(4, { shot_on: '2026-11-02', quality_tier: '540p', quality_auto: false }),
  shot(5, { shot_on: '2026-11-01', quality_tier: null }),
]
const q = (n: number[]) => n.map((x) => uid('bbbbbbbb', x))

test('quality=unknown 只返回档位为空的行', async () => {
  const t = setup({ competitor_shots: QUALITY_ROWS() })
  assert.deepEqual(idsOf(pageOf((await t.get('quality=unknown')).body)), q([3, 5]))
})

test('quality 选具体档位：只返回这些档位，不含档位为空的行', async () => {
  const t = setup({ competitor_shots: QUALITY_ROWS() })
  assert.deepEqual(idsOf(pageOf((await t.get('quality=720p&quality=original')).body)), q([1, 2]))
})

test('quality 混选 unknown 与具体档位：并集', async () => {
  const t = setup({ competitor_shots: QUALITY_ROWS() })
  assert.deepEqual(idsOf(pageOf((await t.get('quality=unknown&quality=540p')).body)), q([3, 4, 5]))
})

test('quality 认带帧率的档位（1080p60 / 720p60），与 720p 互不混淆', async () => {
  const t = setup({
    competitor_shots: [
      shot(1, { shot_on: '2026-11-05', quality_tier: '1080p60' }),
      shot(2, { shot_on: '2026-11-04', quality_tier: '720p60' }),
      shot(3, { shot_on: '2026-11-03', quality_tier: '720p' }),
      shot(4, { shot_on: '2026-11-02', quality_tier: null }),
    ],
  })
  assert.deepEqual(idsOf(pageOf((await t.get('quality=1080p60')).body)), q([1]))
  assert.deepEqual(idsOf(pageOf((await t.get('quality=720p')).body)), q([3]))
  assert.deepEqual(idsOf(pageOf((await t.get('quality=720P60&quality=unknown')).body)), q([2, 4]))
})

test('迁移前的行没有 quality 两列（undefined）：检索结果在边界处补成 null，界面不会拿到 undefined', async () => {
  const legacy = shot(1, { shot_on: '2026-11-05' })
  delete legacy.quality_tier
  delete legacy.quality_auto
  const t = setup({ competitor_shots: [legacy] })
  const page = pageOf((await t.get('')).body)
  assert.equal(page.shots[0].quality_tier, null)
  assert.equal(page.shots[0].quality_auto, null)
})

test('quality 格式不对 → 400 invalid quality', async () => {
  const t = setup({ competitor_shots: QUALITY_ROWS() })
  for (const bad of ['4k', 'auto', '0p', '12345p']) {
    const r = await t.get(`quality=${bad}`)
    assert.equal(r.status, 400, bad)
  }
})

test('清晰度过滤与游标同时存在时是 AND（两次 .or() 都生效）', async () => {
  const rows = [
    shot(1, { shot_on: '2026-11-05', quality_tier: null }),
    shot(2, { shot_on: '2026-11-04', quality_tier: '720p' }),
    shot(3, { shot_on: '2026-11-03', quality_tier: null }),
    shot(4, { shot_on: '2026-11-02', quality_tier: '720p' }),
  ]
  const t = setup({ competitor_shots: rows })
  const cursor = encodeCursor({ shotOn: '2026-11-04', capturedAt: null, id: uid('bbbbbbbb', 2) })
  const p = pageOf((await t.get(`quality=unknown&cursor=${cursor}`)).body)
  assert.deepEqual(idsOf(p), q([3]))
})

// ---------- 5. 主播展开 ----------

const COMP_ROWS = (): Row[] => [
  shot(1, { shot_on: '2026-11-04', competitor_id: PARENT }),
  shot(2, { shot_on: '2026-11-03', competitor_id: CHILD }),
  shot(3, { shot_on: '2026-11-02', competitor_id: LONE }),
]

test('选主账号默认连同子账号', async () => {
  const t = setup({ competitor_shots: COMP_ROWS(), competitors: COMPETITORS })
  assert.deepEqual(idsOf(pageOf((await t.get(`competitor=${PARENT}`)).body)), q([1, 2]))
})

test('children=0 只查所选账号自己', async () => {
  const t = setup({ competitor_shots: COMP_ROWS(), competitors: COMPETITORS })
  assert.deepEqual(idsOf(pageOf((await t.get(`competitor=${PARENT}&children=0`)).body)), q([1]))
})

test('不限主播：不查竞品表，也不加 competitor_id 过滤', async () => {
  const t = setup({ competitor_shots: COMP_ROWS(), competitors: COMPETITORS })
  const p = pageOf((await t.get()).body)
  assert.equal(p.shots.length, 3)
  assert.ok(!t.queries.some((x) => x.table === 'competitors'))
  assert.ok(!t.queries.some((x) => x.table === 'competitor_shots' && x.filters.some((f) => f.startsWith('competitor_id'))))
})

/** 一个主账号 + n 个子账号。 */
function familyOf(n: number): { id: string; handle: string; display_name: string | null; parent_id: string | null; region: string | null }[] {
  const rows: { id: string; handle: string; display_name: string | null; parent_id: string | null; region: string | null }[] = [
    { id: PARENT, handle: 'p', display_name: null, parent_id: null, region: null },
  ]
  for (let i = 0; i < n; i++) rows.push({ id: uid('cccccccc', i + 1), handle: `c${i}`, display_name: null, parent_id: PARENT, region: null })
  return rows
}

test('competitor 参数 50 个放行、51 个 → 400 too many competitors，不查库', async () => {
  const ids = (n: number) => Array.from({ length: n }, (_, i) => `competitor=${uid('dddddddd', i + 1)}`).join('&')
  const a = setup({ competitor_shots: [shot(1)], competitors: [] })
  assert.equal((await a.get(ids(50))).status, 200)

  const b = setup({ competitor_shots: [shot(1)], competitors: [] })
  const r = await b.get(ids(51))
  assert.equal(r.status, 400)
  assert.deepEqual(r.body, { data: null, error: 'too many competitors' })
  assert.equal(b.queries.length, 0)
})

test('展开子账号后 300 个放行、301 个 → 400 too many accounts，不发超长 in() 查询', async () => {
  const ok = setup({ competitor_shots: [shot(1)], competitors: familyOf(299) })
  const r1 = await ok.get(`competitor=${PARENT}`)
  assert.equal(r1.status, 200)
  const shotsQ = ok.queries.find((x) => x.table === 'competitor_shots')!
  assert.deepEqual(shotsQ.filters.filter((f) => f.startsWith('competitor_id')), ['competitor_id in 300'])

  const over = setup({ competitor_shots: [shot(1)], competitors: familyOf(300) })
  const r2 = await over.get(`competitor=${PARENT}`)
  assert.equal(r2.status, 400)
  assert.deepEqual(r2.body, { data: null, error: 'too many accounts' })
  assert.ok(!over.queries.some((x) => x.table === 'competitor_shots'), '超限后不应再查截图')

  // children=0 不展开，不受这条限制
  const noKids = setup({ competitor_shots: [shot(1)], competitors: familyOf(300) })
  assert.equal((await noKids.get(`competitor=${PARENT}&children=0`)).status, 200)
})

// 展开子账号只读「以所选账号为 parent_id」的行，不再每页整表读取竞品表；
// 展开结果必须与旧做法（读全表再 expandCompetitorIds）逐个一致。
type CompRow = { id: string; handle: string; display_name: string | null; parent_id: string | null; region: string | null }

/** 固定种子的伪随机：主账号、子账号、孙账号（库里不该有，但旧展开只看一层，新做法也必须只看一层）、无关账号混在一起。 */
function messyCompetitors(n: number): CompRow[] {
  let seed = 12345
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)
  const rows: CompRow[] = []
  for (let i = 0; i < n; i++) {
    const parent = i < 8 || rnd() < 0.2 ? null : rows[Math.floor(rnd() * rows.length)].id
    rows.push({ id: uid('eeeeeeee', i + 1), handle: `h${i}`, display_name: null, parent_id: parent, region: null })
  }
  return rows
}

test('展开子账号：只按 parent_id in (所选) 读竞品表，且展开结果与整表展开逐个一致', async () => {
  const comps = messyCompetitors(55)
  const shots = comps.map((c, i) => shot(i + 1, { competitor_id: c.id, shot_on: '2026-11-02' }))
  const selections = [[comps[0].id], [comps[0].id, comps[3].id, comps[5].id], [comps[20].id], [comps[1].id, comps[40].id], [uid('ffffffff', 1)]]
  for (const sel of selections) {
    const t = setup({ competitor_shots: shots, competitors: comps })
    const r = await t.get(sel.map((id) => `competitor=${id}`).join('&'))
    assert.equal(r.status, 200)
    const got = pageOf(r.body).shots.map((x) => x.competitor_id).sort()
    const expected = expandCompetitorIds(sel, comps, true).filter((id) => comps.some((c) => c.id === id)).sort()
    assert.deepEqual(got, expected)
    const compQueries = t.queries.filter((x) => x.table === 'competitors')
    assert.ok(compQueries.length > 0)
    for (const cq of compQueries) assert.deepEqual(cq.filters, [`parent_id in ${sel.length}`])
  }
})

test('展开后 300 个的上限与整表展开口径一致（多个主账号合计）', async () => {
  const P2 = uid('aaaaaaaa', 9)
  const kids = (parent: string, n: number, base: number): CompRow[] =>
    Array.from({ length: n }, (_, i) => ({ id: uid('cccccccc', base + i), handle: `k${base + i}`, display_name: null, parent_id: parent, region: null }))
  const mk = (n1: number, n2: number): CompRow[] => [
    { id: PARENT, handle: 'p', display_name: null, parent_id: null, region: null },
    { id: P2, handle: 'p2', display_name: null, parent_id: null, region: null },
    ...kids(PARENT, n1, 1),
    ...kids(P2, n2, 1000),
    ...kids(LONE, 50, 2000), // 别人家的子账号，不该被展开进来
  ]
  const sel = `competitor=${PARENT}&competitor=${P2}`
  for (const [n1, n2, expectOk] of [[149, 149, true], [150, 149, false]] as const) {
    const comps = mk(n1, n2)
    const full = expandCompetitorIds([PARENT, P2], comps, true)
    assert.equal(full.length <= 300, expectOk)
    const t = setup({ competitor_shots: [shot(1)], competitors: comps })
    const r = await t.get(sel)
    assert.equal(r.status, expectOk ? 200 : 400)
    if (expectOk) {
      assert.deepEqual(t.queries.find((x) => x.table === 'competitor_shots')!.filters.filter((f) => f.startsWith('competitor_id')), [`competitor_id in ${full.length}`])
    } else {
      assert.deepEqual(r.body, { data: null, error: 'too many accounts' })
    }
  }
})

// ---------- 6. 翻页 ----------

test('排序与取数：按全序、多取 1 行、游标过滤走 cursorFilter', async () => {
  const t = setup({ competitor_shots: bigDataset() })
  const r1 = pageOf((await t.get()).body)
  const first = t.queries.find((x) => x.table === 'competitor_shots')!
  assert.equal(first.limit, SHOT_SEARCH_PAGE_SIZE + 1)
  // id 是主键，不会为空，nullsFirst 无意义，只核对列与方向
  assert.deepEqual(
    first.orders.map((o) => (o.col === 'id' ? { col: o.col, ascending: o.ascending } : o)),
    [
      { col: 'shot_on', ascending: false, nullsFirst: false },
      { col: 'captured_at', ascending: false, nullsFirst: false },
      { col: 'id', ascending: false },
    ],
  )
  assert.deepEqual(first.ors, [], '第一页没有游标，不应有 or 过滤')
  assert.ok(r1.nextCursor)
  await t.get(`cursor=${r1.nextCursor}`)
  const second = t.queries.filter((x) => x.table === 'competitor_shots')[1]
  assert.equal(second.ors.length, 1)
  assert.match(second.ors[0], /^shot_on\.lt\.\d{4}-\d{2}-\d{2},/)
})

test('连续翻页 130 行：拼起来恰好等于全集，无重复，顺序正确', async () => {
  const data = bigDataset()
  const t = setup({ competitor_shots: data })
  const got: string[] = []
  const sizes: number[] = []
  let cursor: string | null = null
  for (let guard = 0; guard < 10; guard++) {
    const r = await t.get(cursor ? `cursor=${cursor}` : '')
    assert.equal(r.status, 200)
    const p = pageOf(r.body)
    sizes.push(p.shots.length)
    got.push(...idsOf(p))
    cursor = p.nextCursor
    if (!cursor) break
  }
  assert.deepEqual(sizes, [60, 60, 10])
  assert.equal(new Set(got).size, 130, '有重复')
  assert.deepEqual(got, expectedOrder(data))
})

test('刚好一页（60 行）：nextCursor 为 null；61 行才有下一页', async () => {
  const exactly = Array.from({ length: SHOT_SEARCH_PAGE_SIZE }, (_, i) => shot(i + 1, { shot_on: '2026-11-02' }))
  const a = setup({ competitor_shots: exactly })
  const pa = pageOf((await a.get()).body)
  assert.equal(pa.shots.length, 60)
  assert.equal(pa.nextCursor, null)

  const b = setup({ competitor_shots: [...exactly, shot(99, { shot_on: '2026-11-01' })] })
  const pb = pageOf((await b.get()).body)
  assert.equal(pb.shots.length, 60)
  assert.ok(pb.nextCursor)
})

test('下一页游标 = 最后一张返回行库里读回的原样值（微秒不丢）', async () => {
  const rows: Row[] = Array.from({ length: SHOT_SEARCH_PAGE_SIZE + 1 }, (_, i) =>
    shot(i + 1, { shot_on: '2026-11-02', captured_at: `2026-11-02T10:00:00.${String(999000 - i).padStart(6, '0')}+00:00` }),
  )
  const t = setup({ competitor_shots: rows })
  const p = pageOf((await t.get()).body)
  const last = p.shots[p.shots.length - 1]
  assert.equal(p.shots.length, 60)
  assert.deepEqual(decodeCursor(p.nextCursor!), { shotOn: '2026-11-02', capturedAt: last.captured_at, id: last.id })
  assert.match(last.captured_at!, /\.\d{6}\+00:00$/)
})

test('游标指向 shot_on 为空段：继续翻完空值段', async () => {
  const rows = [
    shot(1, { shot_on: null, captured_at: '2026-10-01T00:00:00+00:00' }),
    shot(2, { shot_on: null, captured_at: null }),
    shot(3, { shot_on: null, captured_at: null }),
  ]
  const t = setup({ competitor_shots: rows })
  const cursor = encodeCursor({ shotOn: null, capturedAt: null, id: uid('bbbbbbbb', 3) })
  assert.deepEqual(idsOf(pageOf((await t.get(`cursor=${cursor}`)).body)), q([2]))
})

// ---------- 7. 失败不返回半页 ----------

test('截图查询失败 → 500 db_error', async () => {
  const t = setup({ competitor_shots: [shot(1)] }, { failing: { competitor_shots: 'boom' } })
  const r = await t.get()
  assert.equal(r.status, 500)
  assert.equal((r.body as { data: unknown }).data, null)
})

test('竞品表查询失败（要展开主账号时）→ 500，不查截图', async () => {
  const t = setup({ competitor_shots: [shot(1)], competitors: COMPETITORS }, { failing: { competitors: 'boom' } })
  const r = await t.get(`competitor=${PARENT}`)
  assert.equal(r.status, 500)
  assert.ok(!t.queries.some((x) => x.table === 'competitor_shots'))
})

test('开播记录查询失败 → 500，不返回没带场次的半页', async () => {
  const t = setup(
    { competitor_shots: [shot(1, { stream_started_at: '2026-11-02T10:00:00+00:00' })], competitor_live_sessions: [] },
    { failing: { competitor_live_sessions: 'boom' } },
  )
  const r = await t.get()
  assert.equal(r.status, 500)
  assert.equal((r.body as { data: unknown }).data, null)
})

test('服务抛出意外异常 → 500，不外泄', async () => {
  const handler = createShotSearchHandler({
    authGuard: authAs(null),
    search: async () => {
      throw new Error('kaboom')
    },
  })
  const r = await handler(new Request('http://localhost/x'))
  assert.equal(r.status, 500)
  assert.deepEqual(r.body, { data: null, error: 'internal_error' })
})

// ---------- 8. 场次 ----------

test('场次：命中导入场次的截图并入该场，带标题与点赞；没命中的按自己的开播时刻', async () => {
  const sessions = [
    {
      id: 's1',
      competitor_id: PARENT,
      started_at: '2026-11-02T10:00:00+00:00',
      ended_at: '2026-11-02T12:00:00+00:00',
      title: '夜场',
      likes: 1234,
    },
    // 别的账号的导入场次不会串到 PARENT 的截图上
    {
      id: 's2',
      competitor_id: CHILD,
      started_at: '2026-11-02T10:00:00+00:00',
      ended_at: '2026-11-02T12:00:00+00:00',
      title: '别人的',
      likes: 1,
    },
  ]
  const rows = [
    shot(1, { stream_started_at: '2026-11-02T10:00:20+00:00', captured_at: '2026-11-02T10:30:00+00:00' }),
    shot(2, { stream_started_at: '2026-11-02T10:00:20+00:00', captured_at: '2026-11-02T10:10:00+00:00' }),
    shot(3, { shot_on: '2026-11-01', stream_started_at: '2026-11-01T03:00:00+00:00', captured_at: '2026-11-01T03:10:00+00:00' }),
    shot(4, { shot_on: '2026-11-01', stream_started_at: null, captured_at: null }),
  ]
  const t = setup({ competitor_shots: rows, competitor_live_sessions: sessions })
  const p = pageOf((await t.get()).body)
  const byId = Object.fromEntries(p.shots.map((s) => [s.id, s]))
  const hitKey = `${PARENT}|2026-11-02T10:00:00.000Z`
  assert.equal(byId[uid('bbbbbbbb', 1)].session_key, hitKey)
  assert.equal(byId[uid('bbbbbbbb', 2)].session_key, hitKey)
  assert.equal(p.sessions[hitKey].title, '夜场')
  assert.equal(p.sessions[hitKey].likes, 1234)
  assert.equal(p.sessions[hitKey].approxEnd, false)
  // 没有导入场次：按自己的开播时刻成场（推断下播）
  const own = byId[uid('bbbbbbbb', 3)].session_key
  assert.equal(own, `${PARENT}|2026-11-01T03:00:00.000Z`)
  assert.equal(p.sessions[own].approxEnd, true)
  // 没有开播时刻：未归场次，按日期
  assert.equal(byId[uid('bbbbbbbb', 4)].session_key, `${PARENT}|undated|2026-11-01`)
  // 只取了本页涉及的竞品的场次
  const live = t.queries.filter((x) => x.table === 'competitor_live_sessions')
  assert.equal(live.length, 1)
  // 窗口由本页截图的自报开播时刻（10:00:20、2026-11-01 03:00:00 两张）定：起点 − 10 分钟 到 终点 + 10 分钟
  assert.deepEqual(live[0].filters, ['competitor_id in 1', 'started_at <= 2026-11-02T10:10:20.000Z'])
})

test('场次只取与本页截图开播时刻窗口有交集的：边界上下各一条，归场结果与不设窗口时完全一致', async () => {
  const sess = (id: string, cid: string, start: string, end: string | null) => ({
    id,
    competitor_id: cid,
    started_at: start,
    ended_at: end,
    title: id,
    likes: 1,
  })
  // PARENT 页上自报开播时刻 10:00:20 ~ 10:30:00 → 窗口 [09:50:20, 10:40:00]（两端各留 10 分钟容差）
  // CHILD 页上自报开播时刻 10:00:20
  const rows = [
    shot(1, { competitor_id: PARENT, stream_started_at: '2026-11-02T10:00:20+00:00', captured_at: '2026-11-02T10:05:00+00:00' }),
    shot(2, { competitor_id: PARENT, stream_started_at: '2026-11-02T10:30:00+00:00', captured_at: '2026-11-02T10:31:00+00:00' }),
    shot(3, { competitor_id: CHILD, stream_started_at: '2026-11-02T10:00:20+00:00', captured_at: '2026-11-02T10:06:00+00:00' }),
    shot(4, { competitor_id: LONE, stream_started_at: null, captured_at: null }),
  ]
  const sessions = [
    sess('A-main', PARENT, '2026-11-02T10:00:00+00:00', '2026-11-02T12:00:00+00:00'),
    // 开播正好在窗口上沿 10:40:00：被取回；且 10:30:00 的截图恰在其容差下沿内，会并进这一场
    sess('B-upper-edge-in', PARENT, '2026-11-02T10:40:00+00:00', '2026-11-02T11:00:00+00:00'),
    // 开播晚 1 秒：取不回，也确实归不进去（10:30:00 < 10:40:01 − 10 分钟）
    sess('C-upper-edge-out', PARENT, '2026-11-02T10:40:01+00:00', '2026-11-02T11:30:00+00:00'),
    // CHILD：下播正好等于最早的开播时刻 → 仍属该场（上沿含）
    sess('D-ends-at-min', CHILD, '2026-11-02T08:00:00+00:00', '2026-11-02T10:00:20+00:00'),
    // 下播比最早的开播时刻早 1 秒：归不进去
    sess('E-ends-before-min', CHILD, '2026-11-02T08:00:00+00:00', '2026-11-02T10:00:19+00:00'),
    // 下播早于窗口下沿（09:50:20）：取不回
    sess('F-too-early', CHILD, '2026-11-02T07:00:00+00:00', '2026-11-02T09:50:19+00:00'),
    // 没有下播时刻：当作未结束，取回（归场判据要求有下播，故不会并进去，结果与不设窗口一致）
    sess('G-open-ended', PARENT, '2026-11-02T09:00:00+00:00', null),
    // 窗口很久以后的、别的日子的场次
    sess('H-next-day', PARENT, '2026-11-09T10:00:00+00:00', '2026-11-09T12:00:00+00:00'),
  ]
  const t = setup({ competitor_shots: rows, competitor_live_sessions: sessions })
  const p = pageOf((await t.get()).body)

  const liveQ = t.queries.filter((x) => x.table === 'competitor_live_sessions')
  assert.equal(liveQ.length, 1)
  assert.deepEqual(liveQ[0].filters, ['competitor_id in 3', 'started_at <= 2026-11-02T10:40:00.000Z'])
  assert.deepEqual(liveQ[0].ors, ['ended_at.is.null,ended_at.gte."2026-11-02T09:50:20.000Z",started_at.gte."2026-11-02T09:50:20.000Z"'])
  const fetched = (liveQ[0].returned ?? []).map((r) => r.title).sort()
  assert.deepEqual(fetched, ['A-main', 'B-upper-edge-in', 'D-ends-at-min', 'E-ends-before-min', 'G-open-ended'])

  // 等价性：同一页截图，拿「全部导入场次」不设窗口算出的归场，必须与服务按窗口取场次算出的逐张一致
  const allSpans = new Map<string, LiveSpan[]>()
  for (const cid of [PARENT, CHILD, LONE]) {
    const own = sessions.filter((x) => x.competitor_id === cid && x.ended_at !== null) as { started_at: string; ended_at: string; likes: number; title: string }[]
    allSpans.set(cid, liveSpansOf({ live_sessions: own, shots: null }).filter((s) => s.source === 'history'))
  }
  const unbounded = assignSessions(
    p.shots.map(({ session_key: _k, ...rest }) => rest),
    allSpans,
  )
  assert.deepEqual(p.shots.map((s) => s.session_key), unbounded.shots.map((s) => s.session_key))
  assert.deepEqual(p.sessions, unbounded.sessions)

  const byId = Object.fromEntries(p.shots.map((s) => [s.id, s.session_key]))
  assert.equal(byId[uid('bbbbbbbb', 2)], `${PARENT}|2026-11-02T10:40:00.000Z`, '落在 B 的容差内')
  assert.equal(byId[uid('bbbbbbbb', 1)], `${PARENT}|2026-11-02T10:00:00.000Z`)
  assert.equal(byId[uid('bbbbbbbb', 3)], `${CHILD}|2026-11-02T08:00:00.000Z`, 'D 下播恰好等于开播时刻，仍并入')
})

test('扩展上传的图没有自报开播：captured_at 落在导入场次内 → 并入该场（带标题与点赞），并按 captured_at 取场次', async () => {
  const sessions = [
    { id: 's1', competitor_id: PARENT, started_at: '2026-11-02T10:00:00+00:00', ended_at: '2026-11-02T12:00:00+00:00', title: '夜场', likes: 1234 },
    // 窗口之外的别的日子：不该被取回
    { id: 's2', competitor_id: PARENT, started_at: '2026-11-09T10:00:00+00:00', ended_at: '2026-11-09T12:00:00+00:00', title: '下周', likes: 1 },
  ]
  const rows = [
    // 扩展上传：只有 captured_at
    shot(1, { stream_started_at: null, captured_at: '2026-11-02T10:30:00+00:00' }),
    // 自报开播的老图，与上面同一场
    shot(2, { stream_started_at: '2026-11-02T10:00:20+00:00', captured_at: '2026-11-02T10:10:00+00:00' }),
    // 扩展上传，但 captured_at 在下播之后、没有别的场次可对 → 仍是未标开播
    shot(3, { stream_started_at: null, captured_at: '2026-11-02T13:00:00+00:00' }),
    // 两个时刻都没有 → 未标开播
    shot(4, { stream_started_at: null, captured_at: null }),
  ]
  const t = setup({ competitor_shots: rows, competitor_live_sessions: sessions })
  const p = pageOf((await t.get()).body)
  const byId = Object.fromEntries(p.shots.map((s) => [s.id, s.session_key]))
  const hitKey = `${PARENT}|2026-11-02T10:00:00.000Z`
  assert.equal(byId[uid('bbbbbbbb', 1)], hitKey)
  assert.equal(byId[uid('bbbbbbbb', 2)], hitKey)
  assert.equal(p.sessions[hitKey].title, '夜场')
  assert.equal(p.sessions[hitKey].likes, 1234)
  assert.equal(byId[uid('bbbbbbbb', 3)], `${PARENT}|undated|2026-11-02`)
  assert.equal(byId[uid('bbbbbbbb', 4)], `${PARENT}|undated|2026-11-02`)
  // 探针时刻 10:30:00、10:00:20、13:00:00 → 窗口 [09:50:20, 13:10:00]
  const liveQ = t.queries.filter((x) => x.table === 'competitor_live_sessions')
  assert.equal(liveQ.length, 1)
  assert.deepEqual(liveQ[0].filters, ['competitor_id in 1', 'started_at <= 2026-11-02T13:10:00.000Z'])
  assert.deepEqual((liveQ[0].returned ?? []).map((r) => r.title), ['夜场'])
})

test('本页只有扩展上传的图（没有任何自报开播、有 captured_at）：照样按 captured_at 查并归场', async () => {
  const t = setup({
    competitor_shots: [shot(1, { stream_started_at: null, captured_at: '2026-11-02T10:30:00+00:00' })],
    competitor_live_sessions: [
      { id: 's1', competitor_id: PARENT, started_at: '2026-11-02T10:00:00+00:00', ended_at: '2026-11-02T12:00:00+00:00', title: '夜场', likes: 7 },
    ],
  })
  const p = pageOf((await t.get()).body)
  assert.equal(p.shots[0].session_key, `${PARENT}|2026-11-02T10:00:00.000Z`)
  assert.equal(p.sessions[p.shots[0].session_key].likes, 7)
  const liveQ = t.queries.filter((x) => x.table === 'competitor_live_sessions')
  assert.equal(liveQ.length, 1)
  assert.deepEqual(liveQ[0].filters, ['competitor_id in 1', 'started_at <= 2026-11-02T10:40:00.000Z'])
})

test('本页没有任何截图带自报开播时刻、也没有 captured_at：不查开播记录（没有可归的场次）', async () => {
  const t = setup({
    competitor_shots: [shot(1, { stream_started_at: null }), shot(2, { stream_started_at: 'garbage' })],
    competitor_live_sessions: [],
  })
  const p = pageOf((await t.get()).body)
  assert.equal(p.shots.length, 2)
  assert.ok(!t.queries.some((x) => x.table === 'competitor_live_sessions'))
})

test('空结果：不查开播记录，sessions 为空，nextCursor 为 null', async () => {
  const t = setup({ competitor_shots: [] })
  const p = pageOf((await t.get()).body)
  assert.deepEqual(p, { shots: [], sessions: {}, nextCursor: null })
  assert.ok(!t.queries.some((x) => x.table === 'competitor_live_sessions'))
})

// ---------- 9. 主播选项 ----------

test('listCompetitorOptions：全部账号，只含选项用到的列', async () => {
  const t = setup({ competitors: COMPETITORS })
  const r = await t.service.listCompetitorOptions()
  assert.equal(r.error, null)
  assert.equal(r.data!.length, 3)
  assert.deepEqual(r.data!.find((c) => c.id === CHILD), COMPETITORS[1])
  const sel = t.queries.find((x) => x.table === 'competitors')!.select.split(',').map((s) => s.trim()).sort()
  assert.deepEqual(sel, ['display_name', 'handle', 'id', 'parent_id', 'region'])
})

test('listCompetitorOptions：查询失败 → db_error', async () => {
  const t = setup({ competitors: COMPETITORS }, { failing: { competitors: 'boom' } })
  const r = await t.service.listCompetitorOptions()
  assert.equal(r.data, null)
  assert.equal(r.error!.code, 'db_error')
})
