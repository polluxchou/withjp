/**
 * 截图的直播清晰度：采集脚本在截图那一刻从直播页读到的画质档位。
 * 纯函数，采集入库、上传接口与界面共用；非法输入一律回 null，不抛。
 */

/**
 * 已通过 parseQualityTier 校验的档位文字：`original`，或「高度p」「高度p帧率」（如 720p、1080p60）。
 * 档位集合因直播间而异，所以不做封闭枚举，只认格式（与迁移里的 check 约束同一个正则）。
 */
export type QualityTier = string

/** 与 DB check 约束 `^(original|[0-9]{3,4}p([0-9]{2,3})?)$` 一致。 */
const TIER_RE = /^(?:original|(\d{3,4})p(\d{2,3})?)$/

/** 筛选项里常驻的已知档位，自高到低有序；其它读到过的档位按 compareQualityTier 补进去。 */
export const KNOWN_QUALITY_TIERS: readonly QualityTier[] = ['original', '1080p60', '720p60', '720p', '540p', '360p']

/** 认 original 与「高度p[帧率]」格式；大小写与首尾空白规范化，其余（含非字符串、auto、4k）为 null。 */
export function parseQualityTier(raw: unknown): QualityTier | null {
  if (typeof raw !== 'string') return null
  const v = raw.trim().toLowerCase()
  return TIER_RE.test(v) ? v : null
}

/**
 * 档位排序：original 最前；其余按高度降序；同高度时带帧率的排在不带帧率的前面，都带则帧率降序
 * （如 1080p60、720p60、720p）。入参应为已校验档位；不合格式的排最后并按字典序，保证结果确定。
 */
export function compareQualityTier(a: QualityTier, b: QualityTier): number {
  const rank = (t: QualityTier): [number, number, number] => {
    if (t === 'original') return [0, 0, 0]
    const m = TIER_RE.exec(t)
    if (!m || !m[1]) return [2, 0, 0]
    return [1, -Number(m[1]), m[2] ? -Number(m[2]) : 1]
  }
  const ra = rank(a)
  const rb = rank(b)
  for (let i = 0; i < 3; i++) if (ra[i] !== rb[i]) return ra[i] < rb[i] ? -1 : 1
  return a < b ? -1 : a > b ? 1 : 0
}

/** 是否为「自动」档位：认 true/false 与 'true'/'false'/'1'/'0'，其余 null。 */
export function parseQualityAuto(raw: unknown): boolean | null {
  if (typeof raw === 'boolean') return raw
  if (typeof raw !== 'string') return null
  const v = raw.trim().toLowerCase()
  if (v === 'true' || v === '1') return true
  if (v === 'false' || v === '0') return false
  return null
}

/** 一并解析两列；档位读不出时 auto 没有意义，一并置 null。 */
export function parseShotQuality(tier: unknown, auto: unknown): { tier: QualityTier | null; auto: boolean | null } {
  const t = parseQualityTier(tier)
  return t === null ? { tier: null, auto: null } : { tier: t, auto: parseQualityAuto(auto) }
}

/** 清晰度筛选值：已校验的档位文字，或 'unknown'（quality_tier 为空）。 */
export type QualityFilter = QualityTier | 'unknown'

/** 筛选项的排序：档位按 compareQualityTier，未知垫底。 */
export function compareQualityFilter(a: QualityFilter, b: QualityFilter): number {
  if (a === b) return 0
  if (a === 'unknown') return 1
  if (b === 'unknown') return -1
  return compareQualityTier(a, b)
}

/**
 * 筛选条上的清晰度选项：常驻的已知档位 + 未知，再并入已选中、却不在已知列表里的档位
 * （例如分享链接里的 quality=480p），免得它们既看不见也取消不掉、条件悄悄丢失。
 */
export function qualityFilterOptions(selected: readonly QualityFilter[], seen: readonly QualityFilter[] = []): QualityFilter[] {
  const all: QualityFilter[] = [...KNOWN_QUALITY_TIERS, 'unknown']
  // seen：本次会话里选过的非常驻档位。取消选中后它还留在条上，可以再点回来，不会点一下就消失。
  for (const q of [...selected, ...seen]) if (!all.includes(q)) all.push(q)
  return all.sort(compareQualityFilter)
}

/**
 * 把当前已选中的非常驻档位记进 seen（常驻档位与 unknown 本来就在条上，不记）。
 * 没有新增时原样返回传入的 seen（同一个引用），方便 React 的 setState 判定「没变」而不重渲染。不改入参。
 */
export function rememberOffListQualities(seen: readonly QualityFilter[], selected: readonly QualityFilter[]): readonly QualityFilter[] {
  const add = selected.filter((q) => q !== 'unknown' && !KNOWN_QUALITY_TIERS.includes(q) && !seen.includes(q))
  return add.length === 0 ? seen : [...seen, ...add]
}

export type QualityLabelKey = 'qualityOriginal' | 'qualityUnknown'
/** qualityDisplayWithAuto 还会用到的文案键（「自动」）。 */
export type QualityDisplayKey = QualityLabelKey | 'qualityAuto'

/**
 * 需要翻译的档位才有文案键：original 与未知（null）。其它档位（720p、1080p60……）返回 null，
 * 调用方直接显示档位文字，见 qualityDisplay。
 */
export function qualityLabelKey(tier: QualityTier | null | undefined): QualityLabelKey | null {
  // undefined = 迁移前的行没有这个字段，和 null 一样是未知
  if (tier == null) return 'qualityUnknown'
  return tier === 'original' ? 'qualityOriginal' : null
}

/** 档位的显示文字：original / 未知走 i18n（translate），其余原样显示档位。徽章、筛选项、分组标题共用。 */
export function qualityDisplay(tier: QualityTier | null | undefined, translate: (key: QualityLabelKey) => string): string {
  const key = qualityLabelKey(tier)
  return key === null ? (tier as QualityTier) : translate(key)
}

/**
 * 带「自动」标记的显示文字：`quality_auto === true` 且档位读到了时是「720p · 自动」，
 * 其余（false / null / 字段缺失 / 档位未知）与 qualityDisplay 完全一致。
 * 只在灯箱与悬停 / 读屏文字里用；缩略图角标仍只显示档位，不堆字。
 */
export function qualityDisplayWithAuto(
  tier: QualityTier | null | undefined,
  auto: boolean | null | undefined,
  translate: (key: QualityDisplayKey) => string,
): string {
  const base = qualityDisplay(tier, translate)
  return auto === true && tier != null ? `${base} · ${translate('qualityAuto')}` : base
}

/** qualityBadgeText 要翻译的文案键：档位 / 未知 / 自动，加上带占位符的「清晰度：{tier}」。 */
export type QualityBadgeKey = QualityDisplayKey | 'shotLibQualityOf'

/**
 * 清晰度角标的文字。清晰度是每张图自己的属性，所以画面上的文字也带「清晰度」字样（shotLibQualityOf），
 * 不能只写一个「未知」——用户在缩略图和灯箱里看到单独一个「未知」认不出那是清晰度。
 * - full：悬停提示与读屏文字，总带「自动」标记（auto === true 且档位读到了）。
 * - visible：画面上的文字，同样带「清晰度：」前缀；缩略图（showAuto = false）不画「 · 自动」以免堆字，灯箱（showAuto）才画。
 */
export function qualityBadgeText(
  tier: QualityTier | null | undefined,
  auto: boolean | null | undefined,
  showAuto: boolean,
  translate: (key: QualityBadgeKey, values?: { tier: string }) => string,
): { visible: string; full: string } {
  const withAuto = qualityDisplayWithAuto(tier, auto, translate)
  const tierOnly = showAuto ? withAuto : qualityDisplay(tier, translate)
  return {
    visible: translate('shotLibQualityOf', { tier: tierOnly }),
    full: translate('shotLibQualityOf', { tier: withAuto }),
  }
}

/**
 * 一张截图的档位，缺字段一律当未知（null）。迁移还没跑时 `select *` 的行根本没有 quality_tier，
 * 值是 undefined 而不是 null；凡是取档位去分支或喂给文案的地方都走这里，别直接读 shot.quality_tier。
 */
export function shotQualityTier(shot: { quality_tier?: QualityTier | null }): QualityTier | null {
  return typeof shot.quality_tier === 'string' ? shot.quality_tier : null
}

/** 行进入界面的边界处调用：把缺失的 quality_tier / quality_auto 补成 null（不改入参）。 */
export function withShotQuality<T extends { quality_tier?: QualityTier | null; quality_auto?: boolean | null }>(
  row: T,
): T & { quality_tier: QualityTier | null; quality_auto: boolean | null } {
  return { ...row, quality_tier: shotQualityTier(row), quality_auto: row.quality_auto ?? null }
}
