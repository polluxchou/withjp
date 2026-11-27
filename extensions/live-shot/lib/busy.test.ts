// 截图与「读开播记录」互斥。popup.js 没有 DOM 测试环境：判据（createBusyGate）在这里直接测，
// 接线（按钮置灰、try/finally、点击拒绝）用源码断言钉住。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import { CAPTURE, HISTORY, createBusyGate } from './busy.js'

test('createBusyGate：空闲时任何一件都能进', () => {
  assert.equal(createBusyGate().enter(CAPTURE), true)
  assert.equal(createBusyGate().enter(HISTORY), true)
  assert.equal(createBusyGate().busy(), false)
})

test('截图进行中：读开播记录进不去，也不改占用；截图放掉后才进得去', () => {
  const g = createBusyGate()
  assert.equal(g.enter(CAPTURE), true)
  assert.equal(g.busy(), true)
  assert.equal(g.holder(), CAPTURE)
  assert.equal(g.enter(HISTORY), false)
  assert.equal(g.holder(), CAPTURE, '被拒绝的一方不能抢走占用')
  g.leave(CAPTURE)
  assert.equal(g.busy(), false)
  assert.equal(g.enter(HISTORY), true)
})

test('读开播记录进行中：截图进不去', () => {
  const g = createBusyGate()
  assert.equal(g.enter(HISTORY), true)
  assert.equal(g.enter(CAPTURE), false)
  assert.equal(g.holder(), HISTORY)
  g.leave(HISTORY)
  assert.equal(g.enter(CAPTURE), true)
})

test('同一件事不重入（取代原来的 capturing / busy 两个布尔）', () => {
  const g = createBusyGate()
  assert.equal(g.enter(CAPTURE), true)
  assert.equal(g.enter(CAPTURE), false)
  g.leave(CAPTURE)
  assert.equal(g.enter(HISTORY), true)
  assert.equal(g.enter(HISTORY), false)
})

test('leave 只认持有者：别的一方来放是无操作，空闲时放也无害', () => {
  const g = createBusyGate()
  g.leave(CAPTURE)
  assert.equal(g.busy(), false)
  g.enter(CAPTURE)
  g.leave(HISTORY)
  assert.equal(g.holder(), CAPTURE, '读记录那边的 finally 不能放掉截图的占用')
})

const POPUP = readFileSync(new URL('../popup.js', import.meta.url), 'utf8')
const fnBody = (name: string) => {
  const i = POPUP.indexOf(`async function ${name}(`)
  assert.ok(i >= 0, `popup.js 里找不到 ${name}`)
  const j = POPUP.indexOf('\n}\n', i)
  return POPUP.slice(i, j)
}

test('popup.js 接线：prepare 先抢占截图、置灰读记录按钮，try/finally 里放掉并恢复；读记录占着时直接返回', () => {
  const body = fnBody('prepare')
  assert.match(body, /if \(!gate\.enter\(CAPTURE\)\)/)
  assert.ok(body.indexOf('gate.enter(CAPTURE)') < body.indexOf('captureNow()'), '先抢占再截图')
  assert.match(
    body,
    /syncHistoryBtn\(\)\s*\n\s*try \{\s*\n\s*await captureNow\(\)\s*\n\s*\} finally \{\s*\n\s*gate\.leave\(CAPTURE\)\s*\n\s*syncHistoryBtn\(\)/,
    '置灰在 try 之前，放掉与恢复在 finally 里（fail()/早返回/抛错都走得到）',
  )
})

test('popup.js 接线：置灰按钮由 gate.busy() 决定；读记录点击先抢占（截图中拒绝），finally 里放掉', () => {
  assert.match(POPUP, /\$\('history-btn'\)\.disabled = gate\.busy\(\)/)
  assert.match(
    POPUP,
    /\$\('history-btn'\)\.onclick = async \(\) => \{[\s\S]*?if \(!gate\.enter\(HISTORY\)\) return[\s\S]*?\} finally \{\s*\n\s*gate\.leave\(HISTORY\)\s*\n\s*syncHistoryBtn\(\)/,
  )
  assert.doesNotMatch(POPUP, /let busy = false|let capturing = false/, '旧的两个布尔标志由 gate 取代，不能留一份没人同步的')
})

test('popup.js 接线：所有截图入口（主按钮、再截一张、启动）都经 prepare，没有绕过 gate 直接调 captureNow', () => {
  const calls = POPUP.match(/\bcaptureNow\(\)/g) ?? []
  assert.equal(calls.length, 2, 'captureNow 只出现两次：函数定义 + prepare 里的唯一一次调用')
  assert.match(fnBody('prepare'), /await captureNow\(\)/)
})
