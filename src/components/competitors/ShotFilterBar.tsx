// src/components/competitors/ShotFilterBar.tsx
'use client'

import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useTranslations } from 'next-intl'
import { ChevronDown } from 'lucide-react'
import { Field, Input, SearchInput } from '@/components/ui/Field'
import Button from '@/components/ui/Button'
import { FOCUS_RING } from '@/lib/ui/recipes'
import { qualityDisplay, qualityFilterOptions, rememberOffListQualities, type QualityFilter } from '@/lib/competitors/quality'
import type { ShotLibraryFilters } from '@/lib/competitors/shotLibraryUrl'
import type { CompetitorOption } from '@/lib/competitors/shotSearchService'

export const competitorName = (c: Pick<CompetitorOption, 'handle' | 'display_name'>): string =>
  c.display_name?.trim() || c.handle

/**
 * 候选按「主账号 → 其子账号」排成一棵一层的树（主—子只有一层）；
 * 父账号不在候选里的子账号当成主账号放出来，免得被吞掉。
 */
function orderOptions(options: CompetitorOption[]): { option: CompetitorOption; child: boolean }[] {
  const ids = new Set(options.map((o) => o.id))
  const roots = options.filter((o) => o.parent_id === null || !ids.has(o.parent_id))
  const out: { option: CompetitorOption; child: boolean }[] = []
  for (const r of roots) {
    out.push({ option: r, child: false })
    for (const c of options) if (c.parent_id === r.id && c.id !== r.id) out.push({ option: c, child: true })
  }
  return out
}

export default function ShotFilterBar({
  options,
  value,
  onChange,
}: {
  options: CompetitorOption[]
  value: ShotLibraryFilters
  onChange: (next: ShotLibraryFilters) => void
}) {
  const t = useTranslations('competitors')
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const panelId = useId()
  const qualityLabelId = useId()
  const accountsLabelId = useId()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)

  // 本次会话里选过的非常驻档位（如分享链接里的 quality=480p）：取消选中后芯片仍留着，可以再点回来。
  // 在渲染期直接并入（官方的「由 props 推导 state」写法）：没有新增时引用不变，不会多渲染一轮。
  const [seenQualities, setSeenQualities] = useState<readonly QualityFilter[]>([])
  const nextSeen = rememberOffListQualities(seenQualities, value.qualities)
  if (nextSeen !== seenQualities) setSeenQualities(nextSeen)

  // 主播面板是就地展开的，不是浮层，但仍按「可关闭的面板」处理：点面板与触发钮之外的地方、按 Esc 都收起。
  // Esc 时焦点原本在面板里（或没有落点）就还给触发钮，键盘用户不会掉到页面顶部。
  useEffect(() => {
    if (!open) return
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null
      if (target && (triggerRef.current?.contains(target) || panelRef.current?.contains(target))) return
      setOpen(false)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      const active = document.activeElement
      const inside = !active || active === document.body
        || triggerRef.current?.contains(active) || panelRef.current?.contains(active)
      setOpen(false)
      if (inside) triggerRef.current?.focus()
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const ordered = useMemo(() => orderOptions(options), [options])
  const byId = useMemo(() => new Map(options.map((o) => [o.id, o])), [options])
  const matched = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return ordered
    return ordered.filter(({ option: o }) =>
      o.handle.toLowerCase().includes(q) || (o.display_name ?? '').toLowerCase().includes(q))
  }, [ordered, query])

  const selected = new Set(value.competitorIds)
  const selectedNames = value.competitorIds.map((id) => byId.get(id)).filter(Boolean).map((o) => competitorName(o!))
  const summary =
    value.competitorIds.length === 0
      ? t('shotLibAccountsAll')
      : selectedNames.length > 0 && selectedNames.length <= 2 && selectedNames.length === value.competitorIds.length
        ? selectedNames.join(' · ')
        : t('shotLibAccountsCount', { count: value.competitorIds.length })

  const toggleCompetitor = (id: string) => {
    const competitorIds = selected.has(id) ? value.competitorIds.filter((x) => x !== id) : [...value.competitorIds, id]
    onChange({ ...value, competitorIds })
  }
  const toggleQuality = (q: QualityFilter) => {
    const qualities = value.qualities.includes(q) ? value.qualities.filter((x) => x !== q) : [...value.qualities, q]
    onChange({ ...value, qualities })
  }

  return (
    <div
      role="group"
      aria-label={t('shotLibFiltersLabel')}
      className="min-w-0 space-y-3 rounded-card border border-line bg-surface p-3 shadow-card sm:p-4"
    >
      <div className="flex min-w-0 flex-wrap items-end gap-3">
        {/* 主播：可搜索多选。面板就地展开（不浮层），手机上不会被裁；点外面 / Esc 收起见上面的 effect。 */}
        <div className="min-w-0 basis-full sm:basis-64">
          <span id={accountsLabelId} className="mb-1.5 block text-xs font-medium text-ink-700">
            {t('shotLibAccounts')}
          </span>
          <button
            ref={triggerRef}
            type="button"
            aria-expanded={open}
            // 面板收起时不在 DOM 里，aria-controls 不能指向不存在的节点：只在展开时设。
            aria-controls={open ? panelId : undefined}
            aria-labelledby={`${accountsLabelId} ${panelId}-summary`}
            onClick={() => setOpen((v) => !v)}
            className={`flex h-8 w-full min-w-0 items-center justify-between gap-2 rounded-field border border-line-strong bg-surface px-3 text-sm text-ink-900 ${FOCUS_RING}`}
          >
            <span id={`${panelId}-summary`} className="truncate">{summary}</span>
            <ChevronDown
              aria-hidden
              strokeWidth={1.5}
              className={`h-[13px] w-[13px] shrink-0 text-ink-400 transition-transform ${open ? 'rotate-180' : ''}`}
            />
          </button>
        </div>

        <label className="flex h-8 cursor-pointer items-center gap-2 text-xs text-ink-700">
          <input
            type="checkbox"
            checked={value.includeChildren}
            onChange={(e) => onChange({ ...value, includeChildren: e.target.checked })}
            className={`h-4 w-4 accent-primary ${FOCUS_RING}`}
          />
          {t('shotLibIncludeChildren')}
        </label>

        <div className="flex min-w-0 basis-full flex-wrap items-end gap-3 sm:basis-auto">
          <div className="min-w-0 flex-1 sm:w-40 sm:flex-none">
            <Field label={t('shotLibFrom')}>
              <Input
                type="date"
                value={value.from}
                max={value.to || undefined}
                onChange={(e) => onChange({ ...value, from: e.target.value })}
              />
            </Field>
          </div>
          <div className="min-w-0 flex-1 sm:w-40 sm:flex-none">
            <Field label={t('shotLibTo')}>
              <Input
                type="date"
                value={value.to}
                min={value.from || undefined}
                onChange={(e) => onChange({ ...value, to: e.target.value })}
              />
            </Field>
          </div>
          <Button
            variant="ghost"
            size="md"
            disabled={!value.from && !value.to}
            onClick={() => onChange({ ...value, from: '', to: '' })}
          >
            {t('shotLibClearDates')}
          </Button>
        </div>
      </div>

      {open && (
        <div ref={panelRef} id={panelId} className="min-w-0 space-y-2 rounded-field border border-line bg-canvas p-2">
          <SearchInput
            aria-label={t('shotLibAccountsSearch')}
            placeholder={t('shotLibAccountsSearch')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {matched.length === 0 ? (
            <p className="px-1 py-2 text-xs text-ink-400">{t('shotLibAccountsNoMatch')}</p>
          ) : (
            <ul aria-labelledby={accountsLabelId} className="max-h-64 overflow-y-auto">
              {matched.map(({ option: o, child }) => (
                <li key={o.id}>
                  <label
                    className={`flex min-w-0 cursor-pointer items-center gap-2 rounded-field py-1.5 pr-2 text-sm text-ink-900 hover:bg-line-soft ${child ? 'pl-7' : 'pl-2'}`}
                  >
                    <input
                      type="checkbox"
                      checked={selected.has(o.id)}
                      onChange={() => toggleCompetitor(o.id)}
                      className="h-4 w-4 shrink-0 accent-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-ring focus-visible:ring-inset"
                    />
                    <span className="truncate">{competitorName(o)}</span>
                    <span className="shrink-0 text-xs text-ink-400">@{o.handle}</span>
                  </label>
                </li>
              ))}
            </ul>
          )}
          {value.competitorIds.length > 0 && (
            <div className="flex justify-end">
              <Button variant="ghost" size="sm" onClick={() => onChange({ ...value, competitorIds: [] })}>
                {t('shotLibAccountsClear')}
              </Button>
            </div>
          )}
        </div>
      )}

      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span id={qualityLabelId} className="text-xs font-medium text-ink-700">
          {t('shotLibQuality')}
        </span>
        <div role="group" aria-labelledby={qualityLabelId} className="flex min-w-0 flex-wrap gap-2">
          {qualityFilterOptions(value.qualities, nextSeen).map((q) => {
            const on = value.qualities.includes(q)
            return (
              <button
                key={q}
                type="button"
                aria-pressed={on}
                onClick={() => toggleQuality(q)}
                className={`h-7 rounded-field border px-3 text-xs transition-colors ${FOCUS_RING} ${
                  on
                    ? 'border-primary-border bg-primary-soft font-semibold text-primary-hover'
                    : 'border-line-strong bg-surface text-ink-700 hover:bg-line-soft'
                }`}
              >
                {qualityDisplay(q === 'unknown' ? null : q, t)}
              </button>
            )
          })}
        </div>
      </div>
    </div>
  )
}
