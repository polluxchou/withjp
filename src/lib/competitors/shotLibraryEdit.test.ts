import { test } from 'node:test'
import assert from 'node:assert/strict'
import { applyFilterEdit, resolveDateDraft, withDate } from './shotLibraryEdit.ts'
import { readFilters, type ShotLibraryFilters } from './shotLibraryUrl.ts'

const ID1 = '11111111-1111-4111-8111-111111111111'

const base: ShotLibraryFilters = { competitorIds: [], includeChildren: true, from: '2026-11-01', to: '2026-11-26', qualities: [] }
const toggleQ = (q: '720p' | '1080p') => (f: ShotLibraryFilters): ShotLibraryFilters =>
  ({ ...f, qualities: f.qualities.includes(q) ? f.qualities.filter((x) => x !== q) : [...f.qualities, q] })

test('resolveDateDraft：空串提交为不限；合法日期提交；写到一半 / 年份越界的不提交', () => {
  assert.deepEqual(resolveDateDraft(''), { commit: true, value: '' })
  assert.deepEqual(resolveDateDraft('2026-11-26'), { commit: true, value: '2026-11-26' })
  for (const draft of ['0002-11-26', '0020-11-26', '0202-11-26', '1899-12-31', '3000-01-01', '2026-02-30', '2026-9-1', 'abc', '2026-11']) {
    assert.deepEqual(resolveDateDraft(draft), { commit: false }, draft)
  }
  assert.deepEqual(resolveDateDraft('1900-01-01'), { commit: true, value: '1900-01-01' })
  assert.deepEqual(resolveDateDraft('2999-12-31'), { commit: true, value: '2999-12-31' })
})

test('withDate：设置一端；起止颠倒时交换，两个输入框都显示交换后的值', () => {
  assert.deepEqual(withDate(base, 'to', '2026-11-30'), { ...base, to: '2026-11-30' })
  const swapped = withDate(base, 'from', '2026-12-05')
  assert.deepEqual([swapped.from, swapped.to], ['2026-11-26', '2026-12-05'])
  const swapped2 = withDate(base, 'to', '2026-10-01')
  assert.deepEqual([swapped2.from, swapped2.to], ['2026-10-01', '2026-11-01'])
  // 另一端为空不交换；清空一端也不交换
  assert.deepEqual(withDate({ ...base, to: '' }, 'from', '2027-01-01'), { ...base, from: '2027-01-01', to: '' })
  assert.deepEqual(withDate(base, 'from', ''), { ...base, from: '' })
})

test('withDate 不改动入参', () => {
  const snap = structuredClone(base)
  withDate(base, 'from', '2030-01-01')
  assert.deepEqual(base, snap)
})

test('applyFilterEdit：底子是地址栏此刻的查询串，连续两次编辑都保留（不会被过期的渲染值覆盖）', () => {
  const s0 = `competitor=${ID1}&from=2026-11-01&to=2026-11-26`
  const s1 = applyFilterEdit(s0, toggleQ('720p'))
  // 第二次编辑拿到的是第一次写出的结果，而不是 s0（模拟 useSearchParams 还没跟上）
  const s2 = applyFilterEdit(s1, toggleQ('1080p'))
  const f = readFilters(new URLSearchParams(s2))
  assert.deepEqual(f.qualities, ['1080p', '720p'])
  assert.deepEqual(f.competitorIds, [ID1])
  assert.deepEqual([f.from, f.to], ['2026-11-01', '2026-11-26'])
})

test('applyFilterEdit：芯片 + 账号 + 日期连续三次编辑都在', () => {
  let s = '?from=2026-11-01&to=2026-11-26'
  s = applyFilterEdit(s, toggleQ('720p'))
  s = applyFilterEdit(s, (f) => ({ ...f, competitorIds: [...f.competitorIds, ID1] }))
  s = applyFilterEdit(s, (f) => withDate(f, 'from', '2026-11-10'))
  assert.deepEqual(readFilters(new URLSearchParams(s)), {
    competitorIds: [ID1], includeChildren: true, from: '2026-11-10', to: '2026-11-26', qualities: ['720p'],
  })
})

test('applyFilterEdit：清除日期写出 from=&to=（不被补回默认），同样基于最新查询串', () => {
  const s = applyFilterEdit('quality=720p&from=2026-11-01&to=2026-11-26', (f) => ({ ...f, from: '', to: '' }))
  assert.equal(s, 'from=&to=&quality=720p')
})

test('applyFilterEdit：地址栏里超限的参数先被截断再编辑，写出的查询串不会超出接口上限', () => {
  const many = Array.from({ length: 70 }, (_, i) => `competitor=${String(i).padStart(8, '0')}-1111-4111-8111-111111111111`).join('&')
  const s = applyFilterEdit(many, (f) => f)
  assert.equal(new URLSearchParams(s).getAll('competitor').length, 50)
})
