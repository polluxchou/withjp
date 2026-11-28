// src/lib/ui/useDialogFocus.ts
'use client'

import { useEffect, type RefObject } from 'react'
import { FOCUSABLE_SELECTOR, nextTabTarget, restoreFocus } from './focusTrap'

/**
 * 对话框的焦点管理：挂载时记下 document.activeElement 并把焦点移进 ref 指向的容器
 * （容器需要 tabIndex={-1}，才可被程序聚焦又不出现在 Tab 序列里）；Tab / Shift+Tab 只在容器内循环；
 * 卸载时（Esc、遮罩点击、父组件关闭都走这一条）把焦点还给打开前的元素。
 *
 * Tab 监听挂在 document 而不是容器上：容器里被聚焦的按钮卸载后焦点会落到 body，
 * 事件不再经过容器，挂在容器上就漏了这种情况（判据见 focusTrap.ts 的 nextTabTarget）。
 * 当前不可见的元素（display:none，如窄屏收起的邻图按钮）没有布局盒，不算可聚焦。
 */
export function useDialogFocus(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    ref.current?.focus({ preventScroll: true })

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return
      const container = ref.current
      if (!container) return
      const focusables = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))
        .filter((el) => el.getClientRects().length > 0)
      const active = document.activeElement as HTMLElement | null
      const target = nextTabTarget<HTMLElement>({
        focusables,
        active,
        container,
        activeInside: active != null && container.contains(active),
        shift: e.shiftKey,
      })
      if (target) {
        e.preventDefault()
        target.focus({ preventScroll: true })
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      restoreFocus(previous)
    }
  }, [ref])
}
