import assert from 'node:assert/strict'
import { freightCents, minimumCents } from '../../src/rates/total.ts'
import { floorCents } from '../../src/policy/base.ts'

assert.equal(minimumCents(), 20)
assert.equal(freightCents(0, 0, 0), floorCents)
assert.equal(freightCents(0, 0, 8), 12)
