// src/app/api/competitors/quick-shot/route.ts
// 浏览器扩展 extensions/live-shot 的一键上传入口。业务判定全在 quickShotService.ts，
// 这里只绑定真实依赖 + 转成 NextResponse。鉴权只认 Bearer 令牌，不走 authGuard（它只读 Cookie）。
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { createServerClient } from '@/lib/supabase/server'
import { fetchAllRows } from '@/lib/supabase/fetchAll'
import { uploadImage, validateImage } from '@/lib/storage/upload-image.ts'
import { QUICK_SHOT_TAG } from '@/lib/competitors/quickShot.ts'
import { createQuickShotHandlers, type QuickShotDeps } from '@/lib/competitors/quickShotService.ts'

function deps(): QuickShotDeps {
  const db = createServerClient()
  const anon = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const findShot: QuickShotDeps['findShot'] = async (createdBy, competitorId, capturedAtIso) => {
    const { data, error } = await db
      .from('competitor_shots')
      .select('id')
      .eq('created_by', createdBy)
      .eq('competitor_id', competitorId)
      .eq('captured_at', capturedAtIso)
      .limit(1)
      .maybeSingle()
    return error || !data ? null : String((data as { id: string }).id)
  }
  return {
    verifyToken: async (token) => {
      const { data, error } = await anon.auth.getUser(token)
      if (!error && data.user) {
        // 匿名用户也能拿到合法令牌，但不是后台成员，一律拒绝
        return data.user.is_anonymous ? null : { id: data.user.id }
      }
      // 4xx（429 除外）= Auth 明确说这个令牌不行，按「令牌失效」返回 null；
      // 5xx、429、无状态码（断网）= Auth 自己暂时不可用，抛出去让服务层回 503，不能让扩展把人登出
      const status = (error as { status?: unknown } | null)?.status
      if (typeof status === 'number' && status >= 400 && status < 500 && status !== 429) return null
      console.error('[quick-shot] auth.getUser 暂时不可用', error)
      throw error ?? new Error('auth getUser returned no user')
    },
    listCompetitors: async () => {
      const { data, error } = await fetchAllRows((from, to) => db.from('competitors').select('id, handle, display_name')
        .eq('platform', 'tiktok').order('id', { ascending: true }).range(from, to))
      return error ? null : (data ?? [])
    },
    validateImage,
    uploadImage,
    findShot,
    findShotsAt: async (createdBy, competitorIds, capturedAtIsos) => {
      // 用精确值 in 而不是时间区间：结果行数以「竞品数 × 时刻数」为上限，碰不到 1000 行截断
      const { data, error } = await db
        .from('competitor_shots')
        .select('competitor_id, captured_at')
        .eq('created_by', createdBy)
        .in('competitor_id', competitorIds)
        .in('captured_at', capturedAtIsos)
      return error ? null : ((data ?? []) as { competitor_id: string; captured_at: string }[])
    },
    insertShot: async (row) => {
      const { data, error } = await db.from('competitor_shots').insert(row).select('id').single()
      if (!error && data) return { id: String((data as { id: string }).id) }
      // 双击/并发重试：两个请求都没查到旧截图、都往下写，后到的撞唯一索引——认领先到的那一行
      if (error?.code === '23505') {
        const id = await findShot(row.created_by, row.competitor_id, row.captured_at)
        return id ? { id, existed: true } : null
      }
      // 错误码与信息交给服务层：缺清晰度两列时它会去掉这两个键重插一次，其余情况记日志后回 500（日志不含行内容）
      return error ? { failed: { code: error.code ?? null, message: error.message } } : null
    },
    backfillQuality: async (shotId, quality) => {
      // 只补还没有档位的旧行：条件写在 update 上（原子），并发时先到的读数不会被覆盖
      const { error } = await db
        .from('competitor_shots')
        .update({ quality_tier: quality.tier, quality_auto: quality.auto })
        .eq('id', shotId)
        .is('quality_tier', null)
      return error ? { code: error.code ?? null, message: error.message } : null
    },
    insertReadings: async (rows) => {
      // 重试时同一读数时刻会再来一次：撞唯一约束的行直接跳过，不让整批失败、不报假的 207
      const { error } = await db
        .from('competitor_viewer_readings')
        .upsert(rows, { onConflict: 'competitor_id,captured_at,source', ignoreDuplicates: true })
      return !error
    },
    countTodayUploads: async (userId, day) => {
      const { count, error } = await db
        .from('competitor_shots')
        .select('id', { count: 'exact', head: true })
        .eq('created_by', userId)
        .eq('tag', QUICK_SHOT_TAG)
        .gte('created_at', day.startIso)
        .lt('created_at', day.endIso)
      return error ? null : (count ?? 0)
    },
    now: () => Date.now(),
  }
}

// 任何没被业务层接住的异常（如缺环境变量让 createClient 同步抛错）也要回 JSON，扩展按 JSON 解析响应
async function run(fn: () => Promise<{ status: number; body: unknown }>) {
  try {
    const r = await fn()
    return NextResponse.json(r.body, { status: r.status })
  } catch (e) {
    // 只进服务端日志（Vercel），不回给客户端；否则线上缺个环境变量只看得到一个 500
    console.error('[quick-shot]', e)
    return NextResponse.json({ data: null, error: 'internal_error' }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  return run(() => createQuickShotHandlers(deps()).post(req))
}

export async function GET(req: NextRequest) {
  return run(() => createQuickShotHandlers(deps()).get(req))
}
