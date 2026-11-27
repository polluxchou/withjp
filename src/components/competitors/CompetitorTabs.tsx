// src/components/competitors/CompetitorTabs.tsx
'use client'

import { useTranslations } from 'next-intl'
import Tabs from '@/components/ui/Tabs'
// next-intl 的 useRouter 会自动带上 locale 前缀（同 tasks/page.tsx）。
import { useRouter } from '@/i18n/navigation'

export type CompetitorTab = 'accounts' | 'companies' | 'live' | 'shots'

const HREF: Record<CompetitorTab, string> = {
  accounts: '/competitors',
  companies: '/competitors/companies',
  live: '/competitors/live',
  shots: '/competitors/shots',
}

/**
 * 竞品监测的四个视图：团播账号（原看板）/ 竞品公司 / 开播时段（跨账号对比开播日子与时段）/
 * 截图库（按场次浏览全部截图）。四者是独立路由，tab 只负责跳转。
 */
export default function CompetitorTabs({ active }: { active: CompetitorTab }) {
  const t = useTranslations('competitors')
  const router = useRouter()
  return (
    <Tabs
      label={t('tabsLabel')}
      value={active}
      items={[
        { value: 'accounts', label: t('tabAccounts') },
        { value: 'companies', label: t('tabCompanies') },
        { value: 'live', label: t('tabLive') },
        { value: 'shots', label: t('tabShots') },
      ]}
      onChange={(v) => {
        if (v !== active) router.push(HREF[v as CompetitorTab])
      }}
    />
  )
}
