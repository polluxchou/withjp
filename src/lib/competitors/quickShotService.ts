// src/lib/competitors/quickShotService.ts
// /api/competitors/quick-shot 的业务逻辑。照 src/lib/site/upload-service.ts 的模式：
// 不 import 'next/server'，依赖全部注入，route.ts 只负责绑定真实依赖并转成 NextResponse，
// 本文件由 node --test 直接跑。
// 鉴权只认 Authorization: Bearer —— 调用方是浏览器扩展，没有后台网页的 Cookie。
import { parseShotQuality, type QualityTier } from './quality.ts'
import {
  QUICK_SHOT_TAG, bearerToken, buildReadings, indexByHandle, jstDayBounds, normalizeHandle, parseCoLive, parseShotKeys,
  parseViewerSource, parseViewerText, resolveCapturedAt, shotOnFor, toViewerCount, type CompetitorRef, type ReadingRow,
  type ShotKey,
} from './quickShot.ts'

export const SHOT_BUCKET = 'competitor-shots'

export interface HandlerResult {
  status: number
  body: unknown
}

export interface ShotRow {
  competitor_id: string
  image_url: string
  shot_on: string
  tag: string
  viewer_count: number | null
  captured_at: string
  created_by: string
  /**
   * 截图时直播间的清晰度档位。读不到 / 非法 / 老扩展没传时这两个键整个省掉（不写 null），
   * 绝不因它拒绝上传：迁移还没跑时库里没有这两列，带上未知列的 insert 会被 PostgREST 整个拒掉；
   * 省掉键，「先上线网页、后跑迁移」期间的上传（含老扩展）就照常能写。读到档位时两个键一起写。
   */
  quality_tier?: QualityTier | null
  quality_auto?: boolean | null
}

export type InsertShotResult =
  | { id: string; existed?: boolean; failed?: undefined }
  | { failed: { code: string | null; message: string } }
  | null

/**
 * 库里还没有 quality_tier / quality_auto 两列（迁移还没跑）时 insert 的错误码：
 * PostgREST 的 PGRST204（schema cache 里没这一列）、Postgres 的 42703（undefined_column）。
 */
const MISSING_COLUMN_CODES = new Set(['PGRST204', '42703'])

export interface QuickShotDeps {
  /**
   * 校验 Bearer 令牌。三种结果必须分清：
   * - 令牌有效 → 返回 `{ id }`
   * - 令牌无效 / 已过期 → 返回 `null`（服务层回 401，扩展据此续期、仍不行才登出）
   * - Supabase Auth 暂时不可用（5xx、限流、断网）→ **抛错**（服务层回 503，扩展不会因此登出）
   */
  verifyToken: (token: string) => Promise<{ id: string } | null>
  /** TikTok 平台的全部竞品（含子级成员）；查询失败返回 null。 */
  listCompetitors: () => Promise<CompetitorRef[] | null>
  validateImage: (file: { type: string; size: number }) => { ok: true } | { ok: false; error: 'type' | 'size' }
  uploadImage: (bucket: string, file: File) => Promise<{ url: string; error: null } | { url: null; error: 'upload_failed' }>
  /** 同一上传人、同一竞品、同一读数时刻已有的截图 id（重试去重用）；没有返回 null。 */
  findShot: (createdBy: string, competitorId: string, capturedAtIso: string) => Promise<string | null>
  /**
   * 上传人 createdBy 在这些竞品、这些截图时刻上已有的截图（暂存区核对用）；查询失败返回 null。
   * 两个列表是「任意组合」的条件，精确到哪个竞品配哪个时刻由服务层再对一遍。
   */
  findShotsAt: (
    createdBy: string,
    competitorIds: string[],
    capturedAtIsos: string[],
  ) => Promise<{ competitor_id: string; captured_at: string }[] | null>
  /**
   * existed=true：insert 撞了唯一索引（双击 / 并发重试），返回的是先到的那一行的 id，这次并没有新写入。
   * failed：insert 被库拒掉，带上错误码与信息（不含行内容），服务层据此判断是不是「库里还没有清晰度两列」；
   * null：别的失败（如认领不到先到的那一行），不带可判断的信息。
   */
  insertShot: (row: ShotRow) => Promise<InsertShotResult>
  /**
   * 重复认领旧行时，给「还没有档位」的旧行补上这次读到的清晰度。
   * 契约：只在旧行 quality_tier 仍为空时才写（原子的条件更新），已有档位绝不覆盖。
   * 失败返回 `{ code, message }`（成功返回 null）；服务层只记日志，不影响上传结果。
   */
  backfillQuality: (
    shotId: string,
    quality: { tier: QualityTier; auto: boolean | null },
  ) => Promise<{ code: string | null; message: string } | null>
  insertReadings: (rows: ReadingRow[]) => Promise<boolean>
  /**
   * created_by=userId、tag=live_manual、上传时刻 created_at 落在 [startIso, endIso) 的截图数；查询失败返回 null。
   * 按上传时刻算「今天」：补传昨天截的图，今天也算一张（归档日期 shot_on 仍是截图那天）。
   */
  countTodayUploads: (userId: string, day: { startIso: string; endIso: string }) => Promise<number | null>
  now: () => number
}

function fail(status: number, error: string): HandlerResult {
  return { status, body: { data: null, error } }
}

// 截图写进去之后的依赖调用都走这里：抛错也只退回兜底值，不能让「已经写成功」变成整体失败
async function safely<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await fn()
  } catch {
    return fallback
  }
}

type AuthOutcome = { ok: true; user: { id: string } } | { ok: false; result: HandlerResult }

// 令牌没带 / 无效 → 401；鉴权服务自己出问题（verifyToken 抛错）→ 503，
// 不能混成 401，否则扩展会以为令牌坏了而强制续期、再失败后把用户登出
async function authenticate(deps: QuickShotDeps, req: Request): Promise<AuthOutcome> {
  const token = bearerToken(req.headers.get('authorization'))
  if (!token) return { ok: false, result: fail(401, 'unauthorized') }
  let user: { id: string } | null
  try {
    user = await deps.verifyToken(token)
  } catch {
    return { ok: false, result: fail(503, 'auth_unavailable') }
  }
  return user ? { ok: true, user } : { ok: false, result: fail(401, 'unauthorized') }
}

export function createQuickShotHandlers(deps: QuickShotDeps) {
  async function post(req: Request): Promise<HandlerResult> {
    const auth = await authenticate(deps, req)
    if (!auth.ok) return auth.result
    const user = auth.user

    let form: FormData
    try {
      form = await req.formData()
    } catch {
      return fail(400, 'invalid_form_data')
    }

    const file = form.get('file')
    if (!(file instanceof File)) return fail(400, 'file_required')
    const validated = deps.validateImage(file)
    if (!validated.ok) return fail(400, validated.error === 'type' ? 'invalid_type' : 'file_too_large')

    const handle = normalizeHandle(form.get('handle'))
    if (!handle) return fail(400, 'handle_required')

    const competitors = await deps.listCompetitors()
    if (!competitors) return fail(500, 'db_error')
    const library = indexByHandle(competitors)
    const target = library.get(handle)
    // 不在库就什么都不写——截图要挂在某个竞品名下，没有归属的图不入桶
    if (!target) return fail(404, 'not_in_library')

    const capturedAt = resolveCapturedAt(form.get('captured_at'), deps.now())
    const capturedAtIso = new Date(capturedAt).toISOString()
    const shotOn = shotOnFor(capturedAt)
    // 当前房间人数原文同样过 16 字符闸门：超长按「没读到」处理，不喂给人数解析、不入库
    const viewerText = parseViewerText(form.get('viewer_text'))
    // 清晰度只是附加信息：缺失、非法、越界都当没读到（两列 null），不影响上传
    const quality = parseShotQuality(form.get('quality_tier'), form.get('quality_auto'))

    // 重试幂等：第一次其实全部写成功、只是响应在路上丢了，人点重试时同一读数时刻会再来一次——
    // 不重复传桶、不重复写截图；读数照常补写（route 层是 upsert 忽略重复），
    // 顺带把上次 207 没写进去的读数补上
    const existingId = await deps.findShot(user.id, target.id, capturedAtIso)
    let shotId: string
    // 这次上传认领的是已有的行（重试命中旧截图，或并发时撞唯一索引认领了先到的行）
    let claimedExisting = false
    if (existingId) {
      shotId = existingId
      claimedExisting = true
    } else {
      const uploaded = await deps.uploadImage(SHOT_BUCKET, file)
      if (uploaded.url === null) return fail(500, 'upload_failed')

      const row: ShotRow = {
        competitor_id: target.id,
        image_url: uploaded.url,
        shot_on: shotOn,
        tag: QUICK_SHOT_TAG,
        viewer_count: toViewerCount(viewerText),
        captured_at: capturedAtIso,
        created_by: user.id,
        ...(quality.tier === null ? {} : { quality_tier: quality.tier, quality_auto: quality.auto }),
      }
      let shot = await deps.insertShot(row)
      // 部署顺序容错：网页先上线、迁移后跑，而扩展 0.4.0 已经在发档位——库里缺这两列时整条 insert 会被拒。
      // 图已经传好了（不再传第二次），去掉两个质量键重插一次；档位只是附加信息，缺了不该让截图丢掉。
      if (shot?.failed) {
        console.error('[quick-shot] insertShot', shot.failed.code, shot.failed.message)
        if (quality.tier !== null && shot.failed.code !== null && MISSING_COLUMN_CODES.has(shot.failed.code)) {
          const { quality_tier: _t, quality_auto: _a, ...plain } = row
          shot = await deps.insertShot(plain)
          if (shot?.failed) console.error('[quick-shot] insertShot (without quality)', shot.failed.code, shot.failed.message)
        }
      }
      if (!shot || shot.failed) return fail(500, 'db_error')
      shotId = shot.id
      claimedExisting = shot.existed === true
    }

    // 旧行是没读到档位时写的（老扩展、或当时没读出来），这次读到了就补上；已有档位的行不动（条件更新由 dep 保证）。
    // 只是附加信息：失败只记错误码与信息，不改变这次上传的成功响应。
    if (claimedExisting && quality.tier !== null) {
      const tier = quality.tier
      let failed: { code: string | null; message: string } | null
      try {
        failed = await deps.backfillQuality(shotId, { tier, auto: quality.auto })
      } catch (e) {
        failed = { code: null, message: e instanceof Error ? e.message : 'backfillQuality threw' }
      }
      if (failed) console.error('[quick-shot] backfillQuality', failed.code, failed.message)
    }

    const readings = buildReadings({
      library,
      current: { competitorId: target.id, viewerText, viewerSource: parseViewerSource(form.get('viewer_source')) },
      coLive: parseCoLive(form.get('co_live')),
      capturedAtIso,
      shotId,
      userId: user.id,
    })
    const readingsOk = readings.length === 0 || (await safely(() => deps.insertReadings(readings), false))
    // 「今天」与 GET 同一口径：服务器当下所在的日本时间自然日，按上传时刻（created_at）计
    const todayUploads = await safely(() => deps.countTodayUploads(user.id, jstDayBounds(deps.now())), null)

    // 截图已经写进去了：读数失败不能报整体失败（否则人会重传一张重复的），用 207 如实说部分成功
    return {
      status: readingsOk ? 201 : 207,
      body: {
        data: {
          competitor_name: target.display_name || target.handle,
          shot_id: shotId,
          readings: readingsOk ? readings.length : 0,
          today_uploads: todayUploads,
        },
        error: readingsOk ? null : 'readings_failed',
      },
    }
  }

  async function get(req: Request): Promise<HandlerResult> {
    const auth = await authenticate(deps, req)
    if (!auth.ok) return auth.result
    const user = auth.user
    const todayUploads = await deps.countTodayUploads(user.id, jstDayBounds(deps.now()))
    if (todayUploads === null) return fail(500, 'db_error')
    const shots = new URL(req.url).searchParams.get('shots')
    if (shots === null) return { status: 200, body: { data: { today_uploads: todayUploads }, error: null } }
    const uploaded = await safely(() => findUploaded(user.id, parseShotKeys(shots)), null)
    return { status: 200, body: { data: { today_uploads: todayUploads, uploaded }, error: null } }
  }

  // 暂存区里哪些截图后台已经有了：上传途中弹窗被关掉时，图其实已经写进去、插件却没收到回执，
  // 插件据此在缩略图上标「已上传」。只是提示，任何一步失败都回 null（不知道），不影响今日计数
  async function findUploaded(userId: string, keys: ShotKey[]): Promise<string[] | null> {
    if (keys.length === 0) return []
    const competitors = await deps.listCompetitors()
    if (!competitors) return null
    const library = indexByHandle(competitors)
    const wanted = keys.flatMap((k) => {
      const c = library.get(k.handle)
      return c ? [{ key: k.key, competitorId: c.id, ms: k.ms }] : []
    })
    if (wanted.length === 0) return []
    const rows = await deps.findShotsAt(
      userId,
      Array.from(new Set(wanted.map((w) => w.competitorId))),
      Array.from(new Set(wanted.map((w) => new Date(w.ms).toISOString()))),
    )
    if (!rows) return null
    // 库里的时刻按毫秒比，不按字符串比：PostgREST 回的是「+00:00」写法，和 toISOString 的「Z」对不上
    const have = new Set(rows.map((r) => `${r.competitor_id}@${Date.parse(r.captured_at)}`))
    return wanted.filter((w) => have.has(`${w.competitorId}@${w.ms}`)).map((w) => w.key)
  }

  return { post, get }
}
