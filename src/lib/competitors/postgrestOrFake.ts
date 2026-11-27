// src/lib/competitors/postgrestOrFake.ts
// 测试辅助（不含 test()，无需登记进 package.json）：PostgREST 查询构造器内存替身共用的 `.or()` 串解释器。
// 被 shotSearchQuery.test.ts 与 shot-search-api.integration.test.ts 共用，免得两份拷贝各改各的。
//
// 解释的是 PostgREST 逻辑树语法：`or(...)` / `and(...)` 嵌套、`col.op.value` 叶子（is.null、eq、lt、gt、in.(a,b)），
// 带双引号的值可含 `:` `.` `,` `(` `)`。比较语义取 SQL：与 NULL 比较不为真。
// 时间列（captured_at / started_at / ended_at）按微秒整数比较（库里读回的就是微秒精度），其余列按字符串比较。
import assert from 'node:assert/strict'

/** 时间戳 → 微秒整数，保留 6 位小数精度。 */
export function micros(v: string): bigint {
  const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}:\d{2})$/.exec(v)
  if (!m) throw new Error(`fake: bad timestamp ${v}`)
  const base = BigInt(Date.parse(`${m[1]}${m[3]}`)) * BigInt(1000)
  return base + BigInt((m[2] ?? '').padEnd(6, '0'))
}

export function compare(col: string, a: unknown, b: unknown): number {
  if (col === 'captured_at' || col === 'started_at' || col === 'ended_at') {
    const x = micros(String(a))
    const y = micros(String(b))
    return x < y ? -1 : x > y ? 1 : 0
  }
  const x = String(a)
  const y = String(b)
  return x < y ? -1 : x > y ? 1 : 0
}

/** 切逻辑树里一个逗号分隔的列表（顶层；括号与双引号内的逗号不切）。 */
export function splitTop(s: string): string[] {
  const out: string[] = []
  let depth = 0
  let inQ = false
  let cur = ''
  for (const ch of s) {
    if (ch === '"') inQ = !inQ
    if (!inQ && ch === '(') depth++
    if (!inQ && ch === ')') depth--
    if (!inQ && depth === 0 && ch === ',') {
      out.push(cur)
      cur = ''
    } else cur += ch
  }
  out.push(cur)
  return out
}

/** 对一行求值一个逻辑树表达式（如 `or(shot_on.lt.2026-11-02,shot_on.is.null)`）。 */
export function evalExpr(expr: string, row: object): boolean {
  const m = /^(and|or)\((.*)\)$/.exec(expr)
  if (m) {
    const parts = splitTop(m[2]).map((p) => evalExpr(p, row))
    return m[1] === 'and' ? parts.every(Boolean) : parts.some(Boolean)
  }
  const [col, op, ...rest] = expr.split('.')
  let val = rest.join('.')
  const v = (row as Record<string, unknown>)[col]
  if (op === 'is') {
    assert.equal(val, 'null', `fake: unsupported is.${val}`)
    return v === null || v === undefined
  }
  if (op === 'in') {
    assert.match(val, /^\(.*\)$/, `fake: bad in list ${val}`)
    if (v === null || v === undefined) return false
    return splitTop(val.slice(1, -1)).includes(String(v))
  }
  if (val.startsWith('"') && val.endsWith('"')) val = val.slice(1, -1)
  if (v === null || v === undefined) return false // SQL：与 NULL 比较不为真
  const c = compare(col, v, val)
  if (op === 'eq') return c === 0
  if (op === 'lt') return c < 0
  if (op === 'gt') return c > 0
  if (op === 'gte') return c >= 0
  if (op === 'lte') return c <= 0
  throw new Error(`fake: unsupported op ${op} in ${expr}`)
}
