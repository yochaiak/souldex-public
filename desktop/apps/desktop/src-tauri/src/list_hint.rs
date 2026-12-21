//! A list hint carries Boolean choices for known synthetic probes. A
//! contradictory source discloses only a location in the current tests.
use super::{filename_hint::provenance, opaque, Request};
use serde_json::Value;
use std::collections::HashSet;

fn location(excluded: &Value) -> bool {
    excluded.is_null()
        || (excluded.as_object().is_some_and(|o| o.len() == 2)
            && matches!(excluded["role"].as_str(), Some("test" | "regression"))
            && excluded["line"]
                .as_u64()
                .is_some_and(|n| (1..=16_384).contains(&n)))
}

pub(super) fn permits(request: &Request, response: &Value) -> bool {
    let Request::ListHint {
        id,
        digest,
        state,
        attempt,
    } = request
    else {
        return false;
    };
    if response["ok"] == false {
        return super::composer::empty_failure(response);
    }
    let hint = &response["list_hint"];
    let (Some(probes), Some(rows)) = (hint["probes"].as_array(), hint["matches"].as_array()) else {
        return false;
    };
    if !request.validate()
        || response["ok"] != true
        || !response.as_object().is_some_and(|o| o.len() == 3)
        || !response["workspace"]
            .as_str()
            .is_some_and(|s| opaque(s, 24))
        || !hint.as_object().is_some_and(|o| o.len() == 7)
        || hint["id"] != id.as_str()
        || hint["digest"] != digest.as_str()
        || hint["state"] != state.as_str()
        || hint["attempt"].as_u64() != Some(*attempt)
        || !hint.get("excluded").is_some_and(location)
        || !(1..=4).contains(&probes.len())
        || rows.len() > (1 << probes.len())
    {
        return false;
    }
    let mut seen = HashSet::new();
    for probe in probes {
        let Some(name @ ("empty" | "trim" | "case" | "nfc")) = probe.as_str() else {
            return false;
        };
        if !seen.insert(name) {
            return false;
        }
    }
    let mut origins = HashSet::new();
    let mut previous = None;
    for row in rows {
        let Some(answers) = row["answers"].as_array() else {
            return false;
        };
        if answers.len() != probes.len() || !provenance(row, id, &mut origins) {
            return false;
        }
        // Fixed width, first answer most significant. Numeric order equals
        // lexicographic order with false before true.
        let mut code = 0u8;
        for answer in answers {
            let Some(bit) = answer.as_bool() else {
                return false;
            };
            code = (code << 1) | u8::from(bit);
        }
        if previous.is_some_and(|prev| prev >= code) {
            return false;
        }
        previous = Some(code);
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const ID: &str = "111111111111111111111111";
    const PROJECT: &str = "bbbbbbbbbbbbbbbbbbbbbbbb";

    fn message() -> Value {
        json!({"op":"list_hint","id":ID,"digest":"a".repeat(64),"attempt":1,"state":"failed"})
    }

    fn reply(width: usize) -> Value {
        let probes = ["empty", "trim", "case", "nfc"];
        let rows: Vec<Value> = (0..1usize<<width).map(|code| {
            let answers: Vec<bool> = (0..width).rev().map(|i| code & (1<<i) != 0).collect();
            json!({"answers":answers,"origin": format!("{code:024x}"),"artifact":format!("{code:064x}"),
                   "function":"uniqueLabels","examples":7})
        }).collect();
        let mut hint = message();
        hint.as_object_mut().unwrap().remove("op");
        hint["probes"] = json!(&probes[..width]);
        hint["matches"] = json!(rows);
        hint["excluded"] = Value::Null;
        json!({"ok":true,"workspace":PROJECT,"list_hint":hint})
    }

    #[test]
    fn list_hint_requires_exact_focus_and_named_scope() {
        let req: Request = serde_json::from_value(message()).unwrap();
        let view = serde_json::from_value(json!({"focus":ID})).unwrap();
        assert_eq!(req.wire("local", Some(&view)), Err("invalid_workspace"));
        assert_eq!(req.wire(PROJECT, None), Err("invalid_view"));
        for v in [
            json!({}),
            json!({"focus":PROJECT}),
            json!({"focus":ID,"query":"x"}),
        ] {
            let bad = serde_json::from_value(v).unwrap();
            assert_eq!(req.wire(PROJECT, Some(&bad)), Err("invalid_view"));
        }
        let mut expected = message();
        expected["workspace"] = json!(PROJECT);
        expected["view"] = json!({"focus":ID});
        let wire = req.wire(PROJECT, Some(&view)).unwrap();
        assert_eq!(serde_json::from_slice::<Value>(&wire).unwrap(), expected);
        for (key, value) in [
            ("id", json!("local")),
            ("digest", json!("A".repeat(64))),
            ("attempt", json!(0)),
            ("attempt", json!(9_007_199_254_740_992u64)),
            ("state", json!("review")),
            ("probes", json!(["trim"])),
            ("workspace", json!(PROJECT)),
            ("origin", json!(ID)),
            ("ticket", json!("token")),
        ] {
            let mut bad = message();
            bad[key] = value;
            assert!(
                serde_json::from_value::<Request>(bad).map_or(true, |r| !r.validate()),
                "{key}"
            );
        }
    }

    #[test]
    fn list_hint_binds_attempt_and_keeps_provenance_private() {
        let req: Request = serde_json::from_value(message()).unwrap();
        let good = reply(3);
        assert!(req.permits_payload(&good) && req.matches_workspace(PROJECT, &good));
        assert!(!req.matches_workspace(ID, &good));
        let list = Request::List {};
        assert!(!list.permits_payload(&good));
        assert!(!list.permits_payload(&json!({"ok":true,"tasks":[good]})));
        assert!(!list.permits_payload(&json!({"ok":false,"memory":[{"list_hint":null}]})));
        let mut named = message();
        named["op"] = json!("filename_hint");
        assert!(!serde_json::from_value::<Request>(named)
            .unwrap()
            .permits_payload(&good));
        for (key, value) in [
            ("workspace", json!("local")),
            ("ok", json!(false)),
            ("tasks", json!([])),
            ("ticket", json!("unexpected")),
            ("saved_input", json!({})),
        ] {
            let mut bad = good.clone();
            bad[key] = value;
            assert!(!req.permits_payload(&bad), "{key}");
        }
        assert!(req.permits_payload(&json!({"ok":false,"error":"Unavailable"})));
        assert!(!req.permits_payload(&json!({"ok":false,"error":"Unavailable","list_hint":null})));
        for (key, value) in [
            ("id", json!(PROJECT)),
            ("digest", json!("c".repeat(64))),
            ("attempt", json!(2)),
            ("attempt", json!(1.0)),
            ("state", json!("draft")),
            ("snapshot", json!({})),
            ("matches", Value::Null),
            ("excluded", json!({})),
            ("excluded", json!({"role":"test","line":0})),
            ("excluded", json!({"role":"regression","line":16385})),
            ("excluded", json!({"role":"test","line":1.0})),
            ("excluded", json!({"role":"helper","line":8})),
            ("excluded", json!({"role":"test","line":8,"origin":PROJECT})),
        ] {
            let mut bad = good.clone();
            bad["list_hint"][key] = value;
            assert!(!req.permits_payload(&bad), "{key}");
        }
        let mut missing = good.clone();
        missing["list_hint"]
            .as_object_mut()
            .unwrap()
            .remove("excluded");
        missing["list_hint"]["other"] = Value::Null;
        assert!(!req.permits_payload(&missing));
        for (key, value) in [
            ("origin", json!(ID)),
            ("origin", json!("0".repeat(24))),
            ("artifact", json!("x")),
            ("function", json!("bad.name")),
            ("examples", json!(129)),
            ("source", json!("bytes")),
            ("test", json!("bytes")),
            ("approval", json!(true)),
        ] {
            let mut bad = good.clone();
            bad["list_hint"]["matches"][1][key] = value;
            assert!(!req.permits_payload(&bad), "{key}");
        }
    }

    #[test]
    fn list_hint_only_parallel_strictly_ordered_boolean_choices() {
        let req: Request = serde_json::from_value(message()).unwrap();
        assert_eq!(req.reply_cap(), 16 * 1024);
        for width in 1..=4 {
            let mut good = reply(width);
            assert!(req.permits_payload(&good));
            assert!(serde_json::to_vec(&good).unwrap().len() <= req.reply_cap());
            good["list_hint"]["excluded"] = json!({"role":"regression","line":16384});
            assert!(req.permits_payload(&good));
            good["list_hint"]["matches"] = json!([]);
            assert!(req.permits_payload(&good));
        }
        for probes in [
            json!([]),
            json!(["empty", "empty"]),
            json!(["bad"]),
            json!(["case", false]),
            json!(["case", "empty", "trim", "nfc", "other"]),
        ] {
            let mut bad = reply(1);
            bad["list_hint"]["matches"] = json!([]);
            bad["list_hint"]["probes"] = probes;
            assert!(!req.permits_payload(&bad));
        }
        for invalid in [
            json!([]),
            json!([true]),
            json!([false, 0]),
            json!([false, "true"]),
            json!([false, false]),
            json!([true, true]),
            json!([true, false, true]),
        ] {
            let mut bad = reply(2);
            bad["list_hint"]["matches"][1]["answers"] = invalid;
            assert!(!req.permits_payload(&bad));
        }
        let mut reversed = reply(4);
        reversed["list_hint"]["matches"]
            .as_array_mut()
            .unwrap()
            .swap(7, 8);
        assert!(!req.permits_payload(&reversed));
    }
}
