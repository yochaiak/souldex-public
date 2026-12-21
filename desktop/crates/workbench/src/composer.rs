//! One explicit, private editor snapshot per project. This is neither a task
//! nor a permission to run one. Only a token-bound read discloses its bytes.
use crate::{hash, now, revision::Reference, view::hex, Input, Store};
use anyhow::{bail, ensure, Context, Result};
use rusqlite::{params, Connection, Transaction, TransactionBehavior};
use serde_json::{json, Value};
use std::{fs::File, io::Read, path::Path};

const LIMIT: usize = 512 * 1024;
const MAX_TIME: u64 = 8_640_000_000_000;
const INVALID: &str = "Saved draft unavailable or changed.";

pub fn composer(dir: &Path, workspace: &str, request: &Value) -> Result<Value> {
    // Neither validation errors (which can name a file) nor SQLite details
    // belong in the response to a different or stale client.
    dispatch(dir, workspace, request).map_err(|_| anyhow::anyhow!(INVALID))
}

fn exists(db: &Connection, name: &str) -> Result<bool> {
    Ok(db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name=? COLLATE NOCASE)",
        [name],
        |r| r.get(0),
    )?)
}

// Check the identity on this connection, under the same snapshot used for
// the editor and source task. A prior catalog lookup cannot do this for us.
fn status(db: &Connection, workspace: &str) -> Result<(String, u64)> {
    if workspace == "local" {
        ensure!(!exists(db, "workspace_identity")?, INVALID);
    } else {
        let matched: bool = db.query_row(
            "SELECT id FROM workspace_identity WHERE singleton=1",
            [],
            |r| Ok(r.get_ref(0)?.as_str().is_ok_and(|id| id == workspace)),
        )?;
        ensure!(matched, INVALID);
    }
    if !exists(db, "composer_v1")? {
        return Ok(Default::default());
    }
    // Metadata stays available for explicit deletion even if the saved
    // content is corrupt, or its original revision is no longer available.
    let mut statement = db.prepare("SELECT singleton,workspace,token,saved_at FROM composer_v1")?;
    let mut rows = statement.query([])?;
    let Some(row) = rows.next()? else {
        return Ok(Default::default());
    };
    let token = row.get_ref(2)?.as_str()?;
    let at: u64 = row.get(3)?;
    ensure!(
        row.get::<_, i64>(0)? == 1
            && row.get_ref(1)?.as_str()? == workspace
            && hex(token, 24)
            && (1..=MAX_TIME).contains(&at),
        INVALID
    );
    let token = token.to_owned();
    ensure!(rows.next()?.is_none(), INVALID);
    Ok((token, at))
}

// A save needs an exact live link. A read can also recover edits when the
// source has advanced, but must signal that the old link cannot be reused.
fn validate(s: &Store, v: &Value, saving: bool) -> Result<bool> {
    let fields = v.as_object().context(INVALID)?;
    let text = v["text"].as_str().context(INVALID)?;
    let demo = v["demo"].as_bool().context(INVALID)?;
    let no_model = v["no_model"].as_bool().context(INVALID)?;
    let files = v.get("input");
    let revision = v.get("revision");
    ensure!(
        fields.keys().all(|k| matches!(
            k.as_str(),
            "text" | "demo" | "no_model" | "locale" | "input" | "revision" | "draft_id"
        )) && matches!(v["locale"].as_str(), Some("en" | "he"))
            && text.encode_utf16().count() <= 1000
            && !text.contains('\0')
            && (files.is_some() || demo || !text.trim().is_empty())
            && !(demo && (files.is_some() || no_model))
            && revision.is_some() == fields.contains_key("draft_id"),
        INVALID
    );
    let Some(raw) = files else {
        ensure!(revision.is_none(), INVALID);
        return Ok(false);
    };
    // Serde also accepts positional structs in arrays. The wire protocol
    // only permits objects, including for individual attached files.
    ensure!(
        raw.is_object()
            && raw.get("replacement").is_none()
            && raw.get("regression").is_none_or(Value::is_object)
            && raw.get("dependencies").is_none_or(|ds| ds
                .as_array()
                .is_some_and(|items| items.len() <= 12 && items.iter().all(Value::is_object))),
        INVALID
    );
    let mut input: Input = serde_json::from_value(raw.clone())?;
    // Mirror task creation without changing the user's selection order.
    input
        .dependencies
        .sort_unstable_by(|a, b| a.name.cmp(&b.name));
    input.validate()?;
    if let Some(link) = revision {
        let id = v["draft_id"].as_str().context(INVALID)?;
        ensure!(link.is_object() && hex(id, 24) && link["id"] != id, INVALID);
        let source: Reference = serde_json::from_value(link.clone())?;
        let (original, _) = s.original(&source, &input, saving)?;
        return Ok(!source.matches_task(&original));
    }
    Ok(false)
}

fn checksum(workspace: &str, token: &str, at: u64, body: &str) -> String {
    // Fixed alphabet and length for both identifiers, decimal timestamp.
    hash(format!("composer-v1\0{workspace}\0{token}\0{at}\0{body}"))
}

fn dispatch(dir: &Path, workspace: &str, q: &Value) -> Result<Value> {
    let op = q["op"].as_str().context(INVALID)?;
    let width = q.as_object().context(INVALID)?.len();
    let behavior = match (op, width) {
        ("composer_info", 1) | ("composer_read", 2) => TransactionBehavior::Deferred,
        ("composer_save", 3) | ("composer_delete", 2) => TransactionBehavior::Immediate,
        _ => bail!(INVALID),
    };
    ensure!(
        workspace == "local" || (hex(workspace, 24) && dir.join("project.sqlite").is_file()),
        INVALID
    );
    let s = Store::open(dir)?;
    let tx = Transaction::new_unchecked(&s.db, behavior)?;
    let (mut token, mut at) = status(&tx, workspace)?;
    let mut reply = json!({"ok":true});
    match op {
        "composer_info" => {}
        "composer_save" => {
            ensure!(
                q["expected"] == token && serde_json::to_vec(q)?.len() <= LIMIT,
                INVALID
            );
            let content = &q["content"];
            ensure!(!validate(&s, content, true)?, INVALID);
            let body = serde_json::to_string(content)?;
            let mut bytes = [0u8; 16];
            File::open("/dev/urandom")?.read_exact(&mut bytes)?;
            let next = &hash(bytes)[..24];
            ensure!(token != next, INVALID);
            token = next.into();
            at = now();
            ensure!((1..=MAX_TIME).contains(&at), INVALID);
            tx.execute_batch(
                "CREATE TABLE IF NOT EXISTS composer_v1(
                    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
                    workspace TEXT NOT NULL, token TEXT NOT NULL, saved_at INTEGER NOT NULL,
                    content TEXT NOT NULL, digest TEXT NOT NULL
                )",
            )?;
            let count = tx.execute(
                "INSERT OR REPLACE INTO composer_v1(singleton,workspace,token,saved_at,content,digest)
                 VALUES(1,?,?,?,?,?)",
                params![workspace, token, at, body, checksum(workspace, &token, at, &body)],
            )?;
            ensure!(count == 1, INVALID);
        }
        "composer_read" | "composer_delete" => {
            ensure!(!token.is_empty() && q["token"] == token, INVALID);
            if op == "composer_delete" {
                ensure!(
                    tx.execute(
                        "DELETE FROM composer_v1 WHERE singleton=1 AND token=?",
                        [&token]
                    )? == 1,
                    INVALID
                );
                token.clear();
                at = 0;
            } else {
                let (body, digest): (String, String) = tx.query_row(
                    "SELECT content,digest FROM composer_v1 WHERE singleton=1
                     AND length(CAST(content AS BLOB)) <= ? AND length(CAST(digest AS BLOB))=64",
                    [LIMIT],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )?;
                ensure!(digest == checksum(workspace, &token, at, &body), INVALID);
                let content = serde_json::from_str(&body)?;
                if validate(&s, &content, false)? {
                    reply["composer_detached"] = json!(true);
                }
                reply["composer_content"] = content;
            }
        }
        _ => unreachable!(),
    }
    tx.commit()?;
    reply["composer"] = json!({"token":token,"saved_at":at});
    Ok(reply)
}

#[cfg(test)]
mod tests;
