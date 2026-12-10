import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_CENSOR_SETTINGS, parseCensorSettings } from '../shared/censorSettings.ts'

test('nothing saved gives the defaults', () => {
  assert.deepEqual(parseCensorSettings(null), DEFAULT_CENSOR_SETTINGS)
  assert.deepEqual(parseCensorSettings(''), DEFAULT_CENSOR_SETTINGS)
})

test('saved values come back as saved', () => {
  const saved = { censorType: 'beep', crossfadeMs: 10, paddingMs: 40 }
  assert.deepEqual(parseCensorSettings(JSON.stringify(saved)), saved)
})

test('zero censor range is a real choice, not a missing value', () => {
  assert.equal(parseCensorSettings(JSON.stringify({ paddingMs: 0 })).paddingMs, 0)
})

test('a bad field falls back alone; good fields are kept', () => {
  const out = parseCensorSettings(JSON.stringify({ censorType: 'explode', crossfadeMs: 'x', paddingMs: 40 }))
  assert.deepEqual(out, { censorType: 'mute', crossfadeMs: 30, paddingMs: 40 })
})

test('out-of-range and off-step values are fitted to the sliders', () => {
  const out = parseCensorSettings(JSON.stringify({ crossfadeMs: 999, paddingMs: -5 }))
  assert.equal(out.crossfadeMs, 50)
  assert.equal(out.paddingMs, 0)
  assert.equal(parseCensorSettings(JSON.stringify({ paddingMs: 43 })).paddingMs, 40)
})

test('garbage never throws', () => {
  for (const raw of ['{', 'null', '[]', '42', '"mute"']) {
    assert.deepEqual(parseCensorSettings(raw), DEFAULT_CENSOR_SETTINGS)
  }
})
