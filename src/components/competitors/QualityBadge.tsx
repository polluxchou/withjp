// src/components/competitors/QualityBadge.tsx
'use client'

import { useTranslations } from 'next-intl'
import { qualityDisplay, type QualityTier } from '@/lib/competitors/quality'

/**
 * 截图的直播清晰度标签，叠在深色底（缩略图角上、灯箱渐变层）上用。
 * 读不到（null / 字段缺失）显示「未知」，不隐藏——只认采集时从播放器菜单读到的档位，不做任何推断。
 */
export default function QualityBadge({ tier }: { tier: QualityTier | null | undefined }) {
  const t = useTranslations('competitors')
  const label = qualityDisplay(tier, t)
  return (
    <span
      title={t('shotLibQualityOf', { tier: label })}
      className="inline-flex items-center whitespace-nowrap rounded bg-black/60 px-1 py-0.5 text-[10px] leading-none text-white"
    >
      <span className="sr-only">{t('shotLibQualityOf', { tier: label })}</span>
      <span aria-hidden="true">{label}</span>
    </span>
  )
}
