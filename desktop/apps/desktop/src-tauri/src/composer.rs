//! A saved composer is separate from tasks, approvals and ordinary snapshots.
//! Only a read with the current token can return the saved text and files.
use super::{
    opaque, present_draft_id, present_input, present_revision, Locale, Request, RevisionRef,
    Snapshot, MAX_INPUT, MAX_OUTPUT,
};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{json, Value};

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Content {
    text: String,
    demo: bool,
    no_model: bool,
    locale: Locale,
    #[serde(
        default,
        deserialize_with = "present_input",
        skip_serializing_if = "Option::is_none"
    )]
    input: Option<Snapshot>,
    #[serde(
        default,
        deserialize_with = "present_revision",
        skip_serializing_if = "Option::is_none"
    )]
    revision: Option<RevisionRef>,
    #[serde(
        default,
        deserialize_with = "present_draft_id",
        skip_serializing_if = "Option::is_none"
    )]
    draft_id: Option<String>,
}

// Serde also accepts positional structs and externally tagged unit variants.
// Require the same named fields and locale string on both sides of the bridge.
fn parse(v: &Value) -> Option<Content> {
    if !v.is_object()
        || !v["locale"].is_string()
        || v.get("revision").is_some_and(|r| !r.is_object())
    {
        return None;
    }
    if let Some(input) = v.get("input") {
        if !input.is_object()
            || input.get("regression").is_some_and(|r| !r.is_object())
            || input.get("dependencies").is_some_and(|d| {
                !d.as_array()
                    .is_some_and(|a| a.len() <= 12 && a.iter().all(Value::is_object))
            })
        {
            return None;
        }
    }
    Content::deserialize(v).ok()
}

pub(super) fn content<'de, D: Deserializer<'de>>(d: D) -> Result<Content, D::Error> {
    parse(&Value::deserialize(d)?)
        .ok_or_else(|| serde::de::Error::custom("Invalid composer content"))
}

impl Content {
    pub(super) fn validate(&self) -> bool {
        if self.text.contains('\0')
            || self.text.encode_utf16().take(1001).count() > 1000
            || self.demo && (self.input.is_some() || self.no_model)
            || !self.demo && self.input.is_none() && self.text.trim().is_empty()
            || self.input.as_ref().is_some_and(|i| !i.validate())
        {
            return false;
        }
        match (&self.revision, &self.draft_id) {
            (None, None) => true,
            (Some(source), Some(id)) => {
                self.input.is_some() && source.validate() && opaque(id, 24) && source.id != *id
            }
            _ => false,
        }
    }
}

impl Request {
    pub(super) fn is_composer(&self) -> bool {
        matches!(
            self,
            Self::ComposerInfo {}
                | Self::ComposerSave { .. }
                | Self::ComposerRead { .. }
                | Self::ComposerDelete { .. }
        )
    }

    pub(super) fn reply_cap(&self) -> usize {
        // A read may return a full-size attachment plus a small envelope.
        match self {
            Self::ComposerRead { .. } => MAX_INPUT + 1024,
            Self::ConflictStatus { .. }
            | Self::FilenameHint { .. }
            | Self::ListChoices { .. }
            | Self::ReviseList { .. } => 4096,
            Self::ListHint { .. } => 16 * 1024,
            _ if self.is_composer() => 4096,
            _ => MAX_OUTPUT,
        }
    }
}

fn project(v: &Value) -> bool {
    v.as_str().is_some_and(|s| s == "local" || opaque(s, 24))
}

pub(super) fn has_private_fields(fields: &serde_json::Map<String, Value>) -> bool {
    ["composer", "composer_content", "composer_detached"]
        .iter()
        .any(|k| fields.contains_key(*k))
}

// The CLI may include its empty failure snapshot. Never forward engine error
// strings, model names or additional payloads to the composer.
pub(super) fn empty_failure(v: &Value) -> bool {
    v["error"]
        .as_str()
        .is_some_and(|s| !s.is_empty() && s.len() <= 2048)
        && v.as_object().is_some_and(|fields| {
            fields.iter().all(|(k, x)| match k.as_str() {
                "ok" | "error" => true,
                "workspace" => project(x),
                "tasks" | "memory" => x.as_array().is_some_and(Vec::is_empty),
                "runtime" => {
                    x.as_object().is_some_and(|r| r.len() == 3)
                        && x["available"] == false
                        && x["guest"] == false
                        && x["model"].as_str().is_some_and(|s| s.len() <= 128)
                }
                _ => false,
            })
        })
}

pub(super) fn failure() -> Value {
    json!({"ok":false,"error":"composer_unavailable"})
}

pub(super) fn permits(request: &Request, v: &Value) -> bool {
    if v["ok"] == false {
        return empty_failure(v);
    }
    let read = matches!(request, Request::ComposerRead { .. });
    let detached = v.get("composer_detached").is_some();
    let meta = &v["composer"];
    if v["ok"] != true
        || !project(&v["workspace"])
        || detached && (!read || v["composer_detached"] != true)
        || !v
            .as_object()
            .is_some_and(|r| r.len() == 3 + usize::from(read) + usize::from(detached))
        || !meta.as_object().is_some_and(|m| m.len() == 2)
    {
        return false;
    }
    let (Some(token), Some(at)) = (meta["token"].as_str(), meta["saved_at"].as_u64()) else {
        return false;
    };
    let empty = token.is_empty() && at == 0;
    let saved = opaque(token, 24) && (1..=8_640_000_000_000).contains(&at);
    match request {
        Request::ComposerInfo {} => empty || saved,
        Request::ComposerDelete { .. } => empty,
        Request::ComposerSave { expected, .. } => saved && token != expected.as_str(),
        Request::ComposerRead { token: requested } => {
            saved
                && token == requested.as_str()
                && parse(&v["composer_content"]).is_some_and(|c| {
                    c.validate()
                        && (!detached || c.revision.is_some())
                        && serde_json::to_vec(&c).is_ok_and(|bytes| bytes.len() <= MAX_INPUT)
                })
        }
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::DisplayView;

    const TOKEN: &str = "0123456789abcdef01234567";
    const OTHER: &str = "abcdef0123456789abcdef01";

    fn text() -> Value {
        json!({"text":"  המשך\n","locale":"he","demo":false,"no_model":true})
    }
    fn linked() -> Value {
        json!({"text":"","locale":"en","demo":false,"no_model":false,"draft_id":OTHER,
            "revision":{"id":TOKEN,"digest":"a".repeat(64),"state":"review","attempt":1},
            "input":{"tree":true,"target":"src/value.ts","source":"export const n = 1\r\n",
                "test_name":"tests/value.test.ts","test":"test\n",
                "regression":{"name":"tests/guard.ts","text":"guard"},
                "dependencies":[{"name":"src/z.ts","text":"z"},{"name":"src/a.ts","text":"a"}]}})
    }
    fn save(content: Value) -> Value {
        json!({"op":"composer_save","expected":"","content":content})
    }
    fn accepts(v: Value) -> bool {
        serde_json::from_value::<Request>(v)
            .is_ok_and(|r| r.wire("local", Some(&DisplayView::default())).is_ok())
    }

    #[test]
    fn exact_requests_require_explicit_empty_display_and_scoped_workspace() {
        for q in [
            json!({"op":"composer_info"}),
            save(text()),
            save(linked()),
            json!({"op":"composer_read","token":TOKEN}),
            json!({"op":"composer_delete","token":TOKEN}),
        ] {
            let r: Request = serde_json::from_value(q.clone()).unwrap();
            assert_eq!(r.encode(), Err("invalid_view"));
            for bad in [
                json!({"focus":""}),
                json!({"focus":TOKEN}),
                json!({"query":"x"}),
            ] {
                let view = serde_json::from_value(bad).unwrap();
                assert_eq!(r.wire("local", Some(&view)), Err("invalid_view"));
            }
            let wire = |w| r.wire(w, Some(&DisplayView::default()));
            for bad in ["", "../local", "LOCAL", "0123456789ABCDEF01234567"] {
                assert_eq!(wire(bad), Err("invalid_workspace"));
            }
            assert_eq!(
                serde_json::from_slice::<Value>(&wire("local").unwrap()).unwrap(),
                q
            );
            let mut named = q.clone();
            named["workspace"] = json!(OTHER);
            assert_eq!(
                serde_json::from_slice::<Value>(&wire(OTHER).unwrap()).unwrap(),
                named
            );
            let mut extra = q;
            extra["view"] = json!({});
            assert!(!accepts(extra));
        }
        for bad in [
            json!(null),
            json!(7),
            json!("a".repeat(23)),
            json!("F".repeat(24)),
            json!("a".repeat(25)),
        ] {
            assert!(!accepts(
                json!({"op":"composer_save","content":text(),"expected":bad})
            ));
            assert!(!accepts(json!({"op":"composer_read","token":bad})));
            assert!(!accepts(json!({"op":"composer_delete","token":bad})));
        }
        assert!(!accepts(json!({"op":"composer_save","content":text()})));
        assert!(!accepts(json!({"op":"composer_read","token":""})));
        assert!(!accepts(json!({"op":"composer_delete","token":""})));
    }

    #[test]
    fn attachment_authority_and_text_limits_apply_in_both_directions() {
        let mut emoji = text();
        emoji["text"] = json!("🦉".repeat(500));
        assert!(accepts(save(emoji)));
        let mut demo = json!({"text":"","locale":"he","demo":true,"no_model":false});
        assert!(accepts(save(demo.clone())));
        demo["no_model"] = json!(true);
        assert!(!accepts(save(demo)));
        let mut attached = text();
        attached["text"] = json!("");
        attached["input"] =
            json!({"target":"f.ts","source":"value","test_name":"f.test.ts","test":"test"});
        assert!(accepts(save(attached.clone())));
        let read = Request::ComposerRead {
            token: TOKEN.into(),
        };
        let reply = json!({"ok":true,"workspace":OTHER,"composer":{"token":TOKEN,"saved_at":1},
            "composer_content":linked()});
        assert!(read.permits_payload(&reply));
        let reject = |v: Value| {
            assert!(!accepts(save(v.clone())));
            let mut bad = reply.clone();
            bad["composer_content"] = v;
            assert!(!read.permits_payload(&bad));
        };
        for bad in [
            json!(null),
            json!({}),
            json!(["text", false, false, "he"]),
            json!({"text":"hi","demo":false,"locale":"en"}),
            json!({"text":"hi","demo":false,"no_model":false,"locale":{"he":null}}),
        ] {
            reject(bad);
        }
        for bad in [
            json!(""),
            json!(" \n "),
            json!("\u{0}"),
            json!("🦉".repeat(500) + "a"),
        ] {
            let mut c = text();
            c["text"] = bad;
            reject(c);
        }
        for (ptr, value) in [
            ("/demo", json!(true)),
            ("/locale", json!("fr")),
            ("/draft_id", json!(TOKEN)),
            ("/draft_id", Value::Null),
            ("/revision", Value::Null),
            ("/revision/state", json!("running")),
            ("/input", Value::Null),
            ("/input/source", json!("mixed\r\nlines\n")),
            ("/input/regression", json!(["tests/guard.ts", "guard"])),
            ("/input/dependencies/0", json!(["src/z.ts", "z"])),
            ("/input/dependencies/0/name", json!("src/A.ts")),
        ] {
            let mut c = linked();
            *c.pointer_mut(ptr).unwrap() = value;
            reject(c);
        }
        for field in ["input", "revision", "draft_id"] {
            let mut c = linked();
            c["text"] = json!("text");
            c.as_object_mut().unwrap().remove(field);
            reject(c);
        }
        let mut c = linked();
        c["input"]["replacement"] = json!("unsupported");
        reject(c);
        attached["input"]["source"] = json!("\u{1}".repeat(96 * 1024));
        reject(attached);
    }

    #[test]
    fn only_a_complete_linked_read_can_report_detachment() {
        let read = Request::ComposerRead {
            token: TOKEN.into(),
        };
        let mut reply = json!({"ok":true,"workspace":"local",
            "composer":{"token":TOKEN,"saved_at":8_640_000_000_000u64},
            "composer_content":linked(),"composer_detached":true});
        assert!(read.permits_payload(&reply));
        assert_eq!(reply["composer_content"], linked());
        for invalid in [json!(false), json!(null), json!(1), json!("true")] {
            let mut bad = reply.clone();
            bad["composer_detached"] = invalid;
            assert!(!read.permits_payload(&bad));
        }
        let mut plain = linked();
        for field in ["revision", "draft_id"] {
            let mut bad = reply.clone();
            bad["composer_content"]
                .as_object_mut()
                .unwrap()
                .remove(field);
            assert!(!read.permits_payload(&bad));
            plain.as_object_mut().unwrap().remove(field);
        }
        for unlinked in [text(), plain] {
            let mut bad = reply.clone();
            bad["composer_content"] = unlinked;
            assert!(!read.permits_payload(&bad));
        }
        for ptr in [
            "",
            "/composer_content",
            "/composer_content/input",
            "/composer_content/revision",
        ] {
            let mut bad = reply.clone();
            bad.pointer_mut(ptr).unwrap()["extra"] = json!("private");
            assert!(!read.permits_payload(&bad));
        }
        let mut nested = reply.clone();
        nested.as_object_mut().unwrap().remove("composer_detached");
        nested["composer_content"]["composer_detached"] = json!(true);
        assert!(!read.permits_payload(&nested));
        reply.as_object_mut().unwrap().remove("composer_content");
        assert!(!read.permits_payload(&reply));
        assert!(!Request::ComposerInfo {}.permits_payload(&reply));
    }

    #[test]
    fn only_a_matching_read_can_disclose_saved_content() {
        let info = Request::ComposerInfo {};
        let delete = Request::ComposerDelete {
            token: TOKEN.into(),
        };
        let read = Request::ComposerRead {
            token: TOKEN.into(),
        };
        let save: Request =
            serde_json::from_value(json!({"op":"composer_save","expected":OTHER,"content":text()}))
                .unwrap();
        let empty = json!({"ok":true,"workspace":"local","composer":{"token":"","saved_at":0}});
        let meta = json!({"ok":true,"workspace":"local","composer":{"token":TOKEN,"saved_at":12}});
        let mut full = meta.clone();
        full["composer_content"] = text();
        assert!(info.permits_payload(&empty) && info.permits_payload(&meta));
        assert!(delete.permits_payload(&empty) && !delete.permits_payload(&meta));
        assert!(save.permits_payload(&meta) && !save.permits_payload(&empty));
        assert!(read.permits_payload(&full) && !read.permits_payload(&meta));
        let mut stale = meta.clone();
        stale["composer"]["token"] = json!(OTHER);
        assert!(!save.permits_payload(&stale));
        stale["composer_content"] = text();
        assert!(!read.permits_payload(&stale));
        for (k, v) in [
            ("token", json!("")),
            ("token", json!("Q".repeat(24))),
            ("saved_at", json!(0)),
            ("saved_at", json!(-1)),
            ("saved_at", json!(1.5)),
            ("saved_at", json!(8_640_000_000_001u64)),
            ("extra", json!("private")),
        ] {
            let mut bad = meta.clone();
            bad["composer"][k] = v;
            assert!(!info.permits_payload(&bad));
        }
        let cli = json!({"ok":false,"error":"private","tasks":[],"memory":[],
            "runtime":{"guest":false,"available":false,"model":"local"}});
        assert!(read.permits_payload(&cli));
        assert_eq!(
            failure(),
            json!({"ok":false,"error":"composer_unavailable"})
        );
        for request in [&info, &save, &delete, &Request::List {}] {
            assert!(!request.permits_payload(&full));
        }
        for key in ["composer", "composer_content", "composer_detached"] {
            for ok in [true, false] {
                assert!(!Request::List {}.permits_payload(&json!({"ok":ok,(key):text()})));
                assert!(!Request::List {}
                    .permits_payload(&json!({"ok":ok,"tasks":[{"events":[{(key):text()}]}]})));
            }
            let mut bad = cli.clone();
            bad[key] = text();
            assert!(!read.permits_payload(&bad));
        }
        full["tasks"] = json!([]);
        assert!(!read.permits_payload(&full));
    }
}
