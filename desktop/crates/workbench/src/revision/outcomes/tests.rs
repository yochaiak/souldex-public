use super::*;

const SOURCE: &str = "export const rate = 7\n";
const WRONG: &str = "export const rate = 8\n";
const FIXED: &str = "export const rate = 9\n";

fn fixture(s: &Store) -> Result<(Task, Input)> {
    let id=s.create(&json!({"op":"create","goal":"Revise the rate","input":{
        "target":"rate.ts","source":SOURCE,"test_name":"rate.test.ts","test":"// Public test\n"}}))?;
    let mut task = s.load(&id)?;
    task.attempt = 1;
    let input = s.snapshot(&task)?.unwrap();
    Ok((task, input))
}

fn assertion() -> Value {
    json!([
        false,
        "ERR_ASSERTION",
        "private assertion",
        "at /work/rate.test.ts:2:3"
    ])
}

fn receipt(t: &Task, input: &Input, source: &str, observed: Value) -> Value {
    json!({"snapshot":t.base,"scope":suite::guest_scope(input,source),"stage":"baseline","patch":null,
        "source":hash(source),"tool":broker::GUEST,"passed":observed==json!([true]),
        "output":hash(observed.to_string()),"observed":observed,
        "metrics":{"guest_cpu_us":5000,"wall_us":9000,"guest_peak_kib":64}})
}

// The verdict precedes evidence. The receipt and version use its sequence.
fn append(s: &Store, t: &mut Task, input: &Input, source: &str, obs: Value) -> Result<()> {
    let mut rec = receipt(t, input, source, obs);
    let original = source == input.source;
    let passed = rec["passed"] == true;
    t.step(
        if original { "running" } else { "verifying" },
        if passed {
            "Checks passed"
        } else {
            "Checks failed"
        },
    );
    let seq = t.events.len();
    if !original {
        let mut candidate = input.clone();
        candidate.replacement = Some(source.into());
        let patch = candidate.manual_patch()?;
        let id = hash(&patch);
        rec["stage"] = json!("candidate");
        rec["patch"] = json!(id);
        s.db.execute(
            "INSERT INTO versions VALUES(?,?,?,?,?)",
            params![t.id, t.attempt, seq, id, patch],
        )?;
        if passed {
            t.artifact = id;
            t.patch = patch;
        }
    }
    t.log("evidence", &suite::detail(&rec));
    s.db.execute(
        "INSERT INTO receipts VALUES(?,?,?,?)",
        params![t.id, t.attempt, seq, rec.to_string()],
    )?;
    Ok(())
}

#[test]
fn a_link_survives_a_retry_without_importing_the_newer_result() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let s = Store::open(tmp.path())?;
    let (mut prior, input) = fixture(&s)?;
    append(&s, &mut prior, &input, SOURCE, assertion())?;
    append(
        &s,
        &mut prior,
        &input,
        WRONG,
        json!([false, "ERROR", "private failure", "x"]),
    )?;
    prior.step("failed", "No repair");
    s.save(&prior)?;
    let reference = json!({"id":prior.id,"digest":prior.base,"attempt":1,"state":"failed"});
    let id =
        s.create(&json!({"op":"create","goal":"Try again","revision":reference,"input":input}))?;
    let mut child = s.load(&id)?;
    let q = json!({"op":"revision","id":id,"digest":child.base,"state":"draft","attempt":0,"source":reference,"view":{"focus":id}});
    let expected = json!({"previous":{"attempt":1,"status":"recorded","stages":[
        {"stage":"baseline","primary":"assertion","passed":false},
        {"stage":"candidate","primary":"error","passed":false}]},
        "current":{"attempt":0,"status":"empty","stages":[]}});
    let review =
        |q: &Value| -> Result<Value> { Ok(ipc(tmp.path(), q)?["revision_review"].clone()) };
    assert_eq!(review(&q)?["outcomes"], expected);
    prior.attempt = 2;
    append(&s, &mut prior, &input, SOURCE, assertion())?;
    append(&s, &mut prior, &input, FIXED, json!([true]))?;
    prior.step("review", "Ready");
    s.save(&prior)?;
    let after = review(&q)?;
    assert_eq!(after["outcomes"], expected);
    for hidden in [
        "private failure",
        "private assertion",
        FIXED.trim(),
        WRONG.trim(),
        "guest_cpu_us",
    ] {
        assert!(!after.to_string().contains(hidden));
    }
    child.attempt = 1;
    append(&s, &mut child, &input, SOURCE, assertion())?;
    append(&s, &mut child, &input, WRONG, assertion())?;
    append(&s, &mut child, &input, FIXED, json!([true]))?;
    child.step("review", "New task");
    s.save(&child)?;
    assert!(review(&q).is_err());
    let mut next = q.clone();
    next["attempt"] = json!(1);
    next["state"] = json!("review");
    let pair = review(&next)?["outcomes"].clone();
    assert_eq!(pair["previous"], expected["previous"]);
    assert_eq!(
        pair["current"]["stages"],
        json!([
            {"stage":"baseline","primary":"assertion","passed":false},
            {"stage":"candidate","primary":"assertion","passed":false},
            {"stage":"candidate","primary":"pass","passed":true}
        ])
    );
    assert!(!ipc(tmp.path(), &json!({"op":"list","view":{"focus":id}}))?
        .to_string()
        .contains("outcomes"));
    s.db.execute(
        "DELETE FROM versions WHERE task=? AND attempt=1",
        [prior.id],
    )?;
    let damaged = review(&next)?;
    assert_eq!(
        damaged["outcomes"]["previous"],
        json!({"attempt":1,"status":"unavailable","stages":[]})
    );
    assert_eq!(damaged["outcomes"]["current"], pair["current"]);
    assert_eq!(damaged["files"].as_array().unwrap().len(), 2);
    Ok(())
}

#[test]
fn damage_cannot_be_mistaken_for_a_partial_success() -> Result<()> {
    for sql in [
        "DELETE FROM receipts WHERE seq=(SELECT min(seq) FROM receipts)",
        "DELETE FROM receipts WHERE seq=(SELECT max(seq) FROM receipts)",
        "UPDATE receipts SET body='bad data'",
        "UPDATE receipts SET body=json_set(body,'$.scope','wrong')",
        "UPDATE receipts SET body=json_set(body,'$.source','wrong')",
        "UPDATE receipts SET body=json_set(body,'$.output','wrong')",
        "UPDATE receipts SET body=json_set(body,'$.metrics.guest_cpu_us',0)",
        "UPDATE receipts SET body=json_set(body,'$.metrics.error','failure') WHERE seq=(SELECT max(seq) FROM receipts)",
        "UPDATE receipts SET seq=seq+10",
        "UPDATE versions SET patch=patch||'garbage'",
        "UPDATE versions SET hash='wrong'",
        "INSERT INTO versions SELECT task,attempt,seq+100,hash,patch FROM versions",
    ]{
        let tmp=tempfile::tempdir()?;
        let s=Store::open(tmp.path())?;
        let (mut task,input)=fixture(&s)?;
        append(&s,&mut task,&input,SOURCE,assertion())?;
        append(&s,&mut task,&input,FIXED,json!([true]))?;
        task.step("review","Ready");
        assert_eq!(read(&s,&task,&input,1,"review")["status"],"recorded");
        assert!(s.db.execute(sql,[])? >0);
        assert_eq!(read(&s,&task,&input,1,"review"),json!({"attempt":1,"status":"unavailable","stages":[]}),"{sql}");
    }
    Ok(())
}

#[test]
fn interruption_before_a_check_is_distinct_from_a_passing_original() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let s = Store::open(tmp.path())?;
    let (mut task, input) = fixture(&s)?;
    for state in ["paused", "blocked"] {
        assert_eq!(read(&s, &task, &input, 1, state)["status"], "empty");
    }
    assert_eq!(
        read(&s, &task, &input, 1, "unchanged")["status"],
        "unavailable"
    );
    append(&s, &mut task, &input, SOURCE, json!([true]))?;
    assert_eq!(
        read(&s, &task, &input, 1, "unchanged")["stages"],
        json!([{"stage":"baseline","primary":"pass","passed":true}])
    );
    append(&s, &mut task, &input, FIXED, json!([true]))?;
    assert_eq!(
        read(&s, &task, &input, 1, "review")["status"],
        "unavailable"
    );
    Ok(())
}

#[test]
fn two_passing_members_can_still_exhaust_the_shared_budget() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let s = Store::open(tmp.path())?;
    let (mut task, input) = fixture(&s)?;
    task.tree = true;
    task.regression_name = Some("guard.ts".into());
    let member = |name: &str, cpu: u64| {
        let mut part = receipt(&task, &input, SOURCE, json!([true]));
        part["test_name"] = json!(name);
        part["metrics"]["guest_cpu_us"] = json!(cpu);
        part["metrics"]["wall_us"] = json!(cpu + 500);
        part["passed"] = json!(cpu <= 8_000_000);
        part
    };
    for (cpu, pass, shared, guard) in [
        (4_000_000, true, false, Outcome::Pass),
        (4_000_001, false, true, Outcome::Pass),
        (8_000_001, false, false, Outcome::Budget),
    ] {
        let rec = suite::combine(
            &task,
            vec![member("rate.test.ts", 4_000_000), member("guard.ts", cpu)],
        )?;
        let row = summarize(&task, &rec, "baseline")?;
        assert_eq!(
            (row.passed, row.shared_budget, row.regression),
            (pass, shared, Some(guard))
        );
        assert!(!row.permits_next_check());
    }
    let mut failed = receipt(&task, &input, SOURCE, assertion());
    failed["metrics"]["error"] = json!("guest failed");
    assert_eq!(outcome(&failed)?, Outcome::Error);
    failed["metrics"]["error"] = json!("wall limit");
    assert_eq!(outcome(&failed)?, Outcome::Budget);
    Ok(())
}

#[test]
fn patch_replay_respects_the_recorded_line_and_file_endings() -> Result<()> {
    let tmp = tempfile::tempdir()?;
    let s = Store::open(tmp.path())?;
    let (_, mut input) = fixture(&s)?;
    let hunk = "a\nb\nc\nold\nx\ny\nz\n";
    for (base, updated) in [
        (
            hunk.repeat(2),
            format!("{hunk}{}", hunk.replace("old", "new")),
        ),
        ("x\r\ny".into(), "x\r\ny\r\nz".into()),
        ("a\nb".into(), "a".into()),
        ("x\r\ny\r\n".into(), "α\r\nβ\r\n".into()),
    ] {
        input.source = base;
        input.replacement = Some(updated.clone());
        let patch = input.manual_patch()?;
        input.replacement = None;
        assert_eq!(input.replay_patch(&patch), Some(updated));
        assert!(input
            .replay_patch(&patch.replace("@@ -", "@@ -0"))
            .is_none());
        assert!(input
            .replay_patch(&patch.replace("+++ b/rate.ts", "+++ b/other.ts"))
            .is_none());
    }
    Ok(())
}
