// src/components/competitors/shot-library-lightbox-wiring.test.ts
// 源码断言：截图库页面与共用灯箱（ShotLightbox）的接线。本仓没有 DOM 测试环境，
// 判据在 lib 里单测，这里只钉「组件真的在用它们」。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = (f: string) => readFileSync(new URL(f, import.meta.url), 'utf8')
const VIEW = read('./ShotLibraryView.tsx')

test('截图库：喂给灯箱的是时间正序（shotsForLightbox），且按引用 useMemo，不直接传分组的接口顺序', () => {
  assert.match(VIEW, /const lightboxShots = useMemo\(\(\) => \(openGroup \? shotsForLightbox\(openGroup\.shots\) : \[\]\), \[openGroup\]\)/)
  assert.match(VIEW, /<ShotLightbox[\s\S]*?shots=\{lightboxShots\}/)
  assert.doesNotMatch(VIEW, /shots=\{openGroup\.shots\}/, '灯箱假定时间正序，分组原序是最新在前')
})

test('截图库：缩略图网格仍按分组原序（最新在前），不被灯箱的排序影响', () => {
  assert.match(VIEW, /g\.shots\.map\(/)
  assert.doesNotMatch(VIEW, /shotsForLightbox\(g\.shots\)/)
})

test('截图库：点开的那张按 id 传入（initialId）与 lightboxDateKey 取日期，仍是被点那张', () => {
  assert.match(VIEW, /setOpen\(\{ groupKey: g\.key, shotId: s\.id \}\)/)
  assert.match(VIEW, /initialId=\{open\.shotId\}/)
  assert.match(VIEW, /dateKey=\{lightboxDateKey\(openGroup\.shots, open\.shotId\)\}/)
})
