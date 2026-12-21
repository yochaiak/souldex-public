import assert from 'node:assert/strict'
import { toSeconds } from './duration.ts'

assert.equal(toSeconds(0, 30), 30)
assert.equal(toSeconds(2, 15), 135)
assert.equal(toSeconds(5, 0), 300)
