import { test } from 'node:test'
import assert from 'node:assert/strict'
import { QUALITY_TIERS, parseQualityTier, parseQualityAuto, parseShotQuality, qualityLabelKey } from './quality.ts'

test('QUALITY_TIERS 只有四档', () => {
  assert.deepEqual([...QUALITY_TIERS], ['original', '720p', '540p', '360p'])
})

test('parseQualityTier 规范化大小写与空白，其余为 null', () => {
  assert.equal(parseQualityTier('720P '), '720p')
  assert.equal(parseQualityTier(' ORIGINAL'), 'original')
  assert.equal(parseQualityTier('360p'), '360p')
  assert.equal(parseQualityTier('1080p'), null)
  assert.equal(parseQualityTier(undefined), null)
  assert.equal(parseQualityTier(null), null)
  assert.equal(parseQualityTier(720), null)
  assert.equal(parseQualityTier(''), null)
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

test('parseShotQuality：tier 非法时 auto 一并置 null', () => {
  assert.deepEqual(parseShotQuality('bogus', true), { tier: null, auto: null })
  assert.deepEqual(parseShotQuality(null, false), { tier: null, auto: null })
  assert.deepEqual(parseShotQuality('540p', 'true'), { tier: '540p', auto: true })
  assert.deepEqual(parseShotQuality('540p', 'maybe'), { tier: '540p', auto: null })
})

test('qualityLabelKey 把档位映射成文案键', () => {
  assert.equal(qualityLabelKey('original'), 'qualityOriginal')
  assert.equal(qualityLabelKey('720p'), 'quality720')
  assert.equal(qualityLabelKey('540p'), 'quality540')
  assert.equal(qualityLabelKey('360p'), 'quality360')
  assert.equal(qualityLabelKey(null), 'qualityUnknown')
})
