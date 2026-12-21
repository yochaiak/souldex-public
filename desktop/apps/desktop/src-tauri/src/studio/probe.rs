//! Direct calls to a selected project export. Expectations stay in Rust.
//! This exercises code in a disposable sandbox; it does not authenticate
//! arbitrary application semantics or supply a permission grant.
use super::{checks, tree, Reply};
use serde_json::{json, Value};
use std::path::Path;

const BAD: &str = "studio_probe";
const OUTPUT: &str = "probe_output";
const MAX_BYTES: usize = 4096;

fn shape(v: &Value, depth: usize, left: &mut usize) -> bool {
    if *left == 0 || depth > 8 {
        return false;
    }
    *left -= 1;
    match v {
        Value::Null | Value::Bool(_) => true,
        Value::Number(n) => n
            .as_f64()
            .is_some_and(|x| x.abs() <= 9_007_199_254_740_991.0),
        Value::String(s) => s.len() <= 1024,
        Value::Array(a) => a.len() <= 64 && a.iter().all(|x| shape(x, depth + 1, left)),
        Value::Object(o) => {
            o.len() <= 64
                && o.iter()
                    .all(|(k, x)| k.len() <= 1024 && shape(x, depth + 1, left))
        }
    }
}

fn valid(v: &Value) -> bool {
    shape(v, 0, &mut 256) && serde_json::to_vec(v).is_ok_and(|b| b.len() <= MAX_BYTES)
}

// JSON numbers have one type. Objects are unordered, arrays are ordered.
// Booleans, strings and null never coerce to numbers or missing properties.
fn equal(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => x.as_f64() == y.as_f64(),
        (Value::Array(x), Value::Array(y)) => {
            x.len() == y.len() && x.iter().zip(y).all(|(x, y)| equal(x, y))
        }
        (Value::Object(x), Value::Object(y)) => {
            x.len() == y.len() && x.iter().all(|(k, v)| y.get(k).is_some_and(|u| equal(v, u)))
        }
        _ => a == b,
    }
}

fn identifier(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 96
        && name.bytes().enumerate().all(|(i, b)| {
            b.is_ascii_alphabetic() || b == b'_' || b == b'$' || (i > 0 && b.is_ascii_digit())
        })
}

fn parse(raw: &str, nonce: &str, cases: &[Value]) -> Reply {
    let marker = format!("{nonce}:");
    let mut frames = raw.lines().filter_map(|line| line.strip_prefix(&marker));
    let frame = frames.next().ok_or(OUTPUT)?;
    if frames.next().is_some() {
        return Err(OUTPUT);
    }
    let result: Value = serde_json::from_str(frame).map_err(|_| OUTPUT)?;
    match result["error"].as_str() {
        Some("probe_import") => return Err("probe_import"),
        Some("probe_export") => return Err("probe_export"),
        Some("probe_timeout") => return Err("probe_timeout"),
        _ => {}
    }
    let actual = result
        .as_array()
        .filter(|a| a.len() == cases.len())
        .ok_or(OUTPUT)?;
    let mut mismatch = false;
    let mut missing = None;
    let mut rows = vec![];
    for (case, item) in cases.iter().zip(actual) {
        if !item.as_object().is_some_and(|o| o.len() == 1) {
            return Err(OUTPUT);
        }
        if let Some(value) = item.get("actual") {
            if !valid(value) {
                return Err(OUTPUT);
            }
            let ok = equal(&case["expected"], value);
            mismatch |= !ok;
            rows.push(json!({"ok":ok,"actual":value}))
        } else {
            let error = item["error"]
                .as_str()
                .filter(|s| matches!(*s, "probe_call" | "probe_value"))
                .ok_or(OUTPUT)?;
            missing.get_or_insert(error);
            rows.push(json!({"ok":false,"error":error}))
        }
    }
    Ok(if mismatch {
        json!({"status":"fail","results":rows})
    } else if let Some(error) = missing {
        json!({"status":"unavailable","results":rows,"error":error})
    } else {
        json!({"status":"pass","results":rows})
    })
}

fn execute(mut files: tree::Files, path: &str, name: &str, cases: &[Value]) -> Reply {
    files.retain(|file, _| !checks::test_file(file));
    let temp = tree::Scratch::new(Path::new("/private/tmp"))?;
    tree::populate(&temp.0, &files, false)?;
    let nonce = tree::nonce();
    let args: Vec<_> = cases.iter().map(|case| &case["args"]).collect();
    let input =
        serde_json::to_vec(&json!({"path":path,"exportName":name,"args":args,"nonce":nonce}))
            .map_err(|_| BAD)?;
    let raw = checks::probe(&temp.0, &input, &nonce)?;
    parse(&raw, &nonce, cases)
}

pub(super) fn call(q: &Value) -> Reply {
    if q["op"] != "probe" || !q.as_object().is_some_and(|o| o.len() == 5) {
        return Err(BAD);
    }
    let name = q["exportName"]
        .as_str()
        .filter(|s| identifier(s))
        .ok_or(BAD)?;
    let path = q["path"].as_str().ok_or(BAD)?;
    let cases = q["cases"]
        .as_array()
        .filter(|a| (1..=4).contains(&a.len()))
        .ok_or(BAD)?;
    for case in cases {
        if !case
            .as_object()
            .is_some_and(|o| o.len() == 2 && o.contains_key("expected"))
            || !case["args"].as_array().is_some_and(|a| a.len() <= 8)
            || !valid(case)
        {
            return Err(BAD);
        }
    }
    let _slot = checks::SLOT.try_lock().map_err(|_| "studio_busy")?;
    let files = tree::files(&q["files"])?;
    if !files.contains_key(path)
        || checks::test_file(path)
        || !matches!(
            path.rsplit_once('.').map(|(_, ext)| ext),
            Some("js" | "ts" | "mjs" | "mts" | "cts" | "cjs")
        )
    {
        return Err(BAD);
    }
    Ok(execute(files, path, name, cases).unwrap_or_else(|e| {
        let error = match e {
            "probe_import" | "probe_export" | "probe_timeout" | "probe_output" => e,
            "check_timeout" => "probe_timeout",
            "check_memory" | "check_output_limit" => "probe_limit",
            _ => "probe_runtime",
        };
        let rows: Vec<_> = cases
            .iter()
            .map(|_| json!({"ok":false,"error":error}))
            .collect();
        json!({"status":"unavailable","results":rows,"error":error})
    }))
}
