// 给一个 Promise 加上时限。纯函数，node 测试。
// 页内读取（含读清晰度）自己有总截止（约 5.5s），但 executeScript 本身被卡住（页面无响应、标签页被冻结）时
// 弹窗不能一直停在「读取中…」：到点以 ReadTimeoutError 失败，弹窗据此显示「读取超时，请重试」。

// 页内读取的上限：页内总截止约 5.5s，这里留足余量
export const READ_TIMEOUT_MS = 8000

// 读开播记录：页内读取要点头像、等弹窗出现（几秒内），留足余量；上传导入的请求可能慢一些。
// 到点放弃 = 弹窗的 finally 能放掉截图/读记录互斥闸门，不会一直卡在「正在读开播记录」
export const HISTORY_READ_TIMEOUT_MS = 10_000
export const HISTORY_UPLOAD_TIMEOUT_MS = 30_000

// 到点抛的专用错误：与 executeScript 自己抛的错分得开（不靠消息文字判断）
export class ReadTimeoutError extends Error {
  constructor() {
    super('timeout')
    this.name = 'ReadTimeoutError'
  }
}

/** @param {unknown} e */
export function isReadTimeout(e) {
  return e instanceof ReadTimeoutError
}

// 在 ms 之内结束就原样给出结果（成功或失败）；到点还没结束就以 ReadTimeoutError 失败。
// 计时器在结束时清掉，不留尾巴。setT / clearT 只给测试替换用
/**
 * @template T
 * @param {Promise<T> | T} promise
 * @param {number} ms
 * @param {(fn: () => void, ms: number) => any} [setT]
 * @param {(id: any) => void} [clearT]
 * @returns {Promise<T>}
 */
export function withTimeout(promise, ms, setT = setTimeout, clearT = clearTimeout) {
  let id
  const timer = new Promise((_, reject) => {
    id = setT(() => reject(new ReadTimeoutError()), ms)
  })
  return Promise.race([Promise.resolve(promise), timer]).finally(() => clearT(id))
}
