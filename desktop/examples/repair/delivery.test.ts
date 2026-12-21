import assert from 'node:assert/strict'
import { deliveryCents } from './delivery.ts'
import { currency, regularFeeCents } from './pricing-policy.ts'

assert.equal(currency, 'ILS')
assert.equal(deliveryCents(0), regularFeeCents)
assert.equal(deliveryCents(9999), 600)
assert.equal(deliveryCents(10000), 0)
assert.equal(deliveryCents(10001), 0)
