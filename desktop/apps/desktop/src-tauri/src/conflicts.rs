//! A comparison reads two original patches. It cannot request a grant,
//! an origin by ID, a file, or a relocation to the current task.
use super::{opaque, valid_text, Request};
use serde::{Deserialize, Deserializer};
use serde_json::{json, Value};

pub(super) fn present<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    d: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(d).map(Some)
}

pub(super) fn valid(count: u64, pair: Option<[u64; 2]>, commitment: Option<&str>) -> bool {
    if !(2..=9_007_199_254_740_991).contains(&count) {
        return false;
    }
    match (pair, commitment) {
        (None | Some([1, 2]), None) => true,
        (Some([a, b]), Some(s)) => {
            a != b && (1..=count).contains(&a) && (1..=count).contains(&b) && opaque(s, 64)
        }
        _ => false,
    }
}

/// A recheck can only echo the bound request, without its operation tag.
pub(super) fn permits_status(request: &Request, response: &Value) -> bool {
    if response["ok"] == false {
        return super::composer::empty_failure(response);
    }
    let Ok(Value::Object(mut fields)) = serde_json::to_value(request) else {
        return false;
    };
    fields.remove("op");
    response.as_object().is_some_and(|o| o.len() == 3)
        && response["ok"] == true
        && response["workspace"]
            .as_str()
            .is_some_and(|s| opaque(s, 24))
        && response["conflict_status"].as_object() == Some(&fields)
}

fn choice(v: &Value, parent: &str) -> bool {
    v.as_object().is_some_and(|o| o.len() == 6)
        && v["origin"]
            .as_str()
            .is_some_and(|id| id != parent && opaque(id, 24))
        && v["artifact"].as_str().is_some_and(|s| opaque(s, 64))
        && v["title"].as_str().is_some_and(|s| valid_text(s, 4096))
        && v["preview"]
            .as_str()
            .is_some_and(|s| valid_text(s, 64 * 1024) && s.starts_with("--- a/"))
        && v["goal_changed"].is_boolean()
        && v["test_changed"].is_boolean()
}

pub(super) fn permits(request: &Request, response: &Value) -> bool {
    let Request::Conflicts {
        id,
        digest,
        state,
        attempt,
        count,
        pair,
        commitment,
    } = request
    else {
        return false;
    };
    let result = &response["conflicts"];
    let Some([a, b]) = result["choices"].as_array().map(Vec::as_slice) else {
        return false;
    };
    let shape = match pair {
        None => commitment.is_none() && result.as_object().is_some_and(|o| o.len() == 6),
        Some(indices) => {
            result.as_object().is_some_and(|o| o.len() == 8)
                && result["pair"] == json!(indices)
                && result["commitment"].as_str().is_some_and(|s| {
                    opaque(s, 64) && commitment.as_deref().is_none_or(|expected| s == expected)
                })
        }
    };
    response.as_object().is_some_and(|o| o.len() == 3)
        && response["ok"] == true
        && response["workspace"]
            .as_str()
            .is_some_and(|s| opaque(s, 24))
        && shape
        && result["id"] == id.as_str()
        && result["digest"] == digest.as_str()
        && result["state"] == state.as_str()
        && result["attempt"].as_u64() == Some(*attempt)
        && result["count"].as_u64() == Some(*count)
        && choice(a, id)
        && choice(b, id)
        && a["origin"] != b["origin"]
        && a["artifact"] != b["artifact"]
        && a["preview"] != b["preview"]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "requires the offline ARM64 guest, no model"]
    fn named_project_guest_conflicts_round_trip_through_native_wire() {
        use std::{fs, io::Read, os::unix::fs::DirBuilderExt, path::PathBuf};

        struct Sandbox(PathBuf);
        impl Drop for Sandbox {
            fn drop(&mut self) {
                fs::remove_dir_all(&self.0).unwrap();
            }
        }
        let mut nonce = [0; 16];
        fs::File::open("/dev/urandom")
            .unwrap()
            .read_exact(&mut nonce)
            .unwrap();
        let project = &souldex_workbench::hash(nonce)[..24];
        let root = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(format!("souldex-conflicts-{project}"));
        fs::DirBuilder::new().mode(0o700).create(&root).unwrap();
        let sandbox = Sandbox(root);
        let dir = sandbox.0.join("projects").join(project);
        fs::create_dir_all(&dir).unwrap();

        // projects::route lives in the CLI binary. Like the folder tests, mirror
        // its workspace envelope only. Catalog registration and locking are not
        // under test. All inner replies, including memory and previews, are real.
        let send = |msg: Value| {
            let view = if msg.get("digest").is_some() {
                json!({"focus":msg["id"]})
            } else {
                json!({})
            };
            let req: Request = serde_json::from_value(msg).unwrap();
            let bytes = req
                .wire(project, Some(&serde_json::from_value(view).unwrap()))
                .unwrap();
            let mut q: Value = serde_json::from_slice(&bytes).unwrap();
            let workspace = q.as_object_mut().unwrap().remove("workspace").unwrap();
            assert_eq!(workspace, project);
            souldex_workbench::ipc(&dir, &q).map(|mut r| {
                r["workspace"] = workspace;
                assert!(req.permits_payload(&r), "{}", q["op"]);
                assert!(req.matches_workspace(project, &r));
                r
            })
        };
        let ok = |msg| {
            let r = send(msg).unwrap();
            assert_eq!(r["ok"], true, "{}", r["error"]);
            r
        };
        let source = "export function fee(n: number): number {\n  return n + 1\n}\n";
        let created = ok(
            json!({"op":"create","goal":"Double the quantity","locale":"en",
            "no_model":true,"input":{"target":"fee.ts","source":source,"test_name":"fee.test.ts",
            "test":"import assert from 'node:assert/strict'\nimport {fee} from './fee.ts'\nassert.equal(fee(9), 18)\n"}}),
        );
        let parent = &created["tasks"][0];
        let id = &parent["id"];
        let digest = &parent["base"];
        let verified = ["n + n", "n * 2", "2 * n"].map(|edit| {
            let draft = ok(json!({"op":"branch","id":id,"digest":digest,
                "replacement":source.replace("n + 1", edit)}));
            let child = &draft["tasks"][0];
            assert_eq!(child["manual"], true);
            let ran = ok(json!({"op":"run","id":child["id"],"digest":child["base"],"attempt":0}));
            let t = &ran["tasks"][0];
            assert_eq!(t["state"], "review", "{}", t["events"]);
            assert_eq!(t["checks"][0]["passed"], false);
            assert_eq!(t["checks"][1]["passed"], true);
            assert!(t["usage"]["input"] == 0 && t["usage"]["output"] == 0);
            let fact = &ran["memory"][0];
            assert_eq!(fact["task_id"], t["id"]);
            assert_eq!(fact["artifact"], t["artifact"]);
            assert_eq!(
                t["artifact"],
                souldex_workbench::hash(t["patch"].as_str().unwrap())
            );
            (
                json!({"origin":t["id"],"artifact":t["artifact"],"title":t["title"],
                    "preview":t["patch"],"goal_changed":false,"test_changed":false}),
                fact["id"].clone(),
            )
        });
        let query = |count| {
            let recall = ok(json!({"op":"recall","id":id,"digest":digest}));
            assert_eq!(
                recall["recall"],
                json!({"id":id,"digest":digest,"state":"conflict","count":count})
            );
            assert_eq!(recall["tasks"].as_array().unwrap().len(), 4);
            json!({"op":"conflicts","id":id,"digest":digest,"attempt":0,"state":"draft","count":count})
        };
        let [(old, _), (middle, _), (new, fact)] = verified;
        let mut q = query(3);
        q["pair"] = json!([1, 2]);
        let first = ok(q.clone());
        assert_eq!(first["conflicts"]["choices"], json!([new, middle]));
        let token = &first["conflicts"]["commitment"];
        q["pair"] = json!([3, 1]);
        q["commitment"] = token.clone();
        assert_eq!(ok(q.clone())["conflicts"]["choices"], json!([old, new]));
        let mut status = q.clone();
        status["op"] = json!("conflict_status");
        let mut fields = q.clone();
        fields.as_object_mut().unwrap().remove("op");
        assert_eq!(
            ok(status.clone()),
            json!({"ok":true,"workspace":project,"conflict_status":fields})
        );
        let reuse = send(json!({"op":"reuse","id":id,"digest":digest,"ticket":token})).unwrap();
        assert!(reuse["ok"] == false && reuse.get("created_id").is_none());
        ok(json!({"op":"forget","id":fact}));
        assert!(send(status).is_err());
        assert_eq!(
            send(q).unwrap_err().to_string(),
            "Conflict changed. Review again."
        );
        let legacy = ok(query(2));
        assert_eq!(legacy["conflicts"]["choices"], json!([middle, old]));
        let mut pair = query(2);
        pair["pair"] = json!([1, 2]);
        let reopened = ok(pair.clone());
        pair["op"] = json!("conflict_status");
        pair["commitment"] = reopened["conflicts"]["commitment"].clone();
        assert_eq!(ok(pair)["conflict_status"]["count"], 2);
    }

    #[test]
    fn conflict_status_requires_a_scoped_pair_and_returns_only_its_binding() {
        let project = "e".repeat(24);
        let id = "d".repeat(24);
        let msg = json!({"op":"conflict_status","id":id,"digest":"a".repeat(64),
            "state":"draft","attempt":0,"count":2,"pair":[1,2],"commitment":"b".repeat(64)});
        let req: Request = serde_json::from_value(msg.clone()).unwrap();
        let view = serde_json::from_value(json!({"focus":id})).unwrap();
        let wire = req.wire(&project, Some(&view)).unwrap();
        let mut expected = msg.clone();
        expected["workspace"] = json!(project);
        expected["view"] = json!({"focus":id});
        assert_eq!(serde_json::from_slice::<Value>(&wire).unwrap(), expected);
        assert_eq!(req.wire("local", Some(&view)), Err("invalid_workspace"));
        assert_eq!(req.wire(&project, None), Err("invalid_view"));
        for bad in [
            json!({}),
            json!({"focus":project}),
            json!({"focus":id,"query":""}),
        ] {
            let scope = serde_json::from_value(bad).unwrap();
            assert_eq!(req.wire(&project, Some(&scope)), Err("invalid_view"));
        }
        for key in msg.as_object().unwrap().keys() {
            let mut missing = msg.clone();
            missing.as_object_mut().unwrap().remove(key);
            assert!(serde_json::from_value::<Request>(missing).is_err(), "{key}");
        }
        for (key, value) in [
            ("pair", Value::Null),
            ("pair", json!([1, 1])),
            ("pair", json!([1, 3])),
            ("pair", json!([1.0, 2])),
            ("commitment", Value::Null),
            ("commitment", json!("A".repeat(64))),
            ("count", json!(1)),
            ("attempt", json!(9_007_199_254_740_992u64)),
            ("state", json!("review")),
            ("ticket", json!("extra")),
        ] {
            let mut bad = msg.clone();
            bad[key] = value;
            assert!(
                serde_json::from_value::<Request>(bad).map_or(true, |q| !q.validate()),
                "{key}"
            );
        }
        let mut fields = msg;
        fields.as_object_mut().unwrap().remove("op");
        let r = json!({"ok":true,"workspace":project,"conflict_status":fields});
        assert!(req.permits_payload(&r));
        assert!(req.matches_workspace(&project, &r));
        assert!(!req.matches_workspace(&id, &r));
        for (key, value) in [
            ("commitment", json!("c".repeat(64))),
            ("pair", json!([2, 1])),
            ("state", json!("failed")),
            ("attempt", json!(1)),
            ("count", json!(3)),
            ("digest", json!("d".repeat(64))),
            ("id", json!(project)),
            ("choices", json!([])),
        ] {
            let mut bad = r.clone();
            bad["conflict_status"][key] = value;
            assert!(!req.permits_payload(&bad), "{key}");
        }
        let list = Request::List {};
        assert!(!list.permits_payload(&r));
        assert!(!list.permits_payload(&json!({"ok":true,"memory":[r]})));
        let mut extra = r.clone();
        extra["tasks"] = json!([]);
        assert!(!req.permits_payload(&extra));
        assert!(req.permits_payload(&json!({"ok":false,"error":"Conflict changed"})));
        assert!(!req.permits_payload(
            &json!({"ok":false,"error":"Conflict changed","conflict_status":fields})
        ));
    }

    #[test]
    fn pair_protocol_requires_two_distinct_ordinals_and_a_bound_follow_up() {
        let id = "d".repeat(24);
        let project = "e".repeat(24);
        let msg = json!({"op":"conflicts","id":id,"digest":"a".repeat(64),
            "state":"draft","attempt":0,"count":4,"pair":[1,2]});
        let first: Request = serde_json::from_value(msg.clone()).unwrap();
        let view = serde_json::from_value(json!({"focus":id})).unwrap();
        assert!(first.wire("local", Some(&view)).is_err());
        assert!(first.wire(&project, None).is_err());
        let wire = first.wire(&project, Some(&view)).unwrap();
        let sent: Value = serde_json::from_slice(&wire).unwrap();
        assert_eq!(sent["pair"], msg["pair"]);
        assert!(sent.get("commitment").is_none());

        let mut next = msg.clone();
        next["pair"] = json!([4, 2]);
        let denied = |v| serde_json::from_value::<Request>(v).map_or(true, |q| !q.validate());
        assert!(denied(next.clone()));
        next["commitment"] = json!("b".repeat(64));
        let req: Request = serde_json::from_value(next.clone()).unwrap();
        assert!(req.wire(&project, Some(&view)).is_ok());
        for invalid in [
            json!({}),
            json!({"focus":project}),
            json!({"focus":id,"query":"x"}),
        ] {
            let bad = serde_json::from_value(invalid).unwrap();
            assert!(req.wire(&project, Some(&bad)).is_err());
        }
        for (field, value) in [
            ("pair", Value::Null),
            ("pair", json!([1])),
            ("pair", json!([1, 2, 3])),
            ("pair", json!([1, 1])),
            ("pair", json!([0, 2])),
            ("pair", json!([2, 5])),
            ("pair", json!([1, 2.0])),
            ("commitment", Value::Null),
            ("commitment", json!("")),
            ("commitment", json!("A".repeat(64))),
            ("count", json!(3)),
            ("origin", json!(id)),
        ] {
            let mut bad = next.clone();
            bad[field] = value;
            assert!(denied(bad));
        }
        let mut missing = next.clone();
        missing.as_object_mut().unwrap().remove("pair");
        assert!(denied(missing));

        let row = |k: &str| {
            json!({"origin":k.repeat(24),"artifact":k.repeat(64),
            "title":"Review","preview":format!("--- a/price.ts\n+++ b/price.ts\n@@ added {k}"),
            "goal_changed":false,"test_changed":true})
        };
        let mut result = next;
        result.as_object_mut().unwrap().remove("op");
        result["choices"] = json!([row("1"), row("2")]);
        let reply = json!({"ok":true,"workspace":project,"conflicts":result});
        assert!(req.permits_payload(&reply));
        assert!(req.matches_workspace(&project, &reply));
        assert!(!req.matches_workspace(&"f".repeat(24), &reply));
        assert!(!first.permits_payload(&reply));
        for (field, value) in [
            ("pair", json!([2, 4])),
            ("count", json!(3)),
            ("attempt", json!(1)),
            ("commitment", json!("c".repeat(64))),
            ("ticket", json!("private")),
            ("choices", json!([row("1"), row("1")])),
            ("choices", json!([row("1")])),
            ("choices", json!([row("1"), row("2"), row("3")])),
        ] {
            let mut bad = reply.clone();
            bad["conflicts"][field] = value;
            assert!(!req.permits_payload(&bad));
        }
        let mut leak = reply.clone();
        leak["conflicts"]["choices"][1]["source"] = json!("private");
        assert!(!req.permits_payload(&leak));
        let mut error = reply;
        error["ok"] = json!(false);
        assert!(!req.permits_payload(&error));
    }
}
