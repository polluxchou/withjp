// src/lib/competitors/shotLibraryUrl.ts
// 截图库：网址 ⇄ 筛选条件。纯函数、不读时钟（「今天」由调用方传入）、不依赖 next/*，可单测。
//
// 参数名与检索接口一致（competitor / children / from / to / quality）。游标不属于筛选条件，
// 不会出现在网址里：readFilters 忽略 cursor，toQuery 从不写它（翻页时由请求方另行追加）。
import { compareQualityFilter, parseQualityTier, type QualityFilter } from './quality.ts'
import { isUuid } from './shotSearchQuery.ts'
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
 */
export function readFilters(params: URLSearchParams): ShotLibraryFilters {
  const competitorIds: string[] = []
  for (const raw of params.getAll('competitor')) {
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
