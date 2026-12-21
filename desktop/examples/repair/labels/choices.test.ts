import assert from 'node:assert/strict'
import { uniqueLabels } from './labels.ts'

assert.deepEqual(uniqueLabels(['B', 'b', 't']), ['B', 't'])
assert.deepEqual(uniqueLabels(['one', 'two', 'one']), ['one', 'two'])
assert.deepEqual(uniqueLabels(['c', 'C']), ['c'])
