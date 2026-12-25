// A Word or PowerPoint file with its own layout is changed with literal commands:
// Replace "Dana Levi" with "Noa Cohen"; Replace "Dana is" with "Noa is". Such a
// command changes every place with these words, so a wording that also stands in
// another place takes neighbouring words with it.

type Span={start:number,end:number}
type Piece=Span&{now:string}

/** Where the new wordings stand in this line. `next` is the same line with them. */
function pieces(line:string,next:string,pairs:{was:string,now:string}[],from:number):Piece[]|undefined{
  const dead=new Set<string>()
  const walk=(i:number,j:number):Piece[]|undefined=>{
    if(dead.has(i+','+j))return
    for(let a=i,b=j;;a++,b++){
      for(const {was,now} of pairs)if(line.startsWith(was,a)&&next.startsWith(now,b)){
        const rest=walk(a+was.length,b+now.length)
        if(rest)return [{start:from+a,end:from+a+was.length,now},...rest]
      }
      if(a===line.length&&b===next.length)return []
      if(a===line.length||b===next.length||line[a]!==next[b])break
    }
    dead.add(i+','+j)
  }
  return walk(0,0)
}

/** From 1,800 ש"ח to 2,500 ש"ח only the number changes, and a quotation mark cannot be part of a command. */
function withoutQuotes({was,now}:{was:string,now:string}){
  if(!/["“”״]/u.test(was+now))return {was,now}
  let head=0,tail=0
  while(head<was.length&&was[head]===now[head])head++
  while(head&&/[\p{L}\p{M}\p{N}]/u.test(was[head-1]))head--
  while(tail<Math.min(was.length,now.length)-head&&was.at(-1-tail)===now.at(-1-tail))tail++
  while(tail&&/[\p{L}\p{M}\p{N}]/u.test(was.at(-tail)!))tail--
  return {was:was.slice(head,was.length-tail),now:now.slice(head,now.length-tail)}
}

/** The command that turns `before` into exactly `after`, or nothing. `pairs` are the old and the new wordings. */
export function literalCommand(before:string,after:string,pairs:{was:string,now:string}[]):string|undefined{
  const old=before.split('\n'),next=after.split('\n'),known=pairs.map(withoutQuotes).filter(pair=>pair.was&&pair.was!==pair.now).sort((a,b)=>b.was.length-a.was.length),all:Piece[]=[]
  if(old.length!==next.length||before===after)return
  let from=0
  for(const [n,line] of old.entries()){
    const found=line===next[n]?[]:pieces(line,next[n],known,from)
    if(!found)return
    all.push(...found);from+=line.length+1
  }
  if(all.length>200)return
  // This part of the text with its changes, or nothing when a change is cut in two.
  const written=(part:Span)=>{
    let text='',at=part.start
    for(const piece of all){
      if(piece.end<=part.start||piece.start>=part.end)continue
      if(piece.start<part.start||piece.end>part.end)return
      text+=before.slice(at,piece.start)+piece.now;at=piece.end
    }
    return text+before.slice(at,part.end)
  }
  const taken:Span[]=[],edits:string[]=[]
  for(const piece of all){
    if(taken.some(span=>span.start<=piece.start&&span.end>=piece.end))continue
    // A table cell or a line ends at a tab or a line break, and a command cannot go beyond it.
    const start=Math.max(before.lastIndexOf('\n',piece.start-1),before.lastIndexOf('\t',piece.start-1))+1,rest=before.slice(piece.end).search(/[\t\n]/u),words=[...before.slice(start,rest<0?undefined:piece.end+rest).matchAll(/\S+/gu)].map(m=>({start:start+m.index,end:start+m.index+m[0].length}))
    const first=words.findIndex(word=>word.end>piece.start),last=words.filter(word=>word.start<piece.end).length-1,parts:Span[]=[piece]
    for(let left=0;left<=Math.min(6,first);left++)for(let right=0;right<=6&&last+right<words.length;right++)parts.push({start:words[first-left].start,end:words[last+right].end})
    // "Ms. Levi" is better than "Levi. Tom", which goes into the next sentence.
    const cost=(part:Span)=>part.end-part.start+(/[^\s.]{3}[.!?:;,]\s/u.test(before.slice(part.start,part.end))?1000:0)
    const found=[piece,...parts.slice(1).sort((a,b)=>cost(a)-cost(b))].find(part=>{
      const find=before.slice(part.start,part.end),now=written(part),places:Span[]=[]
      if(!now||/["“”״\p{Cc}]/u.test(find+now))return false
      for(let at=before.indexOf(find);at>=0;at=before.indexOf(find,at+find.length))places.push({start:at,end:at+find.length})
      if(places.some(place=>written(place)!==now||taken.some(span=>span.start<place.end&&span.end>place.start)))return false
      taken.push(...places);edits.push('Replace "'+find+'" with "'+now+'"')
      return true
    })
    if(!found)return
  }
  taken.sort((a,b)=>a.start-b.start)
  let text='',at=0
  for(const span of taken){text+=before.slice(at,span.start)+written(span);at=span.end}
  const command=edits.join('; ')
  return text+before.slice(at)===after&&edits.length<=16&&new TextEncoder().encode(command).length<8000?command:undefined
}
