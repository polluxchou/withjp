export const dynamic = 'force-dynamic'

import { redirect } from 'next/navigation'
import { getTranslations, setRequestLocale } from 'next-intl/server'
import Header from '@/components/layout/Header'
import CompetitorTabs from '@/components/competitors/CompetitorTabs'
import ShotLibraryView from '@/components/competitors/ShotLibraryView'
import ErrorState from '@/components/ui/ErrorState'
import { authGuard } from '@/lib/auth/guard'
import { COMPETITORS_SCOPE } from '@/lib/auth/access-scope'
import { HOME_ZONE } from '@/lib/competitors/liveBoard'
import { listCompetitorOptions } from '@/lib/competitors/shotSearchService'
import { zonedYmd } from '@/lib/time/zonedTime'

export default async function CompetitorShotsPage(props: { params: Promise<{ locale: string }> }) {
  const params = await props.params
  setRequestLocale(params.locale)

  const user = await authGuard({ allowScope: COMPETITORS_SCOPE })
  if (user instanceof Response) redirect('/login')

  const [t, optionsRes] = await Promise.all([getTranslations('competitors'), listCompetitorOptions()])

  // 「今天」按日区业务日（HOME_ZONE，与 shot_on 同一口径）在服务端取好传下去，
  // 默认的最近 30 天由它往前推；理由同开播时段页：客户端渲染期读时钟会与服务端算出不同日期。
  const today = zonedYmd(Date.now(), HOME_ZONE) as string

  return (
    <div className="mx-auto max-w-5xl">
      <Header title={t('title')} subtitle={t('shotLibSubtitle')} tabs={<CompetitorTabs active="shots" />} />
      <div className="mt-6">
        {optionsRes.data ? <ShotLibraryView options={optionsRes.data} today={today} /> : <ErrorState />}
      </div>
    </div>
  )
}
