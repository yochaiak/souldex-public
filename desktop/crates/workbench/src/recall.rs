//! Explicit project-local reuse. A previous success can only supply a proposal.
//! A new grant, a reproduced failure, and a fresh guest pass remain mandatory.
use super::*;
use crate::input::fragments;
use crate::suite::guest_scope;
use std::collections::BTreeMap;
mod hint;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Provenance {
    pub origin: String,
    pub artifact: String,
    pub fact: String,
    pub ticket: String,
}

struct Suggestion {
    provenance: Provenance,
    replacement: String,
    preview: String,
    goal_changed: bool,
    test_changed: bool,
}

// One entry per distinct resulting module. Keep the first verified edit
// warm for the common case. An ambiguous project must not retain a whole
// module and diff for every conflicting edit.
struct Match {
    order: usize,
    origin: String,
    // Existing digest of the origin, artifact, exact verified fact and
    // relocated proposal. Only a commitment to the whole set may be sent.
    binding: String,
    test_changed: bool,
    cached: Option<Box<Suggestion>>,
}

type Matches = BTreeMap<String, Match>;

enum Selection {
    Empty { rejected: bool },
    Unique(Box<Suggestion>),
    Conflict(Matches),
}

fn same_files(a: &Input, b: &Input) -> bool {
    a.tree == b.tree
        && a.regression == b.regression
        && a.target == b.target
        && a.test_name == b.test_name
        && a.dependencies
            .iter()
            .map(|d| (&d.name, &d.text))
            .eq(b.dependencies.iter().map(|d| (&d.name, &d.text)))
}

fn relocate(original: &str, old: &str, new: &str) -> Option<String> {
    // Include overlaps, unlike str::matches. Anchor the complete hunk, with
    // every original context line, at one and only one line boundary.
    let mut places = std::iter::once(0)
        .chain(original.match_indices('\n').map(|(p, _)| p + 1))
        .filter(|&pos| {
            original[pos..].starts_with(old)
                && (old.ends_with('\n') || pos + old.len() == original.len())
        });
    let pos = places.next()?;
    if places.next().is_some() {
        return None;
    }
    let mut edited = original.to_owned();
    edited.replace_range(pos..pos + old.len(), new);
    Some(edited)
}

// A negative can remove the only rival to a proposal. Bind it to the
// original journal and the exact guest input before letting it break a tie.
fn failed_assertion(t: &Task, attempt: u64, seq: usize, rec: &Value) -> bool {
    let Some(event) = seq.checked_sub(1).and_then(|i| t.events.get(i)) else {
        return false;
    };
    // Separate guests each get a wall deadline. For trees, bound() checks
    // every deadline and rebuilds the signed-off summary, including its sum.
    // The CPU budget below is shared across the entire set of checks.
    let metrics = &rec["metrics"];
    let valid_receipt = if t.tree {
        suite::bound(t, seq, attempt, rec)
    } else {
        matches!(metrics["wall_us"].as_u64(), Some(1..=30_000_000))
            && suite::recorded(t, seq, attempt, rec)
    };
    if rec["scope"].as_str().is_none() || !valid_receipt {
        return false;
    }
    if attempt == 0
        || attempt > t.attempt
        || rec["stage"] != "candidate"
        || rec["passed"] != false
        || rec["snapshot"] != t.base
        || rec["tool"] != broker::GUEST
        || !metrics["error"].is_null()
        || !matches!(metrics["guest_cpu_us"].as_u64(), Some(1..=8_000_000))
        || !matches!(metrics["guest_peak_kib"].as_u64(), Some(1..))
        || !checks::reproduced(&rec["observed"])
        || event["attempt"] != attempt
        || event["kind"] != "verifying"
        || event["detail"] != "Checks failed"
    {
        return false;
    }
    rec["output"] == hash(rec["observed"].to_string())
}

impl Store {
    // The caller has re-derived the original patch bytes. Verify the guest
    // execution of those bytes and require the exact observation to be live.
    fn verified_candidate(
        &self,
        origin: &Task,
        source: &Input,
        repaired: &str,
    ) -> Result<Option<(usize, String)>> {
        let mut history=self.db.prepare_cached(
            "SELECT seq,body FROM receipts WHERE task=? AND attempt=? AND json_extract(body,'$.stage')='candidate' AND json_extract(body,'$.passed')=1")?;
        let mut rows = history.query(params![origin.id, origin.attempt])?;
        let Some(row) = rows.next()? else {
            return Ok(None);
        };
        let seq = row.get(0)?;
        let receipt: Value = serde_json::from_str(&row.get::<_, String>(1)?)?;
        if rows.next()?.is_some()
            || receipt["source"] != hash(repaired)
            || receipt["scope"] != guest_scope(source, repaired)
        {
            return Ok(None);
        }
        let Some(proof) = self.proof(origin, seq, &receipt)? else {
            return Ok(None);
        };
        let valid:bool=self.db.query_row("SELECT EXISTS(SELECT 1 FROM facts WHERE id=? AND body=? AND source='verified-tool' AND revision=? AND deleted=0)",
            params![proof.id,proof.text,receipt["scope"].as_str()],|r|r.get(0))?;
        Ok(valid.then_some((seq, proof.id)))
    }

    fn proposal(
        &self,
        origin: &Task,
        current: &Task,
        input: &Input,
        distinct: &Matches,
    ) -> Result<Option<(String, Suggestion)>> {
        let Some(mut source) = self.snapshot(origin)? else {
            return Ok(None);
        };
        if !same_files(input, &source) {
            return Ok(None);
        }
        let Some((old, new)) = fragments(&origin.patch, &source.target) else {
            return Ok(None);
        };
        let Some(then) = relocate(&source.source, &old, &new) else {
            return Ok(None);
        };
        let Some(now) = relocate(&input.source, &old, &new) else {
            return Ok(None);
        };
        if source.replacement.as_ref().is_some_and(|v| v != &then) {
            return Ok(None);
        }
        source.replacement = Some(then.clone());
        if source.manual_patch().ok().as_deref() != Some(origin.patch.as_str()) {
            return Ok(None);
        }
        let Some((_, fact)) = self.verified_candidate(origin, &source, &then)? else {
            return Ok(None);
        };
        let digest = hash(&now);
        // All origins above have still had their provenance checked. Identical
        // resulting bytes share the newest eligible origin and one preview.
        if distinct.contains_key(&digest) {
            return Ok(None);
        }
        let mut candidate = input.clone();
        candidate.replacement = Some(now.clone());
        let Ok(preview) = candidate.manual_patch() else {
            return Ok(None);
        };
        let ticket = hash(serde_json::to_vec(&(
            "replay-v1",
            &current.id,
            &current.base,
            &origin.id,
            &origin.artifact,
            &fact,
            &digest,
            hash(&preview),
        ))?);
        Ok(Some((
            digest,
            Suggestion {
                provenance: Provenance {
                    origin: origin.id.clone(),
                    artifact: origin.artifact.clone(),
                    fact,
                    ticket,
                },
                replacement: now,
                preview,
                goal_changed: origin.title != current.title,
                test_changed: source.test != input.test,
            },
        )))
    }

    // After a negative receipt rules out a rival, a previously compact
    // entry can be the sole survivor. Rebuild it in the same read snapshot
    // and repeat the complete proof check before using its bytes.
    fn reconstruct(
        &self,
        current: &Task,
        input: &Input,
        id: &str,
        digest: &str,
    ) -> Result<Box<Suggestion>> {
        let origin = self.load(id)?;
        let (actual, proposal) = self
            .proposal(&origin, current, input, &Matches::new())?
            .context("Project evidence changed")?;
        ensure!(actual == digest, "Project proposal changed");
        Ok(Box::new(proposal))
    }

    fn suggestions(&self, current: &Task, input: &Input) -> Result<Selection> {
        ensure!(
            !current.manual
                && matches!(
                    current.state.as_str(),
                    "draft" | "failed" | "blocked" | "paused"
                ),
            "Choose an unverified, inactive file task"
        );
        let mut distinct = BTreeMap::new();
        // Keep SQLite's descending rowid cursor in the caller's transaction.
        // Decode and authenticate even unrelated rows before filtering, exactly
        // as Store::all does. Never retain a project-sized Vec of journals.
        let mut statement = self
            .db
            .prepare_cached("SELECT id,body,digest FROM tasks ORDER BY rowid DESC")?;
        let mut rows = statement.query([])?;
        let mut relevant = Vec::new();
        while let Some(row) = rows.next()? {
            let t = Self::decode_row(row)?;
            if t.tree != current.tree
                || t.regression_name != current.regression_name
                || t.target != current.target
                || t.test_name != current.test_name
                || t.dependencies != current.dependencies
            {
                continue;
            }
            // Export and undo move the external copy only. The staged
            // artifact, journal and verified receipt remain authoritative.
            if t.reuse.is_none()
                && (matches!(t.state.as_str(), "review" | "complete") || t.pending_effect())
                && !t.patch.is_empty()
            {
                if let Some((digest, p)) = self.proposal(&t, current, input, &distinct)? {
                    let order = distinct.len();
                    let test_changed = p.test_changed;
                    let (binding, cached) = if order == 0 {
                        (p.provenance.ticket.clone(), Some(Box::new(p)))
                    } else {
                        (p.provenance.ticket, None)
                    };
                    distinct.insert(
                        digest,
                        Match {
                            order,
                            origin: t.id.clone(),
                            binding,
                            test_changed,
                            cached,
                        },
                    );
                }
            }
            if t.attempt > 0
                && t.state != "cancelled"
                && t.events
                    .iter()
                    .any(|e| e["kind"] == "verifying" && e["detail"] == "Checks failed")
            {
                // Only the short ID and attempt limit survive. A negative may
                // refer to a candidate we have yet to encounter.
                relevant.push((t.id, t.attempt));
            }
        }
        // A later interrupted attempt cannot undo an earlier measured failure
        // on the same immutable inputs. Only inspect tasks with recorded failures.
        let before = distinct.len();
        for (id, latest) in relevant {
            if distinct.is_empty() {
                break;
            }
            let mut stmt = self.db.prepare_cached(
                "SELECT attempt,seq,body FROM receipts
                 WHERE task=? AND attempt BETWEEN 1 AND ?
                   AND json_extract(body,'$.stage')='candidate'
                   AND json_extract(body,'$.passed')=0",
            )?;
            let mut failures = stmt.query(params![id, latest])?;
            let mut task = None;
            let mut checked = None;
            while let Some(row) = failures.next()? {
                let rec: Value = serde_json::from_str(&row.get::<_, String>(2)?)?;
                let Some(key) = rec["source"].as_str() else {
                    continue;
                };
                let Some(entry) = distinct.get(key) else {
                    continue;
                };
                // Reload at most one journal at a time. A previously failed
                // alternative with no matching proposal requires no reload.
                if task.is_none() {
                    task = Some(self.load(&id)?);
                }
                let t = task.as_ref().unwrap();
                let attempt = row.get(0)?;
                let seq = row.get(1)?;
                if !failed_assertion(t, attempt, seq, &rec) {
                    continue;
                }
                if checked.is_none() {
                    let other = self.snapshot(t)?.context("Missing previous input")?;
                    if !same_files(input, &other)
                        || input.source != other.source
                        || input.test != other.test
                    {
                        break;
                    }
                    checked = Some(other);
                }
                let other = checked.as_ref().unwrap();
                let restored;
                let candidate = if let Some(cached) = entry.cached.as_deref() {
                    cached
                } else {
                    restored = self.reconstruct(current, input, &entry.origin, key)?;
                    &restored
                };
                let patch = hash(&candidate.preview);
                if rec["patch"] != patch
                    || other
                        .replacement
                        .as_ref()
                        .is_some_and(|r| r != &candidate.replacement)
                {
                    continue;
                }
                if rec["scope"] != guest_scope(other, &candidate.replacement) {
                    continue;
                }
                let bound: bool = self.db.query_row(
                    "SELECT EXISTS(SELECT 1 FROM versions
                     WHERE task=? AND attempt=? AND seq=? AND hash=? AND patch=?)",
                    params![t.id, attempt, seq, patch, candidate.preview],
                    |r| r.get(0),
                )?;
                if bound {
                    distinct.remove(key);
                }
            }
        }
        Ok(match distinct.len() {
            0 => Selection::Empty {
                rejected: before > 0,
            },
            1 => {
                let (key, entry) = distinct.pop_first().context("Missing match")?;
                Selection::Unique(match entry.cached {
                    Some(s) => s,
                    None => self.reconstruct(current, input, &entry.origin, &key)?,
                })
            }
            _ => Selection::Conflict(distinct),
        })
    }

    pub(super) fn recall(&self, q: &Value) -> Result<Value> {
        let (parent, input) = self.editable_input(q)?;
        let mut reply = json!({"id":parent.id,"digest":parent.base});
        match self.suggestions(&parent, &input)? {
            Selection::Empty { rejected } => {
                reply["state"] = json!(if rejected { "rejected" } else { "none" });
                reply["count"] = json!(0);
            }
            Selection::Conflict(entries) => {
                reply["state"] = json!("conflict");
                reply["count"] = json!(entries.len());
            }
            Selection::Unique(s) => {
                reply["state"] = json!("ready");
                reply["count"] = json!(1);
                reply["origin"] = json!(s.provenance.origin);
                reply["fact"] = json!(s.provenance.fact);
                reply["goal_changed"] = json!(s.goal_changed);
                reply["test_changed"] = json!(s.test_changed);
                reply["artifact"] = json!(s.provenance.artifact);
                reply["preview"] = json!(s.preview);
                reply["ticket"] = json!(s.provenance.ticket);
            }
        }
        Ok(reply)
    }

    /// Show previously verified source patches only. This read never
    /// creates a ticket, relocates an edit for display or grants a run.
    pub(super) fn conflicts(&self, q: &Value) -> Result<Value> {
        let status = q["op"] == "conflict_status";
        ensure!(
            q.as_object().is_some_and(|m| m.keys().all(|key| matches!(
                key.as_str(),
                "op" | "id" | "digest" | "state" | "attempt" | "count" | "pair" | "commitment"
            ))),
            "Unexpected conflict request fields"
        );
        let expected = q["count"].as_u64().context("Missing conflict count")?;
        let pair = q
            .get("pair")
            .map(|v| serde_json::from_value::<[u64; 2]>(v.clone()))
            .transpose()?;
        let [a, b] = pair.unwrap_or([1, 2]);
        let supplied = q.get("commitment");
        ensure!(
            (2..=9_007_199_254_740_991).contains(&expected)
                && (1..=expected).contains(&a)
                && (1..=expected).contains(&b)
                && a != b
                && match supplied {
                    Some(v) => pair.is_some() && v.as_str().is_some_and(|s| view::hex(s, 64)),
                    None => !status && [a, b] == [1, 2],
                },
            "Invalid conflict selection"
        );
        let (parent, input) =
            self.editable_input(&json!({"op":"recall","id":q["id"],"digest":q["digest"]}))?;
        ensure!(
            q["state"] == parent.state && q["attempt"].as_u64() == Some(parent.attempt),
            "Task changed. Review again."
        );
        let Selection::Conflict(entries) = self.suggestions(&parent, &input)? else {
            bail!("Conflicting evidence no longer available")
        };
        let count = entries.len();
        ensure!(expected == count as u64, "Conflict changed. Review again.");
        let mut newest: Vec<_> = entries.into_values().collect();
        let mut result = json!({"id":parent.id,"digest":parent.base,
            "attempt":parent.attempt,"state":parent.state,"count":count});
        if pair.is_some() {
            // Rank the survivors after applying any negative evidence. An
            // unrelated project change must not invalidate this selection.
            newest.sort_unstable_by_key(|entry| entry.order);
            let proofs: Vec<_> = newest.iter().map(|entry| &entry.binding).collect();
            let commitment = hash(serde_json::to_vec(&(
                "conflict-review-v1",
                hash(self.dir.as_os_str().as_encoded_bytes()),
                &parent.id,
                &parent.base,
                parent.attempt,
                &parent.state,
                proofs,
            ))?);
            ensure!(
                supplied.is_none_or(|v| v == commitment.as_str()),
                "Conflict changed. Review again."
            );
            result["commitment"] = json!(commitment);
            result["pair"] = json!([a, b]);
            // A status read must prove the entire ordered set, even if a
            // withdrawn origin fell off the visible page. Skip the two
            // additional journal loads and never materialize response patches.
            if status {
                return Ok(json!({"ok":true,"conflict_status":result}));
            }
        } else {
            // The legacy operation has the exact original response shape.
            newest.select_nth_unstable_by_key(1, |entry| entry.order);
        }
        let mut choices = Vec::with_capacity(2);
        for ordinal in [a, b] {
            let entry = &newest[ordinal as usize - 1];
            let t = self.load(&entry.origin)?;
            choices.push(json!({"origin":t.id,"artifact":t.artifact,"title":t.title,
                "preview":t.patch,"goal_changed":t.title!=parent.title,"test_changed":entry.test_changed}));
        }
        result["choices"] = Value::Array(choices);
        Ok(json!({"ok":true,"conflicts":result}))
    }

    // Resolve the ticket inside the same SQLite snapshot as the disclosure
    // or draft creation. The caller never selects an origin by path or id.
    fn resolve(&self, q: &Value) -> Result<(Task, Input, Suggestion)> {
        ensure!(
            q.as_object().is_some_and(|m| m.len() == 4
                && ["op", "id", "digest", "ticket"]
                    .iter()
                    .all(|k| m.contains_key(*k))),
            "Unexpected project suggestion fields"
        );
        let (parent, input) =
            self.editable_input(&json!({"op":"recall","id":q["id"],"digest":q["digest"]}))?;
        let Selection::Unique(suggestion) = self.suggestions(&parent, &input)? else {
            bail!("No unique current project match")
        };
        ensure!(
            q["ticket"] == suggestion.provenance.ticket,
            "Suggestion changed. Review again."
        );
        Ok((parent, input, *suggestion))
    }

    pub(super) fn reuse(&self, q: &Value) -> Result<String> {
        let (parent, mut input, s) = self.resolve(q)?;
        let mut draft = Task::new(&parent.title, &parent.locale)?;
        draft.manual = true;
        draft.parent_id = Some(parent.id);
        draft.reuse = Some(s.provenance);
        input.replacement = Some(s.replacement);
        self.save_local(draft, input)
    }

    /// Only the two pre-edit inputs are compared. Reuse already requires
    /// identical dependencies and regression test. Never transmit their text.
    pub(super) fn compare(&self, q: &Value) -> Result<Value> {
        let (parent, input, s) = self.resolve(q)?;
        let link = s.provenance;
        let origin = self.load(&link.origin)?;
        let old = self.snapshot(&origin)?.context("Missing previous input")?;
        ensure!(same_files(&old, &input), "Project inputs changed");
        let pair = |role: &str, name: &str, before: &str, after: &str| {
            let mut file = json!({"role":role,"name":name,"changed":before!=after});
            if before != after {
                file["previous"] = json!(before);
                file["current"] = json!(after);
            }
            file
        };
        let mut files = vec![
            pair("source", &input.target, &old.source, &input.source),
            pair("test", &input.test_name, &old.test, &input.test),
        ];
        if let Some(reg) = &input.regression {
            files.push(json!({"role":"regression","name":reg.name,"changed":false}));
        }
        for dep in &input.dependencies {
            files.push(json!({"role":"dependency","name":dep.name,"changed":false}));
        }
        let mut comparison = json!({"id":parent.id,"digest":parent.base,"ticket":link.ticket,
            "origin":link.origin,"artifact":link.artifact,"fact":link.fact,"files":files});
        if s.goal_changed {
            comparison["previous_goal"] = json!(origin.title);
            comparison["current_goal"] = json!(parent.title);
        }
        Ok(json!({"ok":true,"comparison":comparison}))
    }

    /// Fast revocation check for an already validated grant. Read the three
    /// identities by primary key on a single snapshot. Full reconstruction
    /// remains mandatory at approval, disclosure and publication.
    pub(super) fn reuse_live(&self, task: &Task) -> Result<bool> {
        let Some(link) = &task.reuse else {
            return Ok(true);
        };
        let parent = task.parent_id.as_deref().context("Missing parent")?;
        let live = self
            .db
            .prepare_cached(
                "SELECT EXISTS(
                SELECT 1 FROM facts f, tasks origin, tasks parent
                 WHERE f.id=?1 AND f.source='verified-tool' AND f.deleted=0
                   AND origin.id=?2 AND json_extract(origin.body,'$.artifact')=?3
                   AND json_extract(origin.body,'$.state') IN ('review','complete','exporting','undoing')
                   AND parent.id=?4
                   AND json_extract(parent.body,'$.state') IN ('draft','failed','blocked','paused')
            )",
            )?
            .query_row(
                params![link.fact, link.origin, link.artifact, parent],
                |row| row.get(0),
            )?;
        Ok(live)
    }

    pub(super) fn check_reuse(&self, task: &Task) -> Result<()> {
        let Some(link) = &task.reuse else {
            return Ok(());
        };
        let parent = self.load(task.parent_id.as_deref().context("Missing parent")?)?;
        let input = self.snapshot(&parent)?.context("Missing attachment")?;
        let Selection::Unique(suggestion) = self.suggestions(&parent, &input)? else {
            bail!("Project evidence changed. Check memory again.")
        };
        let mut expected = input;
        expected.replacement = Some(suggestion.replacement);
        ensure!(
            suggestion.provenance == *link
                && parent.title == task.title
                && task.bound_digest(&expected)? == task.base,
            "Reviewed project evidence changed"
        );
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn negative_evidence_charges_wall_per_guest_and_cpu_across_guests() -> Result<()> {
        let mut task = Task::new("Check both rates", "en")?;
        task.tree = true;
        task.test_name = Some("a.ts".into());
        task.regression_name = Some("b.ts".into());
        task.attempt = 1;
        task.step("verifying", "Checks failed");
        let seq = task.events.len();
        let member = |name: &str, wall: u64, cpu: u64| {
            let observed = json!([false, "ERR_ASSERTION", "wrong rate", "at /work/a.ts:1:1"]);
            json!({"stage":"candidate","test_name":name,"snapshot":task.base,
                "patch":hash("patch"),"source":hash("source"),"scope":hash(name),
                "tool":broker::GUEST,"passed":false,"observed":observed,
                "output":hash(observed.to_string()),
                "metrics":{"guest_cpu_us":cpu,"wall_us":wall,"guest_peak_kib":20,"error":null}})
        };
        for (wall, cpu, valid) in [
            (16_000_000, 4_000_000, true),
            (30_000_000, 4_000_000, true),
            (30_000_001, 4_000_000, false),
            (0, 4_000_000, false),
            (16_000_000, 4_000_001, false),
        ] {
            let mut t = task.clone();
            let rec = suite::combine(
                &t,
                vec![
                    member("a.ts", 16_000_000, 4_000_000),
                    member("b.ts", wall, cpu),
                ],
            )?;
            t.log("evidence", &suite::detail(&rec));
            assert_eq!(failed_assertion(&t, 1, seq, &rec), valid, "{wall} {cpu}");
        }
        Ok(())
    }

    fn price() -> Value {
        json!({"op":"create","goal":"Correct the price","no_model":true,"input":{
            "target":"price.ts","source":"export const price = 1\n","test_name":"price.test.ts",
            "test":"import assert from 'node:assert/strict'\nimport {price} from './price.ts'\nassert.equal(price,2)\n"
        }})
    }

    fn verified_price(writer: &Store, fixed: &str) -> Result<(Task, String)> {
        // A synthetic receipt keeps this transaction test independent of guest timing.
        let mut origin = writer.load(&writer.create(&price())?)?;
        let mut input = writer.snapshot(&origin)?.unwrap();
        input.replacement = Some(fixed.into());
        origin.patch = input.manual_patch()?;
        origin.artifact = hash(&origin.patch);
        origin.attempt = 1;
        origin.step("verifying", "Checks passed");
        let seq = origin.events.len();
        let scope = guest_scope(&input, fixed);
        let receipt = json!({"stage":"candidate","passed":true,"scope":scope,"snapshot":origin.base,
            "patch":origin.artifact,"source":hash(fixed),"tool":broker::GUEST,"observed":[true],
            "output":hash("[true]"),"metrics":{"guest_cpu_us":1000,"guest_peak_kib":100}});
        origin.log("evidence", &suite::detail(&receipt));
        origin.step("review", "Verified");
        writer.save(&origin)?;
        writer.db.execute(
            "INSERT INTO receipts VALUES(?,1,?,?)",
            params![origin.id, seq, receipt.to_string()],
        )?;
        writer.db.execute(
            "INSERT INTO versions VALUES(?,1,?,?,?)",
            params![origin.id, seq, origin.artifact, origin.patch],
        )?;
        let fact = writer.remember_verified(&origin, &scope)?;
        Ok((origin, fact))
    }

    #[test]
    fn conflict_pairs_bind_the_whole_ordered_live_set_and_workspace() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let writer = Store::open(dir.path())?;
        let make = |expr: &str| verified_price(&writer, &format!("export const price = {expr}\n"));
        let (older, _) = make("2")?;
        let (a, duplicate) = make("2")?;
        let (b, b_fact) = make("1 + 1")?;
        let (c, _) = make("3 - 1")?;
        let (d, _) = make("4 / 2")?;
        let t = writer.load(&writer.create(&price())?)?;
        let request = json!({"op":"conflicts","id":t.id,"digest":t.base,"state":t.state,
            "attempt":t.attempt,"count":4,"view":{"focus":t.id}});
        let read = |q: &Value| ipc(dir.path(), q);
        let status = |q: &Value| {
            let mut check = q.clone();
            check["op"] = json!("conflict_status");
            check
        };
        let confirm = |q: &Value| -> Result<()> {
            let mut fields = q.clone();
            fields.as_object_mut().unwrap().remove("view");
            fields.as_object_mut().unwrap().remove("op");
            assert_eq!(
                read(&status(q))?,
                json!({"ok":true,"conflict_status":fields})
            );
            Ok(())
        };
        let choice = |origin: &Task| {
            json!({
                "origin":origin.id,"artifact":origin.artifact,"title":origin.title,
                "preview":origin.patch,"goal_changed":false,"test_changed":false
            })
        };
        let legacy = read(&request)?;
        assert_eq!(
            legacy,
            json!({"ok":true,"conflicts":{
            "id":t.id,"digest":t.base,"state":t.state,"attempt":t.attempt,
            "count":4,"choices":[choice(&d),choice(&c)]}})
        );
        let mut first = request.clone();
        first["pair"] = json!([1, 2]);
        assert!(read(&status(&request)).is_err());
        assert!(read(&status(&first)).is_err()); // even [1,2] needs an existing commitment
        let opened = read(&first)?;
        let token = &opened["conflicts"]["commitment"];
        assert!(view::hex(token.as_str().unwrap(), 64));
        let mut expected = legacy.clone();
        expected["conflicts"]["pair"] = json!([1, 2]);
        expected["conflicts"]["commitment"] = token.clone();
        assert_eq!(opened, expected);

        let mut next = first.clone();
        next["commitment"] = token.clone();
        for (pair, left, right) in [([1, 3], &d, &b), ([4, 2], &a, &c), ([3, 4], &b, &a)] {
            next["pair"] = json!(pair);
            expected["conflicts"]["pair"] = json!(pair);
            expected["conflicts"]["choices"] = json!([choice(left), choice(right)]);
            assert_eq!(read(&next)?, expected);
            confirm(&next)?;
        }
        assert_eq!(read(&request)?, legacy);
        for key in [
            "id",
            "digest",
            "pair",
            "commitment",
            "count",
            "attempt",
            "state",
            "view",
        ] {
            let mut bad = next.clone();
            bad.as_object_mut().unwrap().remove(key);
            assert!(read(&bad).is_err(), "{key}");
            assert!(read(&status(&bad)).is_err(), "{key}");
        }
        for (key, value) in [
            ("pair", Value::Null),
            ("pair", json!([0, 1])),
            ("pair", json!([1, 1])),
            ("pair", json!([4, 5])),
            ("pair", json!([2, 3, 4])),
            ("pair", json!([1, 2.0])),
            ("commitment", Value::Null),
            ("commitment", json!(hash("stale"))),
            ("count", json!(3)),
            ("attempt", json!(1)),
            ("state", json!("failed")),
            ("origin", json!(a.id)),
            ("choices", json!([])),
            ("no_model", json!(true)),
            ("view", json!({"focus":c.id})),
            ("view", json!({"focus":t.id,"query":""})),
        ] {
            let mut bad = next.clone();
            bad[key] = value;
            assert!(read(&bad).is_err(), "{key}");
            assert!(read(&status(&bad)).is_err(), "{key}");
        }

        // Even a byte-equivalent set of origins in another workspace must
        // not accept a commitment to the first workspace.
        let other = tempfile::tempdir()?;
        writer.db.execute(
            "VACUUM INTO ?",
            [other.path().canonicalize()?.join("project.sqlite").to_str().unwrap()],
        )?;
        let foreign = ipc(other.path(), &first)?;
        assert_eq!(
            foreign["conflicts"]["choices"],
            opened["conflicts"]["choices"]
        );
        assert_ne!(foreign["conflicts"]["commitment"], *token);
        assert!(ipc(other.path(), &next).is_err());
        assert!(ipc(other.path(), &status(&next)).is_err());

        let another = writer.load(&writer.create(&price())?)?;
        let mut wrong = next.clone();
        wrong["id"] = json!(another.id);
        wrong["view"] = json!({"focus":another.id});
        assert!(read(&wrong).is_err());
        assert!(read(&status(&wrong)).is_err());
        assert_eq!(read(&next)?, expected); // unrelated task is harmless
        let recall = writer.recall(&json!({"op":"recall","id":t.id,"digest":t.base}))?;
        assert_eq!(
            recall,
            json!({"id":t.id,"digest":t.base,"state":"conflict","count":4})
        );
        let grant = json!({"op":"reuse","id":t.id,"digest":t.base,"ticket":token});
        assert!(writer.reuse(&grant).is_err());
        assert_eq!(writer.all()?.len(), 7);

        // Move all four origins and their facts off page. Unrelated inserts
        // must not affect the commitment. Withdrawing the fourth result then
        // exposes an older proof for the same bytes, without changing count.
        for n in 0..41 {
            writer.create(&price())?;
            writer.remember(&format!("unrelated note {n}"), "user", "explicit", None)?;
        }
        let page = read(&json!({"op":"list","view":{"focus":t.id}}))?;
        assert!(page["more_tasks"] == true && page["more_memory"] == true);
        assert!(!page["memory"]
            .as_array()
            .unwrap()
            .iter()
            .any(|f| f["id"] == duplicate));
        assert!(!page["tasks"]
            .as_array()
            .unwrap()
            .iter()
            .any(|row| row["id"] == a.id));
        next["pair"] = json!([1, 2]);
        confirm(&next)?;
        writer.forget(&duplicate)?;
        assert!(read(&next).is_err());
        assert!(read(&status(&next)).is_err());
        let fresh = read(&first)?;
        assert_eq!(
            fresh["conflicts"]["choices"],
            opened["conflicts"]["choices"]
        );
        assert_ne!(fresh["conflicts"]["commitment"], *token);
        next["commitment"] = fresh["conflicts"]["commitment"].clone();
        next["pair"] = json!([3, 4]);
        confirm(&next)?;
        assert_eq!(
            read(&next)?["conflicts"]["choices"],
            json!([choice(&b), choice(&older)])
        );

        // Reverse two ranks without changing membership or proof contents.
        writer.db.execute(
            "UPDATE tasks SET rowid=(SELECT max(rowid)+1 FROM tasks) WHERE id=?",
            [&c.id],
        )?;
        assert!(read(&next).is_err());
        assert!(read(&status(&next)).is_err());
        let reordered = read(&first)?;
        assert_eq!(
            reordered["conflicts"]["choices"],
            json!([choice(&c), choice(&d)])
        );
        next["commitment"] = reordered["conflicts"]["commitment"].clone();
        confirm(&next)?;
        writer.forget(&b_fact)?;
        assert!(read(&next).is_err());
        assert!(read(&status(&next)).is_err());
        first["count"] = json!(3);
        next["count"] = json!(3);
        next["pair"] = json!([3, 1]);
        assert!(read(&next).is_err());
        next["commitment"] = read(&first)?["conflicts"]["commitment"].clone();
        confirm(&next)?;
        assert_eq!(
            read(&next)?["conflicts"]["choices"],
            json!([choice(&older), choice(&c)])
        );
        Ok(())
    }

    #[test]
    fn export_and_undo_intents_keep_a_live_reuse_grant() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let writer = Store::open(dir.path())?;
        let (mut origin, fact) = verified_price(&writer, "export const price = 2\n")?;
        let parent = writer.load(&writer.create(&price())?)?;
        let mut request = json!({"op":"recall","id":parent.id,"digest":parent.base});
        let offer = writer.recall(&request)?;
        assert_eq!(offer["state"], "ready");
        let mut grant = writer.load(&writer.reuse(&json!({"op":"reuse","id":parent.id,
            "digest":parent.base,"ticket":offer["ticket"]}))?)?;
        grant.attempt = 1;
        grant.pid = std::process::id() as i32;
        grant.expires = now() + 360;
        grant.step("running", "Approved");
        writer.save(&grant)?;
        let reader = Store::open(dir.path())?;
        let live = watch::poller(&reader, &grant, std::time::Instant::now());
        assert!(live());
        let _lock = writer.try_effect_lock("export.lock")?.unwrap();
        for (intent, visible) in [("exporting", "review"), ("undoing", "complete")] {
            origin.step(intent, "Approved");
            writer.save(&origin)?;
            assert!(live());
            reader.check_reuse(&grant)?;
            for focus in ["", origin.id.as_str()] {
                request["view"] = json!({"focus":focus});
                let r = ipc(dir.path(), &request)?;
                assert_eq!(r["recall"], offer);
                let row = r["tasks"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|t| t["id"] == origin.id)
                    .unwrap();
                assert_eq!(row["state"], visible);
                assert_eq!(reader.load(&origin.id)?.state, intent);
            }
            if intent == "exporting" {
                origin.step("complete", "Confirmed");
                writer.save(&origin)?;
            }
        }
        writer.forget(&fact)?;
        assert!(!live());
        assert!(reader.check_reuse(&grant).is_err());
        Ok(())
    }

    #[test]
    fn exact_line_binding_including_overlapping_blocks() {
        assert_eq!(relocate("aa\nb\n", "a\nb\n", "x\n"), None);
        assert_eq!(relocate("a\na\na\n", "a\na\n", "x\n"), None);
        assert_eq!(relocate("a\nb\n", "b", "x"), None);
        assert_eq!(relocate("a\nb", "b", "x"), Some("a\nx".into()));
        assert_eq!(
            relocate("// hi\na\nb\nc\n", "a\nb\n", "z\n"),
            Some("// hi\nz\nc\n".into())
        );
    }
    #[test]
    fn literal_patch_with_header_like_code_and_crlf() {
        let p="--- a/y.ts\n+++ b/y.ts\n@@ -1,2 +1,2 @@\n same\r\n----x\n\\ No newline at end of file\n++++x\n\\ No newline at end of file\n";
        assert_eq!(
            fragments(p, "y.ts"),
            Some(("same\r\n---x".into(), "same\r\n+++x".into()))
        );
        assert!(fragments(p, "z.ts").is_none());
    }
}
