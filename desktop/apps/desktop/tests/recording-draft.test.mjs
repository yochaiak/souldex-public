import {test} from 'node:test'
import assert from 'node:assert/strict'
import {parseStamp,transcriptAttachment,transcriptDraft,transcriptReadFor} from '../src/chat/recordingDraft.ts'

test('recording input preserves literal text and only complete matching time ranges',()=>{
  const recording={text:'First sentence.\nבדיקה בלבד.',cues:[
    {startMs:0,endMs:840,text:'First sentence.'},
    {startMs:1300,endMs:2120,text:'בדיקה בלבד.'}
  ]}
  assert.equal(transcriptDraft(recording,'message'),recording.text)
  assert.equal(transcriptDraft(recording,'attachment'),
    '[00:00.000 – 00:00.840] First sentence.\n[00:01.300 – 00:02.120] בדיקה בלבד.')
  for(const cue of [{...recording.cues[1],startMs:500},
    {...recording.cues[1],text:'Different words'},
    {...recording.cues[1],endMs:900001}]){
    assert.equal(transcriptDraft({...recording,cues:[recording.cues[0],cue]},'attachment'),recording.text)
  }
  assert.equal(transcriptDraft({text:'  '},'message'),undefined)
  assert.equal(transcriptDraft({text:'Bad\0input'},'attachment'),undefined)
  assert.equal(transcriptDraft({text:'א'.repeat(70000)},'attachment'),undefined)
})

test('reviewed recordings retain bounded estimated time provenance without any audio',()=>{
  const recording={text:'First sentence.\nבדיקה בלבד.',cues:[
    {startMs:0,endMs:840,text:'First sentence.'},{startMs:1300,endMs:2120,text:'בדיקה בלבד.'}
  ]}
  const file=transcriptAttachment(recording,'recording-transcript.txt')
  assert.equal(file.format,'transcript')
  assert.deepEqual(file.transcriptRead,{cues:[{startMs:0,endMs:840},{startMs:1300,endMs:2120}]})
  assert.equal(transcriptReadFor(file),file.transcriptRead)
  assert.deepEqual(file.text.split('\f'),['[00:00.000 – 00:00.840] First sentence.','[00:01.300 – 00:02.120] בדיקה בלבד.'])
  const changed=structuredClone(file)
  changed.transcriptRead.cues[1].startMs=1400
  assert.equal(transcriptReadFor(changed),undefined)
  assert.deepEqual(transcriptAttachment({...recording,cues:[...recording.cues,{startMs:2200,endMs:3000,text:'Invented'}]},file.name),
    {name:file.name,text:recording.text})
  assert.equal(parseStamp('02:15.4'),135400)
  assert.equal(parseStamp('00:60'),undefined)
})
