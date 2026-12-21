import {useEffect,useState} from 'react'
import type {Locale,OcrTable} from './kinds'
import {formulaLike,reviewedTableCsv} from './ocrTableRead'
import {CopyButton} from './Markdown'
import './ocrTable.css'

export function OcrTableReview({table,index,name,locale,attach}:{table:OcrTable,index:number,name:string,locale:Locale,
  attach?:(name:string,csv:string)=>Promise<boolean>}){
  const he=locale==='he', t=(en:string,iw:string)=>he?iw:en
  const [rows,setRows]=useState(()=>table.rows.map(row=>[...row]))
  const [reviewed,approve]=useState(false),[working,setWorking]=useState(false),[notice,notify]=useState('')
  useEffect(()=>{setRows(table.rows.map(row=>[...row]));approve(false);notify('')},[table])
  const csv=reviewedTableCsv(rows)
  const sourceName=name.replace(/\.pdf$/iu,'').slice(0,100)
  async function useTable(){
    if(!attach||!csv||!reviewed||working)return
    setWorking(true);notify('')
    try{
      const accepted=await attach(`${sourceName}-page-${table.page}-reviewed-table-${index+1}.csv`,csv)
      if(!accepted)notify(t('The table could not be attached to the current draft.','לא ניתן היה לצרף את הטבלה לטיוטה הנוכחית.'))
    }catch{notify(t('The table could not be attached to the current draft.','לא ניתן היה לצרף את הטבלה לטיוטה הנוכחית.'))}
    finally{setWorking(false)}
  }
  return <details className="sdOcrTable">
    <summary>{t('Review detected table','בדיקת טבלה שזוהתה')} {index+1}</summary>
    <p>{t('Compare the recognized cells with the image and correct any errors before using the data.',
      'השוו את התאים שזוהו לתמונה ותקנו טעויות לפני השימוש בנתונים.')}</p>
    <img src={'data:image/jpeg;base64,'+table.preview} alt={t('Scanned table crop','חיתוך הטבלה הסרוקה')+' '+table.page}/>
    <div className="sdOcrGrid"><table>
      <thead><tr><th scope="col"/>{rows[0].map((_,i)=><th scope="col" key={i}><bdi>{i+1}</bdi></th>)}</tr></thead>
      <tbody>{rows.map((row,r)=><tr key={r}><th scope="row"><bdi>{r+1}</bdi></th>{row.map((cell,c)=><td key={c}>
        <textarea rows={cell.includes('\n')?2:1} dir="auto" aria-label={t('Row','שורה')+' '+(r+1)+' · '+t('Column','עמודה')+' '+(c+1)}
          maxLength={1024} value={cell} disabled={working} onChange={e=>{
            const value=e.target.value
            setRows(current=>current.map((line,i)=>i===r?line.map((text,j)=>j===c?value:text):line));approve(false);notify('')
          }}/>
      </td>)}</tr>)}</tbody>
    </table></div>
    <label className="sdOcrApprove"><input type="checkbox" checked={reviewed} disabled={!csv||working}
      onChange={e=>approve(e.target.checked)}/>{t('I reviewed the cells against the scan','בדקתי את התאים מול הסריקה')}</label>
    {reviewed&&rows.some(row=>row.some(formulaLike))&&
      <p>{t('Formula-like text is prefixed with an apostrophe in CSV to keep it literal in spreadsheets.',
        'לטקסט דמוי נוסחה יתווסף גרש בתחילת התא ב־CSV כדי לשמור עליו כטקסט בגיליונות.')}</p>}
    {reviewed&&csv&&<div className="sdOcrActions">
      <CopyButton text={csv} locale={locale} label={t('Copy reviewed CSV','העתקת CSV שנבדק')} showLabel/>
      {attach&&<button type="button" disabled={working} onClick={()=>void useTable()}>{t('Attach reviewed table','צירוף הטבלה שנבדקה')}</button>}
    </div>}
    {notice&&<p role="status">{notice}</p>}
  </details>
}
