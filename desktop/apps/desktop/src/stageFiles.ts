import type { AttachedFiles, Comparison } from './engine'

type Role = Exclude<Comparison['files'][number]['role'], 'source'>
export type Revision = { role:Role; name:string; previous:string; current:string }
export type Replacements = Partial<Record<string,string>>

// Only the validated test slots and full helper paths can supply new bytes.
// Collect the changes as we build the actual input for the composer.
export function stageFiles(saved:AttachedFiles, versions:Replacements, example?:string){
  const changes:Revision[]=[]
  function stage(role:Role, name:string, previous:string, current=previous){
    if(current!==previous)changes.push({role,name,previous,current})
    return current
  }

  const input:AttachedFiles={
    ...saved,
    test:stage('test',saved.test_name,saved.test,example??versions.test),
  }
  if(input.tree&&input.regression){
    const {name,text}=input.regression
    input.regression={name,text:stage('regression',name,text,versions.regression)}
  }
  if(saved.dependencies){
    input.dependencies=saved.dependencies.map(({name,text})=>({
      name,text:stage('dependency',name,text,versions[name]),
    }))
  }
  return {input,changes}
}
