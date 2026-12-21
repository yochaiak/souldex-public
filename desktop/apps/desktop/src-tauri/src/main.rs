//! Local engine requests and unsaved edit protection for the main webview.
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicU8, Ordering};
use std::{collections::HashSet, path::PathBuf, process::Stdio, time::Duration};
use tauri::Manager;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
    sync::Semaphore,
    time::timeout,
};

mod composer;
mod exclusion;
mod harness;
#[allow(dead_code)] // Also used by the separately compiled Workbench and Sandbox.
#[path = "../../../../crates/runtime_layout.rs"]
mod runtime_layout;
#[path = "../../../../crates/data_python.rs"]
mod data_python;
mod soul;
mod studio;
mod conflicts;
mod filename_hint;
#[cfg(target_os = "macos")]
mod folder;
#[cfg(target_os = "macos")]
#[path = "../../../../crates/workbench/src/imports.rs"]
mod imports;
mod list_choices;
mod list_hint;
#[path = "../../../../crates/workbench/src/project_path.rs"]
mod project_path;
mod revision_outcomes;

const MAX_INPUT: usize = 512 * 1024;
const MAX_SOURCE: usize = 96 * 1024;
const MAX_OUTPUT: usize = 8 * 1024 * 1024;
static CHILDREN: Semaphore = Semaphore::const_new(6);

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Locale {
    En,
    He,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Snapshot {
    target: String,
    source: String,
    test_name: String,
    test: String,
    #[serde(
        default,
        deserialize_with = "true_only",
        skip_serializing_if = "std::ops::Not::not"
    )]
    tree: bool,
    #[serde(
        default,
        deserialize_with = "present_regression",
        skip_serializing_if = "Option::is_none"
    )]
    regression: Option<Dependency>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    dependencies: Vec<Dependency>,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Dependency {
    name: String,
    text: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct RevisionRef {
    id: String,
    digest: String,
    attempt: u64,
    state: String,
}

fn revision_ref<'de, D: serde::Deserializer<'de>>(d: D) -> Result<RevisionRef, D::Error> {
    // Struct deserializers also accept positional arrays. Require a named object.
    let fields = serde_json::Map::deserialize(d)?;
    serde_json::from_value(serde_json::Value::Object(fields)).map_err(serde::de::Error::custom)
}

fn present_revision<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<Option<RevisionRef>, D::Error> {
    revision_ref(d).map(Some)
}

fn present_draft_id<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<String>, D::Error> {
    String::deserialize(d).map(Some)
}

// Only omission selects the built-in example. A malformed attachment must
// never silently run the example instead of the selected files.
fn present_input<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<Snapshot>, D::Error> {
    Snapshot::deserialize(d).map(Some)
}
fn present_regression<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<Option<Dependency>, D::Error> {
    Dependency::deserialize(d).map(Some)
}

// Permission to omit the provider is opt-in. An invalid flag must never
// expand the requested scope by silently selecting the automatic route.
fn true_only<'de, D: serde::Deserializer<'de>>(d: D) -> Result<bool, D::Error> {
    if bool::deserialize(d)? {
        Ok(true)
    } else {
        Err(serde::de::Error::custom("Omit this flag or set it to true"))
    }
}

impl Snapshot {
    fn validate(&self) -> bool {
        let content =
            |s: &str, cap| valid_content(s, cap) && (!self.tree || !project_path::sensitive(s));
        if self.dependencies.len() > 12
            || !content(&self.source, MAX_SOURCE)
            || !content(&self.test, 16 * 1024)
            || self
                .dependencies
                .iter()
                .any(|d| !content(&d.text, 48 * 1024))
            || self
                .dependencies
                .iter()
                .map(|d| d.text.len())
                .sum::<usize>()
                > 160 * 1024
        {
            return false;
        }
        if self.tree {
            let deps = self
                .dependencies
                .iter()
                .map(|d| d.name.as_str())
                .collect::<Vec<_>>();
            return self
                .regression
                .as_ref()
                .is_none_or(|r| content(&r.text, 16 * 1024))
                && project_path::layout(
                    &self.target,
                    &self.test_name,
                    self.regression.as_ref().map(|r| r.name.as_str()),
                    &deps,
                );
        }
        let mut names = HashSet::new();
        let mut filename = |name: &str| {
            name.len() <= 128
                && !name.eq_ignore_ascii_case("check.ts")
                && !name.contains("node_modules")
                && matches!(
                    name.rsplit_once('.'),
                    Some((_, "ts" | "js" | "mts" | "mjs"))
                )
                && name.split('.').all(|part| {
                    !part.is_empty()
                        && part
                            .bytes()
                            .all(|c| c.is_ascii_alphanumeric() || b"-_".contains(&c))
                })
                && names.insert(name.to_ascii_lowercase())
        };
        self.regression.is_none()
            && filename(&self.target)
            && filename(&self.test_name)
            && self.dependencies.iter().all(|file| filename(&file.name))
    }
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "lowercase", deny_unknown_fields)]
enum Request {
    List {},
    Projects {},
    #[serde(rename = "new_project")]
    NewProject {
        name: String,
    },
    #[serde(rename = "composer_info")]
    ComposerInfo {},
    #[serde(rename = "composer_save")]
    ComposerSave {
        expected: String,
        #[serde(deserialize_with = "composer::content")]
        content: composer::Content,
    },
    #[serde(rename = "composer_read")]
    ComposerRead {
        token: String,
    },
    #[serde(rename = "composer_delete")]
    ComposerDelete {
        token: String,
    },
    Recall {
        id: String,
        digest: String,
    },
    #[serde(rename = "filename_hint")]
    FilenameHint {
        id: String,
        digest: String,
        state: String,
        attempt: u64,
    },
    #[serde(rename = "list_hint")]
    ListHint {
        id: String,
        digest: String,
        state: String,
        attempt: u64,
    },
    #[serde(rename = "list_choices")]
    ListChoices {
        id: String,
        digest: String,
        state: String,
        attempt: u64,
    },
    #[serde(rename = "revise_list")]
    ReviseList {
        id: String,
        digest: String,
        state: String,
        attempt: u64,
    },
    #[serde(rename = "rules_copy")]
    RulesCopy {
        id: String,
        digest: String,
        attempt: u64,
        state: String,
    },
    Conflicts {
        id: String,
        digest: String,
        state: String,
        attempt: u64,
        count: u64,
        #[serde(
            default,
            deserialize_with = "conflicts::present",
            skip_serializing_if = "Option::is_none"
        )]
        pair: Option<[u64; 2]>,
        #[serde(
            default,
            deserialize_with = "conflicts::present",
            skip_serializing_if = "Option::is_none"
        )]
        commitment: Option<String>,
    },
    #[serde(rename = "conflict_status")]
    ConflictStatus {
        id: String,
        digest: String,
        state: String,
        attempt: u64,
        count: u64,
        pair: [u64; 2],
        commitment: String,
    },
    Compare {
        id: String,
        digest: String,
        ticket: String,
    },
    Reuse {
        id: String,
        digest: String,
        ticket: String,
    },
    Create {
        goal: String,
        locale: Locale,
        #[serde(
            default,
            deserialize_with = "true_only",
            skip_serializing_if = "std::ops::Not::not"
        )]
        no_model: bool,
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
    },
    Revision {
        id: String,
        digest: String,
        attempt: u64,
        state: String,
        #[serde(deserialize_with = "revision_ref")]
        source: RevisionRef,
    },
    Source {
        id: String,
        digest: String,
    },
    Snapshot {
        id: String,
        digest: String,
    },
    Branch {
        id: String,
        digest: String,
        replacement: String,
    },
    Run {
        id: String,
        digest: String,
        attempt: u64,
    },
    Resume {
        id: String,
        digest: String,
        attempt: u64,
    },
    Pause {
        id: String,
        digest: String,
    },
    Cancel {
        id: String,
        digest: String,
    },
    Export {
        id: String,
        digest: String,
    },
    Undo {
        id: String,
        digest: String,
    },
    Remember {
        text: String,
    },
    Forget {
        id: String,
    },
    Revise {
        id: String,
        text: String,
    },
}

fn identifier(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id != "."
        && !id.contains("..")
        && id
            .bytes()
            .all(|ch| ch.is_ascii_alphanumeric() || b"_:-.".contains(&ch))
}

fn valid_text(text: &str, limit: usize) -> bool {
    text.len() <= limit && !text.trim().is_empty() && !text.contains('\0')
}

fn valid_content(text: &str, limit: usize) -> bool {
    valid_text(text, limit)
        && (!text.contains('\r') || text.split("\r\n").all(|part| !part.contains(['\r', '\n'])))
}

fn valid_reference(id: &str, digest: &str) -> bool {
    identifier(id) && digest.len() == 64 && digest.bytes().all(|b| b.is_ascii_hexdigit())
}

// A dedicated display envelope keeps paging and search out of mutation grants.
// Explicit null is invalid for a field, especially the requested focus.
#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(transparent)]
struct DisplayView {
    fields: std::collections::BTreeMap<String, serde_json::Value>,
}

fn opaque(s: &str, len: usize) -> bool {
    s.len() == len
        && s.bytes()
            .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
}

fn revision_fields(id: &str, digest: &str, attempt: u64, state: &str) -> bool {
    opaque(id, 24)
        && opaque(digest, 64)
        && attempt <= 9_007_199_254_740_991
        && matches!(
            state,
            "draft" | "paused" | "failed" | "blocked" | "review" | "complete" | "unchanged"
        )
}

impl RevisionRef {
    fn validate(&self) -> bool {
        revision_fields(&self.id, &self.digest, self.attempt, &self.state)
    }
}

fn no_embedded_private(value: &serde_json::Value) -> bool {
    use serde_json::Value;
    match value {
        Value::Array(items) => items.iter().all(no_embedded_private),
        Value::Object(fields) => {
            !fields.contains_key("revision_review")
                && !fields.contains_key("filename_hint")
                && !fields.contains_key("list_hint")
                && !fields.contains_key("list_choices")
                && !fields.contains_key("revise_list")
                && !fields.contains_key("conflict_status")
                && !fields.contains_key("outcomes")
                && !composer::has_private_fields(fields)
                && fields.values().all(no_embedded_private)
        }
        _ => true,
    }
}

impl DisplayView {
    fn validate(&self, read_only: bool) -> bool {
        self.fields.iter().all(|(key, v)| {
            if key == "events_before" {
                return read_only
                    && v.as_u64()
                        .is_some_and(|n| (1..=9_007_199_254_740_991).contains(&n))
                    && self
                        .fields
                        .get("focus")
                        .and_then(|v| v.as_str())
                        .is_some_and(|id| opaque(id, 24));
            }
            let Some(s) = v.as_str() else { return false };
            match key.as_str() {
                "focus" => s.is_empty() || opaque(s, 24),
                "before" => read_only && opaque(s, 24),
                "memory_before" => {
                    read_only
                        && (opaque(s, 24)
                            || s.strip_prefix("v1-").is_some_and(|raw| opaque(raw, 64)))
                }
                "query" | "memory_query" => read_only && s.len() <= 512 && !s.contains('\0'),
                "memory_filter" => read_only && matches!(s, "notes" | "verified" | "all"),
                _ => false,
            }
        })
    }
}

impl Request {
    fn validate(&self) -> bool {
        use Request::*;
        match self {
            List {} | Projects {} | ComposerInfo {} => true,
            ComposerSave {expected, content} =>
                (expected.is_empty() || opaque(expected,24)) && content.validate(),
            ComposerRead {token} | ComposerDelete {token} => opaque(token,24),
            NewProject {name} => valid_text(name,80) && !name.chars().any(|c|c.is_control()||matches!(c,'/'|'\\'|'\u{061c}'|'\u{200b}'..='\u{200f}'|'\u{2028}'..='\u{202e}'|'\u{2060}'..='\u{206f}'|'\u{feff}')),
            Recall{id,digest}=>valid_reference(id,digest),
            FilenameHint{id,digest,state,attempt} | ListHint{id,digest,state,attempt}
            | ListChoices{id,digest,state,attempt} => {
                state == "failed" && *attempt > 0 && revision_fields(id, digest, *attempt, state)
            }
            ReviseList{id,digest,state,attempt} => {
                matches!(state.as_str(), "review" | "complete") && *attempt > 0
                    && revision_fields(id, digest, *attempt, state)
            }
            Conflicts {count, pair, commitment, ..}
                if !conflicts::valid(*count, *pair, commitment.as_deref()) => false,
            ConflictStatus {count, pair, commitment, ..}
                if !conflicts::valid(*count, Some(*pair), Some(commitment)) => false,
            Conflicts {id,digest,attempt,state,..} | ConflictStatus {id,digest,attempt,state,..}
            | RulesCopy{id,digest,attempt,state} => {
                opaque(id,24) && opaque(digest,64) && *attempt <= 9_007_199_254_740_991
                    && matches!(state.as_str(), "draft" | "paused" | "blocked" | "failed")
            }
            Compare{id,digest,ticket}=>opaque(id,24)&&opaque(digest,64)&&opaque(ticket,64),
            Reuse{id,digest,ticket}=>valid_reference(id,digest)&&valid_reference(id,ticket),
            Create { goal, input, no_model, revision, draft_id, .. } => {
                valid_text(goal, 4096) && (input.is_some() || (!*no_model && revision.is_none()))
                    && revision.as_ref().is_none_or(RevisionRef::validate)
                    && draft_id.as_ref().is_none_or(|id| opaque(id, 24)
                        && revision.as_ref().is_some_and(|source| source.id != *id))
                    && input.as_ref().is_none_or(crate::Snapshot::validate)
            }
            Revision { id, digest, attempt, state, source } => {
                revision_fields(id, digest, *attempt, state) && source.validate() && *id != source.id
            }
            Remember { text } => valid_text(text, 2048),
            Revise { id, text } => identifier(id) && valid_text(text, 2048),
            Forget { id } => identifier(id),
            Branch {
                id,
                digest,
                replacement,
            } => valid_reference(id, digest) && valid_content(replacement, MAX_SOURCE),
            Run {id,digest,attempt} | Resume {id,digest,attempt} =>
                valid_reference(id,digest) && *attempt <= 9_007_199_254_740_991,
            Source { id, digest }
            | Snapshot { id, digest }
            | Pause { id, digest }
            | Cancel { id, digest }
            | Export { id, digest }
            | Undo { id, digest } => valid_reference(id, digest),
        }
    }

    fn wire(&self, workspace: &str, view: Option<&DisplayView>) -> Result<Vec<u8>, &'static str> {
        if !self.validate() {
            return Err("invalid_request");
        }
        if self.is_composer() && !view.is_some_and(|v| v.fields.is_empty()) {
            return Err("invalid_view");
        }
        if let Self::Snapshot { id, .. }
        | Self::FilenameHint { id, .. }
        | Self::ListHint { id, .. }
        | Self::ListChoices { id, .. }
        | Self::ReviseList { id, .. }
        | Self::Revision { id, .. }
        | Self::Compare { id, .. }
        | Self::Conflicts { id, .. }
        | Self::ConflictStatus { id, .. }
        | Self::RulesCopy { id, .. } = self
        {
            if !view.is_some_and(|v| {
                v.fields.len() == 1 && v.fields.get("focus").and_then(|f| f.as_str()) == Some(id)
            }) {
                return Err("invalid_view");
            }
        }
        // JSON escaping can expand an otherwise valid source beyond the
        // engine's stdin cap. Check the actual bytes before launching it.
        let named = opaque(workspace, 24);
        if !named
            && (workspace != "local"
                || matches!(
                    self,
                    Self::Recall { .. }
                        | Self::FilenameHint { .. }
                        | Self::ListHint { .. }
                        | Self::Reuse { .. }
                        | Self::Compare { .. }
                        | Self::Conflicts { .. }
                        | Self::ConflictStatus { .. }
                ))
        {
            return Err("invalid_workspace");
        }
        let mut payload = serde_json::to_value(self).map_err(|_| "invalid_request")?;
        if named {
            payload["workspace"] = serde_json::Value::String(workspace.to_owned())
        }
        if let Some(view) = view {
            if !view.validate(matches!(self, Self::List {})) {
                return Err("invalid_view");
            }
            if !self.is_composer() && !matches!(self, Self::Projects {} | Self::NewProject { .. }) {
                payload["view"] = serde_json::to_value(&view.fields).map_err(|_| "invalid_view")?;
            }
        }
        let wire = serde_json::to_vec(&payload).map_err(|_| "invalid_request")?;
        if wire.len() > MAX_INPUT {
            return Err("too_large");
        }
        Ok(wire)
    }
    // A copy request has no authority to transfer file contents. Check
    // disclosures at the bridge before handing any payload to the WebView.
    fn permits_payload(&self, response: &serde_json::Value) -> bool {
        if matches!(self, Self::FilenameHint { .. }) {
            return filename_hint::permits(self, response);
        }
        if matches!(self, Self::ListHint { .. }) {
            return list_hint::permits(self, response);
        }
        if matches!(self, Self::ListChoices { .. } | Self::ReviseList { .. }) {
            return list_choices::permits(self, response);
        }
        if self.is_composer() {
            return composer::permits(self, response);
        }
        if matches!(self, Self::ConflictStatus { .. }) {
            return conflicts::permits_status(self, response);
        }
        if matches!(self, Self::Conflicts { .. }) && response["ok"] == true {
            return conflicts::permits(self, response);
        }
        let kind = match self {
            Self::Snapshot { .. } => Some("saved_input"),
            Self::Revision { .. } => Some("revision_review"),
            Self::Compare { .. } => Some("comparison"),
            Self::Conflicts { .. } => Some("conflicts"),
            Self::Source { .. } => Some("editable"),
            Self::Recall { .. } => Some("recall"),
            _ => None,
        };
        let fields = [
            "saved_input",
            "revision_review",
            "comparison",
            "conflicts",
            "editable",
            "recall",
        ];
        let success = response["ok"] == true;
        if let Self::Revision {
            id,
            digest,
            attempt,
            state,
            source,
        } = self
        {
            let review = &response["revision_review"];
            if success {
                return response.as_object().is_some_and(|object| {
                    object
                        .keys()
                        .all(|k| matches!(k.as_str(), "ok" | "workspace" | "revision_review"))
                }) && response.get("workspace").is_none_or(no_embedded_private)
                    && review.as_object().is_some_and(|fields| {
                        !fields.contains_key("revision_review")
                            && !fields.contains_key("filename_hint")
                            && !fields.contains_key("list_hint")
                            && !fields.contains_key("list_choices")
                            && !fields.contains_key("revise_list")
                            && !composer::has_private_fields(fields)
                            && fields.values().all(no_embedded_private)
                    })
                    && review["id"] == id.as_str()
                    && review["digest"] == digest.as_str()
                    && review["attempt"].as_u64() == Some(*attempt)
                    && review["state"] == state.as_str()
                    && serde_json::to_value(source).is_ok_and(|r| r == review["source"])
                    && review["previous_goal"].is_string()
                    && review["current_goal"].is_string()
                    && review["previous_no_model"].is_boolean()
                    && review["current_no_model"].is_boolean()
                    && review["files"].is_array()
                    && revision_outcomes::valid(review, source.attempt, *attempt);
            }
        }
        // Includes failed revision reads. Only the explicit success above
        // can carry these object keys. Never scan user text for field names.
        if !response.is_object() || !no_embedded_private(response) {
            return false;
        }
        fields
            .iter()
            .all(|key| response.get(*key).is_some() == (success && kind == Some(*key)))
            && response["tasks"].as_array().is_none_or(|rows| {
                rows.iter()
                    .all(|t| fields.iter().all(|key| t.get(*key).is_none()))
            })
    }

    fn matches_workspace(&self, workspace: &str, response: &serde_json::Value) -> bool {
        matches!(self, Self::Projects {} | Self::NewProject { .. })
            || response["workspace"] == workspace
    }

    #[cfg(test)]
    fn encode_in(&self, workspace: &str) -> Result<Vec<u8>, &'static str> {
        self.wire(workspace, None)
    }
    #[cfg(test)]
    fn encode(&self) -> Result<Vec<u8>, &'static str> {
        self.encode_in("local")
    }
}

fn engine() -> Result<(PathBuf, PathBuf), &'static str> {
    // Bundles always use the actual executable's sibling, even with debug
    // assertions enabled. The compiled development path is only for a loose
    // development executable, where the existing override remains supported.
    let development = harness::root();
    let layout = runtime_layout::Layout::current(&development).map_err(|_| "engine_location")?;
    if let Some(dir) = layout.bundle_executables() {
        use std::os::unix::fs::PermissionsExt;
        let bin = dir.join("souldex-workbench");
        let metadata = bin.symlink_metadata().map_err(|_| "engine_missing")?;
        if !metadata.is_file() || metadata.permissions().mode() & 0o022 != 0 {
            return Err("engine_location");
        }
        return Ok((bin, dir.to_owned()));
    }
    #[cfg(debug_assertions)]
    {
        let cwd = layout.assets().map_err(|_| "engine_location")?;
        let bin = std::env::var_os("SOULDEX_BIN")
            .map(PathBuf::from)
            .unwrap_or_else(|| cwd.join("crates/workbench/target/debug/souldex-workbench"));
        Ok((bin, cwd))
    }
    #[cfg(not(debug_assertions))]
    {
        let cwd = runtime_layout::executable().map_err(|_| "engine_location")?
            .parent().ok_or("engine_location")?.to_owned();
        Ok((cwd.join("souldex-workbench"), cwd))
    }
}

async fn dispatch(
    message: Request,
    workspace: &str,
    view: DisplayView,
) -> Result<serde_json::Value, &'static str> {
    let wire = message.wire(workspace, Some(&view))?;
    let _slot = CHILDREN.try_acquire().map_err(|_| "busy")?;
    let (bin, cwd) = engine()?;
    let meta = bin.symlink_metadata().map_err(|_| "engine_missing")?;
    if !bin.is_absolute() || !meta.is_file() {
        return Err("engine_location");
    }
    let limit = if matches!(message, Request::Run { .. } | Request::Resume { .. }) {
        420
    } else {
        15
    };
    let mut cmd = Command::new(bin);
    cmd.arg("ipc")
        .current_dir(cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .env_clear()
        .env(
            "PATH",
            "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
        )
        .env("LANG", "en_US.UTF-8");
    // A launcher-selected isolated journal must scope both paired processes.
    // The Workbench independently validates this opaque identifier.
    for key in ["HOME", "TMPDIR", "SOULDEX_STUDIO_NAMESPACE"] {
        if let Some(value) = std::env::var_os(key) {
            cmd.env(key, value);
        }
    }
    // Detach an active task on normal app shutdown. Explicit cancel uses a
    // second, narrowly scoped request. Stop a runaway child on an IPC fault.
    let mut child = cmd.spawn().map_err(|_| "engine_launch")?;
    let max_output = message.reply_cap();
    let mut stdout = child
        .stdout
        .take()
        .ok_or("engine_io")?
        .take((max_output + 1) as u64);
    let mut bytes = Vec::new();
    let result = timeout(Duration::from_secs(limit), async {
        let mut stdin = child.stdin.take().ok_or("engine_io")?;
        stdin.write_all(&wire).await.map_err(|_| "engine_io")?;
        drop(stdin);
        stdout
            .read_to_end(&mut bytes)
            .await
            .map_err(|_| "engine_io")?;
        if bytes.len() > max_output {
            return Err("too_large");
        }
        let status = child.wait().await.map_err(|_| "engine_io")?;
        let response: serde_json::Value = serde_json::from_slice(&bytes).map_err(|_| "protocol")?;
        if !message.permits_payload(&response) {
            return Err("protocol");
        }
        match response.get("ok").and_then(|x| x.as_bool()) {
            Some(false) if message.is_composer() => Ok(composer::failure()),
            Some(false) if matches!(message, Request::FilenameHint { .. }) => {
                Ok(serde_json::json!({"ok":false,"error":"filename_hint_unavailable"}))
            }
            Some(false) if matches!(message, Request::ListHint { .. }) => {
                Ok(serde_json::json!({"ok":false,"error":"list_hint_unavailable"}))
            }
            Some(false) if matches!(message, Request::ListChoices { .. }) => {
                Ok(serde_json::json!({"ok":false,"error":"list_choices_unavailable"}))
            }
            Some(false) if matches!(message, Request::ReviseList { .. }) => {
                Ok(serde_json::json!({"ok":false,"error":"revise_list_unavailable"}))
            }
            Some(false) => Ok(response),
            Some(true) if status.success() && message.matches_workspace(workspace, &response) => {
                Ok(response)
            }
            _ => Err("protocol"),
        }
    })
    .await
    .unwrap_or(Err("timeout"));
    if result.is_err() {
        let _ = child.kill().await;
    }
    result
}

#[tauri::command]
async fn request(
    window: tauri::WebviewWindow,
    workspace: String,
    message: Request,
    view: Option<DisplayView>,
) -> Result<serde_json::Value, &'static str> {
    if window.label() != "main" {
        return Err("wrong_window");
    }
    if message.is_composer() && view.is_none() {
        return Err("invalid_view");
    }
    dispatch(message, &workspace, view.unwrap_or_default()).await
}

// A single atomic read decides which outstanding edits to review first.
// Neither webview command can clear the other's flag or supply event text.
#[derive(Default)]
struct EditGuard(AtomicU8);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Edit {
    Copy = 1,
    Composer = 2,
}

impl EditGuard {
    fn update(&self, label: &str, edit: Edit, dirty: bool) -> Result<(), &'static str> {
        if label != "main" {
            return Err("wrong_window");
        }
        if dirty {
            self.0.fetch_or(edit as u8, Ordering::Release);
        } else {
            self.0.fetch_and(!(edit as u8), Ordering::Release);
        }
        Ok(())
    }

    fn pending(&self) -> Option<Edit> {
        let flags = self.0.load(Ordering::Acquire);
        [Edit::Copy, Edit::Composer]
            .into_iter()
            .find(|edit| flags & *edit as u8 != 0)
    }
}

#[tauri::command]
fn editor_guard(
    window: tauri::WebviewWindow,
    dirty: bool,
    state: tauri::State<'_, EditGuard>,
) -> Result<(), &'static str> {
    state.update(window.label(), Edit::Copy, dirty)
}

#[tauri::command]
fn composer_guard(
    window: tauri::WebviewWindow,
    dirty: bool,
    state: tauri::State<'_, EditGuard>,
) -> Result<(), &'static str> {
    state.update(window.label(), Edit::Composer, dirty)
}

fn warn_before_close(handle: &tauri::AppHandle) -> bool {
    let script = match handle.state::<EditGuard>().pending() {
        Some(Edit::Copy) => "window.dispatchEvent(new Event('souldex-close-copy'))",
        Some(Edit::Composer) => "window.dispatchEvent(new Event('souldex-close-composer'))",
        None => return false,
    };
    let Some(window) = handle.get_webview_window("main") else {
        return false;
    };
    let _ = window.eval(script);
    true
}

fn main() {
    #[cfg(target_os = "macos")]
    // SAFETY: set the process's private journal creation mask before startup.
    unsafe { libc::umask(0o077); }
    if studio::watch::cli() { return }
    let app = tauri::Builder::default().manage(EditGuard::default()).manage(harness::Harness::default());
    #[cfg(target_os = "macos")]
    let app = app
        .manage(folder::Session::default())
        .on_permission_request(|window, kind| {
            use tauri::webview::{PermissionKind, PermissionResponse};
            match kind {
                PermissionKind::Microphone if window.label() == "main" => PermissionResponse::Default,
                PermissionKind::Microphone | PermissionKind::Camera | PermissionKind::DisplayCapture => PermissionResponse::Deny,
                _ => PermissionResponse::Default,
            }
        })
        .invoke_handler(tauri::generate_handler![
            request,
            editor_guard,
            composer_guard,
            harness::infer,
            harness::browser_tool,
            harness::soul_state,
            harness::context_state,
            harness::affine_state,
            harness::polynomial_state,
            harness::projective_state,
            harness::relation_state,
            studio::studio,
            studio::data::data,
            folder::choose_folder,
            folder::read_folder,
            folder::release_folder
        ]);
    #[cfg(not(target_os = "macos"))]
    let app = app.invoke_handler(tauri::generate_handler![
        request,
        editor_guard,
        composer_guard
    ]);
    #[cfg_attr(not(target_os = "macos"), allow(unused_mut))]
    let mut context = tauri::generate_context!();
    #[cfg(target_os = "macos")]
    if std::env::var_os("SOULDEX_STUDIO_NAMESPACE").is_some() {
        // The namespace keeps native journals durable and separate. Use a
        // nonpersistent WebKit store so UI preferences cannot cross profiles.
        if let Some(window) = context
            .config_mut()
            .app
            .windows
            .iter_mut()
            .find(|window| window.label == "main")
        {
            window.incognito = true;
        }
    }
    app.build(context)
        .expect("desktop runtime failed")
        .run(|handle, event| match event {
            tauri::RunEvent::WindowEvent {
                label,
                event: tauri::WindowEvent::CloseRequested { api, .. },
                ..
            } if label == "main" && warn_before_close(handle) => api.prevent_close(),
            tauri::RunEvent::ExitRequested {
                api, code: None, ..
            } if warn_before_close(handle) => api.prevent_exit(),
            _ => (),
        });
}

#[cfg(test)]
mod tests {
    #[test]
    fn saved_files_require_exact_task_focus() {
        let id = "e".repeat(24);
        let request = super::Request::Snapshot {
            id: id.clone(),
            digest: "a".repeat(64),
        };
        assert!(request.encode().is_err());
        for value in [
            serde_json::json!({}),
            serde_json::json!({"focus": "b".repeat(24)}),
            serde_json::json!({"focus": id,"query":"x"}),
        ] {
            let view = serde_json::from_value(value).unwrap();
            assert!(request.wire("local", Some(&view)).is_err());
        }
        let view = serde_json::from_value(serde_json::json!({"focus": id})).unwrap();
        assert!(request.wire("local", Some(&view)).is_ok());
    }
    #[test]
    fn restricted_copies_cannot_read_private_attachments() {
        let copy = Request::RulesCopy {
            id: "1".repeat(24),
            digest: "2".repeat(64),
            attempt: 1,
            state: "blocked".into(),
        };
        let compare = Request::Compare {
            id: "1".repeat(24),
            digest: "2".repeat(64),
            ticket: "3".repeat(64),
        };
        assert!(copy.permits_payload(&json!({"ok":true,"tasks":[]})));
        assert!(compare.permits_payload(&json!({"ok":true,"comparison":{}})));
        assert!(!compare.permits_payload(&json!({"ok":true})));
        assert!(!compare.permits_payload(&json!({"ok":false,"comparison":{}})));
        for field in [
            "saved_input",
            "filename_hint",
            "list_hint",
            "list_choices",
            "revise_list",
            "revision_review",
            "comparison",
            "conflicts",
            "editable",
            "recall",
        ] {
            for ok in [true, false] {
                let outer = json!({"ok":ok, (field):{}});
                assert!(!copy.permits_payload(&outer));
                let inner = json!({"ok":ok,"tasks":[{(field):{}}]});
                assert!(!copy.permits_payload(&inner));
            }
        }
    }

    #[test]
    fn rules_copy_accepts_only_a_focused_source_reference() {
        let id = "1".repeat(24);
        let payload = json!({"op":"rules_copy","id":id,"digest":"a".repeat(64),"attempt":1,"state":"blocked"});
        let request: Request = serde_json::from_value(payload.clone()).unwrap();
        assert_eq!(request.wire("local", None), Err("invalid_view"));
        for scope in [
            json!({}),
            json!({"focus":"2".repeat(24)}),
            json!({"focus":id,"before":id}),
        ] {
            let view = serde_json::from_value(scope).unwrap();
            assert_eq!(request.wire("local", Some(&view)), Err("invalid_view"));
        }
        let focus = serde_json::from_value(json!({"focus":id})).unwrap();
        for project in ["local", &"4".repeat(24)] {
            let raw = request.wire(project, Some(&focus)).unwrap();
            let q: serde_json::Value = serde_json::from_slice(&raw).unwrap();
            assert_eq!(q["view"], json!({"focus":id}));
            assert_eq!(q["op"], "rules_copy");
            assert!(q.get("input").is_none() && q.get("no_model").is_none());
        }
        for (field, value) in [
            ("state", json!("review")),
            ("state", json!("running")),
            ("attempt", json!(-1)),
            ("attempt", json!(9007199254740992u64)),
            ("input", json!({})),
            ("no_model", json!(true)),
            ("replacement", json!("arbitrary text")),
            ("digest", json!("a")),
        ] {
            let mut bad = payload.clone();
            bad[field] = value;
            assert!(serde_json::from_value::<Request>(bad).map_or(true, |r| !r.validate()));
        }
    }

    #[test]
    fn conflict_read_requires_the_named_project_and_active_scope() {
        let id = "d".repeat(24);
        let project = "e".repeat(24);
        let msg = json!({"op":"conflicts","id":id,"digest":"a".repeat(64),
            "state":"draft","attempt":0,"count":2});
        let read: Request = serde_json::from_value(msg.clone()).unwrap();
        let view = serde_json::from_value(json!({"focus":id})).unwrap();
        assert_eq!(read.wire("local", Some(&view)), Err("invalid_workspace"));
        assert_eq!(read.wire(&project, None), Err("invalid_view"));
        let wire = read.wire(&project, Some(&view)).unwrap();
        let request: serde_json::Value = serde_json::from_slice(&wire).unwrap();
        assert_eq!(request["op"], "conflicts");
        assert_eq!(request["view"]["focus"], id);
        assert!(request.get("pair").is_none() && request.get("commitment").is_none());
        let choice = |key: &str, replacement: &str| {
            let patch = format!("--- a/price.ts\n+++ b/price.ts\n@@ -1,1 +1,1 @@\n-export const price = 1\n+export const price = {replacement}\n");
            json!({"origin":key.repeat(24),"artifact":souldex_workbench::hash(&patch),
                "title":"Correct the price","preview":patch,"goal_changed":false,"test_changed":false})
        };
        let a = choice("1", "2");
        let b = choice("2", "1 + 1");
        let reply = json!({"ok":true,"workspace":project,"conflicts":{
            "id":id,"digest":msg["digest"],"state":"draft","attempt":0,"count":2,"choices":[a,b]
        }});
        assert!(read.permits_payload(&reply));
        assert!(!read.permits_payload(&json!({"ok":true,"workspace":project,"conflicts":{}})));
        assert!(!read.permits_payload(&json!({"ok":false,"conflicts":{}})));
        for (key, value) in [
            ("count", json!(3)),
            ("attempt", json!(1)),
            ("id", json!(project)),
            ("state", json!("failed")),
            ("digest", json!("f".repeat(64))),
            ("choices", json!([a])),
            ("choices", json!([a, a])),
            ("choices", json!([a, b, a])),
            ("pair", json!([1, 2])),
            ("commitment", json!("b".repeat(64))),
        ] {
            let mut bad = reply.clone();
            bad["conflicts"][key] = value;
            assert!(!read.permits_payload(&bad), "{key}");
        }
        let mut leak = reply.clone();
        leak["conflicts"]["choices"][0]["ticket"] = json!("private");
        assert!(!read.permits_payload(&leak));
        let mut extra = reply;
        extra["source"] = json!("private");
        assert!(!read.permits_payload(&extra));
        for (key, value) in [
            ("count", json!(1)),
            ("state", json!("complete")),
            ("attempt", json!(-1)),
            ("ticket", json!("x")),
        ] {
            let mut bad = msg.clone();
            bad[key] = value;
            assert!(serde_json::from_value::<Request>(bad).map_or(true, |r| !r.validate()));
        }
    }

    #[test]
    fn compare_requires_one_named_project_and_the_bound_parent() {
        let id = "1".repeat(24);
        let project = "2".repeat(24);
        let payload =
            json!({"op":"compare","id":id,"digest":"a".repeat(64),"ticket":"b".repeat(64)});
        let request: Request = serde_json::from_value(payload.clone()).unwrap();
        let focus = serde_json::from_value(json!({"focus":id})).unwrap();
        assert_eq!(
            request.wire("local", Some(&focus)),
            Err("invalid_workspace")
        );
        assert_eq!(request.wire(&project, None), Err("invalid_view"));
        for invalid in [
            json!({}),
            json!({"focus":project}),
            json!({"focus":id,"query":"x"}),
        ] {
            let view = serde_json::from_value(invalid).unwrap();
            assert_eq!(request.wire(&project, Some(&view)), Err("invalid_view"));
        }
        for key in ["id", "digest", "ticket"] {
            let mut invalid = payload.clone();
            invalid[key] = json!("7");
            let req: Request = serde_json::from_value(invalid).unwrap();
            assert_eq!(req.wire(&project, Some(&focus)), Err("invalid_request"));
        }
        let bytes = request.wire(&project, Some(&focus)).unwrap();
        let mut expected = payload;
        expected["view"] = json!({"focus":id});
        expected["workspace"] = json!(project);
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&bytes).unwrap(),
            expected
        );
    }
    #[test]
    fn display_cursors_are_scoped_and_cannot_change_mutations() {
        let list = Request::List {};
        let id = "3".repeat(24);
        let wire = |value: serde_json::Value| {
            list.wire("local", Some(&serde_json::from_value(value).unwrap()))
        };
        for v in [
            json!({}),
            json!({"focus":""}),
            json!({"focus":id,"events_before":32}),
            json!({"before":id,"query":"חשבונית"}),
            json!({"memory_before":format!("v1-{}","f".repeat(64)),"memory_filter":"notes"}),
        ] {
            let request: serde_json::Value =
                serde_json::from_slice(&wire(v.clone()).unwrap()).unwrap();
            assert_eq!(request["view"], v)
        }
        for v in [
            json!({"id":id}),
            json!({"focus":null}),
            json!({"focus":"../x"}),
            json!({"focus":id,"events_before":0}),
            json!({"events_before":1}),
            json!({"query":"א".repeat(257)}),
            json!({"memory_before":"x"}),
            json!({"memory_filter":"system"}),
        ] {
            assert_eq!(wire(v), Err("invalid_view"))
        }
        let edit = Request::Remember {
            text: "safe".into(),
        };
        let view = serde_json::from_value(json!({"query":"filter"})).unwrap();
        assert_eq!(edit.wire("local", Some(&view)), Err("invalid_view"));
        let normal: serde_json::Value =
            serde_json::from_slice(&edit.wire("local", Some(&DisplayView::default())).unwrap())
                .unwrap();
        assert_eq!(normal["view"], json!({}));
    }
    #[test]
    fn project_requests_are_scoped_and_separate_from_source() {
        let id = "7".repeat(24);
        let digest = "a".repeat(64);
        let m = super::Request::Recall {
            id: id.clone(),
            digest: digest.clone(),
        };
        assert!(m.encode().is_err());
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&m.encode_in(&id).unwrap()).unwrap()
                ["workspace"],
            id
        );
        for malformed in [
            "",
            "..",
            "Local",
            "../local",
            "aaaa",
            "11111111111111111111111X",
        ] {
            assert!(super::Request::List {}.encode_in(malformed).is_err());
        }
        for invalid in [" ", "a/b", "a\nb", "name\u{202e}"] {
            assert!(super::Request::NewProject {
                name: invalid.into()
            }
            .encode()
            .is_err());
        }
        assert!(super::Request::Reuse {
            id: id.clone(),
            digest,
            ticket: "invalid".into()
        }
        .encode_in(&id)
        .is_err());
        assert!(serde_json::from_value::<super::Request>(
            serde_json::json!({"op":"list","workspace":id})
        )
        .is_err());
    }
    #[test]
    fn unsaved_edits_protected_only_by_main_window() {
        let guard = super::EditGuard::default();
        assert_eq!(guard.pending(), None);
        for edit in [Edit::Copy, Edit::Composer] {
            assert!(guard.update("secondary", edit, true).is_err());
            assert_eq!(guard.pending(), None);
            guard.update("main", edit, true).unwrap();
            assert!(guard.update("secondary", edit, false).is_err());
            assert_eq!(guard.pending(), Some(edit));
            guard.update("main", edit, false).unwrap();
        }
        guard.update("main", Edit::Copy, true).unwrap();
        guard.update("main", Edit::Composer, true).unwrap();
        assert_eq!(guard.pending(), Some(Edit::Copy));
        guard.update("main", Edit::Composer, false).unwrap();
        assert_eq!(guard.pending(), Some(Edit::Copy));
        guard.update("main", Edit::Composer, true).unwrap();
        guard.update("main", Edit::Copy, false).unwrap();
        assert_eq!(guard.pending(), Some(Edit::Composer));
        guard.update("main", Edit::Composer, false).unwrap();
        assert_eq!(guard.pending(), None);
    }
    use super::*;
    use serde_json::json;

    fn create() -> serde_json::Value {
        json!({
            "op":"create", "goal":"Repair the exported value", "locale":"en",
            "input":{
                "target":"price-list_2.mts", "source":"export const price = 2",
                "test_name":"price.test.mjs", "test":"import assert from 'node:assert/strict'"
            }
        })
    }

    fn with_dependencies(files: serde_json::Value) -> serde_json::Value {
        let mut message = create();
        message["input"]["dependencies"] = files;
        message
    }

    #[test]
    fn revision_creation_and_comparison_require_two_strict_references() {
        let current = "1".repeat(24);
        let source = json!({"id":"2".repeat(24),"digest":"a".repeat(64),
            "attempt":1,"state":"review"});
        let compare = json!({"op":"revision","id":current,"digest":"b".repeat(64),
            "attempt":0,"state":"draft","source":source});
        let mut revised = create();
        revised["revision"] = source.clone();
        let focus = serde_json::from_value(json!({"focus":current})).unwrap();
        let valid = |q| serde_json::from_value::<Request>(q).is_ok_and(|r| r.validate());
        for state in [
            "draft",
            "paused",
            "failed",
            "blocked",
            "review",
            "complete",
            "unchanged",
        ] {
            let mut q = revised.clone();
            q["revision"]["state"] = json!(state);
            q["revision"]["attempt"] = json!(9_007_199_254_740_991u64);
            let bytes = serde_json::from_value::<Request>(q.clone())
                .unwrap()
                .encode()
                .unwrap();
            assert_eq!(
                serde_json::from_slice::<serde_json::Value>(&bytes).unwrap(),
                q
            );
            let mut q = compare.clone();
            q["state"] = json!(state);
            assert!(valid(q));
        }
        assert!(!valid(
            json!({"op":"create","locale":"en","goal":"demo","revision":source})
        ));
        for (key, value) in [
            ("id", json!("1".repeat(23))),
            ("id", json!("A".repeat(24))),
            ("digest", json!("b".repeat(63))),
            ("digest", json!("G".repeat(64))),
            ("state", json!("running")),
            ("state", json!("cancelled")),
            ("attempt", json!(-1)),
            ("attempt", json!(1.5)),
            ("attempt", json!(9_007_199_254_740_992u64)),
            ("workspace", json!("local")),
        ] {
            let mut q = compare.clone();
            q[key] = value.clone();
            assert!(!valid(q));
            let mut bad = source.clone();
            bad[key] = value;
            for (mut q, field) in [(compare.clone(), "source"), (revised.clone(), "revision")] {
                q[field] = bad.clone();
                assert!(!valid(q));
            }
        }
        for bad in [
            json!(null),
            json!({}),
            json!([source["id"], source["digest"], 1, "review"]),
        ] {
            for (mut q, field) in [(compare.clone(), "source"), (revised.clone(), "revision")] {
                q[field] = bad.clone();
                assert!(!valid(q));
            }
        }
        let mut same = compare.clone();
        same["source"]["id"] = json!(current);
        assert!(!valid(same));
        let read: Request = serde_json::from_value(compare.clone()).unwrap();
        assert_eq!(read.encode(), Err("invalid_view"));
        for bad in [
            json!({}),
            json!({"focus":source["id"]}),
            json!({"focus":current,"query":""}),
        ] {
            assert_eq!(
                read.wire("local", Some(&serde_json::from_value(bad).unwrap())),
                Err("invalid_view")
            );
        }
        for project in ["local", &"3".repeat(24)] {
            let mut expected = compare.clone();
            expected["view"] = json!({"focus":current});
            if project != "local" {
                expected["workspace"] = json!(project);
            }
            let wire = read.wire(project, Some(&focus)).unwrap();
            assert_eq!(
                serde_json::from_slice::<serde_json::Value>(&wire).unwrap(),
                expected
            );
        }
    }

    #[test]
    fn draft_id_requires_a_linked_create_and_a_distinct_opaque_id() {
        let id = "a".repeat(24);
        let mut q = create();
        q["draft_id"] = json!(id);
        let encode = |q| serde_json::from_value::<Request>(q).ok()?.encode().ok();
        assert!(encode(q.clone()).is_none());
        q["revision"] =
            json!({"id":"b".repeat(24),"digest":"c".repeat(64),"attempt":0,"state":"draft"});
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&encode(q.clone()).unwrap()).unwrap(),
            q
        );
        for bad in [
            json!(null),
            json!(true),
            json!(42),
            json!({}),
            json!([id]),
            json!("a".repeat(23)),
            json!("a".repeat(25)),
            json!("A".repeat(24)),
            json!("g".repeat(24)),
            q["revision"]["id"].clone(),
        ] {
            q["draft_id"] = bad;
            assert!(encode(q.clone()).is_none());
        }
        assert!(encode(json!({"op":"list","draft_id":id})).is_none());
    }

    #[test]
    fn revision_review_is_private_and_bound_to_the_requested_pair() {
        let mut review = json!({"op":"revision","id":"1".repeat(24),"digest":"a".repeat(64),
            "attempt":0,"state":"draft","source":{"id":"2".repeat(24),"digest":"b".repeat(64),
            "attempt":1,"state":"failed"}});
        let read: Request = serde_json::from_value(review.clone()).unwrap();
        review.as_object_mut().unwrap().remove("op");
        review["previous_goal"] = json!("First");
        review["current_goal"] = json!("Next");
        review["previous_no_model"] = json!(true);
        review["current_no_model"] = json!(false);
        review["files"] = json!([{"name":"price.ts","role":"source","changed":false}]);
        let reply = json!({"ok":true,"workspace":"local","revision_review":review});
        assert!(read.permits_payload(&reply));
        assert!(!read.permits_payload(&json!({"ok":true})));
        assert!(!read.permits_payload(&json!({"ok":false,"revision_review":review})));
        let list = Request::List {};
        assert!(!list.permits_payload(&reply));
        assert!(!list.permits_payload(&json!({"ok":true,"memory":[{"revision_review":review}]})));
        assert!(!serde_json::from_value::<Request>(create())
            .unwrap()
            .permits_payload(&reply));
        for ptr in [
            "/revision_review/id",
            "/revision_review/digest",
            "/revision_review/attempt",
            "/revision_review/state",
            "/revision_review/source/attempt",
        ] {
            let mut wrong = reply.clone();
            *wrong.pointer_mut(ptr).unwrap() = json!(null);
            assert!(!read.permits_payload(&wrong));
        }
        let mut extra = reply;
        extra["saved_input"] = json!({});
        assert!(!read.permits_payload(&extra));
    }

    #[test]
    fn no_model_is_create_only_and_requires_an_explicit_snapshot() {
        let mut message = create();
        message["no_model"] = json!(true);
        let wire = serde_json::from_value::<Request>(message.clone())
            .unwrap()
            .encode()
            .unwrap();
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&wire).unwrap(),
            message
        );
        for bad in [json!(false), json!(null), json!(1), json!("true")] {
            message["no_model"] = bad;
            assert!(serde_json::from_value::<Request>(message.clone()).is_err());
        }
        for bad in [
            json!({"op":"run","id":"x","digest":"d".repeat(64),"attempt":0,"no_model":true}),
            json!({"op":"create","goal":"example","locale":"en","no_model":true}),
        ] {
            assert!(serde_json::from_value::<Request>(bad).map_or(true, |r| !r.validate()));
        }
    }

    #[test]
    fn source_and_branch_require_a_snapshot_reference() {
        let source = json!({"op":"source","id":"task-3","digest":"a".repeat(64)});
        let branch = json!({"op":"branch","id":"task-3","digest":"a".repeat(64),"replacement":"export const price = 3\r\n"});
        for request in [source, branch] {
            let wire = serde_json::from_value::<Request>(request.clone())
                .unwrap()
                .encode()
                .unwrap();
            assert_eq!(
                serde_json::from_slice::<serde_json::Value>(&wire).unwrap(),
                request
            );
            for (field, value) in [
                ("id", "../a".to_string()),
                ("digest", "a".repeat(63)),
                ("digest", "z".repeat(64)),
            ] {
                let mut invalid = request.clone();
                invalid[field] = json!(value);
                assert_eq!(
                    serde_json::from_value::<Request>(invalid).unwrap().encode(),
                    Err("invalid_request")
                );
            }
            let mut extra = request;
            extra["path"] = json!("/tmp/file.ts");
            assert!(serde_json::from_value::<Request>(extra).is_err());
        }
    }

    #[test]
    fn replacement_is_exclusive_to_branch() {
        let mut top = create();
        top["replacement"] = json!("x");
        let mut nested = create();
        nested["input"]["replacement"] = json!("x");
        for invalid in [
            top,
            nested,
            json!({"op":"source","id":"task","digest":"a".repeat(64),"replacement":"x"}),
            json!({"op":"branch","id":"task","digest":"a".repeat(64)}),
            json!({"op":"branch","id":"task","digest":"a".repeat(64),"replacement":null}),
        ] {
            assert!(serde_json::from_value::<Request>(invalid).is_err());
        }
    }

    #[test]
    fn branch_enforces_source_and_wire_limits() {
        let encode = |replacement: String| {
            Request::Branch {
                id: "task".into(),
                digest: "a".repeat(64),
                replacement,
            }
            .encode()
        };
        assert!(encode("x\ny\n".into()).is_ok());
        assert!(encode("א".repeat(48 * 1024)).is_ok());
        for invalid in [
            "".into(),
            "  \r\n".into(),
            "a\0b".into(),
            "a\rb".into(),
            "a\nb\r\n".into(),
            "א".repeat(48 * 1024 + 1),
            "x".repeat(96 * 1024 + 1),
        ] {
            assert_eq!(encode(invalid), Err("invalid_request"));
        }
        assert_eq!(encode("\u{1}".repeat(96 * 1024)), Err("too_large"));
    }

    #[test]
    fn dependencies_are_optional_and_strictly_typed() {
        let message = with_dependencies(json!([
            {"name":"tax-rate.ts", "text":"export const rate = 0.25\r\n"},
            {"name":"rates.v2.js", "text":"export const label = '₪'\n"}
        ]));
        for (input, expected) in [
            (message.clone(), message),
            (with_dependencies(json!([])), create()),
        ] {
            let wire = serde_json::from_value::<Request>(input)
                .unwrap()
                .encode()
                .unwrap();
            assert_eq!(
                serde_json::from_slice::<serde_json::Value>(&wire).unwrap(),
                expected
            );
        }
        for files in [
            json!(null),
            json!([null]),
            json!([{"name":"tax.ts"}]),
            json!([{"name":"tax.ts","text":null}]),
            json!([{"name":"tax.ts","text":"1","path":"/tmp/x"}]),
        ] {
            assert!(serde_json::from_value::<Request>(with_dependencies(files)).is_err());
        }
    }

    #[test]
    fn dependency_names_share_the_guest_namespace() {
        for name in [
            "PRICE-list_2.mts",
            "Price.Test.mjs",
            "raTE.ts",
            "Check.ts",
            "../tax.ts",
            "bad.json",
            "",
        ] {
            let message = with_dependencies(json!([
                {"name":"rate.ts","text":"1"},
                {"name":name,"text":"2"}
            ]));
            assert_eq!(
                serde_json::from_value::<Request>(message).unwrap().encode(),
                Err("invalid_request")
            );
        }
    }

    #[test]
    fn dependency_count_content_and_wire_limits() {
        let encode = |texts: Vec<String>| {
            let files: Vec<_> = texts
                .into_iter()
                .enumerate()
                .map(|(i, text)| json!({"name":format!("helper-{i}.ts"),"text":text}))
                .collect();
            serde_json::from_value::<Request>(with_dependencies(json!(files)))
                .unwrap()
                .encode()
        };
        assert!(encode(vec!["x".into(); 12]).is_ok());
        assert_eq!(encode(vec!["x".into(); 13]), Err("invalid_request"));
        assert!(encode(vec!["א".repeat(24 * 1024)]).is_ok());
        for bad in [
            "".into(),
            " ".into(),
            "x\0y".into(),
            "x\ry".into(),
            "x\ny\r\n".into(),
            "x".repeat(48 * 1024 + 1),
        ] {
            assert_eq!(encode(vec![bad]), Err("invalid_request"));
        }
        let mut files = vec!["x".repeat(40 * 1024); 4];
        assert!(encode(files.clone()).is_ok());
        files[3].push('x');
        assert_eq!(encode(files), Err("invalid_request"));
        assert_eq!(encode(vec!["\u{1}".repeat(48 * 1024); 2]), Err("too_large"));
    }

    #[test]
    fn editing_requires_known_fields_and_bounded_text() {
        let message = json!({"op":"revise","id":"note-8","text":"הערה מעודכנת"});
        let wire = serde_json::from_value::<Request>(message.clone())
            .unwrap()
            .encode()
            .unwrap();
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&wire).unwrap(),
            message
        );
        for bad in [
            json!({"op":"revise","id":"../file","text":"1"}),
            json!({"op":"revise","id":"safe","text":"א".repeat(1025)}),
            json!({"op":"revise","id":"safe","text":"ok","source":"verified-tool"}),
        ] {
            assert!(serde_json::from_value::<Request>(bad).map_or(true, |r| !r.validate()));
        }
    }
    #[test]
    fn only_omission_selects_the_example() {
        let request = create();
        let example = json!({"op":"create","goal":"repair","locale":"en"});
        for message in [request.clone(), example] {
            let wire = serde_json::from_value::<Request>(message.clone())
                .unwrap()
                .encode()
                .unwrap();
            assert_eq!(
                serde_json::from_slice::<serde_json::Value>(&wire).unwrap(),
                message
            );
        }
        for invalid in [serde_json::Value::Null, json!({}), json!({"source":"x"})] {
            let mut message = request.clone();
            message["input"] = invalid;
            assert!(serde_json::from_value::<Request>(message).is_err());
        }
        let mut extra = request;
        extra["input"]["path"] = json!("/private/file");
        assert!(serde_json::from_value::<Request>(extra).is_err());
    }

    #[test]
    fn attachments_are_distinct_guest_filenames() {
        for field in ["target", "test_name"] {
            for invalid in [
                "../price.ts",
                "/price.ts",
                "a/b.js",
                "a\\b.js",
                ".js",
                "a..ts",
                "price list.ts",
                "node_modules.ts",
                "CHECK.ts",
                "price.tsx",
                "price.json",
                "a.js\n",
                "מחיר.ts",
                &format!("{}.ts", "a".repeat(126)),
            ] {
                let mut message = create();
                message["input"][field] = json!(invalid);
                assert!(serde_json::from_value::<Request>(message)
                    .unwrap()
                    .encode()
                    .is_err());
            }
        }
        let mut duplicate = create();
        duplicate["input"]["test_name"] = json!("PRICE-list_2.mts");
        assert!(serde_json::from_value::<Request>(duplicate)
            .unwrap()
            .encode()
            .is_err());
    }

    #[test]
    fn byte_limits_cover_raw_text_and_json_escaping() {
        for (field, max) in [("source", 96 * 1024), ("test", 16 * 1024)] {
            let mut message = create();
            message["input"][field] = json!("x".repeat(max));
            assert!(serde_json::from_value::<Request>(message.clone())
                .unwrap()
                .encode()
                .is_ok());
            for invalid in [
                "x".repeat(max + 1),
                "  ".into(),
                "x\0y".into(),
                "א".repeat(max),
            ] {
                message["input"][field] = json!(invalid);
                assert_eq!(
                    serde_json::from_value::<Request>(message.clone())
                        .unwrap()
                        .encode(),
                    Err("invalid_request")
                );
            }
        }
        let mut escaped = create();
        escaped["input"]["source"] = json!("\u{1}".repeat(96 * 1024));
        assert_eq!(
            serde_json::from_value::<Request>(escaped).unwrap().encode(),
            Err("too_large")
        );
    }

    #[test]
    fn allowlisted_requests() {
        assert!(serde_json::from_value::<Request>(json!({"op":"list","path":"/tmp"})).is_err());
        assert!(serde_json::from_value::<Request>(json!({"op":"shell","args":[]})).is_err());
        assert!(serde_json::from_value::<Request>(
            json!({"op":"create","goal":"repair","locale":"fr"})
        )
        .is_err());
        assert!(
            serde_json::from_value::<Request>(json!({"op":"forget","id":"a","extra":1})).is_err()
        );
        for op in ["run", "pause", "cancel", "resume", "export", "undo"] {
            let mut valid = json!({"op":op,"id":"task-1","digest":"b".repeat(64)});
            if matches!(op, "run" | "resume") {
                assert!(serde_json::from_value::<Request>(valid.clone()).is_err());
                valid["attempt"] = json!(2);
            }
            let request: Request = serde_json::from_value(valid.clone()).unwrap();
            assert!(request.validate());
            assert_eq!(serde_json::to_value(request).unwrap(), valid);
        }
    }
    #[test]
    fn reject_unbounded_or_malformed_inputs() {
        for id in ["", "../secret", "nested/path", ".", "..", "\0"] {
            assert!(!Request::Forget { id: id.into() }.validate());
        }
        for digest in [String::new(), "a".repeat(63), "g".repeat(64)] {
            assert!(!Request::Export {
                id: "123".into(),
                digest
            }
            .validate());
        }
        assert!(Request::Create {
            goal: "בדיקת הנחה".into(),
            locale: Locale::He,
            no_model: false,
            input: None,
            revision: None,
            draft_id: None,
        }
        .validate());
        for text in [" ".into(), "n".repeat(4097), "x\0y".into()] {
            assert!(!Request::Remember { text }.validate());
        }
    }
}

#[cfg(test)]
#[test]
#[ignore = "Requires local engine. Reads only its workspace list."]
fn local_engine_list() {
    let response =
        tauri::async_runtime::block_on(dispatch(Request::List {}, "local", DisplayView::default()))
            .unwrap();
    assert_eq!(response["ok"], true);
    assert!(response["focus"].is_string());
    assert!(response["recent_count"].as_u64().unwrap() <= 40);
    assert!(response["memory"].is_array());
    assert!(response["runtime"]["available"].is_boolean());
    assert!(response["runtime"]["guest"].is_boolean());
    assert!(response["runtime"]["model"].is_string());
    for task in response["tasks"].as_array().unwrap() {
        for name in ["source", "input", "test"] {
            assert!(task.get(name).is_none());
        }
        for name in [
            "id", "state", "base", "artifact", "project", "title", "patch",
        ] {
            assert!(task[name].is_string());
        }
        for name in ["input", "output", "peak_bytes", "cpu_ms", "elapsed_ms"] {
            assert!(task["usage"][name].is_number());
        }
        assert!(task["created"].is_number());
        assert!(task["attempt"].is_number());
        for event in task["events"].as_array().unwrap() {
            assert!(event["at"].is_number());
            assert!(event["kind"].is_string());
            assert!(event["detail"].is_string());
        }
    }
}
