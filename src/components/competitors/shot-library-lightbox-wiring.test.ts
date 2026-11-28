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

const LIGHTBOX = read('./ShotLightbox.tsx')
const HOOK = read('../../lib/ui/useDialogFocus.ts')

test('灯箱焦点：对话框容器挂 ref + tabIndex={-1} 并交给 useDialogFocus（相册与截图库共用这一个灯箱）', () => {
  assert.match(LIGHTBOX, /import \{ useDialogFocus \} from '@\/lib\/ui\/useDialogFocus'/)
  assert.match(LIGHTBOX, /useDialogFocus\(dialogRef\)/)
  const dialog = LIGHTBOX.slice(LIGHTBOX.indexOf('ref={dialogRef}') - 10, LIGHTBOX.indexOf('aria-label={selected.shot_on'))
  assert.match(dialog, /ref=\{dialogRef\}/)
  assert.match(dialog, /tabIndex=\{-1\}/)
  assert.match(dialog, /role="dialog"/)
})

test('灯箱焦点：aria-modal 只在圈定完整时才写——hook 必须同时有记住/还焦点与 Tab 循环', () => {
  assert.match(LIGHTBOX, /aria-modal="true"/)
  assert.match(HOOK, /document\.activeElement/, '挂载时记住触发元素')
  assert.match(HOOK, /\.focus\(\{ preventScroll: true \}\)/, '挂载时把焦点移进容器')
  assert.match(HOOK, /restoreFocus\(previous\)/, '卸载时还焦点')
  assert.match(HOOK, /nextTabTarget/, 'Tab 循环走纯函数判据')
  assert.match(HOOK, /e\.key !== 'Tab'/)
  assert.match(HOOK, /removeEventListener\('keydown'/, '监听必须随卸载移除')
})

test('灯箱焦点：灯箱里没有 portal 出去的子层（有的话圈定会把焦点从它那里拉回来）', () => {
  assert.doesNotMatch(LIGHTBOX, /createPortal/)
})

test('灯箱焦点：Esc / 方向键处理仍挂在 window 上，容器聚焦不影响它（方向键只在 INPUT/TEXTAREA 里让位）', () => {
  assert.match(LIGHTBOX, /window\.addEventListener\('keydown', onKey\)/)
  assert.match(LIGHTBOX, /tag === 'INPUT' \|\| tag === 'TEXTAREA'/)
})

test('截图库：点开的那张按 id 传入（initialId）与 lightboxDateKey 取日期，仍是被点那张', () => {
  assert.match(VIEW, /setOpen\(\{ groupKey: g\.key, shotId: s\.id \}\)/)
  assert.match(VIEW, /initialId=\{open\.shotId\}/)
  assert.match(VIEW, /dateKey=\{lightboxDateKey\(openGroup\.shots, open\.shotId\)\}/)
})

const BADGE = read('./QualityBadge.tsx')

test('清晰度角标：画面可见文字走 qualityBadgeText（带「清晰度：」前缀），不再直接画档位词；悬停与读屏文字保留', () => {
  assert.match(BADGE, /qualityBadgeText\(tier, auto, showAuto, t\)/)
  assert.match(BADGE, /<span aria-hidden="true"[^>]*>\{visible\}<\/span>/)
  assert.doesNotMatch(BADGE, /qualityDisplay\(/, '可见文字不能绕过 qualityBadgeText 只画档位')
  assert.match(BADGE, /title=\{full\}/)
  assert.match(BADGE, /<span className="sr-only">\{full\}<\/span>/)
  assert.match(BADGE, /max-w-full/, '窄缩略图上角标限宽')
  assert.match(BADGE, /truncate/)
})

test('截图库标题行：不做场次级清晰度汇总（清晰度只在每张图的角标 / 灯箱里），其余项仍在', () => {
  const title = VIEW.slice(VIEW.indexOf('const groupTitle'), VIEW.indexOf('const shotCount'))
  assert.doesNotMatch(title, /shotLibQualityOf|qualityUnknown|qualityDisplay|\.tiers|hasUnknown/)
  for (const key of ['shotLibStartedAt', 'shotLibUnassigned', 'shotLibDuration', 'shotLibLikes', 'shotLibShotCount']) {
    assert.ok(title.includes(key), key)
  }
  assert.doesNotMatch(VIEW, /g\.tiers|g\.hasUnknown/)
})

test('清晰度角标：缩略图不传 showAuto，灯箱传 showAuto；灯箱的显示条件仍是 (ov.live || ov.quality)，未知也画', () => {
  assert.match(VIEW, /<QualityBadge tier=\{tier\} auto=\{s\.quality_auto\} \/>/)
  assert.match(LIGHTBOX, /\(ov\.live \|\| ov\.quality\) && \(/)
  assert.match(LIGHTBOX, /<QualityBadge tier=\{shotQualityTier\(selected\)\} auto=\{selected\.quality_auto\} showAuto \/>/)
})
