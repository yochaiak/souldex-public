//! Enumerate current-task transformations. A verified review can additionally
//! identify the current assertion's line and answer. Neither read can return
//! project history, a source body, or execution permission.
use super::{opaque, Request};
use serde_json::Value;

fn options(probes: &[Value], count: usize, varying: u64) -> bool {
    if !(1..=4).contains(&probes.len()) {
        return false;
    }
    // Probe order differs from the transformation's bit numbering.
    let mut requested = 0;
    let mut last = 0;
    for probe in probes {
        let (position, bit) = match probe.as_str() {
            Some("empty") => (1, 2u64),
            Some("trim") => (2, 1),
            Some("case") => (3, 8),
            Some("nfc") => (4, 4),
            _ => return false,
        };
        if position <= last {
            return false;
        }
        last = position;
        requested |= bit;
    }
    // A historical single prompt may reveal only one of several differences.
    // Grouped prompts enumerate every combination of the displayed axes.
    if probes.len() == 1 {
        varying & requested != 0
    } else {
        varying == requested && count == 1 << probes.len()
    }
}

fn valid_choices(result: &Value, revision: bool) -> bool {
    let Some(codes) = result["codes"].as_array() else {
        return false;
    };
    if !(2..=16).contains(&codes.len()) {
        return false;
    }
    let mut varying = 0;
    let mut previous = None;
    for choice in codes {
        let Some(code) = choice.as_u64().filter(|&c| c < 16) else {
            return false;
        };
        if let Some(prev) = previous {
            if prev >= code {
                return false;
            }
            varying |= prev ^ code;
        }
        previous = Some(code);
    }
    if revision {
        result["line"]
            .as_u64()
            .is_some_and(|line| (1..=16_384).contains(&line))
            && result["previous"]
                .as_u64()
                .is_some_and(|old| codes.iter().any(|c| c.as_u64() == Some(old)))
    } else {
        result["probes"]
            .as_array()
            .is_some_and(|p| options(p, codes.len(), varying))
    }
}

pub(super) fn permits(request: &Request, response: &Value) -> bool {
    let (key, id, digest, state, attempt) = match request {
        Request::ListChoices {
            id,
            digest,
            state,
            attempt,
        } => ("list_choices", id, digest, state, attempt),
        Request::ReviseList {
            id,
            digest,
            state,
            attempt,
        } => ("revise_list", id, digest, state, attempt),
        _ => return false,
    };
    if response["ok"] == false {
        return super::composer::empty_failure(response);
    }
    let revision = key == "revise_list";
    let result = &response[key];
    request.validate()
        && response["ok"] == true
        && response.as_object().is_some_and(|o| o.len() == 3)
        && response["workspace"]
            .as_str()
            .is_some_and(|s| s == "local" || opaque(s, 24))
        && result
            .as_object()
            .is_some_and(|o| o.len() == 6 + usize::from(revision))
        && result["id"] == id.as_str()
        && result["digest"] == digest.as_str()
        && result["state"] == state.as_str()
        && result["attempt"].as_u64() == Some(*attempt)
        && valid_choices(result, revision)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const ID: &str = "111111111111111111111111";
    const PROJECT: &str = "222222222222222222222222";

    fn message() -> Value {
        json!({"op":"list_choices","id":ID,"digest":"b".repeat(64),"state":"failed","attempt":1})
    }

    fn reply() -> Value {
        let mut choices = message();
        choices.as_object_mut().unwrap().remove("op");
        choices["probes"] = json!(["empty", "trim", "nfc"]);
        choices["codes"] = json!([8, 9, 10, 11, 12, 13, 14, 15]);
        json!({"ok":true,"workspace":"local","list_choices":choices})
    }

    fn revise(state: &str) -> Value {
        json!({"op":"revise_list","id":ID,"digest":"b".repeat(64),"state":state,"attempt":1})
    }

    #[test]
    fn revise_list_is_a_separate_focused_read_after_success() {
        for state in ["review", "complete"] {
            let req: Request = serde_json::from_value(revise(state)).unwrap();
            let focus = serde_json::from_value(json!({"focus":ID})).unwrap();
            assert_eq!(req.reply_cap(), 4096);
            assert_eq!(req.wire("other", Some(&focus)), Err("invalid_workspace"));
            for ws in ["local", PROJECT] {
                let mut expected = revise(state);
                expected["view"] = json!({"focus":ID});
                if ws != "local" {
                    expected["workspace"] = json!(ws);
                }
                let bytes = req.wire(ws, Some(&focus)).unwrap();
                assert_eq!(serde_json::from_slice::<Value>(&bytes).unwrap(), expected);
                assert_eq!(req.wire(ws, None), Err("invalid_view"));
                for v in [
                    json!({}),
                    json!({"focus":PROJECT}),
                    json!({"focus":ID,"query":""}),
                ] {
                    let bad = serde_json::from_value(v).unwrap();
                    assert_eq!(req.wire(ws, Some(&bad)), Err("invalid_view"));
                }
                let ok = json!({"ok":true,"workspace":ws,"revise_list":{
                    "id":ID,"digest":"b".repeat(64),"state":state,"attempt":1,
                    "previous":0,"codes":[0,15],"line":16384
                }});
                assert!(req.permits_payload(&ok) && req.matches_workspace(ws, &ok));
                assert!(!req.matches_workspace(ID, &ok));
            }
        }
        for key in revise("review").as_object().unwrap().keys() {
            let mut bad = revise("review");
            bad.as_object_mut().unwrap().remove(key);
            assert!(serde_json::from_value::<Request>(bad).is_err(), "{key}");
        }
        for (key, value) in [
            ("id", json!("bad")),
            ("digest", json!("A".repeat(64))),
            ("attempt", json!(0)),
            ("attempt", json!(9_007_199_254_740_992u64)),
            ("state", json!("failed")),
            ("state", json!("draft")),
            ("state", json!("unchanged")),
            ("line", json!(5)),
            ("previous", json!(15)),
            ("ticket", json!("private")),
            ("approval", json!(true)),
        ] {
            let mut bad = revise("review");
            bad[key] = value;
            assert!(
                serde_json::from_value::<Request>(bad).map_or(true, |r| !r.validate()),
                "{key}"
            );
        }
    }

    #[test]
    fn revise_list_binds_line_and_current_answer_without_authority() {
        let req: Request = serde_json::from_value(revise("review")).unwrap();
        let good = json!({"ok":true,"workspace":PROJECT,"revise_list":{
            "id":ID,"digest":"b".repeat(64),"state":"review","attempt":1,
            "previous":15,"codes":[8,9,10,11,12,13,14,15],"line":7
        }});
        assert!(req.permits_payload(&good));
        let list = Request::List {};
        let choices: Request = serde_json::from_value(message()).unwrap();
        assert!(!choices.permits_payload(&good));
        assert!(!req.permits_payload(&reply()));
        assert!(!list.permits_payload(&good));
        assert!(!list.permits_payload(&json!({"ok":true,"memory":[good]})));
        assert!(!req.permits_payload(&json!({"ok":false,"error":"Unavailable","revise_list":null})));
        for (key, value) in [
            ("id", json!(PROJECT)),
            ("digest", json!("c".repeat(64))),
            ("attempt", json!(2)),
            ("state", json!("complete")),
            ("line", json!(0)),
            ("line", json!(1.0)),
            ("line", json!(16_385)),
            ("previous", json!(7)),
            ("previous", json!(15.0)),
            ("previous", json!(false)),
            ("previous", Value::Null),
            ("codes", json!([15])),
            ("codes", json!([15, 1])),
            ("codes", json!([15, 15])),
            ("codes", json!([-1, 15])),
            ("codes", json!([8, 15, 16])),
            ("codes", json!([8.0, 15])),
            ("codes", json!([true, 15])),
            ("codes", json!((0..17).collect::<Vec<_>>())),
            ("permission", json!(true)),
            ("source", json!("private")),
            ("probes", json!(["trim"])),
        ] {
            let mut bad = good.clone();
            bad["revise_list"][key] = value;
            assert!(!req.permits_payload(&bad), "{key}");
        }
        for (key, value) in [
            ("workspace", json!("bad")),
            ("ok", json!(false)),
            ("tasks", json!([])),
            ("saved_input", json!({})),
            ("ticket", json!("private")),
        ] {
            let mut bad = good.clone();
            bad[key] = value;
            assert!(!req.permits_payload(&bad), "{key}");
        }
        let mut full = good;
        full["revise_list"]["codes"] = json!((0..16).collect::<Vec<_>>());
        assert!(req.permits_payload(&full));
    }

    #[test]
    fn requires_one_explicit_failed_attempt_in_local_or_named_workspace() {
        let req: Request = serde_json::from_value(message()).unwrap();
        let view = serde_json::from_value(json!({"focus":ID})).unwrap();
        assert_eq!(req.reply_cap(), 4096);
        for ws in ["local", PROJECT] {
            let mut expected = message();
            if ws != "local" {
                expected["workspace"] = json!(ws);
            }
            expected["view"] = json!({"focus":ID});
            let wire = req.wire(ws, Some(&view)).unwrap();
            assert_eq!(serde_json::from_slice::<Value>(&wire).unwrap(), expected);
            assert_eq!(req.wire(ws, None), Err("invalid_view"));
            for v in [
                json!({}),
                json!({"focus":PROJECT}),
                json!({"focus":ID,"before":PROJECT}),
            ] {
                let bad = serde_json::from_value(v).unwrap();
                assert_eq!(req.wire(ws, Some(&bad)), Err("invalid_view"));
            }
            let mut ok = reply();
            ok["workspace"] = json!(ws);
            assert!(req.permits_payload(&ok) && req.matches_workspace(ws, &ok));
            assert!(!req.matches_workspace(ID, &ok));
        }
        assert_eq!(req.wire("invalid", Some(&view)), Err("invalid_workspace"));
        for key in message().as_object().unwrap().keys() {
            let mut bad = message();
            bad.as_object_mut().unwrap().remove(key);
            assert!(serde_json::from_value::<Request>(bad).is_err(), "{key}");
        }
        for (k, v) in [
            ("attempt", json!(0)),
            ("attempt", json!(1.0)),
            ("attempt", json!(9_007_199_254_740_992u64)),
            ("state", json!("draft")),
            ("digest", json!("A".repeat(64))),
            ("id", json!("private")),
            ("workspace", json!(PROJECT)),
            ("origin", json!(ID)),
            ("codes", json!([1, 2])),
            ("input", json!("private")),
            ("ticket", json!("x")),
        ] {
            let mut bad = message();
            bad[k] = v;
            assert!(
                serde_json::from_value::<Request>(bad).map_or(true, |r| !r.validate()),
                "{k}"
            );
        }
    }

    #[test]
    fn choices_are_bound_and_never_disclosed_in_other_payloads() {
        let req: Request = serde_json::from_value(message()).unwrap();
        for (k, v) in [
            ("id", json!(PROJECT)),
            ("digest", json!("d".repeat(64))),
            ("state", json!("review")),
            ("attempt", json!(2)),
            ("attempt", json!(1.0)),
            ("probes", Value::Null),
            ("codes", Value::Null),
            ("matches", json!([])),
            ("source", json!("private")),
            ("answers", json!([true])),
            ("approved", json!(true)),
            ("ticket", json!(ID)),
        ] {
            let mut bad = reply();
            bad["list_choices"][k] = v;
            assert!(!req.permits_payload(&bad), "{k}");
        }
        for (k, v) in [
            ("ok", json!(false)),
            ("workspace", json!("invalid")),
            ("tasks", json!([])),
            ("memory", json!([])),
            ("list_hint", json!({})),
            ("saved_input", json!({})),
        ] {
            let mut bad = reply();
            bad[k] = v;
            assert!(!req.permits_payload(&bad), "{k}");
        }
        let mut wrong_op = message();
        wrong_op["op"] = json!("list_hint");
        let hint: Request = serde_json::from_value(wrong_op).unwrap();
        assert!(!hint.permits_payload(&reply()));
        let list = Request::List {};
        assert!(!list.permits_payload(&reply()));
        assert!(!list.permits_payload(&json!({"ok":true,"memory":[reply()]})));
        assert!(req.permits_payload(&json!({"ok":false,"error":"Unavailable"})));
        assert!(
            !req.permits_payload(&json!({"ok":false,"error":"Unavailable","list_choices":null}))
        );
    }

    #[test]
    fn grouped_choices_vary_exactly_the_declared_axes_and_single_prompts_can_be_sparse() {
        let req: Request = serde_json::from_value(message()).unwrap();
        let accept = |probes: Value, codes: Value| {
            let mut row = reply();
            row["list_choices"]["probes"] = probes;
            row["list_choices"]["codes"] = codes;
            req.permits_payload(&row)
        };
        for (probe, flag) in [("empty", 2), ("trim", 1), ("case", 8), ("nfc", 4)] {
            for bit in [1, 2, 4, 8] {
                assert_eq!(accept(json!([probe]), json!([0, bit])), bit == flag);
            }
            assert!(accept(json!([probe]), json!([1, 2, 4, 8])));
        }
        assert!(accept(json!(["case", "nfc"]), json!([3, 7, 11, 15])));
        assert!(accept(
            json!(["empty", "trim", "case", "nfc"]),
            json!((0..16).collect::<Vec<_>>())
        ));
        for probes in [
            json!([]),
            json!(["trim", "trim"]),
            json!(["trim", "empty"]),
            json!(["unknown"]),
            json!(["trim", false]),
            json!(["trim", "nfc"]),
        ] {
            assert!(!accept(probes, json!([0, 1, 2, 3])));
        }
        for codes in [
            json!([]),
            json!([1]),
            json!([0, 0, 1]),
            json!([1, 0]),
            json!([1, 2, 16]),
            json!([-1, 1]),
            json!([0, 1.0]),
            json!([false, 1]),
            json!([0, "1"]),
        ] {
            assert!(!accept(json!(["trim"]), codes));
        }
        assert!(!accept(json!(["trim", "case"]), json!([0, 9])));
        assert!(!accept(json!(["trim", "case"]), json!([0, 1, 8, 11])));
    }
}
