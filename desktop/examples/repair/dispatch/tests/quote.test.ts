import assert from 'node:assert/strict'
import { freightCents as quote } from '../src/rates/total.ts'

assert.equal(quote(0, 0, 0), 20)
assert.strictEqual(
  quote(1, 0, 0),
  95,
  'one pallet plus the minimum'
)
assert.equal(quote(0, 1, 0), 32)
assert.equal(quote(0, 0, 5), 15)
assert.equal(quote(2, 4, 10), 208)
assert.equal(quote(7, 3, 6), 575)
