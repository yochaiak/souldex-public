import {useEffect,useState} from 'react'
import {dataJob} from './dataBridge'
import {uid} from './tools'
import type {DataAction} from './dataTypes'
import type {Locale} from './kinds'

type Limits={indexWorkspace:boolean,quotaBytes:number|null,reserveBytes:number}
type Props={locale:Locale,owner?:string,apply:(action:DataAction)=>Promise<void>}

export function IndexWorkspace({locale,owner,apply}:Props){
  const [expanded,setExpanded]=useState(false)
  const [status,update]=useState<Limits|null>()
  const t=(en:string,he:string)=>locale==='he'?he:en
  useEffect(()=>{
    if(!expanded)return
    const controller=new AbortController()
    update(undefined)
    void dataJob<Limits>(owner??uid(),{op:'workspace_status'},controller.signal,()=>{}).then(s=>{
      if(!controller.signal.aborted)update(s)
    }).catch(()=>{if(!controller.signal.aborted)update(null)})
    return ()=>controller.abort()
  },[expanded,owner])
  const unit=(x:number)=>String(x/2**30)+' GiB'
  return <details className="sdIndexWorkspace" onToggle={e=>setExpanded(e.currentTarget.open)}>
    <summary>{t('Storage for large indexes','אחסון לאינדקסים גדולים')}</summary>
    <small role="status">{status===undefined?t('Checking storage…','בודק אחסון…'):status===null?
      t('Working folder unavailable. Reconnect it or switch back to the default.','תיקיית העבודה אינה זמינה. חברו אותה מחדש או חזרו לברירת המחדל.'):
      <>{status.indexWorkspace?t('Larger local index','אינדקס מקומי מוגדל'):status.quotaBytes===null?
        t('External working folder','תיקיית עבודה חיצונית'):t('Local cache','מטמון מקומי')}
        {status.quotaBytes!==null&&<> · <bdi>{unit(status.quotaBytes)}</bdi></>}
        {' · '}{t('Free space kept','שטח פנוי שמור')} <bdi>{unit(status.reserveBytes)}</bdi></>}</small>
    <p>{t('For all conversations on this Mac. Choose a local folder to keep up to 4 GiB of private indexes and temporary data across selected folders. Keeps 20 GiB free. Switching folders preserves existing indexes.',
      'הבחירה חלה על כל השיחות במחשב הזה. אפשר לבחור תיקייה מקומית לאינדקסים פרטיים ולקבצים זמניים בנפח כולל של עד 4 GiB בכל התיקיות שנבחרו. 20 GiB יישארו פנויים. מעבר בין תיקיות שומר על האינדקסים הקיימים.')}</p>
    <button type="button" onClick={()=>void apply({op:'index_workspace',locale})}>
      {t('Choose local folder for 4 GiB','בחירת תיקייה מקומית עבור 4 GiB')}</button>
    <button type="button" onClick={()=>void apply({op:'default_workspace',locale})}>
      {t('Use default 2 GiB cache','חזרה למטמון הרגיל של 2 GiB')}</button>
  </details>
}
