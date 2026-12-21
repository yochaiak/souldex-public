import {useEffect,useRef,useState} from 'react'
import {invoke} from '@tauri-apps/api/core'
import type {Project} from './ProjectPicker'
import type {AttachedFiles, Locale, RevisionRef} from './engine'
import type {ComponentType} from 'react'

export type RevisionDraft={source:RevisionRef; submission?:{id:string;goal:string;locale:Locale;noModel:boolean}}
export type EditorValue={draft:string; files?:AttachedFiles; link?:RevisionDraft; demo:boolean; noModel:boolean}
export type Composition=EditorValue & {selected:string|null; savedToken?:string}
export const hasInput=(value:EditorValue)=>!!(value.draft.trim()||value.files||value.demo)

// Replacing the attachments always replaces or removes this link. Keep one
// submission ID through a lost reply, including a round trip to another project.
export function submitRevision(link:RevisionDraft, goal:string, locale:Locale, noModel:boolean){
  const {submission}=link
  if(submission?.goal===goal&&submission.locale===locale&&submission.noModel===noModel)return submission
  const random=crypto.getRandomValues(new Uint8Array(12))
  const id=Array.from(random,b=>b.toString(16).padStart(2,'0')).join('')
  return {id,goal,locale,noModel}
}
export type WorkspaceProps={
  project:Project; initial?:Composition; pendingProject?:Project
  switchTo:(p:Project,c:Composition)=>void
}

const local={id:'local',name:''}
const projectId=(id:unknown)=>typeof id==='string'&&/^[a-f0-9]{24}$/.test(id)

export async function catalog(name?:string) {
  const message=name===undefined?{op:'projects'}:{op:'new_project',name}
  const r=await invoke<{ok:boolean;error?:string;projects:Project[];created_id?:string}>('request',{workspace:'local',message})
  if(!r?.ok)throw new Error(r?.error||'project_error')
  if(!Array.isArray(r.projects)||!r.projects.every(p=>projectId(p.id)&&typeof p.name==='string'&&p.name.trim())||
    new Set(r.projects.map(p=>p.id)).size!==r.projects.length)throw new Error('protocol')
  const created=r.projects.find(p=>p.id===r.created_id)
  if(name!==undefined&&(!created||created.name!==name.trim()))throw new Error('protocol')
  return {projects:r.projects,created}
}

// Key the entire UI, including the IPC hook, to the workspace. An old poll
// resolving after a switch cannot write into the new project's React state.
// Only a user-requested save may persist composer bytes. Protect unsent
// edits in other projects when the user asks to close this window.
export function WorkspaceHost({view:View}:{view:ComponentType<WorkspaceProps>}) {
  const [project,setProject]=useState<Project>(()=>{
    const id=localStorage.getItem('workspace_id')
    return id&&projectId(id)?{id,name:''}:local
  })
  const drafts=useRef(new Map<string,{project:Project;value:Composition}>())
  useEffect(()=>{
    if(project.id==='local'||project.name)return
    let live=true
    void catalog().then(({projects})=>{
      const known=projects.find(p=>p.id===project.id)
      if(live && known)setProject(known)
    }).catch(()=>{/* Retain the scoped ID, never load another store as fallback. */})
    return ()=>{live=false}
  },[project])
  const pendingProject=[...drafts.current.values()].find(({project:p,value})=>
    p.id!==project.id&&!value.savedToken&&hasInput(value))?.project
  return <View key={project.id} project={project} initial={drafts.current.get(project.id)?.value}
    pendingProject={pendingProject} switchTo={(next,composition)=>{
      drafts.current.set(project.id,{project,value:composition})
      localStorage.setItem('workspace_id',next.id)
      setProject(next)
    }}/>
}
