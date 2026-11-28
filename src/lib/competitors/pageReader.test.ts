// src/lib/competitors/pageReader.test.ts
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'

import { PROBE_VERSION, QUALITY_READ_MAX_MS, defaultProbeConfig } from './liveProbe.ts'
import { type QualityPageOpts, makeQualityPage } from './qualityFakeDom.ts'
import { FOLLOWING_TITLES, PAGE_READER_SRC, SIDEBAR_CHANNEL, SIDEBAR_CHANNEL_TITLE, extensionProbeConfig, renderReaderModule } from './pageReader.ts'

// ---- 假 DOM：只造读取函数会碰到的部分 ----------------------------------------
// 不叫 Node：会遮住 DOM 的全局类型。
type FakeNode = { textContent: string; nodeType?: number; querySelector?: (s: string) => FakeNode | null; querySelectorAll?: (s: string) => FakeNode[] }
const el = (t: string): FakeNode => ({ textContent: t, nodeType: 1 })
function navItem(handle: string, count: string): FakeNode {
  const inner: Record<string, FakeNode> = { '[data-e2e="live-side-nav-name"]': el(handle), '[data-e2e="person-count"]': el(count) }
  return { textContent: `${handle} ${count}`, querySelector: (s) => inner[s] ?? null }
}
const CHANNEL_TITLE = '[data-e2e="live-side-nav-channel-title"]'
function channel(title: string, items: FakeNode[]): FakeNode {
  return {
    textContent: title,
    querySelector: (s) => (s === CHANNEL_TITLE ? el(title) : null),
    querySelectorAll: (s) => (s === '[data-e2e="live-side-nav-item"]' ? items : []),
  }
}

const CHAT_BOX = '[data-e2e="live-chat-container"]'
const BASE_NOW = 1_760_000_000_000

function makePage(channels?: FakeNode[], quality?: QualityPageOpts) {
  const video = { muted: false, volume: 1, videoWidth: 540, videoHeight: 960, readyState: 4, getBoundingClientRect: () => ({ x: 100, y: 0, width: 800, height: 900 }) }
  const roomKids = [el(''), el('Viewers· 99')]
  const room: FakeNode = { textContent: 'Viewers· 99', querySelectorAll: (s) => (s === 'div' ? roomKids : []) }
  const chans = channels ?? [
    channel('Following', [navItem('1mb.dear', '103'), navItem('uni.chuuu', '64')]),
    channel('Suggested LIVE creators', [navItem('stranger', '692')]),
  ]
  const map: Record<string, unknown> = { video, [CHAT_BOX]: room }
  const all: Record<string, FakeNode[]> = {
    '[data-e2e="live-side-nav-channel"]': chans,
    '[data-e2e="live-side-nav-item"]': chans.flatMap((c) => c.querySelectorAll!('[data-e2e="live-side-nav-item"]')),
  }
  const q = quality ? makeQualityPage(quality) : null
  const doc: Record<string, any> = {
    location: { pathname: '/@1mb.dear/live', href: 'https://www.tiktok.com/@1mb.dear/live' },
    querySelector: (s: string) => (map[s] as FakeNode) ?? (q ? q.doc.querySelector(s) : null) ?? null,
    querySelectorAll: (s: string) => all[s] ?? (q ? q.doc.querySelectorAll(s) : []),
    contains: () => true,
    ...(q ? { head: q.head, documentElement: q.doc.documentElement, createElement: q.doc.createElement, get activeElement() { return q.doc.activeElement } } : {}),
  }
  const observers: { disconnected: boolean }[] = []
  const win: Record<string, unknown> = {
    innerWidth: 1600,
    // 挂了画质假 DOM 时，Date.now 跟着它的虚拟时钟走：能看出 capturedAt 是在画质读取之前还是之后打的
    Date: { now: () => BASE_NOW + (q ? q.clock.now : 0) },
    JSON,
    setInterval: () => 1,
    clearInterval: () => {},
    getComputedStyle: () => ({ objectFit: 'contain', objectPosition: '50% 50%' }),
    MutationObserver: class {
      entry = { disconnected: false }
      constructor() { observers.push(this.entry) }
      observe() {}
      disconnect() { this.entry.disconnected = true }
    },
    ...(q ? q.win : {}),
  }
  return { win, doc, video, observers, quality: q }
}

const reader = new Function(`return (${PAGE_READER_SRC})`)() as (win: unknown, doc: unknown, cfg: unknown) => Promise<Record<string, any>>

test('读一次：画面矩形、房间面板人数、只含 Following 的同期横截面', async () => {
  const { win, doc } = makePage()
  const r = await reader(win, doc, extensionProbeConfig())
  assert.equal(r.href, 'https://www.tiktok.com/@1mb.dear/live')
  assert.equal(r.viewportWidth, 1600)
  assert.equal(r.capturedAt, 1_760_000_000_000)
  assert.equal(r.clip.ready, true)
  assert.deepEqual(r.clip.clip, { x: 247, y: 0, width: 506, height: 900 })
  assert.equal(r.viewer, '99')
  assert.equal(r.viewerSource, 'room')
  assert.deepEqual(r.coLive, [
    { handle: '1mb.dear', viewer: '103' },
    { handle: 'uni.chuuu', viewer: '64' },
  ])
  assert.equal(r.coLiveStatus, 'ok')
})

test('读一次：不动播放器', async () => {
  const { win, doc, video } = makePage()
  await reader(win, doc, extensionProbeConfig())
  assert.equal(video.muted, false)
  assert.equal(video.volume, 1)
})

test('读一次：不碰 window 上已有的 __lw（分钟级采集器那个），也不挂弹幕 observer', async () => {
  const { win, doc, observers } = makePage()
  // 哨兵：长得和「同版本同配置的探针」一模一样。读取函数要是把探针装在 window 上，
  // 就会命中复用分支去调它的 tick（抛错）；要是读完顺手清理 window.__lw，哨兵就会被拆掉。
  const sentinel = {
    version: PROBE_VERSION,
    cfgKey: JSON.stringify(extensionProbeConfig()),
    disconnectCalls: 0,
    disconnect() { this.disconnectCalls++ },
    tick() { throw new Error('must not reuse') },
    drain() { return [] },
  }
  win.__lw = sentinel
  const r = await reader(win, doc, extensionProbeConfig())
  assert.equal(win.__lw, sentinel)
  assert.equal(sentinel.disconnectCalls, 0)
  assert.equal(r.viewer, '99', '读数必须来自新建的探针')
  assert.equal(observers.length, 0, '一次性读取不数弹幕，chatHost 置空就不该有 MutationObserver')
})

test('读一次：读完 window 上不留 __lw', async () => {
  const { win, doc } = makePage()
  await reader(win, doc, extensionProbeConfig())
  assert.equal(win.__lw, undefined)
})

test('读一次：中途抛错也要断开 observer', async () => {
  const { win, doc, observers } = makePage()
  // 让探针挂上 observer（chatHost 非空），再让第二次查弹幕容器时炸 —— 那发生在 tick 里
  const realQuery = doc.querySelector
  let hits = 0
  doc.querySelector = (s: string) => {
    if (s === CHAT_BOX && ++hits >= 2) throw new Error('boom')
    return realQuery(s)
  }
  const cfg = { ...extensionProbeConfig(), chatHost: [CHAT_BOX] }
  await assert.rejects(() => reader(win, doc, cfg), /boom/)
  assert.ok(observers.length > 0, '探针应当挂过 observer，否则下一条断言是空转')
  assert.ok(observers.every((o) => o.disconnected), '抛错路径上 observer 也必须断开，否则一直挂在页面上数弹幕')
})

test('连点两次：第二次是全新读数', async () => {
  const { win, doc } = makePage()
  const a = await reader(win, doc, extensionProbeConfig())
  const b = await reader(win, doc, extensionProbeConfig())
  assert.deepEqual(b.coLive, a.coLive)
  assert.equal(b.viewer, '99')
})

test('visualScale：触控板双指缩放时如实报出，平时是 1', async () => {
  const zoomed = makePage()
  zoomed.win.visualViewport = { scale: 1.5 }
  assert.equal((await reader(zoomed.win, zoomed.doc, extensionProbeConfig())).visualScale, 1.5)

  const plain = makePage()
  assert.equal((await reader(plain.win, plain.doc, extensionProbeConfig())).visualScale, 1)
})

test('extensionProbeConfig：在默认配置上只改 intervalMs / chatHost / 侧栏三项', () => {
  const c = extensionProbeConfig()
  assert.equal(c.intervalMs, 0)
  assert.deepEqual(c.chatHost, [])
  assert.deepEqual(c.sidebarChannel, SIDEBAR_CHANNEL)
  assert.deepEqual(c.sidebarChannelTitle, SIDEBAR_CHANNEL_TITLE)
  assert.deepEqual(c.followingTitles, FOLLOWING_TITLES)
  const { intervalMs: _i, chatHost: _c, sidebarChannel: _s, sidebarChannelTitle: _t, followingTitles: _f, ...rest } = c
  const { intervalMs: _di, chatHost: _dc, ...defaults } = defaultProbeConfig()
  assert.deepEqual(rest, defaults)
})

test('extensionProbeConfig：侧栏三项都是副本，改它们不影响常量', () => {
  const before = [[...SIDEBAR_CHANNEL], [...SIDEBAR_CHANNEL_TITLE], [...FOLLOWING_TITLES]]
  const c = extensionProbeConfig()
  c.sidebarChannel!.push('x')
  c.sidebarChannelTitle!.push('x')
  c.followingTitles!.push('x')
  assert.deepEqual([SIDEBAR_CHANNEL, SIDEBAR_CHANNEL_TITLE, FOLLOWING_TITLES], before)
  const again = extensionProbeConfig()
  assert.deepEqual([again.sidebarChannel, again.sidebarChannelTitle, again.followingTitles], before)
})

test('FOLLOWING_TITLES：都已是规范形（小写、无首尾空白），英中日三种界面都在', () => {
  for (const t of FOLLOWING_TITLES) assert.equal(t, t.trim().toLowerCase())
  for (const t of ['following', '关注', 'フォロー中']) assert.ok(FOLLOWING_TITLES.includes(t), t)
})

test('读一次：侧栏只剩 Following 一个频道也照读', async () => {
  const { win, doc } = makePage([channel('Following', [navItem('1mb.dear', '103')])])
  const r = await reader(win, doc, extensionProbeConfig())
  assert.deepEqual(r.coLive, [{ handle: '1mb.dear', viewer: '103' }])
  assert.equal(r.coLiveStatus, 'ok')
})

test('读一次：只有推荐区 → coLive 为 null、coLiveStatus 说明原因', async () => {
  const { win, doc } = makePage([channel('Suggested LIVE creators', [navItem('stranger', '692')])])
  const r = await reader(win, doc, extensionProbeConfig())
  assert.equal(r.coLive, null)
  assert.equal(r.coLiveStatus, 'no_following')
})

test('renderReaderModule：产出可被扩展 import 的模块文本', () => {
  const src = renderReaderModule()
  assert.match(src, /^\/\/ 自动生成，禁止手改/)
  assert.match(src, /export const PROBE_CONFIG = /)
  assert.match(src, /export async function readLivePage\(cfg\) \{/)
  assert.match(src, /ISOLATED world/)
  // 去掉 export 关键字后整段是合法 JS，readLivePage 能被取出来
  const body = src.replace(/export /g, '')
  const fn = new Function(`${body}; return readLivePage`)()
  assert.equal(typeof fn, 'function')
})

test('renderReaderModule：模拟 executeScript 的序列化注入，结果与直接调用一致（含画质读取，返回的是 Promise）', async () => {
  const body = renderReaderModule().replace(/export /g, '')
  const { PROBE_CONFIG, readLivePage } = new Function(`${body}; return { PROBE_CONFIG, readLivePage }`)()
  const roundTrip = (v: unknown) => JSON.parse(JSON.stringify(v))
  assert.deepEqual(roundTrip(PROBE_CONFIG), roundTrip(extensionProbeConfig()))

  // chrome.scripting.executeScript({ func, args }) 只把 func.toString() 和 JSON 化的 args 送进页面，
  // 闭包与模块作用域全都不带过去。这里同样只送这两样，在一个干净的 vm 上下文里跑。
  const injected = makePage(undefined, { value: 'Auto', checked: 'Auto(720p)' })
  const pending = vm.runInNewContext(`(${readLivePage.toString()})(${JSON.stringify(PROBE_CONFIG)})`, { window: injected.win, document: injected.doc })
  // executeScript 会等待页面函数返回的 Promise，popup 拿到的是解析后的值
  assert.equal(typeof pending.then, 'function', 'readLivePage 必须返回 Promise（async）')
  const out = await pending
  const direct = makePage(undefined, { value: 'Auto', checked: 'Auto(720p)' })
  const expected = await reader(direct.win, direct.doc, extensionProbeConfig())
  assert.equal(expected.viewer, '99', '对照组本身要读得到数，否则下面是拿空对空')
  assert.deepEqual(expected.quality, { tier: '720p', auto: true }, '对照组也要真读到画质')
  assert.deepEqual(roundTrip(out), roundTrip(expected))
})

test('已提交的 extensions/live-shot/generated/page-reader.js 与源码一致（改了源码要重新生成）', () => {
  const committed = readFileSync(new URL('../../../extensions/live-shot/generated/page-reader.js', import.meta.url), 'utf8')
  assert.equal(
    committed,
    renderReaderModule(),
    '生成文件过期：运行 node --experimental-strip-types scripts/gen-extension-reader.mjs 后一并提交',
  )
})

// ---- 画质 ---------------------------------------------------------------------

test('quality：手选 360p → { tier: 360p, auto: false }，其它字段照常', async () => {
  const { win, doc, quality } = makePage(undefined, { value: '360p' })
  const before = doc.activeElement
  const r = await reader(win, doc, extensionProbeConfig())
  assert.deepEqual(r.quality, { tier: '360p', auto: false })
  assert.equal(r.viewer, '99')
  assert.equal(r.coLiveStatus, 'ok')
  assert.deepEqual(r.clip.clip, { x: 247, y: 0, width: 506, height: 900 })
  assert.equal(doc.activeElement, before)
  assert.equal(quality!.head.children.length, 0, '样式撤掉')
  assert.equal(quality!.body.querySelectorAll('[role="dialog"]').length, 0, '返回时面板已关（popup 随后截图）')
})

test('quality：1080p60 / original / Auto(720p)', async () => {
  for (const [opts, want] of [
    [{ value: '1080p60' }, { tier: '1080p60', auto: false }],
    [{ value: 'Original' }, { tier: 'original', auto: false }],
    [{ value: 'Auto', checked: 'Auto(720p)' }, { tier: '720p', auto: true }],
  ] as const) {
    const { win, doc } = makePage(undefined, opts)
    assert.deepEqual((await reader(win, doc, extensionProbeConfig())).quality, want)
  }
})

test('quality：Auto 但括号里没档位 → null，其它字段照常', async () => {
  const { win, doc } = makePage(undefined, { value: 'Auto', checked: 'Auto' })
  const r = await reader(win, doc, extensionProbeConfig())
  assert.equal(r.quality, null)
  assert.equal(r.viewer, '99')
})

test('quality：没有齿轮 → null；面板始终不出现 → null；viewer、clip、coLive 都照常', async () => {
  for (const opts of [{ noGear: true }, { noPanel: true }]) {
    const { win, doc } = makePage(undefined, opts)
    const r = await reader(win, doc, extensionProbeConfig())
    assert.equal(r.quality, null)
    assert.equal(r.viewer, '99')
    assert.equal(r.clip.ready, true)
    assert.equal(r.coLive.length, 2)
  }
  // 没挂任何画质假 DOM（旧页面/别的站点）：同样是 null
  const bare = makePage()
  assert.equal((await reader(bare.win, bare.doc, extensionProbeConfig())).quality, null)
})

test('quality：读取过程抛错 → null，样式撤掉，其它字段照常', async () => {
  const { win, doc, quality } = makePage(undefined, { value: '360p' })
  const realAll = doc.querySelectorAll
  doc.querySelectorAll = (s: string) => {
    if (s === '[role="menuitem"]') throw new Error('boom')
    return realAll(s)
  }
  const r = await reader(win, doc, extensionProbeConfig())
  assert.equal(r.quality, null)
  assert.equal(r.viewer, '99')
  assert.equal(r.clip.ready, true)
  assert.equal(quality!.head.children.length, 0)
  assert.ok(quality!.env.log.some((e) => e.type === 'mouseleave'), '抛错也分发离开事件')
})

test('quality：整个画质工厂都炸了（比如 createElement 抛错）也只让 quality 为 null', async () => {
  const { win, doc } = makePage(undefined, { value: '360p' })
  doc.createElement = () => { throw new Error('no style for you') }
  const r = await reader(win, doc, extensionProbeConfig())
  assert.equal(r.quality, null)
  assert.equal(r.viewer, '99')
})

test('quality：读取期间不点击、不聚焦、不碰 video（静音/音量不变）', async () => {
  const { win, doc, video, quality } = makePage(undefined, { value: 'Auto', checked: 'Auto(540p)' })
  await reader(win, doc, extensionProbeConfig())
  const types = quality!.env.log.map((e) => e.type)
  for (const bad of ['click', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'focus', 'focusin']) assert.ok(!types.includes(bad), bad)
  assert.equal(video.muted, false)
  assert.equal(video.volume, 1)
})

test('读取顺序：画质读完（面板已关、样式已撤）之后才量 clip / 取 viewer 样本 / 读缩放与宽度 / 打 capturedAt', async () => {
  const { win, doc, video, quality } = makePage(undefined, { value: 'Auto', checked: 'Auto(720p)' })
  const q = quality!
  const snaps: { what: string; at: number; dialogs: number; styles: number; panelOpen: boolean }[] = []
  const snap = (what: string) =>
    snaps.push({ what, at: q.clock.now, dialogs: q.body.querySelectorAll('[role="dialog"]').length, styles: q.head.children.length, panelOpen: q.state.panelOpen })

  const realRect = video.getBoundingClientRect
  video.getBoundingClientRect = () => { snap('clip'); return realRect() }
  const realQuery = doc.querySelector
  doc.querySelector = (s: string) => { if (s === CHAT_BOX) snap('viewer'); return realQuery(s) }
  Object.defineProperty(win, 'innerWidth', { get() { snap('viewportWidth'); return 1600 } })
  win.visualViewport = { get scale() { snap('visualScale'); return 1 } }
  const dateObj = win.Date as { now: () => number }
  const realNow = dateObj.now
  dateObj.now = () => { snap('capturedAt'); return realNow() }

  const r = await reader(win, doc, extensionProbeConfig())
  assert.deepEqual(r.quality, { tier: '720p', auto: true })
  for (const what of ['clip', 'viewer', 'viewportWidth', 'visualScale', 'capturedAt']) assert.ok(snaps.some((s) => s.what === what), `${what} 应当被量过`)

  // 画质读取至少要花：面板 230ms 弹出 + 子菜单 110ms + 面板 300ms 关闭
  const readEnd = 230 + 110 + 300
  for (const s of snaps) {
    assert.ok(s.at >= readEnd, `${s.what} 是在画质读取结束之前量的（虚拟时钟 ${s.at}ms）`)
    assert.equal(s.dialogs, 0, `${s.what}：量的时候面板/子菜单还开着`)
    assert.equal(s.panelOpen, false, `${s.what}：面板还没关`)
    assert.equal(s.styles, 0, `${s.what}：隐藏样式还没撤`)
  }
  assert.ok(r.capturedAt - BASE_NOW >= readEnd, `capturedAt 必须不早于画质读取结束（${r.capturedAt - BASE_NOW}ms）`)
  assert.equal(r.capturedAt, BASE_NOW + q.clock.now, '读取之后没有再被别的等待拖后')
})

test('读取顺序：画质失败（抛错 / 没面板）时其它字段照样在之后量，且仍不早于画质那段等待', async () => {
  const { win, doc, quality } = makePage(undefined, { noPanel: true })
  const r = await reader(win, doc, extensionProbeConfig())
  assert.equal(r.quality, null)
  assert.equal(r.viewer, '99')
  assert.ok(r.capturedAt - BASE_NOW >= 1000, '面板预算（panelMs）耗尽之后才打 capturedAt')
  assert.equal(quality!.head.children.length, 0)
})

test('读取顺序：探针（viewer 样本）抛错时，画质已经读完、面板已关、样式已撤；错误照旧向上抛', async () => {
  const { win, doc, quality } = makePage(undefined, { value: '360p' })
  const realQuery = doc.querySelector
  doc.querySelector = (s: string) => {
    if (s === CHAT_BOX) throw new Error('probe boom')
    return realQuery(s)
  }
  await assert.rejects(() => reader(win, doc, extensionProbeConfig()), /probe boom/)
  assert.equal(quality!.head.children.length, 0, '样式撤掉')
  assert.equal(quality!.body.querySelectorAll('[role="dialog"]').length, 0, '面板已关')
})

test('quality：面板卡住（两轮离开都关不掉）→ 读到的档位照样返回、panelStuck true，样式留着（面板仍透明），其它字段照常', async () => {
  const { win, doc, quality } = makePage(undefined, { value: '720p', stickyLeaves: Infinity, autoCloseAt: 6000 })
  const r = await reader(win, doc, extensionProbeConfig())
  assert.deepEqual(r.quality, { tier: '720p', auto: false })
  assert.equal(r.panelStuck, true)
  assert.equal(r.viewer, '99')
  assert.equal(r.clip.ready, true)
  assert.equal(quality!.styles().length, 1, '返回时样式还在：popup 随后截图，面板是透明的')
  assert.ok(quality!.clock.now <= QUALITY_READ_MAX_MS)
  await quality!.clock.idle()
  assert.equal(quality!.styles().length, 0, '面板关了之后页内轮询撤掉样式')
  assert.equal(quality!.state.styleRemovedWhileOpen, false)
  assert.equal(win.__lw, undefined, 'window 上不留东西')
})

test('quality：正常读取 panelStuck 是 false；没有齿轮也是 false', async () => {
  for (const opts of [{ value: '360p' }, { noGear: true }, { noPanel: true }] as QualityPageOpts[]) {
    const { win, doc } = makePage(undefined, opts)
    assert.equal((await reader(win, doc, extensionProbeConfig())).panelStuck, false, JSON.stringify(opts))
  }
  const bare = makePage()
  assert.equal((await reader(bare.win, bare.doc, extensionProbeConfig())).panelStuck, false)
})

test('quality：读不到时的总耗时有上界（popup 不会被卡住）', async () => {
  const { win, doc, quality } = makePage(undefined, { noPanel: true })
  await reader(win, doc, extensionProbeConfig())
  assert.ok(quality!.clock.now <= QUALITY_READ_MAX_MS, `${quality!.clock.now}ms`)
})
