import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {createContext, runInContext} from 'node:vm';

const script=readFileSync(new URL('../src/workspace/workspace.js',import.meta.url),'utf8');
const startup='\nresetData();\nrender();\nvoid loadSession();\n';
assert.ok(script.endsWith(startup));

const scope={tenant:'ministry',workspace:'finance'};
const deadline=4_000_000_000;
const version=value=>createHash('sha256').update(value).digest('hex');
const sourceId=index=>'source-'+String(index).padStart(3,'0');
const source=id=>({source:{id,version:version(id),acl_revision:1},actions:['read','export'],valid_until:deadline});
const scopes=()=>Array.from({length:90},(_,index)=>source(sourceId(index+1)));

function workspace() {
  const requests=[];
  let sources=scopes();
  let revision=7;
  const context=createContext({
    AbortController, structuredClone, setTimeout(){}, clearTimeout(){}, setInterval(){},
    window:{addEventListener(){}}, document:{getElementById(){},addEventListener(){}},
    async fetch(path,options) {
      const body=JSON.parse(options.body);
      requests.push({path,body});
      if(path==='/v1/session/workspaces'){
        return {ok:true,json:async()=>({actor:'analyst',next:null,capabilities:{finance_exports:true},
          memberships:[{...scope,valid_until:deadline,policy_revision:revision,roles:['member'],workspace_actions:[]}]})};
      }
      assert.equal(path,'/v1/session/sources');
      assert.deepEqual([body.tenant,body.workspace,body.expected_revision],[scope.tenant,scope.workspace,revision]);
      const remaining=sources.filter(item=>!body.after||item.source.id>body.after);
      const page=remaining.slice(0,body.limit);
      return {ok:true,json:async()=>({...scope,policy_revision:revision,sources:structuredClone(page),
        next:remaining.length>page.length?page.at(-1).source.id:null})};
    }
  });
  const run=code=>runInContext(code,context);
  run(script.slice(0,-startup.length));
  run("render=()=>{}; resetData(); S.session={csrf_token:'fixture'};");
  return {
    run,requests,
    setSources(value){sources=value;revision++;},
    sourceCalls:()=>requests.filter(entry=>entry.path==='/v1/session/sources').map(entry=>entry.body.after),
  };
}

async function choose(ui,index){
  await ui.run('refreshAccess()');
  const id=sourceId(index);
  while(!ui.run(`S.sources.some(item=>item.source.id==='${id}')`))await ui.run('moreSources()');
  await ui.run(`chooseSource(sourceKey(S.sources.find(item=>item.source.id==='${id}')))`);
  await ui.run("openPanel('finance-reports')");
  assert.equal(ui.run('financeReportsAvailable()'),true);
  ui.requests.length=0;
}

test('refresh keeps an authorized exact source selected beyond the first page',async()=>{
  const ui=workspace();
  await choose(ui,78);
  const prior=ui.run('sourceKey(S.source)');
  await ui.run('refreshAccess()');
  assert.equal(ui.run('S.source&&sourceKey(S.source)'),prior);
  assert.equal(ui.run('financeReportsAvailable()'),true);
  assert.deepEqual(ui.sourceCalls(),[null,sourceId(77)]);
  assert.equal(ui.run('S.sourceNext'),sourceId(30));
  await ui.run('moreSources()');
  await ui.run('moreSources()');
  assert.equal(ui.run('S.sources.length'),90);
  assert.equal(ui.run('S.sources.map(item=>item.source.id).join(" ")'),scopes().map(item=>item.source.id).join(' '));
});

test('refresh uses only the first page when it still contains the selected source',async()=>{
  const ui=workspace();
  await choose(ui,4);
  await ui.run('refreshAccess()');
  assert.equal(ui.run('S.source.source.id'),sourceId(4));
  assert.deepEqual(ui.sourceCalls(),[null]);
});

test('refresh never silently substitutes a new version or an unrelated source',async()=>{
  const ui=workspace();
  await choose(ui,78);
  const replacement=scopes();
  replacement[77].source.version=version('replacement');
  ui.setSources(replacement);
  await ui.run('refreshAccess()');
  assert.equal(ui.run('S.source'),null);
  assert.equal(ui.run('financeReportsAvailable()'),false);

  await choose(ui,78);
  ui.setSources([source('unrelated')]);
  await ui.run('refreshAccess()');
  assert.equal(ui.run('S.source'),null);
});

test('a later source uses fresh actions even when the catalog has grown',async()=>{
  const ui=workspace();
  await choose(ui,78);
  const current=scopes();
  current[77].actions=['read'];
  const inserted=Array.from({length:33},(_,index)=>
    source(sourceId(77)+'-new-'+String(index+1).padStart(2,'0')));
  current.splice(77,0,...inserted);
  ui.setSources(current);
  await ui.run('refreshAccess()');
  assert.equal(ui.run('S.source.source.id'),sourceId(78));
  assert.equal(ui.run('has("read")'),true);
  assert.equal(ui.run('financeReportsAvailable()'),false);
  assert.deepEqual(ui.sourceCalls(),[null,sourceId(77),sourceId(77)+'-new-30']);
});
