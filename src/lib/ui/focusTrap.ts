// src/lib/ui/focusTrap.ts
// 对话框焦点管理的纯逻辑：Tab 圈定 + 关闭后还焦点。DOM 的读取与监听在 useDialogFocus.ts，
// 这里只放可单测的判据（本仓没有 DOM 测试环境）。逻辑与 components/ui/Modal.tsx 的圈定同一思路，
// 额外处理两点：焦点已经跑到对话框外面（被聚焦的按钮卸载后落到 body）时把它拉回来；
// 对话框里没有任何可聚焦元素时焦点留在对话框自身。

/** 对话框里可 Tab 到的元素。disabled 与 hidden 输入不算；tabindex=-1 的容器自身不在序列里。 */
export const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

/**
 * 按下 Tab / Shift+Tab 时该把焦点送到哪。返回 null 表示放行（浏览器原生移动仍在圈内），
 * 返回元素则调用方 preventDefault 并聚焦它。
 *
 * - focusables：对话框内当前可见、可聚焦的元素，按 DOM 顺序。
 * - activeInside：当前焦点元素是否在对话框内（含对话框自身）。
 * - 焦点正停在对话框自身（打开时的落点，tabIndex=-1）时 Shift+Tab 与「在第一个上」同一种边界，回绕到最后一个；
 *   否则会被浏览器送到对话框之前的页面元素。
 */
export function nextTabTarget<T>(args: {
  focusables: readonly T[]
  active: T | null
  container: T
  activeInside: boolean
  shift: boolean
}): T | null {
  const { focusables, active, container, activeInside, shift } = args
  if (focusables.length === 0) return container
  const first = focusables[0]
  const last = focusables[focusables.length - 1]
  if (!activeInside) return shift ? last : first
  if (shift && (active === first || active === container)) return last
  if (!shift && active === last) return first
  return null
}

/** 可被还焦点的元素形状（真实的 HTMLElement 满足它，测试用替身）。 */
export interface FocusRestorable {
  isConnected: boolean
  focus?: (options?: { preventScroll?: boolean }) => void
}

/**
 * 关闭后把焦点还给打开前的那个元素；它已不在文档里（被重渲染换掉、整行被删）就什么也不做，
 * 不把焦点硬塞给一个脱离文档的节点。返回有没有真的还。
 */
export function restoreFocus(el: FocusRestorable | null | undefined): boolean {
  if (!el || !el.isConnected || typeof el.focus !== 'function') return false
  el.focus({ preventScroll: true })
  return true
}
