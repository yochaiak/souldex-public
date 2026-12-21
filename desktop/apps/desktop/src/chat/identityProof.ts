// Bounded exact polynomial identity verification. ASTs are built from authored
// syntax, never evaluated as host code. Learned points can only propose a new
// independent calculation, and cannot establish a universal equality.
export type Expr={kind:'number',value:bigint}|{kind:'variable',index:number}|{kind:'neg',value:Expr}|{kind:'add'|'sub'|'mul',left:Expr,right:Expr}|{kind:'pow',base:Expr,exponent:number}
type Term={value:Expr,coefficient:bigint}
export type Identity={left:Expr,right:Expr,variables:string[],nodes:number,degree:number,context:string,expression:string,terms:Term[],potential:number,preparationOps:number}
export type Point=number[]
export type Probe={point:Point,unequal:boolean}
export type Proof={kind:'identity'|'counterexample',point?:Point,values?:[string,string],probes:Probe[],work:{evaluations:number,coefficientOps:number,structureOps:number,terms:number,peakTerms:number}}
const MAX_NODES=128, MAX_DEGREE=24, MAX_VARIABLES=4, MAX_TERMS=4096, MAX_BITS=512
const MAX_VALUE=1n<<BigInt(MAX_BITS-1)
const limit=(n:bigint)=>{if(n<=-MAX_VALUE||n>=MAX_VALUE)throw Error('identity bound');return n}

// Commutative and associative operation keys let the ordinary verifier
// cancel common exact addends before coefficient expansion and memoize
// repeated subexpressions. No supplied target family or sampled equality
// can take the place of an exact structural match.
function structuralKey(e:Expr,cache:WeakMap<Expr,string>,count:()=>void):string{
  const prior=cache.get(e);if(prior!==undefined)return prior
  count();let value:string
  switch(e.kind){
    case 'number':value='#'+e.value;break
    case 'variable':value='v'+e.index;break
    case 'neg':value='neg('+structuralKey(e.value,cache,count)+')';break
    case 'pow':value='pow('+structuralKey(e.base,cache,count)+','+e.exponent+')';break
    case 'sub':value='sub('+structuralKey(e.left,cache,count)+','+structuralKey(e.right,cache,count)+')';break
    default:{
      const args:string[]=[]
      const collect=(x:Expr)=>{if(x.kind===e.kind){count();collect(x.left);collect(x.right)}else args.push(structuralKey(x,cache,count))}
      collect(e);value=e.kind+'('+args.sort().join(',')+')'
    }
  }
  cache.set(e,value);return value
}
function residual(left:Expr,right:Expr,count:()=>void){
  const cache=new WeakMap<Expr,string>(),terms=new Map<string,Term>()
  function add(e:Expr,sign:bigint){
    count()
    if(e.kind==='add'||e.kind==='sub'){add(e.left,sign);add(e.right,e.kind==='add'?sign:-sign);return}
    if(e.kind==='neg'){add(e.value,-sign);return}
    const key=structuralKey(e,cache,count),prior=terms.get(key)
    const coefficient=(prior?.coefficient??0n)+sign
    if(coefficient===0n)terms.delete(key);else terms.set(key,{value:e,coefficient})
  }
  add(left,1n);add(right,-1n);return [...terms.values()]
}

// Mathematical syntax has a narrower grammar than conversational language.
// Allow mathematical spacing and conventional products, never functions,
// division, inequalities, domains restricted by assumptions or side effects.
export function parseIdentity(expression:string):Identity|undefined{
  if(expression.length>450||/\d\s+\d/u.test(expression))return
  const text=expression.trim().replace(/^\$\$?|\$\$?$/gu,'').replace(/\\(?:left|right)(?=[()])/gu,'')
    .replace(/\\(?:cdot|times)|[×·]/gu,'*').replace(/−/gu,'-').replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]+/gu,digits=>'^'+[...digits].map(d=>'⁰¹²³⁴⁵⁶⁷⁸⁹'.indexOf(d)).join('')).replace(/\s+/gu,'')
  if(!/^[A-Za-z0-9+*()^=\-]+$/u.test(text)||/[A-Za-z]{2,}|[A-Za-z]\(/u.test(text)||/[eiEI]/u.test(text)||text.split('=').length!==2)return
  const variables:string[]=[],tokens=text.match(/\d+|[A-Za-z]|[-+*()^=]/gu)??[]
  let pos=0,nodes=0,depth=0
  const make=<T extends Expr>(node:T):T=>{if(++nodes>MAX_NODES)throw Error('identity nodes');return node}
  function atom():Expr{
    if(++depth>32)throw Error('identity depth')
    const token=tokens[pos++]
    let value:Expr
    if(token==='('){value=sum();if(tokens[pos++]!==')')throw Error('identity parenthesis')}
    else if(token&&/^\d{1,28}$/u.test(token))value=make({kind:'number',value:BigInt(token)})
    else if(token&&/^[A-Za-z]$/u.test(token)){
      if(!variables.includes(token))variables.push(token)
      if(variables.length>MAX_VARIABLES)throw Error('identity variables')
      value=make({kind:'variable',index:variables.indexOf(token)})
    }else throw Error('identity atom')
    depth--;return value
  }
  function power():Expr{
    const base=atom()
    if(tokens[pos]!=='^')return base
    pos++;const raw=tokens[pos++]
    if(!raw||!/^\d$/u.test(raw)||Number(raw)>8)throw Error('identity exponent')
    return make({kind:'pow',base,exponent:Number(raw)})
  }
  function unary():Expr{
    if(tokens[pos]==='-'){pos++;return make({kind:'neg',value:unary()})}
    if(tokens[pos]==='+'){pos++;return unary()}
    return power()
  }
  function product():Expr{
    let value=unary()
    while(tokens[pos]==='*'||tokens[pos]==='('||/^[A-Za-z]$/u.test(tokens[pos]??'')){
      if(tokens[pos]==='*')pos++
      value=make({kind:'mul',left:value,right:unary()})
    }
    return value
  }
  function sum():Expr{
    let value=product()
    while(tokens[pos]==='+'||tokens[pos]==='-'){
      const kind=tokens[pos++]==='+'?'add':'sub'
      value=make({kind,left:value,right:product()})
    }
    return value
  }
  function degree(e:Expr):number{
    switch(e.kind){case 'number':return 0;case 'variable':return 1;case 'neg':return degree(e.value);case 'pow':return e.exponent*degree(e.base);case 'mul':return degree(e.left)+degree(e.right);default:return Math.max(degree(e.left),degree(e.right))}
  }
  // Shape is acquired from the actual parsed operation tree and variable role.
  // It erases numerical coefficient values and the user's variable names.
  function shape(e:Expr):string{
    switch(e.kind){case 'number':return '#';case 'variable':return 'v'+e.index;case 'neg':return '-'+shape(e.value);case 'pow':return '('+shape(e.base)+')^'+e.exponent;default:return '('+shape(e.left)+({add:'+',sub:'-',mul:'*'}[e.kind])+shape(e.right)+')'}
  }
  try{
    const left=sum();if(tokens[pos++]!=='=')return
    const right=sum();if(pos!==tokens.length||!variables.length)return
    const d=Math.max(degree(left),degree(right));if(d>MAX_DEGREE)return
    let preparationOps=0
    const terms=residual(left,right,()=>preparationOps++)
    const effective=new Set<number>()
    function collect(e:Expr){
      if(e.kind==='variable')effective.add(e.index)
      else if(e.kind==='neg')collect(e.value)
      else if(e.kind==='pow')collect(e.base)
      else if(e.kind==='mul'||e.kind==='sub'||e.kind==='add'){collect(e.left);collect(e.right)}
    }
    for(const term of terms)collect(term.value)
    const residualDegree=Math.max(0,...terms.map(t=>degree(t.value)))
    let potential=1
    for(let i=1;i<=effective.size;i++)potential=potential*(residualDegree+i)/i
    return {left,right,variables,nodes,degree:residualDegree,context:terms.map(t=>String(t.coefficient)+'*'+shape(t.value)).sort().join('+'),expression:text,terms,potential,preparationOps}
  }catch{return undefined}
}

// Gate direct execution on an explicitly requested universal identity. A
// bare equation, a conditional, a solve request or arbitrary prose keeps
// its original interpretation in the native calculator or chat.
export function identityQuestion(question:string):Identity|undefined{
  if(question.length>600)return
  const q=question.trim().replace(/[?？\s]+$/u,'')
  const patterns=[
    /^(?:(?:please )?(?:check|verify|test|prove|disprove) (?:whether )?(?:the )?(?:polynomial )?identity\s*[:：]\s*)(.+)$/iu,
    /^is\s+(.+?)\s+(?:a valid |a polynomial |an |a )identity(?:\s+for all (?:real |integer )?(?:variables|values))?$/iu,
     /^(?:is|does) the (?:polynomial )?identity\s+(.+?)\s+(?:hold|true)(?:\s+for all (?:real |integer )?(?:variables|values))?$/iu,
    /^(?:is|does)\s+(.+?)\s+(?:hold|true)\s+for (?:all|every) (?:real |integer )?(?:variables|values)$/iu,
    /^(?:האם\s+)?(.+?)\s+(?:היא|הינו|הוא)\s+זהות(?:\s+לכל (?:ערכי )?המשתנים)?$/u,
    /^(?:בדוק|בדקי|אמת|אמתִי|הוכח|הוכיחי)\s+(?:את\s+)?(?:הזהות|זהות)\s*[:：]\s*(.+)$/u
  ]
  for(const pattern of patterns){const m=q.match(pattern);if(m)return parseIdentity(m[1])}
}

function value(e:Expr,point:Point,work?:Proof['work']):bigint{
  if(work)work.evaluations++
  switch(e.kind){
    case 'number':return e.value
    case 'variable':return BigInt(point[e.index])
    case 'neg':return limit(-value(e.value,point,work))
    case 'pow':return e.exponent===0?1n:limit(value(e.base,point,work)**BigInt(e.exponent))
    case 'add':return limit(value(e.left,point,work)+value(e.right,point,work))
    case 'sub':return limit(value(e.left,point,work)-value(e.right,point,work))
    case 'mul':return limit(value(e.left,point,work)*value(e.right,point,work))
  }
}
export function validPoint(point:unknown,n:number):point is Point{
  return Array.isArray(point)&&point.length===n&&point.every(x=>Number.isInteger(x)&&Math.abs(x)<=MAX_DEGREE)
}
export function probe(identity:Identity,point:Point,work?:Proof['work']):[bigint,bigint]|undefined{
  if(!validPoint(point,identity.variables.length))return
  try{return [value(identity.left,point,work),value(identity.right,point,work)]}catch{return undefined}
}

// Base-32 exponents pack four variables into a 20-bit monomial key. The
// enforced total degree <32 makes monomial key addition carry-free.
type Polynomial=Map<number,bigint>
const zero=()=>new Map<number,bigint>()
const constant=(x:bigint)=>x===0n?zero():new Map([[0,x]])
function put(out:Polynomial,key:number,coefficient:bigint,work:Proof['work']){
  work.coefficientOps++
  const c=limit((out.get(key)??0n)+coefficient)
  if(c===0n)out.delete(key);else out.set(key,c)
  work.peakTerms=Math.max(work.peakTerms,out.size)
  if(out.size>MAX_TERMS||work.coefficientOps>200000)throw Error('identity work')
}
function combine(a:Polynomial,b:Polynomial,sign:bigint,work:Proof['work']){
  const out=new Map(a)
  for(const [key,c] of b)put(out,key,sign*c,work)
  return out
}
function multiply(a:Polynomial,b:Polynomial,work:Proof['work']){
  const out=zero()
  for(const [x,p] of a)for(const [y,q] of b)put(out,x+y,limit(p*q),work)
  return out
}
function expand(e:Expr,work:Proof['work'],memo:Map<string,Polynomial>,keys:WeakMap<Expr,string>):Polynomial{
  const key=structuralKey(e,keys,()=>work.structureOps++),prior=memo.get(key)
  if(prior)return prior
  const compute=():Polynomial=>{switch(e.kind){
    case 'number':return constant(e.value)
    case 'variable':return new Map([[1<<(5*e.index),1n]])
    case 'neg':return combine(zero(),expand(e.value,work,memo,keys),-1n,work)
    case 'add':case 'sub':return combine(expand(e.left,work,memo,keys),expand(e.right,work,memo,keys),e.kind==='add'?1n:-1n,work)
    case 'mul':return multiply(expand(e.left,work,memo,keys),expand(e.right,work,memo,keys),work)
    case 'pow':{
      if(e.exponent===0)return constant(1n)
      let out=constant(1n),base=expand(e.base,work,memo,keys),k=e.exponent
      while(k){if(k%2)out=multiply(out,base,work);k=Math.floor(k/2);if(k)base=multiply(base,base,work)}
      return out
    }
  }}
  const out=compute();memo.set(key,out);return out
}
// Construct a separating assignment by preserving a nonzero polynomial
// under successive substitutions. A polynomial of degree d over Q cannot
// have d+1 distinct roots, so one of 0..d preserves a nonzero coefficient.
function counterexample(p:Polynomial,n:number,work:Proof['work']):Point{
  const point:Point=[]
  for(let i=0;i<n;i++){
    const shift=5*i,degree=Math.max(0,...[...p.keys()].map(key=>(key>>shift)&31))
    let found=false
    for(let a=0;a<=degree;a++){
      const next=zero()
      for(const [key,c] of p){const exp=(key>>shift)&31;put(next,key-(exp<<shift),limit(c*BigInt(a)**BigInt(exp)),work)}
      if(next.size){point.push(a);p=next;found=true;break}
    }
    if(!found)throw Error('identity invariant')
  }
  return point
}

export type IdentityProgress={work:Proof['work'],probes:Probe[]}
export function proofProgress(identity:Identity):IdentityProgress{
  return {work:{evaluations:0,coefficientOps:0,structureOps:identity.preparationOps,terms:0,peakTerms:0},probes:[]}
}
export function tryIdentityPoints(identity:Identity,points:readonly Point[],progress:IdentityProgress):Proof|undefined{
  const {work,probes}=progress,seen=new Set(probes.map(p=>p.point.join(',')))
  for(const point of points){
    if(probes.length>=4)break
    if(!validPoint(point,identity.variables.length)||seen.has(point.join(',')))continue
    seen.add(point.join(','))
    const result=probe(identity,point,work);if(!result)continue
    const unequal=result[0]!==result[1];probes.push({point:[...point],unequal})
    if(unequal)return {kind:'counterexample',point:[...point],values:result.map(String) as [string,string],probes,work}
  }
}
export function proveIdentity(identity:Identity,points:readonly Point[]=[],progress=proofProgress(identity)):Proof|undefined{
  const {work,probes}=progress
  try{
    const found=tryIdentityPoints(identity,points,progress)
    if(found)return found
    const seen=new Set(probes.map(p=>p.point.join(',')))
    const diff=zero(),memo=new Map<string,Polynomial>(),keys=new WeakMap<Expr,string>()
    for(const term of identity.terms)for(const [k,c] of expand(term.value,work,memo,keys))put(diff,k,limit(term.coefficient*c),work)
    work.terms=diff.size
    if(!diff.size)return {kind:'identity',probes,work}
    const point=counterexample(diff,identity.variables.length,work),result=probe(identity,point,work)
    if(!result||result[0]===result[1])return
    if(!seen.has(point.join(',')))probes.push({point,unequal:true})
    return {kind:'counterexample',point,values:result.map(String) as [string,string],probes,work}
  }catch{return undefined}
}
