use serde_json::json;
use souldex_workbench::ipc;
#[path = "../../../qa/workbench/context_fixture.rs"]
mod fixture;

#[test]
#[ignore = "requires the offline guest on generated development data"]
fn corrects_failure_after_the_old_cutoff() -> anyhow::Result<()> {
    let dir = tempfile::tempdir()?;
    let (source, test, line, name) = fixture::sample(4);
    assert!(!test
        .chars()
        .take(4200)
        .collect::<String>()
        .contains(&format!("assert.equal({name}(")));
    let test = format!("{test}assert.equal({name}(0),7)\nassert.equal({name}(-12),-5)\n");
    let draft = ipc(
        dir.path(),
        &json!({"op":"create","locale":"en","goal":"Fix the reported failure",
        "input":{"target":"rates.ts","source":source,"test_name":"rates.test.ts","test":test}}),
    )?;
    let t = &draft["tasks"][0];
    let response = ipc(
        dir.path(),
        &json!({"op":"run","id":t["id"],"digest":t["base"]}),
    )?;
    let task = &response["tasks"][0];
    eprintln!(
        "State {} · line {} · {} · {} · {}",
        task["state"], line, task["usage"], task["checks"], task["patch"]
    );
    if task["state"] != "review" {
        let db = souldex_workbench::Store::open(dir.path())?;
        let mut q = db.db.prepare("SELECT patch FROM versions ORDER BY seq")?;
        for row in q.query_map([], |r| r.get::<_, String>(0))? {
            eprintln!("Rejected development edit: {}", row?);
        }
    }
    eprintln!(
        "Address cleanup: {}",
        task["events"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["detail"]
                .as_str()
                .unwrap()
                .contains("echoed line address"))
    );
    assert_eq!(task["state"], "review", "{}", task["events"]);
    assert!(task["events"]
        .as_array()
        .unwrap()
        .iter()
        .any(|e| e["detail"]
            .as_str()
            .unwrap()
            .contains(&format!("rates.test.ts:{line}."))));
    assert_eq!(task["checks"][0]["passed"], false);
    assert_eq!(
        task["checks"].as_array().unwrap().last().unwrap()["passed"],
        true
    );
    assert_eq!(task["usage"]["input"], 0);
    assert_eq!(task["usage"]["output"], 0);
    assert!(task["patch"].as_str().unwrap().contains("+  return n + 7"));
    Ok(())
}
