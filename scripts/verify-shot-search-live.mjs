// 截图库检索的「真库」核对脚本（只读）。
//
// 背景：游标翻页（src/lib/competitors/shotSearchService.ts / shotSearchQuery.ts）只在内存替身里测过。
// 下面三件事需要在真 PostgREST 上核对一次：
//   (1) 游标里带双引号的微秒时间戳 `captured_at.eq."2026-11-20T03:04:05.123456+00:00"` 写进 `.or()` 是否被接受；
//   (2) 同一条查询上多个 `.or()`（清晰度混选 + 游标）是否被真 PostgREST 当作 AND；
//   (3) 迁移 20261127124106 的两列与约束是否存在、库里的值是否合规。
//
// 用法：
//   1. 在仓库根目录的 .env.local 里放 NEXT_PUBLIC_SUPABASE_URL 与 SUPABASE_SERVICE_ROLE_KEY
//      （或直接导出同名环境变量；已导出的环境变量优先于 .env.local）。缺任何一个都会拒绝运行。
//   2. 运行：
//        npm run verify:shot-search
//        node --experimental-strip-types scripts/verify-shot-search-live.mjs [--page-size N] [--dotenv 路径]
//      --page-size N  指定翻页的页大小（1..999，默认 60）；数据不足以翻出第二页时自动再用一个小页大小补跑。
//
// 严格只读：
//   - supabase 客户端被包了两层守卫：`from()` 返回的构造器只放行 `.select()`（insert/update/upsert/delete 一律抛错，
//     `rpc` 默认整个禁用，auth/storage 等其余成员也禁用）；底层 fetch 只放行 GET / HEAD，任何别的 HTTP 方法抛错。
//   - 不打印任何密钥；错误信息输出前会抹掉 URL 与密钥原文。
//
// 输出怎么读：
//   每项检查一行 PASS / FAIL / SKIP + 一句原因，失败时附上出问题的行 id（最多 10 个）。
//   A 列是否存在（缺列则 B–F 全部 SKIP）；B 全序翻页对账；C 并列/空值边界翻页；D 带引号时间戳探测；
//   E 清晰度 `.or()` 与游标 `.or()` 的 AND 语义；F 清晰度档位格式。
//   末行 `ALL CHECKS PASSED`（退出码 0）或 `FAILED`（退出码 1；有任何 FAIL，或 A 失败导致后续被跳过，都算 FAILED）。
//   「默认 30 天窗口」= 含今天（UTC）在内最近 30 天的 shot_on，与截图库页面的默认范围一致。
//   比对期间若有别人在写表，翻页对账可能出现假失败；重跑一次再看。
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createClient } from '@supabase/supabase-js'
import { fetchAllRows } from '../src/lib/supabase/fetchAll.ts'
import { createShotSearchService } from '../src/lib/competitors/shotSearchService.ts'
import { decodeCursor, isValidCursorTimestamp } from '../src/lib/competitors/shotSearchQuery.ts'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
export const DEFAULT_PAGE_SIZE = 60
/** limit(pageSize + 1) 不能超过 PostgREST 默认的 1000 行上限，否则会被静默截断。 */
export const MAX_PAGE_SIZE = 999
export const FULL_TABLE_ROW_LIMIT = 5000
export const URL_ENV = 'NEXT_PUBLIC_SUPABASE_URL'
export const KEY_ENV = 'SUPABASE_SERVICE_ROLE_KEY'
export const MIGRATION = '20261127124106'
export const TIER_RE = /^(original|[0-9]{3,4}p([0-9]{2,3})?)$/
const MAX_PLAN_PAGES = 300
const SHOWN_IDS = 10

// ======================= 纯函数（有单测） =======================

/** 命令行参数 → { pageSize, envFile, help }；非法写法返回 { error }。 */
export function parseArgs(argv) {
  const out = { pageSize: null, envFile: null, help: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--help' || a === '-h') {
      out.help = true
      continue
    }
    const m = /^(--page-size|--dotenv)(?:=(.*))?$/.exec(a)
    if (!m) return { error: `unknown argument: ${a}` }
    let value = m[2]
    if (value === undefined) {
      value = argv[++i]
      if (value === undefined) return { error: `${m[1]} needs a value` }
    }
    if (m[1] === '--dotenv') {
      if (value === '') return { error: '--dotenv needs a path' }
      out.envFile = value
    } else {
      if (!/^\d+$/.test(value)) return { error: `--page-size must be an integer between 1 and ${MAX_PAGE_SIZE}` }
      const n = Number(value)
      if (n < 1 || n > MAX_PAGE_SIZE) return { error: `--page-size must be between 1 and ${MAX_PAGE_SIZE}` }
      out.pageSize = n
    }
  }
  return out
}

/** 极简 .env 解析：KEY=VALUE、可带 export、单/双引号、整行注释与未加引号值后的 ` #` 注释。 */
export function parseEnvFile(text) {
  const env = {}
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim()
    if (line === '' || line.startsWith('#')) continue
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line)
    if (!m) continue
    let v = m[2].trim()
    if ((v.startsWith('"') && v.endsWith('"') && v.length >= 2) || (v.startsWith("'") && v.endsWith("'") && v.length >= 2)) {
      v = v.slice(1, -1)
    } else {
      const hash = v.search(/\s#/)
      if (hash >= 0) v = v.slice(0, hash).trim()
    }
    env[m[1]] = v
  }
  return env
}

/** 环境变量 → { url, key, missing }。缺失的名字列在 missing 里。 */
export function resolveEnv(env) {
  const url = (env[URL_ENV] ?? '').trim()
  const key = (env[KEY_ENV] ?? '').trim()
  const missing = []
  if (url === '') missing.push(URL_ENV)
  if (key === '') missing.push(KEY_ENV)
  return { url, key, missing }
}

const WRITE_METHODS = new Set(['insert', 'update', 'upsert', 'delete'])

/** 底层 HTTP 守卫：只放行 GET / HEAD。 */
export function assertReadOnlyRequest(method) {
  const m = String(method ?? 'GET').toUpperCase()
  if (m !== 'GET' && m !== 'HEAD') throw new Error(`read-only guard: HTTP ${m} is not allowed`)
}

/** 包一层 fetch：非 GET/HEAD 直接抛错，不发请求。 */
export function makeGuardedFetch(fetchImpl) {
  return (input, init) => {
    const method = init?.method ?? (typeof input === 'object' && input !== null && 'method' in input ? input.method : 'GET')
    assertReadOnlyRequest(method)
    return fetchImpl(input, init)
  }
}

/**
 * 客户端守卫：只暴露 from()（其构造器只放行 select）和 rpc（仅限 rpcAllowlist 里的函数名，默认空 = 全禁）。
 * 访问其它成员（auth / storage / functions / channel ……）一律抛错。
 */
export function guardClient(client, { rpcAllowlist = [] } = {}) {
  const allowedRpc = new Set(rpcAllowlist)
  return {
    from(table) {
      const builder = client.from(table)
      return new Proxy(builder, {
        get(target, prop) {
          if (typeof prop === 'symbol') return Reflect.get(target, prop, target)
          if (WRITE_METHODS.has(prop)) throw new Error(`read-only guard: .${prop}() is not allowed`)
          if (prop !== 'select') throw new Error(`read-only guard: .${String(prop)}() is not allowed on a query builder`)
          return target.select.bind(target)
        },
      })
    },
    rpc(fn, ...rest) {
      if (!allowedRpc.has(fn)) throw new Error(`read-only guard: rpc(${JSON.stringify(fn)}) is not allowed`)
      return client.rpc(fn, ...rest)
    },
  }
}

/**
 * 两条 id 序列的逐项对账。完全相同才 ok；否则给出缺的、多的、重复的与第一处不同的位置。
 */
export function compareSequences(expected, actual) {
  const cmp = { ok: false, expectedCount: expected.length, actualCount: actual.length, missing: [], extra: [], duplicates: [], firstDiffIndex: -1 }
  const actualSet = new Set(actual)
  const expectedSet = new Set(expected)
  const seen = new Set()
  const dup = new Set()
  for (const id of actual) {
    if (seen.has(id)) dup.add(id)
    seen.add(id)
  }
  cmp.duplicates = Array.from(dup)
  cmp.missing = expected.filter((id) => !actualSet.has(id))
  cmp.extra = actual.filter((id) => !expectedSet.has(id))
  const n = Math.max(expected.length, actual.length)
  for (let i = 0; i < n; i++) {
    if (expected[i] !== actual[i]) {
      cmp.firstDiffIndex = i
      break
    }
  }
  cmp.ok = cmp.firstDiffIndex === -1
  return cmp
}

/** compareSequences 的结果 → { reason, ids }：一句话原因与出问题的 id。 */
export function describeMismatch(cmp) {
  if (cmp.ok) return { reason: 'sequences identical', ids: [] }
  const parts = []
  if (cmp.missing.length > 0) parts.push(`${cmp.missing.length} skipped`)
  if (cmp.extra.length > 0) parts.push(`${cmp.extra.length} unexpected`)
  if (cmp.duplicates.length > 0) parts.push(`${cmp.duplicates.length} duplicated`)
  if (parts.length === 0) parts.push('same rows but different order')
  parts.push(`first difference at index ${cmp.firstDiffIndex} (expected ${cmp.expectedCount} rows, got ${cmp.actualCount})`)
  const ids = Array.from(new Set([...cmp.missing, ...cmp.extra, ...cmp.duplicates]))
  return { reason: parts.join(', '), ids }
}

/** 汇总 → { pass, fail, skip, line, exitCode }。 */
export function summarize(results) {
  const count = (s) => results.filter((r) => r.status === s).length
  const pass = count('PASS')
  const fail = count('FAIL')
  const skip = count('SKIP')
  const failed = fail > 0
  return { pass, fail, skip, line: failed ? 'FAILED' : 'ALL CHECKS PASSED', exitCode: failed ? 1 : 0 }
}

/** 页大小：要求的（默认 60）若翻不出第二页（n <= 页大小），改用一个小的，保证至少有一个页边界。n < 2 返回 null。 */
export function pickPageSize(n, requested) {
  if (n < 2) return null
  const size = requested ?? DEFAULT_PAGE_SIZE
  if (n > size) return size
  return n > 7 ? 7 : Math.max(1, Math.floor(n / 2))
}

/** b 的、不超过 maxP 的最大约数（让「页边界恰好落在 b」）。 */
export function largestDivisorAtMost(b, maxP) {
  for (let p = Math.min(b, maxP); p >= 1; p--) if (b % p === 0) return p
  return 1
}

/** 「YYYY-MM-DD」：含 now 当天（UTC）在内最近 days 天的区间。 */
export function defaultWindow(now, days = 30) {
  const day = (d) => d.toISOString().slice(0, 10)
  const to = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
  const from = new Date(to.getTime() - (days - 1) * 86400000)
  return { from: day(from), to: day(to) }
}

const TS_PARTS = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}:\d{2})$/

/** ISO 时间戳 → 微秒整数（BigInt），保留 Date.parse 会丢掉的亚毫秒位；读不懂返回 null。 */
export function tsMicros(value) {
  if (typeof value !== 'string') return null
  const m = TS_PARTS.exec(value)
  if (!m) return null
  const ms = Date.parse(`${m[1]}${m[3]}`)
  if (Number.isNaN(ms)) return null
  return BigInt(ms) * 1000n + BigInt((m[2] ?? '').padEnd(6, '0'))
}

/** 小数秒位数（0 = 无小数）。 */
export function fractionDigits(value) {
  const m = /\.(\d+)/.exec(String(value))
  return m ? m[1].length : 0
}

/**
 * 在已按全序排好的行（{ id, shot_on, captured_at }）里找「页边界恰好落在某处」的翻页方案：
 *   - tie-group：同 shot_on+captured_at（都非空）的并列组内部，边界两侧都是组内行；
 *   - tie-group-null：键里含空值的并列组内部；
 *   - null-shot_on：边界在最后一个有 shot_on 的行之后 / 第一个 shot_on 为空的行之后；
 *   - null-captured_at：同上，针对 shot_on 非空而 captured_at 为空的第一行。
 * 页边界 b 表示第 b 行（从 0 计）是新一页的第一行；页大小取 b 的、不超过 maxP 的最大约数，保证边界会被真正走到。
 * 返回 [{ label, boundary, pageSize, pages }]；需要的页数过多（> MAX_PLAN_PAGES）的方案带 tooMany: true。
 */
export function boundaryPlans(rows, maxP = MAX_PAGE_SIZE) {
  const n = rows.length
  const keyOf = (r) => `${r.shot_on}|${r.captured_at}`
  const runs = []
  for (let i = 0; i < n; ) {
    let j = i + 1
    while (j < n && keyOf(rows[j]) === keyOf(rows[i])) j++
    runs.push({ start: i, len: j - i, hasNull: rows[i].shot_on === null || rows[i].captured_at === null })
    i = j
  }
  const bestOf = (candidates) => {
    let best = null
    for (const b of candidates) {
      if (b < 1 || b >= n) continue
      const p = largestDivisorAtMost(b, maxP)
      if (best === null || p > best.pageSize) best = { boundary: b, pageSize: p }
    }
    return best
  }
  const range = (a, z) => Array.from({ length: Math.max(0, z - a + 1) }, (_, k) => a + k)
  const plans = []
  const add = (label, best) => {
    if (best === null) return
    const pages = Math.ceil(n / best.pageSize)
    plans.push({ label, boundary: best.boundary, pageSize: best.pageSize, pages, tooMany: pages > MAX_PLAN_PAGES })
  }
  const tie = runs.find((r) => r.len >= 2 && !r.hasNull)
  if (tie) add('tie-group', bestOf(range(tie.start + 1, tie.start + tie.len - 1)))
  const tieNull = runs.find((r) => r.len >= 2 && r.hasNull)
  if (tieNull) add('tie-group-null', bestOf(range(tieNull.start + 1, tieNull.start + tieNull.len - 1)))
  const i0 = rows.findIndex((r) => r.shot_on === null)
  if (i0 >= 0) {
    add('null-shot_on:cursor-on-last-dated-row', bestOf([i0]))
    add('null-shot_on:cursor-on-first-undated-row', bestOf([i0 + 1]))
  }
  const j0 = rows.findIndex((r) => r.shot_on !== null && r.captured_at === null)
  if (j0 >= 0) {
    add('null-captured_at:cursor-on-last-timed-row', bestOf([j0]))
    add('null-captured_at:cursor-on-first-untimed-row', bestOf([j0 + 1]))
  }
  return plans
}

/** 数据里的统计：并列组、空值行数。 */
export function tieStats(rows) {
  let tieGroups = 0
  let tieRows = 0
  let nullShotOn = 0
  let nullCapturedAt = 0
  const counts = new Map()
  for (const r of rows) {
    if (r.shot_on === null) nullShotOn++
    if (r.captured_at === null) nullCapturedAt++
    const k = `${r.shot_on}|${r.captured_at}`
    counts.set(k, (counts.get(k) ?? 0) + 1)
  }
  counts.forEach((c) => {
    if (c >= 2) {
      tieGroups++
      tieRows += c
    }
  })
  return { tieGroups, tieRows, nullShotOn, nullCapturedAt }
}

/** 档位文字是否合规（与迁移里的 check 约束同一个正则）。 */
export function isTierFormatValid(v) {
  return typeof v === 'string' && TIER_RE.test(v)
}

/** A 项报错归类：'missing-column' | 'other'。 */
export function classifyColumnError(error) {
  const msg = String(error?.message ?? '')
  if (error?.code === '42703' || (/quality_(tier|auto)/i.test(msg) && /does not exist|could not find|schema cache/i.test(msg))) {
    return 'missing-column'
  }
  return 'other'
}

/** 抹掉文本里的 URL / 密钥原文。 */
export function redact(text, secrets) {
  let out = String(text)
  for (const s of secrets) if (s) out = out.split(s).join('[redacted]')
  return out
}

// ======================= 检查流程 =======================

function createReporter(write, secrets) {
  const results = []
  const record = (status, id, reason, ids = []) => {
    results.push({ status, id, reason })
    write(`${status.padEnd(5)} ${id.padEnd(4)} ${redact(reason, secrets)}\n`)
    if (ids.length > 0) {
      const shown = ids.slice(0, SHOWN_IDS).join(', ')
      write(`          offending ids: ${shown}${ids.length > SHOWN_IDS ? ` (+${ids.length - SHOWN_IDS} more)` : ''}\n`)
    }
  }
  const note = (text) => write(`      ${redact(text, secrets)}\n`)
  return { results, record, note }
}

const ORDER = [
  ['shot_on', { ascending: false, nullsFirst: false }],
  ['captured_at', { ascending: false, nullsFirst: false }],
  ['id', { ascending: false }],
]

function ordered(q) {
  for (const [col, opts] of ORDER) q = q.order(col, opts)
  return q
}

function scoped(q, scope) {
  if (scope.from) q = q.gte('shot_on', scope.from)
  if (scope.to) q = q.lte('shot_on', scope.to)
  return q
}

/** 纯 PostgREST 排序（无游标）读出范围内的全部行：真全序的「标准答案」。 */
async function fetchDataset(db, scope) {
  const res = await fetchAllRows((a, b) =>
    ordered(scoped(db.from('competitor_shots').select('id, shot_on, captured_at, quality_tier'), scope)).range(a, b),
  )
  if (res.error) throw new Error(`reading ground truth failed: ${res.error.message}`)
  return res.data
}

async function countRows(db) {
  const res = await db.from('competitor_shots').select('id', { count: 'exact', head: true })
  if (res.error) throw new Error(`count failed: ${res.error.message}`)
  return res.count ?? 0
}

/** 用真实的 searchShots（含真游标编解码与 cursorFilter 串）翻页直到取尽。 */
async function pageThrough(service, filters, pageSize, expectedCount) {
  const pageRows = []
  let cursor = null
  const maxPages = Math.ceil(expectedCount / pageSize) + 3
  for (;;) {
    if (pageRows.length >= maxPages) return { error: `did not terminate within ${maxPages} pages`, pageRows }
    const res = await service.searchShots(filters, cursor, pageSize)
    if (res.error) return { error: `page ${pageRows.length + 1}: [${res.error.code}] ${res.error.message}`, pageRows }
    const shots = res.data.shots
    if (shots.length > pageSize) return { error: `page ${pageRows.length + 1} returned ${shots.length} rows (> page size ${pageSize})`, pageRows }
    pageRows.push(shots)
    const next = res.data.nextCursor
    if (next === null) break
    cursor = decodeCursor(next)
    if (cursor === null) return { error: `page ${pageRows.length}: nextCursor does not decode`, pageRows }
  }
  return { error: null, pageRows }
}

const idsOf = (pageRows) => pageRows.flatMap((p) => p.map((s) => s.id))

async function runPagedCheck(rep, service, id, label, filters, pageSize, truthIds) {
  const run = await pageThrough(service, filters, pageSize, truthIds.length)
  const got = idsOf(run.pageRows)
  if (run.error) {
    rep.record('FAIL', id, `${label}: ${run.error} (page size ${pageSize})`)
    return
  }
  const cmp = compareSequences(truthIds, got)
  const d = describeMismatch(cmp)
  const stats = `${run.pageRows.length} pages, ${got.length} rows, page size ${pageSize}`
  if (cmp.ok) rep.record('PASS', id, `${label}: ${stats}, identical to ground-truth order`)
  else rep.record('FAIL', id, `${label}: ${d.reason} (${stats})`, d.ids)
}

export async function runChecks({ db, write, now = new Date(), requestedPageSize = null, secrets = [] }) {
  const rep = createReporter(write, secrets)
  const { record, note } = rep
  const guarded = guardClient(db)
  const service = createShotSearchService(guarded)
  const win = defaultWindow(now)
  const safe = async (id, fn) => {
    try {
      await fn()
    } catch (e) {
      record('FAIL', id, `threw: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  const skipFrom = (ids, reason) => ids.forEach((id) => record('SKIP', id, reason))

  // ---- A. 列 ----
  let columnsOk = false
  await safe('A', async () => {
    const res = await guarded.from('competitor_shots').select('quality_tier, quality_auto').limit(1)
    if (res.error) {
      if (classifyColumnError(res.error) === 'missing-column') {
        record('FAIL', 'A', `migration ${MIGRATION} not applied (${res.error.message})`)
      } else {
        record('FAIL', 'A', `could not read quality_tier / quality_auto: ${res.error.message}`)
      }
      return
    }
    columnsOk = true
    record('PASS', 'A', 'quality_tier and quality_auto are readable on competitor_shots')
  })
  if (!columnsOk) {
    skipFrom(['B1', 'B2', 'C', 'D', 'E', 'F'], 'skipped: check A failed')
    return rep.results
  }

  // ---- 取标准答案 ----
  let total = 0
  let windowRows = []
  let fullRows = null
  let dataOk = false
  await safe('B', async () => {
    total = await countRows(guarded)
    windowRows = await fetchDataset(guarded, win)
    if (total < FULL_TABLE_ROW_LIMIT) fullRows = await fetchDataset(guarded, { from: null, to: null })
    dataOk = true
    note(`table has ${total} rows; ${windowRows.length} in default window ${win.from}..${win.to}`)
  })
  if (!dataOk) {
    skipFrom(['B1', 'B2', 'C', 'D', 'E', 'F'], 'skipped: could not read ground truth')
    return rep.results
  }

  const emptyFilters = (scope) => ({ competitorIds: [], includeChildren: true, from: scope.from, to: scope.to, qualities: [] })
  const noWindow = { from: null, to: null }

  // ---- B. 全序对账 ----
  const bRun = async (id, label, rows, scope) => {
    await safe(id, async () => {
      const size = pickPageSize(rows.length, requestedPageSize)
      if (size === null) {
        record('SKIP', id, `${label}: ${rows.length} row(s), no page boundary possible`)
        return
      }
      await runPagedCheck(rep, service, id, label, emptyFilters(scope), size, rows.map((r) => r.id))
    })
  }
  await bRun('B1', `default window ${win.from}..${win.to}`, windowRows, win)
  if (fullRows !== null) await bRun('B2', 'no date window', fullRows, noWindow)
  else record('SKIP', 'B2', `no date window: table has ${total} rows (>= ${FULL_TABLE_ROW_LIMIT})`)

  const base = fullRows ?? windowRows
  const baseScope = fullRows !== null ? noWindow : win
  const baseLabel = fullRows !== null ? 'no date window' : 'default window'

  // ---- C. 并列 / 空值压力 ----
  await safe('C', async () => {
    const st = tieStats(base)
    note(
      `(${baseLabel}) tie groups: ${st.tieGroups} (${st.tieRows} rows); null shot_on: ${st.nullShotOn}; null captured_at: ${st.nullCapturedAt}`,
    )
    const plans = boundaryPlans(base)
    if (plans.length === 0) {
      record('SKIP', 'C', `${baseLabel}: no tie groups and no null shot_on / captured_at rows`)
      return
    }
    for (const plan of plans) {
      const id = 'C'
      const label = `${baseLabel}, ${plan.label}, boundary at row ${plan.boundary}`
      if (plan.tooMany) {
        record('SKIP', id, `${label}: needs page size ${plan.pageSize} (${plan.pages} pages), too many`)
        continue
      }
      await runPagedCheck(rep, service, id, label, emptyFilters(baseScope), plan.pageSize, base.map((r) => r.id))
    }
  })

  // ---- D. 带引号时间戳探测 ----
  await safe('D', async () => {
    const timed = base.filter((r) => r.captured_at !== null)
    if (timed.length === 0) {
      record('SKIP', 'D', 'no row has a captured_at')
      return
    }
    // 读回格式能否过仓库自己的游标校验（过不了，真游标会在翻页时报 next cursor not representable）
    const invalid = timed.filter((r) => !isValidCursorTimestamp(r.captured_at))
    if (invalid.length > 0) {
      record('FAIL', 'D', `${invalid.length} captured_at value(s) read back from PostgREST fail isValidCursorTimestamp (e.g. ${invalid[0].captured_at})`, invalid.map((r) => r.id))
    } else {
      record('PASS', 'D', `all ${timed.length} captured_at values read back pass isValidCursorTimestamp`)
    }
    const micro = timed.find((r) => fractionDigits(r.captured_at) >= 4) ?? null
    const pick = micro ?? timed[0]
    const v = pick.captured_at
    const vm = tsMicros(v)
    if (vm === null) {
      record('FAIL', 'D', `cannot parse probe value ${v}`, [pick.id])
      return
    }
    const probeNote = micro ? `microsecond-precision value ${v}` : `value ${v} (no microsecond-precision row exists; probing with ${fractionDigits(v)} fractional digits)`
    for (const [op, want] of [['eq', (m) => m === vm], ['gt', (m) => m > vm], ['lt', (m) => m < vm]]) {
      const res = await fetchAllRows((a, b) =>
        scoped(guarded.from('competitor_shots').select('id, captured_at'), baseScope)
          .or(`captured_at.${op}."${v}"`)
          .order('id', { ascending: true })
          .range(a, b),
      )
      const id = 'D'
      if (res.error) {
        record('FAIL', id, `PostgREST rejected captured_at.${op}."<value>": ${res.error.message}`, [pick.id])
        continue
      }
      const expected = base.filter((r) => r.captured_at !== null && want(tsMicros(r.captured_at))).map((r) => r.id)
      const got = res.data.map((r) => r.id)
      const cmp = compareSequences([...expected].sort(), [...got].sort())
      if (cmp.ok && (op !== 'eq' || got.includes(pick.id))) {
        record('PASS', id, `or=(captured_at.${op}."…") on ${probeNote}: ${got.length} row(s), matches client-side comparison`)
      } else {
        const d = describeMismatch(cmp)
        record('FAIL', id, `or=(captured_at.${op}."…") on ${probeNote}: ${d.reason}`, d.ids.length > 0 ? d.ids : [pick.id])
      }
    }
  })

  // ---- E. 多个 .or() 是 AND ----
  await safe('E', async () => {
    const counts = new Map()
    for (const r of base) if (r.quality_tier !== null && r.quality_tier !== undefined) counts.set(r.quality_tier, (counts.get(r.quality_tier) ?? 0) + 1)
    const top = Array.from(counts.entries()).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0] ?? null
    const tier = top ?? '720p'
    const qualities = ['unknown', tier]
    const pred = (t) => t === null || t === undefined || t === tier
    const matching = base.filter((r) => pred(r.quality_tier))
    const size = pickPageSize(matching.length, requestedPageSize)
    if (size === null) {
      record('SKIP', 'E', `filter unknown+${tier}: ${matching.length} matching row(s), no page boundary possible`)
      return
    }
    const filters = { ...emptyFilters(baseScope), qualities }
    const run = await pageThrough(service, filters, size, matching.length)
    if (run.error) {
      record('FAIL', 'E', `filter unknown+${tier}: ${run.error} (page size ${size})`)
      return
    }
    const bad = run.pageRows.flat().filter((s) => !pred(s.quality_tier))
    if (bad.length > 0) {
      record('FAIL', 'E', `filter unknown+${tier}: ${bad.length} returned row(s) violate the quality filter (quality .or() not ANDed with cursor .or()?)`, bad.map((s) => s.id))
      return
    }
    const plain = await fetchAllRows((a, b) =>
      ordered(scoped(guarded.from('competitor_shots').select('id'), baseScope).or(`quality_tier.is.null,quality_tier.in.(${tier})`)).range(a, b),
    )
    if (plain.error) {
      record('FAIL', 'E', `plain quality query failed: ${plain.error.message}`)
      return
    }
    const got = idsOf(run.pageRows)
    const plainIds = plain.data.map((r) => r.id)
    const cmp = compareSequences(plainIds, got)
    const clientCmp = compareSequences(matching.map((r) => r.id), plainIds)
    const stats = `${run.pageRows.length} pages, ${got.length} rows, page size ${size}`
    if (!cmp.ok) {
      const d = describeMismatch(cmp)
      record('FAIL', 'E', `filter unknown+${tier}: paged result differs from plain quality query: ${d.reason} (${stats})`, d.ids)
    } else if (!clientCmp.ok) {
      const d = describeMismatch(clientCmp)
      record('FAIL', 'E', `filter unknown+${tier}: plain quality query differs from client-side filter: ${d.reason}`, d.ids)
    } else {
      const extra = top === null ? '; no tier in data, probed with absent tier 720p' : ''
      record('PASS', 'E', `filter unknown+${tier}: every row satisfies the filter on every page; ${stats}; equals plain query${extra}`)
    }
  })

  // ---- F. 档位格式 ----
  await safe('F', async () => {
    const head = await guarded.from('competitor_shots').select('id', { count: 'exact', head: true }).not('quality_tier', 'is', null)
    if (head.error) {
      record('FAIL', 'F', `count query failed: ${head.error.message}`)
      return
    }
    const res = await fetchAllRows((a, b) =>
      guarded.from('competitor_shots').select('id, quality_tier').not('quality_tier', 'is', null).order('id', { ascending: true }).range(a, b),
    )
    if (res.error) {
      record('FAIL', 'F', `reading quality_tier values failed: ${res.error.message}`)
      return
    }
    const bad = res.data.filter((r) => !isTierFormatValid(r.quality_tier))
    const distinct = Array.from(new Set(res.data.map((r) => r.quality_tier))).sort()
    note(`${head.count ?? res.data.length} row(s) with non-null quality_tier; distinct: ${distinct.join(', ') || '(none)'}`)
    if (bad.length > 0) {
      record('FAIL', 'F', `${bad.length} quality_tier value(s) violate ${TIER_RE} (e.g. ${JSON.stringify(bad[0].quality_tier)})`, bad.map((r) => r.id))
    } else {
      record('PASS', 'F', `${head.count ?? res.data.length} non-null quality_tier value(s), none violates the format`)
    }
  })

  return rep.results
}

// ======================= 入口 =======================

export async function main(argv, { write = (s) => process.stdout.write(s), writeErr = (s) => process.stderr.write(s), env = process.env } = {}) {
  const args = parseArgs(argv)
  if (args.error) {
    writeErr(`${args.error}\nusage: node --experimental-strip-types scripts/verify-shot-search-live.mjs [--page-size N] [--dotenv PATH]\n`)
    return 1
  }
  if (args.help) {
    write('usage: node --experimental-strip-types scripts/verify-shot-search-live.mjs [--page-size N] [--dotenv PATH]\nread-only; see the header comment of the script.\n')
    return 0
  }
  const envFile = args.envFile ?? join(ROOT, '.env.local')
  const merged = { ...(existsSync(envFile) ? parseEnvFile(readFileSync(envFile, 'utf8')) : {}), ...Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined && v !== '')) }
  const { url, key, missing } = resolveEnv(merged)
  if (missing.length > 0) {
    writeErr(
      `Refusing to run: ${missing.join(' and ')} not set.\n` +
        `Set ${URL_ENV} (the project URL) and ${KEY_ENV} (the service role key) in ${envFile} or as environment variables.\n` +
        'Nothing was contacted.\n',
    )
    return 1
  }
  let host = ''
  try {
    host = new URL(url).host
  } catch {
    writeErr(`Refusing to run: ${URL_ENV} is not a valid URL.\n`)
    return 1
  }
  const client = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: makeGuardedFetch(globalThis.fetch.bind(globalThis)) },
  })
  write(`verify-shot-search-live: read-only run against ${host}\n`)
  let results
  try {
    results = await runChecks({ db: client, write, requestedPageSize: args.pageSize, secrets: [key, url] })
  } catch (e) {
    writeErr(`${redact(e instanceof Error ? e.message : String(e), [key, url])}\n`)
    return 1
  }
  const s = summarize(results)
  write(`\n${s.pass} PASS, ${s.fail} FAIL, ${s.skip} SKIP\n${s.line}\n`)
  return s.exitCode
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2))
}
