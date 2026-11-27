// src/components/competitors/ShotLibraryView.tsx
'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { useLocale, useTranslations } from 'next-intl'
import { ImageOff, Loader2 } from 'lucide-react'
import Button from '@/components/ui/Button'
import EmptyState from '@/components/ui/EmptyState'
import ErrorState from '@/components/ui/ErrorState'
import LoadingState from '@/components/ui/LoadingState'
import { qualityDisplay, qualityDisplayWithAuto, shotQualityTier } from '@/lib/competitors/quality'
import { lightboxDateKey, mergePage, type ShotGroup } from '@/lib/competitors/shotLibraryGroups'
import {
  defaultRangeFilters,
  needsDefaultRange,
  readFilters,
  toQuery,
  type ShotLibraryFilters,
} from '@/lib/competitors/shotLibraryUrl'
import { regionTimeZone } from '@/lib/competitors/liveSessions'
import { normalizeRegion } from '@/lib/competitors/regions'
import { timeZoneForLocale } from '@/lib/time/localeZone'
import { formatDayTimeInZone, zonedHm } from '@/lib/time/zonedTime'
import type { CompetitorOption, ShotSearchPage } from '@/lib/competitors/shotSearchService'
import ShotFilterBar, { competitorName } from './ShotFilterBar'
import ShotLightbox from './ShotLightbox'
import QualityBadge from './QualityBadge'

// 格子是 overflow-hidden 的全出血容器，FOCUS_RING 的 offset 会被裁掉，改用 ring-inset（同 ShotAlbum）。
const CELL_FOCUS_RING = 'focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-ring focus-visible:ring-inset'

/** 改网址但不触发服务端重取；筛选不留历史（同 org/searchParams.ts 的 replace 模式）。 */
function writeFilters(f: ShotLibraryFilters): void {
  const qs = toQuery(f).toString()
  window.history.replaceState(null, '', `${window.location.pathname}${qs ? `?${qs}` : ''}`)
}

async function fetchPage(query: string, cursor: string | null, signal: AbortSignal): Promise<ShotSearchPage> {
  const sp = new URLSearchParams(query)
  if (cursor) sp.set('cursor', cursor)
  const res = await fetch(`/api/competitors/shots/search?${sp.toString()}`, { signal, cache: 'no-store' })
  const body = (await res.json().catch(() => null)) as { data: ShotSearchPage | null; error: unknown } | null
  if (!res.ok || !body?.data) throw new Error(`search failed: ${res.status}`)
  return body.data
}

type Status = 'loading' | 'ready' | 'error'

export default function ShotLibraryView({ options, today }: { options: CompetitorOption[]; today: string }) {
  const t = useTranslations('competitors')
  const tCommon = useTranslations('common')
  const locale = useLocale()
  const params = useSearchParams()

  // 首次进入且网址没带日期：把最近 30 天写进网址，写完再查（不先发一个不限日期的请求）。
  const needsDefault = needsDefaultRange(params)
  const filters = useMemo(() => readFilters(new URLSearchParams(params.toString())), [params])
  const query = useMemo(() => toQuery(filters).toString(), [filters])

  useEffect(() => {
    if (!needsDefault) return
    writeFilters(defaultRangeFilters(filters, today))
  }, [needsDefault, filters, today])

  const [groups, setGroups] = useState<ShotGroup[]>([])
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  // 'loading' 只表示「还没有任何结果可看」（首次进入 / 出错后重试）；已经有一屏结果时换筛选走 refreshing。
  const [status, setStatus] = useState<Status>('loading')
  // 换筛选 / 重试的新首页在途：上一批结果留在屏上（变暗、禁点），新页到了才整体替换，不先清成空白。
  const [refreshing, setRefreshing] = useState(true)
  const [moreStatus, setMoreStatus] = useState<'idle' | 'loading' | 'error'>('idle')
  const [reloadToken, setReloadToken] = useState(0)
  const [open, setOpen] = useState<{ groupKey: string; shotId: string } | null>(null)

  // 当前这组筛选的请求控制器：换筛选时整组作废，在途的首页与翻页请求一起取消。
  const ctrlRef = useRef<AbortController | null>(null)
  // 正在翻页的那组控制器；只认同一组，防止旧筛选的收尾把新筛选的「翻页中」标记清掉。
  const loadingMoreRef = useRef<AbortController | null>(null)
  // 当前 nextCursor 是哪条查询（query 串）的首页给出的。
  const cursorQueryRef = useRef<string | null>(null)

  useEffect(() => {
    if (needsDefault) return
    const ctrl = new AbortController()
    ctrlRef.current = ctrl
    // 不清 groups：上一批结果继续显示到新页到达。旧游标属于旧查询，必须作废，否则会拿旧游标去翻新筛选。
    setNextCursor(null)
    setStatus((s) => (s === 'ready' ? s : 'loading'))
    setRefreshing(true)
    setMoreStatus('idle')
    setOpen(null)
    // 过期响应：换筛选时清理函数会 abort 上一组的控制器，较慢的旧响应回来时 aborted 为真、直接丢弃，
    // 不会覆盖较新查询的结果（fetch 被 abort 后本身也会 reject，走下面 catch 里同一道判断）。
    fetchPage(query, null, ctrl.signal)
      .then((page) => {
        if (ctrl.signal.aborted) return
        setGroups(mergePage([], page))
        cursorQueryRef.current = query
        setNextCursor(page.nextCursor)
        setStatus('ready')
        setRefreshing(false)
      })
      .catch(() => {
        if (ctrl.signal.aborted) return
        setGroups([])
        setStatus('error')
        setRefreshing(false)
      })
    return () => ctrl.abort()
  }, [query, reloadToken, needsDefault])

  const loadMore = useCallback(() => {
    const ctrl = ctrlRef.current
    if (!ctrl || ctrl.signal.aborted || !nextCursor || loadingMoreRef.current === ctrl) return
    // 游标只对产生它的那条查询有效：换筛选后新首页到达之前，不拿旧游标去翻新查询。
    if (cursorQueryRef.current !== query) return
    loadingMoreRef.current = ctrl
    setMoreStatus('loading')
    fetchPage(query, nextCursor, ctrl.signal)
      .then((page) => {
        if (ctrl.signal.aborted) return
        setGroups((prev) => mergePage(prev, page))
        setNextCursor(page.nextCursor)
        setMoreStatus('idle')
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setMoreStatus('error')
      })
      .finally(() => {
        if (loadingMoreRef.current === ctrl) loadingMoreRef.current = null
      })
  }, [query, nextCursor])

  // 触底加载：哨兵进入视口（提前 600px）就取下一页。失败后不自动重试，等用户点重试。
  const sentinelRef = useRef<HTMLDivElement>(null)
  const canAutoLoad = status === 'ready' && !refreshing && moreStatus === 'idle' && nextCursor !== null
  useEffect(() => {
    const el = sentinelRef.current
    if (!el || !canAutoLoad || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) loadMore()
    }, { rootMargin: '600px 0px' })
    io.observe(el)
    return () => io.disconnect()
  }, [canAutoLoad, loadMore])

  const optionById = useMemo(() => new Map(options.map((o) => [o.id, o])), [options])
  const fallbackZone = timeZoneForLocale(locale)
  const zoneOf = (c: CompetitorOption | undefined) => regionTimeZone(c?.region, fallbackZone)
  const nf = useMemo(() => new Intl.NumberFormat(locale), [locale])

  const openGroup = open ? groups.find((g) => g.key === open.groupKey) : undefined
  const openCompetitor = openGroup ? optionById.get(openGroup.competitorId) : undefined

  const groupTitle = (g: ShotGroup) => {
    const c = optionById.get(g.competitorId)
    const parts: string[] = []
    if (g.startedAt) {
      const time = formatDayTimeInZone(g.startedAt, zoneOf(c))
      const code = normalizeRegion(c?.region)
      if (time) {
        parts.push(code
          ? t('shotLibStartedAt', { time, zone: t(`zoneName.${code}`) })
          : t('shotLibStartedAtLocal', { time }))
      }
    } else {
      parts.push(t('shotLibUnassigned'))
      const day = g.shots[0]?.shot_on
      parts.push(day ?? t('undated'))
    }
    const info = g.info
    if (info?.startedAt && info.endedAt && !info.approxEnd) {
      const mins = Math.round((Date.parse(info.endedAt) - Date.parse(info.startedAt)) / 60_000)
      if (Number.isFinite(mins) && mins > 0) {
        const h = Math.floor(mins / 60)
        const m = mins % 60
        parts.push(t('shotLibDuration', { value: h > 0 ? t('liveDurationHm', { h, m }) : t('liveDurationM', { m }) }))
      }
    }
    if (info?.likes != null) parts.push(t('shotLibLikes', { count: nf.format(info.likes) }))
    const tiers = g.tiers.map((x) => qualityDisplay(x, t))
    if (g.hasUnknown) tiers.push(t('qualityUnknown'))
    if (tiers.length > 0) parts.push(t('shotLibQualityOf', { tier: tiers.join(' · ') }))
    parts.push(t('shotLibShotCount', { count: g.shots.length }))
    return parts
  }

  return (
    <div className="min-w-0 space-y-4">
      <ShotFilterBar options={options} value={filters} onChange={writeFilters} />

      {/* 没有任何结果可看（首次进入 / 出错重试 / 上一批是空的）才用整块加载态；有结果时换筛选保留旧结果。 */}
      {(status === 'loading' || (status === 'ready' && groups.length === 0 && refreshing)) && <LoadingState />}
      {status === 'error' && (
        <ErrorState title={t('shotLibLoadFailed')} onRetry={() => setReloadToken((n) => n + 1)} />
      )}
      {status === 'ready' && groups.length === 0 && !refreshing && (
        <EmptyState icon={<ImageOff strokeWidth={1.5} />} title={t('shotLibEmpty')} hint={t('shotLibEmptyHint')} />
      )}

      {status === 'ready' && groups.length > 0 && refreshing && (
        <p role="status" className="flex items-center gap-1.5 text-xs text-ink-500">
          <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />
          {t('shotLibRefreshing')}
        </p>
      )}

      {status === 'ready' && groups.length > 0 && (
        <div
          aria-busy={refreshing}
          // 新结果在途：旧结果变暗并整块不可点 / 不可聚焦（inert），免得点开一张马上要被换掉的图。
          inert={refreshing}
          className={`min-w-0 space-y-5 transition-opacity ${refreshing ? 'opacity-50' : ''}`}
        >
          {groups.map((g) => {
            const c = optionById.get(g.competitorId)
            const name = c ? competitorName(c) : g.competitorId.slice(0, 8)
            const headingId = `shot-group-${g.key.replace(/[^A-Za-z0-9_-]/g, '_')}`
            return (
              <section key={g.key} aria-labelledby={headingId} className="min-w-0">
                <div className="mb-2 min-w-0">
                  <h2 id={headingId} className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-sm font-semibold text-ink-900">
                    <span className="truncate">{name}</span>
                    {c && <span className="text-xs font-normal text-ink-400">@{c.handle}</span>}
                  </h2>
                  <p className="mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs tabular-nums text-ink-500">
                    {groupTitle(g).map((p, i) => <span key={i}>{p}</span>)}
                  </p>
                </div>
                <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-6">
                  {g.shots.map((s) => {
                    const time = (s.captured_at && zonedHm(s.captured_at, zoneOf(c))) || s.shot_on || ''
                    const tier = shotQualityTier(s)
                    return (
                      <li key={s.id} className="relative aspect-[9/16] min-w-0 overflow-hidden rounded-field bg-line-soft">
                        <button
                          type="button"
                          aria-label={t('shotLibOpenShot', { name, time, tier: qualityDisplayWithAuto(tier, s.quality_auto, t) })}
                          onClick={() => setOpen({ groupKey: g.key, shotId: s.id })}
                          className={`block h-full w-full ${CELL_FOCUS_RING}`}
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element -- 同 ShotAlbum：外部存储的截图直出，不过图片优化 */}
                          <img src={s.image_url} alt="" className="h-full w-full object-cover" loading="lazy" />
                        </button>
                        {/* 清晰度已写进按钮的名称（含「自动」），角标只给眼睛看，读屏不再重复念一遍。 */}
                        <span aria-hidden="true" className="pointer-events-none absolute right-1 top-1">
                          <QualityBadge tier={tier} auto={s.quality_auto} />
                        </span>
                      </li>
                    )
                  })}
                </ul>
              </section>
            )
          })}

          <div ref={sentinelRef} aria-hidden="true" />
          {refreshing ? null : moreStatus === 'error' ? (
            <ErrorState title={t('shotLibLoadFailed')} onRetry={loadMore} />
          ) : nextCursor !== null ? (
            <div className="flex justify-center">
              <Button variant="secondary" size="sm" loading={moreStatus === 'loading'} onClick={loadMore}>
                {moreStatus === 'loading' ? tCommon('loading') : t('shotLibLoadMore')}
              </Button>
            </div>
          ) : (
            <p className="py-2 text-center text-xs text-ink-400">{t('shotLibEnd')}</p>
          )}
        </div>
      )}

      {open && openGroup && (
        <ShotLightbox
          // 换一组就重新挂载，选中项不带着上一组的值过来（同 ShotAlbum）。
          key={openGroup.key}
          // 一组 = 同一主播的同一场：灯箱的下载文件名与开播时区只认一个账号，所以按组传而不是整页平铺。
          shots={openGroup.shots}
          initialId={open.shotId}
          handle={openCompetitor?.handle ?? ''}
          region={openCompetitor?.region ?? null}
          dateKey={lightboxDateKey(openGroup.shots, open.shotId)}
          canEdit={false}
          onClose={() => setOpen(null)}
          onChanged={() => setReloadToken((n) => n + 1)}
        />
      )}
    </div>
  )
}
