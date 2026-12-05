// src/lib/competitors/bearerAskService.ts
// /api/competitors/ask 的业务逻辑：给没有后台网页 Cookie 的本机客户端（桌宠）用的竞品问答入口。
// 问答本体复用 runAskConversation（与 /api/intent 的 competitor 分支同一套校验、数据包与 prompt），
// 这里只多一层 Bearer 鉴权与受限范围判定。
// 照 quickHistoryService.ts 的模式：依赖全部注入、不 import next/*，node --test 直接跑。
// 只读：不写任何表；受限帐号（竞品范围）放行，与后台竞品页同一口径。
import { COMPETITORS_SCOPE, scopeAllows } from '../auth/access-scope.ts'
import type { AskServiceResult } from './ask-service.ts'
import { bearerToken } from './quickShot.ts'

export interface BearerAskActor {
  id: string
  access_scope: string | null
}

export interface BearerAskDeps {
  /** 同 QuickHistoryDeps.verifyToken：无效 → null（401）；Auth 暂时不可用 → 抛错（503）。另带受限范围。 */
  verifyToken: (token: string) => Promise<BearerAskActor | null>
  /** 跑一轮问答；生产绑 runAskConversation。rawBody 未校验，校验在 runAskConversation 内部（parseAskBody）。 */
  ask: (userId: string, rawBody: unknown) => Promise<AskServiceResult>
}

export interface HandlerResult {
  status: number
  body: unknown
}

function fail(status: number, error: string): HandlerResult {
  return { status, body: { data: null, error } }
}

/** runAskConversation 的失败码 → HTTP 状态码。 */
const STATUS_OF: Record<Extract<AskServiceResult, { ok: false }>['code'], number> = {
  bad_request: 400,
  board: 500,
  not_configured: 503,
  upstream: 502,
}

export function createBearerAskHandlers(deps: BearerAskDeps) {
  async function post(req: Request): Promise<HandlerResult> {
    const token = bearerToken(req.headers.get('authorization'))
    if (!token) return fail(401, 'unauthorized')
    let actor: BearerAskActor | null
    try {
      actor = await deps.verifyToken(token)
    } catch {
      return fail(503, 'auth_unavailable')
    }
    if (!actor) return fail(401, 'unauthorized')
    // 受限帐号只放行竞品范围；不认识的范围一律拒
    if (!scopeAllows(actor.access_scope, COMPETITORS_SCOPE)) return fail(403, 'forbidden')

    let body: unknown
    try {
      body = await req.json()
    } catch {
      return fail(400, 'invalid_json')
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return fail(400, 'invalid_json')
    // 只把 messages / locale / timeZone 交下去：其余字段一律不透传（形状校验仍由 parseAskBody 负责）
    const { messages, locale, timeZone } = body as { messages?: unknown; locale?: unknown; timeZone?: unknown }

    const result = await deps.ask(actor.id, { messages, locale, timeZone })
    if (!result.ok) return fail(STATUS_OF[result.code] ?? 500, result.code)
    return { status: 200, body: { data: { answer: result.answer }, error: null } }
  }

  return { post }
}
