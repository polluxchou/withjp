// 本地暂存区的规则：上限、挤掉谁、何时过期、缩略图下的时间文字。纯函数，node 测试。
// 存取在 stashDb.js（IndexedDB），这里不碰任何浏览器 API。
// 一条暂存记录：{ id, handle, blob, reading: { capturedAt, viewer, viewerSource, coLive, coLiveStatus, quality }, partial }
// quality = { tier: string, auto: boolean | null } | null，截图那一刻从播放器读到的清晰度；读不到（含档位为 null 或不合格式）为 null
import { QUALITY_TIER_RE } from './view.js'

export const STASH_MAX = 9
// 后台只认 24 小时内的截图时刻，超了会悄悄改用服务器时间、归错日期。
// 提前 10 分钟置灰，留给上传耗时和本机时钟偏慢。
export const STALE_AFTER_MS = 24 * 60 * 60 * 1000 - 10 * 60 * 1000

const DAY_MS = 24 * 60 * 60 * 1000

// JS Date 的表示范围是 ±8.64e15 毫秒；超出的有限数 new Date() 得到 Invalid Date，Intl 随即抛 RangeError。
// 截图时刻与缩略图/确认页共用这一个判断：「坏」的含义两边必须一致（坏了 = 当过期 = 显示「—」）
const validMs = (ms) => typeof ms === 'number' && Number.isFinite(ms) && Math.abs(ms) <= 8.64e15

function capturedAtOf(item) {
  const c = item && item.reading ? item.reading.capturedAt : undefined
  return validMs(c) ? c : null
}

// 页内读数 → 暂存记录里的 reading（存进 IndexedDB 的就是它）。
// quality 形状不对、或档位是 null / 不合档位格式的字符串（空串、乱码；没读到档位，光有 auto 标记没有意义）
// 一律当没读到（null）；合格的档位规范成小写、去首尾空白（与弹窗 qualityLine、后台 parseQualityTier 同一个形状）
export function stashReading(reading) {
  const q = reading.quality
  const tier = q && typeof q === 'object' && !Array.isArray(q) && typeof q.tier === 'string' ? q.tier.trim().toLowerCase() : ''
  const quality = QUALITY_TIER_RE.test(tier) ? { tier, auto: typeof q.auto === 'boolean' ? q.auto : null } : null
  return {
    capturedAt: reading.capturedAt,
    viewer: reading.viewer || null,
    viewerSource: reading.viewerSource || null,
    coLive: reading.coLive || null,
    coLiveStatus: reading.coLiveStatus || null,
    quality,
  }
}

// 从旧到新；截图时刻坏了的当作最旧（最先被挤）；同一时刻按 id 定序，结果确定
function byAge(a, b) {
  const ka = capturedAtOf(a) ?? -Infinity
  const kb = capturedAtOf(b) ?? -Infinity
  if (ka !== kb) return ka < kb ? -1 : 1
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

// 写入 incoming 之后超出上限的部分，最旧的在前。incoming 本身永远不挤（哪怕本机时钟被往回拨、它看着最旧）；
// 与 incoming 同 id 的旧记录会被覆盖，不算两张
export function planInsert(items, incoming) {
  const others = items.filter((it) => it.id !== incoming.id).sort(byAge)
  const over = others.length + 1 - STASH_MAX
  return over > 0 ? others.slice(0, over) : []
}

// 截图时刻坏了的一律当过期：传上去后台也只会改用服务器时间，只能删
export function isStale(item, nowMs) {
  const c = capturedAtOf(item)
  return c === null || nowMs - c >= STALE_AFTER_MS
}

// 向后台核对「这张是不是已经传上去了」用的 key：handle@截图毫秒，后台按它找同一张截图并原样回传。
// 毫秒取整与后台入库口径一致；截图时刻坏了的没法核对，给 null
export function shotKey(item) {
  const c = capturedAtOf(item)
  if (c === null || c <= 0 || !item.handle) return null
  return `${item.handle}@${Math.round(c)}`
}

export function stripOrder(items) {
  return [...items].sort(byAge).reverse()
}

function parts(ms, timeZone) {
  const f = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  })
  const o = {}
  for (const p of f.formatToParts(new Date(ms))) o[p.type] = p.value
  return { day: `${o.year}-${o.month}-${o.day}`, md: `${o.month}-${o.day}`, hm: `${o.hour}:${o.minute}` }
}

// 缩略图下的时间：与 nowMs 同一天「14:05」，前一天「昨 09:02」，其它「10-08 09:02」。
// timeZone 缺省为本机时区；时刻坏了给「—」——Intl 遇到无效日期会抛 RangeError，不能让整个弹窗白屏
export function tileTime(capturedAt, nowMs, timeZone) {
  if (!validMs(capturedAt)) return '—'
  const c = parts(capturedAt, timeZone)
  if (c.day === parts(nowMs, timeZone).day) return c.hm
  if (c.day === parts(nowMs - DAY_MS, timeZone).day) return `昨 ${c.hm}`
  return `${c.md} ${c.hm}`
}

// 确认页上的完整时刻「10-10 13:41」
export function stampTime(capturedAt, timeZone) {
  if (!validMs(capturedAt)) return '—'
  const c = parts(capturedAt, timeZone)
  return `${c.md} ${c.hm}`
}

// 满了挤掉旧图时的一行提示；没挤给空串
export function evictionNotice(evicted, nowMs, timeZone) {
  if (!evicted.length) return ''
  const oldest = [...evicted].sort(byAge)[0]
  const when = tileTime(capturedAtOf(oldest), nowMs, timeZone)
  return evicted.length === 1
    ? `最早 1 张未上传的已被挤掉（@${oldest.handle} ${when}）`
    : `最早 ${evicted.length} 张未上传的已被挤掉（最早一张 @${oldest.handle} ${when}）`
}
