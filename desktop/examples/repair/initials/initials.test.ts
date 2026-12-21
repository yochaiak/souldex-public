import assert from 'node:assert/strict'
import { initials } from './initials.ts'

assert.equal(initials('ada lovelace'), 'AL')
assert.equal(initials('  grace   brewster\tmurray hopper  '), 'GBMH')
assert.equal(initials('river'), 'R')
assert.equal(initials(' \n\t '), '')
assert.equal(initials(''), '')
