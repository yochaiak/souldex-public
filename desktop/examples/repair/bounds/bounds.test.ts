import assert from 'node:assert/strict'
import { percent } from './bounds.ts'

assert.equal(percent(-9), 0)
assert.equal(percent(-1), 0)
assert.equal(percent(0), 0)
assert.equal(percent(20), 20)
assert.equal(percent(70), 70)
assert.equal(percent(100), 100)
assert.equal(percent(101), 100)
assert.equal(percent(140), 100)
