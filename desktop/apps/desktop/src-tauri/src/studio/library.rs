// Read-only sharing is a reference to one note, never a copy, an ambient
// recall permission, a project file grant or a model instruction.
use super::{key, Connection, Reply, Result};
use rusqlite::params;
use serde_json::{json, Value};
use std::collections::BTreeSet;

pub(super) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS library_notes(
 note TEXT PRIMARY KEY, owner TEXT NOT NULL, title TEXT NOT NULL,
 body TEXT NOT NULL, created INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS library_owner ON library_notes(owner,created);
CREATE TABLE IF NOT EXISTS library_readers(
 note TEXT NOT NULL, reader TEXT NOT NULL, PRIMARY KEY(note,reader));
CREATE INDEX IF NOT EXISTS library_recipient ON library_readers(reader,note);
CREATE TABLE IF NOT EXISTS library_access(
 note TEXT NOT NULL,reader TEXT NOT NULL,token TEXT NOT NULL,
 PRIMARY KEY(note,reader));
CREATE INDEX IF NOT EXISTS library_access_reader ON library_access(reader,note);
CREATE TABLE IF NOT EXISTS library_answers(
 answer TEXT PRIMARY KEY,reader TEXT NOT NULL,body TEXT NOT NULL,
 mode TEXT NOT NULL,matched INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS library_answer_reader ON library_answers(reader);
CREATE TABLE IF NOT EXISTS library_answer_sources(
 answer TEXT NOT NULL,position INTEGER NOT NULL,note TEXT NOT NULL,token TEXT NOT NULL,quote TEXT NOT NULL,
 PRIMARY KEY(answer,position));
CREATE INDEX IF NOT EXISTS library_source_access ON library_answer_sources(note,token,answer);
CREATE TABLE IF NOT EXISTS library_answer_selection(
 answer TEXT PRIMARY KEY,selection TEXT NOT NULL);
CREATE TRIGGER IF NOT EXISTS library_selection_remove AFTER DELETE ON library_answers
BEGIN DELETE FROM library_answer_selection WHERE answer=old.answer; END;
CREATE TRIGGER IF NOT EXISTS library_answer_remove AFTER DELETE ON library_answers
BEGIN DELETE FROM library_answer_sources WHERE answer=old.answer; END;
CREATE TRIGGER IF NOT EXISTS library_access_remove AFTER DELETE ON library_access
BEGIN DELETE FROM library_answers WHERE answer IN (
 SELECT answer FROM library_answer_sources WHERE note=old.note AND token=old.token); END;
CREATE TRIGGER IF NOT EXISTS library_reader_remove AFTER DELETE ON library_readers
BEGIN DELETE FROM library_access WHERE note=old.note AND reader=old.reader; END;
CREATE TRIGGER IF NOT EXISTS library_note_access_remove AFTER DELETE ON library_notes
BEGIN DELETE FROM library_access WHERE note=old.note; END;
CREATE TRIGGER IF NOT EXISTS library_answer_expire AFTER DELETE ON conversations
BEGIN DELETE FROM library_answers WHERE reader=old.id;
 DELETE FROM library_access WHERE reader=old.id; END;
CREATE TRIGGER IF NOT EXISTS library_remove AFTER DELETE ON library_notes
BEGIN DELETE FROM library_readers WHERE note=old.note; END;
CREATE TRIGGER IF NOT EXISTS library_expire AFTER DELETE ON conversations
BEGIN
 DELETE FROM library_notes WHERE owner=old.id;
 DELETE FROM library_readers WHERE reader=old.id;
END;
";

fn exists(db: &Connection, id: &str) -> Result<()> {
    db.query_row("SELECT 1 FROM conversations WHERE id=?1", [id], |_| Ok(()))
        .map_err(|_| "library_expired")
}

fn text(value: &Value, max: usize) -> Result<&str> {
    value
        .as_str()
        .map(str::trim)
        .filter(|s| {
            !s.is_empty()
                && s.len() <= max
                && !s.chars().any(|c| c.is_control() && c != '\n' && c != '\t')
        })
        .ok_or("library_invalid")
}

const MATCH_LIMIT: usize = 6;
const NOTE_BUDGET: usize = 12 * 1024;

#[derive(PartialEq, Eq)]
struct Note {
    id: String,
    owner: String,
    title: String,
    body: String,
    created: i64,
}

fn note(row: &rusqlite::Row<'_>) -> rusqlite::Result<Note> {
    Ok(Note {
        id: row.get(0)?,
        owner: row.get(1)?,
        title: row.get(2)?,
        body: row.get(3)?,
        created: row.get(4)?,
    })
}

fn visible(n: &Note) -> Value {
    json!({"id":n.id,"owner":n.owner,"title":n.title,"body":n.body,"created":n.created})
}

const ALLOWED: &str =
    "n.owner=?1 OR EXISTS(SELECT 1 FROM library_readers r WHERE r.note=n.note AND r.reader=?1)";

fn words(s: &str) -> BTreeSet<String> {
    s.split(|c: char| !c.is_alphanumeric())
        .filter_map(|word| {
            let word = word.to_lowercase();
            (word.chars().count() >= 2
                && !matches!(
                    word.as_str(),
                    "what"
                        | "which"
                        | "who"
                        | "when"
                        | "where"
                        | "how"
                        | "the"
                        | "for"
                        | "from"
                        | "about"
                        | "are"
                        | "was"
                        | "were"
                        | "is"
                        | "do"
                        | "does"
                        | "of"
                        | "in"
                        | "me"
                        | "my"
                        | "to"
                        | "and"
                        | "please"
                        | "tell"
                        | "explain"
                        | "מה"
                        | "מי"
                        | "מתי"
                        | "איך"
                        | "איפה"
                        | "על"
                        | "את"
                        | "של"
                        | "עם"
                        | "זה"
                        | "האם"
                        | "לפי"
                        | "תסביר"
                        | "בבקשה"
                ))
            .then_some(word)
        })
        .collect()
}

fn normalized_title(s: &str) -> String {
    s.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

// A binding is issued only to the current reader. Grant revocation, note
// deletion and conversation deletion remove it in the same transaction.
fn issue(db: &Connection, reader: &str, id: &str) -> Result<String> {
    db.execute("INSERT OR IGNORE INTO library_access(note,reader,token) VALUES(?1,?2,lower(hex(randomblob(16))))",
        params![id,reader]).map_err(|_|"studio_write")?;
    db.query_row(
        "SELECT token FROM library_access WHERE note=?1 AND reader=?2",
        params![id, reader],
        |r| r.get(0),
    )
    .map_err(|_| "library_expired")
}

fn bound_note(db: &Connection, reader: &str, id: &str, token: &str) -> Result<Note> {
    db.query_row(
        &format!(
            "SELECT n.note,n.owner,n.title,n.body,n.created FROM library_notes n
        JOIN library_access a ON a.note=n.note AND a.reader=?1 AND a.token=?3
        WHERE n.note=?2 AND ({ALLOWED})"
        ),
        params![reader, id, token],
        note,
    )
    .map_err(|_| "library_expired")
}

fn find(db: &Connection, reader: &str, q: &Value) -> Reply {
    let query = text(&q["query"], 1024)?;
    let exact = q["exact"].as_bool().ok_or("library_invalid")?;
    let mut terms = vec![words(query)];
    if let Some(alternatives) = q.get("alternatives") {
        let alternatives = alternatives
            .as_array()
            .filter(|v| v.len() <= 2)
            .ok_or("library_invalid")?;
        if exact && !alternatives.is_empty() {
            return Err("library_invalid");
        }
        for alternative in alternatives {
            let words = words(text(alternative, 256)?);
            // A model phrase may contain only stop words, or split into
            // too many lexical terms. Keep the authored query usable.
            if words.is_empty() || words.len() > 12 {
                continue;
            }
            if !terms.contains(&words) {
                terms.push(words);
            }
        }
    }
    let expanded = terms.len() > 1;
    let mut stmt = db
        .prepare(&format!(
            "SELECT n.note,n.owner,n.title,n.body,n.created FROM library_notes n
        WHERE {ALLOWED}"
        ))
        .map_err(|_| "studio_read")?;
    let rows = stmt.query_map([reader], note).map_err(|_| "studio_read")?;
    let title = normalized_title(query);
    let mut ranked = Vec::new();
    for row in rows {
        let n = row.map_err(|_| "studio_read")?;
        let (score, primary) = if exact {
            let equal = usize::from(normalized_title(&n.title) == title);
            (equal, equal)
        } else {
            let heading = words(&n.title);
            let body = words(&n.body);
            let score = |variant: &BTreeSet<String>| -> usize {
                variant
                    .iter()
                    .map(|term| {
                        3 * usize::from(heading.contains(term)) + usize::from(body.contains(term))
                    })
                    .sum()
            };
            // Equivalent translated terms do not increase a note's score
            // by appearing in more than one query.
            let primary = score(&terms[0]);
            (terms.iter().map(score).max().unwrap_or(0), primary)
        };
        if score > 0 {
            ranked.push((score, primary, n));
        }
    }
    ranked.sort_by(|a, b| {
        b.0.cmp(&a.0)
            .then_with(|| b.1.cmp(&a.1))
            .then_with(|| b.2.created.cmp(&a.2.created))
            .then_with(|| a.2.id.cmp(&b.2.id))
    });
    let matched = ranked.len();
    let mut selected = Vec::new();
    let mut bytes = 0;
    for (_, _, n) in ranked.into_iter().take(MATCH_LIMIT) {
        bytes += n.body.len() + n.title.len();
        if bytes > NOTE_BUDGET {
            break;
        }
        let token = issue(db, reader, &n.id)?;
        let mut row = visible(&n);
        row["token"] = json!(token);
        selected.push(row);
    }
    Ok(json!({"notes":selected,"matched":matched,
        "selection":if expanded {"expanded"} else {"literal"}}))
}

struct BoundSource {
    note: Note,
    token: String,
    quote: String,
}

// The source set is read using its original access tokens. A revoked
// source, even if granted again with a new token, expires the whole set.
fn answer_sources(db: &Connection, reader: &str, answer: &str) -> Result<Vec<BoundSource>> {
    db.query_row(
        "SELECT 1 FROM library_answers WHERE answer=?1 AND reader=?2",
        params![answer, reader],
        |_| Ok(()),
    )
    .map_err(|_| "library_expired")?;
    let mut stmt = db
        .prepare(
            "SELECT note,token,quote FROM library_answer_sources WHERE answer=?1 ORDER BY position",
        )
        .map_err(|_| "studio_read")?;
    let rows = stmt
        .query_map([answer], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
            ))
        })
        .map_err(|_| "studio_read")?;
    let mut sources = Vec::new();
    for row in rows {
        let (id, token, quote) = row.map_err(|_| "studio_read")?;
        let n = bound_note(db, reader, &id, &token)?;
        if !quote.is_empty() && !n.body.contains(&quote) {
            return Err("library_expired");
        }
        sources.push(BoundSource {
            note: n,
            token,
            quote,
        });
    }
    if sources.is_empty() || sources.len() > MATCH_LIMIT {
        return Err("library_expired");
    }
    Ok(sources)
}

// A continuation must come from the reader's adjacent completed answer
// in the journal. The current library question and its pending assistant
// placeholder may already have been saved, or the journal may still be
// at the preceding completed answer.
fn linked_prior(db: &Connection, reader: &str, answer: &str) -> Result<()> {
    db.query_row(
        "SELECT 1 FROM conversations c JOIN json_each(c.data,'$.messages') m
        WHERE c.id=?1 AND json_extract(m.value,'$.libraryAnswer')=?2
        AND json_extract(m.value,'$.role')='assistant' AND json_extract(m.value,'$.state')='done'
        AND (
          m.key=json_array_length(c.data,'$.messages')-1
          OR (m.key=json_array_length(c.data,'$.messages')-2
            AND json_extract(c.data,'$.messages[#-1].role')='user'
            AND json_extract(c.data,'$.messages[#-1].libraryRequest')=1)
          OR (m.key=json_array_length(c.data,'$.messages')-3
            AND json_extract(c.data,'$.messages[#-2].role')='user'
            AND json_extract(c.data,'$.messages[#-2].libraryRequest')=1
            AND json_extract(c.data,'$.messages[#-1].role')='assistant'
            AND json_extract(c.data,'$.messages[#-1].state')='streaming')
        )",
        params![reader, answer],
        |_| Ok(()),
    )
    .map_err(|_| "library_expired")
}

fn continue_answer(db: &Connection, reader: &str, answer: &str) -> Reply {
    linked_prior(db, reader, answer)?;
    let sources = answer_sources(db, reader, answer)?;
    let notes = sources
        .iter()
        .map(|source| {
            let mut row = visible(&source.note);
            row["token"] = json!(source.token);
            row
        })
        .collect::<Vec<_>>();
    Ok(json!({"matched":notes.len(),"notes":notes,"selection":"followup"}))
}

fn recheck_notes(db: &Connection, reader: &str, q: &Value) -> Reply {
    let sources = q["sources"]
        .as_array()
        .filter(|v| !v.is_empty() && v.len() <= MATCH_LIMIT)
        .ok_or("library_invalid")?;
    let mut seen = BTreeSet::new();
    let mut bindings = Vec::new();
    let mut notes = Vec::new();
    for source in sources {
        let id = key(&source["id"])?;
        let token = key(&source["token"])?;
        if !seen.insert(id) {
            return Err("library_invalid");
        }
        let n = bound_note(db, reader, id, token)?;
        let mut row = visible(&n);
        row["token"] = json!(token);
        notes.push(row);
        bindings.push((id, token));
    }
    if let Some(prior) = q.get("prior") {
        let prior = key(prior)?;
        linked_prior(db, reader, prior)?;
        let previous = answer_sources(db, reader, prior)?;
        if previous.len() != bindings.len()
            || previous
                .iter()
                .zip(&bindings)
                .any(|(a, (id, token))| a.note.id != *id || a.token != *token)
        {
            return Err("library_expired");
        }
    }
    Ok(json!({"notes":notes,"matched":notes.len()}))
}

fn save_answer(db: &Connection, reader: &str, q: &Value) -> Reply {
    let answer = key(&q["answer"])?;
    let body = text(&q["body"], 24 * 1024)?;
    let mode = q["mode"]
        .as_str()
        .filter(|v| matches!(*v, "evidence" | "synthesis"))
        .ok_or("library_invalid")?;
    let sources = q["sources"]
        .as_array()
        .filter(|v| !v.is_empty() && v.len() <= MATCH_LIMIT)
        .ok_or("library_invalid")?;
    let matched = q["matched"]
        .as_u64()
        .filter(|v| *v >= sources.len() as u64 && *v <= 512)
        .ok_or("library_invalid")?;
    let selection = q
        .get("selection")
        .map_or(Some("literal"), Value::as_str)
        .filter(|v| matches!(*v, "literal" | "expanded" | "followup"))
        .ok_or("library_invalid")?;
    let mut seen = BTreeSet::new();
    let mut bindings = Vec::new();
    for source in sources {
        let id = key(&source["id"])?;
        let token = key(&source["token"])?;
        if !seen.insert(id) {
            return Err("library_invalid");
        }
        let n = bound_note(db, reader, id, token)?;
        let quote = source["quote"].as_str().unwrap_or("");
        if quote.len() > 4096 || (!quote.is_empty() && !n.body.contains(quote)) {
            return Err("library_invalid");
        }
        bindings.push((id, token, quote));
    }
    if mode == "synthesis" && !bindings.iter().any(|(_, _, quote)| !quote.is_empty()) {
        return Err("library_invalid");
    }
    if selection == "followup" {
        let prior = key(&q["prior"])?;
        linked_prior(db, reader, prior)?;
        let original = answer_sources(db, reader, prior)?;
        if original.len() != bindings.len()
            || matched != bindings.len() as u64
            || original
                .iter()
                .zip(&bindings)
                .any(|(source, (id, token, _))| source.note.id != *id || source.token != *token)
        {
            return Err("library_invalid");
        }
    } else if q.get("prior").is_some() {
        return Err("library_invalid");
    }
    db.execute(
        "INSERT INTO library_answers VALUES(?1,?2,?3,?4,?5)",
        params![answer, reader, body, mode, matched as i64],
    )
    .map_err(|_| "studio_write")?;
    if selection != "literal" {
        db.execute(
            "INSERT INTO library_answer_selection VALUES(?1,?2)",
            params![answer, selection],
        )
        .map_err(|_| "studio_write")?;
    }
    for (position, (id, token, quote)) in bindings.into_iter().enumerate() {
        db.execute(
            "INSERT INTO library_answer_sources VALUES(?1,?2,?3,?4,?5)",
            params![answer, position, id, token, quote],
        )
        .map_err(|_| "studio_write")?;
    }
    Ok(json!({"id":answer}))
}

fn read_answer(db: &Connection, reader: &str, answer: &str) -> Reply {
    let (body, mode, matched, selection): (String, String, i64, String) = db
        .query_row(
            "SELECT a.body,a.mode,a.matched,coalesce(s.selection,'literal')
             FROM library_answers a LEFT JOIN library_answer_selection s ON s.answer=a.answer
             WHERE a.answer=?1 AND a.reader=?2",
            params![answer, reader],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .map_err(|_| "library_expired")?;
    let sources = answer_sources(db, reader, answer)?
        .into_iter()
        .map(|source| {
            let mut row = visible(&source.note);
            row["quote"] = json!(source.quote);
            row
        })
        .collect::<Vec<_>>();
    Ok(json!({"body":body,"mode":mode,"matched":matched,"sources":sources,"selection":selection}))
}

// The journal retains IDs alone. A removed/replaced turn also removes its
// derived private answer, in the journal's own transaction.
pub(super) fn prune_answers(db: &Connection, reader: &str) -> Result<()> {
    db.execute(
        "DELETE FROM library_answers WHERE reader=?1 AND answer NOT IN (
        SELECT json_extract(m.value,'$.libraryAnswer') FROM conversations c JOIN json_each(c.data,'$.messages') m
        WHERE c.id=?1 AND json_type(m.value,'$.libraryAnswer')='text'
        AND json_extract(m.value,'$.role')='assistant' AND json_extract(m.value,'$.state')='done')",
        [reader],
    )
    .map_err(|_| "studio_write")?;
    Ok(())
}

pub(super) fn handle(db: &mut Connection, q: &Value) -> Reply {
    let owner = key(&q["owner"])?;
    let op = q["op"].as_str().ok_or("library_invalid")?;
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|_| "studio_write")?;
    exists(&tx, owner)?;
    if op == "library_find" || op == "library_answer_put" {
        let result = if op == "library_find" {
            find(&tx, owner, q)?
        } else {
            save_answer(&tx, owner, q)?
        };
        tx.commit().map_err(|_| "studio_write")?;
        return Ok(result);
    }
    if op == "library_answer_get" {
        return read_answer(&tx, owner, key(&q["answer"])?);
    }
    if op == "library_answer_continue" {
        return continue_answer(&tx, owner, key(&q["answer"])?);
    }
    if op == "library_recheck" {
        return recheck_notes(&tx, owner, q);
    }
    if op == "library_available" {
        let available: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM library_notes WHERE owner=?1)
             OR EXISTS(SELECT 1 FROM library_readers r JOIN library_notes n
                ON n.note=r.note WHERE r.reader=?1)",
                [owner],
                |row| row.get(0),
            )
            .map_err(|_| "studio_read")?;
        return Ok(json!({"available":available}));
    }
    if op == "library_list" {
        let mut stmt=tx.prepare(
          "SELECT n.note,n.owner,n.title,n.body,n.created,
            CASE WHEN n.owner=?1 THEN (SELECT group_concat(reader) FROM library_readers WHERE note=n.note) END
           FROM library_notes n WHERE n.owner=?1 OR EXISTS(
             SELECT 1 FROM library_readers r WHERE r.note=n.note AND r.reader=?1)
           ORDER BY n.created DESC,n.note").map_err(|_|"studio_read")?;
        let rows = stmt
            .query_map([owner], |r| {
                let readers: Option<String> = r.get(5)?;
                let grants = readers
                    .as_deref()
                    .map(|v| v.split(',').collect::<Vec<_>>())
                    .unwrap_or_default();
                Ok(
                    json!({"id":r.get::<_,String>(0)?,"owner":r.get::<_,String>(1)?,
             "title":r.get::<_,String>(2)?,"body":r.get::<_,String>(3)?,
             "created":r.get::<_,i64>(4)?,"readers":grants}),
                )
            })
            .map_err(|_| "studio_read")?;
        return rows
            .collect::<rusqlite::Result<Vec<_>>>()
            .map(Value::Array)
            .map_err(|_| "studio_read");
    }
    let note = key(&q["note"])?;
    if op == "library_add" {
        let label = text(&q["title"], 256)?;
        let body = text(&q["body"], 4096)?;
        let amount: i64 = tx
            .query_row(
                "SELECT count(*) FROM library_notes WHERE owner=?1",
                [owner],
                |r| r.get(0),
            )
            .map_err(|_| "studio_read")?;
        if amount >= 256 {
            return Err("library_limit");
        }
        tx.execute(
            "INSERT INTO library_notes VALUES(?1,?2,?3,?4,unixepoch())",
            params![note, owner, label, body],
        )
        .map_err(|_| "studio_write")?;
    } else {
        tx.query_row(
            "SELECT 1 FROM library_notes WHERE note=?1 AND owner=?2",
            params![note, owner],
            |_| Ok(()),
        )
        .map_err(|_| "library_expired")?;
        match op {
            "library_delete" => {
                tx.execute("DELETE FROM library_notes WHERE note=?1", [note])
                    .map_err(|_| "studio_write")?;
            }
            "library_grant" | "library_revoke" => {
                let reader = key(&q["reader"])?;
                if reader == owner {
                    return Err("library_invalid");
                }
                if op == "library_grant" {
                    exists(&tx, reader)?;
                    let count: i64 = tx
                        .query_row(
                            "SELECT count(*) FROM library_readers WHERE reader=?1",
                            [reader],
                            |r| r.get(0),
                        )
                        .map_err(|_| "studio_read")?;
                    if count >= 256 {
                        return Err("library_limit");
                    }
                    tx.execute(
                        "INSERT OR IGNORE INTO library_readers VALUES(?1,?2)",
                        params![note, reader],
                    )
                    .map_err(|_| "studio_write")?;
                } else {
                    tx.execute(
                        "DELETE FROM library_readers WHERE note=?1 AND reader=?2",
                        params![note, reader],
                    )
                    .map_err(|_| "studio_write")?;
                }
            }
            _ => return Err("library_invalid"),
        }
    }
    tx.commit().map_err(|_| "studio_write")?;
    Ok(Value::Null)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sharing_is_read_only_and_deleted_in_the_same_transaction() {
        let mut db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE conversations(id TEXT PRIMARY KEY);")
            .unwrap();
        db.execute_batch(SCHEMA).unwrap();
        db.execute_batch(SCHEMA).unwrap();
        let owner = "a".repeat(32);
        let peer = "b".repeat(32);
        let other = "c".repeat(32);
        let note = "d".repeat(32);
        for id in [&owner, &peer, &other] {
            db.execute("INSERT INTO conversations VALUES(?1)", [id])
                .unwrap();
        }
        let read = |who: &str| json!({"op":"library_list","owner":who});
        let available = |who: &str| json!({"op":"library_available","owner":who});
        let add = json!({"op":"library_add","owner":owner,"note":note,"title":"הגדרה","body":"local definition"});
        let share =
            |op: &str, reader: &str| json!({"op":op,"owner":owner,"note":note,"reader":reader});
        assert_eq!(handle(&mut db, &available(&owner)).unwrap(), json!({"available":false}));
        handle(&mut db, &add).unwrap();
        assert_eq!(handle(&mut db, &available(&owner)).unwrap(), json!({"available":true}));
        assert_eq!(handle(&mut db, &available(&peer)).unwrap(), json!({"available":false}));
        assert_eq!(handle(&mut db, &read(&peer)).unwrap(), json!([]));
        for id in [&peer, &other] {
            handle(&mut db, &share("library_grant", id)).unwrap();
        }
        assert_eq!(handle(&mut db, &available(&peer)).unwrap(), json!({"available":true}));
        assert_eq!(
            handle(&mut db, &read(&peer)).unwrap()[0]["readers"],
            json!([])
        );
        assert_eq!(handle(&mut db, &read(&peer)).unwrap()[0]["title"], "הגדרה");
        for op in ["library_delete", "library_grant", "library_revoke"] {
            assert!(handle(
                &mut db,
                &json!({"owner":peer,"note":note,"op":op,"reader":other})
            )
            .is_err());
        }
        handle(&mut db, &share("library_revoke", &peer)).unwrap();
        assert_eq!(handle(&mut db, &available(&peer)).unwrap(), json!({"available":false}));
        assert_eq!(handle(&mut db, &read(&peer)).unwrap(), json!([]));
        assert_eq!(
            handle(&mut db, &read(&other)).unwrap()[0]["body"],
            "local definition"
        );
        db.execute("DELETE FROM conversations WHERE id=?1", [&owner])
            .unwrap();
        assert_eq!(handle(&mut db, &available(&other)).unwrap(), json!({"available":false}));
        assert!(handle(&mut db, &available(&owner)).is_err());
        assert_eq!(handle(&mut db, &read(&other)).unwrap(), json!([]));
        assert!(handle(&mut db, &add).is_err());
    }

    #[test]
    fn answer_bindings_are_scoped_and_revoked_even_after_access_is_granted_again() {
        let mut db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE conversations(id TEXT PRIMARY KEY,data TEXT NOT NULL);")
            .unwrap();
        db.execute_batch(SCHEMA).unwrap();
        let a = "a".repeat(32);
        let b = "b".repeat(32);
        let c = "c".repeat(32);
        let first = "d".repeat(32);
        let second = "e".repeat(32);
        let private = "f".repeat(32);
        for id in [&a, &b, &c] {
            db.execute(
                "INSERT INTO conversations VALUES(?1,'{\"messages\":[]}')",
                [id],
            )
            .unwrap();
        }
        for (owner, id, title, body) in [
            (&a, &first, "Delivery policy", "At least 3 working days."),
            (
                &b,
                &second,
                "Delivery exception",
                "Collect in person first.",
            ),
            (
                &c,
                &private,
                "Delivery policy",
                "Private record never authorized.",
            ),
        ] {
            handle(
                &mut db,
                &json!({"op":"library_add","owner":owner,"note":id,"title":title,"body":body}),
            )
            .unwrap();
        }
        let change = |db: &mut Connection, op: &str| {
            handle(db, &json!({"op":op,"owner":a,"note":first,"reader":b}))
        };
        let find = |db: &mut Connection, owner: &str, exact: bool| {
            handle(
                db,
                &json!({"op":"library_find","owner":owner,
            "query":"Delivery policy","exact":exact}),
            )
            .unwrap()
        };
        assert_eq!(find(&mut db, &b, true)["matched"], 0);
        change(&mut db, "library_grant").unwrap();
        let found = find(&mut db, &b, false);
        assert_eq!(found["matched"], 2);
        assert!(!found.to_string().contains("Private record"));
        let exact = find(&mut db, &b, true);
        assert_eq!(exact["matched"], 1);
        let source = &exact["notes"][0];
        let old_token = source["token"].clone();
        let bindings = found["notes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|n| json!({"id":n["id"],"token":n["token"],"quote":n["body"]}))
            .collect::<Vec<_>>();
        let answer = "1".repeat(32);
        let save = json!({"op":"library_answer_put","owner":b,"answer":answer,"body":"At least 3 working days. [S1]","mode":"synthesis","matched":2,"sources":bindings});
        let mut bad_quote = save.clone();
        bad_quote["sources"][0]["quote"] = json!("A fabricated quotation");
        assert_eq!(handle(&mut db, &bad_quote), Err("library_invalid"));
        let mut foreign = save.clone();
        foreign["owner"] = json!(c);
        assert_eq!(handle(&mut db, &foreign), Err("library_expired"));
        handle(&mut db, &save).unwrap();
        let read = |db: &mut Connection, owner: &str| {
            handle(
                db,
                &json!({"op":"library_answer_get","owner":owner,"answer":answer}),
            )
        };
        assert_eq!(
            read(&mut db, &b).unwrap()["sources"]
                .as_array()
                .unwrap()
                .len(),
            2
        );
        assert!(read(&mut db, &a).is_err());
        assert!(read(&mut db, &c).is_err());
        change(&mut db, "library_revoke").unwrap();
        assert!(read(&mut db, &b).is_err());
        assert_eq!(
            db.query_row("SELECT count(*) FROM library_answer_sources", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
        change(&mut db, "library_grant").unwrap();
        assert_ne!(find(&mut db, &b, true)["notes"][0]["token"], old_token);
        assert!(handle(&mut db, &save).is_err());
        assert!(read(&mut db, &b).is_err());

        let fresh = find(&mut db, &b, false);
        let bindings = fresh["notes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|n| json!({"id":n["id"],"token":n["token"],"quote":n["body"]}))
            .collect::<Vec<_>>();
        let mut save = save;
        save["sources"] = json!(bindings);
        handle(&mut db, &save).unwrap();
        let linked =
            json!({"messages":[{"role":"assistant","state":"done","libraryAnswer":answer}]})
                .to_string();
        db.execute(
            "UPDATE conversations SET data=?1 WHERE id=?2",
            params![linked, b],
        )
        .unwrap();
        prune_answers(&db, &b).unwrap();
        assert!(read(&mut db, &b).is_ok());
        db.execute(
            "UPDATE conversations SET data='{\"messages\":[]}' WHERE id=?1",
            [&b],
        )
        .unwrap();
        prune_answers(&db, &b).unwrap();
        assert!(read(&mut db, &b).is_err());
        handle(&mut db, &save).unwrap();
        db.execute("DELETE FROM conversations WHERE id=?1", [&a])
            .unwrap();
        assert!(read(&mut db, &b).is_err());
        assert_eq!(
            db.query_row("SELECT count(*) FROM library_answer_sources", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
    }

    #[test]
    fn translated_search_and_continuation_keep_the_authorized_source_set() {
        let mut db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE conversations(id TEXT PRIMARY KEY,data TEXT NOT NULL);")
            .unwrap();
        db.execute_batch(SCHEMA).unwrap();
        let reader = "a".repeat(32);
        let peer = "b".repeat(32);
        let stranger = "c".repeat(32);
        let english = "d".repeat(32);
        let hebrew = "e".repeat(32);
        let private = "f".repeat(32);
        let new_note = "1".repeat(32);
        for id in [&reader, &peer, &stranger] {
            db.execute(
                "INSERT INTO conversations VALUES(?1,'{\"messages\":[]}')",
                [id],
            )
            .unwrap();
        }
        for (who, id, title, body) in [
            (
                &peer,
                &english,
                "Delivery policy",
                "At least 3 working days.",
            ),
            (&reader, &hebrew, "מדיניות משלוח", "איסוף עצמי בתיאום."),
            (
                &stranger,
                &private,
                "Delivery policy",
                "A private unrelated record.",
            ),
        ] {
            handle(
                &mut db,
                &json!({"op":"library_add","owner":who,"note":id,"title":title,"body":body}),
            )
            .unwrap();
        }
        handle(
            &mut db,
            &json!({"op":"library_grant","owner":peer,"note":english,"reader":reader}),
        )
        .unwrap();
        let lexical = handle(
            &mut db,
            &json!({"op":"library_find","owner":reader,"query":"מה מדיניות משלוח","exact":false}),
        )
        .unwrap();
        assert_eq!(lexical["matched"], 1);
        let find = json!({"op":"library_find","owner":reader,"query":"מה מדיניות משלוח","exact":false,
            "alternatives":["delivery policy","delivery policy"]});
        let expanded = handle(&mut db, &find).unwrap();
        assert_eq!(expanded["matched"], 2);
        assert_eq!(expanded["selection"], "expanded");
        assert!(!expanded.to_string().contains("private unrelated record"));
        let mut exact = find.clone();
        exact["exact"] = json!(true);
        assert_eq!(handle(&mut db, &exact), Err("library_invalid"));
        let original = expanded["notes"].as_array().unwrap();
        let bindings = original
            .iter()
            .map(|n| json!({"id":n["id"],"token":n["token"],"quote":""}))
            .collect::<Vec<_>>();
        let first = "2".repeat(32);
        handle(&mut db,&json!({"op":"library_answer_put","owner":reader,"answer":first,
            "body":"Matching sources.","mode":"evidence","matched":2,"selection":"expanded","sources":bindings})).unwrap();
        let continuation = json!({"op":"library_answer_continue","owner":reader,"answer":first});
        assert_eq!(handle(&mut db, &continuation), Err("library_expired"));
        let linked = json!({"messages":[{"role":"user","libraryRequest":true},
            {"role":"assistant","state":"done","libraryAnswer":first},
            {"role":"user","libraryRequest":true},{"role":"assistant","state":"streaming"}]});
        db.execute(
            "UPDATE conversations SET data=?1 WHERE id=?2",
            params![linked.to_string(), reader],
        )
        .unwrap();
        // Newly accessible notes are not added to the previous answer's source set.
        handle(
            &mut db,
            &json!({"op":"library_add","owner":reader,"note":new_note,
            "title":"Delivery policy","body":"New note."}),
        )
        .unwrap();
        let continued = handle(&mut db, &continuation).unwrap();
        assert_eq!(continued["selection"], "followup");
        assert_eq!(continued["notes"], expanded["notes"]);
        assert_eq!(continued["matched"], 2);
        assert!(continued.get("body").is_none());
        let mut other = continuation.clone();
        other["owner"] = json!(peer);
        assert_eq!(handle(&mut db, &other), Err("library_expired"));
        let second = "3".repeat(32);
        let save = json!({"op":"library_answer_put","owner":reader,"answer":second,
            "body":"Same sources.","mode":"evidence","matched":2,"selection":"followup","prior":first,"sources":bindings});
        let mut subset = save.clone();
        subset["sources"] = json!([bindings[0]]);
        subset["matched"] = json!(1);
        assert_eq!(handle(&mut db, &subset), Err("library_invalid"));
        let mut reordered = save.clone();
        reordered["sources"] = json!([bindings[1], bindings[0]]);
        assert_eq!(handle(&mut db, &reordered), Err("library_invalid"));
        handle(&mut db, &save).unwrap();
        assert_eq!(
            handle(
                &mut db,
                &json!({"op":"library_answer_get","owner":reader,"answer":second})
            )
            .unwrap()["selection"],
            "followup"
        );
        let later = json!({"messages":[{"role":"assistant","state":"done","libraryAnswer":first},
            {"role":"user","content":"Unrelated topic"},{"role":"assistant","state":"done","content":"Other answer"}]});
        db.execute(
            "UPDATE conversations SET data=?1 WHERE id=?2",
            params![later.to_string(), reader],
        )
        .unwrap();
        assert_eq!(handle(&mut db, &continuation), Err("library_expired"));
        db.execute(
            "UPDATE conversations SET data=?1 WHERE id=?2",
            params![linked.to_string(), reader],
        )
        .unwrap();
        handle(
            &mut db,
            &json!({"op":"library_revoke","owner":peer,"note":english,"reader":reader}),
        )
        .unwrap();
        assert_eq!(handle(&mut db, &continuation), Err("library_expired"));
        assert_eq!(
            handle(
                &mut db,
                &json!({"op":"library_answer_get","owner":reader,"answer":second})
            ),
            Err("library_expired")
        );
        assert_eq!(
            db.query_row("SELECT count(*) FROM library_answer_selection", [], |r| r
                .get::<_, i64>(
                0
            ))
            .unwrap(),
            0
        );
        handle(
            &mut db,
            &json!({"op":"library_grant","owner":peer,"note":english,"reader":reader}),
        )
        .unwrap();
        assert_eq!(handle(&mut db, &continuation), Err("library_expired"));
    }

    #[test]
    #[ignore = "requires a desktop knowledge-library executor on stdin"]
    fn library_chat_session() {
        use std::io::{self, BufRead, Write};
        let home = super::super::tree::Scratch::new(std::path::Path::new("/private/tmp")).unwrap();
        let owner = "a".repeat(32);
        let source = "b".repeat(32);
        let note = "c".repeat(32);
        for id in [&owner, &source] {
            super::super::journal(
                &home.0,
                &json!({"op":"save","id":id,"rev":0,
                "chat":{"id":id,"title":"Local test","messages":[],"versions":[]}}),
            )
            .unwrap();
        }
        let mut db = super::super::database(&home.0).unwrap();
        handle(
            &mut db,
            &json!({"op":"library_add","owner":source,"note":note,
            "title":"Delivery policy","body":"At least 3 working days."}),
        )
        .unwrap();
        handle(
            &mut db,
            &json!({"op":"library_grant","owner":source,"note":note,"reader":owner}),
        )
        .unwrap();
        let send = |v: Value| {
            println!("\nLIB_RESULT={v}");
            io::stdout().flush().unwrap();
        };
        send(json!({"owner":owner,"source":source,"note":note}));
        for line in io::stdin().lock().lines() {
            let line = line.unwrap();
            assert!(line.len() <= 256 * 1024);
            let q: Value = serde_json::from_str(&line).unwrap();
            let result = match q["op"].as_str() {
                Some("save") => {
                    assert_eq!(q["id"], owner);
                    super::super::journal(&home.0, &q)
                }
                Some("list") => super::super::journal(&home.0, &q),
                Some("library_revoke") => {
                    assert_eq!(q["owner"], source);
                    assert_eq!(q["note"], note);
                    assert_eq!(q["reader"], owner);
                    handle(&mut db, &q)
                }
                Some(
                    "library_find"
                    | "library_available"
                    | "library_answer_put"
                    | "library_answer_get"
                    | "library_answer_continue"
                    | "library_recheck",
                ) => {
                    assert_eq!(q["owner"], owner);
                    handle(&mut db, &q)
                }
                _ => panic!("unexpected library session operation"),
            };
            send(match result {
                Ok(value) => json!({"answer":value}),
                Err(error) => json!({"error":error}),
            });
        }
    }

    const SEMANTIC_NOTES: usize = 32;
    const SEMANTIC_CHUNK: usize = 1200;
    const SEMANTIC_MINIMUM: f64 = 0.42;

    fn semantic_notes(db: &Connection, reader: &str) -> Result<Vec<Note>> {
        let mut stmt = db
            .prepare(&format!(
                "SELECT n.note,n.owner,n.title,n.body,n.created FROM library_notes n
             WHERE {ALLOWED} ORDER BY n.note LIMIT ?2"
            ))
            .map_err(|_| "studio_read")?;
        let rows = stmt
            .query_map(params![reader, SEMANTIC_NOTES + 1], note)
            .map_err(|_| "studio_read")?;
        rows.collect::<rusqlite::Result<_>>()
            .map_err(|_| "studio_read")
    }

    fn semantic_chunks(notes: &[Note]) -> (Vec<String>, Vec<usize>) {
        let mut candidates = Vec::new();
        let mut owners = Vec::new();
        for (i, n) in notes.iter().enumerate() {
            let mut start = 0;
            while start < n.body.len() {
                let mut end = (start + SEMANTIC_CHUNK).min(n.body.len());
                while !n.body.is_char_boundary(end) {
                    end -= 1;
                }
                candidates.push(format!("{}\n{}", n.title, &n.body[start..end]));
                owners.push(i);
                start = end;
            }
        }
        (candidates, owners)
    }

    fn empty_semantic(considered: usize, scored: usize) -> Value {
        json!({"notes":[],"matched":0,
            "semantic":{"considered":considered,"scored":scored}})
    }

    fn semantic_find_with(
        db: &mut Connection,
        reader: &str,
        q: &Value,
        rank: impl FnOnce(&Value) -> Reply,
    ) -> Reply {
        let query = text(&q["query"], 1024)?;
        let tx = db
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|_| "studio_write")?;
        exists(&tx, reader)?;
        let notes = semantic_notes(&tx, reader)?;
        // Refuse a truncated candidate set. The ordinary lexical path still
        // searches every authorized note.
        if notes.is_empty() || notes.len() > SEMANTIC_NOTES {
            tx.commit().map_err(|_| "studio_write")?;
            return Ok(empty_semantic(0, 0));
        }
        let tokens = notes
            .iter()
            .map(|n| issue(&tx, reader, &n.id))
            .collect::<Result<Vec<_>>>()?;
        tx.commit().map_err(|_| "studio_write")?;
        let (candidates, owners) = semantic_chunks(&notes);
        if candidates.is_empty() || candidates.len() > 128 {
            return Ok(empty_semantic(notes.len(), 0));
        }
        // No transaction is held during local scoring. A concurrent revoke
        // must be able to take effect before a candidate can reach the caller.
        let scored =
            rank(&json!({"op":"history_similarity","query":query,"candidates":candidates}))
                .unwrap_or(Value::Null);
        let Some(scores) = scored["scores"]
            .as_array()
            .filter(|rows| rows.len() == owners.len())
        else {
            return Ok(empty_semantic(notes.len(), 0));
        };
        let mut best = vec![None::<f64>; notes.len()];
        for (i, value) in scores.iter().enumerate() {
            let Some(score) = value
                .as_f64()
                .filter(|v| v.is_finite() && *v >= -1.0 && *v <= 1.0)
            else {
                return Ok(empty_semantic(notes.len(), 0));
            };
            if score == -1.0 {
                continue;
            }
            let entry = &mut best[owners[i]];
            *entry = Some(entry.map_or(score, |prior| prior.max(score)));
        }
        let scored_notes = best.iter().flatten().count();
        let mut ranked = best
            .iter()
            .enumerate()
            .filter_map(|(i, score)| score.filter(|v| *v >= SEMANTIC_MINIMUM).map(|v| (i, v)))
            .collect::<Vec<_>>();
        ranked.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        let matched = ranked.len();
        if matched == 0 {
            return Ok(empty_semantic(notes.len(), scored_notes));
        }
        let tx = db
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|_| "studio_write")?;
        exists(&tx, reader)?;
        if semantic_notes(&tx, reader)? != notes {
            return Err("library_expired");
        }
        for (n, token) in notes.iter().zip(&tokens) {
            if bound_note(&tx, reader, &n.id, token)? != *n {
                return Err("library_expired");
            }
        }
        let mut selected = Vec::new();
        let mut bytes = 0;
        for (i, _) in ranked.into_iter().take(2) {
            let n = &notes[i];
            bytes += n.body.len() + n.title.len();
            if bytes > NOTE_BUDGET {
                break;
            }
            let mut row = visible(n);
            row["token"] = json!(tokens[i]);
            selected.push(row);
        }
        tx.commit().map_err(|_| "studio_write")?;
        Ok(json!({"notes":selected,"matched":matched,
            "semantic":{"considered":notes.len(),"scored":scored_notes}}))
    }

    #[test]
    #[ignore = "development verification with an isolated native note broker"]
    fn library_semantic_session() {
        use std::io::{self, BufRead, Write};
        let home = super::super::tree::Scratch::new(std::path::Path::new("/private/tmp")).unwrap();
        let reader = "a".repeat(32);
        let owner = "b".repeat(32);
        let unshared = "c".repeat(32);
        for id in [&reader, &owner, &unshared] {
            super::super::journal(
                &home.0,
                &json!({"op":"save","id":id,"rev":0,
                "chat":{"id":id,"title":"Isolated note test","messages":[],"versions":[]}}),
            )
            .unwrap();
        }
        let mut db = super::super::database(&home.0).unwrap();
        let send = |v: Value| {
            println!("\nLIB_RESULT={v}");
            io::stdout().flush().unwrap();
        };
        send(json!({"reader":reader,"owner":owner,"unshared":unshared}));
        for line in io::stdin().lock().lines().take(160) {
            let line = line.unwrap();
            assert!(line.len() <= 256 * 1024);
            let q: Value = serde_json::from_str(&line).unwrap();
            let result = match q["op"].as_str() {
                Some("save") => {
                    assert_eq!(q["id"], reader);
                    super::super::journal(&home.0, &q)
                }
                Some("list") => super::super::journal(&home.0, &q),
                Some("library_add" | "library_grant" | "library_revoke" | "library_delete") => {
                    assert!([&reader, &owner, &unshared]
                        .iter()
                        .any(|id| q["owner"] == **id));
                    handle(&mut db, &q)
                }
                Some("semantic_diagnostic") => {
                    assert_eq!(q["owner"], reader);
                    semantic_find_with(&mut db, &reader, &q, super::super::semantic::rank)
                }
                Some(
                    "library_find"
                    | "library_recheck"
                    | "library_available"
                    | "library_answer_put"
                    | "library_answer_get"
                    | "library_answer_continue",
                ) => {
                    assert_eq!(q["owner"], reader);
                    handle(&mut db, &q)
                }
                _ => panic!("unexpected library semantic session operation"),
            };
            send(match result {
                Ok(value) => json!({"answer":value}),
                Err(error) => json!({"error":error}),
            });
        }
    }

    #[test]
    fn diagnostic_rechecks_after_scoring_and_model_recheck_refuses_revoked_tokens() {
        let home = super::super::tree::Scratch::new(std::path::Path::new("/private/tmp")).unwrap();
        let mut db = super::super::database(&home.0).unwrap();
        let reader = "a".repeat(32);
        let owner = "b".repeat(32);
        let note = "c".repeat(32);
        for id in [&reader, &owner] {
            super::super::journal(
                &home.0,
                &json!({"op":"save","id":id,"rev":0,
                "chat":{"id":id,"title":"Isolated note test","messages":[],"versions":[]}}),
            )
            .unwrap();
        }
        handle(
            &mut db,
            &json!({"op":"library_add","owner":owner,"note":note,
            "title":"Travel policy","body":"Staff may claim reimbursement."}),
        )
        .unwrap();
        let revoke = json!({"op":"library_revoke","owner":owner,"note":note,"reader":reader});
        let grant = json!({"op":"library_grant","owner":owner,"note":note,"reader":reader});
        handle(&mut db, &grant).unwrap();
        let q = json!({"query":"employee refunds"});
        let mut other = super::super::database(&home.0).unwrap();
        let scored = |_: &Value| Ok(json!({"scores":[0.8]}));
        assert_eq!(
            semantic_find_with(&mut db, &reader, &q, |request| {
                assert_eq!(
                    request["candidates"],
                    json!(["Travel policy\nStaff may claim reimbursement."])
                );
                handle(&mut other, &revoke).unwrap();
                handle(&mut other, &grant).unwrap();
                scored(request)
            }),
            Err("library_expired")
        );
        let result = semantic_find_with(&mut db, &reader, &q, scored).unwrap();
        assert_eq!(result["matched"], 1);
        let token = result["notes"][0]["token"].clone();
        let recheck =
            json!({"op":"library_recheck","owner":reader,"sources":[{"id":note,"token":token}]});
        assert_eq!(handle(&mut db, &recheck).unwrap()["notes"], result["notes"]);
        handle(&mut db, &revoke).unwrap();
        handle(&mut db, &grant).unwrap();
        assert_eq!(handle(&mut db, &recheck), Err("library_expired"));
        let fresh = semantic_find_with(&mut db, &reader, &q, scored).unwrap();
        assert_ne!(fresh["notes"][0]["token"], token);
        let save = json!({"op":"library_answer_put","owner":reader,"answer":"d".repeat(32),
            "body":"Possible match","mode":"evidence","selection":"semantic","matched":1,
            "sources":[{"id":note,"token":fresh["notes"][0]["token"],"quote":""}]});
        assert_eq!(handle(&mut db, &save), Err("library_invalid"));
    }
}
