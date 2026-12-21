//! Public development fixtures. Synthetic guest records below exercise
//! evidence binding. The opt-in test exercises the actual dispatch boundary.
use super::*;

fn postage() -> Input {
    serde_json::from_value(json!({
        "tree":true,
        "target":"postage.ts",
        "source":include_str!("../../../../examples/repair/postage/postage.ts"),
        "test_name":"postage.test.ts",
        "test":include_str!("../../../../examples/repair/postage/postage.test.ts"),
        "regression":{"name":"guard.test.ts", "text":concat!(
            "import assert from 'node:assert/strict'\n",
            "import { postage as price } from './postage.ts'\n",
            "assert.equal(price(1, 1), 10)\n")}
    }))
    .unwrap()
}

fn pair() -> Value {
    json!({"function":"postage","args":[1,1],"primary_line":5,
           "primary_expected":13,"regression_line":3,"regression_expected":10})
}

#[test]
fn proof_needs_no_fit_but_must_explain_the_original_checks() {
    let input = postage();
    let check = |i: &Input| synthesis::cross_conflict(i, 5);
    assert!(synthesis::incompatible(&input, 5).is_none());
    assert_eq!(json!(check(&input).unwrap()), pair());
    let mut one = input.clone();
    one.test = one.test.lines().take(5).collect::<Vec<_>>().join("\n");
    assert_eq!(json!(check(&one).unwrap()), pair());
    let mut manual = input.clone();
    manual.replacement = Some(input.source.replace("* 8", "* 11"));
    assert_eq!(check(&manual), None);
    let mut earlier = input.clone();
    earlier.test = earlier.test.replace("0, 0), 0", "0, 0), 1");
    assert_eq!(check(&earlier), None);
    let guard = &input.regression.as_ref().unwrap().text;
    for text in [
        guard.replace("1, 1), 10", "2, 1), 18"), // different arguments
        guard.replace(", 10)", ", 11)"), // different from both the original and requested value
        guard.replace("node:assert/strict", "node:assert"),
        guard.replace("price(1, 1)", "price(1, 1, 0)"),
        format!("{guard}assert.equal(price(2, 2), 21)"),
    ] {
        let mut bad = input.clone();
        bad.regression.as_mut().unwrap().text = text;
        assert_eq!(check(&bad), None);
    }
    let mut negative = input.clone();
    negative.source = input
        .source
        .replace("boxes * 8 + letters * 2", "-boxes * 8 - letters * 2");
    negative.regression.as_mut().unwrap().text = guard.replace(", 10)", ", -10)");
    assert_eq!(check(&negative), None); // -0 in preceding primary assertion
}

fn draft(s: &Store, input: &Input, no_model: bool) -> Result<Task> {
    let mut q = json!({"goal":"Correct the postage","input":input});
    if no_model {
        q["no_model"] = json!(true);
    }
    let mut t = s.load(&s.create(&q)?)?;
    assert_eq!(t.no_model, no_model);
    t.attempt = 1;
    t.pid = std::process::id() as i32;
    t.expires = now() + 180;
    t.step("ready", "Development grant");
    s.save(&t)?;
    Ok(t)
}

fn baseline(t: &Task, i: &Input, frame: &str, guard_pass: bool) -> Result<Value> {
    let member = |mut job: Value, observed: Value| {
        // Reuse one-job scope derivation for each guest before combining them.
        let name = job.as_object_mut().unwrap().remove("test_name").unwrap();
        let scope = suite::guest_scope_from_jobs(&job, None, &i.source);
        json!({"test_name":name,"snapshot":t.base,"stage":"baseline","patch":null,
               "scope":scope,"source":hash(&i.source),"tool":broker::GUEST,
               "observed":observed,"output":hash(observed.to_string()),"passed":observed==json!([true]),
               "metrics":{"guest_cpu_us":5000,"wall_us":12000,"guest_peak_kib":64,"error":null}})
    };
    let failed = json!([
        false,
        "ERR_ASSERTION",
        "at /work/postage.test.ts:5:1",
        frame
    ]);
    let guard = if guard_pass {
        json!([true])
    } else {
        failed.clone()
    };
    suite::combine(
        t,
        vec![
            member(i.job(), failed),
            member(i.regression_job().unwrap(), guard),
        ],
    )
}

fn save(s: &Store, t: &Task, rec: &Value, key: &str, digest: &str) -> Result<Task> {
    let mut done = t.clone();
    done.step("running", "Checks failed");
    let seq = done.events.len();
    s.db.execute(
        "INSERT OR REPLACE INTO receipts VALUES(?,?,?,?)",
        params![t.id, t.attempt, seq, rec.to_string()],
    )?;
    done.log("evidence", &suite::detail(rec));
    done.revoke();
    done.log("usage", &serde_json::to_string(&done.usage)?);
    done.step("failed", "Conflict");
    done.events.last_mut().unwrap()[key] = json!(digest);
    s.save(&done)?;
    Ok(done)
}

const FRAME: &str = "at file:///work/postage.test.ts:5:8";

#[test]
fn current_proof_is_scoped_to_one_bound_baseline_in_either_mode() -> Result<()> {
    for no_model in [false, true] {
        let dir = tempfile::tempdir()?;
        let s = Store::open(dir.path())?;
        let i = postage();
        let t = draft(&s, &i, no_model)?;
        let rec = baseline(&t, &i, FRAME, true)?;
        let proof = synthesis::cross_conflict(&i, 5).unwrap();
        let digest = suite::conflict_digest(&t, &rec, &proof)?;
        let view = || -> Result<Value> {
            let reply = ipc(dir.path(), &json!({"op":"list","view":{"focus":t.id}}))?;
            assert!(!reply.to_string().contains("conflict_v2"));
            Ok(reply["tasks"][0]["conflict"].clone())
        };
        let done = save(&s, &t, &rec, "conflict_v2", &digest)?;
        assert_eq!(view()?, pair());
        assert!(ipc(dir.path(), &json!({"op":"list"}))?["tasks"][0]
            .get("conflict")
            .is_none());
        for field in ["conflict_v1", "question_v1", "inconsistency_v1"] {
            let mut forged = done.clone();
            forged.events.last_mut().unwrap()[field] = json!(digest);
            s.save(&forged)?;
            assert_eq!(view()?, Value::Null);
        }
        // A new commitment to the same pair cannot substitute for a valid frame,
        // a passing guard or the budget. The error message contains a decoy.
        for (frame, pass) in [
            ("at /work/guard.test.ts:5:8", true),
            ("at /work/postage.test.ts:6:8", true),
            (FRAME, false),
        ] {
            let altered = baseline(&t, &i, frame, pass)?;
            let fresh = suite::conflict_digest(&t, &altered, &proof)?;
            save(&s, &t, &altered, "conflict_v2", &fresh)?;
            assert_eq!(view()?, Value::Null);
        }
        let mut members = rec["members"].as_array().unwrap().clone();
        members[1]["metrics"]["wall_us"] = json!(12001);
        let rebound = suite::combine(&t, members.clone())?;
        save(&s, &t, &rebound, "conflict_v2", &digest)?;
        assert_eq!(view()?, Value::Null);
        for part in &mut members {
            part["metrics"]["guest_cpu_us"] = json!(4_000_001);
        }
        let over = suite::combine(&t, members)?;
        save(
            &s,
            &t,
            &over,
            "conflict_v2",
            &suite::conflict_digest(&t, &over, &proof)?,
        )?;
        assert_eq!(view()?, Value::Null);
        let mut retried = t.clone();
        retried.attempt += 1;
        save(&s, &retried, &rec, "conflict_v2", &digest)?;
        assert_eq!(view()?, Value::Null);
    }
    Ok(())
}

#[test]
fn legacy_digest_still_requires_its_historical_fit() -> Result<()> {
    for fit in [false, true] {
        let dir = tempfile::tempdir()?;
        let s = Store::open(dir.path())?;
        let mut input = postage();
        if fit {
            input.test.push_str("\nassert.equal(price(1, 0), 10)\n");
        }
        let t = draft(&s, &input, true)?;
        let rec = baseline(&t, &input, FRAME, true)?;
        let evidence = synthesis::cross_conflict(&input, 5).unwrap();
        save(
            &s,
            &t,
            &rec,
            "conflict_v1",
            &hash(serde_json::to_vec(&evidence)?),
        )?;
        let reply = ipc(dir.path(), &json!({"op":"list","view":{"focus":t.id}}))?;
        assert_eq!(
            reply["tasks"][0]["conflict"],
            if fit { pair() } else { Value::Null }
        );
    }
    Ok(())
}

#[test]
#[ignore = "requires built offline ARM64 guest"]
fn rank_deficient_postage_stops_before_provider_or_candidate() -> Result<()> {
    for no_model in [false, true] {
        let dir = tempfile::tempdir()?;
        let mut s = Store::open(dir.path())?;
        let t = draft(&s, &postage(), no_model)?;
        let mut provider = StopAtRequest(0);
        harness::drive_with(&mut s, &t, &mut provider)?;
        assert_eq!(provider.0, 0);
        let reply = ipc(dir.path(), &json!({"op":"list","view":{"focus":t.id}}))?;
        let done = &reply["tasks"][0];
        assert_eq!(done["state"], "failed", "{}", done["events"]);
        assert_eq!(done["conflict"], pair());
        for key in ["model_calls", "question", "inconsistency"] {
            assert!(done.get(key).is_none());
        }
        assert_eq!(done["usage"]["input"], 0);
        assert_eq!(done["usage"]["output"], 0);
        assert_eq!(done["checks"].as_array().unwrap().len(), 2);
        for (n, pass) in [false, true].into_iter().enumerate() {
            assert_eq!(done["checks"][n]["stage"], "baseline");
            assert_eq!(done["checks"][n]["passed"], pass);
        }
        assert_eq!(done["patch"], "");
        assert_eq!(reply["memory"], json!([]));
        eprintln!(
            "{}",
            json!({"no_model":no_model,"usage":done["usage"],"provider_requests":provider.0})
        );
    }
    Ok(())
}
