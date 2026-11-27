// src/components/competitors/ShotLightbox.tsx
'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import { useCanDeleteOwned } from '@/lib/auth/useCurrentUser'
import { Camera, ChevronDown, ChevronLeft, ChevronRight, Download, Info, Loader2, Maximize2, Minimize2, Package, Pencil, Trash2, X } from 'lucide-react'
import type { CompetitorShot } from '@/lib/competitors/types'
import { shotUptimeParts } from '@/lib/competitors/types'
import { maxShotDate } from '@/lib/competitors/localDate'
import { lightboxNeighbors, revealScrollDelta } from '@/lib/competitors/lightboxLayout'
import { coverOf } from '@/lib/competitors/shotGrid'
import { buildCoLiveView, coLiveSeenAlone, type CoLiveReading } from '@/lib/competitors/coLive'
import { captionOverflowsClamp, shotOverlaySections } from '@/lib/competitors/shotOverlay'
import { dayZipName, shotFileName } from '@/lib/competitors/shotDownload'
import { fetchBytes, saveBlob } from '@/lib/competitors/downloadFile'
import { buildZip } from '@/lib/competitors/zip'
import { formatDayTimeInZone, zonedHm } from '@/lib/time/zonedTime'
import { lockViewportScroll } from '@/lib/ui/scrollLock'
import { useDialogFocus } from '@/lib/ui/useDialogFocus'
import { useShotTagLabel } from './useShotTagLabel'
import { useRegionZone } from './live/useRegionZone'
import { shotQualityTier } from '@/lib/competitors/quality'
import QualityBadge from './QualityBadge'
import { competitorAnchorId } from '@/lib/competitors/anchors'
import { scrollToCompetitorCard } from './scrollToCard'

/**
 * 一张主图 + 宽屏时两侧各露一张。所有信息都叠在主图身上。
 *
 * 为什么不是「并排三张等大 + 底部一条说明」（本组件此前两版的形态）：
 * 三张一样大时，底部那条说明描述的只是选中那张，看的人得先弄清楚它在说谁 ——
 * `1/3` 这个数字其实就是在补救这个歧义。改成主图 + 明显更小更暗的邻图之后，
 * 谁是主角由尺寸和明度直接说清楚，说明贴在主图身上，归属不需要任何补救。
 *
 * 尺寸判据（放不放得下邻图、主图多高）全在 lib/competitors/lightboxLayout.ts，
 * 渐变层渲染哪几段在 lib/competitors/shotOverlay.ts，两者都是纯函数且有测试。
 *
 * 下面几个 vh 字面量必须与那两个常量同步（Tailwind 只认字面量，不能插值）：
 *   max-h-[80vh] ↔ MAIN_MAX_VH     主图折叠态
 *   max-h-[62vh] ↔ MAIN_EDITING_NARROW_VH 窄屏编辑态(≥sm 不缩,靠整列变高把图顶上去)
 *   max-h-[50vh] ↔ MAIN_MAX_VH × PEEK_SCALE  邻图
 */
export default function ShotLightbox({
  shots, initialId, handle, region, dateKey, canEdit, onClose, onChanged,
}: {
  shots: CompetitorShot[]
  /** 打开时先停在哪张（相册传当天封面，即最新一张）。不传就从第一张开始。 */
  initialId?: string
  /** 对方平台上的用户名。只用于下载文件名。 */
  handle: string
  /** 账号地区：开播时刻按它的时区显示。 */
  region: string | null
  /** 当天的日期键（未标日期那一列为 UNDATED_KEY）。只用于打包文件名。 */
  dateKey: string
  canEdit: boolean
  onClose: () => void
  onChanged: () => void | Promise<void>
}) {
  const t = useTranslations('competitors')
  const tCommon = useTranslations('common')
  const tagLabel = useShotTagLabel()
  // 开播时刻按账号所在地区的时区换算（库里是 UTC），与卡片「常见开播」、开播记录弹窗同一口径；
  // 地区没填才回落到界面语言时区（ja=日本 / zh=北京 / en=加州），那时没有地区时区名（zoneLabel 为 null）。
  const { timeZone: zone, zoneLabel } = useRegionZone(region)
  const [pickedId, setPickedId] = useState<string | null>(initialId ?? null)
  const [settled, setSettled] = useState<Set<string>>(() => new Set())
  // 惰性初始化而不是先给一个默认值再用 effect 纠正:后者会让宽屏上先画出没有邻图的
  // 一帧、下一帧才把两侧补进来。灯箱只在用户点开某天后才渲染,不参与 SSR,
  // 所以这里读 window 不会有 hydration 不一致;guard 只是防御性的。
  const [viewport, setViewport] = useState(() =>
    typeof window === 'undefined'
      ? { w: 0, h: 0 }
      : { w: window.innerWidth, h: window.innerHeight },
  )
  const [dateInput, setDateInput] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // 编辑区默认折叠。改日期、删图都是低频操作,常年摊开等于让高频的"看图"给低频的
  // "修数据"让位;折叠还顺带把删除键从关闭键旁边挪走了。
  const [editOpen, setEditOpen] = useState(false)
  // 备注默认展开。折起来的那版实测下来读不完:画面上只有两行加一个「展开」,
  // 而备注的全部价值就是"不用重新点开图自己认" —— 还要多点一下才看得到,
  // 等于没写。想看干净画面有右上角的「仅看图」,比让每个人每次都点一下划算。
  const [captionOpen, setCaptionOpen] = useState(true)
  // 只有真的被截断才给"展开":一行就完的备注后面挂个展开钮是纯噪音。
  const [captionClipped, setCaptionClipped] = useState(false)
  // 用 state 存节点而不是 useRef。备注那段 <p> 被好几层开关决定挂不挂载
  // (图没加载完时整个舞台都不画、仅看图时渐变层不画、这张图没备注时不画),
  // 而 ref 赋值不触发重渲染 —— effect 依赖里漏掉任何一层开关,测量就永远停在
  // "挂载前那次"的结果上。实测踩过:首屏 allReady 还是 false,<p> 不存在,
  // 测出"没截断";等图加载完 <p> 挂上了,effect 却不会重跑,于是打开灯箱第一眼
  // 永远没有展开钮,非得切一张图或改一次窗口大小才补出来。
  // 存进 state 后,节点的挂载与卸载本身就是依赖变化,这一整类漏依赖不再可能。
  const [captionEl, setCaptionEl] = useState<HTMLParagraphElement | null>(null)
  // 仅看图：把日期/序号胶囊、渐变层、邻图全收起来,只留主图和右上角两颗钮。
  // TikTok 直播截图最要紧的礼物栏、排行榜、评论都压在画面下缘,而渐变层正好
  // 盖在那儿(常态占主图 32%) —— 这个模式存在的理由就是把那块让出来。
  const [cleanView, setCleanView] = useState(false)
  // 胶片条的滚动容器。同 captionEl:条被好几层开关决定挂不挂载(仅看图、图没加载完、
  // 当天只有一张都不画),用 state 存节点,挂载与卸载本身就会重跑下面的滚动 effect。
  const [stripEl, setStripEl] = useState<HTMLDivElement | null>(null)
  // 下载进度。打包一天六张(每张上限 5MB)要花几秒,不给反馈会被当成没点上。
  const [saving, setSaving] = useState<{ done: number; total: number } | null>(null)
  // 同期读数按 shot_id 缓存。读数来自另一次请求，不在 shot 字段里；缓存键是 shot_id，
  // 快速翻图时晚到的响应只会写进它自己那张的槽位，不会把 A 的名单画到 B 上。
  // 失败的不进缓存（记在 coLiveFailedId 里）：切走再切回来时 effect 看到缓存没有就重取。
  const [coLiveCache, setCoLiveCache] = useState<Map<string, CoLiveReading[]>>(() => new Map())
  const [coLiveFailedId, setCoLiveFailedId] = useState<string | null>(null)
  // 名单默认展开；换一张图重置为展开。想看干净画面有右上角的「仅看图」,
  // 和备注段同一个道理:多点一下才看得到的名单等于没画。
  const [coLiveOpen, setCoLiveOpen] = useState(true)

  // 选中项兜底到最新一张(封面),一次覆盖"选中项被删"与"没传 initialId"两种情况。
  // 兜底的落点与"打开时停在封面"一致:删掉选中的那张,不会突然跳到当天最早的一张。
  // 删除不可逆,作用对象必须永远在画面里。
  const selected = shots.find((s) => s.id === pickedId) ?? coverOf(shots)
  const canDelete = useCanDeleteOwned('competitor_shots', selected?.created_by ?? null)
  const index = selected ? shots.findIndex((s) => s.id === selected.id) : -1

  const neighbors = lightboxNeighbors(viewport.w, viewport.h, shots.length, index)
  const leftShot = neighbors.left ? shots[index - 1] : undefined
  const rightShot = neighbors.right ? shots[index + 1] : undefined

  // 主图和要画的邻图全部就位才显示。未加载的 img 固有尺寸是 0x0,外层会塌成零宽 ——
  // 邻图塌掉时画面上就只剩主图,会被读成"这边没有了",而不是"还在加载"。
  const shown = [selected, leftShot, rightShot].filter(Boolean) as CompetitorShot[]
  const allReady = shown.length > 0 && shown.every((s) => settled.has(s.id))

  // 依赖原始值而不是 selected 对象本身:调用方每次渲染换引用也不会重复触发,
  // 同时满足 exhaustive-deps(依赖数组不参与类型检查,靠 lint 兜底,别写成对象)。
  const selectedId = selected?.id
  const selectedShotOn = selected?.shot_on ?? ''
  const selectedCaption = selected?.caption ?? ''

  const coLiveRaw = selectedId ? coLiveCache.get(selectedId) : undefined
  const coLiveFailed = coLiveRaw === undefined && coLiveFailedId === selectedId
  const coLiveView = coLiveRaw && selected ? buildCoLiveView(coLiveRaw, selected.competitor_id) : null
  const coLiveAlone = coLiveRaw && selected ? coLiveSeenAlone(coLiveRaw, selected.competitor_id) : false
  // 渐变层渲染哪几段。五段全空(只读 + 人工上传 + 当天仅此一张 + 无同期)时整层不画,
  // 画面上只剩左上角那两颗胶囊。
  const ov = shotOverlaySections(selected, canEdit, shots.length, coLiveView != null || coLiveAlone || coLiveFailed)

  useEffect(() => {
    setDateInput(selectedShotOn)
    setError(null)
    // 换一张图把备注恢复成默认的展开态:上一张手动收起过,不该带到下一张。
    // 编辑区反过来保持不动 —— 清理某天的多张图时会连着删好几张。
    setCaptionOpen(true)
    setCoLiveOpen(true)
  }, [selectedId, selectedShotOn])

  // 选中项换了且缓存里没有：取一次。失败只记 coLiveFailedId、不进缓存，
  // 所以切走再切回来 effect 会再取一次（依赖里的 coLiveCache 失败时不变，不会原地死循环）。
  // 不做竞态取消：响应按自己的 shot_id 落槽，晚到也只影响它自己那张；
  // 选中项已换时照样写进缓存，下次翻回来直接有。
  useEffect(() => {
    if (!selectedId || coLiveCache.has(selectedId)) return
    const id = selectedId
    // 重试在途时清掉上一次的失败标记，免得回到失败过的那张时仍显示「读取失败」。
    setCoLiveFailedId((f) => (f === id ? null : f))
    fetch(`/api/competitors/shots/${id}/readings`)
      .then(async (res) => {
        if (!res.ok) throw new Error(String(res.status))
        const body = (await res.json()) as { data: { rows: CoLiveReading[] } | null }
        return body.data?.rows ?? []
      })
      .then(
        (rows) => {
          setCoLiveCache((m) => new Map(m).set(id, rows))
          setCoLiveFailedId((f) => (f === id ? null : f))
        },
        () => setCoLiveFailedId(id),
      )
  }, [selectedId, coLiveCache])

  // 预加载当天全部截图。预加载整天(通常 3-6 张)而不只是当前三张,是为了让画面外的图
  // 提前开始下载,翻过去时多半已在缓存里。注意这只是"多半":实测若在某张下载完成前就
  // 翻到它,仍会看到加载态。onerror 也记为已结束:否则一张 404 的图会把画面永远
  // 卡在加载态(已实测)。
  useEffect(() => {
    let alive = true
    const loaders = shots.map((s) => {
      const img = new Image()
      const done = () => {
        if (!alive) return
        setSettled((prev) => (prev.has(s.id) ? prev : new Set(prev).add(s.id)))
      }
      img.onload = done
      img.onerror = done
      img.src = s.image_url
      return img
    })
    return () => {
      alive = false
      for (const img of loaders) { img.onload = null; img.onerror = null }
    }
  }, [shots])

  // 旋转屏幕或改窗口大小时重新判断放不放得下邻图:横竖屏切换会让结论整个反过来
  // (竖屏平板放不下、横过来就放得下)。顺带触发备注的截断重测。
  useEffect(() => {
    const measure = () => setViewport({ w: window.innerWidth, h: window.innerHeight })
    window.addEventListener('resize', measure)
    window.addEventListener('orientationchange', measure)
    return () => {
      window.removeEventListener('resize', measure)
      window.removeEventListener('orientationchange', measure)
    }
  }, [])

  // 备注有没有被 line-clamp 截断。展开态下 scrollHeight === clientHeight,
  // 测不出来也不必测 —— 能展开就说明刚才截断过,直接留着收起钮。
  useEffect(() => {
    if (!captionEl) { setCaptionClipped(false); return }
    // 判据与当前展开/折叠无关(见 captionOverflowsClamp 的注释):默认展开之后,
    // 旧的 scrollHeight > clientHeight 恒为 false,一行的备注也会挂出「收起」。
    const lineHeight = Number.parseFloat(getComputedStyle(captionEl).lineHeight)
    setCaptionClipped(captionOverflowsClamp(captionEl.scrollHeight, lineHeight))
  }, [captionEl, selectedId, selectedCaption, captionOpen, viewport.w, viewport.h, editOpen])

  // 选中的缩略图滚进胶片条的可视区。默认选中的是最后一张,一天的张数排不下时它一开始
  // 就在可视区外;方向键翻页也会把选中项带出去。只改胶片条自己的 scrollLeft:
  // 灯箱开着时视口滚动是锁住的,不能让祖先和页面跟着滚。
  useEffect(() => {
    const thumb = stripEl?.querySelector<HTMLElement>('[data-selected="true"]')
    if (!stripEl || !thumb) return
    stripEl.scrollLeft += revealScrollDelta(stripEl.getBoundingClientRect(), thumb.getBoundingClientRect())
  }, [stripEl, selectedId])

  // 翻页:纯 index 位移,夹逼到两端。没有窗口概念了,比改版前的"窗口起点 + 选中项"
  // 两套状态简单得多。
  const step = useCallback((direction: -1 | 1) => {
    setPickedId((prev) => {
      const at = shots.findIndex((s) => s.id === prev)
      const from = at >= 0 ? at : shots.length - 1
      const next = Math.min(Math.max(from + direction, 0), shots.length - 1)
      return shots[next]?.id ?? prev
    })
  }, [shots])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        // Esc 分两段:先退出仅看图,再关灯箱。一键直接关掉的话,进了仅看图就等于
        // 把"退出这个模式"和"关掉整个灯箱"绑成同一个动作,想回到信息层只能重开。
        //
        // 判断写在 updater 外面:React 会重复调用 setState 的 updater(StrictMode 下
        // 必然如此),把 onClose() 这种副作用塞进去会被调两次。
        if (cleanView) setCleanView(false)
        else onClose()
        return
      }
      // 左右方向键翻页:画面已经是个横向轮播,方向键是这个形态的默认预期。
      // 焦点在日期输入框里时不抢 —— 那里左右键是移动光标。
      const tag = (e.target as HTMLElement | null)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA') return
      if (e.key === 'ArrowLeft') step(-1)
      if (e.key === 'ArrowRight') step(1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, step, cleanView])

  // 灯箱打开期间锁掉底层页面滚动。遮罩盖住整屏但不吃滚轮事件,在图上滚会把
  // 下面的竞品列表滚走 —— 关掉灯箱才发现位置全变了,而日期列是靠位置对应的。
  //
  // 走全站共用的 lockViewportScroll():锁 <html>、补滚动条槽宽避免横向跳、
  // 解锁读回原内联值。锁哪个元素为什么这么选、以及验证时必须用真实滚轮事件
  // (window.scrollTo 会给假阴性),都写在 lib/ui/scrollLock.ts 的头注释里。
  useEffect(() => lockViewportScroll(), [])

  // 焦点：挂载时记下触发元素并把焦点移进对话框，Tab 只在框内循环，卸载（任何关闭路径）时还回去。
  // 不做的话 Tab 会走到被遮住的页面上，读屏也不知道对话框已经打开。判据在 lib/ui/focusTrap.ts。
  const dialogRef = useRef<HTMLDivElement>(null)
  useDialogFocus(dialogRef)

  if (!selected) return null

  const atStart = index <= 0
  const atEnd = index >= shots.length - 1
  const startedAt = formatDayTimeInZone(selected.stream_started_at, zone)
  const uptime = shotUptimeParts(selected.stream_started_at, selected.captured_at)
  const coLiveTime = zonedHm(selected.captured_at ?? '', zone)
  // 子账号卡片嵌在母号卡片里、没有锚点，这里画成不可点；
  // 跳到母号卡片是后续项，需要 readings 里带 parent_id。
  const cardOnPage = (id: string) =>
    typeof document !== 'undefined' && document.getElementById(competitorAnchorId(id)) != null
  const jumpToCard = (competitorId: string) => {
    if (!cardOnPage(competitorId)) return
    onClose()
    // 程序化滚动不会被 overflow: hidden 拦住；推迟一帧是因为滚动锁补偿的 paddingRight
    // 只在灯箱卸载时才撤掉，卸载前量卡片位置会差一次回流。
    requestAnimationFrame(() => scrollToCompetitorCard(competitorId))
  }
  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation()

  const saveDate = async () => {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(`/api/competitors/shots/${selected.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ shot_on: dateInput || null }),
      })
      // 只有 400 才是日期本身的问题;401/500 也说成"日期格式不对"
      // 会让人反复重打一个根本没错的日期
      if (!res.ok) { setError(res.status === 400 ? t('shotDateInvalid') : t('actionFailed')); return }
      await onChanged()
      onClose()
    } catch {
      setError(t('actionFailed'))
    } finally {
      setBusy(false)
    }
  }

  // 单张：先取回字节再存。跨源地址上的 download 属性会被忽略(点下去变成新标签页
  // 打开图片),必须先变成同源 blob —— 细节在 lib/competitors/downloadFile.ts。
  const downloadOne = async () => {
    setSaving({ done: 0, total: 1 })
    setError(null)
    try {
      const bytes = await fetchBytes(selected.image_url)
      saveBlob(bytes, shotFileName(handle, selected, index, shots.length), 'application/octet-stream')
    } catch {
      setError(t('downloadFailed'))
    } finally {
      setSaving(null)
    }
  }

  // 当天打包。逐张顺序取而不是 Promise.all:一天最多几张,顺序取能报出真实进度,
  // 而并发取六个 5MB 在弱网上更容易整批超时。任一张失败就整批放弃 —— 悄悄少一张的
  // 压缩包比直接失败更糟,人不会发现。
  const downloadDay = async () => {
    setSaving({ done: 0, total: shots.length })
    setError(null)
    try {
      const entries = []
      for (let i = 0; i < shots.length; i++) {
        const data = await fetchBytes(shots[i].image_url)
        entries.push({ name: shotFileName(handle, shots[i], i, shots.length), data })
        setSaving({ done: i + 1, total: shots.length })
      }
      saveBlob(buildZip(entries), dayZipName(handle, selected.shot_on ?? dateKey), 'application/zip')
    } catch {
      setError(t('downloadFailed'))
    } finally {
      setSaving(null)
    }
  }

  const removeSelected = async () => {
    if (!confirm(t('deleteShotConfirm'))) return
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(`/api/competitors/shots/${selected.id}`, { method: 'DELETE' })
      if (!res.ok) { setError(t('actionFailed')); return }
      await onChanged()
      // 只在删掉最后一张时才关。否则清理某天的多张图要"开→删→关→再开"循环一遍;
      // 留着不关的话,refetch 后 shots 变短、选中项会回落到当天最新一张（coverOf）。
      if (shots.length <= 1) onClose()
    } catch {
      setError(t('actionFailed'))
    } finally {
      setBusy(false)
    }
  }

  // 邻图绝对定位挂在主图两侧,不进正常流 —— 让它们参与布局的话,首张(只有右邻)与
  // 中间张(左右都有)的整组宽度不同,居中后主图会左右漂移约 112px(1280×800 实测)。
  // 主图恒定居中,是这一版最要紧的一条:画面里唯一的主体不该因为"翻到第几张"换位置。
  const peek = (shot: CompetitorShot, side: 'left' | 'right') => (
    <button
      type="button"
      onClick={(e) => { stop(e); setPickedId(shot.id) }}
      aria-label={side === 'left' ? t('prevShot') : t('nextShot')}
      className={`absolute top-1/2 hidden -translate-y-1/2 rounded-lg opacity-40 transition-opacity hover:opacity-75 focus:outline-none focus-visible:opacity-75 focus-visible:ring-2 focus-visible:ring-primary-ring sm:block ${
        side === 'left' ? 'right-full mr-4' : 'left-full ml-4'
      }`}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={shot.image_url} alt="" className="max-h-[50vh] max-w-none rounded-lg" />
    </button>
  )

  return (
    <div
      ref={dialogRef}
      // tabIndex={-1}:打开时程序化聚焦的落点,不进 Tab 序列。落点本身不画 ring(同 ui/Modal.tsx 的例外),
      // 里面真正可聚焦的控件各自带 focus-visible 环。
      tabIndex={-1}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 px-3 py-3 focus:outline-none"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={selected.shot_on ?? t('undated')}
    >
      {/*
        aria-modal 可以写,是因为圈定是完整的:useDialogFocus 把焦点移进来、Tab 只在框内循环、
        关闭时还回去(本仓约定:没有 focus trap 就不许声明它,见 tasks/page.tsx 的同款注释,
        否则等于骗读屏说外面已经 inert)。这里没有 portal 出去的子层,框内就是全部可聚焦元素。
        若以后在灯箱里加了 portal 的弹层(下拉、日期选择),要么让它也留在框内,要么先改 useDialogFocus。
      */}

      {/* 错误浮条。绝对定位所以不占流、不顶版式;放在这一层而不是编辑区里面,是因为
          下载失败时编辑区多半是收起的 —— 挂在里面等于报了个没人看得见的错(实测踩到)。
          仅看图模式下也照样显示:那时候更需要知道刚才那下为什么没反应。 */}
      {error && (
        <div className="pointer-events-none absolute inset-x-0 bottom-4 z-30 flex justify-center px-4">
          <p role="status" className="rounded-btn bg-danger-strong px-3 py-1.5 text-xs text-white shadow-pop">
            {error}
          </p>
        </div>
      )}

      {/* 右上角一组:下载 / 打包 / 仅看图 / 关闭。位置只跟视口有关,跟这张图有什么
          内容无关。下载两颗在仅看图模式下收起 —— 那个模式的整个意思就是"只剩图"。 */}
      <div className="absolute right-3 top-3 z-20 flex items-center gap-1.5" onClick={stop}>
        {!cleanView && (
          <>
            <button
              type="button"
              onClick={downloadOne}
              disabled={saving !== null}
              aria-label={t('downloadShot')}
              title={t('downloadShot')}
              className="inline-flex h-11 w-11 items-center justify-center rounded-icon bg-black/55 text-white backdrop-blur transition-colors hover:bg-black/80 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-ring disabled:opacity-50 sm:h-10 sm:w-10"
            >
              {saving && saving.total === 1
                ? <Loader2 size={18} className="animate-spin" />
                : <Download size={18} />}
            </button>
            {shots.length > 1 && (
              <button
                type="button"
                onClick={downloadDay}
                disabled={saving !== null}
                aria-label={t('downloadDay', { count: shots.length })}
                title={saving && saving.total > 1
                  ? t('downloading', { done: saving.done, total: saving.total })
                  : t('downloadDay', { count: shots.length })}
                className="inline-flex h-11 w-11 items-center justify-center rounded-icon bg-black/55 text-white backdrop-blur transition-colors hover:bg-black/80 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-ring disabled:opacity-50 sm:h-10 sm:w-10"
              >
                {saving && saving.total > 1
                  ? <span className="text-xs tabular-nums">{saving.done}/{saving.total}</span>
                  : <Package size={18} />}
              </button>
            )}
          </>
        )}
        <button
          type="button"
          onClick={() => setCleanView((v) => !v)}
          aria-pressed={cleanView}
          aria-label={cleanView ? t('exitViewOnly') : t('viewOnly')}
          title={cleanView ? t('exitViewOnly') : t('viewOnly')}
          className="inline-flex h-11 w-11 items-center justify-center rounded-icon bg-black/55 text-white backdrop-blur transition-colors hover:bg-black/80 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-ring disabled:opacity-50 sm:h-10 sm:w-10"
        >
          {cleanView ? <Minimize2 size={18} /> : <Maximize2 size={18} />}
        </button>
        <button
          type="button"
          onClick={onClose}
          aria-label={t('closeShot')}
          className="inline-flex h-11 w-11 items-center justify-center rounded-icon bg-black/55 text-white backdrop-blur transition-colors hover:bg-black/80 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-ring disabled:opacity-50 sm:h-10 sm:w-10"
        >
          <X size={18} />
        </button>
      </div>

      {/* 翻页箭头贴视口两侧,不跟着图的宽度跑。窄屏上邻图不出,全靠它们翻。 */}
      {!atStart && (
        <button
          type="button"
          onClick={(e) => { stop(e); step(-1) }}
          aria-label={t('prevShot')}
          className="absolute left-2 top-1/2 z-20 inline-flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-icon bg-black/50 text-white backdrop-blur transition-colors hover:bg-black/80 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-ring sm:h-10 sm:w-10"
        >
          <ChevronLeft size={20} />
        </button>
      )}
      {!atEnd && (
        <button
          type="button"
          onClick={(e) => { stop(e); step(1) }}
          aria-label={t('nextShot')}
          className="absolute right-2 top-1/2 z-20 inline-flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-icon bg-black/50 text-white backdrop-blur transition-colors hover:bg-black/80 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-ring sm:h-10 sm:w-10"
        >
          <ChevronRight size={20} />
        </button>
      )}

      {allReady ? (
        <div className="flex max-w-full items-center justify-center">
          {/* 主列:主图 +(编辑展开时)图下方的编辑区。整列在舞台里居中,所以展开编辑区
              会把主图往上顶 —— 这正是"编辑时主图上移"的实现方式,不需要额外的位移。
              relative 是给两侧绝对定位的邻图当定位参照。 */}
          <div className="relative flex min-w-0 flex-col items-stretch gap-3" onClick={stop}>
            {!cleanView && leftShot && peek(leftShot, 'left')}
            {!cleanView && rightShot && peek(rightShot, 'right')}
            <div className="relative min-w-0">
              {/* 点图切换仅看图:看图应用里"轻点画面收起界面"是默认预期,而且在手机上
                  比够到右上角那颗钮方便得多。用 button 包住是为了键盘也能触达。
                  仅看图下邻图收起,让出来的横向空间给主图,上限从 80vh 提到 92vh。 */}
              <button
                type="button"
                onClick={() => setCleanView((v) => !v)}
                aria-pressed={cleanView}
                aria-label={cleanView ? t('exitViewOnly') : t('viewOnly')}
                className="block max-w-full focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-ring"
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={selected.image_url}
                  alt={selected.caption || tagLabel(selected.tag) || ''}
                  className={`max-w-full rounded-card ${
                    cleanView
                      ? 'max-h-[92vh]'
                      : editOpen ? 'max-h-[62vh] sm:max-h-[80vh]' : 'max-h-[80vh]'
                  }`}
                />
              </button>

              {/* 日期与序号并排贴左上。序号不能放右上 —— 手机上主图占满时会和
                  关闭键叠在一起(静态稿实测撞上了)。每枚标签自身不折行；放不下时
                  整枚换到下一行(flex-wrap)，不然会被挤成「202…」和竖排的「4 / 4」。 */}
              {!cleanView && (
              <div className="absolute left-2.5 top-2.5 flex max-w-[calc(100%-12rem)] flex-wrap items-center gap-1.5">
                <span
                  className={`whitespace-nowrap rounded-btn px-2.5 py-1 text-xs font-semibold tabular-nums backdrop-blur ${
                    selected.shot_on ? 'bg-black/60 text-white' : 'bg-warning-dot text-ink-900'
                  }`}
                >
                  {selected.shot_on ?? t('undated')}
                </span>
                {shots.length > 1 && (
                  <span className="whitespace-nowrap rounded-btn bg-black/60 px-2 py-1 text-xs tabular-nums text-white backdrop-blur">
                    {t('shotIndexOf', { index: index + 1, total: shots.length })}
                  </span>
                )}
                {/* 上传者只显示后台帐号简称，不露邮箱；自动巡检写的没有上传者，不画。
                    用品牌色衬底，跟黑底的日期、序号分开一眼可辨。这一列右边要给右上四颗按钮
                    让位，手机上只剩约 10rem：画面只放小相机图标 + 名字，「上传：」文案进 title 与读屏。 */}
                {selected.uploader?.name && (
                  <span
                    title={t('shotUploader', { name: selected.uploader.name })}
                    className="inline-flex max-w-full items-center gap-1 whitespace-nowrap rounded-btn bg-primary px-2 py-1 text-xs font-semibold text-white shadow-sm"
                  >
                    <Camera className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span className="sr-only">{t('shotUploader', { name: selected.uploader.name })}</span>
                    <span className="truncate" aria-hidden="true">{selected.uploader.name}</span>
                  </span>
                )}
              </div>
              )}

              {/* 底部渐变层。四段全空时整层不画;仅看图下一律不画。 */}
              {!cleanView && ov.footer && (
                <div className="absolute inset-x-0 bottom-0 flex flex-col gap-2 rounded-b-card bg-gradient-to-t from-black/95 via-black/70 to-transparent px-3 pb-3 pt-10 text-xs text-white">
                  {/* 自动采集的直播态。开播时刻是直播间自己报的 stream_started_at
                      (同一场的多张截图值一致),时长只说明「截图时已播多久」,
                      看不出对方的开播作息,所以两个都给。 */}
                  {/* 这一行在没有直播态时也要画：清晰度未知同样显示「未知」，不隐藏（人工上传的图也一样）。
                      其余几项各自按字段有无渲染。仅看图（cleanView）时随整个渐变层一起收起。 */}
                  {(ov.live || ov.quality) && (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 tabular-nums text-white/75">
                      {/* 清晰度：采集时从播放器菜单读到的档位；读不到显示「未知」，不推断。 */}
                      <QualityBadge tier={shotQualityTier(selected)} auto={selected.quality_auto} showAuto />
                      {selected.viewer_count != null && (
                        <span>{t('shotViewers', { count: selected.viewer_count })}</span>
                      )}
                      {/* 地区在清单里就写地区时区名；否则时刻按界面语言时区，沿用原来那句（自带该时区的简称）。 */}
                      {startedAt && (
                        <span>
                          {zoneLabel
                            ? t('shotStartedAtZone', { time: startedAt, zone: zoneLabel })
                            : t('shotStartedAt', { time: startedAt })}
                        </span>
                      )}
                      {/* 不足 1 小时只显示分钟,免得出现"0时20分" */}
                      {uptime && (
                        <span>
                          {uptime.h > 0
                            ? t('shotUptime', { h: uptime.h, m: uptime.m })
                            : t('shotUptimeMin', { m: uptime.m })}
                        </span>
                      )}
                    </div>
                  )}

                  {/* 同期在播：扩展上传时从 Following 侧栏抄下的同一秒别家人数。
                      默认折叠成一行摘要；没有读数的截图(自动巡检的老图)整段不出现；
                      侧栏读到了但只有本号在播时说一句「同时段未见其他在播」。
                      判定全在 lib/competitors/coLive.ts，这里只画。 */}
                  {ov.coLive && (
                    <div className="text-white/90">
                      {coLiveAlone && !coLiveFailed ? (
                        <p className="inline-flex items-center gap-1 text-white/60">
                          {t('coLiveAlone')}
                          <span title={t('coLiveScopeHint')}>
                            <Info className="h-3.5 w-3.5 text-white/50" aria-hidden="true" />
                          </span>
                          <span className="sr-only">{t('coLiveScopeHint')}</span>
                        </p>
                      ) : coLiveFailed || !coLiveView ? (
                        <p className="text-white/60">{t('coLiveLoadFailed')}</p>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => setCoLiveOpen((v) => !v)}
                            aria-expanded={coLiveOpen}
                            className="flex w-full items-center justify-between gap-2 rounded-btn text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-ring"
                          >
                            <span className="inline-flex items-center gap-1 tabular-nums">
                              {coLiveView.selfRank != null
                                ? t('coLiveSummary', { total: coLiveView.total, rank: coLiveView.selfRank })
                                : t('coLiveSummaryNoRank', { total: coLiveView.total })}
                              <span title={t('coLiveScopeHint')}>
                                <Info className="h-3.5 w-3.5 text-white/50" aria-hidden="true" />
                              </span>
                              <span className="sr-only">{t('coLiveScopeHint')}</span>
                            </span>
                            <ChevronDown
                              className={`h-4 w-4 shrink-0 text-white/60 transition-transform ${coLiveOpen ? 'rotate-180' : ''}`}
                              aria-hidden="true"
                            />
                          </button>
                          {coLiveOpen && (
                            <div className="mt-1.5">
                              {/* 手机上最多露 8 行(8 × 1.5rem)，超出内部滚动；≥sm 不限高。 */}
                              <ul className="grid max-h-[12rem] grid-cols-[minmax(0,7rem)_2.75rem_minmax(0,1fr)] items-center gap-x-2 gap-y-1 overflow-y-auto tabular-nums sm:max-h-none">
                                {coLiveView.rows.map((r) => (
                                  <li key={r.competitorId} className="contents">
                                    {r.isSelf ? (
                                      <span className="truncate font-medium text-amber-300">
                                        {r.label}
                                        {coLiveView.selfFromCurrent && (
                                          <span
                                            title={t('coLiveSelfFromRoom')}
                                            aria-label={t('coLiveSelfFromRoom')}
                                            className="ml-1 inline-block h-1.5 w-1.5 rounded-full bg-amber-300 align-middle"
                                          />
                                        )}
                                      </span>
                                    ) : !cardOnPage(r.competitorId) ? (
                                      <span className="truncate text-white/80">{r.label}</span>
                                    ) : (
                                      <button
                                        type="button"
                                        onClick={() => jumpToCard(r.competitorId)}
                                        className="truncate rounded-btn text-left text-white/80 underline-offset-2 hover:text-white hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-ring"
                                      >
                                        {r.label}
                                      </button>
                                    )}
                                    <span className={`text-right ${r.isSelf ? 'font-medium text-amber-300' : ''}`}>
                                      {r.viewerCount ?? r.viewerText ?? ''}
                                    </span>
                                    <div className="h-1.5 overflow-hidden rounded-full bg-white/15">
                                      <div
                                        className={`h-full rounded-full ${r.isSelf ? 'bg-amber-400' : 'bg-white/60'}`}
                                        style={{ width: `${Math.round(r.barRatio * 100)}%` }}
                                      />
                                    </div>
                                  </li>
                                ))}
                              </ul>
                              <p className="mt-1 text-[11px] text-white/50">
                                {coLiveTime ? `${t('coLiveFootnote', { time: coLiveTime })} · ` : ''}
                                {t('coLiveScopeHint')}
                              </p>
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  )}

                  {/* 画面内容备注：Claude 人眼核实截图时顺手写的一句话概括(≤200 字)，
                      供人回看时不用重新点开图自己认。人工上传的截图这个字段是空串。 */}
                  {ov.caption && (
                    <div>
                      <p
                        ref={setCaptionEl}
                        className={`whitespace-pre-wrap ${
                          captionOpen ? 'max-h-[28vh] overflow-y-auto' : 'line-clamp-2' /* CAPTION_CLAMP_LINES */
                        }`}
                      >
                        {selected.caption}
                      </p>
                      {captionClipped && (
                        <button
                          type="button"
                          onClick={() => setCaptionOpen((v) => !v)}
                          aria-expanded={captionOpen}
                          className="mt-0.5 rounded-btn text-white/70 underline underline-offset-2 transition-colors hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-ring"
                        >
                          {captionOpen ? t('captionLess') : t('captionMore')}
                        </button>
                      )}
                    </div>
                  )}

                  {(ov.strip || ov.edit) && (
                    <div className="flex items-center gap-1.5">
                      {/* 胶片条:当天全部张数直接可见,序号写在片上。只读 + 人工上传的多张
                          也要留着它 —— 否则画面上没有任何"共几张"的交代。 */}
                      {ov.strip && (
                        <div ref={setStripEl} className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto">
                          {shots.map((s, i) => (
                            <button
                              key={s.id}
                              type="button"
                              onClick={() => setPickedId(s.id)}
                              aria-pressed={s.id === selected.id}
                              data-selected={s.id === selected.id}
                              aria-label={t('shotIndexOf', { index: i + 1, total: shots.length })}
                              className={`relative h-9 w-6 shrink-0 overflow-hidden rounded-field border focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-ring ${
                                s.id === selected.id ? 'border-primary' : 'border-transparent opacity-60'
                              }`}
                            >
                              {/* eslint-disable-next-line @next/next/no-img-element */}
                              <img src={s.image_url} alt="" className="h-full w-full object-cover" />
                              <span className="absolute inset-x-0 bottom-0 bg-black/60 text-center text-[9px] leading-3 tabular-nums text-white">
                                {i + 1}
                              </span>
                            </button>
                          ))}
                        </div>
                      )}
                      {ov.edit && (
                        <button
                          type="button"
                          onClick={() => setEditOpen((v) => !v)}
                          aria-expanded={editOpen}
                          className={`ml-auto inline-flex h-9 shrink-0 items-center gap-1.5 rounded-btn border px-3 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-ring sm:h-8 ${
                            editOpen ? 'border-transparent bg-white/20' : 'border-white/30 bg-black/40 hover:bg-white/10'
                          }`}
                        >
                          <Pencil size={14} />
                          {tCommon('edit')}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* 编辑区在**图的下方**,不叠在图上:叠着的版本实测会盖住主图 51%,
                一边改日期一边看不见图。宽度跟着主图(items-stretch),读作"改的就是它"。 */}
            {ov.edit && editOpen && (
              <div className="flex flex-wrap items-center gap-2 rounded-card bg-black/55 px-3 py-2.5 text-xs text-white backdrop-blur">
                {/* 手机上日期控件独占一行:iOS 的原生 date 控件很宽,跟保存钮挤一行
                    会把后者压到换行,读起来像两个无关按钮。 */}
                <label className="flex w-full items-center gap-1.5 sm:w-auto">
                  <span className="shrink-0 text-white/80">{t('shotDate')}</span>
                  <input
                    type="date"
                    value={dateInput}
                    max={maxShotDate()}
                    onChange={(e) => setDateInput(e.target.value)}
                    className="min-w-0 flex-1 rounded-field border border-line-strong px-2 py-1 text-ink-900 sm:flex-none"
                  />
                </label>
                <button
                  type="button"
                  onClick={saveDate}
                  disabled={busy}
                  className="inline-flex h-9 items-center rounded-btn bg-primary-gradient px-3 font-medium text-white transition-opacity hover:opacity-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-ring disabled:opacity-50 sm:h-8"
                >
                  {t('saveShotDate')}
                </button>
                {/* 破坏性操作:手机上给足 44px 触达区,靠 ml-auto 推到最右。
                    关闭键在右上角,跟它隔着整张图。 */}
                {canDelete && (
                  <button
                    type="button"
                    onClick={removeSelected}
                    disabled={busy}
                    aria-label={t('delete')}
                    className="ml-auto inline-flex h-11 w-11 items-center justify-center rounded-icon bg-black/50 text-white transition-colors hover:bg-danger-strong focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-ring disabled:opacity-50 sm:h-8 sm:w-8"
                  >
                    <Trash2 size={18} />
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      ) : (
        <div role="status" className="flex items-center gap-2 text-xs text-white" onClick={stop}>
          <Loader2 size={16} className="animate-spin" />
          <span>{tCommon('loading')}</span>
        </div>
      )}
    </div>
  )
}
