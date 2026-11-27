// 给一个 Promise 加上时限。纯函数，node 测试。
// 页内读取（含读清晰度）自己有总截止（约 4s），但 executeScript 本身被卡住（页面无响应、标签页被冻结）时
// 弹窗不能一直停在「读取中…」：到点按读取失败处理，与 executeScript 抛错同一条路。

// 页内读取的上限：页内总截止约 4s，这里留足余量
export const READ_TIMEOUT_MS = 8000

// 在 ms 之内结束就原样给出结果（成功或失败）；到点还没结束就以 Error('timeout') 失败。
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
    id = setT(() => reject(new Error('timeout')), ms)
  })
  return Promise.race([Promise.resolve(promise), timer]).finally(() => clearT(id))
}
