import assert, { deepStrictEqual as same } from 'node:assert/strict'
import preview, { keepSpellings as keep, directoryKeys as names } from './catalog.ts'

assert.deepEqual(keep(['B', 'b', 'B']), ['B', 'b'])
same(names(['Noël', 'Noe\u0308l', 'NOËL']), ['Noël', 'NOËL'])
same(names([' É ', 'É', '', ' É ']), [' É ', 'É', ''])
same(names(['a\u030A', 'å', 'b', 'B', 'b']), ['a\u030A', 'b', 'B'])
same(names(['אב', ' אב', 'אב']), ['אב', ' אב'])
