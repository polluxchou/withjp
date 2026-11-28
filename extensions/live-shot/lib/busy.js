// 弹窗里两件会动页面的事互斥：截图（页内读取 0.5–5.5s 会悬停展开设置面板，之后 captureVisibleTab）
// 与读开播记录（会让页面点开主播头像弹窗）。同时跑的话，头像弹窗可能进到截图里，
// 或让读取看见别的弹层（误报面板卡住）。纯逻辑，node 测试；popup.js 只负责把它接到按钮上。

export const CAPTURE = 'capture'
export const HISTORY = 'history'

export function createBusyGate() {
  let active = null
  return {
    // 抢占：已有任何一件在跑（含同一件重入）就返回 false，什么都不改
    enter(kind) {
      if (active !== null) return false
      active = kind
      return true
    },
    // 只有当前持有者能放；别的 kind 来放是无操作，免得误放掉另一件事的占用
    leave(kind) {
      if (active === kind) active = null
    },
    busy() {
      return active !== null
    },
    // 当前是谁占着：null / 'capture' / 'history'
    holder() {
      return active
    },
  }
}
