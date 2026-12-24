'use strict';

// All identity and source authority comes from the same-origin service.
// No bearer credential enters this document. Only the UI language persists.
const app = document.getElementById('app');
function savedLanguage(){try{return localStorage.getItem('souldex-workspace-language')==='he'?'he':'en'}catch{return 'en'}}
const S = {
  language: savedLanguage(),
  session: null, loadingSession: true, resuming: false, actor: '', caps: {},
  memberships: [], membershipNext: null, workspace: null,
  sources: [], sourceNext: null, source: null, panel: 'overview',
  epoch: 0, controller: new AbortController(), busy: new Set(),
  notice: null, drafts: new Map(), pages: {}, metrics: null, detail: null,
  forms: {}, job: null, schema: null, jsonlSchema: null, jsonlSchemaLookup: null, jsonlComparison: null, finance: null, financeExport: null, quality: null, qualityContext: null, approval: null, released: null,
  investigation: null, savedTasks: null, reconciliation: null, documentSearch: null, documentReview: null, audit: null, expiry: null, approvalExpiry: null
};
const t = (en, he) => S.language === 'he' ? he : en;
const txt = value => value === null || value === undefined ? '—' : String(value);
const validId = value => typeof value==='string'&&/^[A-Za-z0-9_.:-]{1,128}$/.test(value);
const digest = value => typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const positive = value => Number.isSafeInteger(value)&&value>0;
const terminal = new Set(['completed', 'failed', 'cancelled']);
const pageSize = 30;
const MAX_PAGE = 100;
let sessionChannel;
try { sessionChannel=new BroadcastChannel('souldex-workspace-session'); } catch {}
const roles = {
  member: ['Member', 'חבר סביבת עבודה'], policy_admin: ['Policy administrator', 'מנהל מדיניות'],
  auditor: ['Auditor', 'מבקר'], operator: ['Operator', 'מפעיל'],
  approver: ['Report reviewer', 'מאשר דוחות'], metric_reviewer: ['Metric reviewer', 'מאשר מדדים']
};
const capabilities = {
  read: ['Read', 'קריאה'], analyze: ['Analyze', 'ניתוח'], submit_job: ['Run calculations', 'הרצת חישובים'],
  export: ['Request report release', 'בקשת שחרור דוח'], approve_operation: ['Review report releases', 'אישור שחרור דוחות'],
  approve_metric: ['Review metrics', 'אישור מדדים'], inspect_audit: ['Audit', 'ביקורת']
};
const jobStates = {
  submitting: ['Submitting request', 'שולח בקשה'], unknown: ['Job status unknown', 'מצב המשימה אינו ידוע'],
  queued: ['Queued', 'בתור'], running: ['Running', 'בביצוע'], paused: ['Paused', 'מושהה'],
  completed: ['Completed', 'הושלם'], failed: ['Failed', 'נכשל'], cancelled: ['Cancelled', 'בוטל']
};
const errors = {
  authentication_required: ['Your session has ended. Sign in again.', 'פג תוקף הכניסה. התחברו שוב.'],
  authorization_denied: ['Access or the requested version is unavailable. Refresh your authorized scope.',
    'הגישה או הגרסה המבוקשת אינן זמינות. רעננו את ההרשאות והמקורות.'],
  policy_stale: ['Workspace policy changed. Refresh your workspace and sources.', 'מדיניות סביבת העבודה השתנתה. רעננו את סביבת העבודה והמקורות.'],
  invalid_request: ['Check the entered identifiers, fields and values.', 'בדקו את המזהים, העמודות והערכים שהוזנו.'],
  job_conflict: ['The request conflicts with an existing job, approval or version. Refresh the item before retrying.',
    'הבקשה מתנגשת עם משימה, אישור או גרסה קיימים. רעננו את הפריט לפני ניסיון נוסף.'],
  source_unverified: ['Source or receipt verification failed. Confirm the current source with your administrator. After a source move or restore, run a new check with a new job ID.',
    'אימות המקור או אסמכתת החישוב נכשל. בדקו את המקור הנוכחי מול מנהל המערכת. לאחר העברה או שחזור של המקור, הריצו בדיקה חדשה עם מזהה משימה חדש.'],
  schema_mismatch: ['The declared schema did not match the source. Check exact column names, order and types.',
    'הסכמה שהוגדרה אינה תואמת למקור. בדקו את שמות העמודות, הסדר והסוגים המדויקים.'],
  metric_unverified: ['The financial metric could not be verified. Check duplicate record keys, missing amounts and the active definition.',
    'לא ניתן לאמת את המדד הכספי. בדקו מפתחות כפולים, סכומים חסרים והגדרה פעילה.'],
  document_unverified: ['A selected document could not be verified as bounded UTF-8 text. Check the format, size and line lengths.',
    'לא ניתן לאמת מסמך שנבחר במסגרת מגבלות הקריאה. בדקו את סוג המסמך, גודלו ואורך השורות.'],
  document_reopen_scope: ['The code belongs to a different workspace or an earlier policy revision. Check your current access.',
    'הקוד שייך לסביבת עבודה אחרת או לגרסת מדיניות קודמת. בדקו את ההרשאות הנוכחיות.'],
  service_unavailable: ['The local service or analytical worker is temporarily unavailable.', 'השירות המקומי או מנוע הניתוח אינם זמינים זמנית.']
};

function el(tag, props = {}, ...children) {
  const element = document.createElement(tag);
  const deferred = [];
  for (const [key, value] of Object.entries(props)) {
    if (value === null || value === undefined || value === false) continue;
    if (key.startsWith('on')) element.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key === 'class') element.className = value;
    else if (['value', 'checked', 'selected'].includes(key)) deferred.push([key, value]);
    else if (value === true) element.setAttribute(key, '');
    else element.setAttribute(key, String(value));
  }
  function append(value) {
    if (Array.isArray(value)) value.forEach(append);
    else if (value !== null && value !== undefined && value !== false) {
      element.append(value instanceof Node ? value : document.createTextNode(String(value)));
    }
  }
  children.forEach(append);
  for (const [key, value] of deferred) element[key] = value;
  return element;
}
const labelText = (map, value) => map[value] ? t(...map[value]) : txt(value);
const bdi = (value, exact = false) => el('bdi', {dir: exact ? 'ltr' : 'auto', class: exact ? 'exact' : ''}, txt(value));
const muted = text => el('p', {class:'muted'}, text);
const button = (label, click, cls = '', disabled = false, id) => el('button', {
  type:'button', class:cls, disabled:!!disabled, id, onclick:click
}, label);
const heading = (title, description) => el('div', {class:'page-head'}, el('h1',{},title), el('p',{},description));
const card = (title, ...children) => el('section', {class:'card'}, el('h2',{},title), children);
const detailBox = (title, ...children) => el('details', {}, el('summary',{},title), children);
const pill = (value, dim = false) => el('span',{class:'pill'+(dim?' dim':'')},value);
const actionRow = (...children) => el('div',{class:'actions'},children);
const open = name => S.busy.has(name);
const has = name => !!S.source?.actions?.includes(name);
const workspaceHas = name => !!S.workspace?.workspace_actions?.includes(name);
const running = () => !!S.job && !terminal.has(S.job.status);
const documentReportBusy=()=>['document-export-request','document-export-status','document-export-release','document-export-recover','document-export-download','document-review','document-approve'].some(open);
const scopeLocked = () => running()||open('jsonl-comparison')||documentReportBusy()||['decision','propose','export-request','export-status','release','quality-export-recover','quality-export-download','finance-export-request','finance-export-status','finance-export-release','finance-export-recover','finance-export-download','grouped-export-request','grouped-export-status','grouped-export-release','grouped-export-recover','grouped-export-download','grouped-review-inbox','grouped-review','grouped-approve','saved-submit','saved-resume','saved-cancel','planning-preview','planning-cancel','investigation-run','investigation-cancel','reconciliation-run','reconciliation-cancel','document-search-run','document-search-cancel','document-search-reopen','document-comparison','document-format-detect'].some(open);
const selectedScope = () => !!(S.workspace && S.source);
const wsBody = () => ({tenant:S.workspace.tenant, workspace:S.workspace.workspace});
const scoped = () => ({...wsBody(), source:structuredClone(S.source.source)});
const wsKey = w => JSON.stringify([w.tenant,w.workspace]);
const sourceKey = s => JSON.stringify([s.source.id,s.source.version,s.source.acl_revision]);
const draftKey = () => selectedScope() ? JSON.stringify([S.workspace.tenant,S.workspace.workspace,S.workspace.policy_revision,sourceKey(S.source)]) : '';
const hexId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2,'0')).join('');
const short = value => typeof value==='string' && value.length>16 ? value.slice(0,12)+'…' : txt(value);
function moment(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '—';
  return new Intl.DateTimeFormat(S.language==='he'?'he-IL':'en',{dateStyle:'medium',timeStyle:'short'}).format(new Date(ms));
}
function exactId(value) { return el('bdi',{dir:'ltr',class:'exact',title:txt(value)}, short(value)); }
function kv(entries) { return el('dl',{class:'kv'},entries.map(([name,value])=>[el('dt',{},name),el('dd',{},value)])); }
function byteEvidence(value) {
  const exact=Number.isSafeInteger(value)&&value>=0?BigInt(value):
    typeof value==='string'&&/^(?:0|[1-9]\d{0,19})$/.test(value)?BigInt(value):null;
  if(exact===null||exact>18446744073709551615n)return null;
  const units=['B','KiB','MiB','GiB','TiB','PiB','EiB'];
  let unit=0, divisor=1n;
  while(unit<units.length-1&&exact>=divisor*1024n){divisor*=1024n;unit++;}
  const bytes=exact.toLocaleString(S.language==='he'?'he-IL':'en-US');
  if(unit===0)return el('span',{},bdi(bytes,true),' ',t('bytes','בתים'));
  const rounded=(exact*100n+divisor/2n)/divisor;
  const fraction=(rounded%100n).toString().padStart(2,'0').replace(/0+$/,'');
  const size=(rounded*divisor===exact*100n?'':'≈')+(rounded/100n)+
    (fraction?'.'+fraction:'')+' '+units[unit];
  return el('span',{},bdi(size,true),el('small',{},' · ',bdi(bytes,true),' ',t('bytes','בתים')));
}
function byteRow(label,value) {
  const evidence=byteEvidence(value);
  return evidence===null?[]:[[label,evidence]];
}
function financeSpillCapability(caps) {
  if(typeof caps.finance_spill_configured!=='boolean')return [];
  return [[t('Finance temporary disk storage','אחסון זמני בדיסק לחישובים כספיים'),
    caps.finance_spill_configured?t('Configured','מוגדר'):t('Not configured','לא מוגדר')],
    ...(caps.finance_spill_configured?[...byteRow(t('Finance temporary storage budget per job','תקציב אחסון זמני למשימת חישוב כספי'),caps.finance_spill_max_job_bytes),
      ...byteRow(t('Finance engine memory budget','תקציב זיכרון למנוע החישוב הכספי'),caps.finance_spill_memory_bytes)]:[])];
}
function financeResourceEvidence(resources) {
  if(!resources||typeof resources!=='object')return null;
  const samples=[...byteRow(t('Peak sampled total temporary-file size','שיא הגודל הלוגי הכולל של הקבצים הזמניים שנמדד בדגימות'),resources.sampled_peak_spill_logical_bytes),
    ...byteRow(t('Peak sampled total allocated disk space','שיא סך שטח הדיסק שהוקצה ונמדד בדגימות'),resources.sampled_peak_spill_allocated_bytes)];
  const rows=[...byteRow(t('Engine memory budget','תקציב זיכרון למנוע החישוב'),resources.engine_memory_bytes),
    ...byteRow(t('Temporary storage budget','תקציב אחסון זמני'),resources.spill_budget_bytes),...samples];
  if(!rows.length)return null;
  return detailBox(t('Execution resources','משאבי הרצה'),kv(rows),
    samples.length?muted(t('These are the largest observed samples during execution.',
      'אלה הערכים המרביים שנצפו בדגימות במהלך ההרצה.')):null);
}
function field(id, name, value, onInput, options={}) {
  const props={id,value,oninput:event=>onInput(event.target.value),...options};
  const control = options.multiline ? el('textarea',{...props,rows:options.rows||3}) : el('input',props);
  return el('label',{for:id},name,control);
}
function selectField(id,label,value,items,onChange,disabled=false) {
  return el('label',{for:id},label,el('select',{id,value,disabled,onchange:e=>onChange(e.target.value)},
    items.map(([v,text])=>el('option',{value:v},text))));
}
function copy(value) {
  if (!value) return;
  if(!navigator.clipboard?.writeText){announce(t('Clipboard unavailable. Select the displayed text to copy.','הלוח אינו זמין. בחרו את הטקסט המוצג להעתקה.'),'warn');return;}
  navigator.clipboard.writeText(String(value)).then(()=>announce(t('Copied.','הועתק.')),
    ()=>announce(t('Clipboard unavailable. Select the displayed text to copy.','הלוח אינו זמין. בחרו את הטקסט המוצג להעתקה.'),'warn'));
}

function defaultMetric() {
  return {id:'',expected:null,name:'',amount:'',currency:'',code:'',scale:'major',period:'',grain:'fiscal_year',key:'',
    schema:[{name:'',kind:'text'},{name:'',kind:'decimal'},{name:'',kind:'text'},{name:'',kind:'decimal'}]};
}
function defaultForms() {
  return {metric:defaultMetric(),schema:{jobId:'',jsonlJobId:''},quality:{header:true,fields:'',jobId:'',approvalId:'',ttl:'120',approvalKey:null},
    run:{metric:'',period:'',jobId:''},retire:{id:'',version:''},auditActor:''};
}
function defaultInvestigation() {
  return {input:'',question:'',intent:null,metric:'',periods:'',preview:null,result:null,issue:null,failed:false,cancelled:false,catalogCurrent:false,controller:null,planning:null,model:null};
}
function defaultReconciliation() {
  const side=()=>({source:'',metrics:null,metric:''});
  return {mode:'aggregate',baseline:side(),comparison:side(),groupKey:'',period:'',id:'',preview:null,response:null,attempted:false,controller:null,reportExport:defaultFinanceExport()};
}
function defaultDocumentSearch() {
  return {formats:new Map(),query:'',limit:'20',id:'',preview:null,response:null,attempted:false,controller:null,reopenCode:'',reportExport:defaultFinanceExport()};
}
function defaultFinanceExport() {
  return {id:'',ttl:'120',key:null,approval:null,files:null,released:null};
}
function resetData() {
  S.pages={}; S.metrics=null; S.detail=null; S.schema=null; S.jsonlSchema=null;S.jsonlSchemaLookup=null; S.finance=null; S.quality=null;S.qualityContext=null;
  S.approval=null; S.released=null; S.job=null; S.audit=null; S.forms=defaultForms(); S.investigation=defaultInvestigation();
  S.savedTasks={items:[],next:null,selected:null,detail:null,report:null,poll:null};
  S.reconciliation=defaultReconciliation();
  S.documentSearch=defaultDocumentSearch();
  S.documentComparison={codes:['',''],result:null,reportExport:defaultFinanceExport()};
  S.financeExport=defaultFinanceExport();
  S.jsonlComparison={codes:['',''],request:null,result:null};
  S.groupedReview={left:'',right:'',id:'',items:[],next:null,verified:null};
  S.documentReview={code:'',lookup:null,verified:null};
}
function rememberDraft() {
  const key=draftKey();
  if (!key || !has('submit_job')) return;
  // Keep authored fields only, with the exact source and policy revision.
  // Job/receipt/approval state is always refreshed from the server.
  const quality=S.forms.quality;
  S.drafts.delete(key);
  S.drafts.set(key,structuredClone({metric:S.forms.metric,
    quality:{header:quality.header,fields:quality.fields,ttl:quality.ttl},run:{period:S.forms.run.period}}));
  while(S.drafts.size>8) S.drafts.delete(S.drafts.keys().next().value);
}
function restoreDraft() {
  const prior=S.drafts.get(draftKey());
  if(!prior||!has('submit_job'))return;
  S.forms.metric=prior.metric;
  Object.assign(S.forms.quality,prior.quality);
  Object.assign(S.forms.run,prior.run);
}
function invalidate(keepDraft=true) {
  if(keepDraft)rememberDraft();
  S.epoch++;
  S.controller.abort();
  S.controller=new AbortController();
  S.resuming=false;
  S.busy.clear();
  clearTimeout(S.expiry);
  clearTimeout(S.approvalExpiry);
  resetData();
}
function setNotice(message,kind='info') {
  S.notice={message,kind};
}
function announce(message,kind='info') { setNotice(message,kind); render(); }
function clearSession(message) {
  invalidate(false);
  S.session=null; S.actor=''; S.caps={}; S.memberships=[]; S.workspace=null; S.sources=[]; S.source=null;
  S.membershipNext=null;S.sourceNext=null;S.drafts.clear();S.loadingSession=false;S.resuming=false;
  if(message)setNotice(message,'warn');render();
}
function scheduleExpiry() {
  clearTimeout(S.expiry);
  const values=[S.session?.valid_until,S.workspace?.valid_until,S.source?.valid_until,
    ...['baseline','comparison'].map(side=>reconciliationSource(S.reconciliation?.[side]?.source)?.valid_until),
    ...['left','right'].map(side=>groupedSourceChoices('approve_operation').find(item=>sourceKey(item)===S.groupedReview?.[side])?.valid_until),
    ...Array.from(S.documentSearch?.formats.keys()||[]).map(key=>documentSearchSource(key)?.valid_until),
    ...(S.documentComparison?.result?.[0].plan.documents||[]).map(doc=>documentSearchSource(sourceKey(doc))?.valid_until),
    ...[S.jsonlComparison?.request?.baseline,S.jsonlComparison?.request?.comparison].filter(Boolean).map(side=>documentSearchSource(sourceKey(side.lookup))?.valid_until),
    ...(S.documentReview?.lookup?.sources||[]).map(source=>S.sources.find(item=>sourceKey(item)===sourceKey({source}))?.valid_until)]
    .filter(value=>Number.isFinite(value)&&value>0);
  if(!values.length)return;
  const remaining=Math.min(...values)*1000-Date.now();
  S.expiry=setTimeout(()=>{
    if(S.session?.valid_until&&S.session.valid_until*1000<=Date.now()) {
      void resumeSession();return;
    }
    invalidate(false); S.source=null; S.sources=[]; S.sourceNext=null; S.workspace=null;S.drafts.clear();
    announce(t('The authorization snapshot expired. Refresh access to continue.','תוקף תמונת המצב של ההרשאות פג. רעננו גישה כדי להמשיך.'),'warn');
  },Math.max(0,Math.min(remaining,2147483647)));
}
class ApiError extends Error {
  constructor(status,code){super(code);this.status=status;this.code=code;}
}
class Superseded extends Error {}
async function api(path,body,signal=S.controller.signal) {
  if(!S.session?.csrf_token)throw new ApiError(401,'authentication_required');
  const revision=S.epoch;
  const response=await fetch(path,{
    method:'POST',headers:{'Content-Type':'application/json','X-SOULDEX-CSRF':S.session.csrf_token},
    body:JSON.stringify(body),credentials:'same-origin',cache:'no-store',signal
  });
  if(revision!==S.epoch)throw new Superseded();
  const result=await response.json().catch(()=>null);
  if(revision!==S.epoch)throw new Superseded();
  if(!response.ok)throw new ApiError(response.status,typeof result?.error==='string'?result.error:'service_unavailable');
  if(result===null||typeof result!=='object')throw new ApiError(503,'service_unavailable');
  return result;
}
function failure(error,{job=false}={}) {
  if(error instanceof Superseded||error.name==='AbortError')return;
  if(error.status===401){clearSession(t(...errors.authentication_required));return}
  const code=error.code;
  if(code==='policy_stale'||(error.status===403&&!job)){
    invalidate(false);S.source=null;S.sources=[];S.sourceNext=null;S.workspace=null;S.memberships=[];S.membershipNext=null;S.drafts.clear();
    setNotice(t(...errors[code==='policy_stale'?'policy_stale':'authorization_denied']),'warn');
    render();
    return;
  }
  if(error.status===403&&job){
    // A job may be absent while submission is underway. Never keep earlier
    // source evidence visible after the service declines a job read.
    if(S.job?.status==='submitting'&&open('job-submit')){
      setNotice(t('The submission is not yet available. Check its status again.','הבקשה עדיין אינה זמינה. בדקו את מצבה שוב.'),'warn');return;
    }
    invalidate(false);S.source=null;S.sources=[];S.sourceNext=null;S.workspace=null;S.memberships=[];S.membershipNext=null;S.drafts.clear();
    setNotice(t('This job or its authorization is unavailable. Check its status again or refresh access.',
      'המשימה או ההרשאה שלה אינן זמינות. בדקו את מצבה שוב או רעננו הרשאות.'),'warn');
    render();
    return;
  }
  if(code==='job_conflict'&&S.detail)S.detail=null;
  setNotice(errors[code]?t(...errors[code]):t('The request could not be completed. Check the local service.','לא ניתן להשלים את הבקשה. בדקו את השירות המקומי.'),'error');
}
async function task(name,fn,{job=false}={}) {
  if(open(name))return;
  const epoch=S.epoch;
  S.busy.add(name);render();
  try { await fn(); }
  catch(error){if(epoch===S.epoch)failure(error,{job});}
  finally {if(epoch===S.epoch){S.busy.delete(name);render();}}
}
async function loadSession() {
  try {
    const response=await fetch('/v1/browser/session',{credentials:'same-origin',cache:'no-store'});
    const session=await response.json();
    if(!response.ok||!session.authenticated||typeof session.csrf_token!=='string'||!session.csrf_token) {
      clearSession();return;
    }
    S.session=session;S.loadingSession=false;S.actor=session.actor||'';resetData();render();
    await refreshAccess();
  }catch{
    clearSession(t('Unable to check the local session. Try signing in again.','לא ניתן לבדוק את הכניסה המקומית. נסו להתחבר שוב.'));
  }
}
async function logout() {
  if((running()||open('investigation-run')||open('investigation-cancel'))&&!confirm(t('A job may still be running on the service. Sign out?','ייתכן שמשימה עדיין רצה בשירות. להתנתק?')))return;
  try {
    const response=await fetch('/auth/logout',{method:'POST',credentials:'same-origin',cache:'no-store',
      headers:{'X-SOULDEX-CSRF':S.session?.csrf_token||''}});
    if(!response.ok&&response.status!==401)throw Error('logout');
  }catch{
    announce(t('Could not reach the sign-out endpoint. Retry to end the server session.','לא ניתן להגיע לשירות ההתנתקות. נסו שוב כדי לסיים את הכניסה.'),'warn');return;
  }
  sessionChannel?.postMessage({kind:'logout'});
  clearSession();
}

// A restored page can still hold a previously verified result. Hide the
// scoped UI until the cookie session and current policy epoch are checked.
// This is event-driven: no timer repeatedly enumerates enterprise sources.
async function resumeSession() {
  if(!S.session||S.loadingSession||S.resuming)return;
  const prior=S.session;
  const epoch=S.epoch;
  S.resuming=true;render();
  try {
    const response=await fetch('/v1/browser/session',{credentials:'same-origin',cache:'no-store'});
    const session=await response.json().catch(()=>null);
    if(epoch!==S.epoch)return;
    if(!response.ok||!session?.authenticated||typeof session.csrf_token!=='string'||!session.csrf_token){
      clearSession(t(...errors.authentication_required));return;
    }
    S.session=session;
    if(session.actor!==prior.actor||session.csrf_token!==prior.csrf_token){
      invalidate(false);S.drafts.clear();S.workspace=null;S.source=null;S.memberships=[];S.sources=[];
      S.membershipNext=null;S.sourceNext=null;S.actor=session.actor||'';S.resuming=false;
      await refreshAccess();return;
    }
    if(S.workspace){
      // A current page at the exact workspace policy revision suffices to
      // check scope continuity. It is not used as a new source selection.
      const current=await api('/v1/session/sources',{...wsBody(),expected_revision:S.workspace.policy_revision,after:null,limit:1});
      if(current.tenant!==S.workspace.tenant||current.workspace!==S.workspace.workspace||
        current.policy_revision!==S.workspace.policy_revision||S.workspace.valid_until*1000<=Date.now()||
        S.source&&S.source.valid_until*1000<=Date.now())throw new ApiError(409,'policy_stale');
      if(S.jsonlSchema){
        const prior=S.jsonlSchema,lookup=S.jsonlSchemaLookup;
        S.jsonlSchema=null;
        if(!lookup||!S.source||sourceKey({source:lookup.source})!==sourceKey(S.source))throw new ApiError(409,'policy_stale');
        const checked=await api('/v1/jobs/schema-jsonl/status',lookup);
        if(!validJsonlSchemaView(checked,lookup)||checked.state!=='completed'||checked.receipt_sha256!==prior.receipt_sha256||
          !exactDocumentValue(checked.result,prior.result))throw new ApiError(409,'policy_stale');
        S.jsonlSchema=checked;
      }
      if(S.jsonlComparison?.result)await recheckJsonlComparison();
      if(S.investigation.preview?.body.plan.kind==='compare_metric')await loadMetrics();
      if(S.savedTasks?.report){
        const saved=S.savedTasks,item=saved.detail?.task;
        saved.report=null;
        await loadMetrics();
        await verifySavedReport(saved,item);
      }
      if(S.reconciliation.preview&&S.reconciliation.response?.state==='completed'){
        const rec=S.reconciliation,preview=rec.preview;
        const priorExport=rec.reportExport?.approval,priorReleased=rec.reportExport?.released;
        if(rec.reportExport)rec.reportExport.released=null;
        rec.response=null;
        const view=await api(reconciliationRoute(preview,'status'),preview.body);
        if(S.reconciliation!==rec||rec.preview!==preview||!validReconciliationResponse(view,preview))throw new ApiError(409,'policy_stale');
        rec.response=view;
        if(priorExport){
          if(!currentGroupedExport(rec))throw new ApiError(409,'policy_stale');
          const lookup=groupedOwnerLookup(rec),checked=await api('/v1/approvals/status-grouped',lookup);
          if(!await groupedApprovalBound(checked,priorExport.id,lookup.sources,'export')||checked.operation.artifact_sha256!==priorExport.operation.artifact_sha256||
            priorReleased&&checked.consumption?.receipt_sha256!==priorReleased.consumption.receipt_sha256)throw new ApiError(409,'policy_stale');
          rec.reportExport.approval=checked;rec.reportExport.released=approvalDecisionLive(checked)?priorReleased:null;
        }
      }
      if(S.groupedReview){S.groupedReview.verified=null;S.groupedReview.items=[];S.groupedReview.next=null;}
      if(S.documentSearch.preview&&S.documentSearch.response?.state==='completed'){
        const search=S.documentSearch,preview=search.preview;
        const prior=search.response;
        search.response=null;
        const view=await api(documentSearchRoute(preview,'status'),preview);
        if(S.documentSearch!==search||search.preview!==preview||!validDocumentSearch(view,preview))throw new ApiError(409,'policy_stale');
        search.response=view;
        if(prior.receipt_sha256!==view.receipt_sha256||JSON.stringify(prior.result)!==JSON.stringify(view.result))search.reportExport=defaultFinanceExport();
        else await recheckDocumentExport(search);
      }
      if(S.documentComparison?.result)await recheckDocumentComparison();
      if(S.documentReview){S.documentReview.verified=null;S.documentReview.lookup=null;}
      if(S.financeExport.approval){
        const state=S.financeExport,prior=state.approval,released=state.released;
        state.released=null;
        const checked=await api('/v1/approvals/status-finance',{...scoped(),approval_id:prior.id});
        if(!boundApproval(checked,prior.id)||checked.operation.artifact_sha256!==prior.operation.artifact_sha256||
          released&&checked.consumption?.receipt_sha256!==released.consumption.receipt_sha256)throw new ApiError(409,'policy_stale');
        state.approval=checked;state.released=approvalDecisionLive(checked)?released:null;
      }
      if(S.approval){
        const prior=S.approval,released=S.released;
        S.released=null;
        const lookup={...scoped(),approval_id:prior.id};
        const checked=await api('/v1/approvals/status-quality',lookup);
        if(!boundApproval(checked,prior.id)||checked.scope.actor!==S.actor||checked.operation.artifact_sha256!==prior.operation.artifact_sha256||
          released&&checked.consumption?.receipt_sha256!==released.consumption.receipt_sha256)throw new ApiError(409,'policy_stale');
        S.approval=checked;
        if(released&&approvalDecisionLive(checked)){
          const recovered=await api('/v1/approvals/recover-quality',approvalRecoveryRequest(checked,lookup));
          if(recovered.consumption?.receipt_sha256!==released.consumption.receipt_sha256||JSON.stringify(recovered.report)!==JSON.stringify(released.report)||recovered.filename!==released.filename||recovered.media_type!==released.media_type)throw new ApiError(409,'policy_stale');
          S.released=recovered;
        }
      }
      if(['reviewFinanceExport','approvedFinanceExport'].includes(S.detail?.kind)){
        const prior=S.detail,old=prior.value.approval;
        S.detail=null;
        const checked=await api('/v1/approvals/review-finance',{...scoped(),approval_id:old.id});
        if(!boundApproval(checked.approval,old.id)||checked.approval.action_sha256!==old.action_sha256)
          throw new ApiError(409,'policy_stale');
        const artifact=await verifiedFinanceArtifact(checked.artifact_json,checked.approval);
        S.detail={kind:checked.approval.decision?'approvedFinanceExport':'reviewFinanceExport',value:{approval:checked.approval,artifact}};
      }
    }
    scheduleExpiry();
  }catch(error){
    if(epoch!==S.epoch)return;
    S.resuming=false;
    if(error.status===401){clearSession(t(...errors.authentication_required));return;}
    invalidate(false);S.drafts.clear();S.workspace=null;S.source=null;S.memberships=[];S.sources=[];
    S.membershipNext=null;S.sourceNext=null;
    setNotice(t('Authorization could not be refreshed. Select Refresh access before continuing.','לא ניתן לרענן את ההרשאות. רעננו גישה לפני המשך העבודה.'),'warn');
    render();
  }finally{
    if(epoch===S.epoch){S.resuming=false;render();}
  }
}

async function refreshAccess() {
  if(scopeLocked())return;
  const previous=S.workspace?wsKey(S.workspace):null;
  const previousSource=S.source?{
    id:S.source.source.id,key:sourceKey(S.source),after:S.sources[S.sources.indexOf(S.source)-1]?.source.id
  }:null;
  invalidate();S.workspace=null;S.source=null;S.sources=[];S.sourceNext=null;
  S.memberships=[];S.membershipNext=null;S.notice=null;
  await task('memberships',async()=>{
    const page=await api('/v1/session/workspaces',{after:null,limit:pageSize});
    if(!validMembershipPage(page))throw new ApiError(503,'service_unavailable');
    S.actor=page.actor;S.caps=page.capabilities||{};S.memberships=page.memberships;S.membershipNext=page.next;
    const chosen=S.memberships.find(w=>wsKey(w)===previous)||(S.memberships.length===1?S.memberships[0]:null);
    if(chosen){
      S.workspace=chosen;
      await sourcePage(false,wsKey(chosen)===previous?previousSource:null);
    }
    if(!S.memberships.length)setNotice(t('No authorized workspaces are currently available.','אין כרגע סביבת עבודה מורשית זמינה.'),'warn');
    scheduleExpiry();
  });
}
async function moreWorkspaces() {
  if(!S.membershipNext)return;
  await task('memberships',async()=>{
    const p=await api('/v1/session/workspaces',{after:S.membershipNext,limit:pageSize});
    if(p.actor!==S.actor||!validMembershipPage(p))throw new ApiError(409,'policy_stale');
    const known=new Set(S.memberships.map(wsKey));
    S.memberships.push(...p.memberships.filter(w=>!known.has(wsKey(w))));
    S.membershipNext=p.next;S.caps=p.capabilities||S.caps;
  });
}
function validMembershipPage(page) {
  return validId(page.actor)&&Array.isArray(page.memberships)&&page.memberships.every(item=>validId(item.tenant)&&
    validId(item.workspace)&&positive(item.policy_revision)&&positive(item.valid_until)&&
    Array.isArray(item.roles)&&Array.isArray(item.workspace_actions));
}
async function authorizedSourcePage(after) {
  const p=await api('/v1/session/sources',{...wsBody(),expected_revision:S.workspace.policy_revision,
    after,limit:pageSize});
  if(p.tenant!==S.workspace.tenant||p.workspace!==S.workspace.workspace||
    p.policy_revision!==S.workspace.policy_revision||!Array.isArray(p.sources)||p.sources.some(item=>
      !validId(item.source?.id)||!digest(item.source?.version)||!positive(item.source.acl_revision)||
      !positive(item.valid_until)||!Array.isArray(item.actions))||
    p.next!==null&&(!validId(p.next)||after&&p.next<=after))throw new ApiError(409,'policy_stale');
  return p;
}
async function sourcePage(append=false,prior=null) {
  if(!S.workspace)return;
  const p=await authorizedSourcePage(append?S.sourceNext:null);
  if(append){
    const known=new Set(S.sources.map(sourceKey));
    S.sources.push(...p.sources.filter(s=>!known.has(sourceKey(s))));
    S.sources.sort((a,b)=>a.source.id<b.source.id?-1:a.source.id>b.source.id?1:0);
  }else{
    S.sources=p.sources;
    S.source=prior?S.sources.find(s=>sourceKey(s)===prior.key)||null:S.sources.length===1?S.sources[0]:null;
    if(prior&&!S.source&&p.next&&p.next<prior.id){
      // Recheck the exact previous source near its last known position.
      // Keep the first page's cursor so More sources still fills the gap.
      let after=prior.after>p.next?prior.after:p.next;
      while(!S.source&&after&&after<prior.id){
        const page=await authorizedSourcePage(after);
        S.source=page.sources.find(s=>sourceKey(s)===prior.key)||null;
        if(S.source)S.sources.push(S.source);
        after=page.next;
      }
    }
    restoreDraft();
  }
  S.sourceNext=p.next;
}
async function chooseWorkspace(key) {
  if(scopeLocked())return;
  if(!key){invalidate();S.workspace=null;S.source=null;S.sources=[];S.sourceNext=null;S.panel='overview';render();return;}
  const workspace=S.memberships.find(w=>wsKey(w)===key);
  if(!workspace)return;
  if(workspace.valid_until*1000<=Date.now()){await refreshAccess();return;}
  invalidate();S.workspace=workspace;S.source=null;S.sources=[];S.sourceNext=null;S.panel='overview';S.notice=null;
  await task('sources',async()=>{await sourcePage();scheduleExpiry();});
}
async function chooseSource(key) {
  if(scopeLocked())return;
  if(!key){invalidate();S.source=null;S.panel='overview';scheduleExpiry();render();return;}
  const source=S.sources.find(s=>sourceKey(s)===key);
  if(!source)return;
  if(source.valid_until*1000<=Date.now()){await refreshAccess();return;}
  invalidate();S.source=source;restoreDraft();S.notice=null;scheduleExpiry();render();
  await openPanel(S.panel,true);
}
async function moreSources() {
  if(!S.sourceNext||!S.workspace)return;
  await task('sources',()=>sourcePage(true));
}

function panels() {
  return [
    ['overview','◉',t('Overview','סקירה'),true],
    ['investigation','✳',t('Investigate','חקירה'),investigationAvailable('profile')||investigationAvailable('compare_metric')],
    ['saved-tasks','▤',t('Saved comparison tasks','משימות השוואה שמורות'),savedTasksAvailable()],
    ['reconciliation','⇄',t('Compare sources','השוואת מקורות'),reconciliationAvailable()],
    ['document-search','⌕',t('Search documents','חיפוש במסמכים'),documentSearchAvailable()],
    ['schema','▤',t('Source fields','עמודות מקור'),selectedScope()&&(S.caps.csv_schema_discovery||S.caps.jsonl_schema_discovery)&&has('submit_job')],
    ['metrics','▦',t('Financial metrics','מדדים כספיים'),selectedScope()&&S.caps.metric_catalog&&(has('read')||has('submit_job')||has('approve_metric'))],
    ['finance-reports','▤',t('Financial reports','דוחות כספיים'),financeReportsAvailable()],
    ['quality','✓',t('Data quality','איכות נתונים'),selectedScope()&&(has('submit_job')&&S.caps.csv_quality||has('export')&&S.caps.quality_approvals)],
    ['review','▤',t('Review inbox','תיבת ביקורת'),documentReviewAvailable()||selectedScope()&&(has('approve_metric')||has('approve_operation')&&S.caps.quality_approvals)],
    ['audit','≡',t('Audit log','יומן ביקורת'),workspaceHas('inspect_audit')&&S.caps.workspace_audit]
  ].filter(row=>row[3]);
}
async function openPanel(panel,force=false) {
  if(documentReportBusy()||open('planning-preview')||open('planning-cancel')||open('investigation-run')||open('investigation-cancel')||open('reconciliation-run')||open('reconciliation-cancel')||open('document-search-run')||open('document-search-cancel')||open('document-search-reopen')||open('document-comparison')||open('document-format-detect'))return;
  if(!panels().some(p=>p[0]===panel))panel='overview';
  if(panel==='review'&&S.documentReview){S.documentReview.verified=null;S.documentReview.lookup=null;}
  S.panel=panel;S.detail=null;render();
  if(panel==='investigation'){
    if(investigationAvailable('compare_metric'))await loadMetrics();
  }else if(panel==='saved-tasks'){
    await loadMetrics();await loadSavedTasks(false);
  }else if(panel==='reconciliation'){
    if(S.reconciliation.response?.state==='completed')await checkReconciliation();
  }else if(panel==='document-search'){
    if(S.documentSearch.response?.state==='completed')await checkDocumentSearch();
  }else if(panel==='metrics'){
    if(has('read'))await loadMetrics();
    if(has('submit_job'))await loadInbox('owner');
  }else if(panel==='review'){
    if(has('approve_metric'))await loadInbox('metricReview');
    if(has('approve_operation')&&S.caps.quality_approvals)await loadInbox('approvalReview');
  }else if(panel==='audit'&&(force||!S.audit))await loadAudit(false);
}
function sidebar() {
  return el('aside',{class:'sidebar','aria-label':t('Workspace navigation','ניווט סביבת עבודה')},
    el('section',{},el('span',{class:'scope-label'},t('Workspace','סביבת עבודה')),
      selectField('workspace-selector',t('Choose workspace','בחירת סביבת עבודה'),S.workspace?wsKey(S.workspace):'',
        [['',t('Select workspace…','בחרו סביבת עבודה…')],...S.memberships.map(w=>[wsKey(w),w.tenant+' · '+w.workspace])],
        key=>void chooseWorkspace(key),scopeLocked()||open('memberships')||open('sources')),
      S.membershipNext&&button(t('More workspaces','סביבות עבודה נוספות'),()=>void moreWorkspaces(),'small',scopeLocked()||open('memberships')),
      S.workspace&&el('div',{class:'pill-row'},S.workspace.roles.map(role=>pill(labelText(roles,role)))),
      S.workspace&&selectField('source-selector',t('Authorized source','מקור מורשה'),S.source?sourceKey(S.source):'',
        [['',t('Select source…','בחרו מקור…')],...S.sources.map(s=>[sourceKey(s),s.source.id])],
        key=>void chooseSource(key),scopeLocked()||open('sources')),
      S.sourceNext&&button(t('More sources','מקורות נוספים'),()=>void moreSources(),'small',scopeLocked()||open('sources')),
      S.source&&el('div',{class:'pill-row'},S.source.actions.map(action=>pill(labelText(capabilities,action)))),
      S.workspace&&!S.sources.length&&!open('sources')&&muted(t('No source is available for your assigned actions.','אין מקור זמין לפעולות שהוקצו לכם.')),
      button(t('Refresh access','רענון הרשאות'),()=>void refreshAccess(),'small',scopeLocked()||open('memberships')||open('sources'),'refresh-access')),
    el('nav',{'aria-label':t('Sections','מדורים')},panels().map(([id,icon,name])=>el('button',{
      type:'button',class:'nav-button','aria-current':S.panel===id?'page':null,id:'nav-'+id,disabled:open('planning-preview')||open('planning-cancel')||open('investigation-run')||open('investigation-cancel')||open('reconciliation-run')||open('reconciliation-cancel')||open('document-search-run')||open('document-search-cancel'),onclick:()=>void openPanel(id)
    },el('span',{class:'nav-icon','aria-hidden':'true'},icon),name))),
    el('footer',{},el('small',{},t('Service','שירות')+' '+txt(S.caps.service_version)),el('br'),el('small',{},t('Session actor','זהות הכניסה')+' · ',exactId(S.actor)))
  );
}
function connectorRefreshEvidence(label,refresh) {
  if(!refresh)return null;
  const states={pending:['Awaiting scheduled refresh','ממתין לרענון מתוזמן'],running:['Refreshing','מתבצע רענון'],
    succeeded:['Last refresh succeeded','הרענון האחרון הצליח'],failed:['Last refresh failed','הרענון האחרון נכשל'],
    interrupted:['Refresh interrupted','הרענון הופסק'],superseded:['Schedule changed','התזמון השתנה'],disabled:['Schedule disabled','התזמון מושבת']};
  return el('section',{class:'stack'},el('h3',{},label),kv([
    [t('Refresh status','מצב הרענון'),labelText(states,refresh.state)],
    [t('Next scheduled refresh','הרענון המתוזמן הבא'),refresh.next_due_at?moment(refresh.next_due_at*1000):'—'],
    [t('Last successful scheduled refresh','הרענון המתוזמן האחרון שהצליח'),refresh.last_success_at?moment(refresh.last_success_at*1000):'—'],
    [t('Verified authority valid until','תוקף ההרשאה המאומתת'),refresh.authority?.valid_until?moment(refresh.authority.valid_until*1000):'—']
  ]));
}
function overview() {
  const tools = [
    [S.caps.source_integrity,t('Source integrity','שלמות מקור')],
    [S.caps.csv_schema_discovery,t('CSV schema discovery','גילוי עמודות CSV')],
    [S.caps.csv_quality,t('CSV quality checks','בדיקות איכות CSV')],
    [S.caps.investigations,t('Guided investigations','חקירות מונחות')],
    [S.caps.saved_comparison_tasks,t('Saved comparison tasks','משימות השוואה שמורות')],
    [S.caps.model_planning,t('Model-assisted planning','תכנון בעזרת מודל')],
    [S.caps.reconciliations,t('Approved totals comparison','השוואת סכומים מאושרים')],
    [S.caps.record_reconciliations,t('Approved record reconciliation','התאמת רשומות מאושרות')],
    [S.caps.document_search,t('Verified document search','חיפוש מסמכים מאומת')],
    [S.caps.pdf_search,t('PDF text-layer search','חיפוש בשכבת טקסט PDF')],
    [S.caps.mixed_document_search,t('Mixed document search','חיפוש במסמכים משולבים')],
    [S.caps.finance_metrics,t('Exact finance calculations','חישובים כספיים מדויקים')],
    [S.caps.metric_catalog,t('Governed metric catalog','קטלוג מדדים מפוקח')],
    [S.caps.quality_approvals,t('Reviewed report release','שחרור דוחות באישור')],
    [S.caps.finance_exports,t('Reviewed editable financial reports','דוחות כספיים עריכים באישור')],
    [S.caps.connector_scheduling,t('Scheduled connector refresh','רענון מחברים מתוזמן')],
    [S.caps.workspace_audit,t('Workspace audit','יומן ביקורת')]
  ];
  return el('div',{class:'stack'},
    heading(t('Your enterprise workspace','סביבת העבודה הארגונית שלכם'),
      t('Choose an authorized workspace and source to work with verified data, metric definitions and review requests.',
        'בחרו סביבת עבודה ומקור מורשה כדי לעבוד עם נתונים מאומתים, הגדרות מדד ובקשות ביקורת.')),
    el('div',{class:'grid'},
      card(t('Current scope','היקף העבודה הנוכחי'),
        S.workspace?kv([[t('Tenant','ארגון'),bdi(S.workspace.tenant)],[t('Workspace','סביבת עבודה'),bdi(S.workspace.workspace)],
          [t('Policy revision','גרסת מדיניות'),bdi(S.workspace.policy_revision,true)],
          [t('Membership valid until','הרשאה בתוקף עד'),moment(S.workspace.valid_until*1000)]])
          :muted(t('Choose a workspace from the authorized memberships.','בחרו סביבת עבודה מתוך ההרשאות הזמינות.')),
        S.source&&kv([[t('Source','מקור'),bdi(S.source.source.id)],[t('Source version','גרסת מקור'),exactId(S.source.source.version)],
          [t('ACL revision','גרסת הרשאות מקור'),bdi(S.source.source.acl_revision,true)],
          [t('Source access valid until','גישת מקור בתוקף עד'),moment(S.source.valid_until*1000)]]),
        ...(S.workspace?.directory_refresh||[]).map(refresh=>connectorRefreshEvidence(t('Directory membership refresh','רענון חברות בספרייה'),refresh)),
        connectorRefreshEvidence(t('Source connector refresh','רענון מחבר מקור'),S.source?.connector_refresh),
        S.source&&has('submit_job')&&S.caps.source_integrity&&button(t('Verify source integrity','אימות שלמות המקור'),
          ()=>startJob('integrity',scoped()),'primary',running())),
      card(t('Service capabilities','יכולות השירות'),
        el('div',{class:'pill-row'},tools.map(([enabled,label])=>pill(label+' · '+(enabled?t('Configured','מוגדר'):t('Unavailable','לא זמין')),!enabled))),
        kv([[t('Analytics runtime','מנוע ניתוח'),S.caps.runtime_configured?t('Configured','מוגדר'):t('Unavailable','לא זמין')],
          [t('Job slots','משימות מקבילות'),txt(S.caps.job_slots)],[t('Worker time limit','מגבלת זמן להרצה'),S.caps.worker_timeout_seconds?txt(S.caps.worker_timeout_seconds)+' '+t('seconds','שניות'):'—'],
          ...financeSpillCapability(S.caps),
          [t('Model chat','שיחה עם מודל'),S.caps.model_inference?t('Available','זמין'):t('Unavailable','לא זמין')]]),
        muted(t('Individual actions are determined by your current workspace roles and source authorization.','הפעולות הזמינות נקבעות לפי התפקידים והרשאות המקור הנוכחיים.')))),
    el('div',{class:'grid'},panels().filter(p=>p[0]!=='overview').map(([id,,label])=>
      card(label,button(t('Open','פתחו'),()=>void openPanel(id),'primary'))))
  );
}

async function loadMetrics() {
  if(!has('read'))return;
  const epoch=S.epoch;
  await task('metrics',async()=>{
    try {
      const metrics=await api('/v1/metrics/list',{...scoped(),limit:MAX_PAGE});
      if(!Array.isArray(metrics)||metrics.some(item=>!boundMetric(item,item)||item.active!==true||!item.reviewer))
        throw new ApiError(503,'service_unavailable');
      S.metrics=metrics;
      S.investigation.catalogCurrent=true;
      reconcileMetrics(metrics);
      if(!metrics.some(m=>m.id===S.forms.run.metric))S.forms.run.metric=metrics[0]?.id||'';
    }catch(error){
      if(epoch===S.epoch){S.investigation.catalogCurrent=false;discardInvestigationComparison();}
      throw error;
    }
  });
}
function activeAtOrAfter(metrics,item) {
  return metrics.find(metric=>metric.id===item.id&&metric.version>=item.version);
}
function reconcileMetrics(metrics) {
  // Approval in an independent browser session changes the catalog without
  // changing policy revision. Reconcile any previously visible draft against
  // the newly read active versions, and never display both states as current.
  for(const key of ['owner','metricReview']){
    const page=S.pages[key];
    if(page)page.items=page.items.filter(item=>!activeAtOrAfter(metrics,item));
  }
  if(['ownerMetric','reviewMetric','activeMetric','approvedMetric'].includes(S.detail?.kind)){
    const old=S.detail.value;
    const active=activeAtOrAfter(metrics,old);
    if(active)S.detail=active.version===old.version&&active.definition_sha256===old.definition_sha256?
      {kind:'activeMetric',value:active}:null;
    else if(old.active)S.detail=null;
  }
  if(S.finance&&!metrics.some(metric=>metric.id===S.finance.metric_id&&metric.version===S.finance.metric_version&&
      metric.definition_sha256===S.finance.definition_sha256)){
    if(S.job?.kind==='finance'&&terminal.has(S.job.status)&&S.job.lookup.job_id===S.finance.job_id)S.job=null;
    S.finance=null;S.financeExport=defaultFinanceExport();
    setNotice(t('The previous metric version is no longer available in the current catalog.','גרסת המדד הקודמת אינה זמינה עוד בקטלוג הנוכחי.'),'warn');
  }
  const preview=S.investigation.preview;
  if(preview?.body.plan.kind==='compare_metric'&&!investigationMetric(preview,metrics))discardInvestigationComparison();
}
const inboxRoutes={owner:'/v1/metrics/my-pending',metricReview:'/v1/metrics/review-pending',approvalReview:'/v1/approvals/review-pending'};
async function loadInbox(kind,append=false) {
  const existing=S.pages[kind];
  if(append&&!existing?.next_after)return;
  await task('page-'+kind,async()=>{
    const page=await api(inboxRoutes[kind],{...scoped(),after:append?existing.next_after:null,limit:pageSize});
    if(!Array.isArray(page.items))throw new ApiError(503,'service_unavailable');
    const old=append?existing.items:[];
    const ids=new Set(old.map(row=>row.id));
    S.pages[kind]={items:[...old,...page.items.filter(row=>!ids.has(row.id))],next_after:page.next_after};
    if(kind!=='approvalReview'&&S.metrics)S.pages[kind].items=S.pages[kind].items.filter(item=>!activeAtOrAfter(S.metrics,item));
  });
}
function inboxList(kind,title,description,openItem) {
  const page=S.pages[kind];
  return el('section',{class:'card'},
    el('div',{class:'card-head'},el('h2',{},title),button(t('Refresh','רענון'),()=>void loadInbox(kind),'small',open('page-'+kind))),
    muted(description),
    !page?muted(t('Loading pending items…','טוען פריטים ממתינים…')):
      page.items.length?el('div',{class:'list'},page.items.map(item=>el('article',{class:'list-item'},
        el('div',{},el('strong',{},bdi(item.name||(item.kind==='finance_export'?t('Financial report release','שחרור דוח כספי'):t('Report release request','בקשת שחרור דוח')))),
          el('p',{class:'muted'},bdi(item.id),item.version?[' · ',t('Version','גרסה'),' ',bdi(item.version,true)]:'',
            ' · ',moment(item.proposed_ms??item.requested_ms)),
          el('small',{},t('Requested by','הוגש על ידי'),' · ',exactId(item.owner||item.requester),
            item.expires_ms?[' · ',t('Expires','תוקף עד'),' ',moment(item.expires_ms)]:'')),
        button(kind==='owner'?t('Open draft','פתיחת טיוטה'):t('Review','בדיקה'),
          ()=>void openItem(item),'small primary',open('detail'))))):muted(t('No pending items for this source.','אין פריטים ממתינים למקור זה.')),
    page?.next_after&&button(t('Load more','הצגת פריטים נוספים'),()=>void loadInbox(kind,true),'small',open('page-'+kind),'more-'+kind));
}
function typeLabel(type) {
  if(!type)return '—';
  if(type.kind==='decimal')return 'DECIMAL('+type.precision+','+type.scale+')';
  if(type.kind==='integer')return (type.unsigned?'U':'')+'INT'+type.bits;
  if(type.kind==='float')return 'FLOAT'+type.bits;
  return String(type.kind).toUpperCase();
}
function grainLabel(value) {
  return labelText({fiscal_year:['Fiscal year','שנת כספים'],fiscal_quarter:['Fiscal quarter','רבעון כספי'],
    month:['Month','חודש'],day:['Day','יום']},value);
}
function scaleLabel(value) {
  return labelText({major:['Major units','יחידות עיקריות'],minor:['Minor units','יחידות משנה'],
    thousands:['Thousands','אלפים'],millions:['Millions','מיליונים']},value);
}
function metricDefinitionView(metric) {
  const d=metric.definition;
  if(!d)return muted(t('The definition is unavailable.','ההגדרה אינה זמינה.'));
  return el('div',{class:'stack'},
    kv([[t('Metric ID','מזהה מדד'),bdi(metric.id)],[t('Version','גרסה'),bdi(metric.version,true)],
      [t('Owner','בעלים'),exactId(metric.owner)],[t('Reviewer','מאשר'),metric.reviewer?exactId(metric.reviewer):t('Awaiting review','ממתין לאישור')],
      [t('Amount column','עמודת סכום'),bdi(d.amount_column)],[t('Currency','מטבע'),bdi(d.currency.code,true)],
      [t('Declared scale','יחידה שהוגדרה'),scaleLabel(d.currency.scale)],[t('Currency field','עמודת מטבע'),bdi(d.currency.column)],
      [t('Stored period field','עמודת תקופה'),bdi(d.period.column)],[t('Period grain','רזולוציית תקופה'),grainLabel(d.period.grain)],
      [t('Record key','מפתח רשומה'),bdi(d.record_key)]]),
    el('div',{class:'table-scroll'},el('table',{},el('thead',{},el('tr',{},el('th',{scope:'col'},t('Expected field','עמודה צפויה')),el('th',{scope:'col'},t('Type','סוג')))),
      el('tbody',{},d.schema.map(col=>el('tr',{},el('td',{},bdi(col.name)),el('td',{},bdi(typeLabel(col.column_type),true))))))),
    detailBox(t('Definition and source identity','זהות ההגדרה והמקור'),
      kv([[t('Definition SHA-256','טביעת ההגדרה'),bdi(metric.definition_sha256,true)],
        [t('Source version','גרסת המקור'),bdi(d.source.version,true)]]),
      button(t('Copy definition digest','העתקת טביעת הגדרה'),()=>copy(metric.definition_sha256),'small')));
}
async function openActiveMetric(metric) {
  const panel=S.panel;
  await task('detail',async()=>{
    const current=await api('/v1/metrics/list',{...scoped(),limit:MAX_PAGE});
    const checked=Array.isArray(current)?current.find(item=>item.id===metric.id&&item.version===metric.version):null;
    if(!checked||!boundMetric(checked,metric)||checked.active!==true){setNotice(t('The active metric version changed. Refresh the catalog.','גרסת המדד הפעילה השתנתה. רעננו את הקטלוג.'),'warn');return;}
    if(S.panel===panel)S.detail={kind:'activeMetric',value:checked};
  });
}
async function openDraft(item) {
  const panel=S.panel;
  await task('detail',async()=>{
    const metric=await api('/v1/metrics/my-draft',{...scoped(),id:item.id,version:item.version});
    if(!boundMetric(metric,item))throw new ApiError(409,'job_conflict');
    if(S.panel===panel)S.detail={kind:'ownerMetric',value:metric};
  });
}
async function openMetricReview(item) {
  const panel=S.panel;
  await task('detail',async()=>{
    const metric=await api('/v1/metrics/review',{...scoped(),id:item.id,version:item.version});
    if(!boundMetric(metric,item))throw new ApiError(409,'job_conflict');
    if(S.panel===panel)S.detail={kind:'reviewMetric',value:metric};
  });
}
function boundMetric(metric,item,source=S.source?.source) {
  return !!source&&validId(metric?.id)&&metric.id===item.id&&positive(metric.version)&&metric.version===item.version&&digest(metric.definition_sha256)&&
    (!item.definition_sha256||metric.definition_sha256===item.definition_sha256)&&
    metric.definition?.source?.id===source.id&&metric.definition.source.version===source.version&&
    metric.definition.source.acl_revision===source.acl_revision;
}
function toForm(metric) {
  const d=metric.definition;
  S.forms.metric={
    id:metric.id,expected:metric.version,name:d.name,amount:d.amount_column,currency:d.currency.column,
    code:d.currency.code,scale:d.currency.scale,period:d.period.column,grain:d.period.grain,key:d.record_key,
    schema:d.schema.map(c=>({name:c.name,kind:c.column_type.kind,type:c.column_type}))
  };
  S.detail=null;S.panel='metrics';render();
  document.getElementById('draft-name')?.focus();
}
function buildType(row) {
  // Existing advanced fields may retain the exact explicit definition's
  // other column types. New choices use types verified by this CSV runner.
  if(row.type&&row.type.kind===row.kind)return structuredClone(row.type);
  if(row.kind==='decimal')return {kind:'decimal',precision:38,scale:12};
  return {kind:row.kind};
}
function validateLabel(value) {
  return typeof value==='string'&&value.length>0&&value.length<=256&&value.trim()===value&&!/[\p{C}]/u.test(value);
}
function metricPayload() {
  const d=S.forms.metric;
  if(!validateLabel(d.name)||!validId(d.id)||!/^[A-Z]{3}$/.test(d.code)||
    !Array.isArray(d.schema)||d.schema.length<4||d.schema.length>256)throw new ApiError(400,'invalid_request');
  const schema=d.schema.map(row=>({name:row.name,column_type:buildType(row)}));
  if(schema.some(row=>!validateLabel(row.name))||new Set(schema.map(row=>row.name.toLowerCase())).size!==schema.length)
    throw new ApiError(400,'invalid_request');
  const resolution=[d.amount,d.currency,d.period,d.key];
  if(new Set(resolution).size!==4||resolution.some(name=>!schema.some(col=>col.name===name)))throw new ApiError(400,'invalid_request');
  const field=name=>schema.find(col=>col.name===name).column_type;
  const numeric=kind=>kind.kind==='decimal'||kind.kind==='integer';
  if(!numeric(field(d.amount))||field(d.currency).kind!=='text'||
    !(numeric(field(d.key))||field(d.key).kind==='text')||
    !(numeric(field(d.period))||['text','date'].includes(field(d.period).kind)))throw new ApiError(400,'invalid_request');
  return {...wsBody(),id:d.id,expected_version:d.expected,definition:{
    name:d.name,source:structuredClone(S.source.source),schema,amount_column:d.amount,
    currency:{code:d.code,scale:d.scale,column:d.currency},
    period:{column:d.period,grain:d.grain,value_type:field(d.period)},
    record_key:d.key
  }};
}
function draftEditor() {
  const d=S.forms.metric;
  const fieldListId='metric-field-list';
  const update=(key,value)=>{d[key]=value;};
  const typeChoices=[['text',t('Text','טקסט')],['decimal','DECIMAL(38,12)'],['date','DATE'],['timestamp','TIMESTAMP']];
  const updateOptions=()=>{
    const datalist=document.getElementById(fieldListId);
    if(datalist)datalist.replaceChildren(...d.schema.filter(row=>row.name).map(row=>el('option',{value:row.name})));
  };
  const schemaRows=d.schema.map((row,i)=>{
    const choices=typeChoices.some(([kind])=>kind===row.kind)?typeChoices:[...typeChoices,[row.kind,typeLabel(row.type)]];
    return el('div',{class:'schema-row'},
      field('schema-name-'+i,t('Column','עמודה')+' '+(i+1),row.name,value=>{row.name=value;updateOptions();}),
      selectField('schema-type-'+i,t('Type','סוג'),row.kind,choices,value=>{row.kind=value;delete row.type;}),
      button(t('Remove','הסרה'),()=>{d.schema.splice(i,1);render();},'small',d.schema.length<=4));
  });
  const column=(id,label,key)=>field(id,label,d[key],value=>update(key,value),{list:fieldListId});
  return el('section',{class:'card'},
    el('div',{class:'card-head'},el('h2',{},d.expected?t('Propose a revision','הצעת גרסה מעודכנת'):t('Define a financial metric','הגדרת מדד כספי')),
      button(t('New definition','הגדרה חדשה'),()=>{S.forms.metric=defaultMetric();render();},'small')),
    muted(t('Enter the actual ordered source schema and measure. Approval reviews the declaration. Each execution independently verifies the physical data.',
      'הזינו את סכמת המקור לפי הסדר המדויק ואת המדד. האישור מתייחס להגדרה. בכל הרצה הנתונים עצמם נבדקים באופן עצמאי.')),
    S.caps.csv_schema_discovery&&button(t('Discover source fields','גילוי עמודות המקור'),()=>void openPanel('schema'),'small',running()),
    d.expected&&pill(t('Revising version','עדכון גרסה')+' '+d.expected),
    el('div',{class:'form-grid'},
      field('draft-id',t('Metric ID','מזהה מדד'),d.id,value=>update('id',value),{spellcheck:'false',disabled:!!d.expected,dir:'ltr'}),
      field('draft-name',t('Display name','שם המדד'),d.name,value=>update('name',value))),
    el('h3',{},t('Expected columns in source order','עמודות צפויות לפי סדר המקור')),
    muted(t('Specify every column, including those outside the metric. Exact CSV numeric values use DECIMAL(38,12).',
      'ציינו את כל העמודות לרבות עמודות שאינן משמשות למדד. מספרים מדויקים בקובץ CSV משתמשים ב־DECIMAL(38,12).')),
    schemaRows,
    button(t('Add column','הוספת עמודה'),()=>{d.schema.push({name:'',kind:'text'});render();},'small',d.schema.length>=256),
    el('datalist',{id:fieldListId},d.schema.filter(row=>row.name).map(row=>el('option',{value:row.name}))),
    el('div',{class:'form-grid'},column('draft-amount',t('Amount column (sum)','עמודת סכום'), 'amount'),
      column('draft-currency',t('Currency field','עמודת מטבע'),'currency'),
      field('draft-code',t('Declared currency code','קוד מטבע מוגדר'),d.code,value=>update('code',value),{placeholder:'ILS',maxlength:3,dir:'ltr'}),
      selectField('draft-scale',t('Declared scale','יחידה שהוגדרה'),d.scale,['major','minor','thousands','millions'].map(k=>[k,scaleLabel(k)]),value=>update('scale',value)),
      column('draft-period',t('Stored period field','עמודת תקופה שמורה'),'period'),
      selectField('draft-grain',t('Period grain','רזולוציית תקופה'),d.grain,['fiscal_year','fiscal_quarter','month','day'].map(k=>[k,grainLabel(k)]),value=>update('grain',value)),
      column('draft-key',t('Unique record key','מפתח רשומה ייחודי'),'key')),
    button(t('Submit draft for review','שליחת טיוטה לבדיקה'),()=>void task('propose',async()=>{
      const result=await api('/v1/metrics/propose',metricPayload());
      if(!boundMetric(result,result)||result.owner!==S.actor||result.active||result.reviewer)
        throw new ApiError(503,'service_unavailable');
      S.detail={kind:'ownerMetric',value:result};
      setNotice(t('Draft saved. An independent reviewer must approve it.', 'הטיוטה נשמרה. נדרש אישור של בודק בלתי תלוי.'));
      S.forms.metric=defaultMetric();S.pages.owner=null;
      await loadInbox('owner');
    }),'primary',open('propose')||running()));
}
function metricList() {
  const list=S.metrics;
  return el('section',{class:'card'},
    el('div',{class:'card-head'},el('h2',{},t('Active approved metrics','מדדים פעילים שאושרו')),
      button(t('Refresh','רענון'),()=>void loadMetrics(),'small',open('metrics'))),
    !list?muted(t('Loading the approved catalog…','טוען קטלוג מאושר…')):
      list.length?el('div',{class:'list'},list.map(m=>el('article',{class:'list-item'},
        el('div',{},el('strong',{},bdi(m.definition.name)),el('p',{class:'muted'},bdi(m.id),' · ',
          t('Version','גרסה'),' ',bdi(m.version,true),' · ',bdi(m.definition.currency.code,true)),
          el('small',{},grainLabel(m.definition.period.grain),' · ',scaleLabel(m.definition.currency.scale))),
        button(t('Details','פרטים'),()=>void openActiveMetric(m),'small',open('detail')),
        has('submit_job')&&button(t('Select','בחירה'),()=>{S.forms.run.metric=m.id;render();document.getElementById('metric-period')?.focus()},'small primary',running())))):
      muted(t('No active approved metrics for this source.','אין מדדים מאושרים פעילים למקור זה.')),
    list?.length===MAX_PAGE&&muted(t('Showing up to 100 active metrics for this source.','מוצגים עד 100 מדדים פעילים למקור זה.')));
}
function metricRun() {
  const m=S.metrics?.find(row=>row.id===S.forms.run.metric);
  return el('section',{class:'card'},el('h2',{},t('Run a verified metric','הרצת מדד מאומת')),
    selectField('metric-run-id',t('Approved metric','מדד מאושר'),S.forms.run.metric,
      [['',t('Choose a metric…','בחרו מדד…')],...(S.metrics||[]).map(row=>[row.id,row.definition.name+' · '+row.version])],
      value=>{S.forms.run.metric=value;render();},running()),
    m&&kv([[t('Metric version','גרסת מדד'),bdi(m.version,true)],[t('Currency','מטבע'),bdi(m.definition.currency.code,true)],
      [t('Period field','עמודת תקופה'),bdi(m.definition.period.column)]]),
    field('metric-period',t('Exact stored period value','ערך תקופה מדויק במקור'),S.forms.run.period,
      value=>{S.forms.run.period=value;},{disabled:running()}),
    button(t('Calculate metric','חישוב המדד'),()=>m&&startJob('finance',{
      ...scoped(),metric_id:m.id,metric_version:m.version,period:S.forms.run.period
    }),'primary',!m||running()),
    detailBox(t('Check an existing metric job','בדיקת משימת מדד קיימת'),
      muted(t('Use the exact metric, period and job ID from your submission.','בחרו את המדד, התקופה ומזהה המשימה המדויקים מהבקשה.')),
      field('metric-job-id',t('Job ID','מזהה משימה'),S.forms.run.jobId,value=>{S.forms.run.jobId=value;},{dir:'ltr',disabled:running()}),
      button(t('Check status','בדיקת מצב'),()=>m&&restoreJob('finance',{...scoped(),metric_id:m.id,metric_version:m.version,
        period:S.forms.run.period,job_id:S.forms.run.jobId}),'small',!m||running())));
}
function detailPanel() {
  const current=S.detail;
  if(!current)return null;
  const metric=['activeMetric','ownerMetric','reviewMetric','approvedMetric'].includes(current.kind);
  const m=current.value;
  let content;
  if(metric){
    const actions=[];
    if(current.kind==='reviewMetric'&&has('approve_metric'))actions.push(button(t('Approve this exact definition','אישור ההגדרה המדויקת'),()=>void approveMetric(m),'primary',open('decision')));
    if(current.kind==='ownerMetric'||current.kind==='activeMetric'&&m.owner===S.actor&&has('submit_job'))
      actions.push(button(t('Load into draft editor','פתיחה בעורך טיוטה'),()=>toForm(m),'primary'));
    if(m.active===true&&has('approve_metric'))actions.push(button(t('Retire version','הוצאת הגרסה משימוש'),()=>void retireMetric(m.id,m.version),'danger',open('decision')));
    content=[metricDefinitionView(m),actionRow(actions)];
  }else{
    const approval=m.approval;
    const finance=['reviewFinanceExport','approvedFinanceExport'].includes(current.kind);
    content=[kv([[t('Approval request','בקשת אישור'),bdi(approval.id,true)],
      [t('Requester','מבקש'),exactId(approval.scope.actor)],
      [t('Requested','הוגשה'),moment(approval.requested_ms)],
      [t('Expires','תוקף עד'),moment(approval.expires_ms)],
      [t('Action digest','טביעת פעולה'),bdi(approval.action_sha256,true)]]),
      finance?financeExportPreview(m.artifact):qualityReport(m.report),
      current.kind==='reviewFinanceExport'&&approval.decision===null&&has('approve_operation')&&
        button(t('Approve these exact financial files','אישור הקבצים הכספיים המדויקים'),()=>void approveFinanceExport(approval),'primary',open('decision')),
      current.kind==='reviewApproval'&&approval.decision===null&&has('approve_operation')&&
        button(t('Approve this report release','אישור שחרור הדוח'),()=>void approveReport(approval),'primary',open('decision')),
      approval.decision&&pill(t('Approved','אושר'))];
  }
  return el('section',{class:'card',id:'selected-details'},el('div',{class:'card-head'},
    el('h2',{},metric?t('Metric definition','הגדרת מדד'):t('Exact report for review','דוח מדויק לבדיקה')),
    button(t('Close details','סגירת פרטים'),()=>{S.detail=null;render();},'small')),
    content);
}
async function approveMetric(metric) {
  if(!confirm(t('Approve this exact definition version for authorized use?','לאשר את גרסת ההגדרה המדויקת לשימוש מורשה?')+'\n'+metric.definition.name+' · '+metric.version))return;
  await task('decision',async()=>{
    const approved=await api('/v1/metrics/approve',{...scoped(),id:metric.id,version:metric.version,
      definition_sha256:metric.definition_sha256});
    if(!boundMetric(approved,metric)||approved.active!==true||approved.reviewer!==S.actor)
      throw new ApiError(503,'service_unavailable');
    if(S.panel==='review'||S.panel==='metrics')S.detail={kind:'approvedMetric',value:approved};
    if(S.pages.metricReview)S.pages.metricReview.items=S.pages.metricReview.items.filter(item=>item.id!==metric.id);
    setNotice(t('Definition approved. Execution still verifies the actual data.','ההגדרה אושרה. בכל הרצה הנתונים בפועל עדיין נבדקים.'));
    if(has('read'))await loadMetrics();
    await loadInbox('metricReview');
  });
}
async function retireMetric(id,version) {
  const number=Number(version);
  if(!validId(id)||!Number.isSafeInteger(number)||number<1){announce(t('Enter the exact active metric ID and version.','הזינו את מזהה המדד הפעיל ואת גרסתו המדויקת.'),'error');return;}
  if(!confirm(t('Retire this active metric version? Existing results for this version will no longer be available through the service.','להוציא את גרסת המדד הפעילה משימוש? תוצאות קיימות שלה לא יהיו זמינות דרך השירות.')+'\n'+id+' · '+number))return;
  await task('decision',async()=>{
    const result=await api('/v1/metrics/retire',{...scoped(),id,version:number});
    if(result.retired!==true)throw new ApiError(409,'job_conflict');
    S.detail=null;S.finance=null;S.financeExport=defaultFinanceExport();setNotice(t('Metric version retired.','גרסת המדד הוצאה משימוש.'));
    if(has('read'))await loadMetrics();
  });
}
function retirementForm() {
  return detailBox(t('Retire an active metric by explicit ID','הוצאת מדד פעיל משימוש לפי מזהה מפורש'),
    muted(t('Enter an active metric ID and version you are authorized to retire for this source.','הזינו מזהה וגרסה של מדד פעיל שיש לכם הרשאה להוציא משימוש במקור זה.')),
    field('retire-id',t('Metric ID','מזהה מדד'),S.forms.retire.id,value=>{S.forms.retire.id=value;},{dir:'ltr'}),
    field('retire-version',t('Version','גרסה'),S.forms.retire.version,value=>{S.forms.retire.version=value;},{type:'number',min:1}),
    button(t('Review retirement','בדיקת הוצאה משימוש'),()=>void retireMetric(S.forms.retire.id,S.forms.retire.version),'danger',open('decision')));
}
function metricsPanel() {
  return el('div',{class:'stack'},
    heading(t('Financial metrics','מדדים כספיים'),t('Use approved, source-bound definitions for exact financial calculations. New definitions await independent review.','השתמשו בהגדרות מאושרות וקשורות למקור לחישובים כספיים מדויקים. הגדרות חדשות ממתינות לבדיקה בלתי תלויה.')),
    detailPanel(),has('read')&&metricList(),
    has('submit_job')&&S.caps.finance_metrics&&metricRun(),S.finance&&financeResult(S.finance),
    financeReportsAvailable()&&financeExportPanel(),
    has('submit_job')&&inboxList('owner',t('My drafts','הטיוטות שלי'),t('Latest unapproved definitions you submitted for this source.','ההגדרות האחרונות שהגשתם למקור זה וטרם אושרו.'),openDraft),
    has('submit_job')&&draftEditor(),has('approve_metric')&&retirementForm());
}

function jobRequest(kind,lookup) {
  const common={...lookup,idempotency_key:lookup.job_id};
  return {
    finance:['/v1/metrics/run',common,'/v1/metrics/status'],
    schema:['/v1/jobs/schema-csv',common,'/v1/jobs/schema-csv/status'],
    'jsonl-schema':['/v1/jobs/schema-jsonl',common,'/v1/jobs/schema-jsonl/status'],
    quality:['/v1/jobs/quality-csv',common,'/v1/jobs/quality-csv/status'],
    integrity:['/v1/jobs/verify-source',common,'/v1/jobs/status']
  }[kind];
}
function installJob(kind,lookup,status,canRetry=false) {
  const [route,submission,statusRoute]=jobRequest(kind,lookup);
  S.job={kind,lookup,route,submission,statusRoute,status,canRetry,started:performance.now(),view:null};
  render();return S.job;
}
const countText=value=>typeof value==='string'&&/^(?:0|[1-9]\d{0,38})$/.test(value);
function validQualityReport(report,lookup) {
  return validReport(report)&&report.version===lookup.source.version&&report.header===lookup.header&&
    report.fields.length===lookup.fields.length&&report.fields.every((field,i)=>field.name===lookup.fields[i]);
}
function validReport(report) {
  return !!report&&digest(report.version)&&typeof report.header==='boolean'&&countText(report.rows)&&Array.isArray(report.fields)&&
    report.fields.length>0&&report.fields.length<=128&&
    report.fields.every(field=>typeof field.name==='string'&&countText(field.present)&&countText(field.missing)&&
      BigInt(field.present)+BigInt(field.missing)===BigInt(report.rows));
}
function validSchemaView(view,lookup) {
  const result=view?.result;
  return view.kind==='schema_job'&&digest(view.receipt_sha256)&&result?.version===lookup.source.version&&
    typeof result.header==='boolean'&&typeof result.exact_header==='boolean'&&(!result.exact_header||result.header)&&
    Array.isArray(result.fields)&&result.fields.length>=1&&result.fields.length<=256&&
    result.fields.every(field=>validateLabel(field.name)&&new TextEncoder().encode(field.name).length<=256&&
      field.name.toLowerCase()!=='__row'&&['text','decimal','date','timestamp'].includes(field.kind))&&
    new Set(result.fields.map(field=>field.name.toLowerCase())).size===result.fields.length;
}
const jsonlTypes=['null','boolean','number','string','array','object'];
const jsonlTypeLabels={null:['Null','ערך ריק'],boolean:['Boolean','בוליאני'],number:['Number','מספר'],
  string:['String','מחרוזת'],array:['Array','מערך'],object:['Object','אובייקט']};
function compareJsonlPaths(a,b,encoder) {
  for(let i=0;i<Math.min(a.length,b.length);i++){
    const left=encoder.encode(a[i]),right=encoder.encode(b[i]);
    for(let j=0;j<Math.min(left.length,right.length);j++){
      if(left[j]!==right[j])return left[j]-right[j];
    }
    if(left.length!==right.length)return left.length-right.length;
  }
  return a.length-b.length;
}
function validJsonlSchemaView(view,lookup) {
  const report=view?.result,count=value=>Number.isSafeInteger(value)&&value>=0;
  if(view?.kind!=='jsonl_schema_job'||view.job_id!==lookup.job_id||!digest(view.receipt_sha256)||
    !documentReopenKeys(report,['version','bytes','physical_lines','rows','blank_lines','complete','fields'])||report.version!==lookup.source.version||
    report.complete!==true||![report.bytes,report.physical_lines,report.rows,report.blank_lines].every(count)||
    report.bytes>536870912||report.physical_lines>report.bytes||(report.bytes===0)!==(report.physical_lines===0)||
    report.rows>report.bytes/2||report.rows+report.blank_lines!==report.physical_lines||
    !Array.isArray(report.fields)||report.fields.length>256)return false;
  const fields=new Map(),encoder=new TextEncoder();
  let previousPath=null;
  for(const field of report.fields){
    if(!documentReopenKeys(field,['path','present','missing','types'])||!Array.isArray(field.path)||field.path.length<1||field.path.length>8||
      !field.path.every(key=>typeof key==='string'&&encoder.encode(key).length<=128)||
      !positive(field.present)||!count(field.missing)||field.present+field.missing!==report.rows||
      !documentReopenKeys(field.types,jsonlTypes)||!jsonlTypes.every(type=>count(field.types[type]))||
      jsonlTypes.reduce((total,type)=>total+field.types[type],0)!==field.present)return false;
    const key=JSON.stringify(field.path);
    if(fields.has(key)||previousPath&&compareJsonlPaths(previousPath,field.path,encoder)>=0)return false;
    previousPath=field.path;fields.set(key,field);
  }
  if(report.fields.reduce((n,field)=>n+encoder.encode(JSON.stringify(field.path)).length,0)>65536)return false;
  for(const field of fields.values()){
    if(field.path.length===1)continue;
    const parent=fields.get(JSON.stringify(field.path.slice(0,-1)));
    if(!parent||parent.types.object<field.present)return false;
  }
  return true;
}
const jsonlComparisonCodeLimit=4096;
function validJsonlSchemaReopen(side) {
  if(!documentReopenKeys(side,['lookup','receipt_sha256'])||!digest(side.receipt_sha256))return false;
  const lookup=side.lookup;
  if(!documentReopenKeys(lookup,['tenant','workspace','source','job_id'])||!validId(lookup.tenant)||
    !validId(lookup.workspace)||!validId(lookup.job_id)||!documentReopenKeys(lookup.source,['id','version','acl_revision'])||
    !validId(lookup.source.id)||!digest(lookup.source.version)||!positive(lookup.source.acl_revision))return false;
  return lookup.tenant===S.workspace?.tenant&&lookup.workspace===S.workspace?.workspace&&!!documentSearchSource(sourceKey(lookup));
}
function validJsonlComparison(view,request) {
  if(!documentReopenKeys(view,['policy_revision','baseline','comparison'])||view.policy_revision!==S.workspace?.policy_revision)return false;
  return ['baseline','comparison'].every(name=>{
    const side=request[name],result=view[name];
    return validJsonlSchemaReopen(side)&&result?.state==='completed'&&result.retryable===false&&
      result.receipt_sha256===side.receipt_sha256&&validJsonlSchemaView(result,side.lookup);
  });
}
function currentJsonlReopenCode() {
  const view=S.jsonlSchema,lookup=S.jsonlSchemaLookup;
  if(!lookup||view?.state!=='completed'||!validJsonlSchemaView(view,lookup))return '';
  const side={lookup,receipt_sha256:view.receipt_sha256};
  return validJsonlSchemaReopen(side)?JSON.stringify(side):'';
}
async function verifyJsonlComparison() {
  if(scopeLocked()||S.caps.jsonl_schema_comparison!==true||!S.workspace)return;
  const state=S.jsonlComparison;
  state.result=null;state.request=null;S.notice=null;scheduleExpiry();
  await task('jsonl-comparison',async()=>{
    let sides;
    try{
      sides=state.codes.map(code=>{
        if(new TextEncoder().encode(code).length>jsonlComparisonCodeLimit)throw Error();
        return JSON.parse(code);
      });
    }catch{throw new ApiError(400,'invalid_request');}
    if(!sides.every(validJsonlSchemaReopen)||sides[0].lookup.source.id===sides[1].lookup.source.id||
      sides[0].lookup.job_id===sides[1].lookup.job_id)throw new ApiError(400,'invalid_request');
    const request={baseline:sides[0],comparison:sides[1]};
    const result=await api('/v1/jobs/schema-jsonl/compare',request);
    if(S.jsonlComparison!==state||S.resuming)throw new Superseded();
    if(!validJsonlComparison(result,request))throw new ApiError(503,'service_unavailable');
    state.request=request;state.result=result;scheduleExpiry();
  });
}
async function recheckJsonlComparison() {
  const state=S.jsonlComparison,prior=state.result,request=state.request;
  state.result=null;
  const view=await api('/v1/jobs/schema-jsonl/compare',request);
  if(S.jsonlComparison!==state||!validJsonlComparison(view,request)||!exactDocumentValue(view,prior))throw new ApiError(409,'policy_stale');
  state.result=view;
}
function validFinanceView(view,job,kind='finance_job',approvedMetric=null) {
  const lookup=job.lookup;
  if(view.kind!==kind||view.metric_id!==lookup.metric_id||view.metric_version!==lookup.metric_version||
    !digest(view.receipt_sha256)||!digest(view.definition_sha256))return false;
  const metric=approvedMetric||S.metrics?.find(m=>m.id===lookup.metric_id&&m.version===lookup.metric_version);
  return (!metric||metric.definition_sha256===view.definition_sha256)&&validFinanceReport(view.result,lookup,metric);
}
function validFinanceReport(r,lookup,metric) {
  if(!r||r.version!==lookup.source.version||r.period!==lookup.period||
    !/^[A-Z]{3}$/.test(r.currency)||!['major','minor','thousands','millions'].includes(r.scale)||
    !['total','distinct_keys','matched','excluded','present','missing'].every(key=>countText(r[key])))return false;
  if(r.distinct_keys!==r.total||BigInt(r.matched)+BigInt(r.excluded)!==BigInt(r.total)||
    r.present!==r.matched||r.missing!=='0')return false;
  if(metric&&(metric.definition.currency.code!==r.currency||
    metric.definition.currency.scale!==r.scale))return false;
  return r.matched==='0'?r.sum===null:typeof r.sum==='string'&&/^-?\d+\.\d{12}$/.test(r.sum);
}
function acceptView(job,view,typed=true) {
  if(S.job!==job||view?.job_id!==job.lookup.job_id||!jobStates[view.state])
    throw new ApiError(503,'service_unavailable');
  if(job.status==='cancelled'&&view.state!=='cancelled')return;
  if(typed&&view.state==='completed'){
    if(job.kind==='finance'){
      if(!validFinanceView(view,job))throw new ApiError(503,'service_unavailable');
      if(S.finance?.receipt_sha256!==view.receipt_sha256)S.financeExport=defaultFinanceExport();
      S.finance=view;
    }else if(job.kind==='schema'){
      if(!validSchemaView(view,job.lookup))throw new ApiError(503,'service_unavailable');
      S.schema=view;
    }else if(job.kind==='jsonl-schema'){
      if(!validJsonlSchemaView(view,job.lookup))throw new ApiError(503,'service_unavailable');
      S.jsonlSchema=view;S.jsonlSchemaLookup=structuredClone(job.lookup);
    }else if(job.kind==='quality'){
      if(view.kind!=='quality_job'||!digest(view.receipt_sha256)||!validQualityReport(view.result,job.lookup))
        throw new ApiError(503,'service_unavailable');
      if(S.quality?.job_id!==view.job_id||S.quality.receipt_sha256!==view.receipt_sha256)S.forms.quality.approvalKey=null;
      if(S.approval&&S.approval.operation.artifact_sha256!==view.receipt_sha256){S.approval=null;S.released=null;S.forms.quality.approvalId='';}
      S.quality=view;S.qualityContext=structuredClone(job.lookup);
    }else if(view.verified_sha256===job.lookup.source.version){
      setNotice(t('The service verified this exact source version.','השירות אימת את גרסת המקור המדויקת.'));
    }else throw new ApiError(503,'service_unavailable');
  }
  job.status=view.state;job.view=view;
}
async function submitJob(job) {
  await task('job-submit',async()=>{
    try {const view=await api(job.route,job.submission);if(S.job===job)acceptView(job,view);}
    catch(error){
      if(S.job===job&&job.status!=='cancelled'){
        job.status=error instanceof ApiError&&error.status!==503?'failed':'unknown';
      }
      throw error;
    }
  },{job:true});
}
function startJob(kind,body) {
  if(scopeLocked()||!selectedScope()||!has('submit_job'))return;
  if(kind==='finance'&&(!body.period||!body.period.trim())){announce(t('Enter the exact period value.','ציינו את ערך התקופה המדויק.'),'error');return;}
  const lookup={...body,job_id:hexId()};
  S.notice=null;
  if(kind==='finance'){S.forms.run.jobId=lookup.job_id;S.finance=null;S.financeExport=defaultFinanceExport();}
  if(kind==='schema'){S.forms.schema.jobId=lookup.job_id;S.schema=null;}
  if(kind==='jsonl-schema'){S.forms.schema.jsonlJobId=lookup.job_id;S.jsonlSchema=null;S.jsonlSchemaLookup=null;}
  if(kind==='quality'){S.forms.quality.jobId=lookup.job_id;S.forms.quality.approvalId='';S.forms.quality.approvalKey=null;S.quality=null;S.qualityContext=null;S.approval=null;S.released=null;}
  const job=installJob(kind,lookup,'submitting',true);
  void submitJob(job);
}
function restoreJob(kind,lookup) {
  if(scopeLocked()||!validId(lookup.job_id)||kind==='finance'&&!lookup.period){announce(t('Enter the exact job ID and original request.','ציינו את מזהה המשימה והבקשה המקורית המדויקים.'),'error');return;}
  const job=installJob(kind,lookup,'unknown');
  if(kind==='finance'){S.finance=null;S.financeExport=defaultFinanceExport();}
  if(kind==='schema'){S.forms.schema.jobId=lookup.job_id;S.schema=null;}
  if(kind==='jsonl-schema'){S.forms.schema.jsonlJobId=lookup.job_id;S.jsonlSchema=null;S.jsonlSchemaLookup=null;}
  if(kind==='quality'){
    if(JSON.stringify(S.qualityContext)!==JSON.stringify(lookup)){S.approval=null;S.released=null;S.forms.quality.approvalId='';S.forms.quality.approvalKey=null;}
    S.quality=null;S.qualityContext=null;
  }
  void checkJob(job);
}
async function checkJob(job=S.job) {
  if(!job||open('job-status'))return;
  if(job.kind==='jsonl-schema'&&S.job===job){
    S.jsonlSchema=null;S.jsonlSchemaLookup=null;
    if(job.status==='completed')job.status='unknown';
  }
  await task('job-status',async()=>{
    const view=await api(job.statusRoute,job.lookup);
    acceptView(job,view);
  },{job:true});
}
async function cancelJob() {
  const job=S.job;
  if(!job||terminal.has(job.status))return;
  await task('job-cancel',async()=>{
    const {tenant,workspace,source,job_id}=job.lookup;
    const view=await api('/v1/jobs/cancel',{tenant,workspace,source,job_id});
    acceptView(job,view,false);
    if(view.state==='cancelled')setNotice(t('The service cancelled the job.','השירות ביטל את המשימה.'));
  },{job:true});
}
function activity() {
  const job=S.job;
  if(!job)return null;
  return el('section',{class:terminal.has(job.status)?'activity activity-terminal':'activity','aria-label':t('Current job','משימה נוכחית')},
    el('div',{class:'status-line',role:'status'},
      (['queued','running','submitting'].includes(job.status)||open('job-status')||open('job-cancel'))&&el('span',{class:'spinner','aria-hidden':'true'}),
      el('strong',{},labelText(jobStates,job.status)),bdi(job.lookup.job_id,true),
      !terminal.has(job.status)&&el('small',{id:'job-elapsed'},'')),
    actionRow(button(t('Check status','בדיקת מצב'),()=>void checkJob(),'small',open('job-status')),
      !terminal.has(job.status)&&button(t('Cancel job','ביטול משימה'),()=>void cancelJob(),'small danger',open('job-cancel')),
      job.status==='unknown'&&job.canRetry&&button(t('Retry same request','ניסיון חוזר של אותה בקשה'),()=>void submitJob(job),'small',open('job-submit')),
      button(t('Copy job ID','העתקת מזהה משימה'),()=>copy(job.lookup.job_id),'small'),
      !open('job-submit')&&button(t('Close job tracking','סגירת מעקב משימה'),()=>{
        if(!terminal.has(job.status)&&!confirm(t('The server may still be processing this job. Close tracking?','ייתכן שהשירות עדיין מעבד את המשימה. לסגור מעקב?')))return;
        S.job=null;render();
      },'small')));
}
function useSchemaForQuality() {
  const report=S.schema?.result;
  if(!report||scopeLocked()||report.fields.length>128)return;
  const form=S.forms.quality;
  form.header=report.header;
  form.fields=report.fields.map(field=>field.name).join('\n');
  form.jobId='';
  void openPanel('quality');
}
function useSchemaForMetric() {
  const report=S.schema?.result;
  if(!report||scopeLocked()||!report.exact_header||report.fields.length<4)return;
  const draft=S.forms.metric;
  draft.schema=report.fields.map(field=>({name:field.name,kind:field.kind}));
  // A detected type is not a business measure, currency or record key.
  for(const key of ['amount','currency','period','key']){
    if(!draft.schema.some(field=>field.name===draft[key]))draft[key]='';
  }
  void openPanel('metrics');
}
function jsonlSchemaPanel() {
  if(!S.caps.jsonl_schema_discovery)return null;
  const view=S.jsonlSchema,report=view?.result,locked=scopeLocked(),code=S.caps.jsonl_schema_comparison===true?currentJsonlReopenCode():'';
  const headings=[t('Field path (JSON keys)','נתיב שדה (מפתחות JSON)'),t('Present','קיים'),t('Missing','חסר'),...jsonlTypes.map(type=>labelText(jsonlTypeLabels,type))];
  return [card(t('Discover the JSON Lines schema','גילוי סכמת JSON Lines'),
    muted(t('Inspect every record in the selected JSON Lines source. Nested object paths and each observed value type are counted. Arrays are counted as arrays; their individual elements do not become separate record fields.',
      'בדקו כל רשומה במקור JSON Lines הנבחר. נתיבי אובייקטים מקוננים וכל סוג ערך שנצפה נספרים. מערכים נספרים כמערכים; הרכיבים שבתוכם אינם הופכים לשדות נפרדים של הרשומה.')),
    button(t('Inspect JSON Lines fields','בדיקת שדות JSON Lines'),()=>startJob('jsonl-schema',scoped()),'primary',locked,'jsonl-schema-run'),
    detailBox(t('Check an existing JSON Lines inspection','בדיקת משימת JSON Lines קיימת'),
      field('jsonl-schema-job-id',t('Job ID','מזהה משימה'),S.forms.schema.jsonlJobId,value=>{S.forms.schema.jsonlJobId=value;},{dir:'ltr',disabled:running()}),
      button(t('Check JSON Lines status','בדיקת מצב JSON Lines'),()=>restoreJob('jsonl-schema',{...scoped(),job_id:S.forms.schema.jsonlJobId}),'small',locked,'jsonl-schema-status'))),
    report&&el('section',{class:'card',id:'jsonl-schema-result'},
      el('h2',{},t('Verified JSON Lines structure','מבנה JSON Lines מאומת')),
      kv([[t('Records','רשומות'),bdi(report.rows,true)],[t('Physical lines','שורות פיזיות'),bdi(report.physical_lines,true)],
        [t('Blank lines','שורות ריקות'),bdi(report.blank_lines,true)],[t('Total source bytes','סך בתי המקור'),byteEvidence(report.bytes)],
        [t('Observed field paths','נתיבי שדות שנצפו'),bdi(report.fields.length,true)]]),
      muted(t('Missing means the field path is absent from a record. An explicit JSON null is a present value and counted separately.',
        'חסר פירושו שנתיב השדה אינו קיים ברשומה. ערך JSON null מפורש קיים ברשומה ונספר בנפרד.')),
      report.fields.length?el('div',{class:'table-scroll'},el('table',{id:'jsonl-schema-fields'},
        el('thead',{},el('tr',{},headings.map(label=>el('th',{scope:'col'},label)))),
        el('tbody',{},report.fields.map(field=>el('tr',{},el('th',{scope:'row'},bdi(JSON.stringify(field.path),true)),
          el('td',{},bdi(field.present,true)),el('td',{},bdi(field.missing,true)),
          ...jsonlTypes.map(type=>el('td',{},bdi(field.types[type],true)))))))):
        muted(t('No field paths were present in the complete source.','לא נמצאו נתיבי שדות במקור המלא.')),
      detailBox(t('Verification receipt','קבלת אימות'),kv([[t('Receipt SHA-256','טביעת קבלה'),bdi(view.receipt_sha256,true)],
        [t('Source version','גרסת מקור'),bdi(report.version,true)]]),button(t('Copy receipt','העתקת קבלה'),()=>copy(view.receipt_sha256),'small'),
        code&&el('div',{class:'stack'},muted(t('Save this metadata-only code to compare with another verified source.','שמרו את הקוד המכיל מטא־נתונים בלבד כדי להשוות למקור מאומת נוסף.')),
          el('pre',{id:'jsonl-schema-comparison-code',dir:'ltr'},code),
          button(t('Copy schema comparison code','העתקת קוד השוואת סכמה'),()=>copy(code),'small')))),
    S.caps.jsonl_schema_comparison===true&&jsonlComparisonPanel()];
}
function jsonlComparisonPanel() {
  const state=S.jsonlComparison,locked=scopeLocked();
  return card(t('Compare verified JSON Lines structures','השוואת מבני JSON Lines מאומתים'),
    muted(t('Paste comparison codes from two independently inspected, currently authorized sources in this workspace.','הדביקו קודי השוואה משני מקורות שנבדקו בנפרד ומורשים כעת בסביבת עבודה זו.')),
    state.codes.map((code,index)=>field('jsonl-comparison-code-'+index,index===0?t('Baseline code','קוד מקור בסיס'):t('Comparison code','קוד מקור להשוואה'),code,value=>{
      state.codes[index]=value;
      if(state.result){state.result=null;state.request=null;scheduleExpiry();render();}
    },{multiline:true,rows:2,dir:'ltr',autocomplete:'off',spellcheck:'false',maxlength:jsonlComparisonCodeLimit,disabled:locked})),
    button(t('Verify and compare schemas','אימות והשוואת סכמות'),()=>void verifyJsonlComparison(),'small',locked,'jsonl-comparison-verify'),
    state.result&&jsonlComparisonResult(state.request,state.result));
}
function jsonlComparisonResult(request,view) {
  if(!validJsonlComparison(view,request))return null;
  const a=view.baseline.result,b=view.comparison.result,encoder=new TextEncoder();
  const left=new Map(a.fields.map(field=>[JSON.stringify(field.path),field]));
  const right=new Map(b.fields.map(field=>[JSON.stringify(field.path),field]));
  const paths=Array.from(new Set([...left.keys(),...right.keys()])).map(key=>JSON.parse(key));
  paths.sort((first,second)=>compareJsonlPaths(first,second,encoder));
  const counts=field=>field?el('span',{},jsonlTypes.filter(type=>field.types[type]>0).map(type=>el('div',{},labelText(jsonlTypeLabels,type),' ',bdi(field.types[type],true)))):'—';
  const coverage=(field,rows)=>[bdi(field?.present??0,true),' / ',bdi(field?.missing??rows,true)];
  const headings=[t('Field path','נתיב שדה'),t('Observed in','נצפה במקור'),t('Baseline present / missing','קיים / חסר בבסיס'),
    t('Baseline types','סוגים בבסיס'),t('Comparison present / missing','קיים / חסר בהשוואה'),t('Comparison types','סוגים בהשוואה')];
  return el('section',{class:'stack',id:'jsonl-comparison-result'},el('h3',{},t('Verified schema comparison','השוואת סכמות מאומתת')),
    kv([[t('Baseline source','מקור בסיס'),bdi(request.baseline.lookup.source.id)],[t('Baseline records','רשומות בבסיס'),bdi(a.rows,true)],
      [t('Comparison source','מקור להשוואה'),bdi(request.comparison.lookup.source.id)],[t('Comparison records','רשומות בהשוואה'),bdi(b.rows,true)]]),
    muted(t('These counts describe the complete observed records in each source. Identical paths do not by themselves establish identical business meaning.','הספירות מתארות את כל הרשומות שנבדקו בכל מקור. נתיבים זהים לבדם אינם קובעים משמעות עסקית זהה.')),
    el('div',{class:'table-scroll'},el('table',{id:'jsonl-comparison-table'},el('thead',{},el('tr',{},headings.map(label=>el('th',{scope:'col'},label)))),
      el('tbody',{},paths.map(path=>{
        const key=JSON.stringify(path),first=left.get(key),second=right.get(key);
        return el('tr',{},el('th',{scope:'row'},bdi(key,true)),
          el('td',{},first&&second?t('Both','שניהם'):first?t('Baseline only','בסיס בלבד'):t('Comparison only','השוואה בלבד')),
          el('td',{},coverage(first,a.rows)),el('td',{},counts(first)),el('td',{},coverage(second,b.rows)),el('td',{},counts(second)));
      })))),
    !paths.length&&muted(t('Neither source had observed field paths.','לא נמצאו נתיבי שדות שנצפו בשני המקורות.')),
    detailBox(t('Verification receipts','קבלות אימות'),kv([[t('Baseline receipt SHA-256','טביעת קבלת הבסיס'),bdi(view.baseline.receipt_sha256,true)],
      [t('Comparison receipt SHA-256','טביעת קבלת ההשוואה'),bdi(view.comparison.receipt_sha256,true)]])));
}
function schemaPanel() {
  const view=S.schema;
  const report=view?.result;
  const kinds={text:['Text','טקסט'],decimal:['DECIMAL(38,12)','DECIMAL(38,12)'],date:['Date','תאריך'],timestamp:['Timestamp','חותמת זמן']};
  return el('div',{class:'stack'},
    heading(t('Source fields','עמודות המקור'),t('Inspect the selected source structure before defining calculations or quality checks.',
      'בדקו את מבנה המקור הנבחר לפני הגדרת חישובים או בדיקות איכות.')),
    S.caps.csv_schema_discovery&&card(t('Discover the CSV schema','גילוי סכמת CSV'),
      muted(t('The service verifies the complete source version and inspects the reader’s detected header, ordered columns and types. Type detection may use a sample. Each subsequent calculation verifies its own full data coverage.',
        'השירות מאמת את גרסת המקור המלאה ומציג את שורת הכותרת, סדר העמודות וסוגי הנתונים שזוהו על ידי הקורא. זיהוי הסוגים עשוי להתבסס על מדגם. כל חישוב בהמשך מאמת את הכיסוי המלא של הנתונים שלו.')),
      button(t('Inspect fields','בדיקת עמודות'),()=>startJob('schema',scoped()),'primary',scopeLocked()),
      detailBox(t('Check an existing schema inspection','בדיקת משימת גילוי קיימת'),
        field('schema-job-id',t('Job ID','מזהה משימה'),S.forms.schema.jobId,value=>{S.forms.schema.jobId=value;},{dir:'ltr',disabled:running()}),
        button(t('Check status','בדיקת מצב'),()=>restoreJob('schema',{...scoped(),job_id:S.forms.schema.jobId}),'small',scopeLocked()))),
    report&&card(t('Detected source schema','סכמת המקור שזוהתה'),
      kv([[t('Detected header','שורת כותרת שזוהתה'),report.header?t('Present','קיימת'):t('Absent','ללא כותרת')],
        [t('Columns','עמודות'),bdi(report.fields.length,true)],
        [t('Original header agreement','התאמה לכותרת המקורית'),report.exact_header?t('Exact match','התאמה מדויקת'):t('Exact match unavailable','התאמה מדויקת אינה זמינה')]]),
      el('div',{class:'table-scroll'},el('table',{},el('thead',{},el('tr',{},el('th',{scope:'col'},t('Field','עמודה')),
        el('th',{scope:'col'},t('Detected type','סוג שזוהה')))),el('tbody',{},report.fields.map(field=>
          el('tr',{},el('td',{},bdi(field.name)),el('td',{},labelText(kinds,field.kind))))))),
      muted(t('Review these fields before confirmation. A metric requires a matching original header, four distinct business fields and an independently approved definition.',
        'בדקו את העמודות לפני האישור. מדד דורש התאמה לכותרת המקורית, ארבע עמודות עסקיות נפרדות והגדרה שאושרה בביקורת עצמאית.')),
      actionRow(S.caps.csv_quality&&button(t('Use detected fields for quality check','שימוש בעמודות שזוהו לבדיקת איכות'),useSchemaForQuality,'primary',scopeLocked()||report.fields.length>128),
        S.caps.finance_metrics&&button(t('Use detected schema in metric draft','שימוש בסכמה שזוהתה בטיוטת מדד'),useSchemaForMetric,'',scopeLocked()||!report.exact_header||report.fields.length<4)),
      detailBox(t('Verification receipt','קבלת אימות'),kv([[t('Receipt SHA-256','טביעת קבלה'),bdi(view.receipt_sha256,true)],
        [t('Source version','גרסת מקור'),bdi(report.version,true)]]),button(t('Copy receipt','העתקת קבלה'),()=>copy(view.receipt_sha256),'small'))),jsonlSchemaPanel());
}
function financeResult(view) {
  const result=view.result;
  return card(t('Verified financial result','תוצאה כספית מאומתת'),
    el('div',{class:'hero-value'},result.sum===null?t('No matching records','אין רשומות תואמות'):
      [el('bdi',{class:'exact',dir:'ltr'},result.sum),' ',bdi(result.currency,true)]),
    muted(t('Declared source units','יחידות המקור שהוגדרו')+' · '+scaleLabel(result.scale)),
    kv([[t('Period','תקופה'),bdi(result.period)],[t('Metric version','גרסת מדד'),bdi(view.metric_version,true)]]),
    el('div',{class:'metric-coverage'},[
      [t('Total records','כל הרשומות'),result.total],[t('Matched','תואמות'),result.matched],
      [t('Excluded','לא נכללו'),result.excluded],[t('Distinct keys','מפתחות ייחודיים'),result.distinct_keys],
      [t('Present amounts','סכומים קיימים'),result.present],[t('Missing amounts','סכומים חסרים'),result.missing]
    ].map(([label,value])=>el('div',{},el('small',{},label),el('strong',{},bdi(value,true))))),
    detailBox(t('Verification receipt','קבלת אימות'),kv([[t('Receipt SHA-256','טביעת קבלה'),bdi(view.receipt_sha256,true)],
      [t('Definition SHA-256','טביעת הגדרה'),bdi(view.definition_sha256,true)],[t('Source version','גרסת מקור'),bdi(result.version,true)]])),
    financeResourceEvidence(view.resources));
}

const financeExportFileSpecs=[['finance-report.csv','text/csv; charset=utf-8'],['finance-evidence.json','application/json']];
const financeExportKind='finance-report-export-v1';
function validFinanceFiles(files,manifest=false) {
  return Array.isArray(files)&&files.length===financeExportFileSpecs.length&&files.every((file,index)=>
    file.filename===financeExportFileSpecs[index][0]&&file.media_type===financeExportFileSpecs[index][1]&&digest(file.sha256)&&
    (manifest?positive(file.bytes)&&file.bytes<=512*1024:typeof file.content==='string'&&file.content.length<=512*1024));
}
async function utf8Digest(value) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))),n=>n.toString(16).padStart(2,'0')).join('');
}
function expectedFinanceCsv(e) {
  const l=e.lookup,r=e.report,rows=[
    ['field','exact_value'],['metric_name','text:'+e.metric_definition.name],['metric_id','text:'+l.metric_id],
    ['metric_version','integer:'+l.metric_version],['source_id','text:'+l.source.id],['source_version','sha256:'+l.source.version],
    ['source_acl_revision','integer:'+l.source.acl_revision],['policy_revision','integer:'+e.policy_revision],
    ['period','text:'+r.period],['currency','text:'+r.currency],['source_units','text:'+r.scale],
    ['sum',r.sum===null?'null:no_matches':'decimal:'+r.sum],['total_records','integer:'+r.total],
    ['distinct_keys','integer:'+r.distinct_keys],['matched_records','integer:'+r.matched],['excluded_records','integer:'+r.excluded],
    ['present_amounts','integer:'+r.present],['missing_amounts','integer:'+r.missing],['definition_sha256','sha256:'+e.definition_sha256],
    ['finance_receipt_sha256','sha256:'+e.finance_receipt_sha256],['runtime_sha256','sha256:'+e.runtime_sha256]];
  return rows.map(row=>row.map(value=>'"'+String(value).replaceAll('"','""')+'"').join(',')).join('\r\n')+'\r\n';
}
async function verifiedFinanceArtifact(raw,approval) {
  const epoch=S.epoch;
  const fail=()=>{throw new ApiError(503,'service_unavailable')};
  if(typeof raw!=='string'||raw.length>512*1024||await utf8Digest(raw)!==approval.operation.artifact_sha256)fail();
  let artifact,evidence;
  try {artifact=JSON.parse(raw);evidence=JSON.parse(artifact.files[1].content);}catch{fail()}
  if(artifact.kind!==financeExportKind||!validFinanceFiles(artifact.files))fail();
  const l=evidence.lookup;
  if(evidence.kind!==financeExportKind||evidence.owner!==approval.scope.actor||evidence.policy_revision!==approval.policy_revision||
    evidence.policy_revision!==S.workspace?.policy_revision||
    !l||l.tenant!==S.workspace?.tenant||l.workspace!==S.workspace?.workspace||sourceKey({source:l.source})!==sourceKey(S.source)||
    !validId(l.metric_id)||!positive(l.metric_version)||!validId(l.job_id)||!digest(evidence.finance_receipt_sha256)||
    !digest(evidence.definition_sha256)||!digest(evidence.runtime_sha256)||typeof evidence.metric_definition?.name!=='string'||
    sourceKey({source:evidence.metric_definition.source})!==sourceKey(S.source)||
    !validFinanceReport(evidence.report,l,{definition:evidence.metric_definition})||
    artifact.files[0].content!==expectedFinanceCsv(evidence))fail();
  for(const file of artifact.files)if(await utf8Digest(file.content)!==file.sha256)fail();
  if(epoch!==S.epoch)throw new Superseded();
  return {...artifact,evidence};
}
function financeExportPreview(artifact) {
  if(!artifact)return null;
  const e=artifact.evidence;
  return el('div',{class:'stack'},
    kv([[t('Metric','מדד'),bdi(e.metric_definition.name)],[t('Period','תקופה'),bdi(e.report.period)],
      [t('Exact source amount','סכום מקור מדויק'),e.report.sum===null?t('No matching records','אין רשומות תואמות'):bdi(e.report.sum,true)],
      [t('Currency','מטבע'),bdi(e.report.currency,true)],[t('Declared source units','יחידות המקור שהוגדרו'),scaleLabel(e.report.scale)],
      [t('Finance receipt SHA-256','טביעת קבלה כספית'),bdi(e.finance_receipt_sha256,true)]]),
    muted(t('CSV values have text type prefixes to preserve every decimal digit in spreadsheets. The JSON evidence contains the unmodified exact values and approved definition.',
      'ערכי CSV מכילים קידומות סוג טקסט כדי לשמור על כל הספרות העשרוניות בגיליונות. ראיות JSON כוללות את הערכים המדויקים ללא שינוי ואת ההגדרה המאושרת.')),
    ...artifact.files.map(file=>detailBox(file.filename,kv([[t('File type','סוג קובץ'),bdi(file.media_type)],
      [t('File SHA-256','טביעת קובץ'),bdi(file.sha256,true)]]),el('pre',{dir:'auto'},file.content))));
}
function financeReportsAvailable() {
  return selectedScope()&&S.caps.finance_exports===true&&has('export');
}
function financeReportsPanel() {
  return el('div',{class:'stack'},
    heading(t('Financial reports','דוחות כספיים'),
      t('Select the original source and enter your approval ID to check or recover a report.',
        'בחרו את המקור המקורי והזינו את מזהה האישור שלכם כדי לבדוק או לשחזר דוח.')),
    financeExportPanel());
}
function financeExportPanel() {
  const state=S.financeExport,approval=state.approval,locked=scopeLocked(),decisionLive=approvalDecisionLive(approval);
  return card(t('Editable financial report release','שחרור דוח כספי עריך'),
    muted(t('Request independent review of the verified result as an exact CSV report and JSON evidence. Both files share one approval.',
      'בקשו בדיקה בלתי תלויה של התוצאה המאומתת כדוח CSV מדויק וראיות JSON. שני הקבצים כלולים באישור יחיד.')),
    S.finance&&S.job?.kind==='finance'&&S.finance.job_id===S.job.lookup.job_id&&
      el('div',{class:'stack'},field('finance-export-ttl',t('Approval validity (seconds)','תוקף האישור (שניות)'),state.ttl,value=>{state.ttl=value;},
        {type:'number',min:1,max:86400,disabled:locked}),
      button(t('Request financial report approval','בקשת אישור לדוח כספי'),()=>void requestFinanceExport(),'primary',locked,'finance-export-request')),
    field('finance-export-id',t('Financial report approval ID','מזהה אישור דוח כספי'),state.id,value=>{
      state.id=value;state.approval=null;state.files=null;state.released=null;render();
    },{dir:'ltr',disabled:locked}),
    button(t('Check financial approval status','בדיקת מצב אישור כספי'),()=>void checkFinanceExport(),'small',locked,'finance-export-check'),
    approval&&el('div',{class:'stack',id:'finance-export-approval'},
      kv([[t('Request ID','מזהה בקשה'),bdi(approval.id,true)],
        [t('State','מצב'),approval.consumption?t('Released','שוחרר'):approval.decision?t('Approved','אושר'):t('Pending review','ממתין לאישור')],
        [t('Expires','תוקף עד'),moment(approval.expires_ms)],[t('Artifact SHA-256','טביעת תוצר'),bdi(approval.operation.artifact_sha256,true)]]),
      state.files&&state.files.map(file=>kv([[t('File','קובץ'),bdi(file.filename)],[t('File SHA-256','טביעת קובץ'),bdi(file.sha256,true)]])),
      button(t('Copy approval ID','העתקת מזהה אישור'),()=>copy(approval.id),'small'),
      approval.decision&&!decisionLive&&muted(t('The independent approval expired. Request a new approval.','תוקף האישור הבלתי תלוי פג. בקשו אישור חדש.')),
      decisionLive&&!approval.consumption&&button(t('Release approved financial files','שחרור קבצים כספיים מאושרים'),
        ()=>void releaseFinanceExport(approval),'primary',locked,'finance-export-release'),
      decisionLive&&approval.consumption&&!state.released&&button(t('Recover released financial files','שחזור קבצים כספיים ששוחררו'),()=>void releaseFinanceExport(approval,true),'primary',locked,'finance-export-recover')),
    decisionLive&&state.released&&el('section',{class:'stack',id:'finance-export-released'},
      pill(t('Financial files released','הקבצים הכספיים שוחררו')),
      kv([[t('Consumption receipt','קבלת שחרור'),bdi(state.released.consumption.receipt_sha256,true)]]),
      financeExportPreview(state.released.artifact),
      button(t('Download editable CSV','הורדת CSV עריך'),()=>void downloadFinanceExport(0),'primary',locked,'finance-export-download-csv'),
      button(t('Download exact JSON evidence','הורדת ראיות JSON מדויקות'),()=>void downloadFinanceExport(1),'small',locked,'finance-export-download-json')));
}
async function requestFinanceExport() {
  const state=S.financeExport,view=S.finance,lookup=S.job?.lookup;
  if(!lookup||view?.job_id!==lookup.job_id)return;
  await task('finance-export-request',async()=>{
    const ttl=Number(state.ttl);
    if(!Number.isInteger(ttl)||ttl<1||ttl>86400)throw new ApiError(400,'invalid_request');
    const signature=JSON.stringify([lookup,ttl]);
    if(state.key?.signature!==signature)state.key={signature,value:hexId()};
    const response=await api('/v1/approvals/request-finance',{lookup,approval_key:state.key.value,ttl_seconds:ttl});
    const approval=response.approval;
    if(!boundApproval(approval)||approval.scope.actor!==S.actor||!digest(approval.operation?.artifact_sha256)||
      response.finance_receipt_sha256!==view.receipt_sha256||!validFinanceFiles(response.files,true))throw new ApiError(503,'service_unavailable');
    state.approval=approval;state.id=approval.id;state.files=response.files;state.released=null;
    setNotice(t('The financial report is awaiting independent approval.','הדוח הכספי ממתין לאישור בלתי תלוי.'));
  });
}
async function checkFinanceExport() {
  const state=S.financeExport;
  await task('finance-export-status',async()=>{
    if(!digest(state.id))throw new ApiError(400,'invalid_request');
    const approval=await api('/v1/approvals/status-finance',{...scoped(),approval_id:state.id});
    if(!boundApproval(approval,state.id)||approval.scope.actor!==S.actor||!digest(approval.operation?.artifact_sha256))
      throw new ApiError(503,'service_unavailable');
    if(state.approval?.operation.artifact_sha256!==approval.operation.artifact_sha256){state.files=null;state.released=null;}
    state.approval=approval;
  });
}
async function releaseFinanceExport(approval,recover=false) {
  if(!approvalDecisionLive(approval)||!!approval.consumption!==recover){render();return;}
  if(!recover&&!confirm(t('Release these independently approved financial files once?','לשחרר פעם אחת את הקבצים הכספיים שאושרו באופן בלתי תלוי?')))return;
  const state=S.financeExport;
  await task(recover?'finance-export-recover':'finance-export-release',async()=>{
    const lookup={...scoped(),approval_id:approval.id};
    const result=recover?await api('/v1/approvals/recover-finance',approvalRecoveryRequest(approval,lookup)):
      await releaseReportOnce('finance',lookup,state,approval,()=>S.financeExport===state&&financeReportsAvailable());
    if(!result)return;
    const consumption=result.consumption;
    if(consumption?.id!==approval.id||consumption.action_sha256!==approval.action_sha256||consumption.scope?.actor!==S.actor||
      !digest(consumption.receipt_sha256))throw new ApiError(503,'service_unavailable');
    if(recover&&consumption.receipt_sha256!==approval.consumption.receipt_sha256)throw new ApiError(409,'job_conflict');
    const artifact=await verifiedFinanceArtifact(result.artifact_json,approval);
    if(state.files&&state.files.some((file,index)=>file.sha256!==artifact.files[index].sha256||
      file.bytes!==new TextEncoder().encode(artifact.files[index].content).length))throw new ApiError(503,'service_unavailable');
    if(S.financeExport!==state||!approvalDecisionLive(approval))throw new ApiError(409,'job_conflict');
    state.released={artifact,consumption};state.approval={...approval,consumption};
    setNotice(t('The approved financial files are available to download.','הקבצים הכספיים המאושרים זמינים להורדה.'));
  });
}
async function downloadFinanceExport(index) {
  const state=S.financeExport,prior=state.released,approval=state.approval;
  if(!prior||!approval?.consumption)return;
  await task('finance-export-download',async()=>{
    const checked=await api('/v1/approvals/status-finance',{...scoped(),approval_id:approval.id});
    if(!boundApproval(checked,approval.id)||!approvalDecisionLive(checked)||checked.operation.artifact_sha256!==approval.operation.artifact_sha256||
      checked.consumption?.receipt_sha256!==prior.consumption.receipt_sha256)throw new ApiError(409,'job_conflict');
    const file=prior.artifact.files[index];
    const url=URL.createObjectURL(new Blob([file.content],{type:file.media_type}));
    const anchor=el('a',{href:url,download:file.filename});
    document.body.append(anchor);anchor.click();anchor.remove();setTimeout(()=>URL.revokeObjectURL(url),500);
  });
}
async function openFinanceExportReview(item) {
  const panel=S.panel;
  await task('detail',async()=>{
    const value=await api('/v1/approvals/review-finance',{...scoped(),approval_id:item.id});
    if(!boundApproval(value.approval,item.id)||value.approval.action_sha256!==item.action_sha256||value.approval.scope.actor===S.actor)
      throw new ApiError(409,'job_conflict');
    const artifact=await verifiedFinanceArtifact(value.artifact_json,value.approval);
    if(S.panel===panel)S.detail={kind:'reviewFinanceExport',value:{approval:value.approval,artifact}};
  });
}
async function approveFinanceExport(approval) {
  if(!confirm(t('Approve release of these exact verified financial files?','לאשר שחרור של הקבצים הכספיים המאומתים המדויקים?')))return;
  const artifact=S.detail?.value?.artifact;
  await task('decision',async()=>{
    const approved=await api('/v1/approvals/approve-finance',{...scoped(),approval_id:approval.id,action_sha256:approval.action_sha256});
    if(!boundApproval(approved,approval.id)||approved.action_sha256!==approval.action_sha256||approved.decision?.approver!==S.actor||
      approved.operation.artifact_sha256!==approval.operation.artifact_sha256)throw new ApiError(503,'service_unavailable');
    if(S.panel==='review')S.detail={kind:'approvedFinanceExport',value:{approval:approved,artifact}};
    if(S.pages.approvalReview)S.pages.approvalReview.items=S.pages.approvalReview.items.filter(item=>item.id!==approval.id);
    setNotice(t('The financial report release has been independently approved.','שחרור הדוח הכספי אושר באופן בלתי תלוי.'));
    await loadInbox('approvalReview');
  });
}

function qualityReport(report) {
  if(!validReport(report))return muted(t('No verified report available.','אין דוח מאומת זמין.'));
  return el('div',{class:'stack'},el('div',{class:'hero-value'},bdi(report.rows,true),' ',t('records','רשומות')),
    el('small',{},report.header?t('Header row included as field names','שורת כותרת משמשת לשמות העמודות'):t('No header row','ללא שורת כותרת')),
    el('div',{class:'table-scroll'},el('table',{},el('thead',{},el('tr',{},el('th',{scope:'col'},t('Field','עמודה')),
      el('th',{scope:'col',class:'number'},t('Present','קיימים')),el('th',{scope:'col',class:'number'},t('Missing','חסרים')))),
      el('tbody',{},report.fields.map(f=>el('tr',{},el('td',{},bdi(f.name)),el('td',{class:'number'},bdi(f.present,true)),el('td',{class:'number'},bdi(f.missing,true))))))));
}

// The composer maps a bounded question to a typed operation on the selected
// source. Only the confirmed, structured plan is sent to the service.
function investigationAvailable(kind) {
  if(S.caps.investigations!==true||!selectedScope()||!has('submit_job'))return false;
  if(kind==='profile')return S.caps.csv_schema_discovery&&S.caps.csv_quality;
  return kind==='compare_metric'&&has('read')&&S.caps.finance_metrics&&S.caps.metric_catalog;
}
function investigationIntent(question) {
  if(/\b(?:delete|drop|erase|insert|update|alter|rename|send|export|approve|retire|edit|write)\b|מחק|מחיק|ערוך|ייצוא|שלח|אשרו|הוצאה משימוש/iu.test(question))return null;
  if(/\b(?:compare|comparison|versus|vs|difference|change|trend)\b|השוו|השווא|הבדל|מגמה|שינוי/iu.test(question))return 'compare_metric';
  if(/\b(?:profile|inspect|schema|fields?|columns?|quality|missing|rows?|records?)\b|פרופיל|אפיו[ןנ]|סכמ[הת]|עמודות|שדות|איכות|חסרים|רשומות|שורות/iu.test(question))return 'profile';
  return null;
}
function investigationMetric(preview,metrics=S.metrics) {
  const plan=preview.body.plan;
  return metrics?.find(m=>m.id===plan.metric_id&&m.version===plan.metric_version&&m.definition_sha256===preview.definition_sha256);
}
function discardInvestigationComparison() {
  const inv=S.investigation;
  if(inv.intent!=='compare_metric')return;
  inv.preview=null;inv.result=null;inv.failed=false;inv.cancelled=false;inv.metric='';inv.issue='catalog';inv.model=null;
}
function questionMetric(question) {
  const normalized=question.toLowerCase();
  const matches=(S.metrics||[]).filter(m=>[m.id,m.definition.name].some(label=>
    typeof label==='string'&&label.length>0&&normalized.includes(label.toLowerCase())));
  return matches.length===1?matches[0].id:'';
}
function questionPeriods(question) {
  // Prefill an explicitly quoted pair or a simple pair of literal dates.
  // Ambiguous text and longer lists require the exact input.
  const quoted=question.match(/"([^"\r\n]+)"\s*(?:and|versus|vs\.?|,|ו-?|מול)\s*"([^"\r\n]+)"/iu);
  if(quoted&&question.match(/"/g).length===4)return quoted.slice(1,3).join('\n');
  const match=question.match(/(?<![\p{L}\p{N}-])(\d{4}(?:-\d{2}(?:-\d{2})?)?)\s*(?:and|versus|vs\.?|,|ו-?|מול)\s*(\d{4}(?:-\d{2}(?:-\d{2})?)?)(?![\p{L}\p{N}-])/iu);
  if(!match)return '';
  // Count the actual pair first, including a Hebrew conjunction with a
  // hyphen. An additional year-like value outside it needs clarification.
  const outside=question.slice(0,match.index)+question.slice(match.index+match[0].length);
  return /\d{4}/u.test(outside)?'':match.slice(1,3).join('\n');
}
function investigationPreview(plan,metric) {
  return {body:{...scoped(),policy_revision:S.workspace.policy_revision,investigation_id:hexId(),plan},
    definition_sha256:metric?.definition_sha256};
}
function prepareInvestigation(example) {
  if(scopeLocked()||!selectedScope())return;
  const inv=S.investigation;
  const question=(example??inv.input).trim();
  if(!question)return;
  S.notice=null;
  if(example===undefined&&S.caps.model_planning===true){void prepareModelInvestigation(question);return;}
  Object.assign(inv,{input:'',question,intent:investigationIntent(question),preview:null,result:null,metric:'',periods:'',issue:null,failed:false,cancelled:false,model:null,planning:null});
  if(!inv.intent)inv.issue='unsupported';
  else if(!investigationAvailable(inv.intent))inv.issue='unavailable';
  else if(inv.intent==='profile')inv.preview=investigationPreview({kind:'profile'});
  else {
    inv.metric=inv.catalogCurrent?questionMetric(question):'';
    inv.periods=questionPeriods(question);
  }
  render();
}
function planningScopeMatches(scope,expected) {
  return scope?.plan_id===expected.plan_id&&scope.tenant===expected.tenant&&scope.workspace===expected.workspace&&
    investigationScopeMatches(expected,scope.source,scope.policy_revision);
}
async function prepareModelInvestigation(question) {
  const inv=S.investigation;
  const scope={...scoped(),policy_revision:S.workspace.policy_revision,plan_id:hexId()};
  const active={scope,controller:new AbortController(),cancelled:false};
  Object.assign(inv,{input:'',question,intent:null,preview:null,result:null,metric:'',periods:'',issue:null,failed:false,cancelled:false,
    model:null,planning:active});
  await task('planning-preview',async()=>{
    try {
      const result=await api('/v1/planning/preview',{scope,question},AbortSignal.any([S.controller.signal,active.controller.signal]));
      if(inv!==S.investigation||inv.planning!==active||active.cancelled)throw new Superseded();
      if(!planningScopeMatches(result.scope,scope)||!digest(result.model_sha256)||typeof result.model!=='string'||
        !['ready','clarify'].includes(result.state))throw new ApiError(503,'service_unavailable');
      if(result.state==='clarify'){
        if(result.plan!==null||result.definition_sha256!==null||!['model_clarified','proposal_rejected','scope_unsupported'].includes(result.clarification_reason))
          throw new ApiError(503,'service_unavailable');
        inv.issue=result.clarification_reason==='scope_unsupported'?'scope_unsupported':result.clarification_reason==='proposal_rejected'?'proposal_rejected':'unsupported';return;
      }
      const plan=result.plan;
      if(result.clarification_reason!==null||!plan||!investigationAvailable(plan.kind))throw new ApiError(503,'service_unavailable');
      let metric=null;
      if(plan.kind==='compare_metric'){
        if(!Array.isArray(plan.periods)||plan.periods.length<2||plan.periods.length>12||new Set(plan.periods).size!==plan.periods.length||
          plan.periods.some(period=>typeof period!=='string'||!validateLabel(period)))throw new ApiError(503,'service_unavailable');
        metric=inv.catalogCurrent&&S.metrics?.find(item=>item.id===plan.metric_id&&item.version===plan.metric_version&&
          item.definition_sha256===result.definition_sha256);
        if(!metric){inv.issue='catalog';return;}
        inv.metric=metric.id;inv.periods=plan.periods.join('\n');
      }else if(plan.kind!=='profile'||result.definition_sha256!==null)throw new ApiError(503,'service_unavailable');
      inv.intent=plan.kind;
      inv.preview=investigationPreview(plan,metric);
      inv.preview.body.investigation_id=scope.plan_id;
      inv.model={name:result.model,digest:result.model_sha256};
    }catch(error){
      if(active.cancelled||error instanceof Superseded||error.name==='AbortError')return;
      inv.issue='planning_failed';throw error;
    }finally{if(inv.planning===active&&!open('planning-cancel'))inv.planning=null;}
  });
}
async function cancelModelInvestigation() {
  const inv=S.investigation,active=inv.planning;
  if(!active||!open('planning-preview'))return;
  await task('planning-cancel',async()=>{
    const result=await api('/v1/planning/cancel',active.scope);
    if(inv!==S.investigation||inv.planning!==active)throw new Superseded();
    if(result.state!=='cancelled'||!planningScopeMatches(result.scope,active.scope))throw new ApiError(503,'service_unavailable');
    active.cancelled=true;active.controller.abort();inv.preview=null;inv.model=null;inv.issue='planning_cancelled';inv.planning=null;
  });
}
function editInvestigation(key,value) {
  const inv=S.investigation;
  inv[key]=value;inv.preview=null;inv.result=null;inv.issue=null;inv.failed=false;inv.cancelled=false;inv.model=null;
  render();
}
function previewComparison() {
  const inv=S.investigation;
  if(scopeLocked()||!investigationAvailable('compare_metric')||open('metrics'))return;
  const metric=inv.catalogCurrent&&S.metrics?.find(m=>m.id===inv.metric);
  if(!metric){inv.issue='choose_metric';render();return;}
  const periods=inv.periods.split(/\r?\n/u);
  if(periods.length<2||periods.length>12||new Set(periods).size!==periods.length||
    periods.some(p=>!validateLabel(p)||new TextEncoder().encode(p).length>256)){
    inv.issue='periods';render();return;
  }
  inv.preview=investigationPreview({kind:'compare_metric',metric_id:metric.id,metric_version:metric.version,periods},metric);
  inv.model=null;
  inv.issue=null;inv.failed=false;inv.cancelled=false;inv.result=null;render();
}
function investigationScopeMatches(body,source=body.source,policyRevision=body.policy_revision) {
  const current=S.source?.source;
  return selectedScope()&&S.workspace.tenant===body.tenant&&S.workspace.workspace===body.workspace&&
    S.workspace.policy_revision===body.policy_revision&&body.policy_revision===policyRevision&&current.id===body.source.id&&
    current.version===body.source.version&&current.acl_revision===body.source.acl_revision&&
    source?.id===body.source.id&&source.version===body.source.version&&source.acl_revision===body.source.acl_revision;
}
function investigationReceipt(view,revision) {
  return view?.state==='completed'&&view.policy_revision===revision&&validId(view.job_id)&&digest(view.receipt_sha256);
}
function validInvestigationResult(view,preview) {
  const body=preview.body,plan=body.plan;
  if(!view?.source||!positive(view.policy_revision)||view.investigation_id!==body.investigation_id||view.kind!==plan.kind||
    !investigationScopeMatches(body,view.source,view.policy_revision))return false;
  const checked=receipt=>investigationReceipt(receipt,body.policy_revision);
  if(plan.kind==='profile'){
    const schema=view.schema;
    if(!checked(schema)||!validSchemaView(schema,body)||view.finance!=null&&(!Array.isArray(view.finance)||view.finance.length>0))return false;
    const report=schema.result;
    const needsSchema=report.fields.length>128||report.header&&!report.exact_header;
    if(view.state==='needs_schema')return needsSchema&&view.quality==null;
    const quality=view.quality;
    return view.state==='completed'&&!needsSchema&&checked(quality)&&quality.job_id!==schema.job_id&&quality.kind==='quality_job'&&
      validQualityReport(quality.result,{source:body.source,header:report.header,fields:report.fields.map(field=>field.name)});
  }
  const metric=investigationMetric(preview);
  if(view.state!=='completed'||view.schema!=null||view.quality!=null||!S.investigation.catalogCurrent||!metric||
    !Array.isArray(view.finance)||view.finance.length!==plan.periods.length)return false;
  const first=view.finance[0];
  const shared=first?.kind==='finance_comparison_job';
  if(shared?view.finance.some((receipt,index)=>receipt?.kind!==first.kind||receipt.job_id!==first.job_id||
      receipt.receipt_sha256!==first.receipt_sha256||receipt.result?.total!==first.result?.total||
      receipt.result?.distinct_keys!==first.result?.distinct_keys||(index>0&&receipt.resources!=null)):
    new Set(view.finance.map(receipt=>receipt?.job_id)).size!==view.finance.length)return false;
  if(!plan.periods.every((period,index)=>{
    const receipt=view.finance[index];
    return checked(receipt)&&receipt.definition_sha256===preview.definition_sha256&&
      validFinanceView(receipt,{lookup:{source:body.source,metric_id:plan.metric_id,metric_version:plan.metric_version,period}},
        shared?'finance_comparison_job':'finance_job')&&
      (receipt.result.sum===null||/^-?\d{1,26}\.\d{12}$/.test(receipt.result.sum));
  }))return false;
  return !shared||view.finance.reduce((sum,receipt)=>sum+BigInt(receipt.result.matched),0n)<=BigInt(first.result.total);
}
async function runInvestigation() {
  const inv=S.investigation,preview=inv.preview;
  if(!preview||inv.cancelled||scopeLocked()||open('metrics')||!investigationAvailable(preview.body.plan.kind)||!investigationScopeMatches(preview.body))return;
  if(preview.body.plan.kind==='compare_metric'&&(!inv.catalogCurrent||!investigationMetric(preview))){
    discardInvestigationComparison();render();return;
  }
  S.notice=null;inv.result=null;inv.failed=false;
  await task('investigation-run',async()=>{
    const scopeSignal=S.controller.signal;
    const controller=inv.controller=new AbortController();
    const abort=()=>controller.abort();
    scopeSignal.addEventListener('abort',abort,{once:true});
    try {
      const view=await api('/v1/investigations/run',preview.body,controller.signal);
      if(S.investigation!==inv||inv.preview!==preview)throw new Superseded();
      if(inv.cancelled)return;
      if(!validInvestigationResult(view,preview))throw new ApiError(503,'service_unavailable');
      inv.result=view;
    }catch(error){
      if(inv.cancelled)return;
      if(S.investigation===inv)inv.failed=true;
      throw error;
    }finally {
      scopeSignal.removeEventListener('abort',abort);
      inv.controller=null;
    }
  });
}
async function cancelInvestigation() {
  const inv=S.investigation,preview=inv.preview;
  if(!open('investigation-run')||!preview||!investigationScopeMatches(preview.body))return;
  await task('investigation-cancel',async()=>{
    const view=await api('/v1/investigations/cancel',preview.body);
    if(S.investigation!==inv||inv.preview!==preview)throw new Superseded();
    if(view.investigation_id!==preview.body.investigation_id||view.policy_revision!==preview.body.policy_revision||
      view.state!=='cancelled'||!investigationScopeMatches(preview.body))throw new ApiError(503,'service_unavailable');
    inv.cancelled=true;inv.result=null;inv.failed=false;S.notice=null;
    inv.controller?.abort();
  });
}
function investigationIssue(issue) {
  const messages={
    unsupported:t('Choose a source profile or a comparison of an approved metric across periods. Rephrase your question or select an example.',
      'בחרו אפיון מקור או השוואה של מדד מאושר בין תקופות. נסחו את השאלה מחדש או בחרו דוגמה.'),
    unavailable:t('Your current source permissions or service configuration do not allow this investigation.',
      'הרשאות המקור או הגדרות השירות הנוכחיות אינן מאפשרות חקירה זו.'),
    catalog:t('The approved metric catalog could not be verified for this plan. Refresh the catalog and select the current version.',
      'לא ניתן לאמת את קטלוג המדדים המאושרים לתוכנית זו. רעננו את הקטלוג ובחרו בגרסה העדכנית.'),
    scope_unsupported:t('This investigation uses the selected authorized source. Select the intended workspace and source, then prepare a new plan.','חקירה זו משתמשת במקור המורשה שנבחר. בחרו את סביבת העבודה והמקור המבוקשים והכינו תוכנית חדשה.'),
    proposal_rejected:t('The proposed metric or periods could not be verified. Specify the exact approved metric and period values.','לא ניתן לאמת את המדד או התקופות שהוצעו. ציינו את המדד המאושר ואת ערכי התקופות המדויקים.'),
    planning_failed:t('The model could not prepare a verified plan preview. Rephrase the question or select an example.','המודל לא הצליח להכין תצוגת תוכנית מאומתת. נסחו מחדש או בחרו דוגמה.'),
    planning_cancelled:t('Plan preparation cancelled.','הכנת התוכנית בוטלה.'),
    choose_metric:t('Select an approved metric for this source.', 'בחרו מדד מאושר למקור זה.'),
    periods:t('Enter 2–12 distinct, exact stored period values, one per line.', 'הזינו 2–12 ערכי תקופה מדויקים ושונים כפי שהם נשמרו במקור, ערך אחד בכל שורה.')
  };
  return messages[issue];
}
function investigationCompareForm(inv) {
  const locked=scopeLocked()||open('metrics');
  const metrics=inv.catalogCurrent?S.metrics||[]:[];
  const metric=metrics.find(m=>m.id===inv.metric);
  return el('div',{class:'stack'},
    muted(t('Which approved metric and exact stored periods should I compare?', 'איזה מדד מאושר ואילו ערכי תקופה מדויקים להשוות?')),
    actionRow(button(t('Refresh approved metrics','רענון מדדים מאושרים'),()=>void loadMetrics(),'small',locked)),
    selectField('investigation-metric',t('Approved metric','מדד מאושר'),inv.metric,
      [['',t('Choose a metric…','בחרו מדד…')],...metrics.map(m=>[m.id,m.definition.name+' · '+m.version])],
      value=>editInvestigation('metric',value),locked),
    metric&&kv([[t('Period field','עמודת תקופה'),bdi(metric.definition.period.column)],
      [t('Period grain','תדירות תקופה'),grainLabel(metric.definition.period.grain)],
      [t('Currency','מטבע'),bdi(metric.definition.currency.code,true)]]),
    !metrics.length&&!open('metrics')&&muted(t('No verified active metrics are available for this source.','אין מדדים פעילים מאומתים למקור זה.')),
    field('investigation-periods',t('Exact stored periods, one per line','ערכי תקופה מדויקים במקור, אחד בכל שורה'),inv.periods,
      value=>editInvestigation('periods',value),{multiline:true,rows:3,maxlength:3084,disabled:locked}),
    button(t('Preview plan','תצוגה מקדימה של התוכנית'),previewComparison,'primary',locked||!metrics.length,'investigation-preview'));
}
function investigationPlan(inv) {
  const preview=inv.preview,body=preview.body,plan=body.plan;
  const metric=plan.kind==='compare_metric'?investigationMetric(preview):null;
  return el('section',{class:'investigation-plan',id:'investigation-plan'},
    el('h3',{},inv.result?t('Confirmed investigation plan','תוכנית חקירה שאושרה'):t('Confirm this investigation plan','אישור תוכנית החקירה')),
    inv.model&&kv([[t('Model-assisted preview','תצוגה בעזרת מודל'),bdi(inv.model.name)],[t('Approved model SHA-256','טביעת המודל המאושר'),bdi(inv.model.digest,true)]]),
    el('p',{},plan.kind==='profile'?t('Inspect the detected fields, then verify record and missing-value counts when the schema supports a strict quality check.',
      'נבדוק את העמודות שזוהו, ואז נאמת את ספירת הרשומות והערכים החסרים אם הסכמה מתאימה לבדיקת איכות מדויקת.'):
      t('Verify all source records, calculate the approved metric for each selected period and compare the exact results in its declared units.',
        'נאמת את כל רשומות המקור, נחשב את המדד המאושר עבור כל תקופה שנבחרה ונשווה את התוצאות המדויקות ביחידות שהוגדרו.')),
    kv([[t('Workspace','סביבת עבודה'),bdi(body.tenant+' · '+body.workspace)],[t('Authorized source','מקור מורשה'),bdi(body.source.id)],
      [t('Policy revision','גרסת מדיניות'),bdi(body.policy_revision,true)],
      ...(metric?[[t('Metric','מדד'),bdi(metric.definition.name)],[t('Metric version','גרסת מדד'),bdi(plan.metric_version,true)],
        [t('Exact periods','תקופות מדויקות'),el('ul',{class:'investigation-periods'},plan.periods.map(period=>el('li',{},bdi(period))))]]:[])]),
    detailBox(t('Scope details','פרטי היקף'),kv([[t('Source version','גרסת מקור'),bdi(body.source.version,true)],
      [t('ACL revision','גרסת הרשאות מקור'),bdi(body.source.acl_revision,true)],
      ...(metric?[[t('Definition SHA-256','טביעת הגדרה'),bdi(preview.definition_sha256,true)]]:[])])),
    !inv.result&&!inv.cancelled&&button(inv.failed?t('Retry same investigation','ניסיון חוזר של אותה חקירה'):t('Run confirmed investigation','הרצת חקירה מאושרת'),
      ()=>void runInvestigation(),'primary',scopeLocked()||open('metrics'),'investigation-run'),
    !inv.result&&!inv.cancelled&&plan.kind==='compare_metric'&&savedTasksAvailable()&&button(t('Save and run as task','שמירה והרצה כמשימה'),
      ()=>void submitSavedTask(preview),'small',scopeLocked()||open('metrics'),'saved-task-submit'),
    inv.failed&&muted(t('The result was unavailable. Retrying uses the same investigation ID and exact plan.','התוצאה אינה זמינה. ניסיון חוזר משתמש באותו מזהה חקירה ובתוכנית המדויקת.')),
    inv.cancelled&&el('p',{role:'status'},t('Investigation cancelled.','החקירה בוטלה.')),
    open('investigation-run')&&!inv.cancelled&&el('div',{class:'stack'},
      el('p',{role:'status',class:'investigation-progress'},el('span',{class:'spinner','aria-hidden':'true'}),
        t('Running the verified investigation…','מריץ את החקירה המאומתת…')),
      button(t('Cancel investigation','ביטול חקירה'),()=>void cancelInvestigation(),'danger small',open('investigation-cancel'),'investigation-cancel')));
}
function investigationReceiptDetails(view) {
  return detailBox(t('Verification receipt','קבלת אימות'),kv([[t('Job ID','מזהה משימה'),bdi(view.job_id,true)],
    [t('Receipt SHA-256','טביעת קבלה'),bdi(view.receipt_sha256,true)],
    [t('Source version','גרסת מקור'),bdi(view.result.version,true)]]));
}
function profileInvestigationResult(view) {
  const schema=view.schema.result;
  const kinds={text:['Text','טקסט'],decimal:['DECIMAL(38,12)','DECIMAL(38,12)'],date:['Date','תאריך'],timestamp:['Timestamp','חותמת זמן']};
  return el('div',{class:'stack'},
    el('h3',{},t('Detected source schema','סכמת המקור שזוהתה')),
    kv([[t('Detected header','שורת כותרת שזוהתה'),schema.header?t('Present','קיימת'):t('Absent','ללא כותרת')],
      [t('Columns','עמודות'),bdi(schema.fields.length,true)],
      [t('Original header agreement','התאמה לכותרת המקורית'),schema.exact_header?t('Exact match','התאמה מדויקת'):t('Exact match unavailable','התאמה מדויקת אינה זמינה')]]),
    el('div',{class:'table-scroll'},el('table',{},el('thead',{},el('tr',{},el('th',{scope:'col'},t('Field','עמודה')),el('th',{scope:'col'},t('Detected type','סוג שזוהה')))),
      el('tbody',{},schema.fields.map(field=>el('tr',{},el('td',{},bdi(field.name)),el('td',{},labelText(kinds,field.kind))))))),
    muted(t('Detected field types may depend on a sample.','זיהוי סוגי העמודות עשוי להתבסס על מדגם.')),
    investigationReceiptDetails(view.schema),
    view.quality?el('section',{class:'stack'},el('h3',{},t('Verified quality report','דוח איכות מאומת')),qualityReport(view.quality.result),
      investigationReceiptDetails(view.quality)):el('p',{class:'investigation-limitation',role:'status'},
      t('Quality counts require a confirmed schema. Review the detected fields in Source fields; the investigation verified only the schema.',
        'חישובי האיכות דורשים סכמה מאומתת. בדקו את העמודות שזוהו במסך עמודות מקור. בחקירה זו אומתה הסכמה בלבד.')));
}
function exactChange(sum,baseline) {
  if(sum===null||baseline===null)return null;
  const delta=BigInt(sum.replace('.',''))-BigInt(baseline.replace('.',''));
  const sign=delta<0n?'-':delta>0n?'+':'';
  const digits=(delta<0n?-delta:delta).toString().padStart(13,'0');
  return sign+digits.slice(0,-12)+'.'+digits.slice(-12);
}
function comparisonInvestigationResult(view,preview) {
  const plan=preview.body.plan,metric=investigationMetric(preview);
  const periods=plan.periods.map(period=>view.finance.find(receipt=>receipt.result.period===period));
  const first=periods[0],baseline=first.result,shared=first.kind==='finance_comparison_job';
  const provenance=receipt=>[[t('Job ID','מזהה משימה'),bdi(receipt.job_id,true)],
    [t('Receipt SHA-256','טביעת קבלה'),bdi(receipt.receipt_sha256,true)],
    [t('Definition SHA-256','טביעת הגדרה'),bdi(receipt.definition_sha256,true)],
    [t('Source version','גרסת מקור'),bdi(receipt.result.version,true)],
    [t('Distinct keys','מפתחות ייחודיים'),bdi(receipt.result.distinct_keys,true)]];
  return el('div',{class:'stack'},
    el('h3',{},t('Verified metric comparison','השוואת מדד מאומתת')),
    kv([[t('Approved metric','מדד מאושר'),bdi(metric.definition.name)],
      [t('Metric version','גרסת מדד'),bdi(plan.metric_version,true)],
      [t('Declared source units','יחידות המקור שהוגדרו'),el('span',{},bdi(baseline.currency,true),' · ',scaleLabel(baseline.scale))],
      [t('Baseline period','תקופת בסיס'),bdi(baseline.period)]]),
    el('div',{class:'table-scroll'},el('table',{},el('thead',{},el('tr',{},el('th',{scope:'col'},t('Period','תקופה')),
      el('th',{scope:'col',class:'number'},t('Exact amount','סכום מדויק')),el('th',{scope:'col',class:'number'},t('Change from baseline','שינוי מהבסיס')),
      el('th',{scope:'col',class:'number'},t('Matched','תואמות')),el('th',{scope:'col',class:'number'},t('Total','כל הרשומות')))),
      el('tbody',{},periods.map((receipt,index)=>{
        const r=receipt.result,change=exactChange(r.sum,baseline.sum);
        return el('tr',{},el('th',{scope:'row'},bdi(r.period)),
          el('td',{class:'number'},r.sum===null?t('No matching records','אין רשומות תואמות'):bdi(r.sum,true)),
          el('td',{class:'number'},index===0?t('Baseline','בסיס'):change===null?'—':bdi(change,true)),
          el('td',{class:'number'},bdi(r.matched,true)),el('td',{class:'number'},bdi(r.total,true)));
      })))),
    baseline.sum===null&&muted(t('The baseline has no matching records, so changes cannot be calculated.','בתקופת הבסיס אין רשומות תואמות, ולכן לא ניתן לחשב שינויים.')),
    shared&&detailBox(t('Shared comparison receipt','קבלה משותפת להשוואה'),
      muted(t('All selected periods were calculated together in one verified job.','כל התקופות שנבחרו חושבו יחד במשימה מאומתת אחת.')),
      kv(provenance(first)),financeResourceEvidence(first.resources)),
    periods.map(receipt=>detailBox([t('Evidence for period','ראיות לתקופה'),' ',bdi(receipt.result.period)],
      kv([...(!shared?provenance(receipt):[]),
        [t('Excluded','לא נכללו'),bdi(receipt.result.excluded,true)],[t('Present amounts','סכומים קיימים'),bdi(receipt.result.present,true)],
        [t('Missing amounts','סכומים חסרים'),bdi(receipt.result.missing,true)]]),!shared&&financeResourceEvidence(receipt.resources))));
}
function investigationPanel() {
  const inv=S.investigation,locked=scopeLocked();
  const profile=investigationAvailable('profile'),compare=investigationAvailable('compare_metric');
  const visibleResult=inv.result&&!open('investigation-cancel')&&(inv.result.kind==='profile'||!open('metrics')&&inv.catalogCurrent&&investigationMetric(inv.preview));
  return el('div',{class:'stack investigation'},
    heading(t('Investigate your data','חקר הנתונים שלכם'),t('Ask for a source profile or compare an approved financial metric across exact periods.',
      'בקשו אפיון של מקור או השוו מדד כספי מאושר בין תקופות מדויקות.')),
    el('section',{class:'card investigation-conversation','aria-label':t('Guided conversation','שיחה מונחית')},
      el('div',{class:'investigation-turn assistant'},el('strong',{},'SOULDEX'),
        el('p',{},t('What would you like to investigate in this authorized source?', 'מה תרצו לחקור במקור המורשה הזה?')),
        muted(S.caps.model_planning?t('The approved planner receives your question and the selected source’s approved metric metadata. Review its exact proposed plan before running verified calculations.',
          'המודל המאושר מקבל את שאלתכם ואת פרטי המדדים המאושרים של המקור שנבחר. בדקו את התוכנית המדויקת שהציע לפני הרצת חישובים מאומתים.'):
          t('This guided conversation recognizes supported requests locally. You review an exact plan before the service runs verified calculations.',
          'השיחה המונחית מזהה בקשות נתמכות באופן מקומי. לפני שהשירות מריץ חישובים מאומתים, תוכלו לבדוק ולאשר תוכנית מדויקת.')),
        actionRow(profile&&button(t('Profile this source','אפיון המקור הזה'),()=>prepareInvestigation(t('Profile this source','אפיון המקור הזה')),'small',locked),
          compare&&button(t('Compare metric periods','השוואת תקופות של מדד'),()=>prepareInvestigation(t('Compare a metric across periods','השוו מדד בין תקופות')),'small',locked))),
      inv.question&&el('div',{class:'investigation-turn user'},el('strong',{},t('You','אתם')),el('p',{dir:'auto'},inv.question)),
      inv.question&&el('div',{class:'investigation-turn assistant'},el('strong',{},'SOULDEX'),
        inv.issue&&el('p',{class:'investigation-limitation',role:'status'},investigationIssue(inv.issue)),
        open('planning-preview')&&inv.planning&&el('div',{class:'stack'},
          el('p',{role:'status'},t('Preparing an authorized plan preview…','מכין תצוגת תוכנית מורשית…')),
          button(t('Cancel plan preparation','ביטול הכנת התוכנית'),()=>void cancelModelInvestigation(),'danger small',open('planning-cancel'),'planning-cancel')),
        inv.intent==='compare_metric'&&compare&&investigationCompareForm(inv),
        inv.preview&&investigationPlan(inv),
        visibleResult&&el('section',{class:'investigation-result stack',id:'investigation-result'},
          el('div',{class:'pill-row'},pill(inv.result.state==='needs_schema'?t('Schema verified','הסכמה אומתה'):t('Investigation verified','החקירה אומתה'))),
          kv([[t('Investigation ID','מזהה חקירה'),bdi(inv.result.investigation_id,true)]]),
          inv.result.kind==='profile'?profileInvestigationResult(inv.result):comparisonInvestigationResult(inv.result,inv.preview))),
      el('form',{class:'investigation-composer',onsubmit:event=>{event.preventDefault();prepareInvestigation();}},
        field('investigation-question',t('Your question','השאלה שלכם'),inv.input,value=>{inv.input=value;},
          {multiline:true,rows:3,maxlength:1024,autocomplete:'off',placeholder:t('Ask about the selected source…','שאלו על המקור שנבחר…'),disabled:locked}),
        actionRow(el('button',{type:'submit',class:'primary',id:'investigation-prepare',disabled:locked},t('Prepare investigation','הכנת חקירה')),
          inv.question&&button(t('Clear conversation','ניקוי השיחה'),()=>{const catalogCurrent=inv.catalogCurrent;S.investigation=defaultInvestigation();S.investigation.catalogCurrent=catalogCurrent;render();},'quiet small',locked)))));
}

const savedTaskStates={queued:['Queued','בתור'],running:['Running','בהרצה'],interrupted:['Awaiting resume','ממתינה לחידוש'],
  completed:['Report saved','דוח נשמר'],failed:['Failed','נכשלה'],cancelled:['Cancelled','בוטלה']};
function savedTasksAvailable(){return S.caps.saved_comparison_tasks===true&&investigationAvailable('compare_metric');}
function savedTaskValid(item){
  const body=item?.request,plan=body?.plan;
  return !!body&&investigationScopeMatches(body)&&/^[a-f0-9]{32}$/u.test(body.investigation_id)&&plan?.kind==='compare_metric'&&
    validId(plan.metric_id)&&positive(plan.metric_version)&&Array.isArray(plan.periods)&&plan.periods.length>=2&&plan.periods.length<=12&&
    new Set(plan.periods).size===plan.periods.length&&plan.periods.every(validateLabel)&&digest(item.spec_sha256)&&
    digest(item.definition_sha256)&&digest(item.runtime_sha256)&&Object.hasOwn(savedTaskStates,item.state)&&
    Number.isSafeInteger(item.attempts)&&item.attempts>=0&&Number.isSafeInteger(item.created_ms)&&Number.isSafeInteger(item.updated_ms)&&
    (item.state==='completed'?digest(item.report_sha256):item.report_sha256===null);
}
function savedTaskLookup(item){const body=item.request;return {...scoped(),policy_revision:body.policy_revision,task_id:body.investigation_id};}
function savedTaskSame(item,other){
  const a=item.request,b=other.request;
  return a.investigation_id===b.investigation_id&&a.policy_revision===b.policy_revision&&a.plan.metric_id===b.plan.metric_id&&
    a.plan.metric_version===b.plan.metric_version&&JSON.stringify(a.plan.periods)===JSON.stringify(b.plan.periods);
}
function updateSavedItem(view,item){
  const index=view.items.findIndex(row=>row.request.investigation_id===item.request.investigation_id);
  if(index>=0)view.items[index]=item;else view.items=[item,...view.items];
}
async function submitSavedTask(preview){
  if(!savedTasksAvailable()||scopeLocked()||!investigationScopeMatches(preview.body)||!investigationMetric(preview))return;
  await task('saved-submit',async()=>{
    const item=await api('/v1/comparison-tasks/submit',preview.body);
    if(!savedTaskValid(item)||!savedTaskSame(item,{request:preview.body})||item.definition_sha256!==preview.definition_sha256)
      throw new ApiError(503,'service_unavailable');
    const view=S.savedTasks;updateSavedItem(view,item);view.selected=item.request.investigation_id;
    view.detail={task:item,child_state:null};view.report=null;S.panel='saved-tasks';render();
    await refreshSavedStatus();
  });
}
async function loadSavedTasks(append=false){
  if(!savedTasksAvailable())return;
  const view=S.savedTasks;
  if(append&&!view.next)return;
  await task('saved-list',async()=>{
    const page=await api('/v1/comparison-tasks/list',{...scoped(),policy_revision:S.workspace.policy_revision,after:append?view.next:null,limit:pageSize});
    if(view!==S.savedTasks)throw new Superseded();
    if(!Array.isArray(page.tasks)||page.tasks.some(item=>!savedTaskValid(item))||
      page.next_after!==null&&!/^[a-f0-9]{32}$/u.test(page.next_after))throw new ApiError(503,'service_unavailable');
    view.items=append?[...view.items,...page.tasks]:page.tasks;view.next=page.next_after;
    view.report=null;view.detail=null;
    if(view.selected&&!view.items.some(item=>item.request.investigation_id===view.selected))view.selected=null;
  });
  if(view===S.savedTasks&&view.selected)await refreshSavedStatus();
}
async function chooseSavedTask(item){
  const view=S.savedTasks;clearTimeout(view.poll);view.selected=item.request.investigation_id;view.detail=null;view.report=null;render();
  await refreshSavedStatus();
}
function savedPoll(view){
  clearTimeout(view.poll);
  if(view!==S.savedTasks||S.panel!=='saved-tasks'||!['queued','running'].includes(view.detail?.task.state))return;
  view.poll=setTimeout(()=>{if(view===S.savedTasks&&S.panel==='saved-tasks')void refreshSavedStatus();},750);
}
async function refreshSavedStatus(){
  if(!savedTasksAvailable())return;
  const view=S.savedTasks,item=view.items.find(row=>row.request.investigation_id===view.selected);
  if(!item)return;
  await task('saved-status',async()=>{
    const detail=await api('/v1/comparison-tasks/status',savedTaskLookup(item));
    if(view!==S.savedTasks||view.selected!==item.request.investigation_id)throw new Superseded();
    if(!savedTaskValid(detail.task)||!savedTaskSame(detail.task,item)||detail.task.spec_sha256!==item.spec_sha256||
      detail.child_state!==null&&!['queued','running','paused','completed','cancelled','failed'].includes(detail.child_state))throw new ApiError(503,'service_unavailable');
    updateSavedItem(view,detail.task);view.detail=detail;view.report=null;
  });
  savedPoll(view);
}
async function savedTaskAction(operation){
  const view=S.savedTasks,item=view.detail?.task;
  if(!item||scopeLocked()||!['resume','cancel'].includes(operation))return;
  await task('saved-'+operation,async()=>{
    const next=await api('/v1/comparison-tasks/'+operation,savedTaskLookup(item));
    if(view!==S.savedTasks||view.selected!==item.request.investigation_id)throw new Superseded();
    if(!savedTaskValid(next)||!savedTaskSame(next,item)||next.spec_sha256!==item.spec_sha256)throw new ApiError(503,'service_unavailable');
    updateSavedItem(view,next);view.detail={task:next,child_state:null};view.report=null;
  });
  if(view===S.savedTasks)await refreshSavedStatus();
}
async function openSavedReport(){
  const view=S.savedTasks,item=view.detail?.task;
  if(item?.state!=='completed')return;
  await loadMetrics();
  await task('saved-report',()=>verifySavedReport(view,item));
}
async function verifySavedReport(view,item){
  if(view!==S.savedTasks||item?.state!=='completed')throw new Superseded();
  const response=await api('/v1/comparison-tasks/report',savedTaskLookup(item));
  const preview={body:item.request,definition_sha256:item.definition_sha256};
  if(view!==S.savedTasks||view.selected!==item.request.investigation_id)throw new Superseded();
  if(!savedTaskValid(response.task)||!savedTaskSame(response.task,item)||response.task.spec_sha256!==item.spec_sha256||
    response.report_sha256!==item.report_sha256||!digest(response.child_receipt_sha256)||!validInvestigationResult(response.investigation,preview)||
    response.investigation.finance.some(child=>child.receipt_sha256!==response.child_receipt_sha256))throw new ApiError(503,'service_unavailable');
  view.report={response,preview};
}
function savedTaskPanel(){
  const view=S.savedTasks,item=view.detail?.task;
  const report=view.report&&investigationMetric(view.report.preview)&&S.investigation.catalogCurrent?view.report:null;
  return el('div',{class:'stack'},heading(t('Saved comparison tasks','משימות השוואה שמורות'),
    t('Continue confirmed comparisons for this authorized source and open their verified reports.','המשיכו השוואות שאושרו למקור מורשה זה ופתחו את הדוחות המאומתים שלהן.')),
    card(t('Your tasks','המשימות שלכם'),actionRow(button(t('Refresh saved tasks','רענון משימות שמורות'),()=>void loadSavedTasks(false),'small',open('saved-list'),'saved-task-refresh')),
      view.items.length?el('div',{class:'stack'},view.items.map(row=>el('div',{class:'actions'},
        button(row.request.plan.periods.join(' · '),()=>void chooseSavedTask(row),'small',open('saved-status'),'saved-task-'+row.request.investigation_id),
        bdi(row.request.plan.metric_id),pill(labelText(savedTaskStates,row.state)),exactId(row.request.investigation_id)))):
        muted(t('No saved comparisons for this source and current authorization.','אין השוואות שמורות למקור ולהרשאות הנוכחיים.')),
      view.next&&button(t('Load more tasks','הצגת משימות נוספות'),()=>void loadSavedTasks(true),'small',open('saved-list'))),
    item&&card(t('Task details','פרטי משימה'),el('div',{id:'saved-task-detail',class:'stack'},
      kv([[t('Task ID','מזהה משימה'),bdi(item.request.investigation_id,true)],[t('State','מצב'),el('span',{id:'saved-task-state'},labelText(savedTaskStates,item.state))],
        [t('Authorized source','מקור מורשה'),bdi(item.request.source.id)],[t('Policy revision','גרסת מדיניות'),bdi(item.request.policy_revision,true)],
        [t('Approved metric','מדד מאושר'),bdi(item.request.plan.metric_id)],[t('Exact periods','תקופות מדויקות'),bdi(item.request.plan.periods.join(' · '))],
        [t('Execution attempts','ניסיונות הרצה'),bdi(item.attempts,true)],[t('Child calculation','חישוב המשנה'),view.detail.child_state?bdi(view.detail.child_state):'—'],
        [t('Created','נוצרה'),moment(item.created_ms)],[t('Updated','עודכנה'),moment(item.updated_ms)]]),
      item.state==='interrupted'&&muted(t('Resume with your current authorization. A completed verified calculation will be reused.','חדשו באמצעות ההרשאות הנוכחיות שלכם. חישוב מאומת שהושלם ישמש מחדש.')),
      item.state==='failed'&&muted(t('The task could not publish a verified report. No partial result is available.','המשימה לא הצליחה לפרסם דוח מאומת. תוצאה חלקית אינה זמינה.')),
      actionRow(item.state==='interrupted'&&button(t('Resume saved task','חידוש משימה שמורה'),()=>void savedTaskAction('resume'),'primary',scopeLocked(),'saved-task-resume'),
        ['queued','running','interrupted'].includes(item.state)&&button(t('Cancel saved task','ביטול משימה שמורה'),()=>void savedTaskAction('cancel'),'danger small',scopeLocked(),'saved-task-cancel'),
        item.state==='completed'&&button(t('Open verified report','פתיחת דוח מאומת'),()=>void openSavedReport(),'primary',open('saved-report'),'saved-task-open-report')),
      detailBox(t('Task binding','פרטי שיוך משימה'),kv([[t('Task SHA-256','טביעת משימה'),bdi(item.spec_sha256,true)],
        [t('Definition SHA-256','טביעת הגדרה'),bdi(item.definition_sha256,true)],[t('Runtime SHA-256','טביעת מנוע'),bdi(item.runtime_sha256,true)],
        [t('Source version','גרסת מקור'),bdi(item.request.source.version,true)],[t('ACL revision','גרסת הרשאות מקור'),bdi(item.request.source.acl_revision,true)]])))),
    report&&card(t('Saved verified report','דוח מאומת שמור'),el('section',{id:'saved-task-report',class:'stack'},
      kv([[t('Report receipt SHA-256','טביעת קבלת הדוח'),bdi(report.response.report_sha256,true)],
        [t('Verified calculation receipt','קבלת חישוב מאומת'),bdi(report.response.child_receipt_sha256,true)]]),
      comparisonInvestigationResult(report.response.investigation,report.preview))));
}

function reconciliationSources() {
  return S.sources.filter(item=>item.actions.includes('submit_job')&&item.actions.includes('read')&&item.valid_until*1000>Date.now());
}
function reconciliationSource(key) {
  return reconciliationSources().find(item=>sourceKey(item)===key);
}
function reconciliationAvailable() {
  return !!S.workspace&&S.caps.reconciliations===true&&reconciliationSources().length>=2;
}
function clearReconciliationPreview(rec) {
  if(rec.preview)rec.id='';
  rec.preview=null;rec.response=null;rec.attempted=false;rec.reportExport=defaultFinanceExport();S.notice=null;
}
async function chooseReconciliationSource(side,key) {
  if(scopeLocked())return;
  const rec=S.reconciliation,choice=rec[side],source=reconciliationSource(key);
  clearReconciliationPreview(rec);
  rec.groupKey='';
  Object.assign(choice,{source:source?key:'',metrics:null,metric:''});
  scheduleExpiry();render();
  if(!source)return;
  await task('reconciliation-catalog-'+side,async()=>{
    const metrics=await api('/v1/metrics/list',{...wsBody(),source:source.source,limit:MAX_PAGE});
    if(S.reconciliation!==rec||choice.source!==key)throw new Superseded();
    if(!Array.isArray(metrics)||metrics.some(item=>!boundMetric(item,item,source.source)||item.active!==true||!item.reviewer))
      throw new ApiError(503,'service_unavailable');
    choice.metrics=metrics;
    choice.metric=metrics.length===1?metrics[0].id:'';
  });
}
function reconciliationMetric(side) {
  const choice=S.reconciliation[side];
  return choice.metrics?.find(m=>m.id===choice.metric);
}
function compatibleReconciliation(left,right) {
  if(!left||!right)return false;
  const a=left.definition,b=right.definition;
  return a.currency.code===b.currency.code&&a.currency.scale===b.currency.scale&&
    a.period.grain===b.period.grain&&JSON.stringify(a.period.value_type)===JSON.stringify(b.period.value_type);
}
function recordKeyType(metric) {
  return metric?.definition.schema.find(column=>column.name===metric.definition.record_key)?.column_type;
}
function compatibleRecordKeys(left,right) {
  const a=recordKeyType(left),b=recordKeyType(right);
  return !!a&&JSON.stringify(a)===JSON.stringify(b)&&(a.kind==='text'||a.kind==='decimal'&&a.precision===38&&a.scale===12);
}
function compatibleGroupKeys(left,right) {
  const parent=recordKeyType(left),child=recordKeyType(right),definition=right?.definition;
  const valid=type=>type&&(type.kind==='text'||type.kind==='decimal'&&type.precision===38&&type.scale===12);
  if(!valid(parent)||!valid(child)||!definition)return [];
  const excluded=[definition.record_key,definition.amount_column,definition.period.column,definition.currency.column];
  return definition.schema.filter(column=>!excluded.includes(column.name)&&JSON.stringify(parent)===JSON.stringify(column.column_type)).map(column=>column.name);
}
function prepareReconciliation() {
  const rec=S.reconciliation;
  if(scopeLocked()||!reconciliationAvailable())return;
  const baseline=reconciliationMetric('baseline'),comparison=reconciliationMetric('comparison');
  if(!compatibleReconciliation(baseline,comparison)||baseline.definition.source.id===comparison.definition.source.id){
    announce(t('Choose approved metrics from distinct sources with the same declared currency, scale and period type.','בחרו מדדים מאושרים ממקורות נפרדים עם מטבע, יחידות וסוג תקופה זהים.'),'error');return;
  }
  if(rec.mode==='records'&&(!S.caps.record_reconciliations||!compatibleRecordKeys(baseline,comparison))){
    announce(t('Record reconciliation requires the same approved exact key type in both sources.','התאמת רשומות דורשת אותו סוג מפתח מדויק ומאושר בשני המקורות.'),'error');return;
  }
  if(rec.mode==='grouped'&&(!S.caps.grouped_record_reconciliations||!compatibleGroupKeys(baseline,comparison).includes(rec.groupKey))){
    announce(t('Choose the exact comparison-side parent-reference field with the same type as the approved baseline key.','בחרו שדה הפניה מדויק להשוואה, בסוג זהה למפתח הבסיס המאושר.'),'error');return;
  }
  if(!validateLabel(rec.period)||new TextEncoder().encode(rec.period).length>256||rec.id&&!validId(rec.id)){
    announce(t('Enter the exact shared stored period and a valid comparison ID if reopening an existing plan.','ציינו את ערך התקופה המדויק המשותף ומזהה השוואה תקין אם פותחים תוכנית קיימת.'),'error');return;
  }
  const operand=metric=>({source:structuredClone(metric.definition.source),metric_id:metric.id,
    metric_version:metric.version,definition_sha256:metric.definition_sha256});
  rec.id=rec.id||hexId();
  rec.preview={mode:rec.mode,body:{...wsBody(),policy_revision:S.workspace.policy_revision,reconciliation_id:rec.id,period:rec.period,
    baseline:operand(baseline),comparison:operand(comparison),...(rec.mode==='grouped'?{comparison_group_key:rec.groupKey}:{})},metrics:[structuredClone(baseline),structuredClone(comparison)]};
  rec.response=null;rec.attempted=false;S.notice=null;render();
}
function reconciliationScopeMatches(body) {
  return S.workspace?.tenant===body.tenant&&S.workspace.workspace===body.workspace&&
    S.workspace.policy_revision===body.policy_revision&&[body.baseline,body.comparison].every(operand=>
      !!reconciliationSource(sourceKey({source:operand.source})));
}
function validReconciliation(view,preview) {
  const body=preview.body;
  if(!view||!reconciliationScopeMatches(body)||view.reconciliation_id!==body.reconciliation_id||
    view.policy_revision!==body.policy_revision||!['not_started','incomplete','running','failed','cancelled','completed'].includes(view.state)||
    !Array.isArray(view.children)||view.children.length!==2||view.children[0].job_id===view.children[1].job_id||
    view.children.some(child=>!validId(child.job_id)||child.state!==null&&!jobStates[child.state]||
      typeof child.retryable!=='boolean'||child.retryable&&child.state!=='failed'))return false;
  if(view.state!=='completed')return view.baseline===null&&view.comparison===null&&view.difference===null;
  if(!['baseline','comparison'].every((side,index)=>{
    const evidence=view[side],operand=body[side],receipt=evidence?.receipt,metric=preview.metrics[index];
    return !!evidence&&evidence.source?.id===operand.source.id&&evidence.source.version===operand.source.version&&
      evidence.source.acl_revision===operand.source.acl_revision&&evidence.metric_name===metric.definition.name&&
      receipt?.state==='completed'&&receipt.policy_revision===body.policy_revision&&receipt.job_id===view.children[index].job_id&&
      view.children[index].state==='completed'&&receipt.definition_sha256===operand.definition_sha256&&
      validFinanceView(receipt,{lookup:{...operand,period:body.period}},'finance_job',metric)&&
      (receipt.result.sum===null||/^-?\d{1,26}\.\d{12}$/.test(receipt.result.sum));
  }))return false;
  return view.difference===exactChange(view.comparison.receipt.result.sum,view.baseline.receipt.result.sum);
}
function reconciliationRoute(preview,operation) {
  return '/v1/'+(preview.mode==='aggregate'?'reconciliations':'record-reconciliations')+'/'+operation;
}
function validReconciliationResponse(view,preview) {
  return preview.mode==='aggregate'?validReconciliation(view,preview):validRecordReconciliation(view,preview);
}
function validRecordReconciliation(view,preview) {
  const body=preview.body;
  if(!view||!reconciliationScopeMatches(body)||view.policy_revision!==body.policy_revision||view.reconciliation_id!==body.reconciliation_id||
    !validId(view.job_id)||!['not_started','incomplete','queued','paused','running','failed','cancelled','completed'].includes(view.state)||
    view.comparison_group_key!==body.comparison_group_key||typeof view.retryable!=='boolean'||view.retryable&&view.state!=='failed'||!['baseline','comparison'].every(side=>{
      const value=view[side],operand=body[side];
      return value?.source?.id===operand.source.id&&value.source.version===operand.source.version&&value.source.acl_revision===operand.source.acl_revision&&
      value.metric_id===operand.metric_id&&value.metric_version===operand.metric_version&&value.definition_sha256===operand.definition_sha256;
    }))return false;
  if(view.state!=='completed')return view.result===null&&view.difference===null&&view.receipt_sha256===null;
  return digest(view.receipt_sha256)&&validRecordReport(view.result,body,preview.metrics,preview.mode)&&
    view.difference===exactChange(view.result.comparison.sum,view.result.baseline.sum);
}
function validRecordReport(report,body,metrics,mode) {
  if(!report||!['baseline','comparison'].every((side,index)=>validFinanceReport(report[side],
    {...body[side],period:body.period},metrics[index]))||
    !['union_keys','matched_keys','equal_amount_keys','mismatched_amount_keys','baseline_only_keys','comparison_only_keys',
      'joined_baseline_keys','joined_comparison_keys','intersection_keys','intersection_equal_amount_keys'].every(key=>countText(report[key])))return false;
  const matched=BigInt(report.matched_keys),left=BigInt(report.baseline_only_keys),right=BigInt(report.comparison_only_keys);
  let comparisonKeys=BigInt(report.comparison.matched);
  if(mode==='grouped') {
    const grouping=report.grouping;
    if(!grouping||grouping.comparison_group_key!==body.comparison_group_key||!['distinct_selected_groups','joined_child_rows','matched_child_rows','unmatched_child_rows','independent_matched_child_rows'].every(key=>countText(grouping[key])))return false;
    const rows=comparisonKeys,groups=BigInt(grouping.distinct_selected_groups),matchedRows=BigInt(grouping.matched_child_rows),unmatchedRows=BigInt(grouping.unmatched_child_rows);
    if(BigInt(grouping.joined_child_rows)!==rows||matchedRows+unmatchedRows!==rows||BigInt(grouping.independent_matched_child_rows)!==matchedRows||
      groups>rows||matched>matchedRows||right>unmatchedRows||(groups===0n)!==(rows===0n)||(matched===0n)!==(matchedRows===0n)||(right===0n)!==(unmatchedRows===0n))return false;
    comparisonKeys=groups;
  }else if(report.grouping!==undefined)return false;
  return BigInt(report.equal_amount_keys)+BigInt(report.mismatched_amount_keys)===matched&&
    matched+left===BigInt(report.baseline.matched)&&matched+right===comparisonKeys&&
    matched+left+right===BigInt(report.union_keys)&&report.joined_baseline_keys===report.baseline.matched&&
    BigInt(report.joined_comparison_keys)===comparisonKeys&&report.intersection_keys===report.matched_keys&&
    report.intersection_equal_amount_keys===report.equal_amount_keys&&report.joined_baseline_sum===report.baseline.sum&&
    report.joined_comparison_sum===report.comparison.sum;
}
async function runReconciliation() {
  const rec=S.reconciliation,preview=rec.preview;
  if(!preview||scopeLocked()||open('reconciliation-status')||!reconciliationScopeMatches(preview.body)||
    ['completed','cancelled'].includes(rec.response?.state))return;
  rec.attempted=true;rec.response=null;S.notice=null;
  await task('reconciliation-run',async()=>{
    const scopeSignal=S.controller.signal,controller=rec.controller=new AbortController();
    const abort=()=>controller.abort();scopeSignal.addEventListener('abort',abort,{once:true});
    try {
      const view=await api(reconciliationRoute(preview,'run'),preview.body,controller.signal);
      if(S.reconciliation!==rec||rec.preview!==preview)throw new Superseded();
      if(rec.response?.state==='cancelled')return;
      if(preview.mode==='aggregate'&&view.state!=='completed'||!validReconciliationResponse(view,preview))throw new ApiError(503,'service_unavailable');
      rec.response=view;
    }catch(error){if(rec.response?.state!=='cancelled')throw error;}
    finally{scopeSignal.removeEventListener('abort',abort);rec.controller=null;}
  });
}
async function checkReconciliation() {
  const rec=S.reconciliation,preview=rec.preview;
  if(!preview||open('reconciliation-run')||open('reconciliation-cancel')||open('reconciliation-status')||!reconciliationScopeMatches(preview.body))return;
  rec.attempted=true;rec.response=null;S.notice=null;
  await task('reconciliation-status',async()=>{
    const view=await api(reconciliationRoute(preview,'status'),preview.body);
    if(S.reconciliation!==rec||rec.preview!==preview)throw new Superseded();
    if(!validReconciliationResponse(view,preview))throw new ApiError(503,'service_unavailable');
    rec.response=view;
  });
}
async function cancelReconciliation() {
  const rec=S.reconciliation,preview=rec.preview;
  if(!preview||open('reconciliation-status')||!rec.attempted||['completed','cancelled'].includes(rec.response?.state)||!reconciliationScopeMatches(preview.body))return;
  await task('reconciliation-cancel',async()=>{
    const view=await api(reconciliationRoute(preview,'cancel'),preview.body);
    if(S.reconciliation!==rec||rec.preview!==preview)throw new Superseded();
    if(view.state!=='cancelled'||!validReconciliationResponse(view,preview))throw new ApiError(503,'service_unavailable');
    rec.response=view;S.notice=null;rec.controller?.abort();
  });
}
function reconciliationOperandForm(rec,side,label) {
  const choice=rec[side],other=rec[side==='baseline'?'comparison':'baseline'];
  const loading=open('reconciliation-catalog-'+side),locked=scopeLocked()||open('reconciliation-status');
  const metric=reconciliationMetric(side);
  return el('div',{class:'stack'},el('h3',{},label),
    selectField('reconciliation-'+side+'-source',t('Authorized source','מקור מורשה'),choice.source,
      [['',t('Select source…','בחרו מקור…')],...reconciliationSources().filter(item=>sourceKey(item)!==other.source)
        .map(item=>[sourceKey(item),item.source.id])],value=>void chooseReconciliationSource(side,value),locked||loading),
    loading?muted(t('Loading approved metrics…','טוען מדדים מאושרים…')):choice.metrics?.length===0?muted(t('No approved metrics for this source.','אין מדדים מאושרים למקור זה.')):null,
    selectField('reconciliation-'+side+'-metric',t('Approved metric','מדד מאושר'),choice.metric,
      [['',t('Select metric…','בחרו מדד…')],...(choice.metrics||[]).map(item=>[item.id,item.definition.name+' · '+item.id])],
      value=>{clearReconciliationPreview(rec);rec.groupKey='';choice.metric=value;render();},locked||loading||!choice.metrics?.length),
    metric&&kv([[t('Declared currency and scale','מטבע ויחידות שהוגדרו'),bdi(metric.definition.currency.code+' · '+scaleLabel(metric.definition.currency.scale))],
      [t('Period grain','תדירות תקופה'),grainLabel(metric.definition.period.grain)],
      ...(rec.mode!=='aggregate'?[[t('Approved unique record key','מפתח רשומה ייחודי מאושר'),bdi(metric.definition.record_key)],
        [t('Key type','סוג מפתח'),typeLabel(recordKeyType(metric))]]:[]),
      [t('Metric version','גרסת מדד'),bdi(metric.version,true)]]));
}
function reconciliationResult(view) {
  if(view.state!=='completed'){
    const labels={not_started:t('Comparison has not started','ההשוואה טרם החלה'),incomplete:t('Comparison is incomplete','ההשוואה טרם הושלמה'),
      running:t('Comparison is running','ההשוואה מתבצעת'),failed:t('A calculation failed. Retry the same plan if available.','חישוב נכשל. אפשר לנסות שוב את אותה תוכנית.'),cancelled:t('Comparison cancelled','ההשוואה בוטלה')};
    return el('section',{class:'stack',id:'reconciliation-status'},el('p',{role:'status'},labels[view.state]),
      kv(view.children.map((child,index)=>[index===0?t('Baseline job','משימת בסיס'):t('Comparison job','משימת השוואה'),
        el('span',{},bdi(child.job_id,true),' · ',child.state?labelText(jobStates,child.state):t('Not started','טרם החל'),
          child.retryable?' · '+t('Retryable','ניתן לנסות שוב'):'')])));
  }
  const rows=[view.baseline,view.comparison];
  const amount=receipt=>receipt.result.sum===null?t('No matching records','אין רשומות תואמות'):bdi(receipt.result.sum,true);
  return el('section',{class:'stack',id:'reconciliation-result'},el('h3',{},t('Verified aggregate comparison','השוואת סכומים מאומתת')),
    el('div',{class:'table-scroll'},el('table',{},el('thead',{},el('tr',{},
      ...[t('Source and metric','מקור ומדד'),t('Exact amount','סכום מדויק'),t('Matched','תואמות'),t('Total','כל הרשומות')].map(label=>el('th',{scope:'col'},label)))),
      el('tbody',{},rows.map((e,index)=>el('tr',{},el('th',{scope:'row'},bdi(e.source.id),' · ',bdi(e.metric_name),
        el('small',{},index===0?t('Baseline','בסיס'):t('Comparison','השוואה'))),
        el('td',{class:'number'},amount(e.receipt)),el('td',{class:'number'},bdi(e.receipt.result.matched,true)),el('td',{class:'number'},bdi(e.receipt.result.total,true))))))),
    kv([[t('Exact difference (comparison minus baseline)','הפרש מדויק (השוואה פחות בסיס)'),view.difference===null?t('Unavailable when either total has no matching records','לא זמין כאשר לאחד הסכומים אין רשומות תואמות'):bdi(view.difference,true)],
      [t('Declared source units','יחידות המקור שהוגדרו'),bdi(rows[0].receipt.result.currency+' · '+scaleLabel(rows[0].receipt.result.scale))],
      [t('Exact stored period','תקופה מדויקת במקור'),bdi(rows[0].receipt.result.period)]]),
    rows.map(e=>detailBox([t('Verified receipt for','קבלת אימות עבור'),' ',bdi(e.source.id)],
      kv([[t('Job ID','מזהה משימה'),bdi(e.receipt.job_id,true)],[t('Receipt SHA-256','טביעת קבלה'),bdi(e.receipt.receipt_sha256,true)],
        [t('Definition SHA-256','טביעת הגדרה'),bdi(e.receipt.definition_sha256,true)],[t('Source version','גרסת מקור'),bdi(e.source.version,true)],
        [t('ACL revision','גרסת הרשאות'),bdi(e.source.acl_revision,true)],[t('Distinct keys','מפתחות ייחודיים'),bdi(e.receipt.result.distinct_keys,true)],
        [t('Excluded','לא נכללו'),bdi(e.receipt.result.excluded,true)]]),financeResourceEvidence(e.receipt.resources))));
}
function reconciliationPanel() {
  const rec=S.reconciliation,locked=scopeLocked()||open('reconciliation-status');
  const preview=rec.preview,response=rec.response;
  return el('div',{class:'stack'},heading(t('Compare approved data across sources','השוואת נתונים מאושרים בין מקורות'),
    t('Compare two approved metrics from distinct authorized sources for one exact stored period.','השוו שני מדדים מאושרים ממקורות מורשים נפרדים עבור ערך תקופה מדויק אחד.')),
    card(t('Select a baseline and comparison','בחירת בסיס והשוואה'),
      S.caps.record_reconciliations&&selectField('reconciliation-mode',t('Comparison type','סוג השוואה'),rec.mode,
        [['aggregate',t('Aggregate totals','השוואת סכומים')],['records',t('Record-key reconciliation','התאמה לפי מפתח רשומה')],
          ...(S.caps.grouped_record_reconciliations?[['grouped',t('Grouped parent-key reconciliation','התאמה מקובצת לפי מפתח אב')]]:[])],
        value=>{clearReconciliationPreview(rec);rec.groupKey='';rec.mode=value;render();},locked),
      el('div',{class:'grid'},
      reconciliationOperandForm(rec,'baseline',t('Baseline','בסיס')),reconciliationOperandForm(rec,'comparison',t('Comparison','השוואה'))),
      rec.mode==='grouped'&&selectField('reconciliation-group-key',t('Comparison parent-reference column','עמודת הפניה למפתח האב בהשוואה'),rec.groupKey,
        [['',t('Select an exact parent reference…','בחרו הפניה מדויקת למפתח האב…')],...compatibleGroupKeys(reconciliationMetric('baseline'),reconciliationMetric('comparison')).map(name=>[name,name])],
        value=>{clearReconciliationPreview(rec);rec.groupKey=value;render();},locked),
      field('reconciliation-period',t('Exact stored period (both sources)','תקופה מדויקת בשני המקורות'),rec.period,value=>{clearReconciliationPreview(rec);rec.period=value;render();},{disabled:locked,maxlength:256}),
      field('reconciliation-id',t('Existing comparison ID (optional)','מזהה השוואה קיים (רשות)'),rec.id,value=>{clearReconciliationPreview(rec);rec.id=value;render();},{disabled:locked,maxlength:128,autocomplete:'off'}),
      button(t('Preview comparison','תצוגה מקדימה של השוואה'),prepareReconciliation,'primary',locked||['baseline','comparison'].some(side=>open('reconciliation-catalog-'+side)),'reconciliation-preview')),
    preview&&card(preview.mode==='grouped'?t('Confirm grouped parent-key reconciliation','אישור התאמה מקובצת לפי מפתח אב'):preview.mode==='records'?t('Confirm record-key reconciliation','אישור התאמה לפי מפתח רשומה'):t('Confirm aggregate comparison','אישור השוואת סכומים'),
      kv([[t('Comparison ID','מזהה השוואה'),bdi(preview.body.reconciliation_id,true)],
        [t('Baseline','בסיס'),bdi(preview.body.baseline.source.id+' · '+preview.metrics[0].definition.name)],
        [t('Comparison','השוואה'),bdi(preview.body.comparison.source.id+' · '+preview.metrics[1].definition.name)],
        [t('Exact stored period','תקופה מדויקת במקור'),bdi(preview.body.period)],
        ...(preview.mode==='grouped'?[[t('Comparison reference to baseline key','הפניה בהשוואה למפתח הבסיס'),bdi(preview.body.comparison_group_key+' → '+preview.metrics[0].definition.record_key)]]:[])]),
      muted(preview.mode==='grouped'?t('Confirm the parent-reference relationship and business meaning. Comparison records are grouped before the exact join. Unmatched groups and baseline keys are counted separately within the selected period and currency.','אשרו את הקשר בין מפתח האב לשדה ההפניה ואת המשמעות העסקית. הרשומות בהשוואה מקובצות לפני החיבור המדויק. קבוצות ומפתחות בסיס ללא התאמה נספרים בנפרד בתקופה ובמטבע שנבחרו.'):
        preview.mode==='records'?t('Confirm that the approved keys identify the same business records. The calculation verifies each source’s declared unique key and compares exact key and amount values for the selected period and currency.','אשרו שהמפתחות המאושרים מזהים את אותן רשומות עסקיות. החישוב מאמת מפתח ייחודי בכל מקור ומשווה מפתחות וסכומים מדויקים בתקופה ובמטבע שנבחרו.'):
        t('Confirm that the meanings and period labels are comparable. This calculates an aggregate difference; matching individual records or fiscal calendars requires separate evidence.','אשרו שמשמעות המדדים וערכי התקופה בני השוואה. הפעולה מחשבת הפרש סכומים; התאמת רשומות בודדות או לוחות שנה תקציביים מצריכה ראיות נפרדות.')),
      actionRow(!['completed','cancelled'].includes(response?.state)&&button(rec.attempted?t('Retry same comparison','ניסיון חוזר של אותה השוואה'):t('Run confirmed comparison','הרצת השוואה מאושרת'),()=>void runReconciliation(),'primary',locked,'reconciliation-run'),
        button(t('Check comparison status','בדיקת מצב השוואה'),()=>void checkReconciliation(),'small',locked,'reconciliation-check'),
        rec.attempted&&!['completed','cancelled'].includes(response?.state)&&button(t('Cancel comparison','ביטול השוואה'),()=>void cancelReconciliation(),'danger small',open('reconciliation-cancel')||open('reconciliation-status'),'reconciliation-cancel')),
      open('reconciliation-run')&&el('p',{role:'status'},el('span',{class:'spinner','aria-hidden':'true'}),t('Verifying both approved totals…','מאמת את שני הסכומים המאושרים…')),
      response&&(preview.mode==='aggregate'?reconciliationResult(response):recordReconciliationResult(response))),
    groupedExportPanel(rec));
}

function recordReconciliationResult(view) {
  if(view.state!=='completed'){
    const labels={not_started:t('Reconciliation has not started','ההתאמה טרם החלה'),incomplete:t('Reconciliation is incomplete','ההתאמה טרם הושלמה')};
    return el('section',{class:'stack',id:'record-reconciliation-status'},el('p',{role:'status'},labels[view.state]||labelText(jobStates,view.state)),
      kv([[t('Job ID','מזהה משימה'),bdi(view.job_id,true)]]));
  }
  const r=view.result;
  const grouping=r.grouping;
  const rows=[[t('Matched keys','מפתחות תואמים'),r.matched_keys],
    [t('Equal amounts','סכומים זהים'),r.equal_amount_keys],[t('Different amounts','סכומים שונים'),r.mismatched_amount_keys],
    [grouping?t('Baseline keys without selected children','מפתחות בסיס ללא רשומות ילדים נבחרות'):t('Baseline only','בבסיס בלבד'),r.baseline_only_keys],
    [grouping?t('Comparison groups without selected parent','קבוצות השוואה ללא רשומת אב נבחרת'):t('Comparison only','בהשוואה בלבד'),r.comparison_only_keys],
    [t('Distinct keys across both sources','מפתחות ייחודיים בשני המקורות'),r.union_keys]];
  return el('section',{class:'stack',id:'record-reconciliation-result'},el('h3',{},grouping?t('Verified grouped reconciliation','התאמה מקובצת מאומתת'):t('Verified record reconciliation','התאמת רשומות מאומתת')),
    el('div',{class:'grid'},...rows.map(([label,value],index)=>el('div',{class:'card'},el('small',{},label),
      el('div',{id:'record-count-'+index,class:'hero-value'},bdi(value,true))))),
    grouping&&kv([[t('Comparison parent-reference column','עמודת הפניה למפתח האב בהשוואה'),bdi(grouping.comparison_group_key)],
      [t('Distinct selected comparison groups','קבוצות השוואה ייחודיות שנבחרו'),bdi(grouping.distinct_selected_groups,true)],
      [t('Selected child records matched to parent','רשומות ילדים נבחרות עם אב תואם'),bdi(grouping.matched_child_rows,true)],
      [t('Selected child records without parent','רשומות ילדים נבחרות ללא אב תואם'),bdi(grouping.unmatched_child_rows,true)],
      [t('Independently counted matched child records','רשומות ילדים תואמות שנספרו בנפרד'),bdi(grouping.independent_matched_child_rows,true)]]),
    el('div',{class:'table-scroll'},el('table',{},el('thead',{},el('tr',{},...[t('Source','מקור'),t('Total records','כל הרשומות'),
      t('Selected records','רשומות שנבחרו'),t('Exact selected amount','סכום מדויק שנבחר')].map(label=>el('th',{scope:'col'},label)))),
      el('tbody',{},['baseline','comparison'].map(side=>el('tr',{},el('th',{scope:'row'},bdi(view[side].source.id)),
        el('td',{class:'number'},bdi(r[side].total,true)),el('td',{class:'number'},bdi(r[side].matched,true)),
        el('td',{class:'number'},r[side].sum===null?t('No matching records','אין רשומות תואמות'):bdi(r[side].sum,true))))))),
    kv([[t('Exact difference (comparison minus baseline)','הפרש מדויק (השוואה פחות בסיס)'),view.difference===null?'—':bdi(view.difference,true)],
      [t('Declared source units','יחידות המקור שהוגדרו'),bdi(r.baseline.currency+' · '+scaleLabel(r.baseline.scale))],
      [t('Exact stored period','תקופה מדויקת במקור'),bdi(r.baseline.period)]]),
    detailBox(t('Verification evidence','ראיות אימות'),kv([[t('Job ID','מזהה משימה'),bdi(view.job_id,true)],
      [t('Receipt SHA-256','טביעת קבלה'),bdi(view.receipt_sha256,true)],
      ...['baseline','comparison'].flatMap(side=>[[t('Source version','גרסת מקור')+' · '+view[side].source.id,bdi(view[side].source.version,true)],
        [t('Definition SHA-256','טביעת הגדרה')+' · '+view[side].source.id,bdi(view[side].definition_sha256,true)],
        [t('Distinct keys in whole source','מפתחות ייחודיים במקור השלם')+' · '+view[side].source.id,bdi(r[side].distinct_keys,true)]]),
      [t('Independently counted common keys','מפתחות משותפים שנספרו בנפרד'),bdi(r.intersection_keys,true)],
      [t('Independently counted equal pairs','זוגות זהים שנספרו בנפרד'),bdi(r.intersection_equal_amount_keys,true)]])),financeResourceEvidence(view.resources));
}

const groupedExportKind='grouped-record-report-export-v1';
const groupedExportFiles=[['grouped-reconciliation.csv','text/csv; charset=utf-8'],['grouped-reconciliation-evidence.json','application/json']];
function groupedSourceChoices(action) {
  return S.sources.filter(item=>item.actions.includes(action)&&item.valid_until*1000>Date.now());
}
function groupedScopeCurrent(sources,action) {
  const choices=groupedSourceChoices(action);
  return sources.length===2&&sources[0].id!==sources[1].id&&sources.every(source=>choices.some(item=>sourceKey(item)===sourceKey({source})));
}
async function groupedApprovalBound(approval,id,sources,action) {
  if(!S.workspace||!groupedScopeCurrent(sources,action)||approval?.id!==id||!digest(id)||!digest(approval.action_sha256)||
    approval.scope?.tenant!==S.workspace.tenant||approval.scope.workspace!==S.workspace.workspace||approval.policy_revision!==S.workspace.policy_revision||!digest(approval.operation?.artifact_sha256))return false;
  const ordered=sources.map(s=>[s.id,s.version,s.acl_revision]);
  const sorted=[...ordered].sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0);
  const [binding,destination]=await Promise.all([
    utf8Digest(JSON.stringify(['approval-sources-v1',sorted])),
    utf8Digest(JSON.stringify([groupedExportKind,approval.scope.tenant,approval.scope.workspace,approval.scope.actor,ordered]))]);
  return groupedScopeCurrent(sources,action)&&approval.source_binding===binding&&approval.operation.destination_sha256===destination;
}
function validGroupedExportFiles(files,manifest=false) {
  return Array.isArray(files)&&files.length===2&&files.every((file,index)=>file.filename===groupedExportFiles[index][0]&&file.media_type===groupedExportFiles[index][1]&&digest(file.sha256)&&
    (manifest?positive(file.bytes)&&file.bytes<=512*1024:typeof file.content==='string'&&file.content.length<=512*1024));
}
function groupedPlanSources(plan){return [plan.baseline.source,plan.comparison.source];}
function groupedLookup(state,sources){return {...wsBody(),sources,approval_id:state.id};}
function groupedOwnerLookup(rec) {
  return {...groupedLookup(rec.reportExport,groupedPlanSources(rec.preview.body)),expected_record_receipt_sha256:rec.response.receipt_sha256};
}
function expectedGroupedCsv(evidence) {
  const plan=evidence.plan,rows=[['field','exact_value']];
  ['baseline','comparison'].forEach((side,index)=>{
    const d=evidence.definitions[index],p=plan[side];
    for(const [label,value] of [['metric_name','text:'+d.name],['metric_id','text:'+p.metric_id],['metric_version','integer:'+p.metric_version],['source_id','text:'+p.source.id],['source_version','sha256:'+p.source.version],['source_acl_revision','integer:'+p.source.acl_revision],['definition_sha256','sha256:'+p.definition_sha256],['approved_record_key','text:'+d.record_key]])rows.push([side+'.'+label,value]);
  });
  rows.push(['exact_period','text:'+plan.period],['policy_revision','integer:'+plan.policy_revision],['record_receipt_sha256','sha256:'+evidence.record_receipt_sha256],['runtime_sha256','sha256:'+evidence.runtime_sha256],['comparison_minus_baseline',evidence.difference===null?'null:no_matches':'decimal:'+evidence.difference]);
  const flatten=(value,prefix)=>{
    if(value===null)rows.push([prefix,'null:no_matches']);
    else if(typeof value==='string')rows.push([prefix,'text:'+value]);
    else if(value&&typeof value==='object'&&!Array.isArray(value))Object.keys(value).sort().forEach(k=>flatten(value[k],prefix+'.'+k));
    else throw new ApiError(503,'service_unavailable');
  };
  flatten(evidence.report,'verified');
  return rows.map(row=>row.map(v=>'"'+String(v).replaceAll('"','""')+'"').join(',')).join('\r\n')+'\r\n';
}
async function verifiedGroupedArtifact(raw,approval,sources,action) {
  const epoch=S.epoch;
  const fail=()=>{throw new ApiError(503,'service_unavailable');};
  if(!await groupedApprovalBound(approval,approval.id,sources,action)||typeof raw!=='string'||raw.length>512*1024||await utf8Digest(raw)!==approval.operation.artifact_sha256)fail();
  let artifact,e;
  try{artifact=JSON.parse(raw);if(artifact.kind!==groupedExportKind||!validGroupedExportFiles(artifact.files))fail();e=JSON.parse(artifact.files[1].content);}catch{fail();}
  const plan=e?.plan;
  if(!e||e.kind!==groupedExportKind||e.owner!==approval.scope.actor||!plan||plan.tenant!==S.workspace.tenant||plan.workspace!==S.workspace.workspace||plan.policy_revision!==approval.policy_revision||
    !validId(plan.reconciliation_id)||!validateLabel(plan.period)||!validateLabel(plan.comparison_group_key)||!digest(e.record_receipt_sha256)||!digest(e.runtime_sha256)||
    !Array.isArray(e.definitions)||e.definitions.length!==2||!['baseline','comparison'].every((side,index)=>{
      const operand=plan[side],definition=e.definitions[index];return operand?.source&&definition?.source&&sourceKey({source:operand.source})===sourceKey({source:sources[index]})&&
        sourceKey({source:definition.source})===sourceKey({source:sources[index]})&&validId(operand.metric_id)&&positive(operand.metric_version)&&digest(operand.definition_sha256)&&typeof definition.name==='string'&&typeof definition.record_key==='string';
    })||!validRecordReport(e.report,plan,e.definitions.map(definition=>({definition})),'grouped')||e.difference!==exactChange(e.report.comparison.sum,e.report.baseline.sum)||artifact.files[0].content!==expectedGroupedCsv(e))fail();
  for(const file of artifact.files)if(await utf8Digest(file.content)!==file.sha256)fail();
  if(epoch!==S.epoch||!groupedScopeCurrent(sources,action))throw new Superseded();
  return {...artifact,evidence:e};
}

function currentGroupedExport(rec) {
  return S.reconciliation===rec&&rec.preview?.mode==='grouped'&&rec.response?.state==='completed'&&
    S.caps.grouped_report_exports&&groupedScopeCurrent(groupedPlanSources(rec.preview.body),'export');
}
function approvalDecisionLive(approval) {
  return !!approval?.decision&&Number.isSafeInteger(approval.decision.expires_ms)&&approval.decision.expires_ms>Date.now();
}
function approvalConsumptionMatches(consumption,approval) {
  return consumption?.id===approval.id&&consumption.action_sha256===approval.action_sha256&&
    consumption.approver===approval.decision?.approver&&consumption.policy_revision===approval.policy_revision&&
    exactDocumentValue(consumption.scope,approval.scope)&&digest(consumption.receipt_sha256);
}
async function releaseReportOnce(kind,lookup,state,approval,current) {
  const epoch=S.epoch;
  try {
    return await api('/v1/approvals/release-'+kind,lookup);
  } catch(error) {
    if(epoch!==S.epoch||!current()||state.approval!==approval)throw new Superseded();
    if(!(error instanceof TypeError)&&!(error instanceof ApiError&&error.status>=500))throw error;

    // The service may already have consumed the approval. Ask for metadata
    // within the original scope before offering another release or recovery.
    state.approval=null;state.released=null;
    const checked=await api('/v1/approvals/status-'+kind,lookup);
    if(!current()||state.approval!==null||state.id!==lookup.approval_id)throw new Superseded();
    if(checked.id!==approval.id||checked.action_sha256!==approval.action_sha256||
      checked.operation?.artifact_sha256!==approval.operation.artifact_sha256||
      checked.operation.destination_sha256!==approval.operation.destination_sha256||
      checked.source_binding!==approval.source_binding||!exactDocumentValue(checked.scope,approval.scope)||checked.scope?.actor!==S.actor||
      checked.policy_revision!==S.workspace?.policy_revision||checked.policy_revision!==approval.policy_revision||
      checked.decision?.approver!==approval.decision.approver||!approvalDecisionLive(checked)||
      checked.consumption&&!approvalConsumptionMatches(checked.consumption,checked))throw new ApiError(409,'job_conflict');
    state.approval=checked;
    if(!checked.consumption)throw error;
    setNotice(t('The service released the approved report. Recover the files from this approval.',
      'השירות שחרר את הדוח המאושר. שחזרו את הקבצים מהאישור הזה.'));
    return null;
  }
}
function approvalRecoveryRequest(approval,lookup) {
  return {lookup,expected_artifact_sha256:approval.operation.artifact_sha256,expected_consumption_receipt_sha256:approval.consumption.receipt_sha256};
}
function scheduleApprovalExpiry() {
  clearTimeout(S.approvalExpiry);
  const now=Date.now(),grouped=S.reconciliation?.reportExport,financial=S.financeExport,documents=S.documentSearch?.reportExport,comparison=S.documentComparison?.reportExport;
  if(S.released&&!approvalDecisionLive(S.approval))S.released=null;
  if(financial?.released&&!approvalDecisionLive(financial.approval))financial.released=null;
  if(grouped?.released&&!approvalDecisionLive(grouped.approval))grouped.released=null;
  if(documents?.released&&!liveDocumentApproval(documents.approval))documents.released=null;
  if(comparison?.released&&!liveDocumentApproval(comparison.approval))comparison.released=null;
  const states=[S.approval,financial?.approval,grouped?.approval,documents?.approval,comparison?.approval];
  const review=['reviewApproval','approvedReport','reviewFinanceExport','approvedFinanceExport'].includes(S.detail?.kind)?S.detail.value.approval:null;
  const groupReview=S.groupedReview?.verified?.approval;
  const documentReview=S.documentReview?.verified?.approval;
  if(documentReview){
    const expires=Math.min(documentReview.expires_ms,documentReview.decision?.expires_ms??Infinity);
    if(expires<=now)S.documentReview.verified=null;else states.push(documentReview);
  }
  for(const approval of [review,groupReview]){
    if(!approval)continue;
    const expires=Math.min(approval.expires_ms,approval.decision?.expires_ms??Infinity);
    if(expires<=now){if(approval===review)S.detail=null;if(approval===groupReview)S.groupedReview.verified=null;}
    else states.push(approval);
  }
  const expiry=states.filter(Boolean).map(approval=>Math.min(approval.expires_ms,approval.decision?.expires_ms??Infinity)).filter(value=>Number.isSafeInteger(value)&&value>now);
  if(expiry.length)S.approvalExpiry=setTimeout(render,Math.min(Math.min(...expiry)-now,2147483647));
}
async function requestGroupedExport(rec) {
  if(!currentGroupedExport(rec))return;
  const state=rec.reportExport,plan=rec.preview.body,record=rec.response.receipt_sha256;
  await task('grouped-export-request',async()=>{
    const ttl=Number(state.ttl);if(!Number.isInteger(ttl)||ttl<1||ttl>86400)throw new ApiError(400,'invalid_request');
    const signature=JSON.stringify([plan,record,ttl]);if(state.key?.signature!==signature)state.key={signature,value:hexId()};
    const response=await api('/v1/approvals/request-grouped',{plan,approval_key:state.key.value,ttl_seconds:ttl});
    if(!currentGroupedExport(rec)||rec.reportExport!==state||response.record_receipt_sha256!==record||response.approval.scope.actor!==S.actor||
      !await groupedApprovalBound(response.approval,response.approval.id,groupedPlanSources(plan),'export')||!validGroupedExportFiles(response.files,true))throw new ApiError(503,'service_unavailable');
    state.approval=response.approval;state.id=response.approval.id;state.files=response.files;state.released=null;
    setNotice(t('The grouped report is awaiting independent approval.','הדוח המקובץ ממתין לאישור בלתי תלוי.'));
  });
}
async function checkGroupedExport(rec) {
  if(!currentGroupedExport(rec))return;
  const state=rec.reportExport;
  await task('grouped-export-status',async()=>{
    if(!digest(state.id))throw new ApiError(400,'invalid_request');
    const lookup=groupedOwnerLookup(rec),approval=await api('/v1/approvals/status-grouped',lookup);
    if(!currentGroupedExport(rec)||rec.reportExport!==state||approval.scope.actor!==S.actor||!await groupedApprovalBound(approval,state.id,lookup.sources,'export'))throw new ApiError(409,'job_conflict');
    if(state.approval?.operation.artifact_sha256!==approval.operation.artifact_sha256) {state.files=null;state.released=null;}
    state.approval=approval;
  });
}
async function releaseGroupedExport(rec,recover=false) {
  if(!currentGroupedExport(rec)||!rec.reportExport.approval?.decision||!!rec.reportExport.approval.consumption!==recover)return;
  const state=rec.reportExport,approval=state.approval;
  if(!approvalDecisionLive(approval)){state.released=null;announce(t('The independent approval expired. Request a new approval.','תוקף האישור הבלתי תלוי פג. בקשו אישור חדש.'),'warn');return;}
  await task(recover?'grouped-export-recover':'grouped-export-release',async()=>{
    const lookup=groupedOwnerLookup(rec);
    const released=recover?await api('/v1/approvals/recover-grouped',{lookup,expected_consumption_receipt_sha256:approval.consumption.receipt_sha256}):
      await releaseReportOnce('grouped',lookup,state,approval,()=>currentGroupedExport(rec)&&rec.reportExport===state);
    if(!released)return;
    if(!currentGroupedExport(rec)||rec.reportExport!==state||released.consumption?.id!==approval.id||released.consumption.action_sha256!==approval.action_sha256||!digest(released.consumption.receipt_sha256))throw new ApiError(409,'job_conflict');
    if(recover&&released.consumption.receipt_sha256!==approval.consumption.receipt_sha256)throw new ApiError(409,'job_conflict');
    const artifact=await verifiedGroupedArtifact(released.artifact_json,approval,lookup.sources,'export');
    if(artifact.evidence.record_receipt_sha256!==rec.response.receipt_sha256||JSON.stringify(artifact.evidence.report)!==JSON.stringify(rec.response.result))throw new ApiError(503,'service_unavailable');
    const checked=await api('/v1/approvals/status-grouped',lookup);
    if(!await groupedApprovalBound(checked,approval.id,lookup.sources,'export')||!approvalDecisionLive(checked)||checked.operation.artifact_sha256!==approval.operation.artifact_sha256||checked.consumption?.receipt_sha256!==released.consumption.receipt_sha256)throw new ApiError(409,'job_conflict');
    state.approval=checked;state.released={artifact,consumption:released.consumption};
  });
}
async function downloadGroupedExport(rec,index) {
  const state=rec.reportExport,prior=state.released,approval=state.approval;
  if(!currentGroupedExport(rec)||!prior||!approval?.consumption)return;
  await task('grouped-export-download',async()=>{
    const lookup=groupedOwnerLookup(rec),checked=await api('/v1/approvals/status-grouped',lookup);
    if(!currentGroupedExport(rec)||rec.reportExport!==state||!await groupedApprovalBound(checked,approval.id,lookup.sources,'export')||!approvalDecisionLive(checked)||checked.operation.artifact_sha256!==approval.operation.artifact_sha256||checked.consumption?.receipt_sha256!==prior.consumption.receipt_sha256)throw new ApiError(409,'job_conflict');
    const file=prior.artifact.files[index],url=URL.createObjectURL(new Blob([file.content],{type:file.media_type})),anchor=el('a',{href:url,download:file.filename});
    document.body.append(anchor);anchor.click();anchor.remove();setTimeout(()=>URL.revokeObjectURL(url),500);
  });
}
function groupedExportPanel(rec) {
  if(!currentGroupedExport(rec))return null;
  const state=rec.reportExport,a=state.approval,locked=scopeLocked(),decisionLive=approvalDecisionLive(a);
  return card(t('Editable grouped reconciliation release','שחרור דוח התאמה מקובצת עריך'),
    muted(t('The approved result from both sources is released together as an exact CSV and JSON evidence after independent review.','התוצאה המאומתת משני המקורות משוחררת יחד כ־CSV מדויק וראיות JSON לאחר ביקורת בלתי תלויה.')),
    field('grouped-export-ttl',t('Approval validity (seconds)','תוקף האישור (שניות)'),state.ttl,value=>{state.ttl=value;},{type:'number',min:1,max:86400,disabled:locked}),
    button(t('Request grouped report approval','בקשת אישור לדוח מקובץ'),()=>void requestGroupedExport(rec),'primary',locked,'grouped-export-request'),
    field('grouped-export-id',t('Grouped report approval ID','מזהה אישור דוח מקובץ'),state.id,value=>{state.id=value;state.approval=null;state.files=null;state.released=null;render();},{dir:'ltr',disabled:locked}),
    button(t('Check grouped approval status','בדיקת מצב אישור מקובץ'),()=>void checkGroupedExport(rec),'small',locked,'grouped-export-check'),
    a&&kv([[t('Request ID','מזהה בקשה'),bdi(a.id,true)],[t('State','מצב'),a.consumption?t('Released','שוחרר'):a.decision?t('Approved','אושר'):t('Pending review','ממתין לאישור')],[t('Artifact SHA-256','טביעת תוצר'),bdi(a.operation.artifact_sha256,true)]]),
    state.files&&state.files.map(file=>kv([[t('File','קובץ'),bdi(file.filename)],[t('File SHA-256','טביעת קובץ'),bdi(file.sha256,true)]])),
    a&&button(t('Copy approval ID','העתקת מזהה אישור'),()=>copy(a.id),'small'),
    a?.decision&&!decisionLive&&muted(t('The independent approval expired. Request a new approval.','תוקף האישור הבלתי תלוי פג. בקשו אישור חדש.')),
    decisionLive&&!a.consumption&&button(t('Release approved grouped files','שחרור קובצי התאמה מאושרים'),()=>void releaseGroupedExport(rec),'primary',locked,'grouped-export-release'),
    decisionLive&&a.consumption&&!state.released&&button(t('Recover released grouped files','שחזור קובצי ההתאמה ששוחררו'),()=>void releaseGroupedExport(rec,true),'primary',locked,'grouped-export-recover'),
    decisionLive&&state.released&&el('section',{class:'stack',id:'grouped-export-released'},pill(t('Grouped files released','קובצי התאמה שוחררו')),
      kv([[t('Consumption receipt','קבלת שחרור'),bdi(state.released.consumption.receipt_sha256,true)]]),
      button(t('Download editable CSV','הורדת CSV עריך'),()=>void downloadGroupedExport(rec,0),'primary',locked,'grouped-export-download-csv'),
      button(t('Download exact JSON evidence','הורדת ראיות JSON מדויקות'),()=>void downloadGroupedExport(rec,1),'small',locked,'grouped-export-download-json')));
}

function groupedReviewSources(state) {
  const choices=groupedSourceChoices('approve_operation');
  const left=choices.find(item=>sourceKey(item)===state.left),right=choices.find(item=>sourceKey(item)===state.right);
  return left&&right&&left.source.id!==right.source.id?[left.source,right.source]:null;
}
async function loadGroupedReviews(append=false) {
  const state=S.groupedReview,sources=groupedReviewSources(state);if(!sources)return;
  await task('grouped-review-inbox',async()=>{
    const page=await api('/v1/approvals/pending-grouped',{...wsBody(),sources,after:append?state.next:null,limit:30});
    if(S.groupedReview!==state||!groupedScopeCurrent(sources,'approve_operation')||!Array.isArray(page.items)||page.items.some(item=>item.kind!=='grouped_export'||!digest(item.id)||!digest(item.action_sha256)||item.requester===S.actor))throw new ApiError(409,'job_conflict');
    state.items=append?[...state.items,...page.items]:page.items;state.next=page.next_after;
  });
}
async function openGroupedReview(item) {
  const state=S.groupedReview,sources=groupedReviewSources(state);if(!sources)return;
  const id=item?.id??state.id;state.verified=null;state.id=id;
  await task('grouped-review',async()=>{
    if(!digest(id))throw new ApiError(400,'invalid_request');
    const lookup=groupedLookup(state,sources),value=await api('/v1/approvals/review-grouped',lookup);
    if(S.groupedReview!==state||value.approval?.scope.actor===S.actor||!await groupedApprovalBound(value.approval,id,sources,'approve_operation')||item&&value.approval.action_sha256!==item.action_sha256)throw new ApiError(409,'job_conflict');
    const artifact=await verifiedGroupedArtifact(value.artifact_json,value.approval,sources,'approve_operation');
    state.verified={approval:value.approval,artifact};
  });
}
async function approveGroupedReview() {
  const state=S.groupedReview,sources=groupedReviewSources(state),prior=state.verified;if(!sources||!prior||prior.approval.decision)return;
  if(!confirm(t('Approve release of these exact grouped financial files from both authorized sources?','לאשר שחרור שני הקבצים הכספיים המקובצים משני המקורות המורשים?')))return;
  await task('grouped-approve',async()=>{
    const lookup=groupedLookup(state,sources),a=prior.approval,approved=await api('/v1/approvals/approve-grouped',{lookup,action_sha256:a.action_sha256});
    if(S.groupedReview!==state||!await groupedApprovalBound(approved,a.id,sources,'approve_operation')||approved.action_sha256!==a.action_sha256||approved.operation.artifact_sha256!==a.operation.artifact_sha256||approved.decision?.approver!==S.actor)throw new ApiError(409,'job_conflict');
    state.verified={approval:approved,artifact:prior.artifact};state.items=state.items.filter(item=>item.id!==a.id);
    setNotice(t('The grouped report release has been independently approved.','שחרור הדוח המקובץ אושר באופן בלתי תלוי.'));
  });
}
function groupedReviewPanel() {
  const state=S.groupedReview,choices=groupedSourceChoices('approve_operation');
  if(!S.caps.grouped_report_exports||!state||choices.length<2)return null;
  const locked=scopeLocked(),sources=groupedReviewSources(state),verified=sources?state.verified:null;
  const select=(side,other,label)=>selectField('group-review-'+side,label,state[side],[['',t('Select source…','בחרו מקור…')],...choices.filter(item=>sourceKey(item)!==state[other]).map(item=>[sourceKey(item),item.source.id])],value=>{state[side]=value;state.id='';state.items=[];state.next=null;state.verified=null;scheduleExpiry();render();},locked);
  return card(t('Two-source grouped report review','בדיקת דוח מקובץ משני מקורות'),
    muted(t('Choose both authorized sources in their original baseline and comparison order.','בחרו את שני המקורות המורשים לפי סדר הבסיס וההשוואה המקורי.')),
    select('left','right',t('Baseline source','מקור בסיס')),select('right','left',t('Comparison source','מקור השוואה')),
    button(t('Find pending grouped reports','חיפוש דוחות מקובצים ממתינים'),()=>void loadGroupedReviews(),'small',locked||!sources,'group-review-find'),
    ...(sources?state.items:[]).map(item=>el('div',{class:'card'},bdi(item.id,true),button(t('Review exact grouped files','בדיקת הקבצים המקובצים המדויקים'),()=>void openGroupedReview(item),'small',locked,''+item.id))),
    sources&&state.next&&button(t('More grouped requests','בקשות מקובצות נוספות'),()=>void loadGroupedReviews(true),'small',locked),
    field('group-review-id',t('Exact grouped approval ID','מזהה אישור מקובץ מדויק'),state.id,value=>{state.id=value;state.verified=null;render();},{dir:'ltr',disabled:locked||!sources}),
    button(t('Open exact grouped approval','פתיחת אישור מקובץ מדויק'),()=>void openGroupedReview(),'small',locked||!sources,'group-review-open'),
    verified&&el('section',{class:'stack',id:'group-review-result'},
      kv([[t('Request ID','מזהה בקשה'),bdi(verified.approval.id,true)],[t('Artifact SHA-256','טביעת תוצר'),bdi(verified.approval.operation.artifact_sha256,true)],[t('Exact difference','הפרש מדויק'),verified.artifact.evidence.difference===null?'—':bdi(verified.artifact.evidence.difference,true)]]),
      ...verified.artifact.files.map(file=>detailBox(file.filename,kv([[t('File SHA-256','טביעת קובץ'),bdi(file.sha256,true)]]),el('pre',{dir:'auto'},file.content))),
      verified.approval.decision?pill(t('Approved','אושר')):button(t('Approve these exact grouped files','אישור קובצי ההתאמה המדויקים'),()=>void approveGroupedReview(),'primary',locked,'group-review-approve')));
}

// Literal document retrieval deliberately keeps source selection explicit.
function documentSearchSources() {
  return S.sources.filter(item=>item.actions.includes('submit_job')&&item.actions.includes('read')&&item.valid_until*1000>Date.now());
}
function documentSearchSource(key) {return documentSearchSources().find(item=>sourceKey(item)===key);}
function documentSearchAvailable(){return !!S.workspace&&S.caps.document_search===true&&documentSearchSources().length>0;}
const documentFormatLabel=format=>format==='pdf'?t('PDF text layer','שכבת טקסט PDF'):format==='markdown'?'Markdown':t('UTF-8 text','טקסט UTF-8');
const pdfPlan=plan=>plan.documents.every(document=>document.format==='pdf');
const mixedDocumentPlan=plan=>plan.documents.some(document=>document.format==='pdf')&&!pdfPlan(plan);
const documentSearchRoute=(plan,operation)=>'/v1/'+(mixedDocumentPlan(plan)?'mixed-document-search':pdfPlan(plan)?'pdf-search':'document-search')+'/'+operation;
function clearDocumentSearchPreview(search) {
  if(search.preview)search.id='';
  search.preview=null;search.response=null;search.attempted=false;search.reportExport=defaultFinanceExport();S.notice=null;
}
function chooseDocumentFormat(key,format) {
  if(scopeLocked()||open('document-search-status'))return;
  const search=S.documentSearch;
  if(format&&!documentSearchSource(key))return;
  if(format&&!search.formats.has(key)&&search.formats.size>=16){announce(t('Choose at most 16 documents.','בחרו עד 16 מסמכים.'),'warn');return;}
  clearDocumentSearchPreview(search);
  if(format)search.formats.set(key,format);else search.formats.delete(key);
  scheduleExpiry();render();
}
function prepareDocumentSearch() {
  const search=S.documentSearch;
  if(scopeLocked()||!documentSearchAvailable())return;
  const documents=documentSearchSources().filter(item=>search.formats.has(sourceKey(item))).map(item=>
    ({source:structuredClone(item.source),format:search.formats.get(sourceKey(item))}));
  const limit=Number(search.limit),bytes=new TextEncoder().encode(search.query);
  if(!documents.length||documents.length!==search.formats.size||documents.length>16||!search.query.trim()||bytes.length>256||/\p{Cc}/u.test(search.query)||
    !Number.isInteger(limit)||limit<1||limit>64||search.id&&!validId(search.id)){
    announce(t('Select up to 16 sources, their text formats, an exact phrase and a result limit from 1 to 64.','בחרו עד 16 מקורות, סוגי טקסט, ביטוי מדויק ומספר קטעים מ־1 עד 64.'),'error');return;
  }
  const automatic=documents.filter(doc=>doc.format==='auto');
  if(automatic.length){
    if(S.caps.document_format_detection!==true)return;
    const request={...wsBody(),policy_revision:S.workspace.policy_revision,sources:automatic.map(doc=>doc.source)};
    void task('document-format-detect',async()=>{
      const hints=await api('/v1/document-search/detect-formats',request);
      if(S.documentSearch!==search||S.resuming||!documentSearchScopeMatches({...request,documents}))throw new Superseded();
      if(hints?.tenant!==request.tenant||hints.workspace!==request.workspace||hints.policy_revision!==request.policy_revision||
        !Array.isArray(hints.documents)||hints.documents.length!==automatic.length||
        hints.documents.some((hint,index)=>!hint?.source||sourceKey(hint)!==sourceKey(automatic[index])||
          !Number.isSafeInteger(hint.total_bytes)||hint.total_bytes<0||hint.inspected_bytes!==Math.min(hint.total_bytes,8192)||
          !(hint.candidate==='text'&&hint.reason==='utf8_prefix'||hint.candidate==='pdf'&&hint.reason==='pdf_header'||
            hint.candidate===null&&['unsupported_prefix','size_limit'].includes(hint.reason))))throw new ApiError(503,'service_unavailable');
      const resolved=new Map(),unresolved=[];
      for(const hint of hints.documents){
        const candidate=hint.candidate;
        if(candidate===null||candidate==='pdf'&&!S.caps.pdf_search)unresolved.push(hint.source.id);
        else resolved.set(sourceKey(hint),candidate);
      }
      for(const [key,format] of resolved)search.formats.set(key,format);
      scheduleExpiry();
      if(unresolved.length){
        announce(t('Could not suggest a supported format for '+unresolved.join(', ')+'. Choose a format or remove those sources before previewing the search.',
          'לא ניתן היה להציע סוג נתמך עבור '+unresolved.join(', ')+'. בחרו סוג או הסירו את המקורות האלה לפני תצוגה מקדימה.'),'warn');return;
      }
      finishDocumentSearchPreview(search,documents.map(doc=>({...doc,format:resolved.get(sourceKey(doc))||doc.format})),limit);
    });return;
  }
  finishDocumentSearchPreview(search,documents,limit);
}
function finishDocumentSearchPreview(search,documents,limit) {
  const pdfs=documents.filter(document=>document.format==='pdf').length;
  if(pdfs&&(!S.caps.pdf_search||pdfs>8||pdfs!==documents.length&&!S.caps.mixed_document_search)){
    announce(t('Choose up to eight PDFs. Mixed-format search requires the workspace PDF reader and mixed search capability.','בחרו עד שמונה קובצי PDF. חיפוש משולב מחייב תמיכה בקורא PDF ובחיפוש משולב בסביבת העבודה.'),'error');return;
  }
  search.id=search.id||hexId();
  search.preview={...wsBody(),policy_revision:S.workspace.policy_revision,search_id:search.id,documents,query:search.query,limit};
  search.response=null;search.attempted=false;search.reportExport=defaultFinanceExport();S.notice=null;render();
}
function documentSearchScopeMatches(plan) {
  return S.workspace?.tenant===plan.tenant&&S.workspace.workspace===plan.workspace&&S.workspace.policy_revision===plan.policy_revision&&
    plan.documents.every(doc=>!!documentSearchSource(sourceKey({source:doc.source})));
}
const documentReopenCodeLimit=8192;
const documentReportReopenKind='document-report-reopen-v1';
function documentReopenLookup(plan,view) {
  return {tenant:plan.tenant,workspace:plan.workspace,policy_revision:plan.policy_revision,search_id:plan.search_id,
    documents:plan.documents.map(doc=>({source:{id:doc.source.id,version:doc.source.version,acl_revision:doc.source.acl_revision},format:doc.format})),
    limit:plan.limit,job_id:view.job_id,receipt_sha256:view.receipt_sha256};
}
function documentReopenKeys(value,keys) {
  return value!==null&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===keys.length&&
    keys.every(key=>Object.hasOwn(value,key));
}
function validDocumentReopenLookup(lookup) {
  if(!documentReopenKeys(lookup,['tenant','workspace','policy_revision','search_id','documents','limit','job_id','receipt_sha256'])||
    !validId(lookup.tenant)||!validId(lookup.workspace)||!positive(lookup.policy_revision)||!validId(lookup.search_id)||
    !validId(lookup.job_id)||!digest(lookup.receipt_sha256)||!positive(lookup.limit)||lookup.limit>64||
    !Array.isArray(lookup.documents)||!lookup.documents.length||lookup.documents.length>16)return false;
  const ids=new Set();let pdfs=0;
  for(const doc of lookup.documents){
    if(!documentReopenKeys(doc,['source','format'])||!documentReopenKeys(doc.source,['id','version','acl_revision'])||
      !validId(doc.source.id)||!digest(doc.source.version)||!positive(doc.source.acl_revision)||ids.has(doc.source.id)||
      !['text','markdown','pdf'].includes(doc.format))return false;
    ids.add(doc.source.id);
    if(doc.format==='pdf')pdfs++;
  }
  return pdfs<=8&&(!pdfs||S.caps.pdf_search===true&&(pdfs===lookup.documents.length||S.caps.mixed_document_search===true));
}
function copyDocumentReopenCode() {
  const search=S.documentSearch,plan=search.preview,view=search.response;
  if(scopeLocked()||open('document-search-status')||S.caps.document_search_reopen!==true||!plan||
    view?.state!=='completed'||!validDocumentSearch(view,plan))return;
  const lookup=documentReopenLookup(plan,view);
  if(!validDocumentReopenLookup(lookup))return;
  search.reopenCode=JSON.stringify(lookup);
  render();copy(search.reopenCode);
}
function copyDocumentReportReopenCode(search) {
  const approval=search.reportExport.approval;
  if(scopeLocked()||!currentDocumentExport(search)||!approval||!digest(approval.id)||
    !digest(approval.action_sha256)||!digest(approval.operation?.artifact_sha256))return;
  const locator=documentReopenLookup(search.preview,search.response);
  const code=JSON.stringify({kind:documentReportReopenKind,locator,approval_id:approval.id,
    action_sha256:approval.action_sha256,artifact_sha256:approval.operation.artifact_sha256});
  if(new TextEncoder().encode(code).length>documentReopenCodeLimit){announce(t('The report reopen code is too large to copy.','קוד פתיחת הדוח מחדש גדול מדי להעתקה.'),'warn');return;}
  search.reopenCode=code;render();copy(code);
}
async function reopenDocumentReportApproval(search,envelope) {
  const warn=()=>announce(t('The original search was verified. The earlier report approval could not be reopened.','החיפוש המקורי אומת. לא ניתן היה לפתוח מחדש את האישור הקודם לדוח.'),'warn');
  if(!currentDocumentExport(search)){warn();return;}
  const locator=envelope.locator,lookup={tenant:locator.tenant,workspace:locator.workspace,
    sources:locator.documents.map(doc=>doc.source),approval_id:envelope.approval_id,
    expected_document_receipt_sha256:locator.receipt_sha256};
  let approval;
  try{
    approval=await api('/v1/approvals/status-document',lookup);
    if(!currentDocumentExport(search)||S.resuming||!await documentApprovalBound(approval,lookup,'export')||
      approval.action_sha256!==envelope.action_sha256||approval.operation.artifact_sha256!==envelope.artifact_sha256)throw new ApiError(409,'job_conflict');
  }catch(error){
    if(error instanceof Superseded||S.documentSearch!==search||S.resuming)throw new Superseded();
    // A failed approval status can indicate changed source authority too.
    // Retain the displayed search only after its exact current replay succeeds.
    const plan=search.preview,prior=search.response;
    search.response=null;
    const current=await api(documentSearchRoute(plan,'status'),plan);
    if(S.documentSearch!==search||S.resuming)throw new Superseded();
    if(!validDocumentSearch(current,plan)||current.state!=='completed'||current.receipt_sha256!==prior.receipt_sha256||
      !exactDocumentValue(current.result,prior.result))throw new ApiError(409,'policy_stale');
    search.response=current;warn();return;
  }
  search.reportExport.id=approval.id;search.reportExport.approval=approval;
}
async function loadDocumentSearchLocator(lookup,isCurrent) {
  if(S.workspace?.tenant!==lookup.tenant||S.workspace.workspace!==lookup.workspace||
    S.workspace.policy_revision!==lookup.policy_revision)throw new ApiError(400,'document_reopen_scope');
  // A receipt can name authorized sources beyond the first discovery page.
  // Continue through the same current policy snapshot until those sources
  // are available for the ordinary document-result validator.
  while(!documentSearchScopeMatches(lookup)&&S.sourceNext){
    const previous=S.sourceNext;
    await sourcePage(true);
    if(!isCurrent())throw new Superseded();
    if(S.sourceNext===previous)throw new ApiError(503,'service_unavailable');
  }
  if(!documentSearchScopeMatches(lookup))throw new ApiError(403,'authorization_denied');
  const {plan,view}=await api('/v1/document-search/reopen',lookup);
  if(!isCurrent())throw new Superseded();
  if(!documentReopenKeys(plan,['tenant','workspace','policy_revision','search_id','documents','query','limit'])||
    typeof plan.query!=='string'||!plan.query.trim()||new TextEncoder().encode(plan.query).length>256||/\p{Cc}/u.test(plan.query)||
    view?.state!=='completed')throw new ApiError(503,'service_unavailable');
  const {query,...stored}=plan;
  const returned={...stored,job_id:view.job_id,receipt_sha256:view.receipt_sha256};
  if(!validDocumentReopenLookup(returned)||JSON.stringify(documentReopenLookup(returned,returned))!==JSON.stringify(documentReopenLookup(lookup,lookup))||
    !validDocumentSearch(view,plan))throw new ApiError(503,'service_unavailable');
  return {plan,view};
}
async function reopenDocumentSearch() {
  if(scopeLocked()||open('document-search-status')||S.caps.document_search_reopen!==true||!documentSearchAvailable())return;
  const code=S.documentSearch.reopenCode;
  // Clear all prior output as soon as a different receipt is requested. It is
  // restored only after the service verifies that specific receipt and scope.
  const search=S.documentSearch=defaultDocumentSearch();
  search.reopenCode=code;S.notice=null;scheduleExpiry();
  await task('document-search-reopen',async()=>{
    let lookup,envelope=null;
    if(new TextEncoder().encode(code).length>documentReopenCodeLimit)throw new ApiError(400,'invalid_request');
    try{lookup=JSON.parse(code)}catch{throw new ApiError(400,'invalid_request');}
    if(documentReopenKeys(lookup,['kind','locator','approval_id','action_sha256','artifact_sha256'])&&lookup.kind===documentReportReopenKind){
      if(S.caps.document_report_exports!==true||!digest(lookup.approval_id)||!digest(lookup.action_sha256)||!digest(lookup.artifact_sha256))throw new ApiError(400,'invalid_request');
      envelope=lookup;lookup=envelope.locator;
    }
    if(!validDocumentReopenLookup(lookup))throw new ApiError(400,'invalid_request');
    const {plan,view}=await loadDocumentSearchLocator(lookup,()=>S.documentSearch===search&&!S.resuming);
    const query=plan.query;
    search.formats=new Map(plan.documents.map(doc=>[sourceKey(doc),doc.format]));
    search.query=query;search.limit=String(plan.limit);search.id=plan.search_id;
    search.preview=plan;search.response=view;search.attempted=true;search.reopenCode='';
    scheduleExpiry();
    if(envelope)await reopenDocumentReportApproval(search,envelope);
  });
}
function documentComparisonScope(plan) {
  return JSON.stringify([plan.tenant,plan.workspace,plan.policy_revision,
    plan.documents.map(doc=>JSON.stringify([sourceKey(doc),doc.format])).sort()]);
}
function documentComparisonSourceMap(entry) {
  const {plan,view}=entry,result=view.result;
  const sources=mixedDocumentPlan(plan)?[...result.text.sources,...result.pdf.sources]:result.sources;
  return new Map(sources.map(source=>[sourceKey(source.document),source]));
}
function documentComparisonCoverage(source) {
  if(source.document.format!=='pdf')return [source.bytes,source.lines];
  return [source.bytes,source.lines,source.page_count,source.text_pages,source.pages_without_text,source.extracted_bytes,
    source.pages.map(page=>[page.page,page.text_sha256,page.has_text,page.extracted_bytes,page.lines])];
}
function compatibleDocumentComparison(entries) {
  const [first,second]=entries;
  if(documentComparisonScope(first.plan)!==documentComparisonScope(second.plan)||first.plan.query===second.plan.query)return false;
  const left=documentComparisonSourceMap(first),right=documentComparisonSourceMap(second);
  return first.plan.documents.every(doc=>{
    const k=sourceKey(doc),a=left.get(k),b=right.get(k);
    return !!a&&!!b&&exactDocumentValue(documentComparisonCoverage(a),documentComparisonCoverage(b));
  });
}
async function verifyDocumentComparison() {
  if(scopeLocked()||open('document-search-status')||!documentSearchAvailable()||S.caps.document_search_reopen!==true)return;
  const state=S.documentComparison;
  state.result=null;state.reportExport=defaultFinanceExport();S.notice=null;scheduleExpiry();
  await task('document-comparison',async()=>{
    let lookups;
    try{
      lookups=state.codes.map(code=>{
        if(new TextEncoder().encode(code).length>documentReopenCodeLimit)throw Error();
        return JSON.parse(code);
      });
    }catch{throw new ApiError(400,'invalid_request');}
    if(!lookups.every(validDocumentReopenLookup))throw new ApiError(400,'invalid_request');
    if(documentComparisonScope(lookups[0])!==documentComparisonScope(lookups[1])||
      lookups[0].search_id===lookups[1].search_id||lookups[0].receipt_sha256===lookups[1].receipt_sha256){
      setNotice(t('Choose two different searches of the same authorized document versions and formats.','בחרו שני חיפושים שונים באותן גרסאות ובאותם סוגים של מסמכים מורשים.'),'warn');return;
    }
    const current=()=>S.documentComparison===state&&!S.resuming;
    const entries=[];
    for(const lookup of lookups)entries.push(await loadDocumentSearchLocator(lookup,current));
    if(!current())throw new Superseded();
    if(!compatibleDocumentComparison(entries)){
      setNotice(t('The searches use the same phrase or different verified document coverage. Choose comparable searches.','החיפושים משתמשים באותו ביטוי או בכיסוי מסמכים מאומת שונה. בחרו חיפושים שניתן להשוות.'),'warn');return;
    }
    state.result=entries;scheduleExpiry();
  });
}
async function recheckDocumentComparison() {
  const state=S.documentComparison,prior=state.result,entries=[];
  state.result=null;
  for(const {plan,view} of prior){
    const checked=await api(documentSearchRoute(plan,'status'),plan);
    if(S.documentComparison!==state||!validDocumentSearch(checked,plan)||checked.state!=='completed'||
      checked.receipt_sha256!==view.receipt_sha256||!exactDocumentValue(checked.result,view.result))throw new ApiError(409,'policy_stale');
    entries.push({plan,view:checked});
  }
  if(!compatibleDocumentComparison(entries))throw new ApiError(409,'policy_stale');
  state.result=entries;
  await recheckComparisonExport(state);
}
function validDocumentSearch(view,plan) {
  if(!view||!documentSearchScopeMatches(plan)||view.search_id!==plan.search_id||view.policy_revision!==plan.policy_revision||
    !validId(view.job_id)||!['not_started','incomplete','queued','running','paused','failed','cancelled','completed'].includes(view.state)||
    typeof view.retryable!=='boolean'||view.retryable&&view.state!=='failed')return false;
  if(view.state!=='completed')return view.result===null&&view.receipt_sha256===null;
  if(mixedDocumentPlan(plan))return digest(view.receipt_sha256)&&validMixedDocumentSearchReport(view.result,plan);
  if(pdfPlan(plan))return digest(view.receipt_sha256)&&validPdfSearchReport(view.result,plan);
  return digest(view.receipt_sha256)&&validTextDocumentSearchReport(view.result,plan);
}
function validTextDocumentSearchReport(result,plan) {
  const number=value=>Number.isSafeInteger(value)&&value>=0;
  if(!result||result.query!==plan.query||result.complete!==true||typeof result.truncated!=='boolean'||
    !Array.isArray(result.sources)||result.sources.length!==plan.documents.length||!Array.isArray(result.passages)||result.passages.length>plan.limit)return false;
  const encoder=new TextEncoder(),queryBytes=encoder.encode(plan.query),totals=[0,0,0,0];
  let remaining=plan.limit,cursor=0;
  for(const [index,coverage] of result.sources.entries()){
    const expected=plan.documents[index],document=coverage.document;
    if(!document?.source||document.format!==expected.format||sourceKey({source:document.source})!==sourceKey({source:expected.source})||
      !['bytes','lines','matching_lines','occurrences','returned_passages'].every(key=>number(coverage[key]))||
      coverage.bytes>536870912||coverage.lines>coverage.bytes||coverage.bytes>0&&coverage.lines===0||coverage.matching_lines>coverage.lines||
      coverage.occurrences<coverage.matching_lines||coverage.occurrences>Math.floor(coverage.bytes/queryBytes.length))return false;
    const count=Math.min(remaining,coverage.matching_lines);
    if(coverage.returned_passages!==count||cursor+count>result.passages.length)return false;
    let lastLine=0,lastEnd=0,observed=0;
    for(const passage of result.passages.slice(cursor,cursor+count)){
      if(passage.source_index!==index||!['line','line_start_byte','line_bytes','quote_start_byte','match_start_byte','line_occurrences'].every(key=>number(passage[key]))||
        typeof passage.quote!=='string'||/[\p{Cc}]/u.test(passage.quote.replaceAll('\t',''))||passage.line<=lastLine||passage.line>coverage.lines||
        passage.line_start_byte<lastEnd||passage.line_bytes>65536||passage.line_start_byte+passage.line_bytes>coverage.bytes||
        passage.quote_start_byte<passage.line_start_byte||passage.match_start_byte<passage.quote_start_byte||passage.line_occurrences<1||
        passage.line_occurrences>Math.floor(passage.line_bytes/queryBytes.length))return false;
      const quote=encoder.encode(passage.quote),relative=passage.match_start_byte-passage.quote_start_byte;
      if(!quote.length||quote.length>1024||passage.quote_start_byte+quote.length>passage.line_start_byte+passage.line_bytes||
        relative+queryBytes.length>quote.length||queryBytes.some((byte,i)=>quote[relative+i]!==byte))return false;
      lastLine=passage.line;lastEnd=passage.line_start_byte+passage.line_bytes;observed+=passage.line_occurrences;
    }
    if(observed>coverage.occurrences||coverage.occurrences-observed<coverage.matching_lines-count||count===coverage.matching_lines&&observed!==coverage.occurrences)return false;
    cursor+=count;remaining-=count;
    for(const [i,key] of ['bytes','lines','matching_lines','occurrences'].entries())totals[i]+=coverage[key];
  }
  return cursor===result.passages.length&&totals[0]<=1073741824&&['total_bytes','total_lines','matching_lines','occurrences'].every((key,i)=>result[key]===totals[i])&&
    result.truncated===(result.matching_lines>result.passages.length);
}
function validPdfSearchReport(result,plan) {
  const number=value=>Number.isSafeInteger(value)&&value>=0;
  if(!result||result.query!==plan.query||result.complete!==true||typeof result.truncated!=='boolean'||
    !Array.isArray(result.sources)||result.sources.length!==plan.documents.length||!Array.isArray(result.passages)||result.passages.length>plan.limit)return false;
  const encoder=new TextEncoder(),query=encoder.encode(plan.query),totals=[0,0,0,0,0,0,0,0];
  let remaining=plan.limit,cursor=0;
  for(const [index,coverage] of result.sources.entries()){
    const expected=plan.documents[index],document=coverage.document;
    if(!document?.source||document.format!=='pdf'||sourceKey({source:document.source})!==sourceKey({source:expected.source})||
      !['bytes','page_count','text_pages','pages_without_text','extracted_bytes','lines','matching_lines','occurrences','returned_passages'].every(key=>number(coverage[key]))||
      coverage.bytes<1||coverage.bytes>67108864||coverage.page_count<1||coverage.page_count>256||coverage.extracted_bytes>33554432||
      !Array.isArray(coverage.pages)||coverage.pages.length!==coverage.page_count)return false;
    let textPages=0,start=cursor;const sourceTotals=[0,0,0,0];
    for(const [pageIndex,page] of coverage.pages.entries()){
      if(page.page!==pageIndex+1||!digest(page.text_sha256)||typeof page.has_text!=='boolean'||
        !['extracted_bytes','lines','matching_lines','occurrences','returned_passages'].every(key=>number(page[key]))||
        page.extracted_bytes>2097152||page.lines>page.extracted_bytes||(page.extracted_bytes===0)!==(page.lines===0)||
        page.has_text&&page.lines===0||!page.has_text&&page.matching_lines!==0||page.matching_lines>page.lines||
        page.occurrences<page.matching_lines||page.occurrences>Math.floor(page.extracted_bytes/query.length))return false;
      if(page.has_text)textPages++;
      const count=Math.min(remaining,page.matching_lines);let previous=0,observed=0;
      if(page.returned_passages!==count||cursor+count>result.passages.length)return false;
      for(const witness of result.passages.slice(cursor,cursor+count)){
        const p=witness.passage;
        if(witness.source_index!==index||!p||p.page!==page.page||!['line','line_bytes','quote_start_byte','match_start_byte','line_occurrences'].every(key=>number(p[key]))||
          p.line<=previous||p.line>page.lines||p.line_bytes>65536||p.line_bytes>page.extracted_bytes||typeof p.quote!=='string'||/[\p{Cc}]/u.test(p.quote.replaceAll('\t',''))||
          p.match_start_byte<p.quote_start_byte||p.line_occurrences<1||p.line_occurrences>Math.floor(p.line_bytes/query.length))return false;
        const quote=encoder.encode(p.quote),relative=p.match_start_byte-p.quote_start_byte;
        if(!quote.length||quote.length>1024||p.quote_start_byte+quote.length>p.line_bytes||relative+query.length>quote.length||query.some((byte,i)=>quote[relative+i]!==byte))return false;
        previous=p.line;observed+=p.line_occurrences;
      }
      if(observed>page.occurrences||page.occurrences-observed<page.matching_lines-count||count===page.matching_lines&&observed!==page.occurrences)return false;
      cursor+=count;remaining-=count;
      for(const [i,key] of ['extracted_bytes','lines','matching_lines','occurrences'].entries())sourceTotals[i]+=page[key];
    }
    if(coverage.text_pages!==textPages||coverage.pages_without_text!==coverage.page_count-textPages||coverage.returned_passages!==cursor-start||
      !['extracted_bytes','lines','matching_lines','occurrences'].every((key,i)=>coverage[key]===sourceTotals[i]))return false;
    const values=[coverage.bytes,coverage.page_count,textPages,coverage.pages_without_text,...sourceTotals];
    values.forEach((value,i)=>totals[i]+=value);
  }
  return cursor===result.passages.length&&totals[0]<=268435456&&totals[1]<=1024&&
    ['total_bytes','total_pages','text_pages','pages_without_text','extracted_bytes','total_lines','matching_lines','occurrences'].every((key,i)=>result[key]===totals[i])&&
    result.truncated===(result.matching_lines>result.passages.length);
}
function validMixedDocumentSearchReport(result,plan) {
  if(!result||result.query!==plan.query||result.complete!==true||typeof result.truncated!=='boolean'||
    !Array.isArray(result.text?.passages)||!Array.isArray(result.pdf?.passages))return false;
  const textLimit=result.text.passages.length,pdfLimit=result.pdf.passages.length;
  if(textLimit+pdfLimit>plan.limit)return false;
  const textPlan={...plan,documents:plan.documents.filter(doc=>doc.format!=='pdf'),limit:textLimit};
  const pdfPlan={...plan,documents:plan.documents.filter(doc=>doc.format==='pdf'),limit:pdfLimit};
  if(!validTextDocumentSearchReport(result.text,textPlan)||!validPdfSearchReport(result.pdf,pdfPlan))return false;
  let text=0,pdf=0,remaining=plan.limit;
  for(const doc of plan.documents){
    const coverage=doc.format==='pdf'?result.pdf.sources[pdf++]:result.text.sources[text++];
    if(coverage.returned_passages!==Math.min(remaining,coverage.matching_lines))return false;
    remaining-=coverage.returned_passages;
  }
  const returned=textLimit+pdfLimit;
  return returned===plan.limit-remaining&&result.total_bytes===result.text.total_bytes+result.pdf.total_bytes&&
    result.total_bytes<=1073741824&&result.matching_lines===result.text.matching_lines+result.pdf.matching_lines&&
    result.occurrences===result.text.occurrences+result.pdf.occurrences&&result.truncated===(result.matching_lines>returned);
}

const documentReportKind='document-search-report-export-v1';
const documentComparisonKind='document-search-comparison-export-v1';
const documentComparisonFiles=[['document-search-comparison.csv','text/csv; charset=utf-8'],['document-search-comparison-evidence.json','application/json']];
const documentReportFiles=[['document-search-citations.csv','text/csv; charset=utf-8'],['document-search-evidence.json','application/json']];
function documentApprovalSources(action) {
  // ApproveOperation itself requires the underlying read grant; a reviewer
  // without the Member role cannot separately run Read or SubmitJob.
  return S.sources.filter(item=>item.actions.includes(action)&&item.valid_until*1000>Date.now()&&
    (action==='approve_operation'||item.actions.includes('read')));
}
function validDocumentApprovalLookup(lookup,kind=documentReportKind) {
  const receipts=lookup?.expected_document_receipt_sha256;
  const validReceipts=kind===documentComparisonKind?Array.isArray(receipts)&&receipts.length===2&&receipts.every(digest)&&receipts[0]!==receipts[1]:digest(receipts);
  if(!documentReopenKeys(lookup,['tenant','workspace','sources','approval_id','expected_document_receipt_sha256'])||
    !validId(lookup.tenant)||!validId(lookup.workspace)||!digest(lookup.approval_id)||!validReceipts||
    !Array.isArray(lookup.sources)||!lookup.sources.length||lookup.sources.length>16)return false;
  const ids=new Set();
  for(const source of lookup.sources){
    if(!documentReopenKeys(source,['id','version','acl_revision'])||!validId(source.id)||!digest(source.version)||
      !positive(source.acl_revision)||ids.has(source.id))return false;
    ids.add(source.id);
  }
  return true;
}
function documentReportScope(sources,action) {
  const allowed=new Set(documentApprovalSources(action).map(sourceKey));
  return sources.every(source=>allowed.has(sourceKey({source})));
}
function currentDocumentApprovalLookup(lookup,action,kind=documentReportKind) {
  return validDocumentApprovalLookup(lookup,kind)&&S.workspace?.tenant===lookup.tenant&&S.workspace.workspace===lookup.workspace&&
    documentReportScope(lookup.sources,action);
}
function currentDocumentExport(search) {
  return S.documentSearch===search&&S.caps.document_report_exports===true&&search.preview&&search.response?.state==='completed'&&
    documentSearchScopeMatches(search.preview)&&documentReportScope(search.preview.documents.map(doc=>doc.source),'export');
}
function documentOwnerLookup(search) {
  return {...wsBody(),sources:search.preview.documents.map(doc=>doc.source),approval_id:search.reportExport.id,
    expected_document_receipt_sha256:search.response.receipt_sha256};
}
function documentReviewAvailable() {
  return !!S.workspace&&S.caps.document_report_exports===true&&documentApprovalSources('approve_operation').length>0;
}
function liveDocumentApproval(approval) {
  return approvalDecisionLive(approval)&&approval.expires_ms>Date.now();
}
function exactDocumentValue(left,right) {
  if(left===right)return true;
  if(!left||!right||typeof left!=='object'||typeof right!=='object'||Array.isArray(left)!==Array.isArray(right))return false;
  const keys=Object.keys(left);
  return keys.length===Object.keys(right).length&&keys.every(key=>Object.hasOwn(right,key)&&exactDocumentValue(left[key],right[key]));
}
async function documentApprovalBound(approval,lookup,action,kind=documentReportKind) {
  const epoch=S.epoch;
  if(!currentDocumentApprovalLookup(lookup,action,kind)||approval?.id!==lookup.approval_id||!digest(approval.action_sha256)||
    approval.scope?.tenant!==lookup.tenant||approval.scope.workspace!==lookup.workspace||!validId(approval.scope.actor)||
    (action==='export'?approval.scope.actor!==S.actor:approval.scope.actor===S.actor)||approval.policy_revision!==S.workspace.policy_revision||
    !digest(approval.operation?.artifact_sha256)||!positive(approval.expires_ms)||
    approval.decision&&(!validId(approval.decision.approver)||approval.decision.approver===approval.scope.actor||!positive(approval.decision.expires_ms)))return false;
  const ordered=lookup.sources.map(s=>[s.id,s.version,s.acl_revision]);
  const sorted=[...ordered].sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0);
  const [binding,destination]=await Promise.all([
    utf8Digest(JSON.stringify(['approval-sources-v1',sorted])),
    utf8Digest(JSON.stringify([kind,lookup.tenant,lookup.workspace,approval.scope.actor,ordered]))]);
  return S.epoch===epoch&&currentDocumentApprovalLookup(lookup,action,kind)&&approval.source_binding===binding&&approval.operation.destination_sha256===destination;
}
function sameDocumentApproval(prior,current) {
  return prior?.id===current?.id&&prior.action_sha256===current.action_sha256&&
    prior.operation.artifact_sha256===current.operation.artifact_sha256;
}
function validDocumentExportFiles(files,manifest=false,kind=documentReportKind) {
  const expected=kind===documentComparisonKind?documentComparisonFiles:documentReportFiles;
  return Array.isArray(files)&&files.length===2&&files.every((file,index)=>file.filename===expected[index][0]&&
    file.media_type===expected[index][1]&&digest(file.sha256)&&
    (manifest?positive(file.bytes)&&file.bytes<=512*1024:typeof file.content==='string'&&new TextEncoder().encode(file.content).length<=512*1024));
}
function expectedDocumentCsv(evidence) {
  const {plan,result}=evidence,mixed=mixedDocumentPlan(plan),pdfOnly=pdfPlan(plan);
  const text=mixed?result.text:pdfOnly?null:result,pdf=mixed?result.pdf:pdfOnly?result:null;
  const integer=value=>'integer:'+value;
  const rows=[['record_type','source_id','format','source_version','page','line','line_start_byte','quote_start_byte','match_start_byte','matching_lines','occurrences','returned_passages','pages_without_text','exact_quote'],
    ['summary','','','','','','','','',integer(result.matching_lines),integer(result.occurrences),integer((text?.passages.length||0)+(pdf?.passages.length||0)),integer(pdf?.pages_without_text||0),'text:'+plan.query]];
  let ti=0,pi=0;
  for(const doc of plan.documents){
    const isPdf=doc.format==='pdf',index=isPdf?pi++:ti++,report=isPdf?pdf:text,source=report.sources[index];
    const prefix=['text:'+doc.source.id,doc.format,'sha256:'+doc.source.version];
    rows.push(['source',...prefix,'','','','','',integer(source.matching_lines),integer(source.occurrences),integer(source.returned_passages),integer(isPdf?source.pages_without_text:0),'']);
    for(const row of report.passages.filter(passage=>passage.source_index===index)){
      const passage=isPdf?row.passage:row;
      rows.push(['quote',...prefix,isPdf?integer(passage.page):'',integer(passage.line),isPdf?'':integer(passage.line_start_byte),
        integer(passage.quote_start_byte),integer(passage.match_start_byte),'',integer(passage.line_occurrences),'','','text:'+passage.quote]);
    }
  }
  return rows.map(row=>row.map(value=>'"'+String(value).replaceAll('"','""')+'"').join(',')).join('\r\n')+'\r\n';
}
function validDocumentEvidence(e,approval,lookup) {
  const plan=e?.plan,locator=e?.locator;
  if(!e||e.kind!==documentReportKind||e.owner!==approval.scope.actor||!validDocumentReopenLookup(locator)||
    locator.tenant!==lookup.tenant||locator.workspace!==lookup.workspace||locator.policy_revision!==approval.policy_revision||locator.receipt_sha256!==lookup.expected_document_receipt_sha256||
    !exactDocumentValue(locator.documents.map(doc=>doc.source),lookup.sources)||
    !documentReopenKeys(plan,['tenant','workspace','policy_revision','search_id','documents','query','limit'])||
    typeof plan.query!=='string'||!plan.query.trim()||new TextEncoder().encode(plan.query).length>256||/\p{Cc}/u.test(plan.query))return false;
  const {query,...stored}=plan;
  if(!exactDocumentValue({...stored,job_id:locator.job_id,receipt_sha256:locator.receipt_sha256},locator))return false;
  const mixed=mixedDocumentPlan(plan),pdf=pdfPlan(plan);
  if((pdf?e.reader_sha256!==null:!digest(e.reader_sha256))||(!mixed&&!pdf?e.runtime_sha256!==null:!digest(e.runtime_sha256))||
    !(mixed?validMixedDocumentSearchReport(e.result,plan):pdf?validPdfSearchReport(e.result,plan):validTextDocumentSearchReport(e.result,plan)))return false;
  return true;
}
async function verifiedDocumentArtifact(raw,approval,lookup,action) {
  const epoch=S.epoch;
  const fail=()=>{throw new ApiError(503,'service_unavailable');};
  if(!await documentApprovalBound(approval,lookup,action)||typeof raw!=='string'||new TextEncoder().encode(raw).length>512*1024||
    await utf8Digest(raw)!==approval.operation.artifact_sha256)fail();
  let artifact,e;
  try{artifact=JSON.parse(raw);if(artifact.kind!==documentReportKind||!validDocumentExportFiles(artifact.files))fail();e=JSON.parse(artifact.files[1].content);}catch{fail();}
  if(!validDocumentEvidence(e,approval,lookup)||artifact.files[0].content!==expectedDocumentCsv(e))fail();
  for(const file of artifact.files)if(await utf8Digest(file.content)!==file.sha256)fail();
  if(S.epoch!==epoch||!currentDocumentApprovalLookup(lookup,action))throw new Superseded();
  return {...artifact,evidence:e};
}

function comparisonReportRows(entries) {
  const [first,second]=entries,left=documentComparisonSourceMap(first),right=documentComparisonSourceMap(second);
  return first.plan.documents.map(doc=>{
    const key=sourceKey(doc),a=left.get(key),b=right.get(key);
    return {source:doc.source,format:doc.format,bytes:a.bytes,lines:a.lines,
      first_matching_lines:a.matching_lines,first_occurrences:a.occurrences,first_returned_passages:a.returned_passages,
      second_matching_lines:b.matching_lines,second_occurrences:b.occurrences,second_returned_passages:b.returned_passages,
      pdf_pages:doc.format==='pdf'?a.page_count:null,pdf_pages_without_text:doc.format==='pdf'?a.pages_without_text:null};
  });
}
function expectedComparisonCsv(rows) {
  const integer=value=>value===null?'':'integer:'+value;
  const headers=['source_id','format','source_version','acl_revision','bytes','lines','first_matching_lines','first_occurrences','first_returned_passages',
    'second_matching_lines','second_occurrences','second_returned_passages','pdf_pages','pdf_pages_without_text'];
  const values=rows.map(r=>['text:'+r.source.id,r.format,'sha256:'+r.source.version,integer(r.source.acl_revision),integer(r.bytes),integer(r.lines),
    integer(r.first_matching_lines),integer(r.first_occurrences),integer(r.first_returned_passages),
    integer(r.second_matching_lines),integer(r.second_occurrences),integer(r.second_returned_passages),integer(r.pdf_pages),integer(r.pdf_pages_without_text)]);
  return [headers,...values].map(row=>row.map(value=>'"'+String(value).replaceAll('"','""')+'"').join(',')).join('\r\n')+'\r\n';
}
async function verifiedComparisonArtifact(raw,approval,lookup,action) {
  const epoch=S.epoch,kind=documentComparisonKind;
  const fail=()=>{throw new ApiError(503,'service_unavailable');};
  if(!await documentApprovalBound(approval,lookup,action,kind)||typeof raw!=='string'||new TextEncoder().encode(raw).length>512*1024||
    await utf8Digest(raw)!==approval.operation.artifact_sha256)fail();
  let artifact,e;
  try{artifact=JSON.parse(raw);if(artifact.kind!==kind||!validDocumentExportFiles(artifact.files,false,kind))fail();e=JSON.parse(artifact.files[1].content);}catch{fail();}
  if(!documentReopenKeys(e,['kind','owner','searches','rows'])||e.kind!==kind||e.owner!==approval.scope.actor||!Array.isArray(e.searches)||e.searches.length!==2||
    !e.searches.every((search,i)=>validDocumentEvidence(search,approval,{...lookup,expected_document_receipt_sha256:lookup.expected_document_receipt_sha256[i]})))fail();
  const [first,second]=e.searches,entries=e.searches.map(search=>({plan:search.plan,view:{result:search.result}}));
  if(first.locator.job_id===second.locator.job_id||first.locator.search_id===second.locator.search_id||
    !exactDocumentValue(first.plan.documents,second.plan.documents)||!compatibleDocumentComparison(entries))fail();
  const rows=comparisonReportRows(entries);
  if(!exactDocumentValue(rows,e.rows)||artifact.files[0].content!==expectedComparisonCsv(rows))fail();
  for(const file of artifact.files)if(await utf8Digest(file.content)!==file.sha256)fail();
  if(S.epoch!==epoch||!currentDocumentApprovalLookup(lookup,action,kind))throw new Superseded();
  return {...artifact,evidence:e};
}
function comparisonExportCurrent(comparison) {
  if(S.documentComparison!==comparison||S.caps.document_comparison_exports!==true||!comparison.result)return false;
  const [first,second]=comparison.result;
  return comparison.result.every(({plan,view})=>validDocumentSearch(view,plan))&&
    exactDocumentValue(first.plan.documents,second.plan.documents)&&compatibleDocumentComparison(comparison.result)&&
    documentReportScope(first.plan.documents.map(doc=>doc.source),'export');
}
function comparisonOwnerLookup(comparison,id=comparison.reportExport.id) {
  return {...wsBody(),sources:comparison.result[0].plan.documents.map(doc=>doc.source),approval_id:id,
    expected_document_receipt_sha256:comparison.result.map(entry=>entry.view.receipt_sha256)};
}
async function requestComparisonExport(comparison) {
  if(!comparisonExportCurrent(comparison)||scopeLocked()||open('document-search-status'))return;
  const state=comparison.reportExport,locators=comparison.result.map(entry=>documentReopenLookup(entry.plan,entry.view)),kind=documentComparisonKind;
  await task('document-export-request',async()=>{
    const ttl=Number(state.ttl);if(!Number.isInteger(ttl)||ttl<1||ttl>86400)throw new ApiError(400,'invalid_request');
    const signature=JSON.stringify([locators,ttl]);if(state.key?.signature!==signature)state.key={signature,value:hexId()};
    state.approval=null;state.files=null;state.released=null;
    const response=await api('/v1/approvals/request-document-comparison',{locators,approval_key:state.key.value,ttl_seconds:ttl});
    if(!comparisonExportCurrent(comparison)||comparison.reportExport!==state)throw new ApiError(409,'job_conflict');
    const lookup=comparisonOwnerLookup(comparison,response.approval?.id);
    if(!exactDocumentValue(response.document_receipt_sha256,lookup.expected_document_receipt_sha256)||
      !await documentApprovalBound(response.approval,lookup,'export',kind)||!validDocumentExportFiles(response.files,true,kind))
      throw new ApiError(503,'service_unavailable');
    state.approval=response.approval;state.id=response.approval.id;state.files=response.files;
    setNotice(t('The exact comparison is awaiting independent approval.','ההשוואה המדויקת ממתינה לאישור בלתי תלוי.'));
  });
}
async function recheckComparisonExport(comparison,explicit=false) {
  const state=comparison.reportExport,prior=state.approval,released=state.released,files=state.files;
  state.released=null;state.approval=null;state.files=null;
  if(!state.id||!prior&&!explicit)return;
  if(!comparisonExportCurrent(comparison))throw new ApiError(409,'policy_stale');
  if(!digest(state.id))throw new ApiError(400,'invalid_request');
  const lookup=comparisonOwnerLookup(comparison),checked=await api('/v1/approvals/status-document-comparison',lookup);
  if(!comparisonExportCurrent(comparison)||comparison.reportExport!==state||
    !await documentApprovalBound(checked,lookup,'export',documentComparisonKind))throw new ApiError(409,'job_conflict');
  if(prior&&sameDocumentApproval(prior,checked)){
    state.files=files;
    if(released&&liveDocumentApproval(checked)&&approvalConsumptionMatches(checked.consumption,checked)&&
      checked.consumption.receipt_sha256===released.consumption.receipt_sha256)state.released=released;
  }
  state.approval=checked;
}
async function releaseComparisonExport(comparison,recover=false) {
  if(!comparisonExportCurrent(comparison)||scopeLocked())return;
  const state=comparison.reportExport,approval=state.approval,lookup=comparisonOwnerLookup(comparison),kind=documentComparisonKind;
  if(!liveDocumentApproval(approval)||!!approval.consumption!==recover)return;
  if(!recover&&!confirm(t('Release these independently approved comparison files once?','לשחרר פעם אחת את קובצי ההשוואה שאושרו באופן בלתי תלוי?')))return;
  await task(recover?'document-export-recover':'document-export-release',async()=>{
    state.released=null;
    const result=recover?await api('/v1/approvals/recover-document-comparison',{lookup,expected_consumption_receipt_sha256:approval.consumption.receipt_sha256}):
      await api('/v1/approvals/release-document-comparison',lookup);
    if(!comparisonExportCurrent(comparison)||comparison.reportExport!==state||!approvalConsumptionMatches(result.consumption,approval)||
      recover&&result.consumption.receipt_sha256!==approval.consumption.receipt_sha256)throw new ApiError(409,'job_conflict');
    const artifact=await verifiedComparisonArtifact(result.artifact_json,approval,lookup,'export');
    if(!comparison.result.every((entry,i)=>exactDocumentValue(artifact.evidence.searches[i].plan,entry.plan)&&
      exactDocumentValue(artifact.evidence.searches[i].result,entry.view.result))||
      state.files&&state.files.some((file,i)=>file.sha256!==artifact.files[i].sha256||file.bytes!==new TextEncoder().encode(artifact.files[i].content).length))
      throw new ApiError(503,'service_unavailable');
    const checked=await api('/v1/approvals/status-document-comparison',lookup);
    if(!comparisonExportCurrent(comparison)||comparison.reportExport!==state||!await documentApprovalBound(checked,lookup,'export',kind)||
      !sameDocumentApproval(approval,checked)||!liveDocumentApproval(checked)||!approvalConsumptionMatches(checked.consumption,checked)||
      checked.consumption.receipt_sha256!==result.consumption.receipt_sha256)throw new ApiError(409,'job_conflict');
    state.approval=checked;state.released={artifact,consumption:result.consumption};
  });
}
async function downloadComparisonExport(comparison,index) {
  const state=comparison.reportExport,prior=state.released;
  if(!comparisonExportCurrent(comparison)||!prior||!liveDocumentApproval(state.approval)||!state.approval.consumption||scopeLocked())return;
  await task('document-export-download',async()=>{
    await recheckComparisonExport(comparison);
    if(!comparisonExportCurrent(comparison)||comparison.reportExport!==state||state.released!==prior)throw new ApiError(409,'job_conflict');
    const file=prior.artifact.files[index],url=URL.createObjectURL(new Blob([file.content],{type:file.media_type})),anchor=el('a',{href:url,download:file.filename});
    document.body.append(anchor);anchor.click();anchor.remove();setTimeout(()=>URL.revokeObjectURL(url),500);
  });
}
function comparisonExportPanel(comparison) {
  if(!comparisonExportCurrent(comparison))return null;
  const state=comparison.reportExport,a=state.approval,locked=scopeLocked()||open('document-search-status'),live=liveDocumentApproval(a);
  const code=a?JSON.stringify({kind:documentComparisonKind,lookup:comparisonOwnerLookup(comparison),action_sha256:a.action_sha256,artifact_sha256:a.operation.artifact_sha256}):'';
  return el('section',{class:'stack'},el('h3',{},t('Release exact comparison evidence','שחרור ראיות השוואה מדויקות')),
    field('comparison-export-ttl',t('Approval validity (seconds)','תוקף האישור (שניות)'),state.ttl,value=>{state.ttl=value;},{type:'number',min:1,max:86400,disabled:locked}),
    button(t('Request comparison approval','בקשת אישור להשוואה'),()=>void requestComparisonExport(comparison),'primary',locked,'comparison-export-request'),
    field('comparison-export-id',t('Comparison approval ID','מזהה אישור השוואה'),state.id,value=>{state.id=value;state.approval=null;state.files=null;state.released=null;render();},{dir:'ltr',disabled:locked}),
    button(t('Check comparison approval status','בדיקת מצב אישור השוואה'),()=>void task('document-export-status',()=>recheckComparisonExport(comparison,true)),'small',locked,'comparison-export-check'),
    a&&el('div',{class:'stack'},kv([[t('Request ID','מזהה בקשה'),bdi(a.id,true)],
      [t('State','מצב'),a.consumption?t('Released','שוחרר'):a.decision?t('Approved','אושר'):t('Pending review','ממתין לאישור')],
      [t('Expires','תוקף עד'),moment(a.expires_ms)],[t('Artifact SHA-256','טביעת תוצר'),bdi(a.operation.artifact_sha256,true)]]),
      state.files&&state.files.map(file=>kv([[t('File','קובץ'),bdi(file.filename)],[t('File SHA-256','טביעת קובץ'),bdi(file.sha256,true)]])),
      field('comparison-export-review-code',t('Approval review code','קוד ביקורת אישור'),code,()=>{}, {multiline:true,rows:2,dir:'ltr',readonly:true,spellcheck:'false'}),
      button(t('Copy approval review code','העתקת קוד ביקורת אישור'),()=>copy(code),'small',locked,'comparison-export-copy-code'),
      (a.expires_ms<=Date.now()||a.decision&&!live)&&muted(t('The approval expired. Request a new approval.','תוקף האישור פג. בקשו אישור חדש.')),
      live&&!a.consumption&&button(t('Release approved comparison files','שחרור קובצי השוואה מאושרים'),()=>void releaseComparisonExport(comparison),'primary',locked,'comparison-export-release'),
      live&&a.consumption&&!state.released&&button(t('Recover released comparison files','שחזור קובצי השוואה ששוחררו'),()=>void releaseComparisonExport(comparison,true),'primary',locked,'comparison-export-recover')),
    live&&state.released&&el('section',{class:'stack',id:'comparison-export-released'},pill(t('Comparison files released','קובצי ההשוואה שוחררו')),
      kv([[t('Consumption receipt','קבלת שחרור'),bdi(state.released.consumption.receipt_sha256,true)]]),
      button(t('Download editable CSV','הורדת CSV עריך'),()=>void downloadComparisonExport(comparison,0),'primary',locked,'comparison-export-download-csv'),
      button(t('Download exact JSON evidence','הורדת ראיות JSON מדויקות'),()=>void downloadComparisonExport(comparison,1),'small',locked,'comparison-export-download-json')));
}

async function requestDocumentExport(search) {
  if(!currentDocumentExport(search)||scopeLocked()||open('document-search-status'))return;
  const state=search.reportExport,locator=documentReopenLookup(search.preview,search.response);
  await task('document-export-request',async()=>{
    const ttl=Number(state.ttl);if(!Number.isInteger(ttl)||ttl<1||ttl>86400)throw new ApiError(400,'invalid_request');
    const signature=JSON.stringify([locator,ttl]);if(state.key?.signature!==signature)state.key={signature,value:hexId()};
    state.approval=null;state.files=null;state.released=null;
    const response=await api('/v1/approvals/request-document',{locator,approval_key:state.key.value,ttl_seconds:ttl});
    const lookup={...wsBody(),sources:locator.documents.map(doc=>doc.source),approval_id:response.approval?.id,expected_document_receipt_sha256:locator.receipt_sha256};
    if(!currentDocumentExport(search)||search.reportExport!==state||response.document_receipt_sha256!==locator.receipt_sha256||
      !await documentApprovalBound(response.approval,lookup,'export')||!validDocumentExportFiles(response.files,true))throw new ApiError(503,'service_unavailable');
    state.approval=response.approval;state.id=response.approval.id;state.files=response.files;
    setNotice(t('The exact document report is awaiting independent approval.','דוח המסמכים המדויק ממתין לאישור בלתי תלוי.'));
  });
}
async function recheckDocumentExport(search,explicit=false) {
  const state=search.reportExport,prior=state.approval,released=state.released,files=state.files;
  state.released=null;state.approval=null;state.files=null;
  if(!state.id||!prior&&!explicit)return;
  if(!currentDocumentExport(search))throw new ApiError(409,'policy_stale');
  if(!digest(state.id))throw new ApiError(400,'invalid_request');
  const lookup=documentOwnerLookup(search),checked=await api('/v1/approvals/status-document',lookup);
  if(!currentDocumentExport(search)||search.reportExport!==state||!await documentApprovalBound(checked,lookup,'export'))throw new ApiError(409,'job_conflict');
  if(prior&&sameDocumentApproval(prior,checked)){
    state.files=files;
    if(released&&liveDocumentApproval(checked)&&approvalConsumptionMatches(checked.consumption,checked)&&
      checked.consumption.receipt_sha256===released.consumption.receipt_sha256)state.released=released;
  }
  state.approval=checked;
}
async function releaseDocumentExport(search,recover=false) {
  if(!currentDocumentExport(search)||scopeLocked()||open('document-search-status'))return;
  const state=search.reportExport,approval=state.approval,lookup=documentOwnerLookup(search);
  if(!liveDocumentApproval(approval)||!!approval.consumption!==recover)return;
  if(!recover&&!confirm(t('Release these independently approved document files once?','לשחרר פעם אחת את קובצי המסמכים שאושרו באופן בלתי תלוי?')))return;
  await task(recover?'document-export-recover':'document-export-release',async()=>{
    state.released=null;
    const result=recover?await api('/v1/approvals/recover-document',{lookup,expected_consumption_receipt_sha256:approval.consumption.receipt_sha256}):
      await api('/v1/approvals/release-document',lookup);
    if(!currentDocumentExport(search)||search.reportExport!==state||!approvalConsumptionMatches(result.consumption,approval)||
      recover&&result.consumption.receipt_sha256!==approval.consumption.receipt_sha256)throw new ApiError(409,'job_conflict');
    const artifact=await verifiedDocumentArtifact(result.artifact_json,approval,lookup,'export');
    if(!exactDocumentValue(artifact.evidence.plan,search.preview)||!exactDocumentValue(artifact.evidence.result,search.response.result)||
      state.files&&state.files.some((file,index)=>file.sha256!==artifact.files[index].sha256||file.bytes!==new TextEncoder().encode(artifact.files[index].content).length))throw new ApiError(503,'service_unavailable');
    const checked=await api('/v1/approvals/status-document',lookup);
    if(!currentDocumentExport(search)||search.reportExport!==state||!await documentApprovalBound(checked,lookup,'export')||
      !sameDocumentApproval(approval,checked)||!liveDocumentApproval(checked)||!approvalConsumptionMatches(checked.consumption,checked)||
      checked.consumption.receipt_sha256!==result.consumption.receipt_sha256)throw new ApiError(409,'job_conflict');
    state.approval=checked;state.released={artifact,consumption:result.consumption};
  });
}
async function downloadDocumentExport(search,index) {
  const state=search.reportExport,prior=state.released;
  if(!currentDocumentExport(search)||!prior||!liveDocumentApproval(state.approval)||!state.approval.consumption||scopeLocked())return;
  await task('document-export-download',async()=>{
    await recheckDocumentExport(search);
    if(!currentDocumentExport(search)||search.reportExport!==state||state.released!==prior)throw new ApiError(409,'job_conflict');
    const file=prior.artifact.files[index],url=URL.createObjectURL(new Blob([file.content],{type:file.media_type})),anchor=el('a',{href:url,download:file.filename});
    document.body.append(anchor);anchor.click();anchor.remove();setTimeout(()=>URL.revokeObjectURL(url),500);
  });
}
function documentReportExportPanel(search) {
  if(!currentDocumentExport(search))return null;
  const state=search.reportExport,a=state.approval,locked=scopeLocked()||open('document-search-status'),live=liveDocumentApproval(a);
  const code=a?JSON.stringify({lookup:documentOwnerLookup(search),action_sha256:a.action_sha256,artifact_sha256:a.operation.artifact_sha256}):'';
  return card(t('Release verified document evidence','שחרור ראיות מסמכים מאומתות'),
    muted(t('Request independent approval of the exact result as editable CSV and JSON evidence. Both files include the complete selected scope; only the authorized owner can release them.','בקשו אישור בלתי תלוי לתוצאה המדויקת כ־CSV עריך וראיות JSON. שני הקבצים כוללים את כלל המקורות שנבחרו; רק הבעלים המורשים יכולים לשחרר אותם.')),
    field('document-export-ttl',t('Approval validity (seconds)','תוקף האישור (שניות)'),state.ttl,value=>{state.ttl=value;},{type:'number',min:1,max:86400,disabled:locked}),
    button(t('Request document report approval','בקשת אישור לדוח מסמכים'),()=>void requestDocumentExport(search),'primary',locked,'document-export-request'),
    field('document-export-id',t('Document report approval ID','מזהה אישור דוח מסמכים'),state.id,value=>{state.id=value;state.approval=null;state.files=null;state.released=null;render();},{dir:'ltr',disabled:locked}),
    button(t('Check document approval status','בדיקת מצב אישור מסמכים'),()=>void task('document-export-status',()=>recheckDocumentExport(search,true)),'small',locked,'document-export-check'),
    a&&el('div',{class:'stack',id:'document-export-approval'},kv([[t('Request ID','מזהה בקשה'),bdi(a.id,true)],
      [t('State','מצב'),a.consumption?t('Released','שוחרר'):a.decision?t('Approved','אושר'):t('Pending review','ממתין לאישור')],
      [t('Expires','תוקף עד'),moment(a.expires_ms)],[t('Artifact SHA-256','טביעת תוצר'),bdi(a.operation.artifact_sha256,true)]]),
      state.files&&state.files.map(file=>kv([[t('File','קובץ'),bdi(file.filename)],[t('File SHA-256','טביעת קובץ'),bdi(file.sha256,true)]])),
      field('document-export-review-code',t('Approval review code','קוד ביקורת אישור'),code,()=>{}, {multiline:true,rows:2,dir:'ltr',readonly:true,spellcheck:'false'}),
      button(t('Copy approval review code','העתקת קוד ביקורת אישור'),()=>copy(code),'small',locked,'document-export-copy-code'),
      button(t('Copy report reopen code','העתקת קוד פתיחת דוח מחדש'),()=>copyDocumentReportReopenCode(search),'small',locked,'document-export-copy-reopen'),
      (a.expires_ms<=Date.now()||a.decision&&!live)&&muted(t('The approval expired. Request a new approval.','תוקף האישור פג. בקשו אישור חדש.')),
      live&&!a.consumption&&button(t('Release approved document files','שחרור קובצי מסמכים מאושרים'),()=>void releaseDocumentExport(search),'primary',locked,'document-export-release'),
      live&&a.consumption&&!state.released&&button(t('Recover released document files','שחזור קובצי מסמכים ששוחררו'),()=>void releaseDocumentExport(search,true),'primary',locked,'document-export-recover')),
    live&&state.released&&el('section',{class:'stack',id:'document-export-released'},pill(t('Document files released','קובצי המסמכים שוחררו')),
      kv([[t('Consumption receipt','קבלת שחרור'),bdi(state.released.consumption.receipt_sha256,true)]]),
      button(t('Download editable CSV','הורדת CSV עריך'),()=>void downloadDocumentExport(search,0),'primary',locked,'document-export-download-csv'),
      button(t('Download exact JSON evidence','הורדת ראיות JSON מדויקות'),()=>void downloadDocumentExport(search,1),'small',locked,'document-export-download-json')));
}

async function openDocumentReview() {
  if(!documentReviewAvailable()||scopeLocked())return;
  const state=S.documentReview,code=state.code;
  state.verified=null;state.lookup=null;
  await task('document-review',async()=>{
    let expected;
    if(new TextEncoder().encode(code).length>documentReopenCodeLimit)throw new ApiError(400,'invalid_request');
    try{expected=JSON.parse(code);}catch{throw new ApiError(400,'invalid_request');}
    const paired=documentReopenKeys(expected,['kind','lookup','action_sha256','artifact_sha256'])&&
      expected.kind===documentComparisonKind&&S.caps.document_comparison_exports===true;
    const kind=paired?documentComparisonKind:documentReportKind;
    if(!paired&&!documentReopenKeys(expected,['lookup','action_sha256','artifact_sha256'])||!digest(expected.action_sha256)||
      !digest(expected.artifact_sha256)||!validDocumentApprovalLookup(expected.lookup,kind))throw new ApiError(400,'invalid_request');
    const lookup=expected.lookup;
    if(S.workspace?.tenant!==lookup.tenant||S.workspace.workspace!==lookup.workspace)throw new ApiError(400,'document_reopen_scope');
    const cursors=new Set();
    while(!currentDocumentApprovalLookup(lookup,'approve_operation',kind)&&S.sourceNext){
      if(cursors.has(S.sourceNext))throw new ApiError(503,'service_unavailable');
      cursors.add(S.sourceNext);await sourcePage(true);
      if(S.documentReview!==state||S.resuming)throw new Superseded();
    }
    if(!currentDocumentApprovalLookup(lookup,'approve_operation',kind))throw new ApiError(403,'authorization_denied');
    const value=await api(paired?'/v1/approvals/review-document-comparison':'/v1/approvals/review-document',lookup);
    if(S.documentReview!==state||!await documentApprovalBound(value.approval,lookup,'approve_operation',kind)||
      value.approval.action_sha256!==expected.action_sha256||value.approval.operation.artifact_sha256!==expected.artifact_sha256||
      value.approval.expires_ms<=Date.now()||value.approval.decision&&!liveDocumentApproval(value.approval))throw new ApiError(409,'job_conflict');
    const verify=paired?verifiedComparisonArtifact:verifiedDocumentArtifact;
    const artifact=await verify(value.artifact_json,value.approval,lookup,'approve_operation');
    if(S.documentReview!==state||S.resuming)throw new Superseded();
    state.kind=kind;state.lookup=lookup;state.verified={approval:value.approval,artifact};scheduleExpiry();
  });
}
async function approveDocumentReview() {
  const state=S.documentReview,lookup=state.lookup,prior=state.verified,kind=state.kind||documentReportKind;
  const paired=kind===documentComparisonKind;
  if(scopeLocked()||!lookup||!prior||prior.approval.decision||prior.approval.expires_ms<=Date.now()||!currentDocumentApprovalLookup(lookup,'approve_operation',kind))return;
  if(!confirm(t('Approve release of these exact document files from every selected source?','לאשר שחרור של קובצי המסמכים המדויקים מכל המקורות שנבחרו?')))return;
  await task('document-approve',async()=>{
    state.verified=null;
    const approved=await api(paired?'/v1/approvals/approve-document-comparison':'/v1/approvals/approve-document',{lookup,action_sha256:prior.approval.action_sha256});
    if(S.documentReview!==state||S.resuming||!await documentApprovalBound(approved,lookup,'approve_operation',kind)||
      !sameDocumentApproval(prior.approval,approved)||approved.decision?.approver!==S.actor||!liveDocumentApproval(approved))throw new ApiError(409,'job_conflict');
    state.verified={approval:approved,artifact:prior.artifact};
    setNotice(paired?t('The comparison release has been independently approved.','שחרור ההשוואה אושר באופן בלתי תלוי.'):t('The document report release has been independently approved.','שחרור דוח המסמכים אושר באופן בלתי תלוי.'));
  });
}
function documentReviewPanel() {
  if(!documentReviewAvailable())return null;
  const state=S.documentReview,kind=state.kind||documentReportKind,locked=scopeLocked(),verified=state.lookup&&currentDocumentApprovalLookup(state.lookup,'approve_operation',kind)?state.verified:null;
  return card(t('Review exact document evidence','ביקורת ראיות מסמכים מדויקות'),
    muted(t('Paste the approval review code from the owner. Verify both files and the complete ordered source scope before approving.','הדביקו את קוד ביקורת האישור מהבעלים. בדקו את שני הקבצים ואת כלל המקורות לפי סדרם לפני מתן אישור.')),
    field('document-review-code',t('Approval review code','קוד ביקורת אישור'),state.code,value=>{state.code=value;state.lookup=null;state.verified=null;render();},
      {multiline:true,rows:3,dir:'ltr',maxlength:documentReopenCodeLimit,autocomplete:'off',spellcheck:'false',disabled:locked}),
    button(t('Open exact document approval','פתיחת אישור מסמכים מדויק'),()=>void openDocumentReview(),'small',locked,'document-review-open'),
    verified&&el('section',{class:'stack',id:'document-review-result'},
      kv([[t('Request ID','מזהה בקשה'),bdi(verified.approval.id,true)],[t('Artifact SHA-256','טביעת תוצר'),bdi(verified.approval.operation.artifact_sha256,true)],
        [kind===documentComparisonKind?t('Original search receipts','אסמכתאות החיפושים המקוריים'):t('Original search receipt','אסמכתת חיפוש מקורית'),
          kind===documentComparisonKind?el('ul',{},verified.artifact.evidence.searches.map(search=>el('li',{},bdi(search.locator.receipt_sha256,true)))):bdi(verified.artifact.evidence.locator.receipt_sha256,true)]]),
      muted(t('The CSV uses text prefixes for source strings and integers to preserve the exact values in spreadsheets. The JSON evidence contains the unmodified result.','ה־CSV משתמש בקידומות טקסט למזהים ולמספרים שלמים כדי לשמור על הערכים המדויקים בגיליונות. ראיות JSON כוללות את התוצאה ללא שינוי.')),
      ...verified.artifact.files.map(file=>detailBox(file.filename,kv([[t('File SHA-256','טביעת קובץ'),bdi(file.sha256,true)]]),el('pre',{dir:'auto'},file.content))),
      verified.approval.decision?pill(t('Approved','אושר')):button(t('Approve these exact document files','אישור קובצי המסמכים המדויקים'),()=>void approveDocumentReview(),'primary',locked,'document-review-approve')));
}
async function runDocumentSearch() {
  const search=S.documentSearch,preview=search.preview;
  if(!preview||scopeLocked()||open('document-search-status')||!documentSearchScopeMatches(preview)||['completed','cancelled'].includes(search.response?.state))return;
  search.attempted=true;search.response=null;S.notice=null;
  await task('document-search-run',async()=>{
    const scopeSignal=S.controller.signal,controller=search.controller=new AbortController();
    const abort=()=>controller.abort();scopeSignal.addEventListener('abort',abort,{once:true});
    try {
      const view=await api(documentSearchRoute(preview,'run'),preview,controller.signal);
      if(S.documentSearch!==search||search.preview!==preview)throw new Superseded();
      if(search.response?.state==='cancelled')return;
      if(!validDocumentSearch(view,preview))throw new ApiError(503,'service_unavailable');
      search.response=view;
    }catch(error){if(search.response?.state!=='cancelled')throw error;}
    finally{scopeSignal.removeEventListener('abort',abort);search.controller=null;}
  });
}
async function checkDocumentSearch() {
  const search=S.documentSearch,preview=search.preview;
  if(!preview||open('document-search-run')||open('document-search-cancel')||open('document-search-status')||!documentSearchScopeMatches(preview))return;
  const prior=search.response,exportState=search.reportExport;
  search.attempted=true;search.response=null;S.notice=null;
  await task('document-search-status',async()=>{
    const view=await api(documentSearchRoute(preview,'status'),preview);
    if(S.documentSearch!==search||search.preview!==preview)throw new Superseded();
    if(!validDocumentSearch(view,preview))throw new ApiError(503,'service_unavailable');
    search.response=view;
    if(prior?.state==='completed'&&prior.receipt_sha256===view.receipt_sha256&&JSON.stringify(prior.result)===JSON.stringify(view.result)&&search.reportExport===exportState)await recheckDocumentExport(search);
    else search.reportExport=defaultFinanceExport();
  });
}
async function cancelDocumentSearch() {
  const search=S.documentSearch,preview=search.preview;
  if(!preview||open('document-search-status')||!search.attempted||['completed','cancelled'].includes(search.response?.state)||!documentSearchScopeMatches(preview))return;
  await task('document-search-cancel',async()=>{
    const view=await api(documentSearchRoute(preview,'cancel'),preview);
    if(S.documentSearch!==search||search.preview!==preview)throw new Superseded();
    if(view.state!=='cancelled'||!validDocumentSearch(view,preview))throw new ApiError(503,'service_unavailable');
    search.response=view;S.notice=null;search.controller?.abort();
  });
}
function textPassageCard(passage,source,id) {
  return el('article',{class:'card document-passage',id},
    el('h4',{},bdi(source.id),' · ',t('Line','שורה'),' ',bdi(passage.line,true)),
    el('blockquote',{class:'document-passage-quote',dir:'auto'},passage.quote),
    kv([[t('Occurrences on this line','מופעים בשורה זו'),bdi(passage.line_occurrences,true)],
      [t('Byte offset of passage','מיקום הקטע בבייטים'),bdi(passage.quote_start_byte,true)],
      [t('Byte offset of first match','מיקום ההתאמה הראשונה בבייטים'),bdi(passage.match_start_byte,true)]]));
}
function pdfPassageCard(witness,source,id) {
  const p=witness.passage,page=source.pages[p.page-1];
  return el('article',{class:'card document-passage',id},el('h4',{},bdi(source.document.source.id),' · ',t('Page','עמוד'),
    ' ',bdi(p.page,true),' · ',t('Extracted line','שורת טקסט שחולצה'),' ',bdi(p.line,true)),
    el('blockquote',{class:'document-passage-quote',dir:'auto'},p.quote),kv([
      [t('Occurrences on extracted line','מופעים בשורת הטקסט'),bdi(p.line_occurrences,true)],
      [t('Byte position in extracted line','מיקום בבייטים בשורת הטקסט'),bdi(p.quote_start_byte,true)],
      [t('Page text SHA-256','טביעת טקסט העמוד'),bdi(page.text_sha256,true)]]));
}
function textSourceCoverage(coverage) {
  return el('section',{class:'stack'},el('h4',{},bdi(coverage.document.source.id)),
    kv([[t('Format','סוג מסמך'),documentFormatLabel(coverage.document.format)],
      [t('Source version','גרסת מקור'),bdi(coverage.document.source.version,true)],
      [t('ACL revision','גרסת הרשאות'),bdi(coverage.document.source.acl_revision,true)],
      [t('Bytes scanned','בייטים שנסרקו'),byteEvidence(coverage.bytes)],
      [t('Physical lines scanned','שורות שנסרקו'),bdi(coverage.lines,true)],
      [t('Matching lines','שורות תואמות'),bdi(coverage.matching_lines,true)],
      [t('Literal occurrences','מופעים מדויקים'),bdi(coverage.occurrences,true)]]));
}
function pdfSourceCoverage(source) {
  const headers=[t('Page','עמוד'),t('Extracted text','טקסט שחולץ'),t('Matching lines','שורות תואמות')];
  const rows=source.pages.map(page=>el('tr',{},el('th',{scope:'row'},bdi(page.page,true)),
    el('td',{},page.has_text?t('Available','זמין'):t('Unavailable','לא זמין')),
    el('td',{},bdi(page.matching_lines,true))));
  const table=el('table',{},el('thead',{},el('tr',{},...headers.map(label=>el('th',{scope:'col'},label)))),el('tbody',{},rows));
  return el('section',{class:'stack'},el('h4',{},bdi(source.document.source.id)),
    kv([[t('Format','סוג מסמך'),documentFormatLabel(source.document.format)],
      [t('Source version','גרסת מקור'),bdi(source.document.source.version,true)],
      [t('ACL revision','גרסת הרשאות'),bdi(source.document.source.acl_revision,true)],
      [t('PDF bytes','בייטים של PDF'),byteEvidence(source.bytes)],
      [t('Pages processed','עמודים שנבדקו'),bdi(source.page_count,true)],
      [t('Pages without extracted text','עמודים ללא טקסט שחולץ'),bdi(source.pages_without_text,true)],
      [t('Extracted lines searched','שורות טקסט שחולצו ונסרקו'),bdi(source.lines,true)],
      [t('Matching lines','שורות תואמות'),bdi(source.matching_lines,true)],
      [t('Literal occurrences','מופעים מדויקים'),bdi(source.occurrences,true)]]),
    detailBox(t('Page-by-page coverage','כיסוי לפי עמוד'),el('div',{class:'table-scroll'},table)));
}
function documentSearchResult(view) {
  if(view.state!=='completed'){
    const states={not_started:t('Search has not started','החיפוש טרם החל'),incomplete:t('Search is incomplete','החיפוש טרם הושלם')};
    return el('section',{class:'stack',id:'document-search-status'},el('p',{role:'status'},states[view.state]||labelText(jobStates,view.state)),
      kv([[t('Job ID','מזהה משימה'),bdi(view.job_id,true)]]));
  }
  const result=view.result;
  return el('section',{class:'stack',id:'document-search-result'},el('h3',{},t('Verified passages','קטעים מאומתים')),
    kv([[t('Literal phrase','ביטוי מדויק'),bdi(result.query)],[t('Documents fully scanned','מסמכים שנסרקו במלואם'),bdi(result.sources.length,true)],
      [t('Physical lines scanned','שורות שנסרקו'),bdi(result.total_lines,true)],[t('Matching lines','שורות תואמות'),bdi(result.matching_lines,true)],
      [t('Literal occurrences','מופעים מדויקים'),bdi(result.occurrences,true)]]),
    result.truncated&&muted(t('Showing '+result.passages.length+' of '+result.matching_lines+' matching lines. The counts cover every selected document.',
      'מוצגות '+result.passages.length+' מתוך '+result.matching_lines+' שורות תואמות. הספירות מכסות את כל המסמכים שנבחרו.')),
    result.matching_lines===0&&muted(t('No exact matches in the complete selected scope.','לא נמצאו התאמות מדויקות בכל המקורות שנבחרו.')),
    result.passages.map((passage,index)=>textPassageCard(passage,result.sources[passage.source_index].document.source,'document-passage-'+index)),
    detailBox(t('Complete source coverage and receipt','כיסוי המקורות המלא וקבלה'),
      kv([[t('Job ID','מזהה משימה'),bdi(view.job_id,true)],[t('Receipt SHA-256','טביעת קבלה'),bdi(view.receipt_sha256,true)]]),
      ...result.sources.map(textSourceCoverage)));
}
function pdfSearchResult(view){
  if(view.state!=='completed')return documentSearchResult(view);
  const r=view.result;
  return el('section',{class:'stack',id:'pdf-search-result'},el('h3',{},t('Verified PDF text-layer passages','קטעי שכבת טקסט PDF מאומתים')),
    kv([[t('Exact phrase','ביטוי מדויק'),bdi(r.query)],[t('Pages processed','עמודים שנבדקו'),bdi(r.total_pages,true)],
      [t('Pages with extracted text','עמודים עם טקסט שחולץ'),bdi(r.text_pages,true)],
      [t('Pages without extracted text','עמודים ללא טקסט שחולץ'),bdi(r.pages_without_text,true)],
      [t('Extracted lines searched','שורות טקסט שחולצו ונסרקו'),bdi(r.total_lines,true)],
      [t('Matching extracted lines','שורות טקסט תואמות'),bdi(r.matching_lines,true)],[t('Literal occurrences','מופעים מדויקים'),bdi(r.occurrences,true)]]),
    muted(t('Search covers the extracted text layer of every processed PDF page. Image-only content is unavailable in this search.','החיפוש מכסה את שכבת הטקסט שחולצה מכל עמודי ה־PDF שנבדקו. תוכן תמונה בלבד אינו זמין בחיפוש זה.')),
    r.pages_without_text>0&&el('p',{role:'status'},t('Some pages have no extracted text. Exact wording on those pages could not be checked.','בחלק מהעמודים לא חולץ טקסט. לא ניתן לבדוק את הניסוח המדויק בעמודים אלה.')),
    r.truncated&&muted(t('Showing '+r.passages.length+' of '+r.matching_lines+' matching extracted lines.','מוצגות '+r.passages.length+' מתוך '+r.matching_lines+' שורות טקסט תואמות.')),
    !r.matching_lines&&muted(t('No exact matches in the extracted text layers.','לא נמצאו התאמות מדויקות בשכבות הטקסט שחולצו.')),
    r.passages.map((w,index)=>pdfPassageCard(w,r.sources[w.source_index],'pdf-passage-'+index)),
    detailBox(t('Complete PDF page coverage and receipt','כיסוי עמודי PDF מלא וקבלה'),kv([[t('Job ID','מזהה משימה'),bdi(view.job_id,true)],[t('Receipt SHA-256','טביעת קבלה'),bdi(view.receipt_sha256,true)]]),
      ...r.sources.map(pdfSourceCoverage)));
}
function mixedDocumentSearchResult(view,plan) {
  if(view.state!=='completed')return documentSearchResult(view);
  const r=view.result,passages=[],coverage=[];
  let text=0,pdf=0;
  for(const document of plan.documents){
    if(document.format==='pdf'){
      const source=r.pdf.sources[pdf];
      for(const witness of r.pdf.passages.filter(p=>p.source_index===pdf))passages.push(pdfPassageCard(witness,source,'mixed-passage-'+passages.length));
      coverage.push(pdfSourceCoverage(source));pdf++;
    }else{
      const source=r.text.sources[text];
      for(const witness of r.text.passages.filter(p=>p.source_index===text))passages.push(textPassageCard(witness,source.document.source,'mixed-passage-'+passages.length));
      coverage.push(textSourceCoverage(source));text++;
    }
  }
  return el('section',{class:'stack',id:'mixed-document-search-result'},el('h3',{},t('Verified mixed document passages','קטעים מאומתים ממסמכים משולבים')),
    kv([[t('Exact phrase','ביטוי מדויק'),bdi(r.query)],[t('Documents processed','מסמכים שנבדקו'),bdi(plan.documents.length,true)],
      [t('Text and Markdown physical lines','שורות פיזיות בטקסט וב־Markdown'),bdi(r.text.total_lines,true)],
      [t('PDF pages processed','עמודי PDF שנבדקו'),bdi(r.pdf.total_pages,true)],
      [t('PDF extracted lines','שורות שחולצו מ־PDF'),bdi(r.pdf.total_lines,true)],
      [t('PDF pages without extracted text','עמודי PDF ללא טקסט שחולץ'),bdi(r.pdf.pages_without_text,true)],
      [t('Matching lines across searched text','שורות תואמות בטקסט שנבדק'),bdi(r.matching_lines,true)],
      [t('Literal occurrences','מופעים מדויקים'),bdi(r.occurrences,true)]]),
    muted(t('Text and Markdown use original physical lines. PDFs use extracted text-layer lines; image-only wording is outside this search.',
      'טקסט ו־Markdown משתמשים בשורות הפיזיות המקוריות. מסמכי PDF משתמשים בשורות שכבת הטקסט שחולצו; ניסוח המופיע בתמונה בלבד מחוץ להיקף החיפוש.')),
    r.pdf.pages_without_text>0&&el('p',{role:'status'},t('Some PDF pages have no extracted text. Their exact wording could not be checked.',
      'בחלק מעמודי ה־PDF לא חולץ טקסט. לא ניתן לבדוק את הניסוח המדויק בעמודים אלה.')),
    r.truncated&&muted(t('Showing '+passages.length+' of '+r.matching_lines+' matching lines in selected source order.',
      'מוצגות '+passages.length+' מתוך '+r.matching_lines+' שורות תואמות לפי סדר המקורות שנבחרו.')),
    !r.matching_lines&&muted(t('No exact matches in the selected text documents and extracted PDF text layers.',
      'לא נמצאו התאמות מדויקות במסמכי הטקסט שנבחרו ובשכבות הטקסט שחולצו מ־PDF.')),
    passages,detailBox(t('Complete source coverage and receipt','כיסוי המקורות המלא וקבלה'),
      kv([[t('Job ID','מזהה משימה'),bdi(view.job_id,true)],[t('Receipt SHA-256','טביעת קבלה'),bdi(view.receipt_sha256,true)]]),...coverage));
}
function comparisonPassages(entry,index) {
  const {plan,view}=entry,result=view.result,passages=[];
  const text=mixedDocumentPlan(plan)?result.text:pdfPlan(plan)?null:result;
  const pdf=mixedDocumentPlan(plan)?result.pdf:pdfPlan(plan)?result:null;
  let ti=0,pi=0;
  for(const document of plan.documents){
    if(document.format==='pdf'){
      const source=pdf.sources[pi];
      for(const witness of pdf.passages.filter(item=>item.source_index===pi))
        passages.push(pdfPassageCard(witness,source,'comparison-'+index+'-passage-'+passages.length));
      pi++;
    }else{
      const source=text.sources[ti];
      for(const witness of text.passages.filter(item=>item.source_index===ti))
        passages.push(textPassageCard(witness,source.document.source,'comparison-'+index+'-passage-'+passages.length));
      ti++;
    }
  }
  return el('section',{class:'stack'},el('h3',{},bdi(plan.query)),
    kv([[t('Matching lines','שורות תואמות'),bdi(result.matching_lines,true)],
      [t('Literal occurrences','מופעים מדויקים'),bdi(result.occurrences,true)],
      [t('Displayed passages','קטעים שמוצגים'),bdi(passages.length,true)],
      [t('Receipt SHA-256','טביעת קבלה'),bdi(view.receipt_sha256,true)]]),
    result.truncated&&muted(t('The quotation limit hides some matches. Counts include all searched text.','מגבלת הציטוטים מסתירה חלק מההתאמות. הספירות כוללות את כל הטקסט שנבדק.')),
    passages);
}
function documentComparisonResult(entries) {
  if(!entries.every(({plan,view})=>validDocumentSearch(view,plan))||!compatibleDocumentComparison(entries))return null;
  const [first,second]=entries,left=documentComparisonSourceMap(first),right=documentComparisonSourceMap(second);
  const headings=[t('Source','מקור'),el('span',{},bdi(first.plan.query),' · ',t('lines / occurrences','שורות / מופעים')),
    el('span',{},bdi(second.plan.query),' · ',t('lines / occurrences','שורות / מופעים')),t('PDF pages without text','עמודי PDF ללא טקסט')];
  const rows=first.plan.documents.map(doc=>{
    const key=sourceKey(doc),a=left.get(key),b=right.get(key);
    return el('tr',{},el('th',{scope:'row'},bdi(doc.source.id),' · ',documentFormatLabel(doc.format)),
      el('td',{},bdi(a.matching_lines+' / '+a.occurrences,true)),
      el('td',{},bdi(b.matching_lines+' / '+b.occurrences,true)),
      el('td',{},doc.format==='pdf'?bdi(a.pages_without_text,true):'—'));
  });
  return el('section',{class:'stack',id:'document-comparison-result'},el('h3',{},t('Verified literal comparison','השוואה מילולית מאומתת')),
    muted(t('The counts and quotations show exact occurrences in the same checked text. Read their context to assess whether statements conflict. Image-only PDF wording is unavailable.',
      'הספירות והציטוטים מציגים מופעים מדויקים באותו טקסט שנבדק. קראו את ההקשר כדי להעריך אם ההצהרות סותרות. ניסוח שמופיע בתמונת PDF בלבד אינו זמין.')),
    el('div',{class:'table-scroll'},el('table',{id:'document-comparison-table'},el('thead',{},el('tr',{},headings.map(label=>el('th',{scope:'col'},label)))),el('tbody',{},rows))),
    entries.map(comparisonPassages));
}
function documentComparisonPanel() {
  const state=S.documentComparison,locked=scopeLocked()||open('document-search-status');
  return card(t('Compare two verified searches','השוואת שני חיפושים מאומתים'),
    muted(t('Paste the two search reopen codes for different phrases in the same document versions.','הדביקו את שני קודי פתיחת החיפוש מחדש עבור ביטויים שונים באותן גרסאות מסמכים.')),
    state.codes.map((code,i)=>field('document-comparison-code-'+i,i===0?t('First search code','קוד חיפוש ראשון'):t('Second search code','קוד חיפוש שני'),code,value=>{
      state.codes[i]=value;
      if(state.result){state.result=null;state.reportExport=defaultFinanceExport();scheduleExpiry();render();}
    },{multiline:true,rows:2,dir:'ltr',maxlength:documentReopenCodeLimit,autocomplete:'off',spellcheck:'false',disabled:locked})),
    button(t('Verify and compare','אימות והשוואה'),()=>void verifyDocumentComparison(),'small',locked,'document-comparison-verify'),
    state.result&&documentComparisonResult(state.result),comparisonExportPanel(state));
}
function documentSearchPanel() {
  const search=S.documentSearch,locked=scopeLocked()||open('document-search-status'),preview=search.preview,response=search.response;
  return el('div',{class:'stack'},heading(t('Search authorized documents','חיפוש במסמכים מורשים'),
    t('Find exact wording in selected documents, with complete coverage counts and source-level evidence.','מצאו ניסוח מדויק במסמכים שנבחרו, עם ספירות כיסוי מלאות וראיות מקור.')),
    S.caps.document_search_reopen===true&&card(t('Reopen a verified search','פתיחה מחדש של חיפוש מאומת'),
      muted(S.caps.document_report_exports?t('Paste a saved search or report reopen code in the same workspace to verify the original result and, if applicable, its current approval.','הדביקו קוד פתיחה מחדש של חיפוש או דוח באותה סביבת עבודה כדי לאמת את התוצאה המקורית ואת האישור הנוכחי, אם קיים.'):
        t('Save the receipt and source identifiers with a reopen code after a completed search. Paste it here in the same workspace to verify and reopen the original result.','לאחר השלמת חיפוש, שמרו את מזהי האסמכתה והמקורות בקוד פתיחה מחדש. הדביקו אותו כאן באותה סביבת עבודה כדי לאמת ולפתוח את התוצאה המקורית.')),
      field('document-search-reopen-code',t('Reopen code','קוד פתיחה מחדש'),search.reopenCode,value=>{search.reopenCode=value;},
        {multiline:true,rows:3,dir:'ltr',maxlength:documentReopenCodeLimit,autocomplete:'off',spellcheck:'false',disabled:locked}),
      button(t('Verify and reopen','אימות ופתיחה מחדש'),()=>void reopenDocumentSearch(),'small',locked,'document-search-reopen'),
      open('document-search-reopen')&&el('p',{role:'status'},el('span',{class:'spinner','aria-hidden':'true'}),t('Verifying receipt and current document access…','מאמת אסמכתה והרשאות גישה למסמכים…'))),
    card(t('Choose documents and their formats','בחרו מסמכים וסוגי טקסט'),muted(S.caps.mixed_document_search?
      t('Select up to 16 documents, including up to eight PDFs. PDF search uses extracted text layers.','בחרו עד 16 מסמכים, כולל עד שמונה קובצי PDF. חיפוש PDF משתמש בשכבות הטקסט שחולצו.'):
      S.caps.pdf_search?t('Search a selected group of UTF-8 text/Markdown files or PDFs separately. PDF search uses extracted text layers.','חפשו בקבוצה נבחרת של קובצי טקסט UTF-8 ו־Markdown או PDF בנפרד. חיפוש PDF משתמש בשכבות הטקסט שחולצו.'):
      t('Select only text or Markdown sources. Search is case-sensitive and confined to each physical line.','בחרו רק מקורות טקסט או Markdown. החיפוש רגיש לאותיות גדולות וקטנות ומוגבל לכל שורה פיזית.')),
      ...documentSearchSources().map((item,index)=>selectField('document-search-format-'+index,
        item.source.id+' · '+t('Document format','סוג מסמך'),search.formats.get(sourceKey(item))||'',
        [['',t('Not selected','לא נבחר')],...(S.caps.document_format_detection?[['auto',t('Detect format','זיהוי סוג מסמך')]]:[]),['text',t('UTF-8 text','טקסט UTF-8')],['markdown','Markdown'],...(S.caps.pdf_search?[['pdf',documentFormatLabel('pdf')]]:[])],value=>chooseDocumentFormat(sourceKey(item),value),locked)),
      S.caps.document_format_detection&&muted(t('Detect format verifies selected source versions and inspects a bounded prefix. Review the suggested format before the full search.','זיהוי סוג מאמת את גרסאות המקורות שנבחרו ובודק תחילית מוגבלת. בדקו את הסוג המוצע לפני החיפוש המלא.'))),
    card(t('Literal search','חיפוש מדויק'),field('document-search-query',t('Exact phrase','ביטוי מדויק'),search.query,value=>{clearDocumentSearchPreview(search);search.query=value;render();},{maxlength:256,disabled:locked}),
      field('document-search-limit',t('Maximum returned passages (1–64)','מספר קטעים מרבי (1–64)'),search.limit,value=>{clearDocumentSearchPreview(search);search.limit=value;render();},{type:'number',min:1,max:64,disabled:locked}),
      field('document-search-id',t('Existing search ID (optional)','מזהה חיפוש קיים (רשות)'),search.id,value=>{clearDocumentSearchPreview(search);search.id=value;render();},{maxlength:128,disabled:locked}),
      button(t('Preview search','תצוגה מקדימה של חיפוש'),prepareDocumentSearch,'primary',locked,'document-search-preview'),
      open('document-format-detect')&&el('p',{role:'status'},el('span',{class:'spinner','aria-hidden':'true'}),t('Verifying source formats…','מאמת סוגי מסמכים…'))),
    preview&&card(t('Confirm exact document search','אישור חיפוש מדויק במסמכים'),
      kv([[t('Search ID','מזהה חיפוש'),bdi(preview.search_id,true)],[t('Exact phrase','ביטוי מדויק'),bdi(preview.query)],
        [t('Selected documents','מסמכים שנבחרו'),el('ul',{},preview.documents.map(doc=>el('li',{},bdi(doc.source.id),' · ',documentFormatLabel(doc.format))))]]),
      muted(mixedDocumentPlan(preview)?t('All selected text documents and PDF text layers will be searched. One quotation limit applies in selected source order. Pages without extractable text are identified in the coverage.',
        'כל מסמכי הטקסט ושכבות הטקסט של מסמכי ה־PDF שנבחרו ייסרקו. מגבלת ציטוטים אחת חלה לפי סדר המקורות שנבחרו. עמודים שלא ניתן לחלץ מהם טקסט יוצגו בכיסוי.'):
        pdfPlan(preview)?t('Every selected PDF page will be processed for its text layer. Pages without extractable text are identified in the coverage.','כל עמוד במסמכי ה־PDF שנבחרו ייבדק עבור שכבת הטקסט. עמודים שלא ניתן לחלץ מהם טקסט יוצגו בכיסוי.'):
        t('All selected documents will be searched completely. The passage limit controls only how many quotations are shown.','כל המסמכים שנבחרו ייסרקו במלואם. מגבלת הקטעים קובעת רק כמה ציטוטים יוצגו.')),
      actionRow(!['completed','cancelled'].includes(response?.state)&&button(search.attempted?t('Retry same search','ניסיון חוזר של אותו חיפוש'):t('Run confirmed search','הרצת חיפוש מאושר'),()=>void runDocumentSearch(),'primary',locked,'document-search-run'),
        button(response?.state==='completed'&&mixedDocumentPlan(preview)?t('Recheck citations','בדיקה מחדש של הפניות'):
          response?.state==='completed'&&pdfPlan(preview)?t('Recheck page citations','בדיקה מחדש של הפניות לעמודים'):
            t('Check search status','בדיקת מצב חיפוש'),()=>void checkDocumentSearch(),'small',locked,'document-search-check'),
        response?.state==='completed'&&S.caps.document_search_reopen===true&&button(t('Copy reopen code','העתקת קוד פתיחה מחדש'),
          copyDocumentReopenCode,'small',locked,'document-search-copy-code'),
        search.attempted&&!['completed','cancelled'].includes(response?.state)&&button(t('Cancel search','ביטול חיפוש'),()=>void cancelDocumentSearch(),'danger small',open('document-search-cancel')||open('document-search-status'),'document-search-cancel')),
      open('document-search-run')&&el('p',{role:'status'},el('span',{class:'spinner','aria-hidden':'true'}),t('Verifying and searching authorized documents…','מאמת ומחפש במסמכים מורשים…')),
      response&&(mixedDocumentPlan(preview)?mixedDocumentSearchResult(response,preview):pdfPlan(preview)?pdfSearchResult(response):documentSearchResult(response))),
    documentReportExportPanel(search),S.caps.document_search_reopen===true&&documentComparisonPanel());
}

function qualityLookup() {
  const q=S.forms.quality;
  const lines=q.fields.split(/\r?\n/u).filter(line=>line!=='');
  if(!lines.length||lines.length>128||new Set(lines).size!==lines.length||lines.some(line=>!validateLabel(line)))throw new ApiError(400,'invalid_request');
  return {...scoped(),header:q.header,fields:lines};
}
async function launchQuality(existing=false) {
  try {
    const query=qualityLookup();
    if(existing)restoreJob('quality',{...query,job_id:S.forms.quality.jobId});
    else startJob('quality',query);
  }catch(error){failure(error);render();}
}
function qualityForm() {
  const q=S.forms.quality;
  return card(t('Verify CSV record and missing-value counts','אימות ספירת רשומות וערכים חסרים ב־CSV'),
    muted(t('Confirm the actual header setting and exact columns in source order, including any detected fields you choose to use.',
      'אשרו אם יש שורת כותרת ואת שמות העמודות לפי סדר המקור, כולל עמודות שזוהו ובחרתם להשתמש בהן.')),
    S.caps.csv_schema_discovery&&button(t('Discover source fields','גילוי עמודות המקור'),()=>void openPanel('schema'),'small',running()),
    el('label',{class:'inline'},el('input',{type:'checkbox',checked:q.header,onchange:e=>{q.header=e.target.checked;},disabled:running()}),
      t('Source has a header row','בקובץ יש שורת כותרת')),
    field('quality-fields',t('Exact field names, one per line','שמות עמודות מדויקים, אחד בכל שורה'),q.fields,value=>{q.fields=value;},{multiline:true,rows:5,disabled:running()}),
    button(t('Run quality check','הרצת בדיקת איכות'),()=>void launchQuality(),'primary',running()),
    detailBox(t('Check an existing quality job','בדיקת משימת איכות קיימת'),
      muted(t('Keep the exact header and fields used in the original job.','שמרו על שורת הכותרת והעמודות המדויקות ששימשו במשימה המקורית.')),
      field('quality-job-id',t('Job ID','מזהה משימה'),q.jobId,value=>{q.jobId=value;},{dir:'ltr',disabled:running()}),
      button(t('Check status','בדיקת מצב'),()=>void launchQuality(true),'small',running())));
}
function qualityPanel() {
  return el('div',{class:'stack'},
    heading(t('Data quality and report release','איכות נתונים ושחרור דוחות'),
      t('Check authorized CSV sources and request independent approval to release a verified quality report.',
        'בדקו מקורות CSV מורשים ובקשו אישור בלתי תלוי לשחרור דוח איכות מאומת.')),
    has('submit_job')&&S.caps.csv_quality&&qualityForm(),
    S.quality&&card(t('Verified quality report','דוח איכות מאומת'),qualityReport(S.quality.result),
      detailBox(t('Receipt identity','זהות קבלה'),bdi(S.quality.receipt_sha256,true),
        button(t('Copy receipt','העתקת קבלה'),()=>copy(S.quality.receipt_sha256),'small'))),
    has('export')&&S.caps.quality_approvals&&approvalOwnerPanel());
}
function approvalOwnerPanel() {
  const q=S.forms.quality;
  const approval=S.approval,locked=scopeLocked(),decisionLive=approvalDecisionLive(approval);
  return card(t('Formal report release','שחרור דוח באישור'),
    muted(t('A verified quality report can be released only after a distinct authorized reviewer approves the exact report.',
      'ניתן לשחרר דוח איכות מאומת רק לאחר שגורם מורשה ובלתי תלוי מאשר את הדוח המדויק.')),
    S.quality&&S.qualityContext?.job_id===S.quality.job_id&&
      el('div',{class:'stack'},
        field('approval-ttl',t('Requested approval lifetime (seconds)','משך תוקף האישור המבוקש (שניות)'),q.ttl,value=>{q.ttl=value;},{type:'number',min:1,max:86400,disabled:locked}),
        button(t('Request release approval','בקשת אישור שחרור'),()=>void requestApproval(),'primary',locked)),
    field('approval-lookup',t('Approval request ID','מזהה בקשת אישור'),q.approvalId,value=>{q.approvalId=value;S.approval=null;S.released=null;render();},{dir:'ltr',disabled:locked}),
    button(t('Check approval status','בדיקת מצב אישור'),()=>void task('export-status',async()=>{
      if(!digest(q.approvalId))throw new ApiError(400,'invalid_request');
      const checked=await api('/v1/approvals/status-quality',{...scoped(),approval_id:q.approvalId});
      if(!boundApproval(checked,q.approvalId)||checked.scope.actor!==S.actor)throw new ApiError(503,'service_unavailable');
      S.approval=checked;
      S.released=null;
    }),'small',locked),
    approval&&el('div',{class:'stack'},
      kv([[t('Request ID','מזהה בקשה'),bdi(approval.id,true)],
        [t('State','מצב'),approval.consumption?t('Released','שוחרר'):approval.decision?t('Approved','אושר'):t('Pending review','ממתין לאישור')],
        [t('Expires','תוקף עד'),moment(approval.expires_ms)],
        [t('Reviewer','מאשר'),approval.decision?exactId(approval.decision.approver):'—']]),
      button(t('Copy approval ID','העתקת מזהה אישור'),()=>copy(approval.id),'small'),
      approval.decision&&!decisionLive&&muted(t('The independent approval expired. Request a new approval.','תוקף האישור הבלתי תלוי פג. בקשו אישור חדש.')),
      decisionLive&&!approval.consumption&&button(t('Release approved report','שחרור דוח מאושר'),()=>void releaseApproval(approval),'primary',locked),
      decisionLive&&approval.consumption&&!S.released&&button(t('Recover released report','שחזור דוח ששוחרר'),()=>void releaseApproval(approval,true),'primary',locked,'quality-export-recover')),
    decisionLive&&S.released&&el('div',{class:'stack'},pill(t('Report released','הדוח שוחרר')),qualityReport(S.released.report),
      kv([[t('Consumption receipt','קבלת שחרור'),bdi(S.released.consumption.receipt_sha256,true)]]),
      button(t('Download released JSON','הורדת JSON ששוחרר'),()=>void downloadReport(S.released),'primary',locked)));
}
async function requestApproval() {
  const lookup=S.qualityContext;
  if(!lookup||!S.quality||lookup.job_id!==S.quality.job_id)return;
  await task('export-request',async()=>{
    const q=S.forms.quality,ttl=Number(q.ttl);
    if(!Number.isInteger(ttl)||ttl<1||ttl>86400)throw new ApiError(400,'invalid_request');
    const signature=JSON.stringify([lookup,ttl]);
    if(q.approvalKey?.signature!==signature)q.approvalKey={signature,value:hexId()};
    const response=await api('/v1/approvals/request-quality',{...lookup,approval_key:q.approvalKey.value,ttl_seconds:ttl});
    if(!boundApproval(response.approval)||response.approval.scope.actor!==S.actor||
      response.approval.operation?.artifact_sha256!==S.quality.receipt_sha256||!validQualityReport(response.report,lookup))
      throw new ApiError(503,'service_unavailable');
    S.approval=response.approval;S.forms.quality.approvalId=response.approval.id;S.released=null;
    setNotice(t('The verified report is awaiting independent approval.','הדוח המאומת ממתין לאישור בלתי תלוי.'));
  });
}
async function releaseApproval(approval,recover=false) {
  if(!approvalDecisionLive(approval)||!!approval.consumption!==recover){render();return;}
  if(!recover&&!confirm(t('Release this independently approved report once?','לשחרר פעם אחת את הדוח שאושר באופן בלתי תלוי?')))return;
  await task(recover?'quality-export-recover':'release',async()=>{
    const lookup={...scoped(),approval_id:approval.id};
    const result=recover?await api('/v1/approvals/recover-quality',approvalRecoveryRequest(approval,lookup)):await api('/v1/approvals/release-quality',lookup);
    if(result.consumption?.id!==approval.id||result.consumption.action_sha256!==approval.action_sha256||
      result.consumption.scope?.actor!==S.actor||!digest(result.consumption.receipt_sha256)||
      !validReport(result.report)||result.report.version!==S.source.source.version||result.media_type!=='application/json')
      throw new ApiError(503,'service_unavailable');
    if(recover&&result.consumption.receipt_sha256!==approval.consumption.receipt_sha256)throw new ApiError(409,'job_conflict');
    if(!boundApproval(approval)||!approvalDecisionLive(approval))throw new ApiError(409,'job_conflict');
    S.released=result;S.approval={...approval,consumption:result.consumption};
    setNotice(t('The approved report was released by the service.','הדוח המאושר שוחרר על ידי השירות.'));
  });
}
async function downloadReport(release) {
  if(!release?.report||!release?.consumption||!release.filename||!/^[a-zA-Z0-9_.-]+\.json$/.test(release.filename))return;
  const approval=S.approval;
  if(!approval?.consumption||!approvalDecisionLive(approval))return;
  await task('quality-export-download',async()=>{
    const checked=await api('/v1/approvals/recover-quality',approvalRecoveryRequest(approval,{...scoped(),approval_id:approval.id}));
    if(!boundApproval(approval)||!approvalDecisionLive(approval)||S.released!==release||checked.filename!==release.filename||checked.media_type!==release.media_type||checked.consumption?.receipt_sha256!==release.consumption.receipt_sha256||JSON.stringify(checked.report)!==JSON.stringify(release.report))throw new ApiError(409,'job_conflict');
    const url=URL.createObjectURL(new Blob([JSON.stringify(checked.report,null,2)],{type:'application/json'}));
    const a=el('a',{href:url,download:checked.filename});
    document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),500);
  });
}
async function openApprovalReview(item) {
  if(item.kind==='finance_export')return openFinanceExportReview(item);
  const panel=S.panel;
  await task('detail',async()=>{
    const value=await api('/v1/approvals/review-quality',{...scoped(),approval_id:item.id});
    if(!boundApproval(value.approval,item.id)||value.approval.action_sha256!==item.action_sha256||
      value.approval.scope.actor===S.actor||!validReport(value.report)||value.report.version!==S.source.source.version)
      throw new ApiError(409,'job_conflict');
    if(S.panel===panel)S.detail={kind:'reviewApproval',value};
  });
}
function boundApproval(approval, id=approval?.id) {
  return selectedScope()&&approval?.id===id&&digest(approval.id)&&digest(approval.action_sha256)&&
    approval.scope?.tenant===S.workspace?.tenant&&approval.scope.workspace===S.workspace.workspace;
}
async function approveReport(approval) {
  if(!confirm(t('Approve release of this exact verified report?','לאשר שחרור של הדוח המאומת המדויק?')))return;
  const report=S.detail?.value?.report;
  await task('decision',async()=>{
    const approved=await api('/v1/approvals/approve-quality',{...scoped(),approval_id:approval.id,action_sha256:approval.action_sha256});
    if(!boundApproval(approved,approval.id)||approved.action_sha256!==approval.action_sha256||approved.decision?.approver!==S.actor)
      throw new ApiError(503,'service_unavailable');
    if(S.panel==='review')S.detail={kind:'approvedReport',value:{approval:approved,report}};
    if(S.pages.approvalReview)S.pages.approvalReview.items=S.pages.approvalReview.items.filter(item=>item.id!==approval.id);
    setNotice(t('The report release has been independently approved.','שחרור הדוח אושר באופן בלתי תלוי.'));
    await loadInbox('approvalReview');
  });
}
function reviewPanel() {
  return el('div',{class:'stack'},heading(t('Review inbox','תיבת ביקורת'),
    t('Discover pending requests for the selected source. Open a request to review its exact definition or verified report before deciding.',
      'גלו בקשות ממתינות למקור שנבחר. פתחו בקשה כדי לבדוק את ההגדרה המדויקת או הדוח המאומת לפני קבלת החלטה.')),
    detailPanel(),
    has('approve_metric')&&inboxList('metricReview',t('Pending metric definitions','הגדרות מדד ממתינות'),
      t('Latest drafts submitted by other authorized members.','הטיוטות האחרונות שהוגשו בידי חברים מורשים אחרים.'),openMetricReview),
    has('approve_operation')&&S.caps.quality_approvals&&inboxList('approvalReview',t('Pending report releases','בקשות שחרור דוחות ממתינות'),
      t('Live, undecided proposals for your exact authorized source.','בקשות תקפות שטרם הוכרעו למקור המורשה המדויק שלכם.'),openApprovalReview),
    groupedReviewPanel(),
    documentReviewPanel(),
    has('approve_metric')&&retirementForm());
}
async function loadAudit(append=false) {
  if(!S.workspace||!workspaceHas('inspect_audit'))return;
  if(append&&!S.audit?.next)return;
  await task('audit',async()=>{
    const actor=append?S.audit.actor:S.forms.auditActor.trim()||null;
    const page=await api('/v1/audit/events',{...wsBody(),after:append?S.audit.next:0,
      through:append?S.audit.through:null,actor,limit:pageSize});
    if(!Array.isArray(page.events))throw new ApiError(503,'service_unavailable');
    S.audit={events:append?[...S.audit.events,...page.events]:page.events,next:page.next,through:page.through,actor};
  });
}
function auditPanel() {
  return el('div',{class:'stack'},heading(t('Workspace audit log','יומן ביקורת סביבת עבודה'),
    t('Inspect authorized recorded events within the current workspace. Pages retain a precise sequence boundary.',
      'בדקו אירועים מתועדים ומורשים בסביבת העבודה הנוכחית. הדפים שומרים גבול רצף מדויק.')),
    card(t('Recorded events','אירועים מתועדים'),
      field('audit-actor',t('Optional exact actor ID','מזהה משתמש מדויק (אופציונלי)'),S.forms.auditActor,
        value=>{S.forms.auditActor=value;},{dir:'ltr'}),
      button(t('Refresh audit events','רענון אירועי ביקורת'),()=>void loadAudit(false),'small',open('audit')),
      S.audit&&el('small',{},t('Through event','עד אירוע'),' ',bdi(S.audit.through,true)),
      !S.audit?muted(t('Loading authorized events…','טוען אירועים מורשים…')):
        !S.audit.events.length?muted(t('No matching events.','אין אירועים תואמים.')):
          el('div',{class:'table-scroll'},el('table',{class:'audit-table'},
            el('thead',{},el('tr',{},[t('Sequence','רצף'),t('Time','זמן'),t('Actor','זהות'),t('Operation','פעולה'),t('Outcome','תוצאה'),t('Details','פרטים')]
              .map(name=>el('th',{scope:'col'},name)))),
            el('tbody',{},S.audit.events.map(event=>el('tr',{},
              el('td',{},bdi(event.sequence,true)),el('td',{},moment(event.time_ms)),el('td',{},exactId(event.scope?.actor)),
              el('td',{},bdi(event.operation)),el('td',{},pill(labelText({allowed:['Allowed','הותר'],denied:['Denied','נדחה'],succeeded:['Succeeded','הצליח'],failed:['Failed','נכשל']},event.outcome),event.outcome==='denied'||event.outcome==='failed')),
              el('td',{},detailBox(t('Event','אירוע'),el('pre',{},JSON.stringify(event,null,2))))))))),
      S.audit?.next&&button(t('Load more events','הצגת אירועים נוספים'),()=>void loadAudit(true),'small',open('audit'))));
}
function languageButton() {
  return button(S.language==='he'?'English':'עברית',()=>{
    S.language=S.language==='he'?'en':'he';try{localStorage.setItem('souldex-workspace-language',S.language)}catch{}render();
  },'small','', 'language-toggle');
}
function noticeView() {
  if(!S.notice)return null;
  return el('div',{class:'notice '+S.notice.kind,role:S.notice.kind==='error'?'alert':'status'},
    el('p',{},S.notice.message),button(t('Dismiss','סגירה'),()=>{S.notice=null;render();},'small quiet'));
}
function render() {
  scheduleApprovalExpiry();
  document.documentElement.lang=S.language;document.documentElement.dir=S.language==='he'?'rtl':'ltr';
  document.getElementById('skip').textContent=t('Skip to workspace content','דילוג לתוכן סביבת העבודה');
  const previous=document.activeElement;
  const wasInApp=!!previous&&app.contains(previous);
  const focusId=previous?.id&&app.contains(previous)?previous.id:null;
  const selection=focusId&&typeof previous.selectionStart==='number'?[previous.selectionStart,previous.selectionEnd]:null;
  app.setAttribute('aria-busy',String(S.loadingSession||S.resuming));
  if(S.session&&S.resuming){
    app.replaceChildren(el('main',{id:'content',class:'entry',tabindex:-1},
      el('div',{class:'logo-mark','aria-hidden':'true'},'S'),el('h1',{},'SOULDEX'),
      el('p',{role:'status'},t('Refreshing your session and access…','מרענן את הכניסה וההרשאות…'))));
  }else if(!S.session){
    app.replaceChildren(el('main',{id:'content',class:'entry',tabindex:-1},
      el('div',{class:'logo-mark','aria-hidden':'true'},'S'),el('h1',{},'SOULDEX'),
      el('p',{},S.loadingSession?t('Checking your session…','בודק את הכניסה…'):
        t('Sign in through your organization to access authorized workspaces and data.','התחברו באמצעות הארגון כדי לגשת לסביבות עבודה ולנתונים מורשים.')),
      noticeView(),
      !S.loadingSession&&el('form',{method:'post',action:'/auth/login'},el('button',{type:'submit',class:'primary'},t('Sign in with your organization','כניסה באמצעות הארגון'))),
      languageButton()));
  }else{
    if(!panels().some(p=>p[0]===S.panel))S.panel='overview';
    const panel={overview,investigation:investigationPanel,'saved-tasks':savedTaskPanel,reconciliation:reconciliationPanel,'document-search':documentSearchPanel,schema:schemaPanel,metrics:metricsPanel,'finance-reports':financeReportsPanel,quality:qualityPanel,review:reviewPanel,audit:auditPanel}[S.panel];
    app.replaceChildren(
      el('header',{class:'topbar'},
        el('div',{class:'brand'},el('span',{class:'logo-mark','aria-hidden':'true'},'S'),
          el('div',{},el('strong',{},'SOULDEX'),el('small',{},t('Enterprise workspace','סביבת עבודה ארגונית')))),
        el('div',{class:'top-actions'},languageButton(),button(t('Sign out','התנתקות'),()=>void logout(),'small','', 'logout'))),
      el('div',{class:'shell'},sidebar(),
        el('main',{class:'main',id:'content',tabindex:-1},activity(),noticeView(),panel()))
    );
  }
  if(focusId){
    const next=document.getElementById(focusId);
    if(next&&!next.disabled){
      next.focus({preventScroll:true});
      if(selection&&typeof next.setSelectionRange==='function'){
        try{next.setSelectionRange(...selection);}catch{}
      }
    }
  }
  if(wasInApp&&document.activeElement===document.body)document.getElementById('content')?.focus({preventScroll:true});
}
setInterval(()=>{
  const elapsed=document.getElementById('job-elapsed');
  if(elapsed&&S.job)elapsed.textContent=Math.floor((performance.now()-S.job.started)/1000)+' '+t('seconds elapsed','שניות חלפו');
},1000);
sessionChannel?.addEventListener('message',event=>{
  if(event.data?.kind==='logout'&&S.session)clearSession(t(...errors.authentication_required));
});
let wasHidden=document.visibilityState==='hidden';
document.addEventListener('visibilitychange',()=>{
  if(document.visibilityState==='hidden')wasHidden=true;
  else if(wasHidden){wasHidden=false;void resumeSession();}
});
window.addEventListener('pageshow',event=>{
  if(event.persisted){if(S.session)void resumeSession();else void loadSession();}
});
resetData();
render();
void loadSession();
