// Only split a user-ordered list of separate operations. Free-form requests
// keep the normal evidence-driven planner. Retain the common scope on every
// operation so an earlier filter cannot disappear as the checklist advances.
const ordinal='first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth'.split(' ')
const hebrew='ראשית שנית שלישית רביעית חמישית שישית שביעית שמינית תשיעית עשירית'.split(' ')
const markers=new RegExp('(?:^\\s*|\\n\\s*|[.!?;:]\\s+)(?:(\\d{1,6})[.)]|('+[...ordinal,...hebrew].join('|')+')[,:]?)\\s+', 'giu')

export function orderedChecks(question:string,allowPlainNumbering=false){
  if(!allowPlainNumbering&&!/\b(?:separate(?:ly)?|in order|one (?:query|operation) (?:per|for each)|independently)\b|בנפרד|נפרד(?:ת|ות|ים)?|לפי הסדר/iu.test(question))return
  const matches=[...question.matchAll(markers)]
  if(matches.length<2)return
  const items:string[]=[]
  for(const [i,m] of matches.entries()){
    const name=m[2]?.toLowerCase()
    if(m[1]?Number(m[1])!==i+1:name!==ordinal[i]&&name!==hebrew[i])return
    const task=question.slice(m.index!+m[0].length,matches[i+1]?.index).trim()
    if(!task)return
    items.push(task)
  }
  // Postscript instructions belong to the full list, even though they
  // follow its last item. Keep decimal points inside the original item.
  const end=items.length-1
  const split=items[end].search(/[.!?]\s+(?=\p{L})/u)
  const postscript=split<0?'':items[end].slice(split+1).trim()
  if(split>0)items[end]=items[end].slice(0,split)
  return {scope:[question.slice(0,matches[0].index).trim(),postscript].filter(Boolean).join('\n'),items}
}
