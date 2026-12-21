import {invoke,isTauri} from '@tauri-apps/api/core'
import {useCallback,useLayoutEffect,useRef,useState} from 'react'
import {deleteDraft,draftInfo,restoreDraft,saveDraft,type DraftInfo} from './draftProtocol'
import {hasInput,type EditorValue} from './WorkspaceHost'
import type {Locale} from './engine'

type DraftAction='save'|'restore'|'delete'|'discard'|'detach'
type Options={
  workspace:string; locale:Locale; value:EditorValue; initialToken?:string
  visible:boolean; otherDirty:boolean
  accept:(value:EditorValue,restored:boolean)=>void
}

// All changes to attachments and links in the composer are immutable. Comparing
// identities avoids re-encoding every file on each keystroke.
function same(a:EditorValue,b:EditorValue){
  return a.draft===b.draft&&a.files===b.files&&a.link===b.link&&
    a.demo===b.demo&&a.noModel===b.noModel
}

function useWindowGuard(dirty:boolean){
  const [failed,setFailed]=useState(false)
  const version=useRef(0)
  const update=useCallback(async(next:boolean)=>{
    if(!isTauri())return true
    const id=++version.current
    try{
      await invoke('composer_guard',{dirty:next})
      if(id===version.current)setFailed(false)
      return true
    }catch{
      if(id===version.current)setFailed(true)
      return false
    }
  },[])
  const retry=useCallback(()=>update(dirty),[dirty,update])
  useLayoutEffect(()=>{
    void retry()
    const warn=(e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue=true}
    if(dirty)window.addEventListener('beforeunload',warn)
    return ()=>{++version.current;window.removeEventListener('beforeunload',warn)}
  },[dirty,retry])
  useLayoutEffect(()=>{
    if(!failed)return
    const sync=()=>void retry()
    window.addEventListener('focus',sync)
    return ()=>window.removeEventListener('focus',sync)
  },[failed,retry])
  return {failed,retry,update}
}

export function useLocalDraft({workspace,locale,value,initialToken,visible,otherDirty,accept}:Options){
  const [info,setInfo]=useState<DraftInfo>()
  const [bound,setBound]=useState(()=>initialToken?{token:initialToken,value}:undefined)
  const [pending,setPending]=useState<DraftAction|'info'>()
  const [error,setError]=useState(false)
  const [detach,setDetach]=useState(false)
  const serial=useRef(0)
  const saving=useRef(false)
  const savedToken=bound&&same(bound.value,value)&&(!info||info.token===bound.token)?bound.token:undefined
  const dirty=hasInput(value)&&!savedToken
  const guard=useWindowGuard(dirty||otherDirty)
  useLayoutEffect(()=>{
    if(bound&&!savedToken)setBound(undefined)
  },[savedToken,bound])

  const refresh=useCallback(async()=>{
    if(saving.current)return
    const seq=++serial.current
    setPending('info')
    setError(false)
    setDetach(false)
    try{
      const next=await draftInfo(workspace)
      if(seq===serial.current)setInfo(next)
    }catch{
      if(seq===serial.current){setError(true);setInfo(undefined);setBound(undefined)}
    }finally{
      if(seq===serial.current)setPending(undefined)
    }
  },[workspace])

  // Automatic requests contain no editor content. Never update the token
  // underneath a confirmation, even if another window is now in front.
  useLayoutEffect(()=>{
    void refresh()
    if(!visible)window.addEventListener('focus',refresh)
    return ()=>{
      ++serial.current
      window.removeEventListener('focus',refresh)
    }
  },[refresh,visible])

  const act=async(action:DraftAction)=>{
    if(!visible||saving.current)return
    if(action==='discard'){
      setBound(undefined)
      accept({draft:'',noModel:false,demo:false},false)
      return
    }
    if(!info||pending||error||action==='detach'&&!detach)return
    saving.current=true
    const seq=++serial.current
    setPending(action)
    try{
      if(action==='delete'){
        // A lost acknowledgement can mean the deletion already committed.
        // Protect the window before removing its only durable copy.
        if(savedToken){
          setBound(undefined)
          if(!await guard.update(true)||seq!==serial.current)throw Error()
        }
        const next=await deleteDraft(workspace,info.token)
        if(seq===serial.current){setInfo(next);setBound(undefined)}
        return
      }
      const next=action==='save'?await saveDraft(workspace,info.token,value,locale):
        await restoreDraft(workspace,info.token)
      if(seq!==serial.current)return
      setInfo(next.info)
      if(action==='restore'&&'detached' in next&&next.detached){
        // Do not cache the read. Confirming must check the same token again.
        setDetach(true)
        setBound(undefined)
        return
      }
      if(action==='detach'){
        setBound(undefined)
        accept({...next.value,link:undefined},true)
      }else{
        setBound({token:next.info.token,value:next.value})
        accept(next.value,action==='restore')
      }
    }catch{
      if(seq===serial.current){setError(true);setBound(undefined);setDetach(false)}
    }finally{
      saving.current=false
      if(seq===serial.current)setPending(undefined)
    }
  }
  return {info,pending,error,dirty,guardFailed:guard.failed,retryGuard:guard.retry,savedToken,refresh,act,
    detach,cancelDetach:()=>setDetach(false),
    busy:!!pending&&pending!=='info',guarded:dirty||otherDirty}
}

export type DraftController=ReturnType<typeof useLocalDraft>
