import { useId, useState } from 'react'
import { Check, Folder, Monitor, Plus, Search } from 'lucide-react'
import { words } from './copy'
import type { Locale } from './engine'
import './projects.css'

export type Project = { id:string; name:string }

type Props = {
  locale:Locale
  current:Project
  projects:Project[]
  pending:boolean
  error?:string
  onChoose:(project:Project)=>void
  onCreate:(name:string)=>void
}

const labels = {
  en:{
    scope:'Each project keeps its own tasks and memory. New projects start empty and grant no access to files or folders.',
    name:'Project name', search:'Search projects', create:'Create project', active:'Current',
    bytes:'bytes', empty:'No matching projects', invalid:'Remove hidden characters and text direction marks.',
    path:'Choose a name without slashes. A single dot or two dots are reserved.',
    long:'Shorten the name to 80 UTF-8 bytes or fewer.', duplicate:'That name is already in use.',
    blank:'Enter a project name.',
  },
  he:{
    scope:'המשימות והזיכרון נשמרים בנפרד לכל פרויקט. פרויקט חדש מתחיל ריק ויצירתו אינה מעניקה גישה לקבצים או לתיקיות.',
    name:'שם הפרויקט', search:'חיפוש פרויקטים', create:'יצירת פרויקט', active:'פעיל',
    bytes:'בתים', empty:'לא נמצאו פרויקטים מתאימים', invalid:'יש להסיר תווים נסתרים וסימני כיווניות.',
    path:'יש לבחור שם ללא קו נטוי או קו נטוי הפוך. השמות נקודה ושתי נקודות שמורים.',
    long:'יש לקצר את שם הפרויקט לעד 80 בתים בקידוד UTF-8.', duplicate:'השם הזה כבר בשימוש.',
    blank:'יש להזין שם לפרויקט.',
  },
}

const asciiFold=(name:string)=>name.replace(/[A-Z]/g,c=>c.toLowerCase())
const invalidChars=/[\p{Cc}\p{Cs}\p{Bidi_Control}\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/u

export function ProjectPicker({locale,current,projects,pending,error,onChoose,onCreate}:Props) {
  const t=words(locale)
  const l=labels[locale]
  const [raw,setRaw]=useState('')
  const [query,setQuery]=useState('')
  const field=useId()
  const name=raw.trim()
  const bytes=new TextEncoder().encode(raw).length
  const duplicate=[words('en').local,words('he').local,...projects.map(p=>p.name)]
    .some(other=>asciiFold(other)===asciiFold(name))
  const pathLike=name==='.' || name==='..' || /[\\/]/.test(name)
  const problem=invalidChars.test(raw)?l.invalid:pathLike?l.path:bytes>80?l.long:duplicate?l.duplicate:
    raw && !name.replace(/\p{Default_Ignorable_Code_Point}/gu,'').trim()?l.blank:''
  const search=projects.length>=6
  const term=search?asciiFold(query.trim()):''
  const visible=projects.filter(project=>asciiFold(project.name).includes(term))
  const option=(project:Project)=>{
    const selected=current.id===project.id
    const Icon=project.id==='local'?Monitor:Folder
    return <button type="button" key={project.id} className="projectOption" aria-current={selected}
      aria-label={project.name} disabled={pending} onClick={()=>onChoose(project)}>
      <Icon size={17} aria-hidden/><bdi dir="auto">{project.name}</bdi>
      {selected && <span><Check size={15} aria-hidden/>{l.active}</span>}
    </button>
  }

  return <div className="projectPicker" aria-busy={pending}>
    <p>{l.scope}</p>
    {option({id:'local',name:t.local})}
    {projects.length>0 && <div className="projectChoices" role="group" aria-label={t.projects}>
      {search ? <label className="projectFilter">
        <Search size={16} aria-hidden/>
        <input type="search" dir="auto" autoComplete="off" spellCheck={false} value={query}
          aria-label={l.search} placeholder={l.search} disabled={pending}
          onChange={e=>setQuery(e.target.value)}
          onKeyDown={e=>{if(e.key==='Escape' && query){e.preventDefault();setQuery('')}}}/>
        <small role="status" dir="ltr">{visible.length} / {projects.length}</small>
      </label> : <h4>{t.projects}</h4>}
      <div className="projectOptions">
        {visible.map(option)}
        {!visible.length && <p role="status">{l.empty}</p>}
      </div>
    </div>}
    <form onSubmit={e=>{
      e.preventDefault()
      if(!pending && name && !problem)onCreate(name)
    }}>
      <div className="projectField">
        <label htmlFor={field}>{l.name}</label>
        <small id={field+'-size'}><bdi dir="ltr">{bytes} / 80</bdi> {l.bytes}</small>
      </div>
      <div className="projectCreate">
        <input id={field} type="text" dir="auto" autoComplete="off" spellCheck={false} value={raw}
          disabled={pending} aria-invalid={!!problem} onChange={e=>setRaw(e.target.value)}
          aria-describedby={field+'-size'+(problem||error?' '+field+'-error':'')}/>
        <button type="submit" className="primary" disabled={pending||!name||!!problem}>
          <Plus size={16} aria-hidden/>{l.create}
        </button>
      </div>
      {(problem||error) && <p id={field+'-error'} role="alert"><bdi>{problem||error}</bdi></p>}
    </form>
  </div>
}
