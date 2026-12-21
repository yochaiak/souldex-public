import assert from 'node:assert/strict'
import { cartons } from './packing.ts'

assert.equal(cartons(0, 6), 0)
assert.equal(cartons(12, 6), 2)
assert.equal(cartons(13, 6), 3)
