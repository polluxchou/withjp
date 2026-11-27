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
import { defaultRangeRedirectTarget, type PageSearchParams } from '@/lib/competitors/shotLibraryUrl'
import { zonedYmd } from '@/lib/time/zonedTime'

export default async function CompetitorShotsPage(props: {
  params: Promise<{ locale: string }>
  searchParams: Promise<PageSearchParams>
}) {
  const params = await props.params
  setRequestLocale(params.locale)

  const user = await authGuard({ allowScope: COMPETITORS_SCOPE })
  if (user instanceof Response) redirect('/login')

  // 「今天」按日区业务日（HOME_ZONE，与 shot_on 同一口径）在服务端取好；
  // 默认的最近 30 天由它往前推；理由同开播时段页：客户端渲染期读时钟会与服务端算出不同日期。
  const today = zonedYmd(Date.now(), HOME_ZONE) as string

  // 网址没带 from / to（含 `from=` 这种显式的「不限」算带了）：服务端直接跳到带默认日期的网址，
  // 其余参数与语言前缀原样保留。不在客户端挂载后改网址——那样要等 useSearchParams 跟上，
  // 与路由补丁同一轮水合时会永远停在加载态。目标里 from / to 俱全，不会循环。
  const target = defaultRangeRedirectTarget(params.locale, await props.searchParams, today)
  if (target) redirect(target)

  const [t, optionsRes] = await Promise.all([getTranslations('competitors'), listCompetitorOptions()])

  return (
    <div className="mx-auto max-w-5xl">
      <Header title={t('title')} subtitle={t('shotLibSubtitle')} tabs={<CompetitorTabs active="shots" />} />
      <div className="mt-6">
        {optionsRes.data ? <ShotLibraryView options={optionsRes.data} /> : <ErrorState />}
      </div>
    </div>
  )
}
