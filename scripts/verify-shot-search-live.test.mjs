import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  assertReadOnlyRequest,
  boundaryPlans,
  classifyColumnError,
  compareSequences,
  defaultWindow,
  describeMismatch,
  fractionDigits,
  guardClient,
  isTierFormatValid,
  largestDivisorAtMost,
  main,
  makeGuardedFetch,
  parseArgs,
  parseEnvFile,
  pickPageSize,
  redact,
  resolveEnv,
  summarize,
  tieStats,
  tsMicros,
} from './verify-shot-search-live.mjs'

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'verify-shot-search-live.mjs')

// ---- 守卫 ----

function fakeClient() {
  const calls = []
  const builder = {
    select: (...a) => (calls.push(['select', ...a]), { filter: true }),
    insert: () => calls.push(['insert']),
    update: () => calls.push(['update']),
    upsert: () => calls.push(['upsert']),
    delete: () => calls.push(['delete']),
    rpc: () => calls.push(['builder.rpc']),
  }
  return { calls, from: (t) => (calls.push(['from', t]), builder), rpc: (fn) => (calls.push(['rpc', fn]), 'rpc-result'), auth: {} }
}

test('guardClient allows from().select()', () => {
  const c = fakeClient()
  const g = guardClient(c)
  assert.deepEqual(g.from('competitor_shots').select('id', { head: true }), { filter: true })
  assert.deepEqual(c.calls, [['from', 'competitor_shots'], ['select', 'id', { head: true }]])
})

test('guardClient throws on every write method and does not reach the client', () => {
  for (const m of ['insert', 'update', 'upsert', 'delete']) {
    const c = fakeClient()
    assert.throws(() => guardClient(c).from('t')[m]({}), /read-only guard/, m)
    assert.deepEqual(c.calls, [['from', 't']], `${m} must not be called`)
  }
})

test('guardClient blocks other builder members, rpc by default, and other client members', () => {
  const c = fakeClient()
  const g = guardClient(c)
  assert.throws(() => g.from('t').rpc, /read-only guard/)
  assert.throws(() => g.rpc('anything'), /read-only guard/)
  assert.equal(g.auth, undefined)
  assert.equal(guardClient(c, { rpcAllowlist: ['safe_fn'] }).rpc('safe_fn'), 'rpc-result')
  assert.throws(() => guardClient(c, { rpcAllowlist: ['safe_fn'] }).rpc('other'), /read-only guard/)
})

test('assertReadOnlyRequest / makeGuardedFetch pass GET and HEAD only', async () => {
  assertReadOnlyRequest('GET')
  assertReadOnlyRequest('head')
  assertReadOnlyRequest(undefined)
  for (const m of ['POST', 'PATCH', 'PUT', 'DELETE']) assert.throws(() => assertReadOnlyRequest(m), /HTTP/)
  const seen = []
  const f = makeGuardedFetch(async (u, init) => (seen.push([u, init?.method]), 'ok'))
  assert.equal(await f('http://x', { method: 'GET' }), 'ok')
  assert.equal(await f('http://x'), 'ok')
  assert.throws(() => f('http://x', { method: 'POST' }), /HTTP POST/)
  assert.equal(seen.length, 2)
})

// ---- 对账 ----

test('compareSequences: identical', () => {
  const c = compareSequences(['a', 'b', 'c'], ['a', 'b', 'c'])
  assert.equal(c.ok, true)
  assert.equal(c.firstDiffIndex, -1)
})

test('compareSequences: skipped, extra, duplicate and reorder are all caught', () => {
  const skipped = compareSequences(['a', 'b', 'c'], ['a', 'c'])
  assert.equal(skipped.ok, false)
  assert.deepEqual(skipped.missing, ['b'])
  assert.equal(skipped.firstDiffIndex, 1)

  const dup = compareSequences(['a', 'b'], ['a', 'b', 'b'])
  assert.deepEqual(dup.duplicates, ['b'])
  assert.equal(dup.ok, false)

  const extra = compareSequences(['a'], ['a', 'z'])
  assert.deepEqual(extra.extra, ['z'])

  const reorder = compareSequences(['a', 'b'], ['b', 'a'])
  assert.equal(reorder.ok, false)
  assert.deepEqual([reorder.missing, reorder.extra, reorder.duplicates], [[], [], []])
  assert.match(describeMismatch(reorder).reason, /different order/)
  assert.deepEqual(describeMismatch(dup).ids, ['b'])
  assert.equal(describeMismatch(compareSequences(['a'], ['a'])).ids.length, 0)
})

// ---- 参数 / 环境 ----

test('parseArgs', () => {
  assert.deepEqual(parseArgs([]), { pageSize: null, envFile: null, help: false })
  assert.equal(parseArgs(['--page-size', '7']).pageSize, 7)
  assert.equal(parseArgs(['--page-size=999']).pageSize, 999)
  assert.equal(parseArgs(['--dotenv', '/x/y']).envFile, '/x/y')
  assert.equal(parseArgs(['-h']).help, true)
  for (const bad of [['--page-size'], ['--page-size', 'abc'], ['--page-size', '0'], ['--page-size', '1000'], ['--page-size', '-3'], ['--page-size', '1.5'], ['--nope']]) {
    assert.ok(parseArgs(bad).error, JSON.stringify(bad))
  }
})

test('parseEnvFile handles comments, export, quotes and inline comments', () => {
  const env = parseEnvFile('# c\nA=1\nexport B="two words"\nC=\'x\'\nD=val # tail\n\nE = spaced\nbad line\nF=a#b\r\n')
  assert.deepEqual(env, { A: '1', B: 'two words', C: 'x', D: 'val', E: 'spaced', F: 'a#b' })
})

test('resolveEnv reports which names are missing', () => {
  assert.deepEqual(resolveEnv({}).missing, ['NEXT_PUBLIC_SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'])
  assert.deepEqual(resolveEnv({ NEXT_PUBLIC_SUPABASE_URL: 'https://x.supabase.co' }).missing, ['SUPABASE_SERVICE_ROLE_KEY'])
  assert.deepEqual(resolveEnv({ NEXT_PUBLIC_SUPABASE_URL: ' u ', SUPABASE_SERVICE_ROLE_KEY: ' k ' }), { url: 'u', key: 'k', missing: [] })
})

test('main refuses to run without env and names the variables (nothing contacted)', async () => {
  let out = ''
  let err = ''
  const code = await main(['--dotenv', '/definitely/not/here/.env'], { env: {}, write: (s) => (out += s), writeErr: (s) => (err += s) })
  assert.equal(code, 1)
  assert.equal(out, '')
  assert.match(err, /NEXT_PUBLIC_SUPABASE_URL/)
  assert.match(err, /SUPABASE_SERVICE_ROLE_KEY/)
})

test('script run as a process without env exits 1 with the message', () => {
  const r = spawnSync(process.execPath, ['--experimental-strip-types', SCRIPT, '--dotenv', '/definitely/not/here/.env'], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH },
  })
  assert.equal(r.status, 1)
  assert.match(r.stderr, /Refusing to run/)
  assert.match(r.stderr, /SUPABASE_SERVICE_ROLE_KEY/)
})

// ---- 其余纯函数 ----

test('summarize', () => {
  assert.deepEqual(summarize([{ status: 'PASS' }, { status: 'SKIP' }]), { pass: 1, fail: 0, skip: 1, line: 'ALL CHECKS PASSED', exitCode: 0 })
  const s = summarize([{ status: 'PASS' }, { status: 'FAIL' }, { status: 'SKIP' }])
  assert.equal(s.line, 'FAILED')
  assert.equal(s.exitCode, 1)
})

test('pickPageSize guarantees a page boundary', () => {
  assert.equal(pickPageSize(1, null), null)
  assert.equal(pickPageSize(500, null), 60)
  assert.equal(pickPageSize(61, null), 60)
  assert.equal(pickPageSize(60, null), 7)
  assert.equal(pickPageSize(5, null), 2)
  assert.equal(pickPageSize(2, null), 1)
  assert.equal(pickPageSize(100, 25), 25)
  assert.equal(pickPageSize(10, 25), 7)
})

test('largestDivisorAtMost / defaultWindow / tsMicros / fractionDigits / tier format / redact / classify', () => {
  assert.equal(largestDivisorAtMost(12, 5), 4)
  assert.equal(largestDivisorAtMost(13, 5), 1)
  assert.equal(largestDivisorAtMost(7, 999), 7)
  assert.deepEqual(defaultWindow(new Date('2026-11-27T23:30:00Z')), { from: '2026-10-29', to: '2026-11-27' })

  assert.equal(tsMicros('2026-11-20T03:04:05.123456+00:00'), tsMicros('2026-11-20T03:04:05.123456Z'))
  assert.equal(tsMicros('2026-11-20T03:04:05.123457+00:00') - tsMicros('2026-11-20T03:04:05.123456+00:00'), 1n)
  assert.equal(tsMicros('2026-11-20T03:04:05+00:00') + 500000n, tsMicros('2026-11-20T03:04:05.5+00:00'))
  assert.equal(tsMicros('2026-11-20T04:04:05+01:00'), tsMicros('2026-11-20T03:04:05Z'))
  assert.equal(tsMicros('nope'), null)
  assert.equal(fractionDigits('2026-11-20T03:04:05.123456+00:00'), 6)
  assert.equal(fractionDigits('2026-11-20T03:04:05+00:00'), 0)

  for (const ok of ['original', '720p', '1080p60', '1080p120', '480p']) assert.equal(isTierFormatValid(ok), true, ok)
  for (const bad of ['', 'Original', '72p', '720', '720p6', '12345p', '720p60x', null, 5]) assert.equal(isTierFormatValid(bad), false, String(bad))

  assert.equal(redact('GET https://abc.supabase.co key=SECRET', ['SECRET', 'https://abc.supabase.co']), 'GET [redacted] key=[redacted]')
  assert.equal(classifyColumnError({ code: '42703', message: 'x' }), 'missing-column')
  assert.equal(classifyColumnError({ message: 'column competitor_shots.quality_tier does not exist' }), 'missing-column')
  assert.equal(classifyColumnError({ message: 'TypeError: fetch failed' }), 'other')
})

test('tieStats and boundaryPlans on a crafted sequence', () => {
  const r = (id, shot_on, captured_at) => ({ id, shot_on, captured_at })
  const rows = [
    r('1', '2026-11-20', '2026-11-20T10:00:00+00:00'),
    r('2', '2026-11-20', '2026-11-20T09:00:00+00:00'),
    r('3', '2026-11-20', '2026-11-20T09:00:00+00:00'),
    r('4', '2026-11-20', '2026-11-20T09:00:00+00:00'),
    r('5', '2026-11-20', null),
    r('6', '2026-11-19', null),
    r('7', '2026-11-19', null),
    r('8', null, null),
  ]
  assert.deepEqual(tieStats(rows), { tieGroups: 2, tieRows: 5, nullShotOn: 1, nullCapturedAt: 4 })
  const plans = boundaryPlans(rows)
  const byLabel = Object.fromEntries(plans.map((p) => [p.label, p]))
  // tie group occupies indexes 1..3; boundary must fall at 2 or 3 and page size must divide it
  assert.ok([2, 3].includes(byLabel['tie-group'].boundary))
  assert.equal(byLabel['tie-group'].boundary % byLabel['tie-group'].pageSize, 0)
  assert.equal(byLabel['tie-group-null'].boundary, 6)
  assert.equal(byLabel['null-shot_on:cursor-on-last-dated-row'].boundary, 7)
  assert.equal(byLabel['null-captured_at:cursor-on-last-timed-row'].boundary, 4)
  for (const p of plans) {
    assert.ok(p.boundary >= 1 && p.boundary < rows.length)
    assert.equal(p.boundary % p.pageSize, 0)
  }
  assert.deepEqual(boundaryPlans([r('1', '2026-11-20', '2026-11-20T10:00:00+00:00'), r('2', '2026-11-19', '2026-11-19T10:00:00+00:00')]), [])
})
