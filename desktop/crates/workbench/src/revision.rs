//! Review-only provenance for Reuse files. The original grant, checks and
//! model policy never authorize the new task. Legacy writers preserve custom
//! fields in journal entries, even when they don't understand this feature.
use super::*;

mod outcomes;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(super) struct Reference {
    id: String,
    digest: String,
    attempt: u64,
    state: String,
}

impl Reference {
    pub(super) fn valid(&self) -> bool {
        view::hex(&self.id, 24)
            && view::hex(&self.digest, 64)
            && self.attempt <= 9_007_199_254_740_991
            && matches!(
                self.state.as_str(),
                "draft" | "paused" | "failed" | "blocked" | "review" | "complete" | "unchanged"
            )
    }

    pub(super) fn matches_task(&self, task: &Task) -> bool {
        task.id == self.id
            && task.base == self.digest
            && task.state == self.state
            && task.attempt == self.attempt
    }

    fn binding(&self, t: &Task) -> String {
        hash(json!(["revision-link-v1", t.id, t.base, self]).to_string())
    }

    pub(super) fn record(&self, t: &mut Task) {
        let record = json!({"source": self, "binding": self.binding(t)});
        t.events[0]["revision_v1"] = record;
    }
}

impl Task {
    pub(super) fn revision(&self) -> Option<&Value> {
        self.events.first()?.get("revision_v1")?.get("source")
    }

    pub(super) fn valid_revision(&self) -> bool {
        let Some(record) = self
            .events
            .first()
            .and_then(|event| event.get("revision_v1"))
        else {
            return true;
        };
        let Ok(source) = serde_json::from_value::<Reference>(record["source"].clone()) else {
            return false;
        };
        record.as_object().is_some_and(|r| r.len() == 2)
            && record["source"].is_object()
            && !self.manual
            && self.target.is_some()
            && self.events[0]["kind"] == "draft"
            && self.events[0]["attempt"] == 0
            && source.valid()
            && source.id != self.id
            && record["binding"] == source.binding(self)
    }
}

// Both inputs come from the saved-file editor. Only tests and helper
// contents can change. Sorted, unique dependency paths are checked by Input.
fn compatible(old: &Input, new: &Input) -> bool {
    old.tree == new.tree
        && old.target == new.target
        && old.source == new.source
        && old.test_name == new.test_name
        && old.regression.as_ref().map(|r| &r.name) == new.regression.as_ref().map(|r| &r.name)
        && old
            .dependencies
            .iter()
            .map(|d| &d.name)
            .eq(new.dependencies.iter().map(|d| &d.name))
        && old.replacement.is_none()
        && new.replacement.is_none()
}

fn changes(old: &Input, new: &Input) -> Vec<Value> {
    fn row(role: &str, name: &str, previous: &str, current: &str) -> Value {
        let mut result = json!({"role":role,"name":name,"changed":previous!=current});
        if previous != current {
            result["previous"] = json!(previous);
            result["current"] = json!(current);
        }
        result
    }
    let mut files = vec![
        row("source", &new.target, &old.source, &new.source),
        row("test", &new.test_name, &old.test, &new.test),
    ];
    if let (Some(a), Some(b)) = (&old.regression, &new.regression) {
        files.push(row("regression", &a.name, &a.text, &b.text));
    }
    for (a, b) in old.dependencies.iter().zip(&new.dependencies) {
        files.push(row("dependency", &a.name, &a.text, &b.text));
    }
    files
}

impl Store {
    pub(super) fn original(
        &self,
        source: &Reference,
        input: &Input,
        creating: bool,
    ) -> Result<(Task, Input)> {
        ensure!(source.valid(), "Invalid revision source");
        let (task, old) = self.editable_input(&json!({
            "op":"snapshot","id":source.id,"digest":source.digest
        }))?;
        // Capture a specific attempt at creation. Later approvals or retries
        // cannot alter the saved inputs. A cancelled or active source is
        // still denied by editable_input, even with a matching digest.
        ensure!(
            !task.manual
                && compatible(&old, input)
                && if creating {
                    source.matches_task(&task)
                } else {
                    task.attempt >= source.attempt
                },
            "Source changed. Review saved files again."
        );
        Ok((task, old))
    }

    // Runs under create's IMMEDIATE transaction. A missing acknowledgement
    // can be retried with the same ID, but can never replace a prior row.
    pub(super) fn create_revision(
        &self,
        mut draft: Task,
        input: Input,
        value: &Value,
        draft_id: Option<&Value>,
    ) -> Result<String> {
        ensure!(value.is_object(), "Invalid revision source");
        let source: Reference =
            serde_json::from_value(value.clone()).context("Invalid revision source")?;
        if let Some(key) = draft_id {
            let id = key.as_str().context("Invalid revision identity")?;
            ensure!(
                view::hex(id, 24) && id != source.id,
                "Invalid revision identity"
            );
            if self
                .db
                .prepare_cached("SELECT 1 FROM tasks WHERE id=?")?
                .exists([id])?
            {
                let existing = self.load(id)?;
                ensure!(
                    existing.state == "draft"
                        && existing.attempt == 0
                        && existing.revision() == Some(value)
                        && existing.title == draft.title
                        && existing.locale == draft.locale
                        && existing.no_model == draft.no_model
                        && existing.base == draft.bound_digest(&input)?,
                    "Draft identity already in use. Check the saved task."
                );
                self.snapshot(&existing)?.context("Missing saved draft")?;
                return Ok(existing.id);
            }
            draft.id = id.to_owned();
        }
        self.original(&source, &input, true)?;
        self.save_draft(draft, input, DraftOrigin::Revised(source))
    }

    pub(super) fn revision_review(&self, q: &Value) -> Result<Value> {
        ensure!(
            q.as_object().is_some_and(|r| r.len() == 6
                && ["op", "id", "digest", "attempt", "state", "source"]
                    .iter()
                    .all(|k| r.contains_key(*k))),
            "Unexpected revision fields"
        );
        let (task, input) = self.editable_input(&json!({
            "op":"snapshot","id":q["id"],"digest":q["digest"]
        }))?;
        ensure!(
            !task.manual
                && task.attempt <= 9_007_199_254_740_991
                && q["attempt"].as_u64() == Some(task.attempt)
                && q["state"] == task.state
                && task.revision() == Some(&q["source"]),
            "Revision no longer available"
        );
        let source: Reference = serde_json::from_value(q["source"].clone())?;
        let (original, old) = self.original(&source, &input, false)?;
        let mut review = json!({
            "id":task.id,"digest":task.base,"attempt":task.attempt,"state":task.state,"source":source,
            "previous_goal":original.title,"current_goal":task.title,
            "previous_no_model":original.no_model,"current_no_model":task.no_model,
            "files":changes(&old,&input)
        });
        if source.attempt != 0 || task.attempt != 0 {
            review["outcomes"] = json!({
                "previous":outcomes::read(self, &original, &old, source.attempt, &source.state),
                "current":outcomes::read(self, &task, &input, task.attempt, &task.state),
            });
        }
        Ok(json!({"ok":true,"revision_review":review}))
    }
}
