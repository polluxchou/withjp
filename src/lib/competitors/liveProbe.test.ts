// src/lib/competitors/liveProbe.test.ts
import assert from 'node:assert/strict'
import test from 'node:test'

import { CLIP_FACTORY_SRC, PROBE_FACTORY_SRC, PROBE_VERSION, QUALITY_FACTORY_SRC, QUALITY_HIDE_CSS, QUALITY_POPOVER_SELECTOR, QUALITY_READ_HARD_MS, QUALITY_READ_MAX_MS, QUALITY_WAIT, type Rect, clipRect, clipSource, defaultProbeConfig, probeSource } from './liveProbe.ts'
import { parseQualityTier } from './quality.ts'
import { FakeEl as QualityFakeEl, FakeEvent, type QualityPage, type QualityPageOpts, makeQualityPage } from './qualityFakeDom.ts'

// ---- 假 DOM ----------------------------------------------------------------
// Node 没有 MutationObserver / document，工厂只碰传进来的 win/doc，所以这里手搓够用的替身。

type FakeEl = {
  textContent: string
  /** 真实 DOM 元素恒为 1；探针靠它挡掉 addedNodes 里的文本节点，替身也得有 */
  nodeType?: number
  querySelector?: (s: string) => FakeEl | null
  querySelectorAll?: (s: string) => FakeEl[]
}

function el(textContent: string): FakeEl {
  return { textContent, nodeType: 1 }
}

/** 造一条侧栏条目：内部能按选择器取到 handle 名与人数。 */
function navItem(handle: string, count: string): FakeEl {
  const inner: Record<string, FakeEl> = {
    '[data-e2e="live-side-nav-name"]': el(handle),
    '[data-e2e="person-count"]': el(count),
  }
  return { textContent: `${handle} ${count}`, querySelector: (s) => inner[s] ?? null }
}

/** `all` 是选择器 → 元素列表，给 querySelectorAll 用；`path` 是 location.pathname。 */
function makeDoc(map: Record<string, FakeEl>, all: Record<string, FakeEl[]> = {}, path?: string) {
  return {
    querySelector: (s: string) => map[s] ?? null,
    querySelectorAll: (s: string) => all[s] ?? (map[s] ? [map[s]] : []),
    contains: (node: unknown) => Object.values(map).includes(node as FakeEl),
    documentElement: { outerHTML: '' },
    ...(path ? { location: { pathname: path } } : {}),
  }
}

function makeWin(nowMs = 1_000_000) {
  const observers: { target: unknown; cb: (recs: unknown[]) => void; active: boolean }[] = []
  const win = {
    observers,
    disconnects: 0,
    intervals: [] as { cb: () => void; ms: number; id: number; cleared: boolean }[],
    now: nowMs,
    Date: { now: () => nowMs },
    JSON,
    setInterval: (cb: () => void, ms: number) => {
      const id = win.intervals.length + 1
      win.intervals.push({ cb, ms, id, cleared: false })
      return id
    },
    clearInterval: (id: number) => {
      const found = win.intervals.find((i) => i.id === id)
      if (found) found.cleared = true
    },
    MutationObserver: class {
      cb: (recs: unknown[]) => void
      entry: { target: unknown; cb: (recs: unknown[]) => void; active: boolean } | null = null
      constructor(cb: (recs: unknown[]) => void) { this.cb = cb }
      observe(target: unknown) {
        this.entry = { target, cb: this.cb, active: true }
        observers.push(this.entry)
      }
      // 断开要真的失效，不能只记个数 —— 否则「旧 observer 还在数」这种 bug
      // 在假 DOM 里根本表现不出来，测试就成了摆设。
      disconnect() { win.disconnects += 1; if (this.entry) this.entry.active = false }
    },
  } as Record<string, unknown> & {
    observers: typeof observers
    disconnects: number
    intervals: { cb: () => void; ms: number; id: number; cleared: boolean }[]
  }
  return win
}

/** 投递一批变更给所有**还活着**的 observer，断开过的收不到。 */
function emit(win: { observers: { cb: (recs: unknown[]) => void; active: boolean }[] }, records: unknown[]) {
  for (const o of win.observers) if (o.active) o.cb(records)
}

/** 把源码文本变成可调用的工厂 —— 和注入页面时走的是同一份字符串。 */
const factory = new Function(`return (${PROBE_FACTORY_SRC})`)() as (
  win: unknown, doc: unknown, cfg: unknown,
) => { reused: boolean; attached: boolean }

/** 造一条弹幕节点：带 querySelector，能被 speaker 选择器命中。 */
function msgNode(speaker: string): FakeEl {
  return {
    textContent: speaker + ': hi',
    nodeType: 1,
    // 真实弹幕节点自己就是 [data-e2e="chat-message"]；不让替身认这个选择器的话，
    // 新加的"只数真弹幕"过滤会把它当成礼物动画滤掉。
    querySelector: (s: string) =>
      s === '.who' ? el(speaker) : (s === '[data-e2e="chat-message"]' ? el(speaker) : null),
  } as FakeEl
}

const cfg = (over: Record<string, unknown> = {}) => ({
  ...defaultProbeConfig(),
  intervalMs: 0, // 测试里不起定时器，手动调 tick()
  ...over,
})

// ---- 测试 ------------------------------------------------------------------

test('探针：累计弹幕条数，tick 后清零', () => {
  const chat = el('')
  const doc = makeDoc({ '.chat': chat })
  const win = makeWin()
  factory(win, doc, cfg({ chatHost: ['.chat'], viewer: [], followers: [], likes: [], speaker: [] }))
  const lw = (win as Record<string, any>).__lw

  emit(win, [{ addedNodes: [msgNode('a'), msgNode('b')] }])
  emit(win, [{ addedNodes: [msgNode('c')] }])
  lw.tick()
  assert.equal(lw.drain()[0].msgs, 3)

  lw.tick()
  assert.equal(lw.drain()[0].msgs, 0, 'tick 之后计数器必须归零，否则会累加成单调递增')
})

test('探针：发言人去重，按 tick 分桶', () => {
  const chat = el('')
  const doc = makeDoc({ '.chat': chat })
  const win = makeWin()
  factory(win, doc, cfg({ chatHost: ['.chat'], viewer: [], followers: [], likes: [], speaker: ['.who'] }))
  const lw = (win as Record<string, any>).__lw

  emit(win, [{ addedNodes: [msgNode('ann'), msgNode('ann'), msgNode('bob')] }])
  lw.tick()
  const s = lw.drain()[0]
  assert.equal(s.msgs, 3)
  assert.equal(s.speakers, 2, '同一个人刷三条只算一个发言人')
})

test('探针：没有发言人选择器命中时 speakers 报 null，不用冒号去猜', () => {
  const chat = el('')
  const doc = makeDoc({ '.chat': chat })
  const win = makeWin()
  factory(win, doc, cfg({ chatHost: ['.chat'], viewer: [], followers: [], likes: [], speaker: ['.nope'] }))
  const lw = (win as Record<string, any>).__lw
  emit(win, [{ addedNodes: [msgNode('ann'), msgNode('bob')] }])
  lw.tick()
  const s = lw.drain()[0]
  assert.equal(s.msgs, 2, '条数照数，这个不依赖发言人选择器')
  assert.equal(s.speakers, null, '编造的发言人数比没有更糟')
  assert.equal(s.selectorsOk.speaker, null)
})

test('探针：选择器候选表按顺序回退，并报回命中的那个', () => {
  // 用 followers 验这条语义。viewer 不再走"候选表回退"——它改成了三档判据
  // （房间面板 / 侧栏按 handle 锚定 / 全页唯一），而房间面板那档是按形态匹配、
  // 根本没有"命中的选择器"可报，所以 selectorsOk.viewer 改报来源而不是选择器。
  const doc = makeDoc({ '.chat': el(''), '[data-e2e="followers-count"]': el('1.2K') })
  const win = makeWin()
  factory(win, doc, cfg({
    chatHost: ['.chat'],
    viewer: [],
    followers: ['.does-not-exist', '[data-e2e="followers-count"]'],
    likes: [], speaker: [],
  }))
  const lw = (win as Record<string, any>).__lw
  lw.tick()
  const s = lw.drain()[0]
  assert.equal(s.followers, '1.2K')
  assert.equal(s.selectorsOk.followers, '[data-e2e="followers-count"]')
})

test('探针：viewer 的 selectorsOk 报的是来源，不是选择器', () => {
  // 三档各有各的来源标记，事后查一个数是怎么来的就靠它
  const doc = makeDoc({ '.chat': el(''), '[data-e2e="person-count"]': el('1.2K') },
    { '[data-e2e="person-count"]': [el('1.2K')] })
  const win = makeWin()
  factory(win, doc, cfg({ chatHost: ['.chat'], followers: [], likes: [], speaker: [],
    viewer: ['[data-e2e="person-count"]'], viewerRoomBox: [], viewerItem: [], viewerName: [] }))
  const lw = (win as Record<string, any>).__lw
  lw.tick()
  const s = lw.drain()[0]
  assert.equal(s.viewer, '1.2K')
  assert.equal(s.selectorsOk.viewer, 'sole')
  assert.equal(s.viewer_source, 'sole')
})

test('探针：一个候选都没命中时该字段为 null，selectorsOk 记 null', () => {
  const doc = makeDoc({ '.chat': el('') })
  const win = makeWin()
  factory(win, doc, cfg({ chatHost: ['.chat'], viewer: ['.nope'], followers: [], likes: [], speaker: [] }))
  const lw = (win as Record<string, any>).__lw
  lw.tick()
  const s = lw.drain()[0]
  assert.equal(s.viewer, null)
  assert.equal(s.selectorsOk.viewer, null)
})

test('探针：同版本重复注入不重复挂 observer', () => {
  const doc = makeDoc({ '.chat': el('') })
  const win = makeWin()
  const c = cfg({ chatHost: ['.chat'], viewer: [], followers: [], likes: [], speaker: [] })
  factory(win, doc, c)
  const again = factory(win, doc, c)
  assert.equal(again.reused, true)
  assert.equal(win.observers.length, 1, '重复注入挂两个 observer 会让弹幕double count')
})

test('探针：reattach 不会让弹幕被两个 observer 各数一次', () => {
  const chat = el('')
  const doc = makeDoc({ '.chat': chat })
  const win = makeWin()
  factory(win, doc, cfg({ chatHost: ['.chat'], viewer: [], followers: [], likes: [], speaker: ['.who'] }))
  const lw = (win as Record<string, any>).__lw
  lw.reattach()
  emit(win, [{ addedNodes: [msgNode('ann')] }])
  lw.tick()
  assert.equal(lw.drain()[0].msgs, 1, 'reattach 之后还是 2 就说明旧 observer 没断开')
})

test('探针：换版本重注入会断开上一版的 observer', () => {
  const chat = el('')
  const doc = makeDoc({ '.chat': chat })
  const win = makeWin()
  const base = { chatHost: ['.chat'], viewer: [], followers: [], likes: [], speaker: ['.who'] }
  factory(win, doc, cfg({ ...base, version: 1 }))
  factory(win, doc, cfg({ ...base, version: 2 }))
  assert.equal(win.disconnects, 1, '上一版的 observer 必须断开，否则它会一直对着没人读的计数器烧 CPU')
})

test('探针：intervalMs>0 时按该间隔挂定时器，回调等价于 tick', () => {
  const doc = makeDoc({ '.chat': el(''), '.v': el('88') })
  const win = makeWin()
  factory(win, doc, cfg({ intervalMs: 60_000, chatHost: ['.chat'], viewer: ['.v'], followers: [], likes: [], speaker: [] }))
  const lw = (win as Record<string, any>).__lw
  assert.equal(win.intervals.length, 1)
  assert.equal(win.intervals[0].ms, 60_000, '间隔传错会让整场采样节奏错乱')
  win.intervals[0].cb() // 定时器到点
  const s = lw.drain()
  assert.equal(s.length, 1, '定时器回调必须真的产出一个采样点')
  assert.equal(s[0].viewer, '88')
})

test('探针：换版本重注入会清掉上一版的定时器，不只是断 observer', () => {
  const doc = makeDoc({ '.chat': el('') })
  const win = makeWin()
  const base = { intervalMs: 60_000, chatHost: ['.chat'], viewer: [], followers: [], likes: [], speaker: [] }
  factory(win, doc, cfg({ ...base, version: 1 }))
  factory(win, doc, cfg({ ...base, version: 2 }))
  assert.equal(win.intervals.length, 2)
  assert.equal(win.intervals[0].cleared, true, '旧定时器不清掉会一直往没人读的 buf 里 push')
  assert.equal(win.intervals[1].cleared, false)
})

test('探针：找不到弹幕容器时仍然安装、仍能采数字，只是 attached=false', () => {
  const doc = makeDoc({ '[data-e2e="live-people-count"]': el('88') })
  const win = makeWin()
  const r = factory(win, doc, cfg({
    chatHost: ['.chat-not-here'],
    viewer: ['[data-e2e="live-people-count"]'],
    followers: [], likes: [], speaker: [],
  }))
  assert.equal(r.attached, false)
  const lw = (win as Record<string, any>).__lw
  lw.tick()
  const s = lw.drain()[0]
  assert.equal(s.viewer, '88', '弹幕挂不上不该拖累核心指标')
  assert.equal(s.observerAlive, false)
})

test('探针：弹幕容器选择器没命中时 msgs 报 null，不是 0（跟 speakers 同一个道理）', () => {
  const doc = makeDoc({ '[data-e2e="live-people-count"]': el('88') })
  const win = makeWin()
  factory(win, doc, cfg({
    chatHost: ['.chat-not-here'],
    viewer: ['[data-e2e="live-people-count"]'],
    followers: [], likes: [], speaker: [],
  }))
  const lw = (win as Record<string, any>).__lw
  lw.tick()
  const s = lw.drain()[0]
  assert.equal(s.msgs, null, '选择器没命中过，编造一个 0 会和"房间很安静"混为一谈')
})

test('探针：drain 取走后缓冲区清空', () => {
  const doc = makeDoc({ '.chat': el('') })
  const win = makeWin()
  factory(win, doc, cfg({ chatHost: ['.chat'], viewer: [], followers: [], likes: [], speaker: [] }))
  const lw = (win as Record<string, any>).__lw
  lw.tick(); lw.tick()
  assert.equal(lw.drain().length, 2)
  assert.equal(lw.drain().length, 0)
})

test('PROBE_VERSION 是正整数（重注入幂等靠它）', () => {
  assert.ok(Number.isInteger(PROBE_VERSION) && PROBE_VERSION > 0)
})

test('probeSource: 组装出的表达式能被解析成可调用的工厂', () => {
  const src = probeSource({ ...defaultProbeConfig(), intervalMs: 60_000 })
  assert.match(src, /^\(function \(win, doc, cfg\)/)
  assert.doesNotThrow(() => new Function(`return ${src.replace(/\(window, document, /, '(arguments[0], arguments[1], ')}`))
})

test('probeSource: intervalMs 非正数直接抛错，不产出永不打点的探针', () => {
  assert.throws(() => probeSource({ ...defaultProbeConfig(), intervalMs: 0 }), /intervalMs/)
})

test('clipRect: contain 且画面比盒子更宽 → 左右满、上下留黑边', () => {
  // 盒子 800x600（比例 1.333），画面 1920x1080（比例 1.778）→ 宽度吃满，高度 800/1.778=450
  const r = clipRect({ x: 0, y: 0, width: 800, height: 600 }, 1920, 1080, 'contain', '50% 50%')
  assert.deepEqual(r, { x: 0, y: 75, width: 800, height: 450 })
})

test('clipRect: contain 且画面更高 → 上下满、左右留黑边', () => {
  // 盒子 800x600，画面 1080x1920（比例 0.5625）→ 高度吃满 600，宽度 600*0.5625=337.5→338
  const r = clipRect({ x: 0, y: 0, width: 800, height: 600 }, 1080, 1920, 'contain', '50% 50%')
  assert.deepEqual(r, { x: 231, y: 0, width: 338, height: 600 })
})

test('clipRect: cover 会溢出盒子（裁掉两侧），矩形比盒子大是预期行为', () => {
  const r = clipRect({ x: 0, y: 0, width: 800, height: 600 }, 1920, 1080, 'cover', '50% 50%')
  assert.equal(r.height, 600)
  assert.ok(r.width > 800, 'cover 下宽度应溢出')
})

test('clipRect: fill 直接等于盒子', () => {
  const r = clipRect({ x: 10, y: 20, width: 800, height: 600 }, 1920, 1080, 'fill', '50% 50%')
  assert.deepEqual(r, { x: 10, y: 20, width: 800, height: 600 })
})

test('clipRect: object-position 靠上时黑边全落在下方', () => {
  const r = clipRect({ x: 0, y: 0, width: 800, height: 600 }, 1920, 1080, 'contain', '50% 0%')
  assert.equal(r.y, 0)
})

test('clipRect: object-position 解析不出来才退回居中（显式 0% 不能被当成假值）', () => {
  // 'center' 解析不出数字 → 两轴都退回 50%,等同居中
  const fallback = clipRect({ x: 0, y: 0, width: 800, height: 600 }, 1920, 1080, 'contain', 'center')
  assert.equal(fallback.y, 75)
  // 显式 0% 必须真的贴顶,不能被 `|| 50` 改判成居中
  const top = clipRect({ x: 0, y: 0, width: 800, height: 600 }, 1920, 1080, 'contain', '50% 0%')
  assert.equal(top.y, 0)
})

test('clipRect: 带上元素在页面里的偏移', () => {
  const r = clipRect({ x: 100, y: 50, width: 800, height: 600 }, 1920, 1080, 'contain', '50% 50%')
  assert.deepEqual(r, { x: 100, y: 125, width: 800, height: 450 })
})

test('clipRect: 两条边各自取整，不把黑边多裁进来一列', () => {
  // 真实画面横跨 x 229.701 → 370.299。分别 round 位置和尺寸会得到 x=230,width=141
  // （右边缘 371，多吃一列 70% 是黑边的像素）；按边取整得 x=230,width=140。
  // 第二期要拿 dHash 给截图去重，多一列黑边会扰动哈希。
  const r = clipRect({ x: 0, y: 0, width: 600, height: 400 }, 200, 569, 'contain', '50% 50%')
  assert.deepEqual(r, { x: 230, y: 0, width: 140, height: 400 })
})

test('CLIP_FACTORY_SRC 是可解析的 JS', () => {
  assert.doesNotThrow(() => new Function(`return (${CLIP_FACTORY_SRC})`))
})

/** 假的 <video> + getComputedStyle，用来驱动 CLIP_FACTORY_SRC 本尊。 */
function makeVideoDoc(
  box: { x: number; y: number; width: number; height: number },
  vw: number, vh: number, fit: string, pos: string, readyState = 2,
) {
  const video = {
    muted: false, volume: 1,
    videoWidth: vw, videoHeight: vh, readyState,
    getBoundingClientRect: () => box,
  }
  return {
    video,
    doc: { querySelector: (s: string) => (s === 'video' ? video : null) },
    win: { getComputedStyle: () => ({ objectFit: fit, objectPosition: pos }) },
  }
}

const clipFactory = new Function(`return (${CLIP_FACTORY_SRC})`)() as (
  win: unknown, doc: unknown, opts?: { mute?: boolean },
) => { hasVideo: boolean; ready: boolean; muted?: boolean; fit?: string; clip: Rect | null }

test('CLIP_FACTORY_SRC 与 clipRect 对每个分支算出同一个矩形（两份算式必须同步改）', () => {
  const box = { x: 100, y: 50, width: 800, height: 600 }
  const cases: [string, string, number, number][] = [
    ['contain', '50% 50%', 1920, 1080],
    ['contain', '50% 0%', 1080, 1920],
    ['cover', '50% 50%', 1920, 1080],
    // cover 且视频比盒子更「窄高」——之前所有 cover 用例都是 1920x1080，
    // else 分支(视频比盒子更窄)在两份算式里都没被走到过，漂了也测不出来。
    ['cover', '50% 50%', 1080, 1920],
    ['fill', '50% 50%', 1920, 1080],
  ]
  for (const [fit, pos, vw, vh] of cases) {
    const { doc, win, video } = makeVideoDoc(box, vw, vh, fit, pos)
    assert.deepEqual(
      clipFactory(win, doc).clip,
      clipRect(box, vw, vh, fit, pos),
      `${fit} / ${pos}：页内算式和纯函数漂了，改一处没改另一处`,
    )
    // 静音只在「未就绪」那条路径上测过，就绪路径的回归查不出来 —— 这里补上。
    assert.equal(video.muted, true, `${fit} / ${pos}：就绪路径也必须静音`)
  }
})

test('CLIP_FACTORY_SRC: 静音，且 readyState<2 时不给 clip', () => {
  const box = { x: 0, y: 0, width: 800, height: 600 }
  const { doc, win, video } = makeVideoDoc(box, 1920, 1080, 'contain', '50% 50%', 1)
  const r = clipFactory(win, doc)
  assert.equal(video.muted, true, '挂一整场不能出声')
  assert.equal(r.ready, false)
  assert.equal(r.clip, null, 'ready=false 还给 clip，调用方拿它去截就是一张黑帧')
})

test('CLIP_FACTORY_SRC: 页面上没有 <video> 时如实报告，不编造矩形', () => {
  const r = clipFactory({ getComputedStyle: () => ({}) }, { querySelector: () => null })
  assert.equal(r.hasVideo, false)
  assert.equal(r.ready, false)
  assert.equal(r.clip, null)
})

test('CLIP_FACTORY_SRC: video 在但还没拿到尺寸时不给 clip，且照样静音', () => {
  const box = { x: 0, y: 0, width: 800, height: 600 }
  const { doc, win, video } = makeVideoDoc(box, 0, 0, 'contain', '50% 50%')
  const r = clipFactory(win, doc)
  assert.equal(r.hasVideo, true)
  assert.equal(r.ready, false)
  assert.equal(r.clip, null)
  assert.equal(video.muted, true, '还没出画面也要先静音，别让它出声')
})

test('CLIP_FACTORY_SRC: opts.mute=false 时不动播放器（扩展里人正在看）', () => {
  const box = { x: 0, y: 0, width: 800, height: 600 }
  const { doc, win, video } = makeVideoDoc(box, 1080, 1920, 'contain', '50% 50%')
  const r = clipFactory(win, doc, { mute: false })
  assert.equal(video.muted, false, '不许静音')
  assert.equal(r.muted, false, '回报的 muted 也要如实')
  assert.equal(video.volume, 1, '不许改音量')
  assert.deepEqual(r.clip, clipRect(box, 1080, 1920, 'contain', '50% 50%'), '矩形照算')
})

test('CLIP_FACTORY_SRC: 不传 opts 仍然静音（scripts/live-watch 的调用方不受影响）', () => {
  const box = { x: 0, y: 0, width: 800, height: 600 }
  const { doc, win, video } = makeVideoDoc(box, 1080, 1920, 'contain', '50% 50%')
  clipFactory(win, doc)
  assert.equal(video.muted, true)
  assert.equal(video.volume, 0)
})

test('clipSource: 组装出的表达式能被解析', () => {
  assert.match(clipSource(), /^\(function \(win, doc, opts\)/)
  assert.doesNotThrow(() => new Function(`return ${clipSource().replace('(window, document)', '(arguments[0], arguments[1])')}`))
})

// ---- 在线人数的 handle 锚定 -------------------------------------------------
// 实测背景（1tb.boiz 房间，登录态）：person-count 在页面上有 5 份，全部来自左侧
// 「已关注」侧栏，每个在播的关注对象一份；房间头部只有显示名和已播时长，没有人数。
// 所以裸 querySelector 取的是侧栏第一条 —— 排序一变读到的就是别人的房间。

const VIEWER_CFG = {
  chatHost: ['.chat'], followers: [], likes: [], speaker: [],
  viewer: ['[data-e2e="person-count"]'],
  viewerRoomBox: ['[data-e2e="live-chat-container"]'],
  viewerItem: ['[data-e2e="live-side-nav-item"]'],
  viewerName: ['[data-e2e="live-side-nav-name"]'],
}
/** 造房间面板容器：内部若干 div，其中一个是 "Viewers· N" 那一块。 */
function roomBox(divTexts: string[]): FakeEl {
  const kids = divTexts.map(el)
  return { textContent: divTexts.join(' '), querySelectorAll: (s) => (s === 'div' ? kids : []) }
}
function viewerRead(
  path: string | undefined, items: FakeEl[], soleCount?: FakeEl, box?: FakeEl,
) {
  const map: Record<string, FakeEl> = { '.chat': el('') }
  if (soleCount) map['[data-e2e="person-count"]'] = soleCount
  if (box) map['[data-e2e="live-chat-container"]'] = box
  const all: Record<string, FakeEl[]> = { '[data-e2e="live-side-nav-item"]': items }
  if (soleCount) all['[data-e2e="person-count"]'] = [soleCount]
  const doc = makeDoc(map, all, path)
  const win = makeWin()
  factory(win, doc, cfg(VIEWER_CFG))
  const lw = (win as Record<string, any>).__lw
  lw.tick()
  const s = lw.drain()[0]
  return { viewer: s.viewer, source: s.viewer_source }
}

test('在线人数：按 URL handle 锚定侧栏那一条，不是 DOM 里第一条', () => {
  // 当前房间排第三 —— 裸 querySelector 会读成 luckintoy 的 90
  const items = [navItem('luckintoy', '90'), navItem('new.world.015', '1.3K'), navItem('1tb.boiz', '105')]
  assert.deepEqual(viewerRead('/@1tb.boiz/live', items), { viewer: '105', source: 'anchored' })
})

test('在线人数：handle 比对不分大小写', () => {
  const items = [navItem('1TB.Boiz', '105')]
  assert.deepEqual(viewerRead('/@1tb.boiz/live', items), { viewer: '105', source: 'anchored' })
})

test('在线人数：侧栏没有当前房间但全页只有一条 → 无歧义，采信', () => {
  // 游客态没有 Following 侧栏，房间自己那条就是唯一的一条
  assert.deepEqual(viewerRead('/@1tb.boiz/live', [], el('105')), { viewer: '105', source: 'sole' })
})

test('在线人数：对不上号且有多条 → 报 null，绝不退回去乱取一个', () => {
  // 这是整条链路最要紧的一条：宁可没有，也不要把别人的在线人数写进对方档案。
  // 旧写法在这里会稳稳返回 90，而且 selectorsOk 看起来完全正常。
  const items = [navItem('luckintoy', '90'), navItem('new.world.015', '1.3K')]
  assert.deepEqual(viewerRead('/@1tb.boiz/live', items), { viewer: null, source: null })
})

test('在线人数：拿不到 URL handle 时不敢猜', () => {
  const items = [navItem('luckintoy', '90'), navItem('1tb.boiz', '105')]
  assert.deepEqual(viewerRead(undefined, items), { viewer: null, source: null })
})

test('在线人数：侧栏条目里没有人数节点就跳过，继续找下一条', () => {
  const broken: FakeEl = { textContent: '1tb.boiz', querySelector: (s) =>
    s === '[data-e2e="live-side-nav-name"]' ? el('1tb.boiz') : null }
  // 唯一匹配的那条读不出人数 → 不能假装成功，报 null
  assert.deepEqual(viewerRead('/@1tb.boiz/live', [broken]), { viewer: null, source: null })
})

test('在线人数：房间面板优先于侧栏 —— 两者不一致时以房间自己那份为准', () => {
  // 实测右侧面板 93、左侧栏同一个号 105，两处采样时刻不同。房间面板那份才是权威。
  const box = roomBox(['', 'Viewers· 93', '其它'])
  const items = [navItem('1tb.boiz', '105')]
  assert.deepEqual(viewerRead('/@1tb.boiz/live', items, undefined, box), { viewer: '93', source: 'room' })
})

test('在线人数：房间面板判据不认「Viewers」这个词，换语言照样过', () => {
  // 只认「少量非数字字符 + 中点 + 数字」。日文界面是 視聴者· 93
  assert.deepEqual(viewerRead('/@x/live', [], undefined, roomBox(['視聴者· 93'])), { viewer: '93', source: 'room' })
  assert.deepEqual(viewerRead('/@x/live', [], undefined, roomBox(['观众· 1.3K'])), { viewer: '1.3K', source: 'room' })
})

test('在线人数：房间面板里的纯数字/纯文字块不会被误当成人数', () => {
  // 没有中点分隔符的块（比如已播时长 2:24:59、或一个孤零零的数字）一律不算
  assert.deepEqual(viewerRead('/@x/live', [], undefined, roomBox(['2:24:59', '105', 'Viewers'])),
    { viewer: null, source: null })
})

test('同期横截面：侧栏整条抄下来，含当前房间自己那条', () => {
  // 待在 A 房间时，侧栏白送 B/C/D 同一时刻的在线人数 —— 单房间曲线说不了
  // "是它涨了还是大盘涨了"，这份同期数据能。
  const items = [navItem('1tb.boiz', '105'), navItem('luckintoy', '90'), navItem('new.world.015', '1.3K')]
  const box = roomBox(['Viewers· 93'])
  const map: Record<string, FakeEl> = { '.chat': el(''), '[data-e2e="live-chat-container"]': box }
  const doc = makeDoc(map, { '[data-e2e="live-side-nav-item"]': items }, '/@1tb.boiz/live')
  const win = makeWin()
  factory(win, doc, cfg(VIEWER_CFG))
  const lw = (win as Record<string, any>).__lw
  lw.tick()
  const s = lw.drain()[0]
  assert.equal(s.viewer, '93', '自己那份仍以房间面板为准')
  assert.deepEqual(s.co_live, [
    { handle: '1tb.boiz', viewer: '105' },
    { handle: 'luckintoy', viewer: '90' },
    { handle: 'new.world.015', viewer: '1.3K' },
  ])
})

test('同期横截面：没有侧栏（游客态）时报 null，不是空数组', () => {
  // null 表示"这一分钟没有这份数据"，空数组会被读成"侧栏里一个在播的都没有"
  const box = roomBox(['Viewers· 93'])
  const map: Record<string, FakeEl> = { '.chat': el(''), '[data-e2e="live-chat-container"]': box }
  const doc = makeDoc(map, {}, '/@1tb.boiz/live')
  const win = makeWin()
  factory(win, doc, cfg(VIEWER_CFG))
  const lw = (win as Record<string, any>).__lw
  lw.tick()
  assert.equal(lw.drain()[0].co_live, null)
})

test('在线人数：锚定到了本房间那条却没人数 —— 不许再退到"全页唯一"那一档', () => {
  // 这一档最容易写错：既然已经认出"这条就是本房间"，它没数就是没数；
  // 此时页面上那个唯一的 person-count 属于**别人**，退过去就是张冠李戴。
  const broken: FakeEl = { textContent: '1tb.boiz', querySelector: (s) =>
    s === '[data-e2e="live-side-nav-name"]' ? el('1tb.boiz') : null }
  const map: Record<string, FakeEl> = { '.chat': el(''), '[data-e2e="person-count"]': el('90') }
  const doc = makeDoc(map, {
    '[data-e2e="live-side-nav-item"]': [broken],
    '[data-e2e="person-count"]': [el('90')],   // 全页恰好只有一条，属于 luckintoy
  }, '/@1tb.boiz/live')
  const win = makeWin()
  factory(win, doc, cfg(VIEWER_CFG))
  const lw = (win as Record<string, any>).__lw
  lw.tick()
  const s = lw.drain()[0]
  assert.equal(s.viewer, null, '宁可没有，也不要把 90 当成本房间的人数')
  assert.equal(s.viewer_source, null)
})

test('在线人数：全页有多条 person-count 时，"唯一"那一档必须不成立', () => {
  // 只有确实唯一才无歧义。多条却采信第一条，就退回成改之前那个 bug。
  const map: Record<string, FakeEl> = { '.chat': el(''), '[data-e2e="person-count"]': el('90') }
  const doc = makeDoc(map, { '[data-e2e="person-count"]': [el('90'), el('1.3K'), el('11')] }, '/@nobody/live')
  const win = makeWin()
  factory(win, doc, cfg(VIEWER_CFG))
  const lw = (win as Record<string, any>).__lw
  lw.tick()
  const s = lw.drain()[0]
  assert.equal(s.viewer, null)
  assert.equal(s.viewer_source, null)
})

test('在线人数：房间面板必须有中点分隔符才算，纯「标签 数字」不算', () => {
  // 去掉中点要求的话，面板里任何「若干字 + 数字」的块都会被当成人数
  assert.deepEqual(viewerRead('/@x/live', [], undefined, roomBox(['Viewers 93'])), { viewer: null, source: null })
  assert.deepEqual(viewerRead('/@x/live', [], undefined, roomBox(['Viewers· 93'])), { viewer: '93', source: 'room' })
})

test('同期横截面：有名字没人数的条目也要留，记成 viewer:null', () => {
  // 实测侧栏里 servauto.my 出现过「有名字、数字还没渲染」的状态。
  // 整条丢掉的话，这一分钟的记录会显得它根本没在播 —— 而"在播但没读到人数"
  // 和"没在播"是两回事，后面做同期对比时会把它算成掉线。
  const noCount: FakeEl = { textContent: 'servauto.my', querySelector: (s) =>
    s === '[data-e2e="live-side-nav-name"]' ? el('servauto.my') : null }
  const items = [navItem('1tb.boiz', '98'), noCount]
  const box = roomBox(['Viewers· 98'])
  const map: Record<string, FakeEl> = { '.chat': el(''), '[data-e2e="live-chat-container"]': box }
  const doc = makeDoc(map, { '[data-e2e="live-side-nav-item"]': items }, '/@1tb.boiz/live')
  const win = makeWin()
  factory(win, doc, cfg(VIEWER_CFG))
  const lw = (win as Record<string, any>).__lw
  lw.tick()
  assert.deepEqual(lw.drain()[0].co_live, [
    { handle: '1tb.boiz', viewer: '98' },
    { handle: 'servauto.my', viewer: null },
  ])
})

// ---- 只读 Following 频道 ----------------------------------------------------
// 2026-10-09 实测：侧栏每个区块是一个 live-side-nav-channel；已登录时第一个是
// Following、第二个是 Suggested。扩展只要 Following，Suggested 不能混进来。

const CHANNEL = '[data-e2e="live-side-nav-channel"]'
function channel(items: FakeEl[]): FakeEl {
  return { textContent: '', querySelectorAll: (s) => (s === '[data-e2e="live-side-nav-item"]' ? items : []) }
}
function sampleWith(channels: FakeEl[], over: Record<string, unknown>) {
  const all: Record<string, FakeEl[]> = {
    [CHANNEL]: channels,
    '[data-e2e="live-side-nav-item"]': channels.flatMap((c) => c.querySelectorAll!('[data-e2e="live-side-nav-item"]')),
  }
  const doc = makeDoc({ '.chat': el('') }, all, '/@a/live')
  const win = makeWin()
  factory(win, doc, cfg({ ...VIEWER_CFG, ...over }))
  const lw = (win as Record<string, any>).__lw
  lw.tick()
  return lw.drain()[0]
}
function coLiveWith(channels: FakeEl[], over: Record<string, unknown>) {
  return sampleWith(channels, over).co_live
}

test('同期横截面：设了 sidebarChannel 且有两个频道 → 只取第一个（Following）', () => {
  const following = channel([navItem('a', '99'), navItem('b', '64')])
  const suggested = channel([navItem('stranger', '692')])
  assert.deepEqual(coLiveWith([following, suggested], { sidebarChannel: [CHANNEL] }), [
    { handle: 'a', viewer: '99' },
    { handle: 'b', viewer: '64' },
  ])
})

test('同期横截面：设了 sidebarChannel 但只有一个频道 → null，不拿 Suggested 顶替', () => {
  // 游客态、或关注的人都没在播时只剩 Suggested 一个频道
  const suggested = channel([navItem('stranger', '692')])
  assert.equal(coLiveWith([suggested], { sidebarChannel: [CHANNEL] }), null)
})

test('同期横截面：不设 sidebarChannel 时照旧整页读（分钟级采集器行为不变）', () => {
  const following = channel([navItem('a', '99')])
  const suggested = channel([navItem('stranger', '692')])
  assert.deepEqual(coLiveWith([following, suggested], {}), [
    { handle: 'a', viewer: '99' },
    { handle: 'stranger', viewer: '692' },
  ])
})

test('同期横截面：设了 sidebarChannel 但选择器一个频道都没命中 → null，不退回整页读', () => {
  // 比如 TikTok 改了 data-e2e 名、或侧栏还没渲染出来。此时整页里其实有条目，
  // 但没法分清哪个是 Following，退回整页读就会把 Suggested 混进来。
  const all: Record<string, FakeEl[]> = {
    '[data-e2e="live-side-nav-item"]': [navItem('stranger', '692')],
  }
  const doc = makeDoc({ '.chat': el('') }, all, '/@a/live')
  const win = makeWin()
  factory(win, doc, cfg({ ...VIEWER_CFG, sidebarChannel: [CHANNEL] }))
  const lw = (win as Record<string, any>).__lw
  lw.tick()
  assert.equal(lw.drain()[0].co_live, null)
  // 同一个入口再测一次最简形态：页面上什么侧栏元素都没有
  assert.equal(coLiveWith([], { sidebarChannel: [CHANNEL] }), null)
})

test('同期横截面：Following 频道在但里面没人在播 → null，不是空数组', () => {
  // 沿用「null = 这一分钟没有这份数据」的约定；Suggested 里有人也不能顶替
  const following = channel([])
  const suggested = channel([navItem('stranger', '692')])
  assert.equal(coLiveWith([following, suggested], { sidebarChannel: [CHANNEL] }), null)
})

test('defaultProbeConfig 不带 sidebarChannel —— 采集器的 cfgKey 不能因此变化', () => {
  assert.equal('sidebarChannel' in defaultProbeConfig(), false)
})

// ---- 按标题认 Following（第二版）-------------------------------------------
// 首日真机：前 10 次上传侧栏只剩 1 个频道，「不足 2 个就当只剩推荐区」把唯一的
// Following 也丢了。改成先按标题认，认不出才退回「≥2 取第一个」。

const TITLE = '[data-e2e="live-side-nav-channel-title"]'
const BY_TITLE = { sidebarChannel: [CHANNEL], sidebarChannelTitle: [TITLE], followingTitles: ['following', 'フォロー中'] }
function titled(title: string, items: FakeEl[]): FakeEl {
  return {
    textContent: title,
    querySelector: (s) => (s === TITLE ? el(title) : null),
    querySelectorAll: (s) => (s === '[data-e2e="live-side-nav-item"]' ? items : []),
  }
}

test('按标题认 Following：只有一个频道、标题是 Following → 照读，不再当成只剩推荐区', () => {
  const s = sampleWith([titled('Following', [navItem('a', '99')])], BY_TITLE)
  assert.deepEqual(s.co_live, [{ handle: 'a', viewer: '99' }])
  assert.equal(s.co_live_status, 'ok')
})

test('按标题认 Following：推荐区排在前面也只读 Following', () => {
  const s = sampleWith([
    titled('Suggested LIVE creators', [navItem('stranger', '692')]),
    titled('Following', [navItem('a', '99')]),
  ], BY_TITLE)
  assert.deepEqual(s.co_live, [{ handle: 'a', viewer: '99' }])
  assert.equal(s.co_live_status, 'ok')
})

test('按标题认 Following：大小写、换行、多余空白不影响；配置里写成大写也认；只是「含有」following 字样不算', () => {
  assert.equal(sampleWith([titled('  FOLLOWING\n ', [navItem('a', '99')])], BY_TITLE).co_live_status, 'ok')
  assert.equal(sampleWith([titled('フォロー中', [navItem('a', '99')])], BY_TITLE).co_live_status, 'ok')
  assert.equal(sampleWith([titled('following', [navItem('a', '99')])], { ...BY_TITLE, followingTitles: ['Following'] }).co_live_status, 'ok')
  const s = sampleWith([titled('Suggested for following', [navItem('stranger', '692')])], BY_TITLE)
  assert.equal(s.co_live, null)
  assert.equal(s.co_live_status, 'no_following')
})

// 上一条里的 '  FOLLOWING\n ' 只测得到大小写：页面标题进 normTitle 之前已被 textOf 去过首尾
// 空白。要测空白规范化本身，得让空白出现在「词与词之间」，并且配置那一侧也带留白。
test('按标题认 Following：标题内部的空白串与配置侧的首尾/多重空白一律规范化；压成一个空格但不会吞掉空格', () => {
  const over = { ...BY_TITLE, followingTitles: ['  Live   Following '] }
  const s = sampleWith([titled('live\n  FOLLOWING', [navItem('a', '99')])], over)
  assert.deepEqual(s.co_live, [{ handle: 'a', viewer: '99' }])
  assert.equal(s.co_live_status, 'ok')
  // 反向：压空白不是删空白 —— 词之间没有空白的标题不能被当成同一个
  const glued = sampleWith([titled('livefollowing', [navItem('stranger', '692')])], over)
  assert.equal(glued.co_live, null)
  assert.equal(glued.co_live_status, 'no_following')
})

test('按标题认 Following：标题都不认识、频道 ≥2 → 退回读第一个（防 TikTok 改了标题文案）', () => {
  const s = sampleWith([
    titled('Abonnements', [navItem('a', '99')]),
    titled('Suggestions', [navItem('stranger', '692')]),
  ], BY_TITLE)
  assert.deepEqual(s.co_live, [{ handle: 'a', viewer: '99' }])
  assert.equal(s.co_live_status, 'ok')
})

test('按标题认 Following：只有推荐区一个频道 → null + no_following，绝不拿推荐区顶替', () => {
  const s = sampleWith([titled('Suggested LIVE creators', [navItem('stranger', '692')])], BY_TITLE)
  assert.equal(s.co_live, null)
  assert.equal(s.co_live_status, 'no_following')
})

test('侧栏状态：一个频道都没有 → no_channels；Following 在但没有带名字的条目 → empty', () => {
  const none = sampleWith([], BY_TITLE)
  assert.equal(none.co_live, null)
  assert.equal(none.co_live_status, 'no_channels')
  const nameless: FakeEl = { textContent: '5', querySelector: (s) => (s === '[data-e2e="person-count"]' ? el('5') : null) }
  for (const items of [[], [nameless]]) {
    const s = sampleWith([titled('Following', items), titled('Suggested LIVE creators', [navItem('stranger', '692')])], BY_TITLE)
    assert.equal(s.co_live, null)
    assert.equal(s.co_live_status, 'empty')
  }
})

test('侧栏状态：没配标题字段时不按标题认（与第一版一致）——单个 Following 频道仍报 no_following', () => {
  const s = sampleWith([titled('Following', [navItem('a', '99')])], { sidebarChannel: [CHANNEL] })
  assert.equal(s.co_live, null)
  assert.equal(s.co_live_status, 'no_following')
})

test('侧栏状态：第一版两频道用例的状态是 ok', () => {
  const s = sampleWith([channel([navItem('a', '99')]), channel([navItem('stranger', '692')])], { sidebarChannel: [CHANNEL] })
  assert.equal(s.co_live_status, 'ok')
})

test('侧栏状态：不设 sidebarChannel → 读数里没有 co_live_status 这个键（分钟级采集器的样本结构不变）', () => {
  const s = sampleWith([titled('Following', [navItem('a', '99')])], {})
  assert.equal('co_live_status' in s, false)
})

test('defaultProbeConfig 不带按标题认 Following 的两个字段 —— 采集器的 cfgKey 不变', () => {
  const d = defaultProbeConfig()
  assert.equal('sidebarChannelTitle' in d, false)
  assert.equal('followingTitles' in d, false)
})

// ---- subtree 模式下只数真弹幕 --------------------------------------------
// 实测背景：每条 chat-message 各自套一层 div，不是同一个列表下的兄弟节点，
// 所以 observer 必须开 subtree；而开了之后 addedNodes 里混着礼物动画、进场提示。

/** 造一个「内部含一条弹幕」的包裹节点（真实 DOM 就是这个形状）。 */
function wrapped(speaker: string): FakeEl {
  const msg = { textContent: speaker, nodeType: 1, querySelector: (s: string) => (s === '.who' ? el(speaker) : null) } as FakeEl
  return {
    textContent: speaker,
    nodeType: 1,
    querySelector: (s: string) =>
      s === '[data-e2e="chat-message"]' ? msg : (s === '.who' ? el(speaker) : null),
  } as FakeEl
}
/** 礼物动画之类：既不是弹幕，内部也没有弹幕。 */
function giftNode(): FakeEl {
  return { textContent: 'sent Rose x1', nodeType: 1, querySelector: () => null } as FakeEl
}

const CHAT_CFG = {
  chatHost: ['.chat'], viewer: [], followers: [], likes: [], speaker: ['.who'],
  message: ['[data-e2e="chat-message"]'], chatSubtree: true,
  viewerRoomBox: [], viewerItem: [], viewerName: [],
}

test('弹幕计数：礼物/进场这类非弹幕节点不计入 msgs', () => {
  // 不过滤的话 msgs 会被灌水，而它正是 engagement 指标的分子
  const chat = el('')
  const doc = makeDoc({ '.chat': chat })
  const win = makeWin()
  factory(win, doc, cfg(CHAT_CFG))
  const lw = (win as Record<string, any>).__lw
  emit(win, [{ addedNodes: [wrapped('a'), giftNode(), wrapped('b'), giftNode()] }])
  lw.tick()
  const s = lw.drain()[0]
  assert.equal(s.msgs, 2, '四个节点里只有两条是真弹幕')
  assert.equal(s.speakers, 2)
})

test('弹幕计数：没配 message 判据时退回旧行为，全都算', () => {
  // 老配置不该被这次改动改变语义
  const chat = el('')
  const doc = makeDoc({ '.chat': chat })
  const win = makeWin()
  factory(win, doc, cfg({ ...CHAT_CFG, message: [] }))
  const lw = (win as Record<string, any>).__lw
  emit(win, [{ addedNodes: [wrapped('a'), giftNode()] }])
  lw.tick()
  assert.equal(lw.drain()[0].msgs, 2)
})

test('弹幕容器候选：live-chat-container 排在最前 —— 另外两个实测不存在', () => {
  const d = defaultProbeConfig()
  assert.equal(d.chatHost[0], '[data-e2e="live-chat-container"]')
  assert.equal(d.chatSubtree, true, '每条弹幕各自套一层 div，不开 subtree 收不到')
  assert.deepEqual(d.message, ['[data-e2e="chat-message"]'])
})

test('探针复用：版本号相同但配置变了，必须重建而不是复用', () => {
  // 真机栽过一次：chatHost 候选修好了，但页面里第一轮注入的旧探针版本号也是 1，
  // 走了 reused 分支 —— 新配置根本没生效，attached 一直 false，
  // 而日志和样本看起来完全正常。
  const doc = makeDoc({ '.chat': el(''), '.newchat': el('') })
  const win = makeWin()
  const a = factory(win, doc, cfg({ chatHost: ['.chat'], viewer: [], followers: [], likes: [], speaker: [] }))
  assert.equal(a.reused, false)
  const b = factory(win, doc, cfg({ chatHost: ['.newchat'], viewer: [], followers: [], likes: [], speaker: [] }))
  assert.equal(b.reused, false, '配置变了就得重建')
  // 断言可观测的输出，不碰 __lw 的内部字段：selectorsOk.chatHost 是探针报出来的
  const lw = (win as Record<string, any>).__lw
  lw.tick()
  assert.equal(lw.drain()[0].selectorsOk.chatHost, '.newchat', '新配置真的生效了')
})

test('探针复用：配置一模一样时仍然复用，不做无谓重建', () => {
  const doc = makeDoc({ '.chat': el('') })
  const win = makeWin()
  const c = cfg({ chatHost: ['.chat'], viewer: [], followers: [], likes: [], speaker: [] })
  factory(win, doc, c)
  const again = factory(win, doc, cfg({ chatHost: ['.chat'], viewer: [], followers: [], likes: [], speaker: [] }))
  assert.equal(again.reused, true)
})

test('探针复用：首次没挂上时，复用那一次要重试挂载', () => {
  // 真机栽的第二层：SPA 进房后弹幕容器要等一会儿才渲染，首次注入 attach 必失败。
  // 旧写法此后每次重注入都命中复用分支直接返回，attach() 再也不被调用 ——
  // observer_alive 从头到尾 false，而日志只说"探针已复用"。
  const map: Record<string, FakeEl> = {}          // 一开始容器还没渲染
  const doc = makeDoc(map)
  const win = makeWin()
  const first = factory(win, doc, cfg({ chatHost: ['.chat'], viewer: [], followers: [], likes: [], speaker: [] }))
  assert.equal(first.attached, false, '容器还没出现，首次必然挂不上')

  map['.chat'] = el('')                            // 容器渲染出来了
  const again = factory(win, doc, cfg({ chatHost: ['.chat'], viewer: [], followers: [], likes: [], speaker: [] }))
  assert.equal(again.reused, true, '配置没变，状态不该重建')
  assert.equal(again.attached, true, '但必须重试挂载')

  const lw = (win as Record<string, any>).__lw
  emit(win, [{ addedNodes: [msgNode('a')] }])
  lw.tick()
  assert.equal(lw.drain()[0].msgs, 1, '重挂之后真的开始数弹幕了')
})

test('探针复用：已经挂上的不重复挂，避免一条弹幕被数两次', () => {
  const doc = makeDoc({ '.chat': el('') })
  const win = makeWin()
  factory(win, doc, cfg({ chatHost: ['.chat'], viewer: [], followers: [], likes: [], speaker: [] }))
  const before = win.disconnects
  factory(win, doc, cfg({ chatHost: ['.chat'], viewer: [], followers: [], likes: [], speaker: [] }))
  assert.equal(win.disconnects, before, '已挂上就不该再动 observer')
  const lw = (win as Record<string, any>).__lw
  emit(win, [{ addedNodes: [msgNode('a')] }])
  lw.tick()
  assert.equal(lw.drain()[0].msgs, 1, '没有被两个 observer 各数一次')
})

test('reattach 成功后必须回写 __lw.attached', () => {
  // 真机实测：reattach() 返回 true，__lw.attached 却还是 false。看门狗和注入方
  // 都读这个标志位，于是"已经挂上了"没人知道，observer_alive 一路报 false。
  const map: Record<string, FakeEl> = {}
  const doc = makeDoc(map)
  const win = makeWin()
  factory(win, doc, cfg({ chatHost: ['.chat'], viewer: [], followers: [], likes: [], speaker: [] }))
  const lw = (win as Record<string, any>).__lw
  assert.equal(lw.attached, false)

  map['.chat'] = el('')
  assert.equal(lw.reattach(), true, 'attach 本身是成功的')
  assert.equal(lw.attached, true, '标志位必须跟着更新 —— 这一条就是真机栽的那个点')

  lw.tick()
  assert.equal(lw.drain()[0].observerAlive, true)
})

// ---- QUALITY_FACTORY_SRC：播放器画质菜单读取 ------------------------------------

type QualityResult = { tier: string; auto: boolean } | null
type QualityRead = { quality: QualityResult; panelStuck: boolean }
const rawQualityFactory = new Function(`return (${QUALITY_FACTORY_SRC})`)() as (win: unknown, doc: unknown) => () => Promise<QualityRead>
/** 只看 quality 的便捷包装（大多数用例不关心 panelStuck）；要看完整返回值用 rawQualityFactory */
const qualityFactory = (win: unknown, doc: unknown) => {
  const read = rawQualityFactory(win, doc)
  return async (): Promise<QualityResult> => (await read()).quality
}

async function readQuality(opts: QualityPageOpts = {}): Promise<{ page: QualityPage; result: QualityResult }> {
  const page = makeQualityPage(opts)
  const result = await qualityFactory(page.win, page.doc)()
  return { page, result }
}

const FORBIDDEN = ['click', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'focus', 'focusin', 'focusout', 'blur', 'keydown']

/** 不论读到什么，读完必须干净：样式撤掉、面板收起、没点没聚焦、读取时长在上界内。 */
function assertClean(page: QualityPage, activeBefore: unknown) {
  assert.equal(page.head.children.filter((c) => c.tag === 'style').length, 0, '样式必须撤掉')
  assert.equal(page.body.querySelectorAll('[role="dialog"]').length, 0, '返回前面板与子菜单必须已关闭（popup 随后要截图）')
  assert.equal(page.doc.activeElement, activeBefore, 'document.activeElement 不能变')
  const bad = page.env.log.filter((e) => FORBIDDEN.includes(e.type))
  assert.deepEqual(bad, [], '只许悬停/离开事件，不许点击或聚焦')
  assert.ok(page.clock.now <= QUALITY_READ_MAX_MS, `读取总时长 ${page.clock.now}ms 超过上界 ${QUALITY_READ_MAX_MS}ms`)
}

test('QUALITY_FACTORY_SRC 是可解析的 JS，字符串内零 import', () => {
  assert.doesNotThrow(() => new Function(`return (${QUALITY_FACTORY_SRC})`))
  assert.doesNotMatch(QUALITY_FACTORY_SRC, /\bimport\b/)
})

test('QUALITY_READ_MAX_MS 是四段等待之和（含重试离开），且在几秒之内', () => {
  assert.equal(QUALITY_READ_MAX_MS, QUALITY_WAIT.panelMs + QUALITY_WAIT.submenuMs + QUALITY_WAIT.leaveMs + QUALITY_WAIT.retryLeaveMs)
  assert.ok(QUALITY_READ_MAX_MS <= 4000, '读不到时不能卡住 popup 超过几秒')
})

for (const [shown, tier] of [['360p', '360p'], ['1080p60', '1080p60'], ['720p60', '720p60'], ['Original', 'original'], [' 540P ', '540p']] as const) {
  test(`手选 ${shown.trim()}：第一层读到 → { tier: '${tier}', auto: false }，不进子菜单`, async () => {
    const page = makeQualityPage({ value: shown })
    const before = page.doc.activeElement
    const result = await qualityFactory(page.win, page.doc)()
    assert.deepEqual(result, { tier, auto: false })
    assertClean(page, before)
    assert.equal(page.state.submenuOpen, false, '手选档位第一层就读到了，不必悬停 Quality 行')
    assert.ok(!page.env.log.some((e) => e.target === 'dialog' && e.type.startsWith('mouse')), '没往 Quality 行内层分发过悬停')
  })
}

test('Auto(720p)：悬停内层 [aria-haspopup]，读子菜单勾选项 → { tier: 720p, auto: true }', async () => {
  const page = makeQualityPage({ value: 'Auto', checked: 'Auto(720p)' })
  const before = page.doc.activeElement
  const result = await qualityFactory(page.win, page.doc)()
  assert.deepEqual(result, { tier: '720p', auto: true })
  assertClean(page, before)
  // 悬停是发给内层元素的，不是整行
  const inner = page.env.log.filter((e) => e.target === 'dialog' || e.target === 'menuitem')
  assert.deepEqual(inner, [], '内层元素没有 data-e2e/role，label 退回 tag：应当是 div，不是 menuitem')
  assert.ok(page.env.log.some((e) => e.target === 'div' && e.type === 'mouseover'), '内层 [aria-haspopup] 收到了 mouseover')
})

test('Auto：1080p60、全角括号、本地化的「自动」都认', async () => {
  assert.deepEqual((await readQuality({ value: 'Auto', checked: 'Auto(1080p60)' })).result, { tier: '1080p60', auto: true })
  assert.deepEqual((await readQuality({ value: 'Auto', checked: 'Auto（540p）' })).result, { tier: '540p', auto: true })
  assert.deepEqual((await readQuality({ value: '自动', checked: '自动(720p)', label: '画质' })).result, { tier: '720p', auto: true })
  assert.deepEqual((await readQuality({ value: 'auto', checked: 'AUTO ( 360P )' })).result, { tier: '360p', auto: true })
})

test('Orientation 行先于 Quality 行且值也是 Auto：认 Quality 行（按标签），读到 360p / false', async () => {
  const page = makeQualityPage({ value: '360p', orientationValue: 'Auto' })
  const before = page.doc.activeElement
  assert.deepEqual(await qualityFactory(page.win, page.doc)(), { tier: '360p', auto: false })
  assertClean(page, before)
  assert.equal(page.state.submenuOpen, false, 'Quality 行第一层就是 360p，不该去悬停 Orientation')
})

test('Orientation 与 Quality 都显示 Auto：悬停的是 Quality 行，子菜单 Auto(720p) → 720p / auto', async () => {
  const page = makeQualityPage({ value: 'Auto', checked: 'Auto(720p)', orientationValue: 'Auto' })
  const before = page.doc.activeElement
  assert.deepEqual(await qualityFactory(page.win, page.doc)(), { tier: '720p', auto: true })
  assertClean(page, before)
})

test('标签不在多语言表里、整个面板只有一行值是档位格式 → 兜底接受', async () => {
  const page = makeQualityPage({ value: '540p', label: 'Kalite' })
  const before = page.doc.activeElement
  assert.deepEqual(await qualityFactory(page.win, page.doc)(), { tier: '540p', auto: false })
  assertClean(page, before)
})

test('标签对不上且有两行值都是档位/Auto 格式 → null，不猜（读完照样收干净）', async () => {
  const page = makeQualityPage({ value: '360p', label: 'Kalite', orientationValue: 'Auto' })
  const before = page.doc.activeElement
  assert.equal(await qualityFactory(page.win, page.doc)(), null)
  assertClean(page, before)
})

test('第一层直接写 Auto(360p)：不进子菜单，直接 { 360p, auto: true }（含全角括号、本地化 auto）', async () => {
  for (const [value, label, tier] of [['Auto(360p)', 'Quality', '360p'], ['Auto（540p）', 'Quality', '540p'], ['自动(720p)', '画质', '720p'], ['AUTO ( 1080P60 )', 'Quality', '1080p60']] as const) {
    const page = makeQualityPage({ value, label, noSubmenu: true })
    const before = page.doc.activeElement
    assert.deepEqual(await qualityFactory(page.win, page.doc)(), { tier, auto: true }, value)
    assertClean(page, before)
    assert.equal(page.state.submenuOpen, false, '第一层已经读到，不必悬停 Quality 行')
  }
})

test('第一层 Auto(abc)（括号里不是档位）仍走子菜单：子菜单给出 Auto(720p) 就读到 720p', async () => {
  assert.deepEqual((await readQuality({ value: 'Auto(abc)', checked: 'Auto(720p)' })).result, { tier: '720p', auto: true })
})

test('Auto 但括号里没档位 → null（不猜）', async () => {
  for (const checked of ['Auto', 'Auto()', 'Auto(abc)', 'Auto(4k)']) {
    const page = makeQualityPage({ value: 'Auto', checked })
    const before = page.doc.activeElement
    assert.equal(await qualityFactory(page.win, page.doc)(), null, checked)
    assertClean(page, before)
  }
})

test('Auto 但子菜单始终不出现 → null，等待不超过上界', async () => {
  const page = makeQualityPage({ value: 'Auto', checked: 'Auto(720p)', noSubmenu: true })
  const before = page.doc.activeElement
  assert.equal(await qualityFactory(page.win, page.doc)(), null)
  assertClean(page, before)
  assert.ok(page.clock.now >= QUALITY_WAIT.submenuMs, '确实等满了子菜单的预算')
})

// 真实直播间（简体中文界面）：画质行值是「原画」，子菜单是 自动 / 原画 / 1080p60 …
test('中文界面「原画」/ 繁体「原畫」→ { original, auto: false }', async () => {
  for (const [value, label] of [['原画', '画质'], ['原畫', '畫質'], [' 原画 ', '画质']] as const) {
    const page = makeQualityPage({ value, label })
    const before = page.doc.activeElement
    assert.deepEqual(await qualityFactory(page.win, page.doc)(), { tier: 'original', auto: false }, value)
    assertClean(page, before)
    assert.equal(page.state.submenuOpen, false, '第一层就读到了，不必悬停画质行')
  }
})

test('中文界面「自动」：子菜单勾选项「自动(原画)」也解析成 original / auto', async () => {
  assert.deepEqual((await readQuality({ value: '自动', checked: '自动(原画)', label: '画质' })).result, { tier: 'original', auto: true })
})

test('标签不在词表里、值是「原画」且只有这一行 → 兜底接受', async () => {
  assert.deepEqual((await readQuality({ value: '原画', label: 'Foo' })).result, { tier: 'original', auto: false })
})

test('第一层值既不是档位也不是 Auto → null', async () => {
  for (const value of ['4K', 'High', '1080', 'p60']) assert.equal((await readQuality({ value, label: 'Quality' })).result, null, value)
})

test('标签多语言：画质 / 畫質 / 画質 / 清晰度 都认；值是档位时标签不影响', async () => {
  for (const label of ['画质', '畫質', '画質', '清晰度', 'Quality']) {
    assert.deepEqual((await readQuality({ value: '720p', label })).result, { tier: '720p', auto: false }, label)
  }
})

test('面板始终不出现 → null，等满面板预算就放弃，且收尾照常', async () => {
  const page = makeQualityPage({ noPanel: true })
  const before = page.doc.activeElement
  assert.equal(await qualityFactory(page.win, page.doc)(), null)
  assertClean(page, before)
  assert.ok(page.state.hoverCount > 0, '确实悬停过')
  assert.ok(page.env.log.some((e) => e.type === 'mouseleave'), '离开事件照发')
})

test('找不到齿轮 → null，什么都不碰（连样式都不注入、不发事件）', async () => {
  const page = makeQualityPage({ noGear: true })
  let created = 0
  const realCreate = page.doc.createElement
  page.doc.createElement = (t: string) => { created++; return realCreate(t) }
  assert.equal(await qualityFactory(page.win, page.doc)(), null)
  assert.equal(created, 0)
  assert.deepEqual(page.env.log, [])
  assert.equal(page.clock.now, 0)
})

test('读取过程抛错 → null，样式照样撤掉、离开事件照发', async () => {
  const page = makeQualityPage({ value: '360p' })
  const realAll = page.doc.querySelectorAll
  // 悬停之后查 Quality 行时炸
  page.doc.querySelectorAll = (s: string) => {
    if (s === '[role="menuitem"]') throw new Error('boom')
    return realAll(s)
  }
  const before = page.doc.activeElement
  assert.equal(await qualityFactory(page.win, page.doc)(), null)
  assert.equal(page.head.children.filter((c) => c.tag === 'style').length, 0)
  assert.ok(page.env.log.some((e) => e.type === 'mouseleave'), '抛错路径上也要分发离开事件')
  assert.equal(page.doc.activeElement, before)
})

test('事件序列：悬停 5 个、离开 4 个，冒泡/不冒泡与原生一致，发给齿轮与 player-settings 祖先，不带 view', async () => {
  const page = makeQualityPage({ value: '360p' })
  await qualityFactory(page.win, page.doc)()
  const byTarget = (t: string) => page.env.log.filter((e) => e.target === t).map((e) => e.type)
  const hover = ['pointerover', 'pointerenter', 'mouseover', 'mouseenter', 'mousemove']
  const leave = ['pointerout', 'pointerleave', 'mouseout', 'mouseleave']
  assert.deepEqual(byTarget('control-setting'), [...hover, ...leave])
  assert.deepEqual(byTarget('player-settings'), [...hover, ...leave])
  const bubbles: Record<string, boolean> = { pointerover: true, pointerenter: false, mouseover: true, mouseenter: false, mousemove: true, pointerout: true, pointerleave: false, mouseout: true, mouseleave: false }
  for (const e of page.env.log) {
    assert.equal(e.init.bubbles, bubbles[e.type], e.type)
    assert.equal(e.init.composed, true, e.type)
    assert.ok(!('view' in e.init), '不传 view：两个世界包的是同一个 window，但隔离世界那层包装塞进事件会怎样没验证过，省掉最稳')
  }
})

test('事件形状与真实直播间核对时一致：不带 pointerType / button / 坐标（悬停与离开都一样）', async () => {
  for (const opts of [{ value: '360p' }, { value: 'Auto', checked: 'Auto(720p)' }, { value: '720p', stickyLeaves: 1 }] as QualityPageOpts[]) {
    const page = makeQualityPage(opts)
    await qualityFactory(page.win, page.doc)()
    assert.ok(page.env.log.length > 0)
    for (const e of page.env.log) {
      assert.deepEqual(Object.keys(e.init).sort(), ['bubbles', 'cancelable', 'composed'], `${e.type} → ${e.target}`)
    }
  }
})

test('重试离开时往 body 发的指针移动：pointermove + mousemove，冒泡，不带坐标（默认落在左上角 (0,0)）', async () => {
  const page = makeQualityPage({ value: '720p', stickyLeaves: 1 })
  await qualityFactory(page.win, page.doc)()
  const moves = page.env.log.filter((e) => e.target === 'body')
  assert.deepEqual(moves.map((e) => e.type), ['pointermove', 'mousemove'])
  for (const e of moves) {
    assert.equal(e.init.bubbles, true)
    assert.ok(!('clientX' in e.init) && !('clientY' in e.init))
  }
})

test('某一种事件构造器抛错（比如没有 PointerEvent）：同一目标的其它事件照发，照样读到', async () => {
  const page = makeQualityPage({ value: '360p' })
  ;(page.win as Record<string, unknown>).PointerEvent = class { constructor() { throw new Error('no pointer events') } }
  const before = page.doc.activeElement
  assert.deepEqual(await rawQualityFactory(page.win, page.doc)(), { quality: { tier: '360p', auto: false }, panelStuck: false })
  assert.ok(page.env.log.some((e) => e.target === 'control-setting' && e.type === 'mouseover'))
  assert.ok(page.env.log.some((e) => e.target === 'player-settings' && e.type === 'mouseleave'))
  assertClean(page, before)
})

test('页面上有两个齿轮（PK / 连麦布局）：选主 video 所在播放器里的那个，另一个不碰', async () => {
  const page = makeQualityPage({ value: '360p', secondGear: true })
  let otherHits = 0
  page.otherGear.on(['pointerover', 'pointerenter', 'mouseover', 'mouseenter', 'mousemove', 'pointerout', 'pointerleave', 'mouseout', 'mouseleave'], () => { otherHits++ })
  const before = page.doc.activeElement
  assert.equal(page.doc.querySelector('[data-e2e="control-setting"]'), page.otherGear, '前置：DOM 顺序第一个是另一个齿轮')
  assert.deepEqual(await rawQualityFactory(page.win, page.doc)(), { quality: { tier: '360p', auto: false }, panelStuck: false })
  assert.equal(otherHits, 0, '另一个齿轮一个事件都没收到')
  assertClean(page, before)
  // 没有 video 可比：退回第一个
  const p2 = makeQualityPage({ value: '360p', secondGear: true })
  p2.videoEl.remove()
  assert.deepEqual(await rawQualityFactory(p2.win, p2.doc)(), { quality: null, panelStuck: false })
})

test('页面 CSP 拦了内联样式（style.sheet 为 null）：不悬停、不发任何事件，quality 为 null，样式节点也撤掉', async () => {
  const page = makeQualityPage({ value: '360p', cspBlocksStyle: true })
  assert.deepEqual(await rawQualityFactory(page.win, page.doc)(), { quality: null, panelStuck: false })
  assert.deepEqual(page.env.log, [], '一个事件都不发：面板没法藏就不能让它弹出来')
  assert.equal(page.state.hoverCount, 0)
  assert.equal(page.styles().length, 0)
  assert.equal(page.clock.now, 0)
})

test('读取期间面板一直在透明样式之下（样式先于面板注入、晚于面板撤掉）', async () => {
  const page = makeQualityPage({ value: 'Auto', checked: 'Auto(720p)' })
  await qualityFactory(page.win, page.doc)()
  assert.equal(page.state.visibleWithoutStyle, false, '面板或子菜单出现时样式必须已经在')
  assert.match(QUALITY_HIDE_CSS, /opacity:0!important/)
  assert.match(QUALITY_HIDE_CSS, /pointer-events:none!important/)
  assert.match(QUALITY_HIDE_CSS, /transition:none!important/)
  assert.match(QUALITY_HIDE_CSS, /animation:none!important/)
})

test('面板关得慢（1.4s）也等它关了再返回', async () => {
  const slow = makeQualityPage({ value: '720p', closeDelay: 1400 })
  assert.deepEqual(await rawQualityFactory(slow.win, slow.doc)(), { quality: { tier: '720p', auto: false }, panelStuck: false })
  assert.equal(slow.body.querySelectorAll('[role="dialog"]').length, 0, '1.4s 内会关，等到了才返回')
  assert.ok(slow.clock.now <= QUALITY_READ_MAX_MS)
  assert.equal(slow.styles().length, 0)
})

// ---- 面板卡住：重试离开、样式留着、页内轮询稍后撤 ----------------------------------

test('第一轮离开没关掉、重试那一轮关了 → 正常结果，样式立刻撤掉', async () => {
  const page = makeQualityPage({ value: '720p', stickyLeaves: 1 })
  const before = page.doc.activeElement
  const r = await rawQualityFactory(page.win, page.doc)()
  assert.deepEqual(r, { quality: { tier: '720p', auto: false }, panelStuck: false })
  assert.equal(page.state.leaveRounds, 2, '重试发了第二轮离开')
  assertClean(page, before)
  assert.ok(page.clock.now >= QUALITY_WAIT.leaveMs, '第一轮等满了 leaveMs 才重试')
  // 重试那一轮：离开事件也发给 Quality 行本身，外加一次页面上的指针移动（不点击）
  assert.ok(page.env.log.some((e) => e.target === 'menuitem' && e.type === 'mouseleave'), 'Quality 行收到离开')
  const moves = page.env.log.filter((e) => e.target === 'body')
  assert.deepEqual(moves.map((e) => e.type), ['pointermove', 'mousemove'])
  for (const e of moves) assert.equal(e.init.bubbles, true)
  assert.equal(page.clock.liveIntervals(), 0, '没留下轮询')
  await assertNeverExposed(page)
})

test('面板一直关不掉：读到的档位照样返回、panelStuck，返回时样式仍在（面板透明），弹层关了轮询立刻撤样式', async () => {
  const page = makeQualityPage({ value: '720p', stickyLeaves: Infinity, autoCloseAt: 7000 })
  const before = page.doc.activeElement
  const r = await rawQualityFactory(page.win, page.doc)()
  const returnedAt = page.clock.now
  assert.deepEqual(r, { quality: { tier: '720p', auto: false }, panelStuck: true })
  assert.ok(returnedAt <= QUALITY_READ_MAX_MS, `${returnedAt}ms`)
  assert.equal(page.state.panelOpen, true, '前置：面板还开着')
  assert.equal(page.styles().length, 1, '样式留着，面板仍是透明的')
  assert.equal(page.state.styleRemovedWhileOpen, false)
  assert.equal(page.doc.activeElement, before)
  assert.equal(page.clock.liveIntervals(), 1, '页内只留一个清理轮询')
  await page.clock.idle()
  assert.equal(page.state.panelOpen, false)
  assert.equal(page.styles().length, 0, '面板关了，样式随之撤掉')
  assert.ok(page.state.styleRemovedAt! >= 7000 && page.state.styleRemovedAt! <= 7000 + QUALITY_WAIT.cleanupPollMs, `${page.state.styleRemovedAt}ms`)
  assert.equal(page.state.styleRemovedWhileOpen, false, '样式没在面板开着时撤')
  assert.equal(page.clock.liveIntervals(), 0, '轮询停了')
  const bad = page.env.log.filter((e) => FORBIDDEN.includes(e.type))
  assert.deepEqual(bad, [])
})

test('面板永远关不掉：样式最多留 cleanupMaxMs，到点无论如何撤掉，轮询自行停止', async () => {
  const page = makeQualityPage({ value: 'Auto', checked: 'Auto(720p)', stickyLeaves: Infinity })
  const r = await rawQualityFactory(page.win, page.doc)()
  const returnedAt = page.clock.now
  assert.deepEqual(r, { quality: { tier: '720p', auto: true }, panelStuck: true })
  assert.equal(page.styles().length, 1)
  await page.clock.idle()
  assert.equal(page.styles().length, 0, '到硬上限撤掉')
  const held = page.state.styleRemovedAt! - returnedAt
  assert.ok(held >= QUALITY_WAIT.cleanupMaxMs && held <= QUALITY_WAIT.cleanupMaxMs + QUALITY_WAIT.cleanupPollMs, `样式留了 ${held}ms`)
  assert.equal(page.clock.liveIntervals(), 0)
})

test('两次读取重叠（第一次卡住后清理轮询还在跑、或两次同时发起）：各撤各的样式，最终都撤掉，不留轮询', async () => {
  // 先后：第一次卡住返回，轮询在跑时第二次开始
  const page = makeQualityPage({ value: '720p', stickyLeaves: Infinity, autoCloseAt: 9000 })
  const read = rawQualityFactory(page.win, page.doc)
  const a = await read()
  assert.deepEqual(a, { quality: { tier: '720p', auto: false }, panelStuck: true })
  const b = await rawQualityFactory(page.win, page.doc)()
  assert.equal(b.panelStuck, true)
  assert.equal(page.styles().length, 2, '两次各留一份')
  assert.equal(page.clock.liveIntervals(), 2)
  await page.clock.idle()
  assert.equal(page.styles().length, 0)
  assert.equal(page.clock.liveIntervals(), 0)
  assert.equal(page.state.styleRemovedWhileOpen, false, '一次读取的轮询撤样式时另一份还在，面板没露出来')

  // 同时：同一个工厂返回的函数并发调两次，状态互不串
  const p2 = makeQualityPage({ value: 'Auto', checked: 'Auto(540p)' })
  const read2 = rawQualityFactory(p2.win, p2.doc)
  const [x, y] = await Promise.all([read2(), read2()])
  assert.deepEqual(x, { quality: { tier: '540p', auto: true }, panelStuck: false })
  assert.deepEqual(y, { quality: { tier: '540p', auto: true }, panelStuck: false })
  await assertNeverExposed(p2)
  assert.equal(p2.clock.liveIntervals(), 0)
})

// ---- 真实截止：计时器迟到时也按真实经过的时间收手 --------------------------------

test('悬停阶段被迟到的计时器拖过了 4s：离开阶段仍有自己的 leaveMs，面板正常收起就不算卡住', async () => {
  // 每个计时器迟到 90 倍：第一次 50ms 轮询要 4.5s 才回来，面板在那时才被看到
  const page = makeQualityPage({ value: '720p', lateness: 90, panelDelay: 1, closeDelay: 1 })
  const r = await rawQualityFactory(page.win, page.doc)()
  assert.deepEqual(r, { quality: { tier: '720p', auto: false }, panelStuck: false })
  assert.equal(page.styles().length, 0, '正常收起，样式立刻撤掉')
  assert.equal(page.state.leaveRounds, 1, '一轮离开就够，不必重试')
  await assertNeverExposed(page)
})

test('QUALITY_READ_HARD_MS：正常上界再加一段 leaveMs 的离开保底，且弹窗 8s 时限之内', () => {
  assert.equal(QUALITY_READ_HARD_MS, QUALITY_READ_MAX_MS + QUALITY_WAIT.leaveMs)
  assert.ok(QUALITY_READ_HARD_MS < 8000)
})

test('计时器全都迟到 5 倍（卡顿页面 / 后台标签页）：读取仍在总截止前后结束，并收尾干净', async () => {
  const slack = QUALITY_WAIT.pollMs * 5
  for (const opts of [
    { noPanel: true },
    { value: 'Auto', checked: 'Auto(720p)', noSubmenu: true },
    { value: '720p' },
    { value: '720p', stickyLeaves: Infinity, autoCloseAt: 8000 },
  ] as QualityPageOpts[]) {
    const page = makeQualityPage({ ...opts, lateness: 5 })
    const r = await rawQualityFactory(page.win, page.doc)()
    assert.ok(page.clock.now <= QUALITY_READ_MAX_MS + slack, `${JSON.stringify(opts)}：读取用了 ${page.clock.now}ms`)
    if (opts.stickyLeaves) {
      assert.equal(r.panelStuck, true)
      assert.equal(page.styles().length, 1, '卡住：样式留着')
    } else {
      assert.equal(r.panelStuck, false, JSON.stringify(opts))
      assert.equal(page.styles().length, 0, '样式撤掉')
    }
    await assertNeverExposed(page)
    assert.equal(page.clock.liveIntervals(), 0)
  }
})


/** 读完（含页面里还挂着的计时器跑完）之后：弹层从来没有在没有样式的情况下露出来过，也没有留下。 */
async function assertNeverExposed(page: QualityPage) {
  await page.clock.idle()
  assert.equal(page.state.visibleWithoutStyle, false, '弹层出现时样式必须在')
  assert.equal(page.state.styleRemovedWhileOpen, false, '样式不能在弹层还开着时撤掉')
  assert.equal(page.body.querySelectorAll('[role="dialog"]').length, 0, '不能留下弹层')
  assert.equal(page.head.children.filter((c) => c.tag === 'style').length, 0, '样式最终要撤掉')
}

test('面板弹出来了但 Quality 行认不出（值 4K、标签 Foo）→ null，样式留到弹层关掉才撤', async () => {
  const page = makeQualityPage({ value: '4K', label: 'Foo' })
  const before = page.doc.activeElement
  assert.equal(await qualityFactory(page.win, page.doc)(), null)
  assert.equal(page.state.panelOpen, false, '返回时弹层已经关了')
  assertClean(page, before)
  await assertNeverExposed(page)
})

test('面板弹得比 panelMs 还晚（1200ms）：样式不提前撤，弹层从没露出来过', async () => {
  const page = makeQualityPage({ value: '360p', panelDelay: 1200 })
  const before = page.doc.activeElement
  assert.equal(await qualityFactory(page.win, page.doc)(), null, '迟到的面板读不到，但不能因此露馅')
  assert.ok(page.env.log.some((e) => e.type === 'mouseleave'))
  assertClean(page, before)
  await assertNeverExposed(page)
})

test('Quality 行值为空：同样等弹层关掉才撤样式', async () => {
  for (const opts of [{ value: ' ', label: 'Quality' }, { value: '', label: '' }]) {
    const page = makeQualityPage(opts)
    assert.equal(await qualityFactory(page.win, page.doc)(), null)
    await assertNeverExposed(page)
  }
})

test('隐藏样式的选择器命中设置面板与子菜单，且与弹层选择器同源', async () => {
  assert.ok(QUALITY_HIDE_CSS.startsWith(QUALITY_POPOVER_SELECTOR + '{'))
  const page = makeQualityPage({ value: 'Auto', checked: 'Auto(720p)' })
  const realAll = page.doc.querySelectorAll
  const matched = new Set<string>()
  page.doc.querySelectorAll = (sel: string) => {
    // 子菜单已经出现的这一刻：两个弹层都在，逐个核对选择器
    if (sel === '[role="menuitemradio"]' && page.radiosBox && page.dialog) {
      for (const [name, d] of [['panel', page.dialog], ['submenu', page.radiosBox]] as const) {
        assert.ok(d.matches(QUALITY_POPOVER_SELECTOR), `${name} 应被隐藏样式命中`)
        matched.add(name)
      }
    }
    return realAll(sel)
  }
  await qualityFactory(page.win, page.doc)()
  assert.deepEqual([...matched].sort(), ['panel', 'submenu'])
})

test('内联档位解析与 parseQualityTier 同一规则（对拍）', async () => {
  const inputs = ['original', 'Original ', '720p', '720P60', '1080p60', '360p', '4k', '1080', 'p60', '720p 60', '0p', '12345p', '99p', '720p6', '720pp', 'highest', 'original1', '']
  for (const raw of inputs) {
    const want = parseQualityTier(raw)
    const { result } = await readQuality({ value: raw })
    assert.deepEqual(result, want ? { tier: want, auto: false } : null, JSON.stringify(raw))
  }
})

test('Automatic / autoplay 不是 Auto：不进子菜单、读不到；Auto 与「自动」照旧', async () => {
  for (const value of ['Automatic', 'autoplay']) {
    const page = makeQualityPage({ value, checked: 'Auto(720p)', label: 'Quality' })
    assert.equal(await qualityFactory(page.win, page.doc)(), null, value)
    assert.equal(page.state.submenuOpen, false)
  }
  assert.deepEqual((await readQuality({ value: 'Auto', checked: 'Auto(720p)' })).result, { tier: '720p', auto: true })
  assert.deepEqual((await readQuality({ value: '自动', checked: '自动(720p)' })).result, { tier: '720p', auto: true })
})

test('勾选项文字优先取 span.flex.justify-between（元素上别的文字不参与解析）', async () => {
  const page = makeQualityPage({ value: 'Auto', checked: 'Auto(720p)' })
  const realAll = page.doc.querySelectorAll
  page.doc.querySelectorAll = (sel: string) => {
    const rs = realAll(sel)
    if (sel === '[role="menuitemradio"]') for (const r of rs) if (r.getAttribute('aria-checked') === 'true') r.text = 'selected '
    return rs
  }
  assert.deepEqual(await qualityFactory(page.win, page.doc)(), { tier: '720p', auto: true })
})

test('aria-haspopup 落在 Quality 行本身（行内没有内层 [aria-haspopup]）：悬停那一行，Auto 子菜单照样解析成 Auto(360p)', async () => {
  const page = makeQualityPage({ value: 'Auto', checked: 'Auto(360p)', rowHasPopup: true })
  const before = page.doc.activeElement
  const result = await qualityFactory(page.win, page.doc)()
  assert.deepEqual(result, { tier: '360p', auto: true })
  assertClean(page, before)
  assert.ok(page.env.log.some((e) => e.target === 'menuitem' && e.type === 'mouseover'), '悬停事件发给了带 aria-haspopup 的行本身')
  await assertNeverExposed(page)
})

// ---- 弹层关闭等待：读取之前就有的无关弹层不计入 ----------------------------------

/** 一个与画质无关、读取前后一直开着的弹层（类名含 tux-popover，会被同一个选择器命中）。 */
function addPersistentPopover(page: QualityPage, withRadio = false): QualityFakeEl {
  const pop = new QualityFakeEl(page.env, 'div', { role: 'dialog', class: 'tux-popover-unrelated' })
  if (withRadio) pop.add(new QualityFakeEl(page.env, 'div', { role: 'menuitemradio', 'aria-checked': 'false' }, 'something else'))
  page.body.add(pop)
  return pop
}

test('读取前就有一个无关的常驻弹层：不必等满 leaveMs，照常返回读到的值', async () => {
  for (const opts of [{ value: '360p' }, { value: 'Auto', checked: 'Auto(720p)' }]) {
    const page = makeQualityPage(opts)
    const pop = addPersistentPopover(page)
    const before = page.doc.activeElement
    const result = await qualityFactory(page.win, page.doc)()
    assert.deepEqual(result, opts.value === '360p' ? { tier: '360p', auto: false } : { tier: '720p', auto: true })
    assert.ok(page.clock.now < QUALITY_WAIT.leaveMs, `读取 ${page.clock.now}ms：不该被常驻弹层拖到 leaveMs`)
    assert.equal(page.state.panelOpen, false, '我们自己打开的面板返回时已经关了')
    assert.equal(pop.parent, page.body, '无关的弹层没被动过（不移除、不改属性）')
    assert.deepEqual(pop.attrs, { role: 'dialog', class: 'tux-popover-unrelated' })
    assert.equal(page.head.children.filter((c) => c.tag === 'style').length, 0, '样式撤掉')
    assert.equal(page.doc.activeElement, before)
  }
})

test('页面上原本就有一个勾选的 menuitemradio（如语言菜单）+ Auto → 仍读到 Auto(360p)，而且很快（不被它误认、不等满关闭）', async () => {
  for (const where of ['popover', 'inline'] as const) {
    const page = makeQualityPage({ value: 'Auto', checked: 'Auto(360p)' })
    const lang = new QualityFakeEl(page.env, 'div', { role: 'menuitemradio', 'aria-checked': 'true' }).add(new QualityFakeEl(page.env, 'span', { class: 'flex justify-between' }, 'English'))
    if (where === 'popover') page.body.add(new QualityFakeEl(page.env, 'div', { role: 'dialog', class: 'tux-popover-lang' }).add(lang))
    else page.body.add(new QualityFakeEl(page.env, 'div', { role: 'menu' }).add(lang))
    const before = page.doc.activeElement
    const r = await rawQualityFactory(page.win, page.doc)()
    assert.deepEqual(r, { quality: { tier: '360p', auto: true }, panelStuck: false }, where)
    assert.ok(page.clock.now < 1000, `${where}：读取 ${page.clock.now}ms，不该被原有勾选项拖慢`)
    assert.equal(page.state.panelOpen, false)
    assert.equal(page.styles().length, 0)
    assert.equal(page.doc.activeElement, before)
  }
})

test('原本就开着的别的弹层里有一行长得像 Quality 的 menuitem（不在 .setting-menu 里）：不认它，读我们打开的面板', async () => {
  const page = makeQualityPage({ value: '360p' })
  const decoy = new QualityFakeEl(page.env, 'div', { role: 'menuitem' }).add(
    new QualityFakeEl(page.env, 'div', { class: 'text-inherit' }, 'Quality'),
    new QualityFakeEl(page.env, 'div', { class: 'text-UIText3' }, '1080p'),
  )
  page.body.children.unshift(new QualityFakeEl(page.env, 'div', { role: 'dialog', class: 'tux-popover-other' }).add(decoy))
  page.body.children[0]!.parent = page.body
  assert.deepEqual(await rawQualityFactory(page.win, page.doc)(), { quality: { tier: '360p', auto: false }, panelStuck: false })
  assert.ok(page.clock.now < QUALITY_WAIT.leaveMs, `${page.clock.now}ms`)
})

test('.setting-menu 里的 Quality 行不在弹层（[role=dialog][class*=tux-popover]）里：不认（隐藏样式藏不住它、关闭等待也不等它）', async () => {
  const page = makeQualityPage({ noPanel: true })
  const row = new QualityFakeEl(page.env, 'div', { role: 'menuitem' }).add(
    new QualityFakeEl(page.env, 'div', { class: 'text-inherit' }, 'Quality'),
    new QualityFakeEl(page.env, 'div', { class: 'text-UIText3' }, '720p'),
  )
  page.body.add(new QualityFakeEl(page.env, 'div', { class: 'setting-menu' }).add(row))
  assert.deepEqual(await rawQualityFactory(page.win, page.doc)(), { quality: null, panelStuck: false })
  assert.equal(page.styles().length, 0)
})

test('常驻弹层里带 menuitemradio 也一样不计入（radios 同样只看新增的）', async () => {
  const page = makeQualityPage({ value: '360p' })
  addPersistentPopover(page, true)
  assert.deepEqual(await qualityFactory(page.win, page.doc)(), { tier: '360p', auto: false })
  assert.ok(page.clock.now < QUALITY_WAIT.leaveMs, `${page.clock.now}ms`)
})

test('常驻弹层读不到画质时也不拖：面板始终不出现 → 只等面板预算与 settle，不再叠加 leaveMs', async () => {
  const page = makeQualityPage({ noPanel: true })
  addPersistentPopover(page)
  assert.equal(await qualityFactory(page.win, page.doc)(), null)
  assert.ok(page.clock.now <= QUALITY_WAIT.panelMs + QUALITY_WAIT.settleMs + QUALITY_WAIT.pollMs * 2, `${page.clock.now}ms`)
})

test('有常驻弹层，但我们打开的面板关不掉 → 等满两轮离开才放弃，按卡住处理（样式留着）', async () => {
  const page = makeQualityPage({ value: '720p', stickyLeaves: Infinity, autoCloseAt: 5000 })
  addPersistentPopover(page)
  assert.deepEqual(await rawQualityFactory(page.win, page.doc)(), { quality: { tier: '720p', auto: false }, panelStuck: true })
  assert.ok(page.clock.now >= QUALITY_WAIT.leaveMs + QUALITY_WAIT.retryLeaveMs, `新开的弹层一直不关，必须等满两轮（实际 ${page.clock.now}ms）`)
  assert.ok(page.clock.now <= QUALITY_READ_MAX_MS)
  assert.equal(page.styles().length, 1)
  await page.clock.idle()
  assert.equal(page.styles().length, 0, '我们的面板关了就撤，常驻弹层不拦着')
})

test('读取期间新冒出来的无关弹层一直不走：等满两轮、按卡住处理（只认读取前就有的）', async () => {
  const page = makeQualityPage({ value: '360p' })
  const real = page.doc.querySelectorAll
  // 面板被我们悬停出来的同时，页面又弹了一个别的、一直不关的弹层
  let added = false
  page.doc.querySelectorAll = (s: string) => {
    if (!added && page.state.panelOpen) {
      added = true
      page.body.add(new QualityFakeEl(page.env, 'div', { role: 'dialog', class: 'tux-popover-late' }))
    }
    return real(s)
  }
  assert.deepEqual(await rawQualityFactory(page.win, page.doc)(), { quality: { tier: '360p', auto: false }, panelStuck: true }, '新冒出来的弹层分不出是不是我们的，按卡住处理')
  assert.ok(added)
  assert.ok(page.clock.now >= QUALITY_WAIT.leaveMs, `${page.clock.now}ms`)
  assert.ok(page.clock.now <= QUALITY_READ_MAX_MS)
  await page.clock.idle()
  assert.equal(page.styles().length, 0, '最迟到硬上限撤掉')
  assert.equal(page.clock.liveIntervals(), 0)
})

test('读取之前面板就已经开着（原本就有）：它正是我们读到的那个，关闭时仍要等它关掉', async () => {
  const page = makeQualityPage({ value: '360p' })
  page.player.dispatchEvent(new FakeEvent('mouseover'))
  await page.clock.idle()
  assert.equal(page.state.panelOpen, true, '前置条件：面板已经开着')
  assert.deepEqual(await qualityFactory(page.win, page.doc)(), { tier: '360p', auto: false })
  assert.equal(page.state.panelOpen, false, '返回时面板已关（不能因为它「原本就有」就不等）')
  assert.equal(page.body.querySelectorAll('[role="dialog"]').length, 0)
  assert.equal(page.head.children.filter((c) => c.tag === 'style').length, 0)
})
