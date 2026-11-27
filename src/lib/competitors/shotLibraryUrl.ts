// src/lib/competitors/shotLibraryUrl.ts
// 截图库：网址 ⇄ 筛选条件。纯函数、不读时钟（「今天」由调用方传入）、不依赖 next/*，可单测。
//
// 参数名与检索接口一致（competitor / children / from / to / quality）。游标不属于筛选条件，
// 不会出现在网址里：readFilters 忽略 cursor，toQuery 从不写它（翻页时由请求方另行追加）。
import { compareQualityFilter, parseQualityTier, type QualityFilter } from './quality.ts'
import { isUuid, MAX_COMPETITOR_PARAMS, MAX_QUALITY_VALUES } from './shotSearchQuery.ts'
import { isValidShotDate, shiftDate } from './shotGrid.ts'

/** 截图库的筛选条件。from / to 为空串表示不限（URL 里写成 `from=`，刷新也保持「不限」）。 */
export interface ShotLibraryFilters {
  competitorIds: string[]
  includeChildren: boolean
  from: string
  to: string
  qualities: QualityFilter[]
}

/** 默认日期范围：含今天在内的最近 30 天。 */
export const DEFAULT_RANGE_DAYS = 30

/**
 * URL → 筛选条件。手改出来的非法值就地丢掉，不把一个必然 400 的请求发出去。
 * 数量也按接口上限截断（competitor 50、quality 20，取前面的有效值）：恶意 / 过长的网址不会换来一个
 * 重试也过不去的 400。
 */
export function readFilters(params: URLSearchParams): ShotLibraryFilters {
  const competitorIds: string[] = []
  for (const raw of params.getAll('competitor')) {
    if (competitorIds.length >= MAX_COMPETITOR_PARAMS) break
    const id = raw.toLowerCase()
    if (isUuid(id) && !competitorIds.includes(id)) competitorIds.push(id)
  }
  const children = params.get('children')
  const date = (key: string) => {
    const v = params.get(key) ?? ''
    return v !== '' && isValidShotDate(v) ? v : ''
  }
  const qualities: QualityFilter[] = []
  for (const raw of params.getAll('quality')) {
    if (qualities.length >= MAX_QUALITY_VALUES) break
    const v: QualityFilter | null = raw.trim().toLowerCase() === 'unknown' ? 'unknown' : parseQualityTier(raw)
    if (v !== null && !qualities.includes(v)) qualities.push(v)
  }
  return {
    competitorIds,
    includeChildren: children !== '0' && children !== 'false',
    from: date('from'),
    to: date('to'),
    qualities,
  }
}

/**
 * 筛选条件 → 查询串（不含游标）。同时用于写回网址与请求接口，两处写法一致。
 * from / to 总是写出来（空串 = 不限），这样「清除日期」之后刷新也不会被补回默认的 30 天。
 */
export function toQuery(f: ShotLibraryFilters): URLSearchParams {
  const sp = new URLSearchParams()
  for (const id of f.competitorIds) sp.append('competitor', id)
  if (!f.includeChildren) sp.set('children', '0')
  // 起止颠倒时按区间理解，交换后再发，免得接口回 400。
  const [from, to] = f.from && f.to && f.from > f.to ? [f.to, f.from] : [f.from, f.to]
  sp.set('from', from)
  sp.set('to', to)
  for (const q of [...f.qualities].sort(compareQualityFilter)) sp.append('quality', q)
  return sp
}

/** 网址里 from / to 都没出现（含 `from=` 这种显式的「不限」都算出现）时，首次进入要补默认日期。 */
export function needsDefaultRange(params: URLSearchParams): boolean {
  return !params.has('from') && !params.has('to')
}

/** 把默认日期范围（含 today 在内的最近 DEFAULT_RANGE_DAYS 天）套到筛选条件上，其它条件不动。 */
export function defaultRangeFilters(f: ShotLibraryFilters, today: string): ShotLibraryFilters {
  return { ...f, from: shiftDate(today, -(DEFAULT_RANGE_DAYS - 1)), to: today }
}

/** searchParams（Next 页面 props 的形状：值可能是字符串、数组或缺省）。 */
export type PageSearchParams = Record<string, string | string[] | undefined>

/**
 * 首次进入的默认日期范围由服务端页面跳转补上（不再由客户端挂载后改网址再等 useSearchParams 跟上）：
 * 网址里 from / to 都没出现时返回要跳去的路径（带语言前缀、其余参数原样保留、末尾追加 from / to），
 * 否则返回 null。目标里 from / to 都有，所以再进一次页面必然是 null，不会循环。
 * 默认范围与客户端同一个函数（defaultRangeFilters），「今天」由调用方按日区业务日传入。
 */
export function defaultRangeRedirectTarget(locale: string, searchParams: PageSearchParams, today: string): string | null {
  const sp = new URLSearchParams()
  for (const [key, value] of Object.entries(searchParams)) {
    if (Array.isArray(value)) for (const v of value) sp.append(key, v)
    else if (value !== undefined) sp.append(key, value)
  }
  if (!needsDefaultRange(sp)) return null
  const range = defaultRangeFilters(readFilters(sp), today)
  sp.set('from', range.from)
  sp.set('to', range.to)
  return `/${encodeURIComponent(locale)}/competitors/shots?${sp.toString()}`
}
