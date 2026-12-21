import assert from 'node:assert/strict'
import { offsetSeconds as elapsed, later } from './timecode.ts'

assert.equal(later(3, 9), 9)
assert.equal(elapsed(0, 0, 27), 27)
assert.strictEqual(
  elapsed(1, 2, 3),
  3723,
  'an hour and two minutes'
)
assert.equal(elapsed(0, 1, 0), 60)
assert.equal(elapsed(-2, 10, 3), -6597)
assert.equal(elapsed(1, -60, 0), 0)
assert.equal(elapsed(24, 0, 1), 86401)
assert.equal(later(-5, -9), -5)
