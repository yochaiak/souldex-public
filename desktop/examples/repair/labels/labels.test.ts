import assert from 'node:assert/strict'
import { uniqueLabels } from './labels.ts'

assert.deepEqual(uniqueLabels([' Green ', 'green', 'GREEN', 'Blue']), ['Green', 'Blue'])
assert.deepEqual(uniqueLabels(['One', 'Two', 'one', '  Three ', 'TWO']), ['One', 'Two', 'Three'])
assert.deepEqual(uniqueLabels([' Café', 'cafe\u0301', 'CAFÉ', 'Cafe']), ['Café', 'Cafe'])
assert.deepEqual(uniqueLabels(['a\u030A', 'Å', 'a']), ['a\u030A', 'a'])
assert.deepEqual(uniqueLabels([' שלום ', '', 'שלום', 'עולם']), ['שלום', 'עולם'])
assert.deepEqual(uniqueLabels(['', '  ', '\t']), [])
assert.deepEqual(uniqueLabels([]), [])
