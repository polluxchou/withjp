// 画质读取测试用的假直播间：只造 QUALITY_FACTORY_SRC 会碰到的那部分 DOM，
// 形状照 docs/superpowers/specs/2026-11-26-quality-recon.md 的真实页面片段。
// 不是测试文件（不含 test()），liveProbe.test.ts 与 pageReader.test.ts 共用。
import { QUALITY_HIDE_CSS } from './liveProbe.ts'

export type EventInit = { bubbles?: boolean; cancelable?: boolean; composed?: boolean; view?: unknown }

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

/** 一个带父子关系的最小元素：只实现读取函数用到的 querySelector(All) / closest / getAttribute / dispatchEvent。 */
export class FakeEl {
  tag: string
  attrs: Record<string, string>
  text: string
  children: FakeEl[] = []
  parent: FakeEl | null = null
  handlers: Record<string, ((ev: FakeEvent) => void)[]> = {}
  textContentOverride: string | null = null
  private env: { log: LogEntry[]; active: FakeEl | null }

  constructor(env: { log: LogEntry[]; active: FakeEl | null }, tag: string, attrs: Record<string, string> = {}, text = '') {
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

/** 虚拟时钟：setTimeout 不真等，按到期时间顺序在 setImmediate 里依次触发；now 就是「读取花了多久」。 */
export function makeClock() {
  const timers: { at: number; seq: number; fn: () => void }[] = []
  let seq = 0
  let pumping = false
  let idleWaiters: (() => void)[] = []
  const clock = {
    now: 0,
    setTimeout(fn: () => void, ms: number): number {
      timers.push({ at: clock.now + ms, seq: seq++, fn })
      if (!pumping) {
        pumping = true
        setImmediate(pump)
      }
      return seq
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
}

const RADIOS = ['Auto', 'Original', '1080p60', '720p60', '720p', '540p', '360p']
const HOVER_IN = ['mouseover', 'mouseenter', 'pointerover', 'pointerenter']
const HOVER_OUT = ['mouseout', 'mouseleave', 'pointerout', 'pointerleave']

export function makeQualityPage(opts: QualityPageOpts = {}) {
  const env: { log: LogEntry[]; active: FakeEl | null } = { log: [], active: null }
  const clock = makeClock()
  const el = (tag: string, attrs: Record<string, string> = {}, text = '') => new FakeEl(env, tag, attrs, text)
  const body = el('body')
  const head = el('head')
  const html = el('html').add(head, body)
  env.active = body

  const state = { panelOpen: false, submenuOpen: false, hoverCount: 0, visibleWithoutStyle: false, styleRemovedWhileOpen: false }
  const hideStyleOn = () => head.children.some((c) => c.tag === 'style' && c.textContent === QUALITY_HIDE_CSS)

  // 样式在弹层还开着时被撤掉 = 弹层会可见地露出来
  head.removeChild = (k: FakeEl) => {
    if (k.tag === 'style' && (state.panelOpen || state.submenuOpen)) state.styleRemovedWhileOpen = true
    k.remove()
  }

  const gear = el('div', { 'data-e2e': 'control-setting' })
  const player = el('div', { 'data-e2e': 'player-settings', role: 'button' }).add(gear)
  const video = el('div', { 'data-e2e': 'video-host' }).add(player)
  if (!opts.noGear) body.add(video)

  const value = opts.value ?? '360p'
  let dialog: FakeEl | null = null
  let radiosBox: FakeEl | null = null
  let inner: FakeEl | null = null

  function buildPanel(): FakeEl {
    const orient = el('div', { role: 'menuitem' }, 'Orientation')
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
  player.on(HOVER_OUT, () => {
    clock.setTimeout(() => {
      dialog?.remove()
      radiosBox?.remove()
      dialog = null
      radiosBox = null
      state.panelOpen = false
      state.submenuOpen = false
    }, opts.closeDelay ?? 300)
  })

  const doc = {
    head,
    documentElement: html,
    get activeElement() { return env.active },
    createElement: (tag: string) => el(tag),
    querySelector: (s: string) => body.querySelector(s),
    querySelectorAll: (s: string) => body.querySelectorAll(s),
  }
  const win = {
    PointerEvent: FakeEvent,
    MouseEvent: FakeEvent,
    setTimeout: (fn: () => void, ms: number) => clock.setTimeout(fn, ms),
  }
  return { doc, win, env, clock, state, body, head, gear, player, get dialog() { return dialog }, get radiosBox() { return radiosBox } }
}

export type QualityPage = ReturnType<typeof makeQualityPage>
