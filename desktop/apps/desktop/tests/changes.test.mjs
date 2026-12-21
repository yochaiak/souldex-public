import {test} from 'node:test'
import assert from 'node:assert/strict'
import {changeCounts,changedPaths,comparePaths} from '../src/chat/projectFiles.ts'
test('project review counts new, changed and removed paths including empty files',()=>{
  const before=Object.freeze({'src/א.ts':'','a.txt':'old','removed.md':'old','kept.ts':'a'})
  const after=Object.freeze({'src/א.ts':'','a.txt':'new','created.md':'','kept.ts':'a'})
  const result=changeCounts(before,after)
  assert.equal(result.added,1)
  assert.equal(result.removed,1)
  assert.equal(result.modified,1)
  const same=changeCounts(after,after)
  assert.equal(same.added+same.removed+same.modified,0)
})
test('changed file sizes include both sides of replacement, addition and deletion',()=>{
  const result=changeCounts({'א':'one','b':'2','c':'old'},{'א':'one','c':'חי','new':'📄'})
  assert.equal(result.beforeBytes,4)
  assert.equal(result.afterBytes,8)
})
test('project review uses stable natural order across roots, nested paths and numeric ties',()=>{
  const before={'docs/ch10.md':'removed','z4.md':'old','a2b02.md':'new','untouched.ts':'same'}
  const after={'a2b2.md':'','docs/ch3.md':'','a2b10.md':'','z4.md':'modified','untouched.ts':'same'}
  const paths=['a2b02.md','a2b2.md','a2b10.md','z4.md','docs/ch3.md','docs/ch10.md']
  assert.deepEqual(changedPaths(before,after),paths)
  assert.deepEqual(changedPaths(after,before),paths)
  assert.deepEqual([...paths].reverse().sort(comparePaths),paths)
})
