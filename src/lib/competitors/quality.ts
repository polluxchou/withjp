/**
 * 截图的直播清晰度：采集脚本在截图那一刻从直播页读到的画质档位。
 * 纯函数，采集入库、上传接口与界面共用；非法输入一律回 null，不抛。
 */

export const QUALITY_TIERS = ['original', '720p', '540p', '360p'] as const

export type QualityTier = (typeof QUALITY_TIERS)[number]

/** 只认四档；大小写与首尾空白规范化，其余（含非字符串）为 null。 */
export function parseQualityTier(raw: unknown): QualityTier | null {
  if (typeof raw !== 'string') return null
  const v = raw.trim().toLowerCase()
  return (QUALITY_TIERS as readonly string[]).includes(v) ? (v as QualityTier) : null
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

export type QualityLabelKey = 'qualityOriginal' | 'quality720' | 'quality540' | 'quality360' | 'qualityUnknown'

/** 档位对应的 i18n 文案键；未知（null）走 qualityUnknown。 */
export function qualityLabelKey(tier: QualityTier | null): QualityLabelKey {
  switch (tier) {
    case 'original':
      return 'qualityOriginal'
    case '720p':
      return 'quality720'
    case '540p':
      return 'quality540'
    case '360p':
      return 'quality360'
    default:
      return 'qualityUnknown'
  }
}
