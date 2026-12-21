import { ChevronDown, CircleAlert } from 'lucide-react'
import { Fragment } from 'react'
import type { Locale, Runtime } from './engine'
import './memorySnapshot.css'

const labels={
  en:{
    title:'Memory snapshot', free:'Free', backed:'File-backed', wired:'Wired', compressed:'Compressor storage',
    estimate:'Estimated gaps for model loading', available:'Free + file-backed', occupied:'Wired + compressor',
    overlap:'The targets overlap. Do not add the gaps. A zero gap does not guarantee a successful load.',
    cache:'The shared file cache may only be partly reclaimable.',
    elevated:'Memory pressure is elevated',unknown:'Memory pressure reading unavailable',
    separate:'The two gaps overlap. Do not add them.',guard:'The memory guard may stop this run.',
  },
  he:{
    title:'תמונת מצב הזיכרון', free:'פנוי', backed:'מגובה בקבצים', wired:'נעול', compressed:'אחסון פיזי של זיכרון דחוס',
    estimate:'אומדן הפערים לטעינת המודל', available:'פנוי ומגובה בקבצים', occupied:'נעול ואחסון דחוס',
    overlap:'היעדים חופפים, לכן אין לחבר את הפערים. גם פער אפס אינו מבטיח שהטעינה תצליח.',
    cache:'ייתכן שאפשר לפנות רק חלק ממטמון הקבצים המשותף.',
    elevated:'לחץ הזיכרון גבוה',unknown:'מדידת לחץ הזיכרון אינה זמינה',
    separate:'הפערים חופפים. אין לחבר אותם.',guard:'מנגנון ההגנה על הזיכרון עשוי לעצור את ההרצה.',
  },
}
const GiB=2**30
const format=new Intl.NumberFormat('en-US',{maximumFractionDigits:2})
const capacity=(bytes:number)=>format.format(bytes/GiB)+' GiB'
const gap=(bytes:number)=>format.format(Math.ceil(Math.max(0,bytes)/2**20))+' MiB'

type Host=NonNullable<Runtime['host']>
type Props={host:Host;locale:Locale}
type Gap={metric:'available'|'occupied';target:string;bytes:number}

// These overlapping targets were measured on the 24 GiB Mac only.
// Display them independently and never use them to authorize a run.
function loadingGaps({memory_bytes,pages:p}:Host):Gap[]{
  if(memory_bytes!==24*GiB||!p)return []
  const minimum=10*GiB, maximum=7*GiB
  return [
    {metric:'available',target:'≥ '+capacity(minimum),bytes:minimum-p.free-p.file_backed},
    {metric:'occupied',target:'≤ '+capacity(maximum),bytes:p.wired+p.compressed-maximum},
  ]
}

function GapRows({gaps,locale}:{gaps:Gap[];locale:Locale}){
  const t=labels[locale]
  return <dl className="memoryGaps" aria-label={t.estimate}>
    {gaps.map(({metric,target,bytes})=><Fragment key={metric}>
      <dt>{t[metric]} <bdi dir="ltr">{target}</bdi></dt><dd dir="ltr">{gap(bytes)}</dd>
    </Fragment>)}
  </dl>
}

export function MemoryAdvisory({host,locale}:Props){
  const gaps=loadingGaps(host).filter(row=>row.bytes>0)
  const {pressure}=host
  if(pressure==='normal'&&!gaps.length)return null
  const t=labels[locale]
  return <div className="memoryAdvisory" role="status">
    <strong><CircleAlert size={16} aria-hidden/>{pressure==='normal'?t.estimate:t[pressure]}</strong>
    {!!gaps.length&&<>
      {pressure!=='normal'&&<p>{t.estimate}</p>}
      <GapRows gaps={gaps} locale={locale}/>
    </>}
    <p>{gaps.length>1&&t.separate+' '}{t.guard}</p>
  </div>
}

export function MemorySnapshot({host,locale}:Props) {
  const p=host.pages
  if(!p)return null
  const t=labels[locale]
  const gaps=loadingGaps(host)
  return <details className="memorySnapshot">
    <summary><strong>{t.title}</strong><ChevronDown size={15} aria-hidden/></summary>
    <div>
      <dl>
        <dt>{t.free}</dt><dd dir="ltr">{capacity(p.free)}</dd>
        <dt>{t.backed}</dt><dd dir="ltr">{capacity(p.file_backed)}</dd>
        <dt>{t.wired}</dt><dd dir="ltr">{capacity(p.wired)}</dd>
        <dt>{t.compressed}</dt><dd dir="ltr">{capacity(p.compressed)}</dd>
      </dl>
      <p>{t.cache}</p>
      {!!gaps.length&&<>
        <h4>{t.estimate}</h4>
        <GapRows gaps={gaps} locale={locale}/>
        <p>{t.overlap}</p>
      </>}
    </div>
  </details>
}
