import assert from 'node:assert/strict'
import { postage as price } from './postage.ts'

assert.equal(price(0, 0), 0)
assert.equal(price(1, 1), 13)
assert.equal(price(2, 2), 26)
assert.equal(price(3, 3), 39)
