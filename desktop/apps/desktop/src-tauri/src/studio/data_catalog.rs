//! A small native-attested catalog for one immutable tabular grant.
//! Only the schema descriptor can be retained here, without source rows.
use super::{scope, Result, DISK};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;
use std::path::Path;

// A change to the native catalog contract or the packaged reader must
// invalidate the descriptor. Each signed package has its own release.
const READER: &str = concat!(env!("CARGO_PKG_VERSION"), "/schema-row-locator-1/native-1");
const MAX_BYTES: usize = 16 * 1024;

pub(super) fn eligible(reference: &Value) -> bool {
    reference["files"] == 1
        && reference["live"] != true
        && reference["skipped"] == 0
        && reference["formats"].as_object().is_some_and(|formats| {
            formats.len() == 1
                && formats.iter().all(|(kind, count)| {
                    matches!(
                        kind.as_str(),
                        "csv" | "tsv" | "parquet" | "arrow" | "feather"
                    ) && count == 1
                })
        })
}

fn bounded_text(value: &Value, max: usize) -> Option<&str> {
    value
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= max && !s.chars().any(char::is_control))
}

// Preserve the exact complete catalog returned by the current worker.
// A CSV's detected header and generated-row flag are schema properties.
// Preserve its ordinary fixed warning; refuse every exceptional warning.
fn projection(catalog: &Value, version: &str) -> Option<Value> {
    if catalog["version"] != version
        || catalog["total"] != 1
        || catalog["skipped"] != 0
        || catalog["partial"] != false
        || catalog.get("bundle").is_some()
        || catalog.get("partition").is_some()
        || catalog.get("hintKey").is_some()
    {
        return None;
    }
    let tables = catalog["tables"].as_array().filter(|v| v.len() == 1)?;
    let table = tables.first()?.as_object()?;
    if !table.keys().all(|key| {
        matches!(
            key.as_str(),
            "id" | "name"
                | "kind"
                | "columns"
                | "columnCount"
                | "warnings"
                | "header"
                | "generatedRow"
        )
    }) || catalog["tables"][0]["id"] != "t0"
        || catalog["tables"][0]["kind"] != "table"
    {
        return None;
    }
    let table = &tables[0];
    bounded_text(&table["name"], 1024)?;
    let columns = table["columns"]
        .as_array()
        .filter(|v| (1..=160).contains(&v.len()))?;
    if table["columnCount"].as_u64()? != columns.len() as u64 {
        return None;
    }
    let mut names = BTreeSet::new();
    for column in columns {
        if column.as_object()?.len() != 2 || !names.insert(bounded_text(&column["name"], 1024)?) {
            return None;
        }
        bounded_text(&column["type"], 256)?;
    }
    if table.get("header").is_some() {
        if table["header"] != true
            || table["generatedRow"] != true
            || table["warnings"] != json!(["First record interpreted as column headers."])
        {
            return None;
        }
    } else if table.get("generatedRow").is_some() || table["warnings"] != json!([]) {
        return None;
    }
    let mut output =
        json!({"version":version,"tables":tables,"total":1,"skipped":0,"partial":false});
    output.sort_all_objects();
    (serde_json::to_vec(&output).ok()?.len() <= MAX_BYTES).then_some(output)
}

fn digest(home: &Path, owner: &str, grant: &str, version: &str, catalog: &Value) -> Result<String> {
    let binding = json!([READER, scope(home)?, owner, grant, version, catalog]);
    Ok(format!(
        "{:x}",
        Sha256::digest(binding.to_string().as_bytes())
    ))
}

pub(super) fn issue(
    home: &Path,
    db: &Connection,
    owner: &str,
    grant: &str,
    version: &str,
    answer: &Value,
) -> Result<bool> {
    if answer["cached"] != false {
        return Ok(false);
    }
    let Some(catalog) = projection(answer, version) else {
        return Ok(false);
    };
    let stamp = digest(home, owner, grant, version, &catalog)?;
    // The grant could be revoked after the worker's postflight. The
    // conditional insert and the grant deletion trigger cover that race.
    let inserted = db
        .execute(
            "INSERT OR REPLACE INTO data_catalogs(owner,grant_token,version,reader,digest,catalog)
        SELECT ?1,?2,?3,?4,?5,?6 FROM data_grants WHERE owner=?1 AND token=?2",
            params![owner, grant, version, READER, stamp, catalog.to_string()],
        )
        .map_err(|_| DISK)?;
    Ok(inserted == 1)
}

pub(super) fn reuse(
    home: &Path,
    db: &Connection,
    owner: &str,
    grant: &str,
    version: &str,
) -> Result<Option<Value>> {
    let row: Option<(String, String)> = db.query_row("SELECT c.digest,c.catalog FROM data_catalogs c
        JOIN data_grants g ON c.owner=g.owner AND c.grant_token=g.token
        WHERE c.owner=?1 AND c.grant_token=?2 AND c.version=?3 AND c.reader=?4 AND length(c.catalog)<=?5",
        params![owner, grant, version, READER, MAX_BYTES], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional().map_err(|_| DISK)?;
    let Some((stamp, raw)) = row else {
        return Ok(None);
    };
    if raw.len() > MAX_BYTES {
        return Ok(None);
    }
    let Some(catalog) = serde_json::from_str::<Value>(&raw)
        .ok()
        .and_then(|value| projection(&value, version))
    else {
        return Ok(None);
    };
    if digest(home, owner, grant, version, &catalog)? != stamp {
        return Ok(None);
    }
    Ok(Some(catalog))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_complete_exact_single_table_metadata_can_be_retained() {
        let original = json!({"version":"v1","total":1,"skipped":0,"partial":false,"tables":[{
            "id":"t0","name":"Modules.csv","kind":"table","header":true,"generatedRow":true,
            "warnings":["First record interpreted as column headers."],"columnCount":2,
            "columns":[{"name":"__row","type":"BIGINT"},{"name":"Bytes","type":"BIGINT"}]}]});
        assert_eq!(projection(&original, "v1"), Some(original.clone()));
        assert_eq!(projection(&original, "different"), None);
        let mut candidates = Vec::new();
        for (key, value) in [
            ("partial", json!(true)),
            ("skipped", json!(1)),
            ("bundle", json!({})),
            ("partition", json!({})),
        ] {
            let mut altered = original.clone();
            altered[key] = value;
            candidates.push(altered);
        }
        for (key, value) in [
            ("header", json!(false)),
            ("generatedRow", json!(false)),
            ("warnings", json!(["unexpected"])),
            ("columnCount", json!(3)),
            (
                "columns",
                json!([{"name":"x","type":"BIGINT"},{"name":"x","type":"BIGINT"}]),
            ),
        ] {
            let mut altered = original.clone();
            altered["tables"][0][key] = value;
            candidates.push(altered);
        }
        for altered in candidates {
            assert_eq!(projection(&altered, "v1"), None, "{altered}");
        }
    }
}
