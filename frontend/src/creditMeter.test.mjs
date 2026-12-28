import assert from 'node:assert/strict'
import test from 'node:test'
import { computeCreditMeter } from './creditMeter.js'

function meter(availableCredits, reservedCredits, lifetimeConsumedCredits, other = {}) {
  return computeCreditMeter({ availableCredits, reservedCredits, lifetimeConsumedCredits, ...other })
}

test('mixed, purchased and gifted funding stays stable across captures', () => {
  const mixed = meter(14941, 0, 39, { lifetimePurchasedCredits: 9980, lifetimeGiftCredits: 5000 })
  assert.equal(mixed.total, 14980)
  assert.equal(mixed.remainingPct, 99.7)
  assert.equal(meter(4961, 0, 39, { lifetimeGiftCredits: 5000 }).total, 5000)
  assert.equal(meter(9941, 0, 39, { lifetimePurchasedCredits: 9980 }).total, 9980)
})

test('concurrent holds, release, top-up, refund and adjustment use net ledger funding', () => {
  const held = meter(700, 100 + 150, 50)
  assert.equal(held.reservedPct, 25)
  assert.equal(held.availablePct, 70)
  assert.equal(meter(800, 150, 50).total, 1000)
  assert.equal(meter(1300, 150, 50).total, 1500)
  assert.equal(meter(900, 150, 50, { lifetimePurchasedCredits: 1500 }).total, 1100)
  assert.equal(meter(890, 150, 50).total, 1090)
})

test('empty and restricted meters expose meaningful finite values', () => {
  assert.equal(meter(null, -1, 'invalid').availablePct, 0)
  assert.equal(meter(0, 0, 0).summary, 'No funded credits')
  assert.match(meter(10, 5, 15, { isRestricted: true }).label, /restricted.*5 reserved, 15 consumed/)
})
