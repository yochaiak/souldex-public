//! A fresh revocation check for one synchronous worker invocation. Never
//! retain this across worker calls, or hold a read snapshot while working.
use crate::{now, Store, Task};
use std::{cell::Cell, time::Instant};

// SQLite changes data_version on this connection after another connection
// commits. total_changes covers writes through this connection as well.
fn version(store: &Store) -> Option<(i64, u64)> {
    let db = &store.db;
    // An explicit transaction or unfinished cursor can pin an older WAL view.
    if !db.is_autocommit() || db.is_busy() {
        return None;
    }
    let mut statement = db.prepare_cached("PRAGMA main.data_version").ok()?;
    let external = statement.query_row([], |r| r.get(0)).ok()?;
    Some((external, db.total_changes()))
}

pub(crate) fn poller<'a>(
    store: &'a Store,
    task: &'a Task,
    start: Instant,
) -> impl Fn() -> bool + 'a {
    watch(store, task, move || (start.elapsed().as_secs(), now()))
}

fn watch<'a>(
    store: &'a Store,
    grant: &'a Task,
    clock: impl Fn() -> (u64, u64) + 'a,
) -> impl Fn() -> bool + 'a {
    let verified = Cell::new(None);
    let revoked = Cell::new(false);
    let in_time = move || {
        let (elapsed, wall) = clock();
        elapsed < 330 && wall <= grant.expires
    };
    move || {
        if revoked.get() {
            return false;
        }
        let live = in_time()
            && version(store).is_some_and(|stamp| {
                if verified.get() == Some(stamp) {
                    // A version read can itself wait for SQLite.
                    return in_time();
                }
                // Cache only the version sampled BEFORE loading the complete
                // digest- and chain-checked task. A commit during validation
                // must invalidate the next poll, never bless an older row.
                let Ok(t) = store.load(&grant.id) else {
                    return false;
                };
                if !grant.active()
                    || !t.active()
                    || t.attempt == 0
                    || t.attempt != grant.attempt
                    || t.base != grant.base
                    || t.expires != grant.expires
                    || t.pid != grant.pid
                    || t.pid != std::process::id() as i32
                    || t.reuse != grant.reuse
                    || !store.reuse_live(&t).unwrap_or(false)
                {
                    return false;
                }
                verified.set(Some(stamp));
                in_time()
            });
        if !live {
            revoked.set(true);
        }
        live
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use anyhow::Result;
    use serde_json::json;
    use tempfile::tempdir;

    fn active(store: &Store, count: usize) -> Result<Task> {
        let mut t = Task::new("Synthetic worker", "en")?;
        t.pid = std::process::id() as i32;
        t.attempt = 1;
        t.expires = now() + 360;
        t.step("running", "Synthetic grant");
        while t.events.len() < count {
            t.log("running", "Synthetic progress in a long-running task");
        }
        store.save(&t)?;
        Ok(t)
    }

    #[test]
    fn pause_and_cancel_are_visible_on_the_next_poll() -> Result<()> {
        for op in ["pause", "cancel"] {
            let dir = tempdir()?;
            let reader = Store::open(dir.path())?;
            let grant = active(&reader, 3)?;
            let mut writer = Store::open(dir.path())?;
            let alive = poller(&reader, &grant, Instant::now());
            assert!(alive() && alive());
            writer.request(&json!({"op":op,"id":grant.id,"digest":grant.base}))?;
            assert!(!alive());
            // Even restoring the row cannot restart this invocation.
            writer.save(&grant)?;
            assert!(!alive());
            assert!(poller(&reader, &grant, Instant::now())());
        }
        Ok(())
    }

    #[test]
    fn stable_rows_still_obey_both_clocks() -> Result<()> {
        let dir = tempdir()?;
        let store = Store::open(dir.path())?;
        let task = active(&store, 4)?;
        for late in [(330, task.expires), (4, task.expires + 1)] {
            let clock = Cell::new((329, task.expires));
            let alive = watch(&store, &task, || clock.get());
            assert!(alive() && alive());
            clock.set(late);
            assert!(!alive());
            clock.set((1, task.expires));
            assert!(!alive());
        }
        let ticks = Cell::new(326);
        let alive = watch(&store, &task, || {
            ticks.set(ticks.get() + 1);
            (ticks.get(), task.expires)
        });
        assert!(alive());
        assert!(!alive()); // second poll crossed the monotonic deadline
        Ok(())
    }

    #[test]
    fn an_unrelated_commit_revalidates_without_revoking_the_worker() -> Result<()> {
        let dir = tempdir()?;
        let reader = Store::open(dir.path())?;
        let writer = Store::open(dir.path())?;
        let task = active(&reader, 4)?;
        let alive = poller(&reader, &task, Instant::now());
        assert!(alive());
        let before = version(&reader);
        writer.save(&Task::new("Unrelated draft", "en")?)?;
        assert_ne!(before, version(&reader));
        assert!(alive());
        let mut paused = task.clone();
        paused.step("paused", "Pause requested");
        writer.db.execute_batch("BEGIN IMMEDIATE")?;
        writer.save(&paused)?;
        assert!(alive()); // uncommitted
        writer.db.execute_batch("COMMIT")?;
        assert!(!alive());
        Ok(())
    }

    #[test]
    fn changed_attempt_pid_expiry_identity_or_integrity_fail_closed() -> Result<()> {
        let dir = tempdir()?;
        let reader = Store::open(dir.path())?;
        let writer = Store::open(dir.path())?;
        for case in 0..8 {
            let grant = active(&reader, 4)?;
            let alive = poller(&reader, &grant, Instant::now());
            assert!(alive());
            let mut row = grant.clone();
            match case {
                0 => row.attempt += 1,
                1 => row.pid += 1,
                2 => row.expires = now() - 1,
                3 => row.expires += 300,
                4 => row.id = crate::id(),
                5 => row.events[0]["detail"] = json!("broken chain"),
                _ => {}
            }
            let body = serde_json::to_string(&row)?;
            let digest = if case == 6 {
                "broken digest".into()
            } else {
                crate::hash(&body)
            };
            if case == 7 {
                writer
                    .db
                    .execute("DELETE FROM tasks WHERE id=?", [&grant.id])?;
            } else {
                writer.db.execute(
                    "UPDATE tasks SET body=?,digest=? WHERE id=?",
                    [&body, &digest, &grant.id],
                )?;
            }
            assert!(!alive(), "case {case}");
        }
        Ok(())
    }

    #[test]
    fn pinned_snapshot_and_same_connection_writes_cannot_mask_revocation() -> Result<()> {
        let dir = tempdir()?;
        let store = Store::open(dir.path())?;
        let grant = active(&store, 4)?;
        let alive = poller(&store, &grant, Instant::now());
        assert!(alive());
        store.db.execute_batch("BEGIN")?;
        assert!(!alive());
        store.db.execute_batch("ROLLBACK")?;
        {
            let mut q = store.db.prepare("SELECT id FROM tasks")?;
            let mut rows = q.query([])?;
            assert!(rows.next()?.is_some());
            assert!(!poller(&store, &grant, Instant::now())());
        }
        let alive = poller(&store, &grant, Instant::now());
        assert!(alive());
        store.db.execute("UPDATE tasks SET digest='changed'", [])?;
        assert!(!alive());
        Ok(())
    }

    #[test]
    #[ignore = "development microbenchmark, no worker is launched"]
    fn compare_poll_cost() -> Result<()> {
        const CALLS: usize = 48;
        const PAIRS: usize = 5;
        for count in [4, 128] {
            let dir = tempdir()?;
            let store = Store::open(dir.path())?;
            let grant = active(&store, count)?;
            let bytes = serde_json::to_vec(&grant)?.len();
            let before = version(&store);
            let mut full = Vec::new();
            let mut cached = Vec::new();
            // Match the previous synchronous callback. Include a first full
            // validation for every new poller and alternate measurement order.
            for i in 0..PAIRS {
                for old in [i % 2 == 0, i % 2 != 0] {
                    let start = Instant::now();
                    if old {
                        for _ in 0..CALLS {
                            assert!(
                                start.elapsed().as_secs() < 330
                                    && store.load(&grant.id).is_ok_and(|t| t.active()
                                        && t.attempt == grant.attempt
                                        && t.expires >= now())
                            );
                        }
                        full.push(start.elapsed().as_nanos());
                    } else {
                        let alive = poller(&store, &grant, start);
                        for _ in 0..CALLS {
                            assert!(alive());
                        }
                        cached.push(start.elapsed().as_nanos());
                    }
                }
            }
            assert_eq!(version(&store), before);
            full.sort_unstable();
            cached.sort_unstable();
            eprintln!("events={count} bytes={bytes} pairs={PAIRS} polls={CALLS} old_median_ns={} new_median_ns={}",full[PAIRS/2],cached[PAIRS/2]);
        }
        Ok(())
    }
}
