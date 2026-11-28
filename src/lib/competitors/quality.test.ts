import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  KNOWN_QUALITY_TIERS,
  compareQualityFilter,
  compareQualityTier,
  parseQualityTier,
  parseQualityAuto,
  parseShotQuality,
  qualityBadgeText,
  qualityDisplay,
  qualityDisplayWithAuto,
  qualityFilterOptions,
  qualityLabelKey,
  rememberOffListQualities,
  shotQualityTier,
  withShotQuality,
} from './quality.ts'

test('KNOWN_QUALITY_TIERS 有序，且本身已按 compareQualityTier 排好', () => {
  assert.deepEqual([...KNOWN_QUALITY_TIERS], ['original', '1080p60', '720p60', '720p', '540p', '360p'])
  assert.deepEqual([...KNOWN_QUALITY_TIERS].sort(compareQualityTier), [...KNOWN_QUALITY_TIERS])
})

test('parseQualityTier 规范化大小写与空白，并原样往返带帧率的档位', () => {
  assert.equal(parseQualityTier('720P '), '720p')
  assert.equal(parseQualityTier(' ORIGINAL'), 'original')
  assert.equal(parseQualityTier('360p'), '360p')
  assert.equal(parseQualityTier('1080p60'), '1080p60')
  assert.equal(parseQualityTier(' 720P60 '), '720p60')
  assert.equal(parseQualityTier('1080p'), '1080p')
  assert.equal(parseQualityTier('2160p120'), '2160p120')
})

test('parseQualityTier 拒绝不合格式的值', () => {
  for (const bad of ['4k', 'auto', 'Auto', '720p 60', '720 p60', '0p', '12345p', '99p', '720p6', '720p1000', '720p60p', 'p720', 'original1', '720', '', '  ']) {
    assert.equal(parseQualityTier(bad), null, JSON.stringify(bad))
  }
  for (const bad of [undefined, null, 720, true, {}, ['720p']]) assert.equal(parseQualityTier(bad), null)
})

test('compareQualityTier：original 最前；高度降序；同高度带帧率的排前、帧率降序', () => {
  const shuffled = ['360p', '720p', 'original', '540p', '720p60', '1080p', '1080p60', '720p30']
  assert.deepEqual(shuffled.sort(compareQualityTier), ['original', '1080p60', '1080p', '720p60', '720p30', '720p', '540p', '360p'])
  assert.equal(compareQualityTier('720p', '720p'), 0)
  assert.ok(compareQualityTier('720p60', '720p') < 0)
  assert.ok(compareQualityTier('720p', '720p60') > 0)
  assert.ok(compareQualityTier('original', '1080p60') < 0)
  // 不合格式的值垫底，结果仍然确定
  assert.deepEqual(['b', '720p', 'a', 'original'].sort(compareQualityTier), ['original', '720p', 'a', 'b'])
})

test('qualityFilterOptions：已知档位 + 未知；URL 里选中的未知档位也保留并按序站位', () => {
  assert.deepEqual(qualityFilterOptions([]), [...KNOWN_QUALITY_TIERS, 'unknown'])
  assert.deepEqual(qualityFilterOptions(['480p']), ['original', '1080p60', '720p60', '720p', '540p', '360p', '480p', 'unknown'].sort(compareQualityFilter))
  assert.ok(qualityFilterOptions(['480p']).includes('480p'))
  assert.deepEqual(qualityFilterOptions(['480p', '720p', 'unknown', '1440p']).filter((q) => !KNOWN_QUALITY_TIERS.includes(q)), ['1440p', '480p', 'unknown'])
  assert.equal(qualityFilterOptions(['unknown']).filter((q) => q === 'unknown').length, 1)
  assert.equal(qualityFilterOptions(['480p']).at(-1), 'unknown')
})

test('parseQualityAuto 认布尔与 true/false/1/0 字符串', () => {
  assert.equal(parseQualityAuto(true), true)
  assert.equal(parseQualityAuto(false), false)
  assert.equal(parseQualityAuto('true'), true)
  assert.equal(parseQualityAuto('false'), false)
  assert.equal(parseQualityAuto('1'), true)
  assert.equal(parseQualityAuto('0'), false)
  assert.equal(parseQualityAuto('yes'), null)
  assert.equal(parseQualityAuto(undefined), null)
  assert.equal(parseQualityAuto(null), null)
})

test('parseQualityAuto / parseShotQuality 规范化大小写与首尾空白：TRUE、" 1 " → true，false → false，yes → null', () => {
  assert.equal(parseQualityAuto('TRUE'), true)
  assert.equal(parseQualityAuto(' 1 '), true)
  assert.equal(parseQualityAuto('False'), false)
  assert.equal(parseQualityAuto(' 0\n'), false)
  assert.equal(parseQualityAuto('false'), false)
  for (const bad of ['yes', 'no', 'on', '2', '', '  ', 'truee', 1, 0, {}]) assert.equal(parseQualityAuto(bad), null, JSON.stringify(bad))
  // 经 parseShotQuality 走同一套规范化
  assert.deepEqual(parseShotQuality('720p', 'TRUE'), { tier: '720p', auto: true })
  assert.deepEqual(parseShotQuality('720p', ' 1 '), { tier: '720p', auto: true })
  assert.deepEqual(parseShotQuality('720p', 'false'), { tier: '720p', auto: false })
  assert.deepEqual(parseShotQuality('720p', 'yes'), { tier: '720p', auto: null })
})

test('老式调用：只有 auto、档位缺失或非法 → 两列都是 null（auto 不能单独落库）', () => {
  assert.deepEqual(parseShotQuality(undefined, 'true'), { tier: null, auto: null })
  assert.deepEqual(parseShotQuality('', true), { tier: null, auto: null })
  assert.deepEqual(parseShotQuality('auto', 'TRUE'), { tier: null, auto: null })
  assert.deepEqual(parseShotQuality('4k', ' 1 '), { tier: null, auto: null })
})

test('parseQualityTier：前导 0 的高度（0720p）与 DB check 同一正则，只认格式、按字面保留；高度位数仍卡 3~4 位', () => {
  // 格式闸门与迁移里的 check 约束一致（3~4 位数字），不做数值规范化：0720p 过闸并原样存、不会被改写成 720p
  assert.equal(parseQualityTier('0720p'), '0720p')
  assert.notEqual(parseQualityTier('0720p'), parseQualityTier('720p'))
  assert.equal(parseQualityTier('00720p'), null)
})

test('parseQualityTier：首尾换行被当空白去掉，夹在中间的换行 / 制表符不行（不会带着控制字符进库或过滤串）', () => {
  assert.equal(parseQualityTier('720p\n'), '720p')
  assert.equal(parseQualityTier('\n720P60\r\n'), '720p60')
  assert.equal(parseQualityTier('original\n'), 'original')
  for (const bad of ['72\n0p', '720p\n60', '720\np', 'orig\ninal', '720p\n\n1']) assert.equal(parseQualityTier(bad), null, JSON.stringify(bad))
  // 规范化之后的值本身不再含空白
  assert.doesNotMatch(parseQualityTier('720p\n') ?? '', /\s/)
})

test('parseShotQuality：tier 非法时 auto 一并置 null', () => {
  assert.deepEqual(parseShotQuality('bogus', true), { tier: null, auto: null })
  assert.deepEqual(parseShotQuality(null, false), { tier: null, auto: null })
  assert.deepEqual(parseShotQuality('540p', 'true'), { tier: '540p', auto: true })
  assert.deepEqual(parseShotQuality('1080p60', true), { tier: '1080p60', auto: true })
  assert.deepEqual(parseShotQuality('4k', true), { tier: null, auto: null })
  assert.deepEqual(parseShotQuality('540p', 'maybe'), { tier: '540p', auto: null })
})

test('qualityLabelKey 只给 original 与未知配文案键，其余返回 null', () => {
  assert.equal(qualityLabelKey('original'), 'qualityOriginal')
  assert.equal(qualityLabelKey(null), 'qualityUnknown')
  for (const t of ['720p', '540p', '360p', '1080p60', '720p60']) assert.equal(qualityLabelKey(t), null)
})

test('qualityDisplay：original / 未知走翻译，其余直接显示档位文字', () => {
  const tr = (k: string) => `<${k}>`
  assert.equal(qualityDisplay('original', tr), '<qualityOriginal>')
  assert.equal(qualityDisplay(null, tr), '<qualityUnknown>')
  assert.equal(qualityDisplay('1080p60', tr), '1080p60')
  assert.equal(qualityDisplay('720p', tr), '720p')
})

// 迁移还没跑时 select * 的行没有 quality_tier 这个字段，值是 undefined 而不是 null：必须同样当「未知」。
test('qualityLabelKey / qualityDisplay：字段缺失（undefined）与 null 一样是未知，绝不返回 undefined', () => {
  const tr = (k: string) => `<${k}>`
  assert.equal(qualityLabelKey(undefined), 'qualityUnknown')
  assert.equal(qualityDisplay(undefined, tr), '<qualityUnknown>')
  assert.equal(typeof qualityDisplay(undefined, tr), 'string')
})

test('shotQualityTier：字段缺失 / null / 非字符串 → null；合法档位原样', () => {
  assert.equal(shotQualityTier({}), null)
  assert.equal(shotQualityTier({ quality_tier: undefined }), null)
  assert.equal(shotQualityTier({ quality_tier: null }), null)
  assert.equal(shotQualityTier({ quality_tier: '720p' }), '720p')
})

test('withShotQuality：补齐缺失的两个字段为 null，已有的保持不变，不改入参', () => {
  const row = { id: 'x' } as { id: string; quality_tier?: string | null; quality_auto?: boolean | null }
  const out = withShotQuality(row)
  assert.equal(out.quality_tier, null)
  assert.equal(out.quality_auto, null)
  assert.equal('quality_tier' in row, false)
  const kept = withShotQuality({ id: 'y', quality_tier: '720p', quality_auto: true })
  assert.equal(kept.quality_tier, '720p')
  assert.equal(kept.quality_auto, true)
})

test('qualityFilterOptions(selected, seen)：取消选中后，本次会话里选过的非常驻档位仍留着，可以再点回来', () => {
  // 刚取消 480p：selected 里已经没有，但 seen 记得
  const opts = qualityFilterOptions([], ['480p'])
  assert.ok(opts.includes('480p'))
  assert.deepEqual(opts, qualityFilterOptions(['480p']))
  // seen 与 selected 重叠不重复；常驻档位与 unknown 不会因为在 seen 里而重复
  assert.equal(qualityFilterOptions(['480p'], ['480p', '720p', 'unknown']).filter((q) => q === '480p').length, 1)
  assert.equal(qualityFilterOptions([], ['720p', 'unknown']).length, KNOWN_QUALITY_TIERS.length + 1)
  // 排序仍然确定，unknown 垫底
  assert.equal(qualityFilterOptions([], ['1440p', '480p']).at(-1), 'unknown')
  assert.deepEqual(
    qualityFilterOptions([], ['480p', '1440p']).filter((q) => !KNOWN_QUALITY_TIERS.includes(q)),
    ['1440p', '480p', 'unknown'],
  )
})

test('rememberOffListQualities：只记不在常驻列表里的已选档位；没有新增时返回同一个引用', () => {
  const empty: readonly string[] = []
  assert.equal(rememberOffListQualities(empty, []), empty)
  // 常驻档位与 unknown 不记
  assert.equal(rememberOffListQualities(empty, ['720p', 'original', 'unknown']), empty)
  const seen = rememberOffListQualities(empty, ['480p', '720p'])
  assert.deepEqual(seen, ['480p'])
  // 已记过的不重复，且返回原引用（便于 setState 判断不变）
  assert.equal(rememberOffListQualities(seen, ['480p']), seen)
  // 取消选中（selected 变空）不会忘掉
  assert.equal(rememberOffListQualities(seen, []), seen)
  // 新增的追加，不改入参
  const more = rememberOffListQualities(seen, ['1440p', '480p'])
  assert.deepEqual(more, ['480p', '1440p'])
  assert.deepEqual(seen, ['480p'])
})

test('qualityDisplayWithAuto：auto === true 且有档位时是「档位 · 自动」；false / null / 缺失 / 未知档位不加', () => {
  const tr = (k: string) => `<${k}>`
  assert.equal(qualityDisplayWithAuto('720p', true, tr), '720p · <qualityAuto>')
  assert.equal(qualityDisplayWithAuto('original', true, tr), '<qualityOriginal> · <qualityAuto>')
  assert.equal(qualityDisplayWithAuto('720p', false, tr), '720p')
  assert.equal(qualityDisplayWithAuto('720p', null, tr), '720p')
  assert.equal(qualityDisplayWithAuto('720p', undefined, tr), '720p')
  // 档位未知时 auto 没有意义（库里也恒为 null），即使传了 true 也只显示「未知」
  assert.equal(qualityDisplayWithAuto(null, true, tr), '<qualityUnknown>')
  assert.equal(qualityDisplayWithAuto(undefined, true, tr), '<qualityUnknown>')
  // 与 qualityDisplay 一致的部分
  assert.equal(qualityDisplayWithAuto('1080p60', undefined, tr), qualityDisplay('1080p60', tr))
})

// 清晰度是每张图自己的属性：角标的可见文字必须带「清晰度：」字样，不能只写「未知」。
// 用与真实文案同形的假翻译（zh / en / ja 的 shotLibQualityOf 都是「前缀 + {tier}」）验证。
const COPY = {
  zh: { shotLibQualityOf: '清晰度：{tier}', qualityUnknown: '未知', qualityOriginal: '原画', qualityAuto: '自动' },
  en: { shotLibQualityOf: 'Quality: {tier}', qualityUnknown: 'Unknown', qualityOriginal: 'Original', qualityAuto: 'Auto' },
  ja: { shotLibQualityOf: '画質：{tier}', qualityUnknown: '不明', qualityOriginal: 'オリジナル', qualityAuto: '自動' },
} as const
const trOf = (loc: keyof typeof COPY) => (key: keyof (typeof COPY)['zh'], values?: { tier: string }) =>
  COPY[loc][key].replace('{tier}', values?.tier ?? '')

test('qualityBadgeText：缩略图（showAuto = false）可见文字 =「清晰度：档位」，不画「自动」，悬停 / 读屏文字带「自动」', () => {
  const zh = trOf('zh')
  assert.deepEqual(qualityBadgeText('720p', true, false, zh), { visible: '清晰度：720p', full: '清晰度：720p · 自动' })
  assert.deepEqual(qualityBadgeText('720p', false, false, zh), { visible: '清晰度：720p', full: '清晰度：720p' })
  assert.deepEqual(qualityBadgeText(null, null, false, zh), { visible: '清晰度：未知', full: '清晰度：未知' })
})

test('qualityBadgeText：灯箱（showAuto = true）可见文字 =「清晰度：档位 · 自动」；未知照样显示「清晰度：未知」', () => {
  const zh = trOf('zh')
  assert.equal(qualityBadgeText('720p', true, true, zh).visible, '清晰度：720p · 自动')
  assert.equal(qualityBadgeText('original', true, true, zh).visible, '清晰度：原画 · 自动')
  assert.equal(qualityBadgeText('720p', null, true, zh).visible, '清晰度：720p')
  assert.equal(qualityBadgeText(null, null, true, zh).visible, '清晰度：未知')
  assert.equal(qualityBadgeText(undefined, true, true, zh).visible, '清晰度：未知', '字段缺失与 null 一样是未知；档位未知时 auto 无意义')
})

test('qualityBadgeText：en / ja 的可见文字同样带本地化的「清晰度」字样，绝不只是一个孤零零的档位词', () => {
  assert.equal(qualityBadgeText(null, null, false, trOf('en')).visible, 'Quality: Unknown')
  assert.equal(qualityBadgeText('720p', null, false, trOf('en')).visible, 'Quality: 720p')
  assert.equal(qualityBadgeText(null, null, false, trOf('ja')).visible, '画質：不明')
  assert.equal(qualityBadgeText('720p', null, false, trOf('ja')).visible, '画質：720p')
  assert.equal(qualityBadgeText('720p', true, true, trOf('en')).visible, 'Quality: 720p · Auto')
  for (const loc of ['zh', 'en', 'ja'] as const) {
    for (const [tier, showAuto] of [[null, false], [null, true], ['1080p60', false], ['1080p60', true]] as const) {
      const { visible } = qualityBadgeText(tier, true, showAuto, trOf(loc))
      assert.notEqual(visible, tier ?? COPY[loc].qualityUnknown, `${loc} ${tier} ${showAuto}`)
      assert.ok(visible.startsWith(COPY[loc].shotLibQualityOf.replace('{tier}', '')), `${loc}: ${visible}`)
    }
  }
})

test('文案：真实的 shotLibQualityOf 三语都带前缀与 {tier} 占位符（与上面的假翻译同形）', async () => {
  const { readFileSync } = await import('node:fs')
  for (const loc of ['zh', 'en', 'ja'] as const) {
    const m = JSON.parse(readFileSync(new URL(`../../../messages/${loc}.json`, import.meta.url), 'utf8'))
    assert.equal(m.competitors.shotLibQualityOf, COPY[loc].shotLibQualityOf, loc)
    assert.equal(m.competitors.qualityUnknown, COPY[loc].qualityUnknown, loc)
    assert.equal(m.competitors.qualityAuto, COPY[loc].qualityAuto, loc)
  }
})
