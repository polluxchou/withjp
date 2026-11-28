// 画质读取测试用的假直播间：只造 QUALITY_FACTORY_SRC 会碰到的那部分 DOM，
// 形状照 docs/superpowers/specs/2026-11-26-quality-recon.md 的真实页面片段。
// 不是测试文件（不含 test()），liveProbe.test.ts 与 pageReader.test.ts 共用。
import { QUALITY_HIDE_CSS } from './liveProbe.ts'

export type EventInit = { bubbles?: boolean; cancelable?: boolean; composed?: boolean; view?: unknown; pointerType?: string; button?: number; clientX?: number; clientY?: number }

export class FakeEvent {
  type: string
  init: EventInit
  target: FakeEl | null = null
  constructor(type: string, init: EventInit = {}) {
    this.type = type
    this.init = init
  }
}

export type LogEntry = { type: string; target: string; init: EventInit }
/** cspBlocksStyle：页面 CSP 拦了内联样式，<style> 插进去了但 sheet 是 null */
export type FakeEnv = { log: LogEntry[]; active: FakeEl | null; cspBlocksStyle?: boolean }

/** 一个带父子关系的最小元素：只实现读取函数用到的 querySelector(All) / closest / getAttribute / dispatchEvent。 */
export class FakeEl {
  tag: string
  attrs: Record<string, string>
  text: string
  children: FakeEl[] = []
  parent: FakeEl | null = null
  handlers: Record<string, ((ev: FakeEvent) => void)[]> = {}
  textContentOverride: string | null = null
  /** 设了就有 getBoundingClientRect（事件坐标取它的中心） */
  rect: { left: number; top: number; width: number; height: number } | null = null
  private env: FakeEnv

  constructor(env: FakeEnv, tag: string, attrs: Record<string, string> = {}, text = '') {
    this.env = env
    this.tag = tag
    this.attrs = attrs
    this.text = text
  }

  get textContent(): string {
    if (this.textContentOverride !== null) return this.textContentOverride
    return this.text + this.children.map((c) => c.textContent).join('')
  }
  set textContent(v: string) {
    this.textContentOverride = v
  }

  get label(): string {
    const id = this.attrs['data-e2e'] ?? this.attrs.role ?? this.tag
    return id
  }

  add(...kids: FakeEl[]): FakeEl {
    for (const k of kids) {
      k.parent = this
      this.children.push(k)
    }
    return this
  }
  appendChild(k: FakeEl): FakeEl {
    return this.add(k)
  }
  remove(): void {
    if (!this.parent) return
    this.parent.children = this.parent.children.filter((c) => c !== this)
    this.parent = null
  }
  get parentNode(): FakeEl | null {
    return this.parent
  }
  /** <style> 挂进文档后才有 sheet；CSP 拦了内联样式时一直是 null */
  get sheet(): object | null {
    if (this.tag !== 'style' || this.env.cspBlocksStyle) return null
    let n: FakeEl | null = this
    while (n.parent) n = n.parent
    return n.tag === 'html' ? {} : null
  }
  contains(k: FakeEl | null): boolean {
    for (let n = k; n; n = n.parent) if (n === this) return true
    return false
  }
  get getBoundingClientRect(): (() => { left: number; top: number; width: number; height: number; x: number; y: number }) | undefined {
    const r = this.rect
    return r ? () => ({ ...r, x: r.left, y: r.top }) : undefined
  }
  removeChild(k: FakeEl): void {
    k.remove()
  }

  getAttribute(n: string): string | null {
    return n in this.attrs ? this.attrs[n]! : null
  }

  /** 支持的选择器：由 [attr] / [attr="v"] / [attr*="v"] / .class 拼成的复合选择器，不含组合符。 */
  matches(sel: string): boolean {
    const re = /\[([\w-]+)(?:(\*?)="([^"]*)")?\]|\.([\w-]+)/g
    let m: RegExpExecArray | null
    let consumed = 0
    const tagM = /^[a-z][a-z0-9]*/.exec(sel)
    if (tagM) {
      if (this.tag !== tagM[0]) return false
      consumed += tagM[0].length
      re.lastIndex = tagM[0].length
    }
    while ((m = re.exec(sel))) {
      consumed += m[0].length
      if (m[4]) {
        if (!(this.attrs.class ?? '').split(/\s+/).includes(m[4])) return false
      } else {
        const v = this.attrs[m[1]!]
        if (v === undefined) return false
        if (m[3] !== undefined && (m[2] ? !v.includes(m[3]) : v !== m[3])) return false
      }
    }
    if (consumed !== sel.length) throw new Error(`假 DOM 不支持的选择器：${sel}`)
    return true
  }
  querySelectorAll(sel: string): FakeEl[] {
    const out: FakeEl[] = []
    const walk = (n: FakeEl) => {
      for (const c of n.children) {
        if (c.matches(sel)) out.push(c)
        walk(c)
      }
    }
    walk(this)
    return out
  }
  querySelector(sel: string): FakeEl | null {
    return this.querySelectorAll(sel)[0] ?? null
  }
  closest(sel: string): FakeEl | null {
    for (let n: FakeEl | null = this; n; n = n.parent) if (n.matches(sel)) return n
    return null
  }

  on(types: string[], fn: (ev: FakeEvent) => void): void {
    for (const t of types) (this.handlers[t] ??= []).push(fn)
  }
  dispatchEvent(ev: FakeEvent): boolean {
    this.env.log.push({ type: ev.type, target: this.label, init: ev.init })
    ev.target = this
    for (let n: FakeEl | null = this; n; n = ev.init.bubbles ? n.parent : null) {
      for (const h of n.handlers[ev.type] ?? []) h(ev)
    }
    return true
  }
  focus(): void {
    this.env.log.push({ type: 'focus', target: this.label, init: {} })
    this.env.active = this
  }
}

/**
 * 虚拟时钟：setTimeout 不真等，按到期时间顺序在 setImmediate 里依次触发；now 就是「读取花了多久」。
 * lateness > 1：每个计时器都比要求的晚这么多倍才触发（卡顿的页面、被节流的后台标签页）。
 */
export function makeClock(lateness = 1) {
  const timers: { at: number; seq: number; fn: () => void }[] = []
  let seq = 0
  let pumping = false
  let idleWaiters: (() => void)[] = []
  const clock = {
    now: 0,
    setTimeout(fn: () => void, ms: number): number {
      const id = seq++
      timers.push({ at: clock.now + Math.max(0, ms) * lateness, seq: id, fn })
      if (!pumping) {
        pumping = true
        setImmediate(pump)
      }
      return id
    },
    clearTimeout(id: number): void {
      const k = timers.findIndex((t) => t.seq === id)
      if (k >= 0) timers.splice(k, 1)
    },
    /** 页面上挂着的周期计时器（只增不减的编号 → 是否还在跑） */
    intervals: new Map<number, boolean>(),
    setInterval(fn: () => void, ms: number): number {
      const id = seq++
      clock.intervals.set(id, true)
      const again = () => {
        if (!clock.intervals.get(id)) return
        fn()
        if (clock.intervals.get(id)) clock.setTimeout(again, ms)
      }
      clock.setTimeout(again, ms)
      return id
    },
    clearInterval(id: number): void {
      if (clock.intervals.has(id)) clock.intervals.set(id, false)
    },
    /** 还在跑的周期计时器个数 */
    liveIntervals(): number {
      return [...clock.intervals.values()].filter(Boolean).length
    },
    /** 等所有挂着的计时器（包括页面模拟里还没触发的）都跑完。 */
    idle(): Promise<void> {
      return pumping || timers.length ? new Promise((r) => idleWaiters.push(r)) : Promise.resolve()
    },
  }
  function pump() {
    timers.sort((a, b) => a.at - b.at || a.seq - b.seq)
    const t = timers.shift()
    if (!t) {
      pumping = false
      const ws = idleWaiters
      idleWaiters = []
      for (const w of ws) w()
      return
    }
    clock.now = Math.max(clock.now, t.at)
    t.fn()
    setImmediate(pump)
  }
  return clock
}

export type QualityPageOpts = {
  /** 第一层 Quality 行右侧的值，如 '360p'、'Auto'、'Original' */
  value?: string
  /** 子菜单里被勾选那一项的文字，如 'Auto(720p)'；缺省为 value */
  checked?: string
  /** 行标签（界面语言） */
  label?: string
  /** Orientation 行（在 Quality 行之前）右侧的值，如 'Auto'；缺省没有值节点（真实页面里这一行也可能带值） */
  orientationValue?: string
  noGear?: boolean
  /** 悬停了也不出面板 */
  noPanel?: boolean
  /** 悬停 Quality 行内层元素了也不出子菜单 */
  noSubmenu?: boolean
  /** aria-haspopup 直接落在 Quality 的 menuitem 行上（而不是内层元素） */
  rowHasPopup?: boolean
  panelDelay?: number
  submenuDelay?: number
  closeDelay?: number
  /** 前这么多轮离开事件面板不理（每轮以发给 player-settings 的 mouseleave 计）；Infinity = 离开事件永远关不掉它 */
  stickyLeaves?: number
  /** 面板到这个虚拟时刻自己关掉（与离开事件无关） */
  autoCloseAt?: number
  /** 计时器迟到倍数，见 makeClock */
  lateness?: number
  /** 页面 CSP 拦了内联样式 */
  cspBlocksStyle?: boolean
  /** 在主播放器之前（DOM 顺序）再放一个齿轮（PK / 连麦布局），它悬停了也不出面板 */
  secondGear?: boolean
}

const RADIOS = ['Auto', 'Original', '1080p60', '720p60', '720p', '540p', '360p']
const HOVER_IN = ['mouseover', 'mouseenter', 'pointerover', 'pointerenter']
const HOVER_OUT = ['mouseout', 'mouseleave', 'pointerout', 'pointerleave']

export function makeQualityPage(opts: QualityPageOpts = {}) {
  const env: FakeEnv = { log: [], active: null, cspBlocksStyle: !!opts.cspBlocksStyle }
  const clock = makeClock(opts.lateness ?? 1)
  const el = (tag: string, attrs: Record<string, string> = {}, text = '') => new FakeEl(env, tag, attrs, text)
  const body = el('body')
  const head = el('head')
  const html = el('html').add(head, body)
  env.active = body

  const state = { panelOpen: false, submenuOpen: false, hoverCount: 0, leaveRounds: 0, visibleWithoutStyle: false, styleRemovedWhileOpen: false, styleRemovedAt: null as number | null }
  const hideStyleOn = () => head.children.some((c) => c.tag === 'style' && c.textContent === QUALITY_HIDE_CSS && !!c.sheet)

  // 弹层还开着时最后一份隐藏样式被撤掉 = 弹层会可见地露出来（还剩另一份时不算）
  head.removeChild = (k: FakeEl) => {
    k.remove()
    if (k.tag === 'style') state.styleRemovedAt = clock.now
    if (k.tag === 'style' && (state.panelOpen || state.submenuOpen) && !hideStyleOn()) state.styleRemovedWhileOpen = true
  }

  const gear = el('div', { 'data-e2e': 'control-setting' })
  gear.rect = { left: 860, top: 820, width: 24, height: 24 }
  const player = el('div', { 'data-e2e': 'player-settings', role: 'button' }).add(gear)
  const videoEl = el('video')
  const video = el('div', { 'data-e2e': 'video-host' }).add(videoEl, player)
  // PK / 连麦布局：DOM 顺序在前的另一块播放器区域也有一个齿轮，悬停它不出我们要的面板
  const otherGear = el('div', { 'data-e2e': 'control-setting', id: 'other' })
  const otherPlayer = el('div', { 'data-e2e': 'player-settings', role: 'button', id: 'other' }).add(otherGear)
  if (opts.secondGear) body.add(el('div', { 'data-e2e': 'co-host' }).add(otherPlayer))
  if (!opts.noGear) body.add(video)

  const value = opts.value ?? '360p'
  let dialog: FakeEl | null = null
  let radiosBox: FakeEl | null = null
  let inner: FakeEl | null = null

  function buildPanel(): FakeEl {
    const orient = el('div', { role: 'menuitem' }, 'Orientation')
    // 与 Quality 行同一形状：行右侧 .text-UIText3 里放当前值
    if (opts.orientationValue !== undefined) orient.add(el('div', { class: 'box-border flex items-center text-UIText3' }).add(el('div', { class: 'mr-4 text-inherit flex items-center' }, opts.orientationValue)))
    // Quality 行：menuitem 本身不带 aria-haspopup，内层 div 才带（给整行分发悬停没用）
    const labelAndValue = [
      el('div', { class: 'box-border flex items-center' }).add(el('div', { class: 'text-inherit' }, opts.label ?? 'Quality')),
      el('div', { class: 'box-border flex items-center text-UIText3' }).add(el('div', { class: 'mr-4 text-inherit flex items-center' }, value)),
    ]
    // rowHasPopup：aria-haspopup 落在 menuitem 行本身（没有内层元素），读取函数要走 row.matches 那一支
    inner = opts.rowHasPopup
      ? el('div', { role: 'menuitem', 'aria-haspopup': 'dialog', 'aria-expanded': 'false' }).add(...labelAndValue)
      : el('div', { 'aria-haspopup': 'dialog', 'aria-expanded': 'false' }).add(...labelAndValue)
    inner.on(HOVER_IN, () => {
      if (opts.noSubmenu || state.submenuOpen || !state.panelOpen) return
      clock.setTimeout(() => {
        if (!state.panelOpen || state.submenuOpen) return
        const checked = opts.checked ?? value
        const auto = /^(auto|自动|自動|オート)/i.test(checked)
        radiosBox = el('div', { role: 'dialog', class: 'tux-popover-sub' })
        for (const r of RADIOS) {
          // 选 Auto 时被勾选的是第一项、文字是 Auto(360p)；手选时勾选项文字就是档位本身
          const isChecked = auto ? r === 'Auto' : r.toLowerCase() === checked.toLowerCase()
          const text = isChecked && auto ? checked : r
          radiosBox.add(el('div', { role: 'menuitemradio', 'aria-checked': isChecked ? 'true' : 'false' }).add(el('span', { class: 'flex justify-between' }, text)))
        }
        if (!hideStyleOn()) state.visibleWithoutStyle = true
        body.add(radiosBox)
        state.submenuOpen = true
        inner!.attrs['aria-expanded'] = 'true'
      }, opts.submenuDelay ?? 110)
    })
    const quality = opts.rowHasPopup ? inner : el('div', { role: 'menuitem' }).add(inner)
    const pip = el('div', { role: 'menuitem' }, 'Picture-in-picture')
    return el('div', { role: 'dialog', class: 'tux-popover-abc' }).add(el('div', { class: 'setting-menu' }).add(orient, quality, pip))
  }

  player.on(HOVER_IN, () => {
    state.hoverCount++
    if (opts.noPanel || state.panelOpen) return
    clock.setTimeout(() => {
      if (state.panelOpen || opts.noPanel) return
      dialog = buildPanel()
      if (!hideStyleOn()) state.visibleWithoutStyle = true
      body.add(dialog)
      state.panelOpen = true
    }, opts.panelDelay ?? 230)
  })
  function closePanel() {
    dialog?.remove()
    radiosBox?.remove()
    dialog = null
    radiosBox = null
    state.panelOpen = false
    state.submenuOpen = false
  }
  player.on(HOVER_OUT, (ev) => {
    if (ev.type === 'mouseleave' && ev.target === player) state.leaveRounds++
    if (state.leaveRounds <= (opts.stickyLeaves ?? 0)) return
    clock.setTimeout(closePanel, opts.closeDelay ?? 300)
  })
  if (opts.autoCloseAt !== undefined) clock.setTimeout(closePanel, opts.autoCloseAt / (opts.lateness ?? 1))

  const doc = {
    head,
    body,
    documentElement: html,
    get activeElement() { return env.active },
    createElement: (tag: string) => el(tag),
    querySelector: (s: string) => body.querySelector(s),
    querySelectorAll: (s: string) => body.querySelectorAll(s),
  }
  const win = {
    PointerEvent: FakeEvent,
    MouseEvent: FakeEvent,
    performance: { now: () => clock.now },
    setTimeout: (fn: () => void, ms: number) => clock.setTimeout(fn, ms),
    setInterval: (fn: () => void, ms: number) => clock.setInterval(fn, ms),
    clearInterval: (id: number) => clock.clearInterval(id),
  }
  const styles = () => head.children.filter((c) => c.tag === 'style')
  return { doc, win, env, clock, state, body, head, gear, player, otherGear, videoEl, styles, get dialog() { return dialog }, get radiosBox() { return radiosBox } }
}

export type QualityPage = ReturnType<typeof makeQualityPage>
