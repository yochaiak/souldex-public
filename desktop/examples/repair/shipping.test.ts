import assert from 'node:assert/strict'
import { shippingFee } from './shipping.ts'

assert.equal(shippingFee(49), 5)
assert.equal(shippingFee(50), 0)
assert.equal(shippingFee(51), 0)
