// src/app/api/competitors/ask/route.ts
// 本机客户端（桌宠 dsh-pet）的竞品问答入口。业务判定全在 bearerAskService.ts，
// 这里只绑定真实依赖 + 转成 NextResponse。鉴权只认 Bearer 令牌，不走 authGuard（它只读 Cookie）。
// 只读：问答本体是 runAskConversation，与 /api/intent 的 competitor 分支同一套。
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { accessScopeOf } from '@/lib/auth/access-scope'
import { runAskConversation } from '@/lib/competitors/ask-service'
import { createBearerAskHandlers, type BearerAskDeps } from '@/lib/competitors/bearerAskService.ts'

function deps(): BearerAskDeps {
  const anon = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  return {
    verifyToken: async (token) => {
      const { data, error } = await anon.auth.getUser(token)
      if (!error && data.user) {
        if (data.user.is_anonymous) return null
        // 受限范围在 app_metadata（只有 service role 能写），与后台守卫同一来源
        return { id: data.user.id, access_scope: accessScopeOf(data.user.app_metadata) }
      }
      const status = (error as { status?: unknown } | null)?.status
      if (typeof status === 'number' && status >= 400 && status < 500 && status !== 429) return null
      console.error('[competitors/ask] auth.getUser 暂时不可用', error)
      throw error ?? new Error('auth getUser returned no user')
    },
    ask: (userId, rawBody) => runAskConversation(userId, rawBody),
  }
}

export async function POST(req: NextRequest) {
  try {
    const r = await createBearerAskHandlers(deps()).post(req)
    return NextResponse.json(r.body, { status: r.status })
  } catch (e) {
    console.error('[competitors/ask]', e)
    return NextResponse.json({ data: null, error: 'internal_error' }, { status: 500 })
  }
}
