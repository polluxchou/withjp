import { test } from 'node:test'
import assert from 'node:assert/strict'
import { describeStatus } from './shotLibraryStatus.ts'

const base = { status: 'ready', refreshing: false, moreStatus: 'idle', groupCount: 2, shotCount: 5 } as const

test('describeStatus：首次进入 / 重试中 = loading', () => {
  assert.deepEqual(describeStatus({ ...base, status: 'loading', groupCount: 0, shotCount: 0 }), { kind: 'loading' })
})

test('describeStatus：没有任何结果可看、新首页在途 = loading；有旧结果在途 = refreshing', () => {
  assert.deepEqual(describeStatus({ ...base, refreshing: true, groupCount: 0, shotCount: 0 }), { kind: 'loading' })
  assert.deepEqual(describeStatus({ ...base, refreshing: true }), { kind: 'refreshing' })
})

test('describeStatus：空结果 / 有结果给出张数与场次数', () => {
  assert.deepEqual(describeStatus({ ...base, groupCount: 0, shotCount: 0 }), { kind: 'empty' })
  assert.deepEqual(describeStatus(base), { kind: 'results', shots: 5, groups: 2 })
})

test('describeStatus：翻页中 = loadingMore；出错交给 role=alert 的错误块，不在状态区重复播报', () => {
  assert.deepEqual(describeStatus({ ...base, moreStatus: 'loading' }), { kind: 'loadingMore' })
  assert.deepEqual(describeStatus({ ...base, moreStatus: 'error' }), { kind: 'none' })
  assert.deepEqual(describeStatus({ ...base, status: 'error', groupCount: 0, shotCount: 0 }), { kind: 'none' })
})
