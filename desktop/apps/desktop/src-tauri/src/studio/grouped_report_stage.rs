//! Durable lifecycle for verified grouped and source-quotation report artifacts.
//! The ordinary document writer and its existing receipts are never swept.
use super::{data, database, documents, key, Reply, Result, Value};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::path::Path;

const SCHEMA: &str = "
 CREATE TABLE IF NOT EXISTS grouped_report_stages(
   owner TEXT NOT NULL, version TEXT NOT NULL, binding TEXT NOT NULL, payload TEXT NOT NULL,
   format TEXT NOT NULL, title TEXT NOT NULL, source TEXT NOT NULL, source_hash TEXT NOT NULL,
   body_hash TEXT NOT NULL, grants TEXT NOT NULL,
   selection TEXT NOT NULL, state TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
   last_error TEXT, receipt_hash TEXT, proof_version INTEGER NOT NULL DEFAULT 1, kind TEXT NOT NULL DEFAULT 'grouped',
   PRIMARY KEY(owner,version)
 );
 CREATE TABLE IF NOT EXISTS grouped_report_stage_grants(
   owner TEXT NOT NULL, version TEXT NOT NULL, token TEXT NOT NULL, PRIMARY KEY(owner,version,token)
 );
 CREATE INDEX IF NOT EXISTS grouped_report_stage_token ON grouped_report_stage_grants(owner,token);
 CREATE INDEX IF NOT EXISTS grouped_report_stage_cleanup ON grouped_report_stages(attempts) WHERE state='abandoned';
 CREATE TRIGGER IF NOT EXISTS grouped_report_stage_revoke AFTER DELETE ON data_grants BEGIN
   UPDATE grouped_report_stages SET state='abandoned'
   WHERE owner=OLD.owner AND state='active' AND version IN
     (SELECT version FROM grouped_report_stage_grants WHERE owner=OLD.owner AND token=OLD.token);
 END;";
const INVALID: &str = "studio_document_stage";
const CHANGED: &str = "studio_document_changed";

#[derive(Clone, PartialEq, Eq)]
struct Stage {
    owner: String,
    version: String,
    binding: String,
    payload: String,
    format: String,
    title: String,
    source: String,
    source_hash: String,
    body_hash: String,
    grants: String,
    selection: String,
    proof_version: i64,
    kind: String,
}

pub(super) fn initialize(db: &Connection) -> Result<()> {
    db.execute_batch(SCHEMA).map_err(|_|"studio_init")?;
    let has_version=||db.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('grouped_report_stages') WHERE name='proof_version')",
        [],|r|r.get::<_,bool>(0),
    ).map_err(|_|"studio_init");
    if !has_version()? {
        // Existing v1 stage bindings retain precisely their original meaning.
        // Recheck inside the schema write fence if another opener migrated it.
        transaction(db,|| {
            if !has_version()? {
                db.execute_batch("ALTER TABLE grouped_report_stages ADD COLUMN proof_version INTEGER NOT NULL DEFAULT 1")
                    .map_err(|_|"studio_init")?;
            }
            Ok(())
        })?;
    }
    let has_kind=||db.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('grouped_report_stages') WHERE name='kind')",
        [],|r|r.get::<_,bool>(0),
    ).map_err(|_|"studio_init");
    if !has_kind()? {
        transaction(db,||{
            if !has_kind()? {
                db.execute_batch("ALTER TABLE grouped_report_stages ADD COLUMN kind TEXT NOT NULL DEFAULT 'grouped'")
                    .map_err(|_|"studio_init")?;
            }
            Ok(())
        })?;
    }
    Ok(())
}

fn proof_version(data:&Value)->Result<i64> {
    data["verification"]["foreignReconciliation"]["version"].as_i64().filter(|v|matches!(*v,1|2)).ok_or(INVALID)
}

fn hash(value: &Value, label: &str) -> Result<String> {
    // Matches digest({[label]:canonical(value)}) in the renderer. Canonical
    // objects are ordered by key (the native serde_json map is sorted).
    let encoded = serde_json::to_string(value).map_err(|_| INVALID)?;
    let bytes = serde_json::to_vec(&json!([[label, encoded]])).map_err(|_| INVALID)?;
    Ok(format!("{:x}", Sha256::digest(bytes)))
}

fn sha(value: &Value) -> Result<&str> {
    value.as_str().filter(|s| s.len()==64 && s.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())).ok_or(INVALID)
}

fn text(value: &Value, limit: usize) -> Result<&str> {
    value.as_str().filter(|s| !s.is_empty() && s.len()<=limit).ok_or(INVALID)
}

fn grants(value: &Value) -> Result<Value> {
    report_grants(value,false)
}

fn report_grants(value:&Value,quote:bool)->Result<Value> {
    let max=if quote {128} else {2};
    let max_files=if quote {250_000} else {2};
    let refs=value.as_array().filter(|r| !r.is_empty() && r.len()<=max).ok_or(INVALID)?;
    let mut out=Vec::new();
    let mut files=0;
    for r in refs {
        let id=key(&r["id"])?;
        let version=sha(&r["version"])?;
        let n=r["files"].as_u64().filter(|n| *n>0 && *n<=max_files).ok_or(INVALID)?;
        if r["live"]==true || (!quote && r["skipped"].as_u64().unwrap_or(0)>0) || out.iter().any(|v:&Value| v[0]==id) { return Err(INVALID); }
        files+=n;
        out.push(json!([id,version,n]));
    }
    if files>max_files { return Err(INVALID); }
    Ok(json!(out))
}

fn selection(value: &Value) -> Value {
    json!([value["inputVersion"],value["inputWriting"]])
}

fn scope_version(scope:&Value)->Result<String> {
    Ok(scope.as_array().ok_or(INVALID)?.iter().map(|v|v[1].as_str().ok_or(INVALID)).collect::<Result<Vec<_>>>()?.join(":"))
}

fn current_selection(chat: &Value) -> Value {
    json!([chat["selected"],chat["writingId"]])
}

fn latest_stage(owner: &str, chat: &Value) -> Result<Option<Stage>> {
    let messages=chat["messages"].as_array().ok_or(INVALID)?;
    let Some(answer)=messages.last() else { return Ok(None); };
    if !answer["pendingQuoteReport"].is_null() {
        if !answer["writing"].is_null() {return Err(INVALID);}
        return quote_stage(owner,chat,&answer["pendingQuoteReport"]).map(Some);
    }
    let data=&answer["data"];
    let report=&data["pendingReport"];
    let marker=&report["stage"];
    if marker.is_null() { return Ok(None); }
    if chat["id"]!=owner || !chat["origin"].is_null() || answer["role"]!="assistant" || !answer["writing"].is_null() || answer["reportAbandoned"]==true ||
        report["owner"]!=owner ||
        marker.as_object().is_none_or(|o|o.len()!=3) { return Err(INVALID); }
    let proof_version=proof_version(data)?;
    let current=messages.get(messages.len().checked_sub(2).ok_or(INVALID)?).ok_or(INVALID)?;
    if current["role"]!="user" || current["id"]!=report["turn"] || current["undo"]==true { return Err(INVALID); }
    let source=key(&report["source"])?;
    let mut matches=messages.iter().filter(|m|m["id"]==source && m["role"]=="user");
    let question=matches.next().ok_or(INVALID)?;
    if matches.next().is_some() || selection(question)!=selection(current) || question["undo"]==true { return Err(INVALID); }
    let scope=grants(&question["datasets"])?;
    if grants(&current["datasets"])?!=scope { return Err(INVALID); }
    let versions=scope_version(&scope)?;
    if data["version"]!=versions || data["plan"]["format"]!=report["format"] { return Err(INVALID); }
    let version=key(&marker["id"])?;
    let binding=sha(&marker["binding"])?;
    let payload=sha(&marker["payload"])?;
    let format=report["format"].as_str().filter(|s|matches!(*s,"docx"|"xlsx")).ok_or(INVALID)?;
    let title=text(&report["title"],400)?;
    let body=text(&report["body"],96*1024)?;
    let response=text(&report["response"],96*1024)?;
    let content=text(&question["content"],1800)?;
    let selected=selection(question);
    let expected=hash(&json!([proof_version,owner,source,content,version,format,title,body,response,scope,selected,payload]),"stage")?;
    if expected!=binding { return Err(INVALID); }
    Ok(Some(Stage{owner:owner.into(),version:version.into(),binding:binding.into(),payload:payload.into(),format:format.into(),
        title:title.into(),source:source.into(),source_hash:raw_hash(content),body_hash:raw_hash(body),grants:serde_json::to_string(&scope).map_err(|_|INVALID)?,
        selection:serde_json::to_string(&selected).map_err(|_|INVALID)?,proof_version,kind:"grouped".into()}))
}

// The native Office recipe is independently assembled from the saved prior
// quote and the freshly issued receipt. Raw excerpts never pass through
// Markdown, escaping rules or generation.
fn quote_source_provenance(source:&Value,he:bool)->Option<&'static str>{
    let (_,extension)=source["name"].as_str()?.rsplit_once('.')?;
    if extension.eq_ignore_ascii_case("pptx"){
        return Some(if he{"טקסט שחולץ מהשקופית. שקופיות וצורות המסומנות כמוסתרות והערות דובר הושמטו."}else{
            "Text extracted from slide content. Slides and shapes marked hidden and speaker notes are omitted."});
    }
    if !extension.eq_ignore_ascii_case("eml"){return None;}
    if source["location"].as_str()?.starts_with("header "){
        Some(if he{"כותרת כפי שנשמרה בהודעה. ערכי הכותרת אינם מאומתים."}else{"Stored email header. Header values are unverified."})
    }else{
        Some(if he{"טקסט מההודעה לאחר פענוח. הוא עשוי לכלול ציטוטים או העברות. זהות הכותבים אינה מאומתת."}else{
            "Decoded email text. Quoted or forwarded text may be present. Authorship is unverified."})
    }
}

fn current_quote_recipe(report:&Value)->bool{
    let Some(quotes)=report["quote"]["quotes"].as_array()else{return false;};
    if report["version"]==3{return report["format"]=="xlsx";}
    let affected=quotes.iter().any(|q|quote_source_provenance(&q["source"],false).is_some());
    report.get("format").is_none()&&report["version"]==if affected{2}else{1}
}

fn quote_recipe(prior:&Value,fresh:&Value,locale:&str,version:&str,owner:&str,prior_id:&str,report_version:i64)->Result<(String,String,Value)> {
    let original=prior["quotes"].as_array().filter(|q|!q.is_empty()&&q.len()<=4).ok_or(INVALID)?;
    let checked=fresh["quotes"].as_array().filter(|q|q.len()==original.len()).ok_or(INVALID)?;
    if prior["version"]!=1||prior["owner"]!=owner||prior["sourceVersion"]!=version||
        fresh["version"]!=1||fresh["owner"]!=owner||fresh["sourceVersion"]!=version||fresh["prior"]!=prior_id {
        return Err(INVALID);
    }
    let he=match locale {"he"=>true,"en"=>false,_=>return Err(INVALID)};
    let title=if he {"ציטוטים מאומתים ממקורות"} else {"Verified source quotations"};
    let mut blocks=Vec::new();
    let mut rows=vec![json!(if he{
        ["מקור קודם","מקור נוכחי","קובץ מקור","מיקום מקורי","ציטוט מדויק","הערת מקור"]
    }else{["Previous source","Current source","Source file","Original location","Exact quotation","Provenance"]})];
    for(index,(old,new)) in original.iter().zip(checked).enumerate(){
        let previous=old["previous"].as_u64().filter(|n|*n>=1&&*n<=48).ok_or(INVALID)?;
        let current=index+1;
        if new["previous"]!=current||new["source"]!=old["source"] {return Err(CHANGED);}
        let source=&old["source"];
        let label=if he{format!("מקור S{previous} בתשובה הקודמת · S{current}")}else{format!("Previous source S{previous} · S{current}")};
        blocks.push(json!({"kind":"heading","text":label}));
        let name=text(&source["name"],1024)?;
        let location=text(&source["location"],120)?;
        blocks.push(json!({"kind":"paragraph","text":format!("{name} · {location}")}));
        let mut notes=Vec::new();
        if report_version>=2{
            if let Some(note)=quote_source_provenance(source,he){
                notes.push(note);
            }
        }
        if source["ocr"]==true {
            let note=if he{"קטע שזוהה באמצעות OCR. יש לבדוק את עמוד המקור."}else{"OCR-recognized excerpt. Check the original page."};
            notes.push(note);
        }
        if report_version==3&&notes.is_empty(){
            notes.push(if he{"טקסט שחולץ מהמקור שנבחר."}else{"Text extracted from the selected source."});
        }
        for note in &notes{blocks.push(json!({"kind":"paragraph","text":note}));}
        let excerpt=text(&source["text"],2400)?;
        // The existing Word writer represents line breaks as w:br and its
        // reader returns LF. A literal CR therefore could not round-trip.
        if excerpt.contains('\r'){return Err(CHANGED);}
        blocks.push(json!({"kind":"quote","text":excerpt}));
        if report_version==3{
            // Preserve exact readback. The ordinary isolated Office reader
            // removes visual bidi control characters and rejects C1 controls.
            if name.chars().chain(excerpt.chars()).any(|c|matches!(c as u32,0x7f..=0x9f|0x202a..=0x202e|0x2066..=0x2069)){
                return Err(CHANGED);
            }
            rows.push(json!([format!("S{previous}"),format!("S{current}"),name,location,excerpt,notes.join("\n")]));
        }
    }
    let body=blocks.iter().map(|b|b["text"].as_str().ok_or(INVALID)).collect::<Result<Vec<_>>>()?.join("\n\n");
    let payload=if report_version==3{json!([{"kind":"table","text":"","rows":rows,"exactText":true}])}else{json!(blocks)};
    Ok((title.into(),body,payload))
}

fn quote_stage(owner:&str,chat:&Value,report:&Value)->Result<Stage> {
    let messages=chat["messages"].as_array().filter(|m|m.len()>=4).ok_or(INVALID)?;
    let answer=messages.last().ok_or(INVALID)?;
    let current=&messages[messages.len()-2];
    let marker=&report["stage"];
    let report_version=report["version"].as_i64().filter(|v|matches!(*v,1|2|3)).ok_or(INVALID)?;
    let format=if report_version==3{
        if report["format"]!="xlsx"{return Err(INVALID);}
        "xlsx"
    }else{
        if report.get("format").is_some(){return Err(INVALID);}
        "docx"
    };
    let report_fields=if format=="xlsx"{11}else{10};
    if report.as_object().is_none_or(|o|o.len()!=report_fields)||report["owner"]!=owner||
        chat["id"]!=owner||!chat["origin"].is_null()||answer["role"]!="assistant"||answer["reportAbandoned"]==true||
        marker.as_object().is_none_or(|o|o.len()!=3)||current["role"]!="user"||current["id"]!=report["turn"] {
        return Err(INVALID);
    }
    let source=key(&report["source"])?;
    let prior_id=key(&report["prior"])?;
    let mut origins=messages.iter().enumerate().filter(|(_,m)|m["id"]==source&&m["role"]=="user");
    let (at,origin)=origins.next().ok_or(INVALID)?;
    if origins.next().is_some()||at<2||at>messages.len()-2||chat["editBoundary"].as_u64().unwrap_or(0)>(at-2) as u64 {return Err(INVALID);}
    let prior=&messages[at-1];
    let previous_request=&messages[at-2];
    let scope=report_grants(&origin["datasets"],true)?;
    let selected=selection(origin);
    let authored=if format=="xlsx"{json!({"version":2,"prior":prior_id,"format":"xlsx"})}
        else{json!({"version":1,"prior":prior_id})};
    if prior["id"]!=prior_id||prior["role"]!="assistant"||prior["state"]!="done"||prior["undo"]==true||
        previous_request["role"]!="user"||previous_request["undo"]==true||
        report_grants(&previous_request["datasets"],true)?!=scope||
        origin["datasetQuoteExportRequest"]!=authored||current["datasetQuoteExportRequest"]!=authored||
        messages[at..messages.len()-1].iter().filter(|m|m["role"]=="user").any(|m|
            m["undo"]==true||m["mode"]=="build"||m["attachments"].as_array().is_some_and(|a|!a.is_empty())||
            report_grants(&m["datasets"],true).map_or(true,|s|s!=scope)||selection(m)!=selected){
        return Err(INVALID);
    }
    let version=scope_version(&scope)?;
    let original=&prior["datasetQuote"];
    let fresh=&report["quote"];
    let locale=report["locale"].as_str().ok_or(INVALID)?;
    // Preserve the old v1 representation for historical journal records.
    // New reservations and publication require the reader's current recipe.
    if report_version>=2&&!current_quote_recipe(report){return Err(INVALID);}
    let (title,body,blocks)=quote_recipe(original,fresh,locale,&version,owner,prior_id,report_version)?;
    if report["title"]!=title||report["body"]!=body {return Err(CHANGED);}
    let numbers=(1..=fresh["quotes"].as_array().ok_or(INVALID)?.len()).collect::<Vec<_>>();
    if origin["datasetCitationRequest"]!=json!({"version":1,"prior":prior_id,"numbers":numbers}) {return Err(INVALID);}
    let id=key(&marker["id"])?;
    let payload=hash(&json!([format,title,blocks]),"payload")?;
    let content=text(&origin["content"],1800)?;
    let binding=hash(&json!(["quote",report_version,owner,source,content,prior_id,id,locale,title,body,scope,selected,payload,original,fresh]),"stage")?;
    if marker["binding"]!=binding||marker["payload"]!=payload {return Err(CHANGED);}
    Ok(Stage{owner:owner.into(),version:id.into(),binding,payload,format:format.into(),title,source:source.into(),
        source_hash:raw_hash(content),body_hash:raw_hash(&body),grants:scope.to_string(),selection:selected.to_string(),
        proof_version:report_version,kind:"quote".into()})
}

// This runs before the conversation is updated, inside the journal write
// fence. A forged prior quote or pending marker cannot issue a reservation;
// a native recheck proof is consumed once and only in its original turn.
pub(super) fn validate_quote_reservation(db:&Connection,owner:&str,chat:&Value)->Result<()> {
    let Some(messages)=chat["messages"].as_array() else{return Ok(());};
    if !messages.iter().any(|m|!m["pendingQuoteReport"].is_null()||!m["quoteReport"].is_null()||!m["writing"].is_null()){
        return Ok(());
    }
    let old:Option<String>=db.query_row("SELECT data FROM conversations WHERE id=?1",[owner],|r|r.get(0)).optional().map_err(|_|"studio_read")?;
    let saved:Value=old.map(|s|serde_json::from_str(&s).map_err(|_|INVALID)).transpose()?.unwrap_or(Value::Null);
    let old_messages=saved["messages"].as_array();
    for(index,message) in messages.iter().enumerate(){
        let historical=|field:&str|old_messages.is_some_and(|rows|rows.iter().any(|m|m["id"]==message["id"]&&m[field]==message[field]));
        let report=&message["pendingQuoteReport"];
        if !report.is_null()&&!historical("pendingQuoteReport") {
            if index+1!=messages.len()||message["role"]!="assistant"||!message["writing"].is_null()||
                !matches!(message["state"].as_str(),Some("streaming"|"stopped"|"error")){return Err(INVALID);}
            if !current_quote_recipe(report){return Err("studio_document_abandoned");}
            let stage=quote_stage(owner,chat,report)?;
            match load(db,owner,&stage.version)? {
                Some((old,state)) if old==stage&&state=="active"=>{},
                Some(_)=>return Err("studio_document_abandoned"),
                None=>{
                    if message["state"]!="streaming"||report["source"]!=report["turn"]||!scope_current(chat,&stage){return Err(INVALID);}
                    data::consume_quote_proof(db,owner,chat,message,&report["quote"])?;
                    register(db,&stage)?;
                }
            }
        }
        if !message["quoteReport"].is_null()&&!historical("quoteReport"){
            if index+1!=messages.len()||message["writing"]["owner"]!=owner||message["writing"]["id"]!=message["quoteReport"]["stage"]["id"]||
                message["state"]!="done" {return Err(INVALID);}
            if !current_quote_recipe(&message["quoteReport"]){return Err("studio_document_abandoned");}
            let stage=quote_stage(owner,chat,&message["quoteReport"])?;
            if load(db,owner,&stage.version)?.is_none_or(|(old,state)|old!=stage||state!="active"){return Err("studio_document_abandoned");}
        }
        let writing=&message["writing"];
        if !writing.is_null()&&historical("writing")&&message["quoteReport"].is_null()&&
            old_messages.is_some_and(|rows|rows.iter().any(|m|m["id"]==message["id"]&&!m["quoteReport"].is_null())){
            return Err(CHANGED);
        }
        if !historical("writing"){
            let writing_owner=if writing["owner"].is_null(){Ok(owner)}else{key(&writing["owner"])};
            if let (Ok(writing_owner),Ok(id))=(writing_owner,key(&writing["id"])){
                if let Some((stage,state))=load(db,writing_owner,id)?{
                    if stage.kind=="quote" {
                        if writing["owner"]!=owner||writing_owner!=owner{return Err(CHANGED);}
                        if state=="committed" {
                            // Existing published references can add an alternate.
                            // Their exact base receipt and literal body stay fixed.
                            if !old_messages.is_some_and(|rows|rows.iter().any(|m|
                                m["id"]==message["id"]&&m["quoteReport"]==message["quoteReport"]&&
                                ["id","owner","format","title","body","hash","bytes","name","officePreview"].iter().all(|k|m["writing"][*k]==writing[*k]))) {
                                return Err(CHANGED);
                            }
                        } else if index+1!=messages.len()||message["quoteReport"]["stage"]["id"]!=id||state!="active" {
                            return Err(INVALID);
                        }
                    }
                }
            }
            let alt=&writing["alternate"];
            let alt_owner=if alt["owner"].is_null(){Ok(owner)}else{key(&alt["owner"])};
            if let (Ok(alt_owner),Ok(id))=(alt_owner,key(&alt["id"])){
                // Alternate export creates its own ordinary receipt. A
                // reference to a quote-stage version is never such a copy.
                if load(db,alt_owner,id)?.is_some_and(|(stage,_)|stage.kind=="quote"){
                    return Err(CHANGED);
                }
            }
        }
    }
    Ok(())
}

fn load(db: &Connection, owner: &str, version: &str) -> Result<Option<(Stage,String)>> {
    db.query_row("SELECT owner,version,binding,payload,format,title,source,source_hash,body_hash,grants,selection,proof_version,kind,state FROM grouped_report_stages WHERE owner=?1 AND version=?2",
        params![owner,version],|r|Ok((Stage{owner:r.get(0)?,version:r.get(1)?,binding:r.get(2)?,payload:r.get(3)?,format:r.get(4)?,title:r.get(5)?,source:r.get(6)?,source_hash:r.get(7)?,body_hash:r.get(8)?,grants:r.get(9)?,selection:r.get(10)?,proof_version:r.get(11)?,kind:r.get(12)?},r.get(13)?)))
        .optional().map_err(|_|"studio_read")
}

fn raw_hash(text:&str)->String {
    format!("{:x}",Sha256::digest(text.as_bytes()))
}

fn tokens(stage: &Stage) -> Result<Vec<String>> {
    let value:Value=serde_json::from_str(&stage.grants).map_err(|_|INVALID)?;
    value.as_array().ok_or(INVALID)?.iter().map(|v|key(&v[0]).map(str::to_owned)).collect()
}

fn granted(db: &Connection, stage: &Stage) -> Result<bool> {
    for token in tokens(stage)? {
        let exists:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM data_grants WHERE owner=?1 AND token=?2)",params![stage.owner,token],|r|r.get(0)).map_err(|_|"studio_read")?;
        if !exists { return Ok(false); }
    }
    Ok(true)
}

fn receipt_hash(db: &Connection, stage: &Stage) -> Result<Option<String>> {
    db.query_row("SELECT receipt_hash FROM grouped_report_stages WHERE owner=?1 AND version=?2",params![stage.owner,stage.version],|r|r.get(0)).map_err(|_|"studio_read")
}

// The stage row is only created from the durable typed pending message.
// Repeated saves and interruption checkpoints retain the exact reservation.
fn register(db: &Connection, stage: &Stage) -> Result<()> {
    if let Some((old,_))=load(db,&stage.owner,&stage.version)? {
        return if old==*stage { Ok(()) } else { Err(CHANGED) };
    }
    let state=if granted(db,stage)? { "active" } else { "abandoned" };
    db.execute("INSERT INTO grouped_report_stages(owner,version,binding,payload,format,title,source,source_hash,body_hash,grants,selection,state,proof_version,kind) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14)",
        params![stage.owner,stage.version,stage.binding,stage.payload,stage.format,stage.title,stage.source,stage.source_hash,stage.body_hash,stage.grants,stage.selection,state,stage.proof_version,stage.kind]).map_err(|_|"studio_write")?;
    for token in tokens(stage)? {
        db.execute("INSERT INTO grouped_report_stage_grants(owner,version,token) VALUES(?1,?2,?3)",params![stage.owner,stage.version,token]).map_err(|_|"studio_write")?;
    }
    Ok(())
}

fn scope_current(chat: &Value, stage: &Stage) -> bool {
    report_grants(&chat["datasets"],stage.kind=="quote").ok().and_then(|v|serde_json::to_string(&v).ok()).as_deref()==Some(stage.grants.as_str()) &&
        serde_json::to_string(&current_selection(chat)).ok().as_deref()==Some(stage.selection.as_str())
}

fn retained_interruption(chat: &Value, stage: &Stage) -> bool {
    let Some(messages)=chat["messages"].as_array() else { return false; };
    let Some(last)=messages.last() else { return false; };
    if last["role"]!="assistant" || last["reportAbandoned"]==true || !last["writing"].is_null() || !last["version"].is_null() { return false; }
    let interrupted=matches!(last["state"].as_str(),Some("streaming"|"stopped"|"error"));
    let inspect=last["state"]=="done" && last["objective"]["owner"]==stage.owner && last["objective"]["phase"]=="complete" &&
        last["objective"]["steps"]==json!(["inspect"]) && messages.get(messages.len().saturating_sub(2)).is_some_and(|q|last["objective"]["request"]==q["id"]);
    (interrupted||inspect) && messages.iter().any(|m|{
        let marker=if stage.kind=="quote" { &m["pendingQuoteReport"]["stage"] } else { &m["data"]["pendingReport"]["stage"] };
        marker["id"]==stage.version&&marker["binding"]==stage.binding
    })
}

fn commit_writing(home: &Path, db: &Connection, owner: &str, chat: &Value) -> Result<()> {
    let Some(messages)=chat["messages"].as_array() else { return Ok(()); };
    let Some(answer)=messages.last() else { return Ok(()); };
    let writing=&answer["writing"];
    if writing["owner"]!=owner { return Ok(()); }
    let Ok(version)=key(&writing["id"]) else { return Ok(()); };
    let Some((stage,state))=load(db,owner,version)? else { return Ok(()); };
    if state=="committed" { return Ok(()); }
    if stage.kind=="quote" {
        if state!="active"||answer["state"]!="done"||!answer["pendingQuoteReport"].is_null()||!granted(db,&stage)?||
            !current_quote_recipe(&answer["quoteReport"])||
            quote_stage(owner,chat,&answer["quoteReport"])?!=stage||writing["format"]!=stage.format||
            writing["title"]!=stage.title||writing["officePreview"]!="exact"||
            raw_hash(text(&writing["body"],96*1024)?)!=stage.body_hash {
            return Err("studio_document_abandoned");
        }
        let scope:Value=serde_json::from_str(&stage.grants).map_err(|_|INVALID)?;
        if report_grants(&chat["datasets"],true)?!=scope{return Err("studio_document_abandoned");}
        data::validate_report_scope(db,owner,&scope)?;
        return commit_file(home,db,&stage,writing);
    }
    let question=messages.get(messages.len().checked_sub(2).ok_or(INVALID)?).ok_or(INVALID)?;
    let mut origins=messages.iter().filter(|m|m["id"]==stage.source&&m["role"]=="user"&&m["undo"]!=true);
    let origin=origins.next().ok_or(INVALID)?;
    let authored_scope=grants(&origin["datasets"])?;
    if state!="active"||!granted(db,&stage)?||answer["role"]!="assistant"||answer["state"]!="done"||
        !answer["data"]["pendingReport"].is_null()||proof_version(&answer["data"])?!=stage.proof_version||
        answer["data"]["plan"]["format"]!=stage.format||answer["data"]["version"]!=scope_version(&authored_scope)?||
        question["role"]!="user"||question["undo"]==true||
        writing["format"]!=stage.format||writing["title"]!=stage.title||raw_hash(text(&writing["body"],96*1024)?)!=stage.body_hash||
        (stage.format=="xlsx"&&writing["officePreview"]!="exact")||origins.next().is_some()||
        raw_hash(text(&origin["content"],1800)?)!=stage.source_hash||
        serde_json::to_string(&authored_scope).map_err(|_|INVALID)?!=stage.grants||
        serde_json::to_string(&selection(origin)).map_err(|_|INVALID)?!=stage.selection||
        serde_json::to_string(&grants(&question["datasets"])?).map_err(|_|INVALID)?!=stage.grants||
        serde_json::to_string(&selection(question)).map_err(|_|INVALID)?!=stage.selection||
        serde_json::to_string(&grants(&chat["datasets"])?).map_err(|_|INVALID)?!=stage.grants {
        return Err("studio_document_abandoned");
    }
    commit_file(home,db,&stage,writing)
}

fn commit_file(home:&Path,db:&Connection,stage:&Stage,writing:&Value)->Result<()> {
    let hash=receipt_hash(db,stage)?;
    let owner=&stage.owner;
    let version=&stage.version;
    let found=documents::recover_grouped_report(&home.join("documents"),owner,version,&stage.binding,&stage.format,&stage.title,hash.as_deref())?;
    if found.is_null()||["hash","bytes","name"].iter().any(|field|found[*field]!=writing[*field]) {
        return Err(CHANGED);
    }
    db.execute("UPDATE grouped_report_stages SET state='committed',last_error=NULL WHERE owner=?1 AND version=?2",params![owner,version]).map_err(|_|"studio_write")?;
    db.execute("DELETE FROM grouped_report_stage_grants WHERE owner=?1 AND version=?2",params![owner,version]).map_err(|_|"studio_write")?;
    Ok(())
}

// Called in the same journal transaction as the conversation revision. An
// unfinished checkpoint survives streaming/interrupted continuation; a
// completed result or ordinary later task releases its previous reservation.
pub(super) fn sync_journal(home: &Path, db: &Connection, owner: &str, chat: Option<&Value>) -> Result<()> {
    if let Some(chat)=chat { commit_writing(home,db,owner,chat)?; }
    let current=match chat { Some(chat)=>latest_stage(owner,chat)?,None=>None };
    if let Some(stage)=&current { register(db,stage)?; }
    let versions={
        let mut stmt=db.prepare("SELECT version FROM grouped_report_stages WHERE owner=?1 AND state='active'").map_err(|_|"studio_read")?;
        let rows=stmt.query_map([owner],|r|r.get::<_,String>(0)).map_err(|_|"studio_read")?;
        rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|_|"studio_read")?
    };
    for version in versions {
        let Some((stage,_))=load(db,owner,&version)? else { continue; };
        if committed_reference(db,&stage)? {
            // Quote files become committed only via their exact final
            // publication fence. An unexpected reference cannot bypass it.
            if stage.kind=="quote"{return Err(CHANGED);}
            db.execute("UPDATE grouped_report_stages SET state='committed',last_error=NULL WHERE owner=?1 AND version=?2",params![owner,version]).map_err(|_|"studio_write")?;
            db.execute("DELETE FROM grouped_report_stage_grants WHERE owner=?1 AND version=?2",params![owner,version]).map_err(|_|"studio_write")?;
            continue;
        }
        if chat.is_some_and(|c|scope_current(c,&stage)&&(current.as_ref()==Some(&stage)||retained_interruption(c,&stage))) && granted(db,&stage)? { continue; }
        db.execute("UPDATE grouped_report_stages SET state='abandoned' WHERE owner=?1 AND version=?2 AND state='active'",params![owner,version]).map_err(|_|"studio_write")?;
    }
    Ok(())
}

fn committed_reference(db: &Connection, stage: &Stage) -> Result<bool> {
    // A writing or other saved artifact in any durable conversation wins
    // over cleanup, including forks and alternate copies. Historical pending
    // report receipts are reservations and not committed writing references.
    db.query_row("SELECT EXISTS(SELECT 1 FROM conversations c,json_tree(c.data) j WHERE j.key='id' AND j.atom=?2
      AND (json_extract(c.data,j.path||'.owner')=?1 OR (json_extract(c.data,j.path||'.owner') IS NULL AND c.id=?1))
      AND json_type(c.data,j.path||'.hash')='text' AND instr(j.path,'.pendingReport')=0 AND instr(j.path,'.pendingQuoteReport')=0)",params![stage.owner,stage.version],|r|r.get(0)).map_err(|_|"studio_read")
}

// Bounded durable cleanup, serialized with journal commits and native staged
// publication. An invalid marker or changed artifact is kept, never swept.
pub(super) fn cleanup(home: &Path, db: &Connection) -> Result<()> {
    let pending:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM grouped_report_stages WHERE state='abandoned')",[],|r|r.get(0)).map_err(|_|"studio_read")?;
    if !pending { return Ok(()); }
    db.execute_batch("BEGIN IMMEDIATE").map_err(|_|"studio_write")?;
    let result=(|| {
        let pairs={
            let mut stmt=db.prepare("SELECT owner,version FROM grouped_report_stages WHERE state='abandoned' ORDER BY attempts,rowid LIMIT 8").map_err(|_|"studio_read")?;
            let rows=stmt.query_map([],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?))).map_err(|_|"studio_read")?;
            rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|_|"studio_read")?
        };
        for (owner,version) in pairs {
            let Some((stage,_))=load(db,&owner,&version)? else {continue;};
            let (state,error)=if committed_reference(db,&stage)? {
                if stage.kind=="quote"{("blocked",Some(CHANGED))}else{("committed",None)}
            } else {
                let hash=receipt_hash(db,&stage)?;
                match documents::discard_grouped_report(&home.join("documents"),&owner,&version,&stage.binding,&stage.format,&stage.title,hash.as_deref()) {
                    Ok(())=>("retired",None),
                    Err(e @ ("studio_document_changed"|"studio_unsafe"|"studio_document_stage"|"studio_document"))=>("blocked",Some(e)),
                    Err(e)=>("abandoned",Some(e)),
                }
            };
            db.execute("UPDATE grouped_report_stages SET state=?3,last_error=?4,attempts=attempts+1 WHERE owner=?1 AND version=?2",params![owner,version,state,error]).map_err(|_|"studio_write")?;
            if state=="retired"||state=="committed" {
                db.execute("DELETE FROM grouped_report_stage_grants WHERE owner=?1 AND version=?2",params![owner,version]).map_err(|_|"studio_write")?;
            }
        }
        Ok(())
    })();
    if result.is_ok() { db.execute_batch("COMMIT").map_err(|_|"studio_write")?; }
    else { let _=db.execute_batch("ROLLBACK"); }
    result
}

fn authorized(db: &Connection, q: &Value) -> Result<Stage> {
    let owner=key(&q["id"])?;
    let version=key(&q["version"])?;
    let binding=sha(&q["binding"])?;
    let (stage,state)=load(db,owner,version)?.ok_or(INVALID)?;
    if state!="active"||stage.binding!=binding||!granted(db,&stage)? { return Err("studio_document_abandoned"); }
    match q["op"].as_str() {
        Some("recover_staged_report") if q.as_object().is_some_and(|o|o.len()==4)=>{},
        Some("write_staged_report") if q.as_object().is_some_and(|o|o.len()==7)&&q["title"]==stage.title&&q["format"]==stage.format=>{
            let actual=hash(&json!([q["format"],q["title"],q["blocks"]]),"payload")?;
            if actual!=stage.payload { return Err(CHANGED); }
        }
        _=>return Err(INVALID),
    }
    Ok(stage)
}

pub(super) fn handle(home: &Path, q: &Value) -> Reply {
    let db=database(home)?;
    let before=authorized(&db,q)?;
    // Rendering is pure, in memory and outside the SQLite write lock. A
    // revoke or abandonment during rendering wins before any file placement.
    let bytes=if q["op"]=="write_staged_report" {
        Some(documents::prepare_grouped_report(q,before.kind=="quote"&&before.format=="docx")?)
    }else{None};
    let root=home.join("documents");
    let expected=bytes.as_ref().map(|bytes|format!("{:x}",Sha256::digest(bytes)));
    let existing=transaction(&db,|| {
        let stage=authorized(&db,q)?;
        if stage!=before { return Err(CHANGED); }
        let old=receipt_hash(&db,&stage)?;
        let found=documents::recover_grouped_report(&root,&stage.owner,&stage.version,&stage.binding,&stage.format,&stage.title,old.as_deref())?;
        // The complete receipt is pinned durably *before* the file exists.
        // If an earlier attempt left no file, its byte pin can be replaced.
        if found.is_null() {
            if let Some(hash)=&expected {
                db.execute("UPDATE grouped_report_stages SET receipt_hash=?3 WHERE owner=?1 AND version=?2",params![stage.owner,stage.version,hash]).map_err(|_|"studio_write")?;
            }
        }
        Ok(found)
    })?;
    let (Some(bytes),Some(expected))=(bytes,expected) else { return Ok(existing); };
    if !existing.is_null() { return Ok(existing); }
    // A journal commit or revoke can also intervene after the durable pin.
    // Only the still-active reservation with those exact bytes may publish.
    transaction(&db,|| {
        let stage=authorized(&db,q)?;
        if stage!=before||receipt_hash(&db,&stage)?.as_deref()!=Some(expected.as_str()) { return Err(CHANGED); }
        documents::write_grouped_report(&root,q,&stage.binding,&bytes,&expected)
    })
}

fn transaction<T>(db: &Connection, run:impl FnOnce()->Result<T>) -> Result<T> {
    db.execute_batch("BEGIN IMMEDIATE").map_err(|_|"studio_write")?;
    let result=run();
    if result.is_ok() { db.execute_batch("COMMIT").map_err(|_|"studio_write")?; }
    else { let _=db.execute_batch("ROLLBACK"); }
    result
}

#[cfg(test)]
pub(super) fn fixture_status(home: &Path, owner: &str, version: &str) -> Reply {
    let db=database(home)?;
    let status=db.query_row("SELECT state,attempts,last_error,proof_version,kind FROM grouped_report_stages WHERE owner=?1 AND version=?2",params![owner,version],
        |r|Ok(json!({"state":r.get::<_,String>(0)?,"attempts":r.get::<_,i64>(1)?,"error":r.get::<_,Option<String>>(2)?,"proofVersion":r.get::<_,i64>(3)?,"kind":r.get::<_,String>(4)?})))
        .optional().map_err(|_|"studio_read")?;
    Ok(status.unwrap_or(Value::Null))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    // Exercise the shipped migration twice on an in-memory, pre-version registry.
    // This fixture checks schema continuity independently of Office rendering.
    #[test]
    fn migrate_v1_registry_twice() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE data_grants(owner TEXT, token TEXT);
 CREATE TABLE IF NOT EXISTS grouped_report_stages(
   owner TEXT NOT NULL, version TEXT NOT NULL, binding TEXT NOT NULL, payload TEXT NOT NULL,
   format TEXT NOT NULL, title TEXT NOT NULL, source TEXT NOT NULL, source_hash TEXT NOT NULL,
   body_hash TEXT NOT NULL, grants TEXT NOT NULL,
   selection TEXT NOT NULL, state TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
   last_error TEXT, receipt_hash TEXT, PRIMARY KEY(owner,version)
 );").unwrap();
        let owner = "11".repeat(16);
        let version = "22".repeat(16);
        let binding = "33".repeat(32);
        let digest = "44".repeat(32);
        db.execute(
            "INSERT INTO grouped_report_stages
             (owner, version, binding, payload, format, title, source, source_hash,
              body_hash, grants, selection, state, receipt_hash)
             VALUES (?1, ?2, ?3, ?4, 'docx', 'Example', ?2, ?4, ?4, '[]', '[null,null]', 'active', ?4)",
            params![&owner, &version, &binding, &digest],
        ).unwrap();
        for _ in 0..2 {
            initialize(&db).unwrap();
            let (stage, state) = load(&db, &owner, &version).unwrap().unwrap();
            assert_eq!(stage.proof_version, 1);
            assert_eq!(stage.kind, "grouped");
            assert_eq!(state, "active");
            assert_eq!(stage.binding, binding);
            assert_eq!(receipt_hash(&db, &stage).unwrap().as_deref(), Some(digest.as_str()));
        }
    }

    #[test]
    #[ignore = "Uses the actual local Office writer in an isolated synthetic native journal."]
    fn abandoned_stage_preserves_cross_conversation_alternate_receipt() {
        let home = super::super::tree::Scratch::new(&std::env::temp_dir().canonicalize().unwrap()).unwrap();
        let db = database(&home.0).unwrap();
        let owner = "11".repeat(16);
        let foreign = "22".repeat(16);
        let token = "33".repeat(16);
        db.execute(
            "INSERT INTO data_grants(token,owner,path,identity) VALUES(?1,?2,'synthetic','synthetic')",
            params![token,owner],
        ).unwrap();

        // Write two genuinely marked files through the native stage handler.
        // Both share the same owner and are revoked before cleanup.
        let create = |version: String| {
            let q = json!({"op":"write_staged_report","id":owner,"version":version,
                "binding":"44".repeat(32),"format":"xlsx","title":"Synthetic reference control",
                "blocks":[{"kind":"table","text":"","exactText":true,"rows":[["Key","Value"],["001","9007199254740993"]]}]});
            let stage = Stage {
                owner: owner.clone(),version:version.clone(),binding:q["binding"].as_str().unwrap().to_owned(),
                payload:hash(&json!([q["format"],q["title"],q["blocks"]]),"payload").unwrap(),
                format:"xlsx".into(),title:q["title"].as_str().unwrap().into(),source:"55".repeat(16),
                source_hash:"66".repeat(32),body_hash:"77".repeat(32),
                grants:json!([[token,"88".repeat(32),1]]).to_string(),selection:json!([null,null]).to_string(),proof_version:1,kind:"grouped".into(),
            };
            register(&db,&stage).unwrap();
            let result=handle(&home.0,&q).unwrap();
            let receipt=json!({"id":stage.version,"owner":owner,"format":"xlsx","name":result["name"],"hash":result["hash"],"bytes":result["bytes"]});
            (stage,receipt)
        };
        let (referenced,saved)=create("99".repeat(16));
        let (unreferenced,pending)=create("aa".repeat(16));
        let save = |id:&str,chat:Value| {
            db.execute("INSERT INTO conversations(id,rev,data) VALUES(?1,1,?2)",params![id,chat.to_string()]).unwrap();
        };
        save(&owner,json!({"id":owner,"messages":[{"data":{"pendingReport":{"artifact":saved}}},
            {"data":{"pendingReport":{"artifact":pending}}}]}));
        let mut wrong_owner=pending.clone();
        wrong_owner["owner"]=json!(foreign);
        let mut ownerless=pending.clone();
        ownerless.as_object_mut().unwrap().remove("owner");
        save(&foreign,json!({"id":foreign,"messages":[
            {"writing":{"id":"bb".repeat(16),"owner":foreign,"hash":"cc".repeat(32),"alternate":saved}},
            {"writing":wrong_owner},{"writing":ownerless}
        ]}));
        assert!(committed_reference(&db,&referenced).unwrap());
        assert!(!committed_reference(&db,&unreferenced).unwrap());
        let path=|receipt:&Value|home.0.join("documents").join(&owner)
            .join(receipt["id"].as_str().unwrap()).join(receipt["name"].as_str().unwrap());
        let kept=path(&saved);
        let discarded=path(&pending);
        let before=fs::read(&kept).unwrap();
        assert!(discarded.is_file());
        db.execute("DELETE FROM data_grants WHERE token=?1",[&token]).unwrap();
        cleanup(&home.0,&db).unwrap();
        assert_eq!(load(&db,&owner,&referenced.version).unwrap().unwrap().1,"committed");
        assert_eq!(load(&db,&owner,&unreferenced.version).unwrap().unwrap().1,"retired");
        assert_eq!(fs::read(&kept).unwrap(),before);
        assert!(!discarded.parent().unwrap().exists());

        // Once a durable reference committed the file, a later deletion of
        // that reference cannot turn it back into an abandoned stage.
        db.execute("DELETE FROM conversations WHERE id=?1",[&foreign]).unwrap();
        cleanup(&home.0,&db).unwrap();
        assert_eq!(fs::read(&kept).unwrap(),before);
        assert_eq!(load(&db,&owner,&referenced.version).unwrap().unwrap().1,"committed");

    }
}
