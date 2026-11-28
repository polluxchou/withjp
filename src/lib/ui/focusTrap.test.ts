import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FOCUSABLE_SELECTOR, nextTabTarget, restoreFocus } from './focusTrap.ts'

const box = 'box'
const a = 'a'
const b = 'b'
const c = 'c'
const list = [a, b, c]

const go = (active: string | null, shift: boolean, activeInside = true, focusables: readonly string[] = list) =>
  nextTabTarget({ focusables, active, container: box, activeInside, shift })

test('Tab：停在最后一个时回绕到第一个；中间放行', () => {
  assert.equal(go(c, false), a)
  assert.equal(go(a, false), null)
  assert.equal(go(b, false), null)
})

test('Shift+Tab：停在第一个时回绕到最后一个；中间放行', () => {
  assert.equal(go(a, true), c)
  assert.equal(go(b, true), null)
  assert.equal(go(c, true), null)
})

test('焦点停在对话框自身（打开时的落点）：Shift+Tab 回绕到最后一个，Tab 放行去第一个', () => {
  assert.equal(go(box, true), c)
  assert.equal(go(box, false), null)
})

test('焦点已在对话框外（如被聚焦的按钮卸载后落到 body）：拉回圈内', () => {
  assert.equal(go(null, false, false), a)
  assert.equal(go(null, true, false), c)
  assert.equal(go('outside', false, false), a)
})

test('只有一个可聚焦元素：Tab 与 Shift+Tab 都停在它上面（回绕到自己）', () => {
  assert.equal(go(a, false, true, [a]), a)
  assert.equal(go(a, true, true, [a]), a)
})

test('没有可聚焦元素：焦点留在对话框自身', () => {
  assert.equal(go(box, false, true, []), box)
  assert.equal(go(null, true, false, []), box)
})

test('restoreFocus：元素还在文档里就聚焦它（preventScroll）', () => {
  const calls: unknown[] = []
  const el = { isConnected: true, focus: (o?: unknown) => { calls.push(o) } }
  assert.equal(restoreFocus(el), true)
  assert.deepEqual(calls, [{ preventScroll: true }])
})

test('restoreFocus：已脱离文档、没有 focus 方法、为空时都不动', () => {
  let n = 0
  assert.equal(restoreFocus({ isConnected: false, focus: () => { n++ } }), false)
  assert.equal(restoreFocus({ isConnected: true }), false)
  assert.equal(restoreFocus(null), false)
  assert.equal(restoreFocus(undefined), false)
  assert.equal(n, 0)
})

test('FOCUSABLE_SELECTOR 排除 disabled / hidden 输入与 tabindex=-1', () => {
  assert.match(FOCUSABLE_SELECTOR, /button:not\(\[disabled\]\)/)
  assert.match(FOCUSABLE_SELECTOR, /input:not\(\[disabled\]\):not\(\[type="hidden"\]\)/)
  assert.match(FOCUSABLE_SELECTOR, /\[tabindex\]:not\(\[tabindex="-1"\]\)/)
  assert.match(FOCUSABLE_SELECTOR, /a\[href\]/)
})
