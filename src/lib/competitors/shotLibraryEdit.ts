// src/lib/competitors/shotLibraryEdit.ts
// 截图库：筛选条件的「编辑」——日期输入草稿的提交判定、起止颠倒时的交换、以及基于地址栏此刻查询串的合并写法。
// 纯函数、不碰 window / next/*，可单测。
import { readFilters, toQuery, type ShotLibraryFilters } from './shotLibraryUrl.ts'
import { isValidShotDate } from './shotGrid.ts'

export type DateDraftResult = { commit: true; value: string } | { commit: false }

/**
 * 日期输入框的草稿何时可以写进网址：空串（清掉 = 不限）或合法日期（含 1900–2999 的年份范围）。
 * Chrome 里在已有日期的框里敲年份，第一位数字就会让 value 变成 0002-11-26 这种形状；这类中间态不提交，
 * 否则 readFilters 会把它丢成空串、输入框被清空，还白发一个请求。
 */
export function resolveDateDraft(draft: string): DateDraftResult {
  if (draft === '') return { commit: true, value: '' }
  return isValidShotDate(draft) ? { commit: true, value: draft } : { commit: false }
}

/** 设置起 / 止其中一端；两端都有且颠倒时交换，让输入框与请求里看到的是同一对值。 */
export function withDate(f: ShotLibraryFilters, key: 'from' | 'to', value: string): ShotLibraryFilters {
  const next = { ...f, [key]: value }
  if (next.from && next.to && next.from > next.to) return { ...next, from: next.to, to: next.from }
  return next
}

/**
 * 在「地址栏此刻的查询串」上应用一次编辑，返回新的查询串（不含 `?`）。
 * 不能拿渲染时的筛选值当底子：replaceState 是同步的，useSearchParams 要等下一次渲染才跟上，
 * 快速连点两下（两个清晰度芯片、芯片 + 账号）时第二下若还基于旧值，会把第一下的改动覆盖掉。
 */
export function applyFilterEdit(currentSearch: string, edit: (f: ShotLibraryFilters) => ShotLibraryFilters): string {
  return toQuery(edit(readFilters(new URLSearchParams(currentSearch)))).toString()
}
