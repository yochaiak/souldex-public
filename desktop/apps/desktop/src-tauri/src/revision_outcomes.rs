//! Validate the bounded revision display before it reaches the webview.
//! The workbench alone verifies the underlying receipts and saved files.
use serde_json::Value;

// Every required field is read and type-checked below. Exact widths reject
// extra data and positional arrays without cloning any part of the reply.
fn width(value: &Value, n: usize) -> bool {
    value.as_object().is_some_and(|fields| fields.len() == n)
}

fn side(value: &Value, attempt: u64, no_model: bool, paired: bool) -> bool {
    if !width(value, 3) || value["attempt"].as_u64() != Some(attempt) {
        return false;
    }
    let Some(rows) = value["stages"].as_array() else {
        return false;
    };
    let limit = if no_model { 2 } else { 3 };
    match value["status"].as_str() {
        Some("empty") => return rows.is_empty(),
        Some("unavailable") => return attempt > 0 && rows.is_empty(),
        Some("recorded") if attempt > 0 && (1..=limit).contains(&rows.len()) => {}
        _ => return false,
    }

    let mut can_continue = true;
    for (index, row) in rows.iter().enumerate() {
        let baseline = index == 0;
        let stage = if baseline { "baseline" } else { "candidate" };
        let shared = row.get("shared_budget").is_some();
        if !can_continue
            || row["stage"] != stage
            || row.get("regression").is_some() != paired
            || !width(row, 3 + usize::from(paired) + usize::from(shared))
        {
            return false;
        }
        let Some(primary) = row["primary"].as_str() else {
            return false;
        };
        let regression = row.get("regression").map_or(Some("pass"), Value::as_str);
        let Some(regression) = regression else {
            return false;
        };
        let valid = |s: &str| matches!(s, "pass" | "assertion" | "error" | "budget");
        let member_budget = primary == "budget" || regression == "budget";
        if !valid(primary)
            || !valid(regression)
            || shared && (!paired || member_budget || row["shared_budget"] != true)
        {
            return false;
        }
        let passed = !shared && primary == "pass" && regression == "pass";
        if row["passed"] != passed {
            return false;
        }
        can_continue = !passed
            && !shared
            && !member_budget
            && (!baseline || primary == "assertion" && regression == "pass");
    }
    true
}

pub(super) fn valid(review: &Value, previous: u64, current: u64) -> bool {
    let Some(outcomes) = review.get("outcomes") else {
        return true; // Legacy paired engines omit this entire field.
    };
    let Some(files) = review["files"].as_array() else {
        return false;
    };
    let paired = files.iter().any(|f| f["role"] == "regression");
    width(outcomes, 2)
        && side(
            &outcomes["previous"],
            previous,
            review["previous_no_model"] == true,
            paired,
        )
        && side(
            &outcomes["current"],
            current,
            review["current_no_model"] == true,
            paired,
        )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Request;
    use serde_json::json;

    fn fixture() -> (Request, Value) {
        let mut review = json!({"op":"revision","id":"1".repeat(24),"digest":"a".repeat(64),
            "attempt":2,"state":"review","source":{"id":"2".repeat(24),
            "digest":"b".repeat(64),"attempt":3,"state":"review"}});
        let request = serde_json::from_value(review.clone()).unwrap();
        review.as_object_mut().unwrap().remove("op");
        review["previous_goal"] = json!("Compare outcomes");
        review["current_goal"] = json!("Amend tests");
        review["previous_no_model"] = json!(true);
        review["current_no_model"] = json!(false);
        review["files"] = json!([
            {"role":"source","name":"price.ts","changed":false},
            {"role":"test","name":"price.test.ts","changed":false},
            {"role":"regression","name":"guard.ts","changed":false}
        ]);
        let baseline =
            json!({"stage":"baseline","primary":"assertion","regression":"pass","passed":false});
        let retry =
            json!({"stage":"candidate","primary":"error","regression":"assertion","passed":false});
        let pass = json!({"stage":"candidate","primary":"pass","regression":"pass","passed":true});
        review["outcomes"] = json!({
            "previous":{"attempt":3,"status":"recorded","stages":[baseline,pass]},
            "current":{"attempt":2,"status":"recorded","stages":[baseline,retry,pass]}
        });
        (
            request,
            json!({"ok":true,"workspace":"local","revision_review":review}),
        )
    }

    #[test]
    fn requires_exact_attempts_shapes_and_valid_retry_paths() {
        let (request, good) = fixture();
        assert!(request.permits_payload(&good));
        for (path, value) in [
            ("", Value::Null),
            ("/previous/attempt", json!(2)),
            ("/current/attempt", json!(3)),
            ("/current/status", json!("empty")),
            ("/current/stages", json!([])),
            ("/current/stages/0/stage", json!("candidate")),
            ("/current/stages/0/primary", json!("error")),
            ("/current/stages/0/regression", json!("assertion")),
            ("/current/stages/1/stage", json!("baseline")),
            ("/current/stages/1/primary", json!("budget")),
            ("/current/stages/1/regression", json!("unknown")),
            ("/current/stages/1/passed", json!(true)),
            ("/current/stages/2/passed", json!(false)),
            ("/previous/stages/1/regression", Value::Null),
        ] {
            let mut bad = good.clone();
            *bad["revision_review"]["outcomes"]
                .pointer_mut(path)
                .unwrap() = value;
            assert!(!request.permits_payload(&bad), "{path}");
        }
        for path in ["", "/current", "/previous/stages/1"] {
            let mut bad = good.clone();
            bad["revision_review"]["outcomes"]
                .pointer_mut(path)
                .unwrap()["detail"] = json!("private");
            assert!(!request.permits_payload(&bad));
        }
        let mut bad = good.clone();
        bad["revision_review"]["current_no_model"] = json!(true);
        assert!(!request.permits_payload(&bad));
        let mut bad = good.clone();
        bad["revision_review"]["outcomes"]["current"]["stages"][0]["shared_budget"] = json!(true);
        assert!(!request.permits_payload(&bad));
        let mut bad = good.clone();
        bad["revision_review"]["outcomes"]["current"]["stages"][1] =
            good["revision_review"]["outcomes"]["current"]["stages"][2].clone();
        assert!(!request.permits_payload(&bad));
    }

    #[test]
    fn absence_budget_and_pass_are_distinct() {
        let mut empty = json!({"attempt":0,"status":"empty","stages":[]});
        assert!(side(&empty, 0, true, false));
        empty["status"] = json!("unavailable");
        assert!(!side(&empty, 0, true, false));
        empty["attempt"] = json!(1);
        assert!(side(&empty, 1, true, false));
        let mut row = json!({"attempt":1,"status":"recorded",
            "stages":[{"stage":"baseline","primary":"pass","passed":true}]});
        assert!(side(&row, 1, true, false));
        assert!(!side(&row, 1, true, true));
        row["stages"][0]["regression"] = json!("pass");
        assert!(!side(&row, 1, true, false));
        row["stages"][0]["shared_budget"] = json!(true);
        assert!(!side(&row, 1, true, true));
        row["stages"][0]["passed"] = json!(false);
        assert!(side(&row, 1, true, true));
        row["stages"][0]["shared_budget"] = json!(false);
        assert!(!side(&row, 1, true, true));
        row["stages"][0]["shared_budget"] = json!(true);
        row["stages"][0]["regression"] = json!("budget");
        assert!(!side(&row, 1, true, true));
        row["stages"][0]
            .as_object_mut()
            .unwrap()
            .remove("shared_budget");
        assert!(side(&row, 1, true, true));
    }

    #[test]
    fn outcomes_do_not_escape_the_explicit_revision_slot() {
        let (request, mut reply) = fixture();
        let outcomes = reply["revision_review"]["outcomes"].clone();
        let list = Request::List {};
        assert!(list.permits_payload(&json!({"ok":true,"memory":[{"text":"{\"outcomes\":1}"}]})));
        for response in [
            json!({"ok":true,"outcomes":outcomes}),
            json!({"ok":false,"outcomes":outcomes}),
            json!({"ok":true,"tasks":[{"events":[{"outcomes":outcomes}]}]}),
            json!({"ok":true,"memory":[{"outcomes":null}]}),
        ] {
            assert!(!list.permits_payload(&response));
        }
        reply["revision_review"]["files"][0]["outcomes"] = outcomes;
        assert!(!request.permits_payload(&reply));
    }
}
