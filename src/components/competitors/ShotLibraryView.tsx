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
import { firstNewShotId, lightboxDateKey, mergePage, shotsForLightbox, type ShotGroup } from '@/lib/competitors/shotLibraryGroups'
import { applyFilterEdit } from '@/lib/competitors/shotLibraryEdit'
import { describeStatus } from '@/lib/competitors/shotLibraryStatus'
import { readFilters, toQuery, type ShotLibraryFilters } from '@/lib/competitors/shotLibraryUrl'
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

/**
 * 改网址但不触发服务端重取；筛选不留历史（同 org/searchParams.ts 的 replace 模式）。
 * 底子取地址栏此刻的值（同 CompetitorLiveView.setQuery），不取渲染时的筛选：replaceState 同步生效，
 * useSearchParams 要等下一次渲染才跟上，连点两下时第二下得在第一下的结果上再改。
 */
function editFilters(edit: (f: ShotLibraryFilters) => ShotLibraryFilters): void {
  const qs = applyFilterEdit(window.location.search, edit)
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

export default function ShotLibraryView({ options }: { options: CompetitorOption[] }) {
  const t = useTranslations('competitors')
  const tCommon = useTranslations('common')
  const locale = useLocale()
  const params = useSearchParams()

  // 默认的最近 30 天由服务端页面跳转补进网址（见 page.tsx），这里只读网址，不再挂载后改网址再等它同步。
  const filters = useMemo(() => readFilters(new URLSearchParams(params.toString())), [params])
  const query = useMemo(() => toQuery(filters).toString(), [filters])

  const [groups, setGroups] = useState<ShotGroup[]>([])
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  // 'loading' 只表示「还没有任何结果可看」（首次进入 / 出错后重试）；已经有一屏结果时换筛选走 refreshing。
  const [status, setStatus] = useState<Status>('loading')
  // 换筛选 / 重试的新首页在途：上一批结果留在屏上（变暗、禁点），新页到了才整体替换，不先清成空白。
  const [refreshing, setRefreshing] = useState(true)
  const [moreStatus, setMoreStatus] = useState<'idle' | 'loading' | 'error'>('idle')
  const [reloadToken, setReloadToken] = useState(0)
  const [open, setOpen] = useState<{ groupKey: string; shotId: string } | null>(null)

  // 读屏状态播报：始终挂着的 aria-live 节点，只改文字（新插入就带字的节点读屏往往不念）。
  // 同时是焦点的落脚点：点重试 / 加载更多会让按钮卸载或禁用，焦点会掉回 body；见 focusStatus 与翻页后的 effect。
  const statusRef = useRef<HTMLParagraphElement>(null)
  const focusStatus = () => statusRef.current?.focus({ preventScroll: true })
  // 用户点「加载更多 / 重试」时记下翻页前已有的截图 id；翻页完成后把焦点送到第一张新加载的缩略图。
  const focusAfterLoadRef = useRef<Set<string> | null>(null)
  const listRef = useRef<HTMLDivElement>(null)

  // 当前这组筛选的请求控制器：换筛选时整组作废，在途的首页与翻页请求一起取消。
  const ctrlRef = useRef<AbortController | null>(null)
  // 正在翻页的那组控制器；只认同一组，防止旧筛选的收尾把新筛选的「翻页中」标记清掉。
  const loadingMoreRef = useRef<AbortController | null>(null)
  // 当前 nextCursor 是哪条查询（query 串）的首页给出的。
  const cursorQueryRef = useRef<string | null>(null)

  useEffect(() => {
    const ctrl = new AbortController()
    ctrlRef.current = ctrl
    // 不清 groups：上一批结果继续显示到新页到达。旧游标属于旧查询，必须作废，否则会拿旧游标去翻新筛选。
    setNextCursor(null)
    setStatus((s) => (s === 'ready' ? s : 'loading'))
    setRefreshing(true)
    setMoreStatus('idle')
    focusAfterLoadRef.current = null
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
  }, [query, reloadToken])

  // fromUser：来自「加载更多 / 重试」点击（触底自动加载不抢焦点）。
  const loadMore = useCallback((fromUser = false) => {
    const ctrl = ctrlRef.current
    if (!ctrl || ctrl.signal.aborted || !nextCursor || loadingMoreRef.current === ctrl) return
    // 游标只对产生它的那条查询有效：换筛选后新首页到达之前，不拿旧游标去翻新查询。
    if (cursorQueryRef.current !== query) return
    if (fromUser) {
      // 被点的按钮（或重试所在的错误块）马上就会禁用 / 卸载：焦点先落到常驻的状态节点上（读出「正在加载」），
      // 新一页到达后再由下面的 effect 挪到第一张新缩略图。
      focusAfterLoadRef.current = new Set(groups.flatMap((g) => g.shots.map((s) => s.id)))
      focusStatus()
    }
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
  }, [query, nextCursor, groups])

  // 触底加载：哨兵进入视口（提前 600px）就取下一页。失败后不自动重试，等用户点重试。
  const sentinelRef = useRef<HTMLDivElement>(null)
  const canAutoLoad = status === 'ready' && !refreshing && moreStatus === 'idle' && nextCursor !== null
  useEffect(() => {
    const el = sentinelRef.current
    if (!el || !canAutoLoad || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) loadMore(false)
    }, { rootMargin: '600px 0px' })
    io.observe(el)
    return () => io.disconnect()
  }, [canAutoLoad, loadMore])

  // 翻页结束（成功 / 失败）后落焦点，只在用户点击触发的那一次生效：
  // 成功 → 第一张新加载的缩略图（没有新图就留在状态节点）；失败 → 焦点留在状态节点，错误块（role=alert）自己会播报，
  // 重试按钮仍在后面一个 Tab 的位置。换筛选时在上面的 effect 里清掉，不会带到下一组结果上。
  useEffect(() => {
    const prevIds = focusAfterLoadRef.current
    if (!prevIds || moreStatus === 'loading') return
    focusAfterLoadRef.current = null
    if (moreStatus === 'error') return
    const id = firstNewShotId(groups, prevIds)
    const thumb = id ? listRef.current?.querySelector<HTMLElement>(`[data-shot-id="${id}"]`) : null
    if (thumb) thumb.focus()
    else focusStatus()
  }, [groups, moreStatus])

  const optionById = useMemo(() => new Map(options.map((o) => [o.id, o])), [options])
  const fallbackZone = timeZoneForLocale(locale)
  const zoneOf = (c: CompetitorOption | undefined) => regionTimeZone(c?.region, fallbackZone)

  const openGroup = open ? groups.find((g) => g.key === open.groupKey) : undefined
  const openCompetitor = openGroup ? optionById.get(openGroup.competitorId) : undefined
  // 灯箱要时间正序（最早在前、末张是封面），分组里的 shots 是接口顺序（最新在前，缩略图网格照此显示）。
  // 必须 useMemo：灯箱的预加载 effect 依赖 shots 的引用，每次渲染换新数组会让它反复重跑。
  const lightboxShots = useMemo(() => (openGroup ? shotsForLightbox(openGroup.shots) : []), [openGroup])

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
    if (info?.likes != null) parts.push(t('shotLibLikes', { count: info.likes }))
    const tiers = g.tiers.map((x) => qualityDisplay(x, t))
    if (g.hasUnknown) tiers.push(t('qualityUnknown'))
    if (tiers.length > 0) parts.push(t('shotLibQualityOf', { tier: tiers.join(' · ') }))
    parts.push(t('shotLibShotCount', { count: g.shots.length }))
    return parts
  }

  const shotCount = groups.reduce((n, g) => n + g.shots.length, 0)
  const live = describeStatus({ status, refreshing, moreStatus, groupCount: groups.length, shotCount })
  const statusText =
    live.kind === 'loading' ? t('shotLibStatusLoading')
    : live.kind === 'refreshing' ? t('shotLibRefreshing')
    : live.kind === 'loadingMore' ? t('shotLibStatusLoadingMore')
    : live.kind === 'empty' ? t('shotLibEmpty')
    : live.kind === 'results' ? t('shotLibStatusResults', { shots: live.shots, groups: live.groups })
    : ''

  return (
    <div className="min-w-0 space-y-4">
      <ShotFilterBar options={options} value={filters} onChange={editFilters} />

      {/* 常驻的读屏播报区（视觉隐藏）：加载 / 空 / 结果数 / 翻页的变化都只改这里的文字；出错由下面 ErrorState 的 role=alert 播报。 */}
      <p ref={statusRef} role="status" aria-live="polite" aria-atomic="true" tabIndex={-1} className="sr-only focus:outline-none">
        {statusText}
      </p>

      {/* 没有任何结果可看（首次进入 / 出错重试 / 上一批是空的）才用整块加载态；有结果时换筛选保留旧结果。
          骨架自带的 role=status 是新插入的节点、播报不可靠，且状态已由上面的常驻节点负责，这里对读屏隐藏免得重复。 */}
      {(status === 'loading' || (status === 'ready' && groups.length === 0 && refreshing)) && (
        <div aria-hidden="true"><LoadingState /></div>
      )}
      {status === 'error' && (
        <ErrorState
          title={t('shotLibLoadFailed')}
          onRetry={() => {
            // 重试按钮点完就随错误块卸载：焦点先落到常驻的状态节点（读出「正在加载」），不掉回 body。
            focusStatus()
            setReloadToken((n) => n + 1)
          }}
        />
      )}
      {status === 'ready' && groups.length === 0 && !refreshing && (
        <EmptyState icon={<ImageOff strokeWidth={1.5} />} title={t('shotLibEmpty')} hint={t('shotLibEmptyHint')} />
      )}

      {status === 'ready' && groups.length > 0 && refreshing && (
        <p className="flex items-center gap-1.5 text-xs text-ink-500">
          <Loader2 aria-hidden="true" className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />
          {t('shotLibRefreshing')}
        </p>
      )}

      {status === 'ready' && groups.length > 0 && (
        <div
          ref={listRef}
          aria-busy={refreshing}
          // 新结果在途：旧结果变暗并整块不可点 / 不可聚焦（inert），免得点开一张马上要被换掉的图。
          inert={refreshing}
          className={`min-w-0 space-y-5 transition-opacity ${refreshing ? 'opacity-50' : ''}`}
        >
          {groups.map((g) => {
            const c = optionById.get(g.competitorId)
            const name = c ? competitorName(c) : g.competitorId.slice(0, 8)
            // 不用 <section aria-labelledby>：几十个只以账号名命名的同名地标对读屏没有区分度，
            // 用普通 div + 标题就够（标题可跳转，场次的开播时间等紧随其后的信息行里读得到）。
            return (
              <div key={g.key} className="min-w-0">
                <div className="mb-2 min-w-0">
                  <h2 className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-sm font-semibold text-ink-900">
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
                          data-shot-id={s.id}
                          onClick={() => setOpen({ groupKey: g.key, shotId: s.id })}
                          className={`block h-full w-full ${CELL_FOCUS_RING}`}
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element -- 同 ShotAlbum：外部存储的截图直出，不过图片优化 */}
                          <img src={s.image_url} alt="" className="h-full w-full object-cover" loading="lazy" />
                        </button>
                        {/* 清晰度已写进按钮的名称（含「自动」），角标只给眼睛看，读屏不再重复念一遍。
                            角标带「清晰度：」字样（每张图自己的属性），窄缩略图上限宽截断，不溢出格子。 */}
                        <span aria-hidden="true" className="pointer-events-none absolute right-1 top-1 flex max-w-[calc(100%-0.5rem)]">
                          <QualityBadge tier={tier} auto={s.quality_auto} />
                        </span>
                      </li>
                    )
                  })}
                </ul>
              </div>
            )
          })}

          <div ref={sentinelRef} aria-hidden="true" />
          {refreshing ? null : moreStatus === 'error' ? (
            <ErrorState title={t('shotLibLoadFailed')} onRetry={() => loadMore(true)} />
          ) : nextCursor !== null ? (
            <div className="flex justify-center">
              <Button variant="secondary" size="sm" loading={moreStatus === 'loading'} onClick={() => loadMore(true)}>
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
          shots={lightboxShots}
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
