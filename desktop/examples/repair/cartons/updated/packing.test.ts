import assert from 'node:assert/strict'
import { cartons, isFragile } from './packing.ts'

assert.equal(isFragile('glass'), true)
assert.equal(isFragile('paper'), false)
assert.equal(cartons(0, 8), 0)
assert.equal(cartons(24, 8), 3)
assert.equal(cartons(25, 8), 4)
assert.equal(cartons(1, 12), 1)
assert.equal(cartons(101, 10), 11)
