// src/components/competitors/QualityBadge.tsx
'use client'

import { useTranslations } from 'next-intl'
import { qualityBadgeText, type QualityTier } from '@/lib/competitors/quality'

/**
 * 截图的直播清晰度标签，叠在深色底（缩略图角上、灯箱渐变层）上用。
 * 清晰度是每张图自己的属性：画面上的文字总带「清晰度：」前缀（见 qualityBadgeText），不能只写一个「未知」。
 * 读不到（null / 字段缺失）显示「清晰度：未知」，不隐藏——只认采集时从播放器菜单读到的档位，不做任何推断。
 *
 * 「自动」标记（quality_auto === true）：悬停提示与读屏文字总带上；缩略图角标的画面文字默认只写
 * 「清晰度：档位」，免得缩略图角上堆字，灯箱里传 showAuto 才把「 · 自动」画出来。
 * 缩略图只有约 100–150px 宽：角标 max-w-full + truncate，窄到放不下时截断而不是撑破卡片（悬停仍能看全）。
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
  const { visible, full } = qualityBadgeText(tier, auto, showAuto, t)
  return (
    <span
      title={full}
      className={
        showAuto
          // 灯箱：渐变层上与「在线 54」等并排，字号放到 12px、底色加深，一眼认出是清晰度
          ? 'inline-flex max-w-full items-center rounded bg-black/70 px-1.5 py-1 text-xs font-medium leading-none text-white ring-1 ring-white/25'
          : 'inline-flex max-w-full items-center rounded bg-black/60 px-1 py-0.5 text-[10px] leading-none text-white'
      }
    >
      <span className="sr-only">{full}</span>
      <span aria-hidden="true" className="truncate whitespace-nowrap">{visible}</span>
    </span>
  )
}
