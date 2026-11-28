// src/components/competitors/QualityBadge.tsx
'use client'

import { useTranslations } from 'next-intl'
import { qualityDisplay, qualityDisplayWithAuto, type QualityTier } from '@/lib/competitors/quality'

/**
 * 截图的直播清晰度标签，叠在深色底（缩略图角上、灯箱渐变层）上用。
 * 读不到（null / 字段缺失）显示「未知」，不隐藏——只认采集时从播放器菜单读到的档位，不做任何推断。
 *
 * 「自动」标记（quality_auto === true）：悬停提示与读屏文字总带上；画面上的角标文字默认只写档位，
 * 免得缩略图角上堆字，灯箱里传 showAuto 才把「 · 自动」画出来。
 */
export default function QualityBadge({
  tier,
  auto,
  showAuto = false,
}: {
  tier: QualityTier | null | undefined
  auto?: boolean | null
  showAuto?: boolean
}) {
  const t = useTranslations('competitors')
  const full = qualityDisplayWithAuto(tier, auto, t)
  const visible = showAuto ? full : qualityDisplay(tier, t)
  return (
    <span
      title={t('shotLibQualityOf', { tier: full })}
      className="inline-flex items-center whitespace-nowrap rounded bg-black/60 px-1 py-0.5 text-[10px] leading-none text-white"
    >
      <span className="sr-only">{t('shotLibQualityOf', { tier: full })}</span>
      <span aria-hidden="true">{visible}</span>
    </span>
  )
}
