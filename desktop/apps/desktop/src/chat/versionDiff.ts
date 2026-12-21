// Line endings participate in equality. The caller can always show the two
// stored files in full when the alignment or DOM would be too large.
export type Line = {kind:'added'|'removed'|'context'; old?:number; current?:number; text:string}
const lines=(s:string)=>s.match(/[^\r\n]*(?:\r\n?|\n)|[^\r\n]+$/g) || []
export function lineDiff(previous:string,current:string) {
  if (previous.length + current.length > 128000) return null
  const a=lines(previous), b=lines(current)
  if (a.length+b.length>1600 || (a.length+1)*(b.length+1)>300000) return null
  const stride=b.length+1
  const lengths=new Uint16Array((a.length+1)*stride)
  // Longest common subsequence, choosing removals first on ties.
  for (let i=a.length-1;i>=0;i--) for (let j=b.length-1;j>=0;j--) {
    const k=i*stride+j
    lengths[k]=a[i]===b[j]?1+lengths[k+stride+1]:Math.max(lengths[k+stride],lengths[k+1])
  }
  const result:Line[]=[]
  let i=0, j=0, added=0, removed=0
  while (i<a.length || j<b.length) {
    const k=i*stride+j
    if (i<a.length && j<b.length && a[i]===b[j]) {
      result.push({kind:'context',old:i+1,current:j+1,text:a[i]})
      i++; j++
    } else if (j===b.length || (i<a.length && lengths[k+stride]>=lengths[k+1])) {
      result.push({kind:'removed',old:i+1,text:a[i]})
      removed++; i++
    } else {
      result.push({kind:'added',current:j+1,text:b[j]})
      added++; j++
    }
  }
  const blocks:{hidden:boolean; rows:Line[]}[]=[]
  let start=0
  while (start<result.length) {
    let end=start
    while (result[end]?.kind==='context') end++
    if (end>start) {
      const head=start===0?0:3, tail=end===result.length?0:3
      if (end-start>head+tail+2) {
        if (head) blocks.push({hidden:false,rows:result.slice(start,start+head)})
        blocks.push({hidden:true,rows:result.slice(start+head,end-tail)})
        if (tail) blocks.push({hidden:false,rows:result.slice(end-tail,end)})
      } else blocks.push({hidden:false,rows:result.slice(start,end)})
      start=end
    } else {
      while (end<result.length && result[end].kind!=='context') end++
      blocks.push({hidden:false,rows:result.slice(start,end)})
      start=end
    }
  }
  return {blocks,added,removed}
}
