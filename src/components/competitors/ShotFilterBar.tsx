// src/components/competitors/ShotFilterBar.tsx
'use client'

import { useId, useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'
import { ChevronDown } from 'lucide-react'
import { Field, Input, SearchInput } from '@/components/ui/Field'
import Button from '@/components/ui/Button'
import { FOCUS_RING } from '@/lib/ui/recipes'
import { QUALITY_TIERS, qualityLabelKey, type QualityTier } from '@/lib/competitors/quality'
import type { CompetitorOption } from '@/lib/competitors/shotSearchService'

export type QualityFilter = QualityTier | 'unknown'

/** 截图库的筛选条件。from / to 为空串表示不限（URL 里写成 `from=`，刷新也保持「不限」）。 */
export interface ShotLibraryFilters {
  competitorIds: string[]
  includeChildren: boolean
  from: string
  to: string
  qualities: QualityFilter[]
}

export const QUALITY_FILTERS: QualityFilter[] = [...QUALITY_TIERS, 'unknown']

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
        {/* 主播：可搜索多选。面板就地展开（不浮层），手机上不会被裁、也不用处理点外面关闭。 */}
        <div className="min-w-0 basis-full sm:basis-64">
          <span id={accountsLabelId} className="mb-1.5 block text-xs font-medium text-ink-700">
            {t('shotLibAccounts')}
          </span>
          <button
            type="button"
            aria-expanded={open}
            aria-controls={panelId}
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
        <div id={panelId} className="min-w-0 space-y-2 rounded-field border border-line bg-canvas p-2">
          <SearchInput
            aria-label={t('shotLibAccountsSearch')}
            placeholder={t('shotLibAccountsSearch')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setOpen(false)
            }}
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
          {QUALITY_FILTERS.map((q) => {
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
                {t(qualityLabelKey(q === 'unknown' ? null : q))}
              </button>
            )
          })}
        </div>
      </div>
    </div>
  )
}
