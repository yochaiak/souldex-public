// Only these literal, synthetic probes can travel from an ambiguity
// receipt into a new assertion. A saved source path is never a probe.
const probes = ['Report_Q2.pdf','Plan-B.txt','ReadMe.txt','Dept\\Report.pdf','  File  ','Dept\\Q2_Final-v1.Pdf'] as const
export type FilenameQuestion={
  kind:'filename'
  rules:number
  probe:typeof probes[number]
  answers:string[]
}

// Guard the transport independently. A choice must be an actual output
// of one of the bounded string operations on this exact ASCII probe.
function outputs(probe:string){
  const possible=new Set<string>()
  for(const raw of [probe,probe.trim()]){
    for(const base of [raw,raw.slice(raw.lastIndexOf('\\')+1)]){
      const dot=base.lastIndexOf('.')
      for(const stem of dot>0?[base,base.slice(0,dot)]:[base]){
        for(const u of [stem,stem.replaceAll('_',' ')]){
          for(const name of [u,u.replaceAll('-',' ')]){
            possible.add(name).add(name.toLowerCase()).add(name.toUpperCase())
          }
        }
      }
    }
  }
  return possible
}

export function validFilenameOptions(q:FilenameQuestion){
  if(!probes.includes(q.probe)||!Number.isSafeInteger(q.rules)||q.rules<2||q.rules>6||
      !Array.isArray(q.answers)||q.answers.length!==q.rules)return false
  const allowed=outputs(q.probe)
  return q.answers.every((s,i)=>typeof s==='string'&&allowed.has(s)&&(!i||s>q.answers[i-1]))
}
