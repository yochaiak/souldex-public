// "Rent is $900 and food is $300." names two prices. The Markdown extension
// shows everything between two dollar signs as a formula. As in Pandoc, the
// sign that ends a formula follows no space and is followed by no digit.
function prices(text:string){
  const signs=[...text.matchAll(/\\[\s\S]|\$+/gu)].filter(sign=>sign[0][0]==='$')
  let result='',from=0
  for(let i=0;i<signs.length;i++){
    if(signs[i][0]!=='$')continue
    const start=signs[i].index,next=signs[i+1]
    const inner=next?.[0]==='$'?text.slice(start+1,next.index):''
    const written=/\\[a-z]|[\^_]/iu.test(inner)
    if(inner.trim()&&!/\n\s*\n/u.test(inner)&&!/\d/u.test(text[next.index+1]??'')&&
      (written||(/^\s/u.test(inner)===/\s$/u.test(inner)&&!/^\s*\d[\d.,]*\s+\p{L}{2}/u.test(inner)))){i++;continue}
    result+=text.slice(from,start)+'\\$'
    from=start+1
  }
  return result+text.slice(from)
}

/** Models use both dollar signs and LaTeX brackets around formulas. Fenced and
 * inline code stays as it is. */
export function mathDelimiters(text:string){
  if(!/\\[([]|\$/u.test(text))return text
  const parts=text.split(/(^ {0,3}(?:\x60{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}(?:\x60{3,}|~{3,})[ \t]*$|(?![\s\S]))|\x60+[^\x60\n]*\x60+)/gm)
  return parts.map((part,i)=>i%2?part:prices(part)
    .replace(/\\\[(.*?)\\\]/gs,(_,s:string)=>'\n\n$$\n'+s+'\n$$\n\n')
    .replace(/\\\((.*?)\\\)/g,(_,s:string)=>'$'+s+'$')).join('')
}
