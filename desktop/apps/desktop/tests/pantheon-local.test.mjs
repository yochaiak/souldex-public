import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'
import {terms,overlap,trackWork,PendingChecks} from '../src/chat/pantheon-source.js'

const original=JSON.parse(readFileSync(new URL('../src/chat/pantheon-local/provenance.json',import.meta.url),'utf8'))
const sha=bytes=>createHash('sha256').update(bytes).digest('hex')

test('private PANTHEON extracts preserve the pinned runtime bytes',()=>{
  for(const file of original.files){
    const raw=readFileSync(new URL('../src/chat/pantheon-local/'+file.localFile,import.meta.url))
    assert.equal(sha(raw),file.localSHA256)
    let offset=file.typeOnlyPrefixBytes
    for(const range of file.ranges){
      const end=offset+range.endByte-range.startByte
      assert.equal(sha(raw.subarray(offset,end)),range.sha256)
      offset=end
    }
    assert.equal(offset,raw.length)
  }
  assert.deepEqual([...terms('free will prior knowledge אי־שוויון הוכחה')],['foreknowledge','volition','choice','inequality','freedom','prior','knowledge','אי','evidence'])
  assert.equal(overlap(terms('quantum evidence'),terms('קוונטים ראיות')),2)
  assert.equal(terms(Array.from({length:150},(_,i)=>'word'+i).join(' ')).size,96)
})

test('retained activity and pending-check semantics work without a sibling project',async()=>{
  const events=[],work=trackWork(v=>events.push(v))
  await work('checking',async()=>{
    await work('calculating',async()=>{})
    await assert.rejects(work('calculating',async()=>{throw Error('failure')}),/failure/)
  })
  assert.deepEqual(events,['checking','calculating','checking','calculating','checking',undefined])
  const queue=new PendingChecks(),release=[],seen=[]
  const run=key=>queue.run(key,true,()=>new Promise(resolve=>{seen.push(key);release.push(()=>resolve(key))}))
  const a=run('a'),b=run('b'),c=run('c')
  assert.equal(run('a'),a)
  assert.deepEqual(seen,['a','b'])
  release.shift()()
  assert.equal(await a,'a')
  assert.deepEqual(seen,['a','b','c'])
  release.shift()();release.shift()()
  assert.deepEqual(await Promise.all([b,c]),['b','c'])
  assert.equal(await queue.run('a',false,async()=>7),7)
})
