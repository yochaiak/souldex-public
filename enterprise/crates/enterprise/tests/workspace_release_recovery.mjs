import assert from 'node:assert/strict';
import {createHash, webcrypto} from 'node:crypto';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {createContext, runInContext} from 'node:vm';

const script=readFileSync(new URL('../src/workspace/workspace.js',import.meta.url),'utf8');
const startup='\nresetData();\nrender();\nvoid loadSession();\n';
assert.ok(script.endsWith(startup));
const sha=value=>createHash('sha256').update(value).digest('hex');
const scope={tenant:'fixture',workspace:'ministry',actor:'payroll'};
const sources=[{id:'personnel',version:sha('personnel'),acl_revision:1},
  {id:'payments',version:sha('payments'),acl_revision:2}];
const keys=sources.map(source=>[source.id,source.version,source.acl_revision]);
const sourceBinding=sha(JSON.stringify(['approval-sources-v1',[keys[1],keys[0]]]));
const base={id:sha('approval'),scope,policy_revision:7,source_binding:sourceBinding,action_sha256:sha('action'),
  decision:{approver:'reviewer',expires_ms:4_000_000_000_000},consumption:null};
const receipt={id:base.id,scope,policy_revision:7,approver:'reviewer',action_sha256:base.action_sha256,
  receipt_sha256:sha('consumption')};
const reply=(body,status=200)=>({ok:status===200,status,json:async()=>structuredClone(body)});

function setup(kind,onRelease,onStatus) {
  const requests=[];
  const approval={...base,operation:{artifact_sha256:sha('artifact'),destination_sha256:sha(
    JSON.stringify(['grouped-record-report-export-v1',scope.tenant,scope.workspace,scope.actor,keys]))}};
  const committed={...approval,consumption:receipt};
  const lookup={tenant:scope.tenant,workspace:scope.workspace,approval_id:approval.id,
    ...(kind==='finance'?{source:sources[0]}:{sources,expected_record_receipt_sha256:sha('record receipt')})};
  const context=createContext({
    TypeError, AbortController, TextEncoder, crypto:webcrypto, clearTimeout, structuredClone,
    document:{getElementById(){},addEventListener(){}},window:{addEventListener(){}},setInterval(){},
    confirm:()=>true, fixture:{scope,sources,approval,lookup},
    async fetch(path,options){
      const body=JSON.parse(options.body);
      requests.push(path);
      assert.deepEqual(body,lookup);
      if(path===`/v1/approvals/release-${kind}`)return onRelease();
      assert.equal(path,`/v1/approvals/status-${kind}`);
      return onStatus(committed);
    }
  });
  runInContext(script.slice(0,-startup.length),context);
  const run=code=>runInContext(code,context);
  run(`
    render=()=>{};
    resetData();
    S.actor=fixture.scope.actor;
    S.session={csrf_token:'fixture'};
    S.workspace={...fixture.scope,policy_revision:fixture.approval.policy_revision};
    S.sources=fixture.sources.map(source=>({source,actions:['export'],valid_until:4_000_000_000}));
    S.source=S.sources[0];
    S.caps={grouped_report_exports:true,finance_exports:true};
    S.reconciliation.preview={mode:'grouped',body:{baseline:{source:fixture.sources[0]},comparison:{source:fixture.sources[1]}}};
    S.reconciliation.response={state:'completed',receipt_sha256:fixture.lookup.expected_record_receipt_sha256};
    const reportState=${kind==='finance'?'S.financeExport':'S.reconciliation.reportExport'};
    Object.assign(reportState,{id:fixture.approval.id,approval:fixture.approval});
  `);
  return {
    requests,run,
    release:()=>run(kind==='finance'?'releaseFinanceExport(reportState.approval)':'releaseGroupedExport(S.reconciliation)'),
    consumed:()=>run('reportState.approval?.consumption?.receipt_sha256'),
    released:()=>run('reportState.released'),
  };
}

for(const kind of ['finance','grouped']){
  test(`${kind} checks a committed release after its reply is lost`,async()=>{
    const ui=setup(kind,()=>{throw new TypeError('connection ended');},reply);
    await ui.release();
    assert.deepEqual(ui.requests,[`/v1/approvals/release-${kind}`,`/v1/approvals/status-${kind}`]);
    assert.equal(ui.consumed(),receipt.receipt_sha256);
    assert.equal(ui.released(),null);
  });
}

test('finance keeps the release recoverable by status if confirmation is also offline',async()=>{
  const ui=setup('finance',()=>{throw new TypeError('connection ended');},()=>{throw new TypeError('offline');});
  await ui.release();
  assert.equal(ui.run('reportState.approval'),null);
  assert.equal(ui.run('reportState.id'),base.id);
  assert.equal(ui.released(),null);
});

test('finance rejects mismatched status and observes a fresh scope denial',async()=>{
  const lost=()=>reply({error:'service_unavailable'},503);
  const mismatched=setup('finance',lost,record=>reply({...record,action_sha256:sha('other action')}));
  await mismatched.release();
  assert.equal(mismatched.run('reportState.approval'),null);
  const denied=setup('finance',lost,()=>reply({error:'authorization_denied'},403));
  await denied.release();
  assert.equal(denied.run('S.source'),null);
  assert.equal(denied.released(),null);
});

test('a definite refusal does not initiate a confirmation request',async()=>{
  const ui=setup('grouped',()=>reply({error:'job_conflict'},409),()=>assert.fail('unexpected status'));
  await ui.release();
  assert.deepEqual(ui.requests,['/v1/approvals/release-grouped']);
});

test('checked unconsumed approval remains available for a manual release',async()=>{
  const ui=setup('finance',()=>reply({error:'service_unavailable'},503),record=>reply({...record,consumption:null}));
  await ui.release();
  assert.equal(ui.run('reportState.approval.id'),base.id);
  assert.equal(ui.run('reportState.approval.consumption'),null);
  assert.deepEqual(ui.requests,['/v1/approvals/release-finance','/v1/approvals/status-finance']);
});

test('a superseded workspace does not issue a confirmation request',async()=>{
  let loseReply;
  const ui=setup('finance',()=>new Promise((_,reject)=>{loseReply=reject;}),()=>assert.fail('unexpected status'));
  const pending=ui.release();
  ui.run('invalidate(false); S.source=null;');
  loseReply(new TypeError('connection ended'));
  await pending;
  assert.deepEqual(ui.requests,['/v1/approvals/release-finance']);
  assert.equal(ui.run('S.financeExport.approval'),null);
});
