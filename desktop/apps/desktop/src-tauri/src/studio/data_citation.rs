//! Resolve a source by its slot in the broker's checked, ordered manifest.
//! Never pass through a path, SQL, HTML, shell command or arbitrary URL.
use super::*;

fn stamp(path: &Path, file: &Value) -> Result<Value> {
    check_boundary(path)?;
    let meta = metadata(path)?;
    let id = file["id"].as_str().ok_or(INVALID)?;
    if !meta.is_file() || file["version"] != file_version(id, &meta) {
        return Err(CHANGED);
    }
    // Python checks its actual descriptor against the same object on both
    // sides of the read. Include ctime to catch a restored modification time.
    Ok(json!([
        meta.dev(),
        meta.ino(),
        meta.len(),
        meta.mtime(),
        meta.mtime_nsec(),
        meta.ctime(),
        meta.ctime_nsec()
    ]))
}

pub(in super::super) fn render(
    home: &Path,
    q: &Value,
    scan: &Scan,
    cancelled: &AtomicBool,
) -> Reply {
    check(cancelled)?;
    let target = &q["target"];
    if !q.as_object().ok_or(INVALID)?.keys().all(|key| {
        matches!(
            key.as_str(),
            "id" | "op" | "owner" | "sources" | "versions" | "target"
        )
    }) || target.as_object().ok_or(INVALID)?.len() != 4
    {
        return Err(INVALID);
    }
    let slot = target["slot"]
        .as_u64()
        .filter(|n| *n < 250_000)
        .ok_or(INVALID)? as usize;
    let file = scan.files.get(slot).ok_or(INVALID)?;
    let path = PathBuf::from(file["path"].as_str().ok_or(INVALID)?);
    let number = target["number"].as_u64().ok_or(INVALID)?;
    let offset = target["offset"].as_u64().ok_or(INVALID)?;
    let size_limit = match (target["kind"].as_str(), extension(&path).as_str()) {
        (Some("page"), "pdf") if (1..=50_000).contains(&number) && offset == 0 => 64 * MIB,
        (Some("line"), "txt" | "md" | "markdown" | "log")
            if (1..=8 * MIB).contains(&number) && offset < 8 * MIB =>
        {
            8 * MIB
        }
        _ => return Err(INVALID),
    };
    if file["bytes"].as_u64().ok_or(INVALID)? > size_limit {
        return Err(LIMIT);
    }
    let before = stamp(&path, file)?;
    let mut limits = budget(
        &json!({"threads":1,"batch":8192}),
        &hardware(),
        true,
        free(home)?,
        0,
    )?;
    limits.watchdog = 512 * MIB;
    limits.max_file_size = 0;
    limits.timeout = Duration::from_secs(15);
    // Read exactly one literal file. No work directory, writable cache,
    // database connector or persistent index is involved.
    let policy = tree::Scratch::new(Path::new("/private/tmp"))?;
    let command = launch(
        &policy.0.join("worker.sb"),
        std::slice::from_ref(&path),
        None,
        None,
        BOOT,
    )?;
    let request = json!({"op":"citation","target":target,"path":path,"stamp":before});
    let bytes = serde_json::to_vec(&request).map_err(|_| INVALID)?;
    let preview = execute(command, bytes, None, home, &limits, cancelled, &None)?;
    check(cancelled)?;
    if stamp(&path, file)? != before {
        return Err(CHANGED);
    }
    Ok(json!({"version":scan.version(),"name":file["name"],"target":target,"preview":preview}))
}

// Re-read only explicitly selected, opaque source positions. The digest is
// the saved excerpt witness, never a search expression or a supplied path.
#[derive(PartialEq)]
struct QuoteJournal {
    pending:String,
    authored_hash:String,
    saved:Vec<Value>,
}

fn journal_citations(db:&Connection,owner:&str,q:&Value,scan:&Scan)->Result<QuoteJournal> {
    let turn=key(&q["turn"]).map_err(|_|INVALID)?;
    let request=key(&q["request"]).map_err(|_|INVALID)?;
    let body:String=db.query_row("SELECT data FROM conversations WHERE id=?1",[owner],|r|r.get(0)).map_err(|_|CHANGED)?;
    let chat:Value=serde_json::from_str(&body).map_err(|_|CHANGED)?;
    let messages=chat["messages"].as_array().filter(|m|m.len()>=4).ok_or(CHANGED)?;
    let start=messages.len()-4;
    let [previous_request,previous,current,pending]=&messages[start..] else {return Err(CHANGED);};
    if chat["id"]!=owner||!chat["origin"].is_null()||chat["editBoundary"].as_u64().unwrap_or(0)>start as u64||
        previous_request["role"]!="user"||previous_request["undo"]==true||previous["role"]!="assistant"||
        previous["id"]!=turn||previous["state"]!="done"||previous["undo"]==true||
        current["id"]!=request||current["role"]!="user"||current["undo"]==true||current["mode"]=="build"||
        current["attachments"].as_array().is_some_and(|a|!a.is_empty())||pending["role"]!="assistant"||pending["state"]!="streaming" {
        return Err(CHANGED);
    }
    if current["datasetCitationRequest"]!=json!({"version":1,"prior":turn,"numbers":q["numbers"]}){
        return Err(CHANGED);
    }
    let pending=key(&pending["id"]).map_err(|_|INVALID)?.to_owned();
    let authored_hash=quote_text_hash(current["content"].as_str().ok_or(INVALID)?);
    let same_scope=|value:&Value|value.as_array().is_some_and(|refs|refs.len()==scan.refs.len()&&
        refs.iter().zip(&scan.refs).all(|(a,b)|a["id"]==b["id"]&&a["version"]==b["version"]&&a["files"]==b["files"]&&a["live"]!=true));
    if !same_scope(&previous_request["datasets"])||!same_scope(&current["datasets"])||!same_scope(&chat["datasets"]) {
        return Err(CHANGED);
    }
    let mut sources=Vec::new();
    let prior=&previous["datasetQuote"];
    if prior.is_null() {
        let data=&previous["data"];
        if data["version"]!=scan.version() {return Err(CHANGED);}
        sources=data["citations"].as_array().ok_or(CHANGED)?.clone();
    } else {
        if prior["version"]!=1||prior["owner"]!=owner||prior["sourceVersion"]!=scan.version(){return Err(CHANGED);}
        for entry in prior["quotes"].as_array().ok_or(CHANGED)? {sources.push(entry["source"].clone());}
    }
    if sources.is_empty()||sources.len()>48 {return Err(CHANGED);}
    let numbers=q["numbers"].as_array().filter(|v|!v.is_empty()&&v.len()<=4).ok_or(INVALID)?;
    let mut seen=HashSet::new();
    let saved=numbers.iter().map(|n|{
        let n=n.as_u64().filter(|n|*n>=1&&*n<=sources.len() as u64&&seen.insert(*n)).ok_or(INVALID)?;
        Ok(sources[n as usize-1].clone())
    }).collect::<Result<Vec<_>>>()?;
    Ok(QuoteJournal{pending,authored_hash,saved})
}

pub(in super::super) fn quote_text_hash(text:&str)->String {
    format!("{:x}",Sha256::digest(text.as_bytes()))
}

pub(in super::super) fn quote_receipt_hash(receipt:&Value)->Result<String> {
    let mut value=receipt.clone();
    value.sort_all_objects();
    Ok(format!("{:x}",Sha256::digest(serde_json::to_vec(&value).map_err(|_|INVALID)?)))
}

pub(in super::super) fn quote_now()->Result<u64>{
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d|d.as_secs()).map_err(|_|UNAVAILABLE)
}

// Issued only after the actual quote worker and the broker's common source
// postflight succeed. The journal consumes this exact receipt once; an
// interruption can leave at most one short-lived proof per conversation.
pub(in super::super) fn issue_quote(db:&Connection,owner:&str,q:&Value,scan:&Scan,answer:&Value)->Reply {
    let tx=db.unchecked_transaction().map_err(|_|DISK)?;
    let now=quote_now()?;
    tx.execute("DELETE FROM data_quote_proofs WHERE owner=?1 OR expires<=?2",params![owner,now]).map_err(|_|DISK)?;
    let context=journal_citations(&tx,owner,q,scan)?;
    for grant in &scan.refs{
        let id=key(&grant["id"]).map_err(|_|INVALID)?;
        let active:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM data_grants WHERE owner=?1 AND token=?2)",
            params![owner,id],|r|r.get(0)).map_err(|_|DISK)?;
        if !active{return Err(EXPIRED);}
    }
    let result=answer["quotes"].as_array().ok_or(INVALID)?;
    let numbers=q["numbers"].as_array().ok_or(INVALID)?;
    if result.len()!=numbers.len()||result.len()!=context.saved.len(){return Err(CHANGED);}
    let mut quotes=Vec::new();
    for ((quote,number),saved) in result.iter().zip(numbers).zip(&context.saved){
        let target=&quote["target"];
        let mut source=json!({"id":saved["id"],"name":quote["name"],"location":target["location"],"text":quote["text"],
            "section":target["section"],"passage":target["passage"]});
        if target["ocr"]==true{source["ocr"]=json!(true);}
        if source["text"]!=saved["text"]||source["name"]!=saved["name"]||source["location"]!=saved["location"]||
            source["section"]!=saved["section"]||source["passage"]!=saved["passage"]||(source["ocr"]==true)!=(saved["ocr"]==true){
            return Err(CHANGED);
        }
        quotes.push(json!({"previous":number,"source":source}));
    }
    let proof=token();
    let prior=key(&q["turn"]).map_err(|_|INVALID)?;
    let request=key(&q["request"]).map_err(|_|INVALID)?;
    let receipt=json!({"version":1,"owner":owner,"sourceVersion":scan.version(),"prior":prior,"quotes":quotes,"proof":proof});
    let scope=serde_json::to_string(&scan.refs).map_err(|_|INVALID)?;
    tx.execute("INSERT INTO data_quote_proofs(token,owner,pending,request,prior,authored_hash,scope,receipt_hash,expires)
        VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",
        params![proof,owner,context.pending,request,prior,context.authored_hash,scope,quote_receipt_hash(&receipt)?,now+300]).map_err(|_|DISK)?;
    tx.commit().map_err(|_|DISK)?;
    Ok(receipt)
}

pub(in super::super) fn quotes(
    home: &Path,
    db:&Connection,
    owner:&str,
    q: &Value,
    scan: &Scan,
    cancelled: &AtomicBool,
) -> Reply {
    check(cancelled)?;
    if !q.as_object().ok_or(INVALID)?.keys().all(|key| {
        matches!(key.as_str(),"id"|"op"|"owner"|"sources"|"versions"|"targets"|"turn"|"request"|"numbers")
    }) { return Err(INVALID); }
    let targets=q["targets"].as_array().filter(|v|!v.is_empty()&&v.len()<=4).ok_or(INVALID)?;
    let context=journal_citations(db,owner,q,scan)?;
    if context.saved.len()!=targets.len(){return Err(INVALID);}
    let mut roots=Vec::new();
    let mut bindings=Vec::new();
    let mut seen=HashSet::new();
    let mut total=0u64;
    for (target,citation) in targets.iter().zip(&context.saved) {
        if !target.as_object().is_some_and(|o|o.len()==7&&o.keys().all(|k|
            matches!(k.as_str(),"slot"|"location"|"section"|"passage"|"length"|"hash"|"ocr"))) {
            return Err(INVALID);
        }
        let slot=target["slot"].as_u64().filter(|n|*n<250_000).ok_or(INVALID)? as usize;
        let passage=target["passage"].as_u64().filter(|n|(1..=1_000_000).contains(n)).ok_or(INVALID)?;
        let section=target["section"].as_u64().filter(|n|(1..=passage).contains(n)).ok_or(INVALID)?;
        let location=target["location"].as_str().filter(|s|!s.is_empty()&&s.len()<=120&&!s.chars().any(char::is_control)).ok_or(INVALID)?;
        let hash=target["hash"].as_str().filter(|s|s.len()==64&&s.bytes().all(|b|b.is_ascii_hexdigit()&&!b.is_ascii_uppercase())).ok_or(INVALID)?;
        let length=target["length"].as_u64().filter(|n|(1..=600).contains(n)).ok_or(INVALID)?;
        let ocr=target["ocr"].as_bool().ok_or(INVALID)?;
        if !seen.insert((slot,passage,section,location,hash,length,ocr)) { return Err(INVALID); }
        let file=scan.files.get(slot).ok_or(INVALID)?;
        let prior=citation["text"].as_str().ok_or(CHANGED)?;
        if citation["id"]!=format!("t{slot}")||citation["name"]!=file["name"]||
            citation["location"]!=location||citation["section"]!=section||citation["passage"]!=passage||
            (citation["ocr"]==true)!=ocr||prior.chars().count() as u64!=length||
            format!("{:x}",Sha256::digest(prior.as_bytes()))!=hash { return Err(CHANGED); }
        let path=PathBuf::from(file["path"].as_str().ok_or(INVALID)?);
        let kind=extension(&path);
        let limit=match kind.as_str() {
            "pdf" => 64*MIB,
            "docx"|"pptx" => 32*MIB,
            "eml"|"html"|"htm" => 16*MIB,
            "txt"|"log"|"md"|"markdown" => 8*MIB,
            _=>return Err(INVALID),
        };
        if ocr&&kind!="pdf" { return Err(INVALID); }
        let bytes=file["bytes"].as_u64().filter(|n|*n>0&&*n<=limit).ok_or(LIMIT)?;
        if !roots.contains(&path) {
            total=total.checked_add(bytes).filter(|n|*n<=64*MIB).ok_or(LIMIT)?;
            roots.push(path.clone());
        }
        let before=stamp(&path,file)?;
        bindings.push(json!({"target":target,"path":path,"stamp":before}));
    }
    let mut limits=budget(&json!({"threads":1,"batch":8192}),&hardware(),true,free(home)?,0)?;
    limits.watchdog=512*MIB;
    limits.max_file_size=0;
    limits.timeout=Duration::from_secs(30);
    let policy=tree::Scratch::new(Path::new("/private/tmp"))?;
    let command=launch(&policy.0.join("worker.sb"),&roots,None,None,BOOT)?;
    let bytes=serde_json::to_vec(&json!({"op":"citation_quotes","bindings":bindings})).map_err(|_|INVALID)?;
    let result=execute(command,bytes,None,home,&limits,cancelled,&None)?;
    let quotes=result["quotes"].as_array().filter(|v|v.len()==targets.len()).ok_or(INVALID)?;
    let mut answer=Vec::new();
    for ((target,binding),quote) in targets.iter().zip(&bindings).zip(quotes) {
        let slot=target["slot"].as_u64().ok_or(INVALID)? as usize;
        let file=scan.files.get(slot).ok_or(INVALID)?;
        let path=PathBuf::from(file["path"].as_str().ok_or(INVALID)?);
        if stamp(&path,file)?!=binding["stamp"]||quote["target"]!=*target { return Err(CHANGED); }
        let text=quote["text"].as_str().filter(|s|s.chars().count() as u64==target["length"].as_u64().unwrap_or(0)).ok_or(INVALID)?;
        if format!("{:x}",Sha256::digest(text.as_bytes()))!=target["hash"].as_str().ok_or(INVALID)? { return Err(CHANGED); }
        answer.push(json!({"target":target,"name":file["name"],"text":text}));
    }
    check(cancelled)?;
    if journal_citations(db,owner,q,scan)?!=context {return Err(CHANGED);}
    Ok(json!({"version":scan.version(),"quotes":answer}))
}
