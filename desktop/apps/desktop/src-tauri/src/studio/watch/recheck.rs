//! An enrollment identifies a completed chat turn. No renderer-supplied
//! expression, path or executable plan can be included in the watch command.
use super::{key, params, Connection, Reply, Result, Value, DENIED, FAILED};
use serde_json::json;

fn count(v: &Value) -> Result<u64> {
    let s = v.as_str().ok_or(FAILED)?;
    let n = s.parse::<u64>().map_err(|_| FAILED)?;
    if n.to_string() != s {
        return Err(FAILED);
    }
    Ok(n)
}

fn decimal(v: &Value) -> bool {
    v.as_str().is_some_and(|s| {
        let unsigned = s.strip_prefix('-').unwrap_or(s);
        let digits = |d: &str| !d.is_empty() && d.bytes().all(|b| b.is_ascii_digit());
        s.len() <= 100
            && unsigned
                .split_once('.')
                .map_or_else(|| digits(unsigned), |(a, b)| digits(a) && digits(b))
    })
}

fn plain(v: &Value, limit: usize) -> bool {
    v.as_str().is_some_and(|s| {
        s.len() <= limit
            && !s.chars().any(|c| {
                c.is_control() || matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}')
            })
    })
}

pub(in crate::studio) fn recipe(raw: &str) -> Reply {
    if raw.len() > 65536 {
        return Err(DENIED);
    }
    let spec: Value = serde_json::from_str(raw).map_err(|_| DENIED)?;
    let metrics = spec["metrics"]
        .as_array()
        .filter(|v| (1..=64).contains(&v.len()))
        .ok_or(DENIED)?;
    let filters = spec["filters"]
        .as_array()
        .filter(|v| v.len() <= 16)
        .ok_or(DENIED)?;
    let expected = metrics.len()
        + metrics
            .iter()
            .filter(|m| spec["binding"] == "literal" && m["op"] == "avg")
            .count();
    if spec.as_object().map(|v| v.len()) != Some(7)
        || !(spec["header"].is_null() || spec["header"] == true)
        || !matches!(spec["binding"].as_str(), Some("literal" | "parameter"))
        || count(&spec["matched"])? > count(&spec["total"])?
        || !spec["values"]
            .as_array()
            .is_some_and(|v| v.len() == expected && v.iter().all(|n| n.is_null() || decimal(n)))
    {
        return Err(DENIED);
    }
    for (i, item) in metrics.iter().chain(filters).enumerate() {
        let metric = i < metrics.len();
        let rows = metric && item["op"] == "count" && item["column"] == "";
        if item.as_object().map(|v| v.len()) != Some(if metric { 3 } else { 4 })
            || !plain(&item["column"], 512)
            || !plain(&item["type"], 64)
            || (item["column"] == "") != rows
            || (item["type"] == "") != rows
            || if metric {
                !matches!(
                    item["op"].as_str(),
                    Some("count" | "sum" | "min" | "max" | "avg" | "distinct" | "missing")
                )
            } else {
                !plain(&item["value"], 1024)
                    || !matches!(
                        item["op"].as_str(),
                        Some(
                            "=" | "!="
                                | "<"
                                | ">"
                                | ">="
                                | "<="
                                | "contains"
                                | "is_null"
                                | "not_null"
                        )
                    )
            }
        {
            return Err(DENIED);
        }
    }
    Ok(spec)
}

pub(super) fn enroll(db: &Connection, owner: &str, token: &str, turn: &Value) -> Result<()> {
    let turn = key(turn)?;
    // Bind the preceding user turn and checked response to this owner's
    // one physical version. Only the typed projection goes to the scanner.
    let raw:String=db.query_row(
        "SELECT json_extract(m.value,'$.data.recheck') FROM watch_jobs j
         JOIN conversations c ON c.id=j.owner JOIN json_each(c.data,'$.messages') m
         WHERE j.owner=?1 AND j.token=?2 AND m.key>0 AND json_extract(m.value,'$.id')=?3
         AND json_extract(m.value,'$.role')='assistant' AND json_extract(m.value,'$.state')='done'
         AND json_extract(m.value,'$.data.version')=j.version
         AND json_extract(m.value,'$.data.complete')=1 AND json_extract(m.value,'$.data.limited')=0
         AND json_extract(m.value,'$.data.approximate')=0 AND NOT coalesce(json_extract(m.value,'$.data.fallback'),0)
         AND json_extract(m.value,'$.data.verification.operations')>0
         AND json_extract(m.value,'$.data.plan.kind') IN ('query','investigate')
         AND json_extract(c.data,'$.messages['||max(0,m.key-1)||'].role')='user'
         AND json_array_length(c.data,'$.messages['||max(0,m.key-1)||'].datasets')=1
         AND json_extract(c.data,'$.messages['||max(0,m.key-1)||'].datasets[0].id')=j.token
         AND json_extract(c.data,'$.messages['||max(0,m.key-1)||'].datasets[0].version')=j.version",
        params![owner,token,turn], |r|r.get(0)).map_err(|_|DENIED)?;
    recipe(&raw)?;
    db.execute(
        "INSERT INTO watch_calculations(token,turn,recipe,original)
        SELECT token,?2,?3,version FROM watch_jobs WHERE token=?1",
        params![token, turn, raw],
    )
    .map_err(|_| DENIED)?;
    Ok(())
}

pub(in crate::studio) fn verified(raw: &Value, version: &str, spec: &Value) -> Reply {
    let total = count(&raw["total"])?;
    let matched = count(&raw["matched"])?;
    let records = raw["results"].as_array().ok_or(FAILED)?;
    let metrics = spec["metrics"].as_array().ok_or(FAILED)?;
    if raw["version"] != version
        || matched.checked_add(count(&raw["excluded"])?) != Some(total)
        || (spec["filters"] == json!([]) && matched != total)
        || records.len() != metrics.len()
    {
        return Err(FAILED);
    }
    let mut results = Vec::new();
    let mut counts = std::collections::HashMap::new();
    for (metric, item) in metrics.iter().zip(records) {
        let value = item.get("value").ok_or(FAILED)?;
        let present = count(&item["present"])?;
        let missing = count(&item["missing"])?;
        let name = metric["column"].as_str().ok_or(FAILED)?;
        if present.checked_add(missing) != Some(matched)
            || (name.is_empty() && missing != 0)
            || counts
                .insert(name, present)
                .is_some_and(|old| old != present)
            || !match metric["op"].as_str() {
                Some("count") => count(value)? == present,
                Some("missing") => count(value)? == missing,
                Some("distinct") => {
                    count(value)? <= present && (count(value)? == 0) == (present == 0)
                }
                Some("sum" | "avg" | "min" | "max") => {
                    if present == 0 {
                        value.is_null()
                    } else {
                        decimal(value)
                    }
                }
                _ => false,
            }
        {
            return Err(FAILED);
        }
        results.push(
            json!({"value":value,"present":present.to_string(),"missing":missing.to_string()}),
        )
    }
    Ok(json!({"total":total.to_string(),"matched":matched.to_string(),"results":results}))
}

#[cfg(test)]
mod tests {
    use super::super::{activity, configure, data, database, handle, summary, tick};
    use super::*;
    use std::{fs, path::Path, sync::atomic::AtomicBool};

    fn spec() -> Value {
        json!({"header":true,"binding":"literal","total":"3","matched":"2",
        "filters":[{"column":"Zone","op":"=","type":"VARCHAR","value":"A"}],
        "metrics":[{"column":"Total","op":"sum","type":"DECIMAL(38,12)"},
        {"column":"Total","op":"avg","type":"DECIMAL(38,12)"},
        {"column":"Total","op":"missing","type":"DECIMAL(38,12)"}],
        "values":["9007199254740993.01","9007199254740993.01","1","1"]})
    }

    #[test]
    fn restrictive_recipes_and_worker_responses() {
        let spec = spec();
        recipe(&spec.to_string()).unwrap();
        for path in [
            "/filters/0/op",
            "/metrics/0/op",
            "/total",
            "/values/0",
            "/metrics/1/type",
        ] {
            let mut bad = spec.clone();
            *bad.pointer_mut(path).unwrap() = json!("sql\n");
            assert!(recipe(&bad.to_string()).is_err());
        }
        let cell =
            json!({"value":"9007199254740993.01","present":"1","missing":"1","text":"private"});
        let valid = json!({"total":"3","matched":"2","excluded":"1","version":"v",
            "results":[cell,cell,{"value":"1","present":"1","missing":"1"}]});
        assert!(!verified(&valid, "v", &spec)
            .unwrap()
            .to_string()
            .contains("private"));
        for path in [
            "/results/0/missing",
            "/results/1/present",
            "/results/2/value",
            "/matched",
            "/version",
        ] {
            let mut invalid = valid.clone();
            *invalid.pointer_mut(path).unwrap() = json!("5");
            assert!(verified(&invalid, "v", &spec).is_err())
        }
    }

    #[test]
    #[ignore = "requires installed offline analytics worker"]
    fn scheduled_calculation_replays_original_then_changed_rows_in_sandbox() {
        let home = crate::studio::tree::Scratch::new(Path::new("/private/tmp")).unwrap();
        let source = home.0.join("file.csv");
        fs::write(&source, "Zone,Total\nA,9007199254740993.01\nB,187\nA,\n").unwrap();
        let mut db = database(&home.0).unwrap();
        let owner = "a".repeat(32);
        let turn = "e".repeat(32);
        let refs = data::register(
            &mut db,
            &owner,
            std::slice::from_ref(&source),
            &AtomicBool::new(false),
            &None,
        )
        .unwrap();
        let token = &refs[0]["id"];
        let mut chat = json!({"datasets":refs,"messages":[{"role":"user","content":"secret","datasets":refs},
            {"role":"assistant","id":turn,"state":"done","data":{"version":refs[0]["version"],
              "complete":true,"approximate":false,"limited":false,"plan":{"kind":"investigate","sql":"never use this"},
              "verification":{"operations":1},"recheck":spec()}}]});
        db.execute(
            "INSERT INTO conversations VALUES(?1,1,?2)",
            params![owner, chat.to_string()],
        )
        .unwrap();
        configure(&mut db, &json!({"action":"enable"}), |_| Ok(())).unwrap();
        let add = json!({"owner":owner,"action":"add","token":token,"turn":turn,"minutes":60});
        for (k, v) in [
            ("turn", json!("b".repeat(32))),
            ("owner", json!("b".repeat(32))),
            ("quality", json!(true)),
            ("recipe", spec()),
        ] {
            let mut q = add.clone();
            q[k] = v;
            assert!(handle(&home.0, &q).is_err());
            assert_eq!(summary(&db, None).unwrap()["tasks"], 0);
        }
        handle(&home.0, &add).unwrap();
        let lock = activity(&home.0, libc::LOCK_SH).unwrap();
        tick(&home.0, &mut db, |_| "ready").unwrap();
        assert_eq!(summary(&db, None).unwrap()["state"], "busy");
        drop(lock);
        for i in 0..4 {
            match i {
                1 => {
                    drop(db);
                    db = database(&home.0).unwrap();
                }
                2 => fs::write(
                    &source,
                    "Zone,Total\nA,9007199254740993.01\nB,11\nA,0.05\nA,\n",
                )
                .unwrap(),
                3 => fs::write(&source, "Zone,Value\nA,87\n").unwrap(),
                _ => (),
            }
            db.execute("UPDATE watch_jobs SET due=0", []).unwrap();
            tick(&home.0, &mut db, |_| "ready").unwrap();
            let view = summary(&db, Some(&owner)).unwrap();
            let job = &view["jobs"][0];
            assert_eq!(job["turn"], turn);
            assert!(!view.to_string().contains("secret"));
            assert_eq!(summary(&db, None).unwrap()["jobs"], json!([]));
            assert_eq!(
                summary(&db, Some(&"c".repeat(32))).unwrap()["jobs"],
                json!([])
            );
            if i < 3 {
                assert_eq!(job["state"], "ready", "{view}")
            } else {
                assert_ne!(job["state"], "ready");
            }
            assert_eq!(
                job["history"].as_array().unwrap().len(),
                if i < 2 { 1 } else { 2 }
            );
            let result = &job["history"][0]["calculation"];
            assert_eq!(result["matched"], if i < 2 { "2" } else { "3" });
            assert_eq!(
                result["results"][0]["value"],
                if i < 2 {
                    "9007199254740993.010000000000"
                } else {
                    "9007199254740993.060000000000"
                }
            );
            assert_eq!(
                result["results"][1]["present"],
                if i < 2 { "1" } else { "2" }
            );
            assert_eq!(result["results"][2]["value"], "1");
            assert_eq!(job["changed"], i >= 2);
        }
        chat["messages"].as_array_mut().unwrap().pop();
        db.execute("UPDATE conversations SET data=?1", [chat.to_string()])
            .unwrap();
        for table in ["watch_jobs", "watch_history", "watch_calculations"] {
            assert_eq!(
                db.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r
                    .get::<_, usize>(0))
                    .unwrap(),
                0
            );
        }
    }
}

// Interactive test harness for the production chat executor. All paths,
// data, journal state and the enabled service are scoped to this scratch.
#[cfg(test)]
#[ignore = "requires a chat executor on stdin"]
#[test]
fn chat_session() {
    use super::{configure, data, database, handle, summary, tick};
    use std::{
        fs,
        io::{self, BufRead, Write},
        path::Path,
        sync::atomic::AtomicBool,
    };
    if std::env::var_os("SOULDEX_TEST_WATCH_CHAT").is_none() {
        return;
    }
    let send = |value: Value| {
        println!("\nWATCH_RESULT={value}");
        io::stdout().flush().unwrap()
    };
    let home = crate::studio::tree::Scratch::new(Path::new("/private/tmp")).unwrap();
    let source = home.0.join("example.csv");
    fs::write(
        &source,
        "Area,Total\nWest,8.75\nWest,0.25\nEast,10\nWest,\n",
    )
    .unwrap();
    let mut db = database(&home.0).unwrap();
    let owner = "a".repeat(32);
    let grant = data::register(
        &mut db,
        &owner,
        std::slice::from_ref(&source),
        &AtomicBool::new(false),
        &None,
    )
    .unwrap()[0]
        .clone();
    send(json!({"owner":owner,"grant":grant}));
    for line in io::stdin().lock().lines() {
        let q: Value = serde_json::from_str(&line.unwrap()).unwrap();
        if q["op"] != "save" {
            assert_eq!(q["owner"], owner);
            let result = data::scheduled_test_request(&home.0, &q);
            send(match result {
                Ok(answer) => json!({"answer":answer}),
                Err(error) => json!({"error":error}),
            });
            continue;
        }
        let chat = &q["chat"];
        assert_eq!(chat["id"], owner);
        crate::studio::journal(&home.0, &q).unwrap();
        configure(&mut db, &json!({"action":"enable"}), |_| Ok(())).unwrap();
        handle(
            &home.0,
            &json!({"owner":owner,"action":"add","token":grant["id"],
          "turn":chat["messages"][1]["id"],"minutes":15}),
        )
        .unwrap();
        let mut revised = q.clone();
        revised["rev"] = json!(1);
        revised["chat"]["title"] = json!("renamed");
        crate::studio::journal(&home.0, &revised).unwrap();
        tick(&home.0, &mut db, |_| "ready").unwrap();
        drop(db);
        let mut db = database(&home.0).unwrap();
        fs::write(
            &source,
            "Area,Total\nWest,8.75\nWest,0.25\nEast,10\nWest,\nWest,1\n",
        )
        .unwrap();
        db.execute("UPDATE watch_jobs SET due=0", []).unwrap();
        tick(&home.0, &mut db, |_| "ready").unwrap();
        send(summary(&db, Some(&owner)).unwrap());
        break;
    }
}
