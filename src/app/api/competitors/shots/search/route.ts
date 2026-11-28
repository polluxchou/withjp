import { NextRequest, NextResponse } from 'next/server'
import { authGuard } from '@/lib/auth/guard'
import { COMPETITORS_SCOPE } from '@/lib/auth/access-scope'
import { createShotSearchHandler, searchShots } from '@/lib/competitors/shotSearchService.ts'

// GET /api/competitors/shots/search — 截图库检索：主播 / 日期范围 / 清晰度筛选，游标分页，附场次信息。
// 业务判定全在 shotSearchService.ts，这里只绑定真实依赖并转成 NextResponse。
// 读取范围与 /api/competitors/shots 一致：受限帐号（competitors 范围）可读。
export async function GET(req: NextRequest) {
  const handle = createShotSearchHandler({
    authGuard: async () => {
      const user = await authGuard({ allowScope: COMPETITORS_SCOPE })
      if (user instanceof NextResponse) return { ok: false, status: user.status, body: await user.json() }
      return { ok: true }
    },
    search: searchShots,
  })
  const result = await handle(req)
  return NextResponse.json(result.body, { status: result.status })
}
