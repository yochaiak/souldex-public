// Verify the receipt before adding any values to a planning prompt, chart,
// export, SOUL history, or a visible answer. All counts stay lossless.
import type {DataPlan,DataReceipt,DataStep} from './dataTypes'
import {ocrWarning,textOnlyWarning} from './dataTypes'
import {verifySupplementalEvidence} from './dataPublicationStamp'
import {verifiedArticleField} from './dataArticleFields'

function requireResult(condition:unknown):asserts condition{
  if(!condition)throw Error('data_verification')
}

// Confirm that both references come from the one fully covered match. The
// title string itself is the indexed first-page excerpt, not a metadata value.
export function verifiedTitle(d:DataReceipt){
  const p=d.titleProof
  if(p===undefined)return
  const c=d.coverage
  const text=(value:unknown):value is string=>typeof value==='string'&&!!value.trim()&&
    Array.from(value).length<=512&&!/[\p{C}]/u.test(value.replace(/\r?\n|\t/gu,''))
  const normalized=(value:string)=>value.normalize('NFKC').trim().replace(/\s+/gu,' ')
  requireResult((d.plan.articleTitle===1||d.plan.articleField==='firstAuthor'||d.plan.articleField==='journal')&&d.plan.kind==='search'&&d.plan.table==='*'&&
    d.complete&&!d.ocrDocuments&&!d.approximate&&c?.matchedDocuments===1&&c.representedDocuments===1&&
    Number.isSafeInteger(p.heading)&&p.heading===d.citations.length-(d.articleFieldProof?.refs?.length??0)&&
    Number.isSafeInteger(p.passage)&&p.passage>0&&p.passage<p.heading)
  const heading=d.citations[p.heading-1],passage=d.citations[p.passage-1]
  requireResult(heading&&passage&&heading.id===passage.id&&heading.name===passage.name&&
    /\.pdf$/iu.test(heading.name)&&heading.section===1&&heading.passage===1&&
    /^page 1(?: · \+(?:[1-9]\d?|[1-4]\d{2}|50\d|51[0-2]))?$/u.test(heading.location)&&
    /^page [1-9]\d*(?: · \+\d+)?$/u.test(passage.location)&&
    !heading.ocr&&!passage.ocr&&text(heading.text))
  if(p.layout){
    const {marker,byline,affiliation,before,size,after}=p.layout
    requireResult(p.info===undefined&&p.xmp===undefined&&text(p.secondaryHeading)&&
      normalized(p.secondaryHeading)===normalized(heading.text)&&
      /^(?:(?:original )?research article|original article|review article|מאמר מחקר|מאמר מקורי|מאמר סקירה)$/iu.test(marker)&&
      text(byline)&&/^(?:authors?|מחברים?)\s*[:：]|\b(?:PhD|MD|DPhil|MSc|MPH|DDS|DVM)\b/iu.test(byline)&&
      text(affiliation)&&/^(?:department|school|faculty|institute|university|college)\b|^(?:המחלקה|בית הספר|הפקולטה|המכון|האוניברסיטה)(?:\s|$)/iu.test(affiliation)&&
      [before,size,after].every(n=>Number.isFinite(n)&&n>=4&&n<=96)&&size>=1.25*before&&size>=1.25*after)
  }else requireResult(text(p.info)&&!/\p{C}/u.test(p.info)&&normalized(heading.text)===normalized(p.info)&&
    (p.xmp!==undefined?p.xmp===p.info&&p.secondaryHeading===undefined:
      text(p.secondaryHeading)&&normalized(p.secondaryHeading)===normalized(p.info)))
  return {heading,passage}
}

// Count distinct source IDs, not excerpts. A query can cover scanned
// documents without selecting any of their passages for display.
export function verifyOcr(d:DataReceipt){
  verifySupplementalEvidence(d.citations,d.plan.comparison==='publication')
  const n=d.ocrDocuments
  const flagged=d.warnings.includes(ocrWarning)
  if(d.documentStats){
    requireResult(d.plan.kind==='overview'&&n===undefined&&flagged===!!d.documentStats.ocr&&
      (!flagged||!d.warnings.includes(textOnlyWarning))&&!d.citations.length)
    return
  }
  if(n===undefined&&!flagged&&d.citations.every(c=>c.ocr===undefined||c.ocr===false))return
  requireResult(d.coverage&&Number.isSafeInteger(n)&&n!==undefined&&n>0&&n<=d.coverage.documents&&
    flagged&&!d.warnings.includes(textOnlyWarning))
  const scanned=new Set<string>(),native=new Set<string>()
  for(const c of d.citations){
    requireResult(c.id&&(c.ocr===undefined||typeof c.ocr==='boolean'))
    if(c.ocr)scanned.add(c.id)
    else native.add(c.id)
  }
  requireResult(scanned.size<=n&&native.size<=d.coverage.documents-n&&
    [...scanned].every(id=>!native.has(id)))
}
function count(n:unknown){
  requireResult(typeof n==='string'&&/^(?:0|[1-9]\d{0,38})$/.test(n))
  return BigInt(n)
}

function samePlan(a:unknown,b:unknown):boolean{
  if(a===b)return true
  if(!a||!b||typeof a!=='object'||typeof b!=='object'||Array.isArray(a)!==Array.isArray(b))return false
  const keys=Object.keys(a).filter(k=>a[k as keyof typeof a]!==undefined)
  return keys.length===Object.keys(b).filter(k=>b[k as keyof typeof b]!==undefined).length&&
    keys.every(k=>Object.hasOwn(b,k)&&samePlan(a[k as keyof typeof a],b[k as keyof typeof b]))
}

function verifyMetrics(d:DataReceipt,matched:bigint){
  const {columns,rows,plan}=d
  if(!plan.metrics.length)return 0
  if(!plan.group.length)requireResult(rows.length===1)
  const counts=plan.metrics.filter(m=>['count','missing','distinct'].includes(m.op)).map(m=>{
    const label=m.op==='count'&&(!m.column||m.column==='*')?'count':m.op+'('+m.column+')'
    const column=columns.indexOf(label)
    requireResult(column>=plan.group.length)
    return {column,label}
  })
  if(!counts.length)return 0
  let checks=0
  const sums=new Map<string,bigint>()
  for(const row of rows){
    const fields=new Map(counts.map(({column,label})=>[label,count(row[column])]))
    const whole=plan.group.length?fields.get('count'):matched
    for(const [key,n] of fields){
      requireResult(n<=(whole??matched))
      sums.set(key,(sums.get(key)??0n)+n)
      if(key.startsWith('distinct(')){
        const valid=fields.get('count'+key.slice(8))
        if(valid!==undefined){requireResult(n<=valid);checks++}
      }
      if(!key.startsWith('count('))continue
      const missing=fields.get('missing'+key.slice(5))
      if(missing!==undefined&&whole!==undefined){
        if(n+missing!==whole)throw Error('data_coverage')
        checks++
      }
    }
  }
  for(const [label,total] of sums){
    requireResult(total<=matched)
    if(label==='count'&&!d.limited){requireResult(total===matched);checks++}
    if(label.startsWith('count(')&&!d.limited){
      const missing=sums.get('missing'+label.slice(5))
      if(missing!==undefined){
        if(total+missing!==matched)throw Error('data_coverage')
        if(plan.group.length)checks++
      }
    }
  }
  return checks
}

export class DataVerifier {
  private readonly sizes=new Map<string,string>()
  private operations=0
  private identities=0
  constructor(private readonly version:string,private readonly live:boolean){}

  private track(rows:DataStep['counts']){
    if(this.live)return
    for(const {id,rows:n} of rows){
      count(n)
      if(this.sizes.has(id)){
        if(this.sizes.get(id)!==n)throw Error('data_changed')
        this.identities++
      }
      this.sizes.set(id,n)
    }
  }
  resume(receipts:DataReceipt[]){
    for(const receipt of receipts){
      if(receipt.version!==this.version)throw Error('data_changed')
      for(const step of receipt.investigation?.steps??[])this.track(step.counts)
    }
    this.identities=0
  }
  verify(d:DataReceipt,plan:DataPlan){
    if(d.version!==this.version)throw Error('data_changed')
    requireResult(samePlan(plan,d.plan))
    const matched=count(d.matched),total=count(d.total)
    requireResult(matched<=total&&Array.isArray(d.columns)&&Array.isArray(d.rows)&&
      d.columns.every(x=>typeof x==='string')&&d.rows.every(row=>Array.isArray(row)&&
        row.length===d.columns.length&&row.every(v=>v===null||typeof v==='string'))&&
      typeof d.complete==='boolean'&&typeof d.limited==='boolean'&&typeof d.approximate==='boolean'&&
      Array.isArray(d.citations)&&Array.isArray(d.warnings))
    verifyOcr(d)
    if(d.manifestOnly!==undefined){
      requireResult(d.manifestOnly===true&&plan.inventory==='files'&&d.cached===false&&
        d.peakBytes===0&&!d.executionBudget&&d.manifestRead===undefined&&d.indexedFiles===undefined&&
        !d.indexBytes&&!d.citations.length&&!d.sources.length&&!d.approximate&&!d.coverage)
    }
    if(d.manifestRead!==undefined){
      requireResult(typeof d.manifestRead==='boolean'&&(d.manifestRead||d.cached===true))
    }
    if(plan.inventory==='files'){
      const formats=new Set<string>()
      let files=0n
      requireResult(plan.kind==='overview'&&!d.documentStats&&!d.limited&&d.rows.length&&
        d.columns.join(',')==='Format,Files,Bytes'&&matched===total)
      for(const [format,n,bytes] of d.rows){
        requireResult(format&&/^[a-z0-9]+$/.test(format)&&!formats.has(format)&&count(n)>0n&&count(bytes)>=0n)
        formats.add(format)
        files+=count(n)
      }
      requireResult(files===total)
      this.identities++
    }
    if(plan.inventory==='collection'||d.collectionOverview){
      const o=d.collectionOverview
      requireResult(plan.inventory==='collection'&&plan.kind==='overview'&&o&&!d.approximate&&!d.documentStats&&
        d.columns.join(',')==='ID,Source,Fields,Rows'&&matched===BigInt(d.rows.length)&&
        [o.files,o.tableFiles,o.inspectedTableFiles,o.tables,o.documents,o.selectedDocuments,o.readableDocuments]
          .every(n=>Number.isSafeInteger(n)&&n>=0)&&total===BigInt(o.tables)&&o.tableFiles>0&&o.documents>0&&o.tableFiles+o.documents===o.files&&
        o.inspectedTableFiles>0&&o.inspectedTableFiles<=Math.min(80,o.tableFiles)&&o.tables>=o.inspectedTableFiles&&
        o.selectedDocuments<=Math.min(6,o.documents)&&o.readableDocuments<=o.selectedDocuments&&
        d.rows.length===Math.min(40,o.tables)&&Array.isArray(o.schema)&&o.schema.length===d.rows.length&&
        Array.isArray(o.formats)&&(!d.complete||!d.limited))
      const formats=new Set<string>(),ids=new Set<string>()
      let files=0n
      for(const row of o.formats){
        requireResult(Array.isArray(row)&&row.length===3)
        const [ext,n,bytes]=row
        requireResult(/^[a-z0-9]+$/.test(ext)&&!formats.has(ext)&&count(n)>0n&&count(bytes)>=0n)
        formats.add(ext)
        files+=count(n)
      }
      requireResult(files===BigInt(o.files))
      for(const [i,[id,name,fields,rows]] of d.rows.entries()){
        const schema=o.schema[i]
        requireResult(id&&/^t\d+(?:_\d+)?$/.test(id)&&!ids.has(id)&&name&&count(fields)>0n&&count(rows)>=0n&&
          schema?.id===id&&Array.isArray(schema.columns)&&schema.columns.length<=8&&BigInt(schema.columns.length)<=count(fields)&&
          new Set(schema.columns.map(c=>c.name)).size===schema.columns.length&&schema.columns.every(c=>
            typeof c.name==='string'&&!!c.name&&typeof c.type==='string'&&!!c.type))
        ids.add(id)
        if(BigInt(schema.columns.length)<count(fields))requireResult(d.limited)
      }
      const coverage=d.coverage
      requireResult(o.readableDocuments===0?!coverage&&!d.citations.length:coverage&&
        coverage.documents===o.selectedDocuments&&coverage.matchedDocuments===o.readableDocuments&&
        coverage.matchedPassages===coverage.passages&&new Set(d.citations.map(c=>c.id)).size===coverage.representedDocuments&&
        new Set(d.citations.map(c=>c.id+'/'+c.section)).size===coverage.representedSections&&
        d.citations.every(c=>/^t\d+$/.test(c.id)&&!ids.has(c.id)&&c.name&&c.text&&c.location&&
          Number.isSafeInteger(c.section)&&c.section!>0&&Number.isSafeInteger(c.passage)&&c.passage!>0))
      if(o.inspectedTableFiles<o.tableFiles||d.rows.length<o.tables||o.selectedDocuments<o.documents||
        o.readableDocuments<o.selectedDocuments||coverage&&(coverage.representedDocuments<coverage.matchedDocuments||
          coverage.representedSections<coverage.sections))requireResult(d.limited&&!d.complete)
      this.identities+=2
    }
    if(d.documentStats||plan.inventory==='documents'){
      const s=d.documentStats
      requireResult(s&&[s.files,s.readable,s.excluded,s.ocr,s.passages,s.sections,d.indexedFiles]
        .every(n=>Number.isSafeInteger(n)&&n!>=0)&&s.readable+s.excluded===s.files&&s.ocr<=s.readable&&
        s.readable<=s.sections&&s.sections<=s.passages&&(!s.excluded||!d.complete)&&
        d.indexedFiles!<=s.files&&(!d.cached||!d.indexedFiles)&&matched===BigInt(d.rows.length)&&
        total>=BigInt(s.readable)&&d.limited===(matched<total)&&matched===(total<80n?total:80n))
      if(plan.inventory==='documents'||d.columns[0]==='ID'){
        const ids=new Set<string>()
        let shown=0n
        requireResult(d.columns.join(',')==='ID,Source,Passages'&&total===BigInt(s.readable))
        for(const [id,name,n] of d.rows){
          requireResult(id&&/^t\d+$/.test(id)&&!ids.has(id)&&name&&count(n)>0n)
          ids.add(id)
          shown+=count(n)
        }
        requireResult(d.limited?shown<BigInt(s.passages):shown===BigInt(s.passages))
      }else requireResult(d.columns.join(',')==='Source,Fields,Records'&&total>BigInt(s.readable)&&
        d.rows.every(([name,fields,records])=>name&&count(fields)>0n&&count(records)>=0n))
      this.identities+=2
    }
    if(plan.kind==='investigate'){
      requireResult(BigInt(d.rows.length)===matched&&(matched===total||d.limited)&&
        !!d.counts?.length&&new Set(d.counts.map(t=>t.id)).size===d.counts.length&&
        d.counts.every(t=>plan.tables?.includes(t.id)))
      this.track(d.counts)
      if(d.programMode){
        const n=count(d.inputRows)
        requireResult(!!plan.program?.trim())
        if(d.programMode==='stream'){
          const batches=d.batches
          requireResult(typeof batches==='number'&&Number.isSafeInteger(batches)&&batches>=0&&
            BigInt(batches)<=n&&n<=BigInt(batches)*1024n)
        }
      }
    }
    if(plan.kind==='query')this.identities+=verifyMetrics(d,matched)
    const c=d.coverage
    if(plan.articleTitle!==undefined||plan.articleField!==undefined||d.titleProof!==undefined||d.articleFieldProof!==undefined){
      requireResult((plan.articleTitle===1&&plan.articleField===undefined||
        plan.articleTitle===undefined&&(plan.articleField==='firstAuthor'||plan.articleField==='journal'))&&
        plan.kind==='search'&&plan.table==='*'&&/^"[^"\r\n]{1,512}"$/u.test(plan.terms)&&!plan.filters.length&&!plan.comparison)
      const title=verifiedTitle(d)
      if(title)this.identities++
      if(d.articleFieldProof){
        requireResult(title)
        if(verifiedArticleField(d,title.heading))this.identities++
      }
    }
    if(plan.comparison==='publication'){
      requireResult(plan.kind==='search'&&plan.table==='*'&&!plan.filters.length&&
        /^"[^"\r\n]{1,512}" OR "[^"\r\n]{1,512}"$/u.test(plan.terms)&&c&&d.phraseDocuments&&
        d.citations.filter(ref=>ref.headingMatch).length<=d.phraseDocuments.filter(n=>n===1).length)
      this.identities++
    }
    if(plan.comparison==='frequency'||d.frequency){
      const f=d.frequency
      requireResult(plan.comparison==='frequency'&&plan.kind==='search'&&plan.table==='*'&&!plan.filters.length&&
        c&&f&&!d.overlap&&!d.phraseDocuments&&!d.limited&&!d.approximate&&d.indexedFiles!==undefined&&
        Number.isSafeInteger(f.readable)&&f.readable>0&&f.readable>=c.matchedDocuments&&f.readable<=c.documents&&
        f.readable<=c.sections&&c.sections<=c.passages&&(!d.ocrDocuments||d.ocrDocuments<=f.readable)&&
        (!d.complete||f.readable===c.documents)&&Number.isInteger(f.readers)&&f.readers>=1&&f.readers<=4&&
        (d.cached||!d.executionBudget||f.readers<=d.executionBudget.threads)&&
        Array.isArray(f.counts)&&Array.isArray(f.refs)&&f.refs.length===f.counts.length&&
        f.counts.length>=f.readers&&f.counts.length<=48&&d.rows.length===f.counts.length+1&&
        d.columns.join(',')==='Distinct phrases,Documents'&&Array.isArray(d.parameters)&&
        d.parameters.length===f.counts.length&&d.parameters.every(p=>typeof p==='string'&&/^"[^"]+"$/.test(p)))
      requireResult(Array.isArray(f.byMatches)&&f.byMatches.length===f.counts.length)
      const perBin=Array<number>(f.counts.length).fill(0)
      for(const [i,bins] of f.byMatches.entries()){
        requireResult(Array.isArray(bins)&&bins.length===f.counts.length)
        let marginal=0
        for(const [j,n] of bins.entries()){
          requireResult(Number.isSafeInteger(n)&&n>=0&&n<=Number(d.rows[j+1][1]))
          marginal+=n
          perBin[j]+=n
        }
        requireResult(marginal===f.counts[i])
      }
      let population=0,hits=0
      for(const [i,[bin,amount]] of d.rows.entries()){
        requireResult(bin===String(i)&&count(amount)<=BigInt(f.readable)&&(!i||perBin[i-1]===i*Number(amount)))
        population+=Number(amount)
        hits+=i*Number(amount)
      }
      requireResult(population===f.readable&&population-Number(d.rows[0][1])===c.matchedDocuments&&
        f.counts.every((n,i)=>Number.isSafeInteger(n)&&n>=Number(d.rows.at(-1)![1])&&n<=c.matchedDocuments&&
          (n?Number.isInteger(f.refs[i])&&f.refs[i]!>0&&!!d.citations[f.refs[i]!-1]:f.refs[i]===null))&&
        f.counts.reduce((a,b)=>a+b,0)===hits&&new Set(f.refs.filter(Boolean)).size===d.citations.length)
      if(Number(d.rows.at(-1)![1]))requireResult(new Set(f.refs.map(r=>d.citations[r!-1].id)).size===1)
      this.identities+=3+2*f.counts.length
    }
    if(d.phraseDocuments!==undefined){
      const n=d.phraseDocuments
      requireResult(c&&plan.kind==='search'&&Array.isArray(n)&&n.length===2&&
        n.every(x=>Number.isSafeInteger(x)&&x>=0&&x<=c.matchedDocuments)&&
        n[0]+n[1]>=c.matchedDocuments&&(!d.overlap||d.overlap.left===n[0]&&d.overlap.right===n[1]))
      this.identities++
    }
    if(plan.comparison==='overlap'||d.overlap!==undefined){
      const o=d.overlap
      requireResult(plan.comparison==='overlap'&&plan.kind==='search'&&!plan.filters.length&&o&&c&&
        [o.left,o.right,o.both,o.leftOnly,o.rightOnly].every(x=>Number.isSafeInteger(x)&&x>=0&&x<=c.documents)&&
        o.leftOnly+o.both===o.left&&o.rightOnly+o.both===o.right&&o.left+o.rightOnly===c.matchedDocuments)
      this.identities+=3
    }
    if(d.indexedFiles!==undefined&&!d.documentStats){
      requireResult(c&&Number.isSafeInteger(d.indexedFiles)&&d.indexedFiles>=0&&d.indexedFiles<=c.documents&&
        (!d.cached||!d.indexedFiles)&&c.matchedDocuments<=c.matchedPassages)
      const names=new Map<string,string>(),sections=new Set<string>()
      for(const ref of d.citations){
        requireResult(/^t\d+$/.test(ref.id)&&ref.name&&ref.text&&ref.location&&
          Number.isSafeInteger(ref.section)&&ref.section!>0&&Number.isSafeInteger(ref.passage)&&ref.passage!>0&&
          (!names.has(ref.id)||names.get(ref.id)===ref.name))
        names.set(ref.id,ref.name)
        sections.add(ref.id+'/'+ref.section)
      }
      requireResult(names.size===c.representedDocuments&&sections.size===c.representedSections&&
        (!c.matchedPassages||names.size>0)&&(!names.size||c.matchedPassages>0))
      this.identities+=2
    }
    if(c){
      requireResult(Object.values(c).every(n=>Number.isSafeInteger(n)&&n>=0)&&
        c.representedDocuments<=c.matchedDocuments&&c.matchedDocuments<=c.documents&&
        c.representedSections<=c.sections&&c.matchedPassages<=c.passages&&
        c.representedDocuments<=d.citations.length&&c.representedSections<=d.citations.length)
      if(plan.kind==='summary'||plan.kind==='search')
        requireResult(BigInt(c.passages)===total&&BigInt(c.matchedPassages)===matched)
    }
    this.operations++
  }
  summary(){
    return {operations:this.operations,sourceTables:this.sizes.size,identities:this.identities}
  }
}
