import assert from 'node:assert/strict'
import { tariff as quote } from './tariff.ts'

assert.equal(quote(0, 0, 0), 0)
assert.equal(quote(1, 1, 1), 20)
assert.equal(quote(2, 2, 2), 40)
assert.equal(quote(3, 3, 3), 60)
