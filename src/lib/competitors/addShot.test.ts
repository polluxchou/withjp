// addShot 返回的行要和别的 select('*') 路径一样，在边界处用 withShotQuality 补齐清晰度两列：
// 迁移前的库里读回的行没有 quality_tier / quality_auto（undefined），不能原样交给界面。
// 没有真库：给 supabase-js 一个桩 fetch，按 PostgREST 的响应形状回一行。
import assert from 'node:assert/strict'
import test from 'node:test'
import { addShot } from './service.ts'

const ID = '11111111-1111-4111-8111-111111111111'
const COMP = '22222222-2222-4222-8222-222222222222'

async function withStubbedInsert<T>(row: Record<string, unknown>, run: () => Promise<T>): Promise<T> {
  const realFetch = globalThis.fetch
  const prevUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const prevKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://localhost:54321'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key'
  globalThis.fetch = (async () =>
    new Response(JSON.stringify(row), { status: 201, headers: { 'content-type': 'application/json' } })) as typeof fetch
  try {
    return await run()
  } finally {
    globalThis.fetch = realFetch
    if (prevUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL
    else process.env.NEXT_PUBLIC_SUPABASE_URL = prevUrl
    if (prevKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY
    else process.env.SUPABASE_SERVICE_ROLE_KEY = prevKey
  }
}

const baseRow = {
  id: ID,
  competitor_id: COMP,
  image_url: 'https://x/1.webp',
  shot_on: null,
  tag: null,
  caption: '',
  sort_order: 0,
  created_at: '2026-11-26T00:00:00+00:00',
}

test('addShot：迁移前的库读回的行没有清晰度两列 → 返回值里补成 null（不是 undefined）', async () => {
  const r = await withStubbedInsert(baseRow, () => addShot(COMP, { image_url: 'https://x/1.webp' }, 'u1'))
  assert.equal(r.error, null)
  assert.equal(r.data!.id, ID)
  assert.equal(r.data!.quality_tier, null)
  assert.equal(r.data!.quality_auto, null)
  assert.ok('quality_tier' in r.data!)
})

test('addShot：库里读回了清晰度就原样保留', async () => {
  const r = await withStubbedInsert({ ...baseRow, quality_tier: '720p', quality_auto: true }, () =>
    addShot(COMP, { image_url: 'https://x/1.webp' }, 'u1'),
  )
  assert.equal(r.data!.quality_tier, '720p')
  assert.equal(r.data!.quality_auto, true)
})
