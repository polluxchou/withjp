// src/lib/competitors/shotLibraryStatus.ts
// 截图库：给读屏用的「状态播报」该说什么。纯函数，可单测；文案由视图按 kind 取（zh / en / ja）。
//
// 播报走一个始终挂在页面里的 aria-live 节点、只改它的文字：整块新插入的、已经带着文字的节点读屏往往不念。
// error 不在这里重复：ErrorState 自带 role="alert"。

export type LibraryStatusKind =
  | { kind: 'loading' }
  | { kind: 'refreshing' }
  | { kind: 'loadingMore' }
  | { kind: 'empty' }
  | { kind: 'results'; shots: number; groups: number }
  | { kind: 'none' }

export function describeStatus(s: {
  status: 'loading' | 'ready' | 'error'
  refreshing: boolean
  moreStatus: 'idle' | 'loading' | 'error'
  groupCount: number
  shotCount: number
}): LibraryStatusKind {
  if (s.status === 'error') return { kind: 'none' }
  if (s.status === 'loading') return { kind: 'loading' }
  if (s.groupCount === 0) return s.refreshing ? { kind: 'loading' } : { kind: 'empty' }
  if (s.refreshing) return { kind: 'refreshing' }
  if (s.moreStatus === 'loading') return { kind: 'loadingMore' }
  if (s.moreStatus === 'error') return { kind: 'none' }
  return { kind: 'results', shots: s.shotCount, groups: s.groupCount }
}
