import type {DatasetRef} from './dataTypes'
import type {Locale} from './kinds'
import {citationLocation} from './dataDisplay'
import {datasetQuoteLabel,quoteSourceProvenance,validDatasetQuote,type DatasetQuoteReceipt} from './dataCitationFollowup'
import {OriginalSource} from './OriginalSource'
import {ChevronDown} from 'lucide-react'

export function DatasetQuoteView({receipt,owner,sources,locale}:{receipt:DatasetQuoteReceipt,owner:string,sources:DatasetRef[],locale:Locale}){
  const he=locale==='he',t=(en:string,iw:string)=>he?iw:en
  if(!validDatasetQuote(receipt)||receipt.owner!==owner)return <small>{t('The saved quotations are unavailable.','קטעי המקור השמורים אינם זמינים.')}</small>
  return <section className="sdDataResult" aria-label={t('Rechecked source quotations','ציטוטים שנבדקו מחדש')}>
    <div className="sdDataPassages">
      {receipt.quotes.map(({previous,source},i)=><details open key={previous}>
        <summary>
          <ChevronDown size={15} aria-hidden/><bdi className="sdDataIndex">S{i+1}</bdi>
          <div aria-label={datasetQuoteLabel(previous,i+1,locale)}><bdi>{t('Previous source','מקור קודם')} S{previous}</bdi> · <bdi dir="auto">{source.name}</bdi> · <bdi>{citationLocation(source,locale)}</bdi></div>
        </summary>
        <p dir="auto" style={{whiteSpace:'pre-wrap'}}>{source.text}</p>
        {quoteSourceProvenance(source,locale)&&<small>{quoteSourceProvenance(source,locale)}</small>}
        <OriginalSource owner={owner} sources={sources} version={receipt.sourceVersion} source={source} locale={locale}/>
      </details>)}
    </div>
  </section>
}
