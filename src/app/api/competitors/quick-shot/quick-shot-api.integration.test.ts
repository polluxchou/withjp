import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { createQuickShotHandlers, type QuickShotDeps, type ShotRow } from '../../../../lib/competitors/quickShotService.ts'
import type { CompetitorRef, ReadingRow } from '../../../../lib/competitors/quickShot.ts'

// ============================================================
// 覆盖范围：扩展一键上传接口只认 Bearer 令牌（没有后台网页的 Cookie）。
//   1. 无令牌 / 令牌无效 → 401，什么都不碰
//   2. 文件缺失 / 类型不符 / 过大、handle 缺失 → 400，不上传
//   3. handle 不在竞品库 → 404 not_in_library；库查询失败 → 500 db_error（不能当成 404）
//   4. 正常 → 201：截图行字段（tag/上传人/日本时间日期/人数）+ 读数行 + 今日计数
//   5. 截图写入后的一切失败（读数写入失败/抛错、计数失败/抛错）都不能报整体失败
//   6. 重试幂等：同一读数时刻已有截图 → 不重复传桶、不重复写截图，读数照常补写
//   7. 日期口径：shot_on 取读数时刻的日本时间日期；今日计数按上传时刻，取服务器当下所在的日本时间自然日
//   8. 本机时钟快了 → 用服务器时间；人数原文超长 / 非整数 → 按未读到处理
//   9. GET 今日计数
//  10. Supabase Auth 暂时不可用（verifyToken 抛错）→ 503 auth_unavailable，与「令牌无效」的 401 区分开，扩展不会因此登出
//  11. 插件暂存后补传：24 小时内用原截图时刻（shot_on 是截图那天），超过就改用服务器时间
//  12. 重复认领（重试命中旧截图 / 并发撞唯一索引认领先到的行）：旧行没有档位而这次读到了 → 补写；
//      旧行已有档位绝不覆盖；补写失败不影响 2xx
//  13. GET 暂存区核对（shots 参数）：回传后台已有的 key；核对失败给 null、不影响今日计数；不带参数时响应不变
// ============================================================

const SERVER_NOW = Date.UTC(2026, 9, 9, 15, 30) // 日本时间 2026-10-10 00:30 —— 与 UTC 不在同一天，日期写成 UTC 会被抓到
// 服务器当下（日本 2026-10-10）所在自然日的上传时刻区间
const TODAY_JST = { startIso: '2026-10-09T15:00:00.000Z', endIso: '2026-10-10T15:00:00.000Z' }
const LIB: CompetitorRef[] = [
  { id: 'c-dear', handle: '1mb.dear', display_name: '1MB DEAR' },
  { id: 'c-uni', handle: 'uni.chuuu', display_name: 'UNi Chuuu' },
]
const IMAGE_URL = 'https://x.supabase.co/storage/v1/object/public/competitor-shots/a.webp'

function makeDeps(over: Partial<QuickShotDeps> = {}, existingShotId: string | null = null) {
  const calls = {
    listed: 0,
    uploads: 0,
    finds: [] as [string, string, string][],
    shots: [] as ShotRow[],
    readings: [] as ReadingRow[][],
    counts: [] as [string, { startIso: string; endIso: string }][],
    checks: [] as [string, string[], string[]][],
    backfills: [] as [string, { tier: string; auto: boolean | null }][],
  }
  const deps: QuickShotDeps = {
    verifyToken: async (t) => (t === 'good' ? { id: 'user-1' } : null),
    listCompetitors: async () => { calls.listed += 1; return LIB },
    validateImage: (f) => (f.type === 'image/webp' ? { ok: true } : { ok: false, error: 'type' }),
    uploadImage: async () => { calls.uploads += 1; return { url: IMAGE_URL, error: null } },
    findShot: async (createdBy, competitorId, capturedAtIso) => {
      calls.finds.push([createdBy, competitorId, capturedAtIso])
      return existingShotId
    },
    findShotsAt: async (createdBy, competitorIds, capturedAtIsos) => {
      calls.checks.push([createdBy, competitorIds, capturedAtIsos])
      return []
    },
    insertShot: async (row) => { calls.shots.push(row); return { id: 'shot-1' } },
    backfillQuality: async (shotId, q) => { calls.backfills.push([shotId, q]); return null },
    insertReadings: async (rows) => { calls.readings.push(rows); return true },
    countTodayUploads: async (userId, day) => { calls.counts.push([userId, day]); return 7 },
    now: () => SERVER_NOW,
    ...over,
  }
  return { deps, calls }
}

function webp(): File {
  return new File([new Uint8Array(10)], 'a.webp', { type: 'image/webp' })
}

function postReq(fields: Record<string, string | File>, token: string | null = 'good'): Request {
  const form = new FormData()
  for (const [k, v] of Object.entries(fields)) form.set(k, v)
  const headers: Record<string, string> = token ? { authorization: `Bearer ${token}` } : {}
  return new Request('http://localhost/api/competitors/quick-shot', { method: 'POST', headers, body: form })
}

const OK_FIELDS = () => ({
  file: webp(),
  handle: '1mb.dear',
  captured_at: String(SERVER_NOW - 60_000),
  viewer_text: '99',
  viewer_source: 'room',
  co_live: JSON.stringify([
    { handle: '1mb.dear', viewer: '103' },
    { handle: 'uni.chuuu', viewer: '64' },
    { handle: 'stranger', viewer: '692' },
  ]),
})

const CAPTURED_ISO = new Date(SERVER_NOW - 60_000).toISOString()

test('无令牌 → 401，不查库不上传', async () => {
  const { deps, calls } = makeDeps()
  const r = await createQuickShotHandlers(deps).post(postReq(OK_FIELDS(), null))
  assert.equal(r.status, 401)
  assert.equal(calls.listed, 0)
  assert.equal(calls.uploads, 0)
  assert.equal(calls.shots.length, 0)
})

test('令牌无效 → 401，不查库不上传', async () => {
  const { deps, calls } = makeDeps()
  const r = await createQuickShotHandlers(deps).post(postReq(OK_FIELDS(), 'bad'))
  assert.equal(r.status, 401)
  assert.equal(calls.listed, 0)
  assert.equal(calls.uploads, 0)
})

test('没带文件 → 400 file_required', async () => {
  const { deps } = makeDeps()
  const { file: _f, ...rest } = OK_FIELDS()
  const r = await createQuickShotHandlers(deps).post(postReq(rest))
  assert.equal(r.status, 400)
  assert.deepEqual(r.body, { data: null, error: 'file_required' })
})

test('文件类型不符 → 400 invalid_type，不上传', async () => {
  const { deps, calls } = makeDeps()
  const r = await createQuickShotHandlers(deps).post(postReq({ ...OK_FIELDS(), file: new File([new Uint8Array(1)], 'a.svg', { type: 'image/svg+xml' }) }))
  assert.equal(r.status, 400)
  assert.deepEqual(r.body, { data: null, error: 'invalid_type' })
  assert.equal(calls.uploads, 0)
})

test('文件过大 → 400 file_too_large，不上传', async () => {
  const { deps, calls } = makeDeps({ validateImage: () => ({ ok: false, error: 'size' }) })
  const r = await createQuickShotHandlers(deps).post(postReq(OK_FIELDS()))
  assert.equal(r.status, 400)
  assert.deepEqual(r.body, { data: null, error: 'file_too_large' })
  assert.equal(calls.uploads, 0)
})

for (const handle of ['', '@']) {
  test(`handle 为 ${JSON.stringify(handle)} → 400 handle_required，不查库不上传`, async () => {
    const { deps, calls } = makeDeps()
    const r = await createQuickShotHandlers(deps).post(postReq({ ...OK_FIELDS(), handle }))
    assert.equal(r.status, 400)
    assert.deepEqual(r.body, { data: null, error: 'handle_required' })
    assert.equal(calls.listed, 0)
    assert.equal(calls.uploads, 0)
  })
}

test('handle 不在竞品库 → 404 not_in_library，不上传、不写库', async () => {
  const { deps, calls } = makeDeps()
  const r = await createQuickShotHandlers(deps).post(postReq({ ...OK_FIELDS(), handle: 'heroangels_' }))
  assert.equal(r.status, 404)
  assert.deepEqual(r.body, { data: null, error: 'not_in_library' })
  assert.equal(calls.uploads, 0)
  assert.equal(calls.shots.length, 0)
})

test('竞品库查询失败 → 500 db_error（不能当成 404），不上传', async () => {
  const { deps, calls } = makeDeps({ listCompetitors: async () => null })
  const r = await createQuickShotHandlers(deps).post(postReq(OK_FIELDS()))
  assert.equal(r.status, 500)
  assert.deepEqual(r.body, { data: null, error: 'db_error' })
  assert.equal(calls.uploads, 0)
  assert.equal(calls.shots.length, 0)
})

test('正常上传 → 201，截图行与读数行字段都对', async () => {
  const { deps, calls } = makeDeps()
  const r = await createQuickShotHandlers(deps).post(postReq(OK_FIELDS()))
  assert.equal(r.status, 201)
  assert.deepEqual(r.body, { data: { competitor_name: '1MB DEAR', shot_id: 'shot-1', readings: 3, today_uploads: 7 }, error: null })

  assert.deepEqual(calls.finds, [['user-1', 'c-dear', CAPTURED_ISO]])
  assert.deepEqual(calls.shots, [{
    competitor_id: 'c-dear',
    image_url: IMAGE_URL,
    shot_on: '2026-10-10',
    tag: 'live_manual',
    viewer_count: 99,
    captured_at: CAPTURED_ISO,
    created_by: 'user-1',
  }])
  assert.deepEqual(calls.readings[0].map((x) => [x.competitor_id, x.source, x.viewer_count]), [
    ['c-dear', 'current', 99],
    ['c-dear', 'sidebar', 103],
    ['c-uni', 'sidebar', 64],
  ])
  assert.deepEqual(calls.readings[0][0], {
    competitor_id: 'c-dear',
    captured_at: CAPTURED_ISO,
    viewer_count: 99,
    viewer_text: '99',
    source: 'current',
    viewer_source: 'room',
    shot_id: 'shot-1',
    created_by: 'user-1',
  })
  for (const row of calls.readings[0]) {
    assert.equal(row.shot_id, 'shot-1')
    assert.equal(row.created_by, 'user-1')
    assert.equal(row.captured_at, CAPTURED_ISO)
  }
  assert.deepEqual(calls.counts, [['user-1', TODAY_JST]])
})

test('跨日本时间午夜：shot_on 取读数时刻（10-09），今日计数按服务器当下（10-10）的上传时刻区间', async () => {
  const serverNow = Date.UTC(2026, 9, 9, 15, 0, 30) // 日本时间 2026-10-10 00:00:30
  const capturedAt = Date.UTC(2026, 9, 9, 14, 59, 50) // 日本时间 2026-10-09 23:59:50
  const { deps, calls } = makeDeps({ now: () => serverNow })
  const r = await createQuickShotHandlers(deps).post(postReq({ ...OK_FIELDS(), captured_at: String(capturedAt) }))
  assert.equal(r.status, 201)
  assert.equal(calls.shots[0].shot_on, '2026-10-09')
  assert.deepEqual(calls.counts, [['user-1', TODAY_JST]])
})

test('插件暂存后隔天补传：20 小时前截的图用原截图时刻，shot_on 是截图那天，今日计数是今天的区间', async () => {
  const serverNow = Date.UTC(2026, 9, 10, 3, 0) // 日本时间 2026-10-10 12:00
  const capturedAt = serverNow - 20 * 60 * 60_000 // 日本时间 2026-10-09 16:00
  const { deps, calls } = makeDeps({ now: () => serverNow })
  const r = await createQuickShotHandlers(deps).post(postReq({ ...OK_FIELDS(), captured_at: String(capturedAt) }))
  assert.equal(r.status, 201)
  assert.equal(calls.shots[0].captured_at, new Date(capturedAt).toISOString())
  assert.equal(calls.shots[0].shot_on, '2026-10-09')
  assert.deepEqual(calls.finds, [['user-1', 'c-dear', new Date(capturedAt).toISOString()]], '重试去重认的是原截图时刻')
  assert.deepEqual(calls.counts, [['user-1', TODAY_JST]])
})

test('截图时刻早于 24 小时 → 改用服务器时间（插件那边早该置灰，这里兜底）', async () => {
  const serverNow = Date.UTC(2026, 9, 10, 3, 0)
  const { deps, calls } = makeDeps({ now: () => serverNow })
  const r = await createQuickShotHandlers(deps).post(postReq({ ...OK_FIELDS(), captured_at: String(serverNow - 25 * 60 * 60_000) }))
  assert.equal(r.status, 201)
  assert.equal(calls.shots[0].captured_at, new Date(serverNow).toISOString())
  assert.equal(calls.shots[0].shot_on, '2026-10-10')
})

test('display_name 为空串 → competitor_name 回落到 handle', async () => {
  const { deps } = makeDeps({ listCompetitors: async () => [{ id: 'c-dear', handle: '1mb.dear', display_name: '' }] })
  const r = await createQuickShotHandlers(deps).post(postReq(OK_FIELDS()))
  assert.equal(r.status, 201)
  assert.equal((r.body as { data: { competitor_name: string } }).data.competitor_name, '1mb.dear')
})

test('重试幂等：同一读数时刻已有截图 → 不传桶、不写截图，读数照常用旧 shot_id 补写', async () => {
  const { deps, calls } = makeDeps({}, 'shot-old')
  const r = await createQuickShotHandlers(deps).post(postReq(OK_FIELDS()))
  assert.equal(r.status, 201)
  assert.deepEqual(r.body, { data: { competitor_name: '1MB DEAR', shot_id: 'shot-old', readings: 3, today_uploads: 7 }, error: null })
  assert.deepEqual(calls.finds, [['user-1', 'c-dear', CAPTURED_ISO]])
  assert.equal(calls.uploads, 0)
  assert.equal(calls.shots.length, 0)
  assert.equal(calls.readings.length, 1)
  assert.ok(calls.readings[0].every((x) => x.shot_id === 'shot-old'))
})

test('读数写入失败 → 207 readings_failed，截图照样写了', async () => {
  const { deps, calls } = makeDeps({ insertReadings: async () => false })
  const r = await createQuickShotHandlers(deps).post(postReq(OK_FIELDS()))
  assert.equal(r.status, 207)
  assert.deepEqual(r.body, { data: { competitor_name: '1MB DEAR', shot_id: 'shot-1', readings: 0, today_uploads: 7 }, error: 'readings_failed' })
  assert.equal(calls.shots.length, 1)
})

test('读数写入抛错 → 同样 207，不能报整体失败', async () => {
  const { deps, calls } = makeDeps({ insertReadings: async () => { throw new Error('boom') } })
  const r = await createQuickShotHandlers(deps).post(postReq(OK_FIELDS()))
  assert.equal(r.status, 207)
  assert.equal((r.body as { error: string }).error, 'readings_failed')
  assert.equal(calls.shots.length, 1)
})

test('POST 今日计数查询失败（返回 null）→ 仍是 201，today_uploads 为 null', async () => {
  const { deps } = makeDeps({ countTodayUploads: async () => null })
  const r = await createQuickShotHandlers(deps).post(postReq(OK_FIELDS()))
  assert.equal(r.status, 201)
  assert.deepEqual(r.body, { data: { competitor_name: '1MB DEAR', shot_id: 'shot-1', readings: 3, today_uploads: null }, error: null })
})

test('POST 今日计数查询抛错 → 仍是 201，today_uploads 为 null', async () => {
  const { deps } = makeDeps({ countTodayUploads: async () => { throw new Error('boom') } })
  const r = await createQuickShotHandlers(deps).post(postReq(OK_FIELDS()))
  assert.equal(r.status, 201)
  assert.deepEqual(r.body, { data: { competitor_name: '1MB DEAR', shot_id: 'shot-1', readings: 3, today_uploads: null }, error: null })
})

test('没有任何读数（没读到人数、侧栏为空）→ 201，且不调用 insertReadings', async () => {
  const { deps, calls } = makeDeps()
  const { viewer_text: _v, viewer_source: _s, ...rest } = OK_FIELDS()
  const r = await createQuickShotHandlers(deps).post(postReq({ ...rest, co_live: '[]' }))
  assert.equal(r.status, 201)
  assert.deepEqual(r.body, { data: { competitor_name: '1MB DEAR', shot_id: 'shot-1', readings: 0, today_uploads: 7 }, error: null })
  assert.equal(calls.readings.length, 0)
})

test('当前房间人数没读到 → 截图 viewer_count 为 null，不写 current 行', async () => {
  const { deps, calls } = makeDeps()
  const { viewer_text: _v, viewer_source: _s, ...rest } = OK_FIELDS()
  const r = await createQuickShotHandlers(deps).post(postReq(rest))
  assert.equal(r.status, 201)
  assert.equal(calls.shots[0].viewer_count, null)
  assert.ok(calls.readings[0].every((x) => x.source === 'sidebar'))
})

test('人数原文超长（17 位）→ 按未读到处理：viewer_count 为 null，不写 current 行', async () => {
  const { deps, calls } = makeDeps()
  const r = await createQuickShotHandlers(deps).post(postReq({ ...OK_FIELDS(), viewer_text: '1'.repeat(17) }))
  assert.equal(r.status, 201)
  assert.equal(calls.shots[0].viewer_count, null)
  assert.ok(calls.readings[0].every((x) => x.source === 'sidebar'))
})

test('人数原文是小数（1.5）→ 截图 viewer_count 为 null（写不进 integer 列），current 行保留原文', async () => {
  const { deps, calls } = makeDeps()
  const r = await createQuickShotHandlers(deps).post(postReq({ ...OK_FIELDS(), viewer_text: '1.5' }))
  assert.equal(r.status, 201)
  assert.equal(calls.shots[0].viewer_count, null)
  const current = calls.readings[0].find((x) => x.source === 'current')
  assert.equal(current?.viewer_count, null)
  assert.equal(current?.viewer_text, '1.5')
})

test('本机时钟快了 10 分钟 → 读数时刻改用服务器时间', async () => {
  const { deps, calls } = makeDeps()
  await createQuickShotHandlers(deps).post(postReq({ ...OK_FIELDS(), captured_at: String(SERVER_NOW + 10 * 60_000) }))
  assert.equal(calls.shots[0].captured_at, new Date(SERVER_NOW).toISOString())
})

test('上传到桶失败 → 500 upload_failed，不写库', async () => {
  const { deps, calls } = makeDeps({ uploadImage: async () => ({ url: null, error: 'upload_failed' }) })
  const r = await createQuickShotHandlers(deps).post(postReq(OK_FIELDS()))
  assert.equal(r.status, 500)
  assert.deepEqual(r.body, { data: null, error: 'upload_failed' })
  assert.equal(calls.shots.length, 0)
})

test('截图写库失败 → 500 db_error，不写读数', async () => {
  const { deps, calls } = makeDeps({ insertShot: async () => null })
  const r = await createQuickShotHandlers(deps).post(postReq(OK_FIELDS()))
  assert.equal(r.status, 500)
  assert.deepEqual(r.body, { data: null, error: 'db_error' })
  assert.equal(calls.readings.length, 0)
})

test('GET：返回我今天（日本时间）的上传数', async () => {
  const { deps, calls } = makeDeps()
  const req = new Request('http://localhost/api/competitors/quick-shot', { headers: { authorization: 'Bearer good' } })
  const r = await createQuickShotHandlers(deps).get(req)
  assert.equal(r.status, 200)
  assert.deepEqual(r.body, { data: { today_uploads: 7 }, error: null })
  assert.deepEqual(calls.counts, [['user-1', TODAY_JST]])
})

test('GET：计数查询失败 → 500 db_error', async () => {
  const { deps } = makeDeps({ countTodayUploads: async () => null })
  const req = new Request('http://localhost/api/competitors/quick-shot', { headers: { authorization: 'Bearer good' } })
  const r = await createQuickShotHandlers(deps).get(req)
  assert.equal(r.status, 500)
  assert.deepEqual(r.body, { data: null, error: 'db_error' })
})

test('GET：无令牌 → 401', async () => {
  const { deps } = makeDeps()
  const r = await createQuickShotHandlers(deps).get(new Request('http://localhost/api/competitors/quick-shot'))
  assert.equal(r.status, 401)
})

test('鉴权服务暂时不可用（verifyToken 抛错）→ POST 503 auth_unavailable，不是 401；什么都不碰', async () => {
  const { deps, calls } = makeDeps({ verifyToken: async () => { throw new Error('auth down') } })
  const r = await createQuickShotHandlers(deps).post(postReq(OK_FIELDS()))
  assert.equal(r.status, 503)
  assert.deepEqual(r.body, { data: null, error: 'auth_unavailable' })
  assert.equal(calls.listed, 0)
  assert.equal(calls.uploads, 0)
  assert.equal(calls.shots.length, 0)
  assert.equal(calls.readings.length, 0)
})

test('GET：鉴权服务暂时不可用（verifyToken 抛错）→ 503 auth_unavailable，不查计数', async () => {
  const { deps, calls } = makeDeps({ verifyToken: async () => { throw new Error('auth down') } })
  const req = new Request('http://localhost/api/competitors/quick-shot', { headers: { authorization: 'Bearer good' } })
  const r = await createQuickShotHandlers(deps).get(req)
  assert.equal(r.status, 503)
  assert.deepEqual(r.body, { data: null, error: 'auth_unavailable' })
  assert.equal(calls.counts.length, 0)
})

// ---- GET 暂存区核对 ----

const T1 = SERVER_NOW - 60_000
const T2 = SERVER_NOW - 120_000
const getReq = (query: string) =>
  new Request(`http://localhost/api/competitors/quick-shot${query}`, { headers: { authorization: 'Bearer good' } })
// PostgREST 回 timestamptz 用「+00:00」写法，不是 toISOString 的「Z」
const pgTime = (ms: number) => new Date(ms).toISOString().replace('Z', '+00:00')

test('GET 不带 shots：响应和原来一样，不查竞品库、不做核对', async () => {
  const { deps, calls } = makeDeps()
  const r = await createQuickShotHandlers(deps).get(getReq(''))
  assert.deepEqual(r.body, { data: { today_uploads: 7 }, error: null })
  assert.equal(calls.listed, 0)
  assert.equal(calls.checks.length, 0)
})

test('GET 带 shots：只回传后台已有的 key（原样），竞品与时刻必须成对对上；不在库、坏项丢掉', async () => {
  const { deps, calls } = makeDeps({
    findShotsAt: async (createdBy, competitorIds, capturedAtIsos) => {
      calls.checks.push([createdBy, competitorIds, capturedAtIsos])
      // c-uni 在 T2 有图、在 T1 没有：只按竞品或只按时刻匹配都会把 uni@T1 误标
      return [
        { competitor_id: 'c-dear', captured_at: pgTime(T1) },
        { competitor_id: 'c-uni', captured_at: pgTime(T2) },
      ]
    },
  })
  const keys = [`1mb.dear@${T1}`, `@1MB.DEAR@${T2}`, `uni.chuuu@${T1}`, `uni.chuuu@${T2}`, `stranger@${T1}`, 'broken']
  const r = await createQuickShotHandlers(deps).get(getReq(`?shots=${encodeURIComponent(keys.join(','))}`))
  assert.equal(r.status, 200)
  assert.deepEqual(r.body, { data: { today_uploads: 7, uploaded: [`1mb.dear@${T1}`, `uni.chuuu@${T2}`] }, error: null })
  assert.deepEqual(calls.checks, [
    ['user-1', ['c-dear', 'c-uni'], [new Date(T1).toISOString(), new Date(T2).toISOString()]],
  ])
})

test('GET 带 shots 但没有一项能查（全是坏项或不在库）→ uploaded 为空数组，不调核对查询', async () => {
  const { deps, calls } = makeDeps()
  const r = await createQuickShotHandlers(deps).get(getReq(`?shots=${encodeURIComponent(`stranger@${T1},broken`)}`))
  assert.deepEqual(r.body, { data: { today_uploads: 7, uploaded: [] }, error: null })
  assert.equal(calls.checks.length, 0)
})

for (const [name, over] of [
  ['竞品库查询失败', { listCompetitors: async () => null }],
  ['核对查询失败（返回 null）', { findShotsAt: async () => null }],
  ['核对查询抛错', { findShotsAt: async () => { throw new Error('db down') } }],
] as [string, Partial<QuickShotDeps>][]) {
  test(`GET 带 shots，${name} → 仍是 200，today_uploads 照常，uploaded 为 null（不知道）`, async () => {
    const { deps } = makeDeps(over)
    const r = await createQuickShotHandlers(deps).get(getReq(`?shots=${encodeURIComponent(`1mb.dear@${T1}`)}`))
    assert.equal(r.status, 200)
    assert.deepEqual(r.body, { data: { today_uploads: 7, uploaded: null }, error: null })
  })
}

// ---- 清晰度：只是附加信息，绝不能让上传失败 ----

test('带合法清晰度 → insertShot 收到档位与 auto', async () => {
  const { deps, calls } = makeDeps()
  const r = await createQuickShotHandlers(deps).post(postReq({ ...OK_FIELDS(), quality_tier: '720p', quality_auto: 'true' }))
  assert.equal(r.status, 201)
  assert.equal(calls.shots[0].quality_tier, '720p')
  assert.equal(calls.shots[0].quality_auto, true)
})

// 部署顺序加固：迁移还没跑时库里没有这两列，PostgREST 会拒掉带未知列的 insert。
// 没读到档位就把两个键整个省掉（不是写 null），这样「先上线网页、后跑迁移」期间老扩展的上传也不会全挂。
const QUALITY_KEYS = ['quality_tier', 'quality_auto']

test('不带清晰度字段（老扩展）→ 插入的行里没有清晰度两个键，照常 201', async () => {
  const { deps, calls } = makeDeps()
  const r = await createQuickShotHandlers(deps).post(postReq(OK_FIELDS()))
  assert.equal(r.status, 201)
  for (const k of QUALITY_KEYS) assert.equal(k in calls.shots[0], false, k)
})

// 部署顺序容错：网页先上线、迁移后跑，扩展 0.4.0 已经在发档位。库里缺这两列时 insert 回 PGRST204 / 42703：
// 同一张图只上传一次，去掉两个质量键重插一次，照常 201；其他错误码不重试，维持原来的 500。
for (const code of ['PGRST204', '42703']) {
  test(`带档位的 insert 因缺列（${code}）失败 → 去掉质量键重插一次，图只传一次，照常 201`, async () => {
    const { deps, calls } = makeDeps({
      insertShot: async (row) => {
        calls.shots.push(row)
        return 'quality_tier' in row
          ? { failed: { code, message: "Could not find the 'quality_auto' column of 'competitor_shots'" } }
          : { id: 'shot-retry' }
      },
    })
    const logged: unknown[][] = []
    const realError = console.error
    console.error = (...a: unknown[]) => { logged.push(a) }
    let r: Awaited<ReturnType<ReturnType<typeof createQuickShotHandlers>['post']>>
    try {
      r = await createQuickShotHandlers(deps).post(postReq({ ...OK_FIELDS(), quality_tier: '720p', quality_auto: 'true' }))
    } finally {
      console.error = realError
    }
    assert.equal(r.status, 201)
    assert.equal((r.body as { error: unknown }).error, null)
    assert.equal((r.body as { data: { shot_id: string } }).data.shot_id, 'shot-retry')
    assert.equal(calls.uploads, 1, '图只上传一次')
    assert.equal(calls.shots.length, 2)
    assert.equal(calls.shots[0].quality_tier, '720p')
    for (const k of QUALITY_KEYS) assert.equal(k in calls.shots[1], false, k)
    assert.equal(calls.shots[1].image_url, calls.shots[0].image_url)
    assert.ok(calls.readings.length >= 1, '读数照常写')
    assert.ok(logged.some((a) => a.map(String).join(' ').includes(code)), '第一次失败的错误码要进日志')
  })
}

test('缺列重插后读数写失败 → 仍按正常口径回 207', async () => {
  const { deps, calls } = makeDeps({
    insertShot: async (row) => {
      calls.shots.push(row)
      return 'quality_tier' in row ? { failed: { code: 'PGRST204', message: 'x' } } : { id: 'shot-retry' }
    },
    insertReadings: async () => false,
  })
  const realError = console.error
  console.error = () => {}
  try {
    const r = await createQuickShotHandlers(deps).post(postReq({ ...OK_FIELDS(), quality_tier: '720p', quality_auto: 'true' }))
    assert.equal(r.status, 207)
  } finally {
    console.error = realError
  }
})

test('带档位的 insert 因别的错误码失败 → 不重试，维持 500 db_error', async () => {
  const { deps, calls } = makeDeps({
    insertShot: async (row) => { calls.shots.push(row); return { failed: { code: '23514', message: 'check violation' } } },
  })
  const realError = console.error
  console.error = () => {}
  try {
    const r = await createQuickShotHandlers(deps).post(postReq({ ...OK_FIELDS(), quality_tier: '720p', quality_auto: 'true' }))
    assert.equal(r.status, 500)
    assert.deepEqual(r.body, { data: null, error: 'db_error' })
  } finally {
    console.error = realError
  }
  assert.equal(calls.shots.length, 1)
  assert.equal(calls.uploads, 1)
  assert.equal(calls.readings.length, 0)
})

test('没带档位时 insert 因缺列失败 → 没有可去掉的键，不重试，500', async () => {
  const { deps, calls } = makeDeps({
    insertShot: async (row) => { calls.shots.push(row); return { failed: { code: 'PGRST204', message: 'x' } } },
  })
  const realError = console.error
  console.error = () => {}
  try {
    const r = await createQuickShotHandlers(deps).post(postReq(OK_FIELDS()))
    assert.equal(r.status, 500)
  } finally {
    console.error = realError
  }
  assert.equal(calls.shots.length, 1)
})

test('缺列重插也失败 → 500 db_error，只重试这一次', async () => {
  const { deps, calls } = makeDeps({
    insertShot: async (row) => { calls.shots.push(row); return { failed: { code: 'PGRST204', message: 'x' } } },
  })
  const realError = console.error
  console.error = () => {}
  try {
    const r = await createQuickShotHandlers(deps).post(postReq({ ...OK_FIELDS(), quality_tier: '720p', quality_auto: 'true' }))
    assert.equal(r.status, 500)
  } finally {
    console.error = realError
  }
  assert.equal(calls.shots.length, 2)
  assert.equal(calls.uploads, 1)
})

test('quality_tier=1080p60 / 720p60 → 原样写入，不再被当成读不到', async () => {
  for (const tier of ['1080p60', '720P60']) {
    const { deps, calls } = makeDeps()
    const r = await createQuickShotHandlers(deps).post(postReq({ ...OK_FIELDS(), quality_tier: tier, quality_auto: 'false' }))
    assert.equal(r.status, 201)
    assert.equal(calls.shots[0].quality_tier, tier.toLowerCase())
    assert.equal(calls.shots[0].quality_auto, false)
  }
})

test('quality_tier 格式不对（4k / auto / 720p 60 / 0p / 12345p）→ 两列 null，仍 201，截图照常写入', async () => {
  for (const tier of ['4k', 'auto', '720p 60', '0p', '12345p']) {
    const { deps, calls } = makeDeps()
    const r = await createQuickShotHandlers(deps).post(postReq({ ...OK_FIELDS(), quality_tier: tier, quality_auto: 'true' }))
    assert.equal(r.status, 201, tier)
    assert.equal(calls.uploads, 1)
    assert.equal(calls.shots.length, 1)
    for (const k of QUALITY_KEYS) assert.equal(k in calls.shots[0], false, `${tier}:${k}`)
  }
})

test('档位合法但 quality_auto 乱写 → auto 为 null，档位保留，仍 201', async () => {
  const { deps, calls } = makeDeps()
  const r = await createQuickShotHandlers(deps).post(postReq({ ...OK_FIELDS(), quality_tier: 'Original', quality_auto: 'maybe' }))
  assert.equal(r.status, 201)
  assert.equal(calls.shots[0].quality_tier, 'original')
  assert.equal(calls.shots[0].quality_auto, null)
})

test('只带 quality_auto、没有档位 → 清晰度两个键都省掉，仍 201', async () => {
  const { deps, calls } = makeDeps()
  const r = await createQuickShotHandlers(deps).post(postReq({ ...OK_FIELDS(), quality_auto: 'true' }))
  assert.equal(r.status, 201)
  for (const k of QUALITY_KEYS) assert.equal(k in calls.shots[0], false, k)
})

test('读到档位 → 两个键都写（auto 读不出时写 null）', async () => {
  const { deps, calls } = makeDeps()
  await createQuickShotHandlers(deps).post(postReq({ ...OK_FIELDS(), quality_tier: '720p', quality_auto: 'maybe' }))
  assert.equal('quality_tier' in calls.shots[0] && 'quality_auto' in calls.shots[0], true)
})

// ---- 重复认领时补写清晰度（旧行没有档位、这次读到了）----
// backfillQuality 的契约：只在旧行 quality_tier 仍为空时才写（路由里是 .is('quality_tier', null) 条件更新，原子、不覆盖）。
// 下面的替身按这个契约实现一张只有一行的「库」，用来证明服务层只在该补的时候才调用、且调用不改变 2xx 结果。

function fakeShotQuality(initial: { tier: string | null; auto: boolean | null }, fail?: 'error' | 'throw') {
  const row = { ...initial }
  const log: string[] = []
  const backfillQuality: QuickShotDeps['backfillQuality'] = async (_id, q) => {
    log.push(`${q.tier}/${q.auto}`)
    if (fail === 'throw') throw new Error('db down')
    if (fail === 'error') return { code: '42703', message: 'column quality_tier does not exist' }
    if (row.tier === null) {
      row.tier = q.tier
      row.auto = q.auto
    }
    return null
  }
  return { row, log, backfillQuality }
}

test('重试命中旧截图：旧行没有档位、这次带了合法档位 → 补写两列，仍不重复传桶 / 写截图', async () => {
  const db = fakeShotQuality({ tier: null, auto: null })
  const { deps, calls } = makeDeps({ backfillQuality: db.backfillQuality }, 'shot-old')
  const r = await createQuickShotHandlers(deps).post(postReq({ ...OK_FIELDS(), quality_tier: '720p', quality_auto: 'true' }))
  assert.equal(r.status, 201)
  assert.equal(calls.uploads, 0)
  assert.equal(calls.shots.length, 0)
  assert.deepEqual(db.row, { tier: '720p', auto: true })
})

test('并发撞唯一索引认领了先到的行（insertShot 回 existed）：同样补写', async () => {
  const db = fakeShotQuality({ tier: null, auto: null })
  const backfills: string[] = []
  const { deps } = makeDeps({
    insertShot: async () => ({ id: 'shot-raced', existed: true }),
    backfillQuality: async (id, q) => { backfills.push(id); return db.backfillQuality(id, q) },
  })
  const r = await createQuickShotHandlers(deps).post(postReq({ ...OK_FIELDS(), quality_tier: '540p', quality_auto: 'false' }))
  assert.equal(r.status, 201)
  assert.deepEqual(backfills, ['shot-raced'])
  assert.deepEqual(db.row, { tier: '540p', auto: false })
})

test('重试命中旧截图：旧行已有档位 → 不改（先到的读数为准）', async () => {
  const db = fakeShotQuality({ tier: '1080p', auto: false })
  const { deps } = makeDeps({ backfillQuality: db.backfillQuality }, 'shot-old')
  const r = await createQuickShotHandlers(deps).post(postReq({ ...OK_FIELDS(), quality_tier: '720p', quality_auto: 'true' }))
  assert.equal(r.status, 201)
  assert.deepEqual(db.row, { tier: '1080p', auto: false })
})

test('重试这次也没读到档位（缺失 / 非法）→ 不补写，不调用 backfillQuality', async () => {
  for (const extra of [{}, { quality_tier: '4k', quality_auto: 'true' }, { quality_auto: 'true' }] as Record<string, string>[]) {
    const db = fakeShotQuality({ tier: null, auto: null })
    const { deps } = makeDeps({ backfillQuality: db.backfillQuality }, 'shot-old')
    const r = await createQuickShotHandlers(deps).post(postReq({ ...OK_FIELDS(), ...extra }))
    assert.equal(r.status, 201)
    assert.deepEqual(db.log, [])
    assert.deepEqual(db.row, { tier: null, auto: null })
  }
})

test('全新上传：档位随 insert 写入，不走补写', async () => {
  const db = fakeShotQuality({ tier: null, auto: null })
  const { deps, calls } = makeDeps({ backfillQuality: db.backfillQuality })
  const r = await createQuickShotHandlers(deps).post(postReq({ ...OK_FIELDS(), quality_tier: '720p', quality_auto: 'true' }))
  assert.equal(r.status, 201)
  assert.equal(calls.shots[0].quality_tier, '720p')
  assert.deepEqual(db.log, [])
})

for (const mode of ['error', 'throw'] as const) {
  test(`补写失败（${mode === 'error' ? '返回错误' : '抛异常'}）→ 仍回既有的成功响应，读数照常补写，错误码与信息进日志`, async () => {
    const db = fakeShotQuality({ tier: null, auto: null }, mode)
    const { deps, calls } = makeDeps({ backfillQuality: db.backfillQuality }, 'shot-old')
    const logged: unknown[][] = []
    const realError = console.error
    console.error = (...a: unknown[]) => { logged.push(a) }
    let r: { status: number; body: unknown }
    try {
      r = await createQuickShotHandlers(deps).post(postReq({ ...OK_FIELDS(), quality_tier: '720p', quality_auto: 'true' }))
    } finally {
      console.error = realError
    }
    assert.equal(r.status, 201)
    assert.equal((r.body as { error: unknown }).error, null)
    assert.equal((r.body as { data: { shot_id: string } }).data.shot_id, 'shot-old')
    assert.ok(calls.readings.length >= 1, '读数照常补写')
    assert.equal(logged.length, 1)
    assert.match(logged[0].map(String).join(' '), mode === 'error' ? /42703.*quality_tier/ : /db down/)
  })
}

test('路由里的补写是 .is(quality_tier, null) 条件更新，且 23505 认领把 existed 交给服务层（源码断言）', () => {
  const route = readFileSync(new URL('./route.ts', import.meta.url), 'utf8')
  const start = route.indexOf('backfillQuality:')
  assert.ok(start >= 0, '路由要绑定 backfillQuality')
  const body = route.slice(start, route.indexOf('insertReadings:', start))
  assert.match(body, /\.update\(\{ quality_tier: [^}]*quality_auto: [^}]*\}\)/)
  assert.match(body, /\.eq\('id', shotId\)/)
  assert.match(body, /\.is\('quality_tier', null\)/)
  assert.match(route, /return id \? \{ id, existed: true \} : null/)
})
