//! Native provenance for two previously completed scalar calculations.
//! Only digests and opaque receipt identifiers survive the query.
use super::{key, scope, token, Result, DISK, INVALID};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::Path;

const LIMIT: i64 = 16;

fn context(q: &Value) -> Option<&str> {
    q["operandScope"]
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= 2048)
}

fn decimal(value: &Value) -> bool {
    let Some(s) = value.as_str() else {
        return false;
    };
    let s = s.strip_prefix('-').unwrap_or(s);
    let (whole, fraction) = s.split_once('.').unwrap_or((s, ""));
    !whole.is_empty()
        && whole.len() <= 39
        && whole.bytes().all(|b| b.is_ascii_digit())
        && fraction.len() <= 38
        && (!s.contains('.') || !fraction.is_empty())
        && fraction.bytes().all(|b| b.is_ascii_digit())
}

fn whole(value: &Value) -> bool {
    value
        .as_str()
        .is_some_and(|s| !s.is_empty() && s.len() <= 39 && s.bytes().all(|b| b.is_ascii_digit()))
}

// The ordinary, admitted worker already validated the read-only SQL. Bind
// the exact compiler request, the actual executed statement and its result
// rather than accepting a digest or a claimed result from the renderer.
fn projection(answer: &Value, version: &str) -> Option<Value> {
    let plan = &answer["plan"];
    let sql = plan["sql"].as_str()?;
    let executed = answer["sql"].as_str()?;
    let sources = answer["sources"].as_array()?;
    let source = sources.first()?.as_str()?;
    let counts = answer["counts"].as_array()?;
    let rows = answer["rows"].as_array()?;
    let row = rows.first()?.as_array()?;
    if answer["version"] != version
        || plan["kind"] != "investigate"
        || plan["format"] != "none"
        || plan["explain"] != false
        || plan["table"] != "t0"
        || plan["tables"] != json!(["t0"])
        || plan["program"] != ""
        || plan["terms"] != ""
        || plan["join"] != ""
        || plan["filters"] != json!([])
        || plan["group"] != json!([])
        || plan["metrics"] != json!([])
        || !(sql.starts_with("SELECT sum(") || sql.starts_with("SELECT count("))
        || !sql.ends_with(" AS v1 FROM t0")
        || sql.len() > 8192
        || executed.is_empty()
        || executed.len() > 8192
        || answer["complete"] != true
        || answer["cached"] != false
        || answer["limited"] != false
        || answer["approximate"] != false
        || answer["columns"] != json!(["v1"])
        || answer["matched"] != "1"
        || answer["total"] != "1"
        || answer["citations"] != json!([])
        || answer["parameters"] != json!([])
        || counts.len() != 1
        || counts[0]["id"] != "t0"
        || !whole(&counts[0]["rows"])
        || counts[0]["rows"] == "0"
        || sources.len() != 1
        || source.is_empty()
        || source.len() > 1024
        || rows.len() != 1
        || row.len() != 1
        || !decimal(&row[0])
    {
        return None;
    }
    let mut binding = json!([
        version,
        plan,
        executed,
        answer["columns"],
        rows,
        answer["complete"],
        answer["cached"],
        answer["limited"],
        answer["approximate"],
        answer["matched"],
        answer["total"],
        answer["citations"],
        answer["parameters"],
        counts,
        sources
    ]);
    binding.sort_all_objects();
    Some(binding)
}

fn digest(
    home: &Path,
    owner: &str,
    grant: &str,
    version: &str,
    scope_key: &str,
    turn: &str,
    projection: &Value,
) -> Result<String> {
    let data = json!([
        1,
        scope(home)?,
        owner,
        grant,
        version,
        scope_key,
        turn,
        projection
    ]);
    Ok(format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(&data).map_err(|_| INVALID)?)
    ))
}

pub(super) fn issue(
    home: &Path,
    db: &Connection,
    owner: &str,
    grant: &str,
    version: &str,
    q: &Value,
    answer: &Value,
) -> Result<Option<Value>> {
    let Some(scope_key) = context(q) else {
        return Ok(None);
    };
    let Ok(turn) = key(&q["operandTurn"]) else {
        return Ok(None);
    };
    if q["plan"] != answer["plan"] {
        return Ok(None);
    }
    let Some(projection) = projection(answer, version) else {
        return Ok(None);
    };
    let digest = digest(home, owner, grant, version, scope_key, turn, &projection)?;
    let proof = token();
    let tx = db.unchecked_transaction().map_err(|_| DISK)?;
    // Concurrent revocation cannot leave behind an orphan proof.
    if tx
        .execute(
            "INSERT INTO data_operand_proofs(token,owner,grant_token,version,turn,digest)
         SELECT ?1,?2,?3,?4,?5,?6 WHERE EXISTS(
           SELECT 1 FROM data_grants WHERE token=?3 AND owner=?2)",
            params![proof, owner, grant, version, turn, digest],
        )
        .map_err(|_| DISK)?
        != 1
    {
        return Ok(None);
    }
    tx.execute(
        "DELETE FROM data_operand_proofs WHERE grant_token=?1 AND owner=?2 AND
          (version<>?3 OR serial NOT IN (
            SELECT serial FROM data_operand_proofs WHERE grant_token=?1 AND owner=?2 AND version=?3
            ORDER BY serial DESC LIMIT ?4))",
        params![grant, owner, version, LIMIT],
    )
    .map_err(|_| DISK)?;
    tx.commit().map_err(|_| DISK)?;
    Ok(Some(json!({"version":1,"token":proof,"turn":turn})))
}

pub(super) fn verify(
    home: &Path,
    db: &Connection,
    owner: &str,
    grant: &str,
    version: &str,
    q: &Value,
) -> Result<bool> {
    let Some(scope_key) = context(q) else {
        return Ok(false);
    };
    let Some(entries) = q["operands"]
        .as_array()
        .filter(|entries| entries.len() == 2)
    else {
        return Ok(false);
    };
    if entries[0]["proof"]["turn"] == entries[1]["proof"]["turn"]
        || entries[0]["proof"]["token"] == entries[1]["proof"]["token"]
    {
        return Ok(false);
    }
    for entry in entries {
        let proof = &entry["proof"];
        let (Ok(turn), Ok(token)) = (key(&proof["turn"]), key(&proof["token"])) else {
            return Ok(false);
        };
        if proof["version"] != 1 {
            return Ok(false);
        }
        let Some(projection) = projection(&entry["receipt"], version) else {
            return Ok(false);
        };
        let expected = digest(home, owner, grant, version, scope_key, turn, &projection)?;
        let saved: Option<String> = db.query_row(
            "SELECT digest FROM data_operand_proofs WHERE token=?1 AND owner=?2 AND grant_token=?3 AND version=?4 AND turn=?5",
            params![token, owner, grant, version, turn],
            |row| row.get(0),
        ).optional().map_err(|_| DISK)?;
        if saved.as_deref() != Some(expected.as_str()) {
            return Ok(false);
        }
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::super::{database, tree};
    use super::*;

    #[test]
    fn ledger_is_bounded_and_grant_revocation_removes_proofs() {
        let home = tree::Scratch::new(Path::new("/private/tmp")).unwrap();
        let db = database(&home.0).unwrap();
        let owner = token();
        let grant = token();
        db.execute(
            "INSERT INTO data_grants(token,owner,path,identity) VALUES(?1,?2,'test','test')",
            params![grant, owner],
        )
        .unwrap();
        // Exercise ledger insertion/eviction without launching a worker.
        // Broker integration independently tests real native issuance.
        let plan = json!({"kind":"investigate","format":"none","explain":false,"table":"t0",
            "tables":["t0"],"program":"","terms":"","join":"","filters":[],"group":[],"metrics":[],
            "sql":"SELECT sum(\"Amount\") AS v1 FROM t0"});
        let mut receipt = json!({"version":"fixture-version","plan":plan,"sql":plan["sql"],
            "columns":["v1"],"rows":[["-19.25"]],"complete":true,"cached":false,"limited":false,
            "approximate":false,"matched":"1","total":"1","citations":[],"parameters":[],
            "counts":[{"id":"t0","rows":"5"}],"sources":["values.csv"]});
        let request =
            |turn: String| json!({"operandTurn":turn,"operandScope":"fixture-scope","plan":plan});
        let issue_one = || {
            issue(
                &home.0,
                &db,
                &owner,
                &grant,
                "fixture-version",
                &request(token()),
                &receipt,
            )
            .unwrap()
            .unwrap()
        };
        let first = issue_one();
        let second = issue_one();
        let verify_request = json!({"operandScope":"fixture-scope","operands":[
            {"proof":first,"receipt":receipt},{"proof":second,"receipt":receipt}]});
        assert!(verify(
            &home.0,
            &db,
            &owner,
            &grant,
            "fixture-version",
            &verify_request
        )
        .unwrap());
        assert!(!verify(
            &home.0,
            &db,
            &token(),
            &grant,
            "fixture-version",
            &verify_request
        )
        .unwrap());
        for _ in 0..LIMIT {
            issue_one();
        }
        let count = || {
            db.query_row(
                "SELECT COUNT(*) FROM data_operand_proofs WHERE grant_token=?1",
                [&grant],
                |r| r.get::<_, i64>(0),
            )
            .unwrap()
        };
        assert_eq!(count(), LIMIT);
        assert!(!verify(
            &home.0,
            &db,
            &owner,
            &grant,
            "fixture-version",
            &verify_request
        )
        .unwrap());
        receipt["cached"] = json!(true);
        assert!(issue(
            &home.0,
            &db,
            &owner,
            &grant,
            "fixture-version",
            &request(token()),
            &receipt
        )
        .unwrap()
        .is_none());
        db.execute("DELETE FROM data_grants WHERE token=?1", [&grant])
            .unwrap();
        assert_eq!(count(), 0);
        receipt["cached"] = json!(false);
        assert!(issue(
            &home.0,
            &db,
            &owner,
            &grant,
            "fixture-version",
            &request(token()),
            &receipt
        )
        .unwrap()
        .is_none());
    }
}
