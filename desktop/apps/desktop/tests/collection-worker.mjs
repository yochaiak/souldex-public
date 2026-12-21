import {execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {existsSync,mkdtempSync,rmSync,statSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

// Run the local reader on the original repository documents. All indexes
// and answers live in a private temporary directory scoped to one test.
const root=fileURLToPath(new URL('../../../',import.meta.url))
const python=process.env.SOULDEX_DATA_TEST_PYTHON??'/opt/homebrew/bin/python3.11'
export const ready=existsSync(python)&&existsSync(join(root,'.private/data-1/duckdb'))
export const files=['DATA.md','DATA.he.md'].map((name,i)=>{
  const path=join(root,'docs',name)
  return {name,path,id:'t'+i,version:String(i),bytes:statSync(path).size}
})
export const refs=[{files:files.length,formats:{md:files.length},bytes:files.reduce((n,f)=>n+f.bytes,0)}]

const manifest=join(root,'apps/desktop/package.json')
export const mixed=[...files,{name:'package.json',id:'t2',path:manifest,version:'2',bytes:statSync(manifest).size}]
export function local(t,version='local',entries=files){
  const dir=mkdtempSync(join(tmpdir(),'local-collection-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const boot='import sys,json;sys.path.extend(sys.argv[1:]);from data_worker import run;print(json.dumps(run(json.load(sys.stdin),lambda *_:None)))'
  return ({plan})=>JSON.parse(execFileSync(python,['-IBS','-c',boot,join(root,'apps/desktop/scripts'),
    join(root,'.private/data-1'),join(root,'.private/office-1')],{timeout:30000,encoding:'utf8',
    input:JSON.stringify({op:'query',plan,version,files:entries,threads:2,memory:128*2**20,
      maxSpill:64*2**20,cache:dir,scratch:dir})}))
}
