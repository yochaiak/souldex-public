use super::*;

fn shell(script: &str) -> Command {
    let mut command = Command::new("/bin/sh");
    command.args(["-c", script, "model-test"]);
    command
}

fn stopped(result: Result<Value>) -> Trace {
    let error = result.unwrap_err();
    let trace = error.downcast::<Stopped>().unwrap().trace;
    assert!(trace.valid());
    trace
}

fn trial(script: &str) -> Result<Value> {
    run(
        &mut shell(script),
        &json!({}),
        &|| true,
        || Some(1),
        Duration::from_secs(2),
        |_| true,
    )
}

#[test]
fn unsafe_preflight_never_launches_or_invents_pressure() {
    for (raw, guard, reason) in [
        (Some(2), Guard::Warning, BlockedReason::MemoryPressure),
        (Some(4), Guard::Critical, BlockedReason::MemoryPressure),
        (None, Guard::Missing, BlockedReason::WorkerUnavailable),
        (Some(7), Guard::Unexpected, BlockedReason::WorkerUnavailable),
    ] {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("started");
        let mut readings = [raw, Some(1)].into_iter();
        let t = stopped(run(
            shell("touch \"$1\"").arg(&file),
            &json!({}),
            &|| true,
            || readings.next().unwrap(),
            DEADLINE,
            |_| true,
        ));
        assert!(!file.exists());
        assert_eq!(
            (t.phase, t.guard, t.after, t.samples),
            (Phase::Preflight, guard, Reading::Normal, 1)
        );
        assert_eq!(t.reason(), reason);
    }
}

#[test]
fn captures_a_single_transient_warning_and_a_separate_follow_up() {
    let dir = tempfile::tempdir().unwrap();
    let ready = dir.path().join("ready");
    let mut pulse = true;
    let job = "read line; printf TISL >&2; touch \"$1\"; exec sleep 4";
    let guard = || {
        Some(if ready.exists() && std::mem::take(&mut pulse) {
            2
        } else {
            1
        })
    };
    let started = Instant::now();
    let interruption = run(
        shell(job).arg(&ready),
        &json!({}),
        &|| true,
        guard,
        Duration::from_secs(2),
        |_| true,
    )
    .unwrap_err()
    .downcast::<Stopped>()
    .unwrap();
    let t = interruption.trace;
    assert!(t.valid());
    #[cfg(target_os = "macos")]
    assert!(interruption
        .memory
        .is_some_and(|m| m.valid(t, started.elapsed().as_millis() as u64)));
    assert!(started.elapsed() < Duration::from_secs(2));
    assert_eq!(
        (t.before, t.phase, t.guard, t.after),
        (
            Reading::Normal,
            Phase::Load,
            Guard::Warning,
            Reading::Normal
        )
    );
    assert!(t.samples >= 2);
}

#[test]
fn successful_exit_requires_exact_markers_and_bounded_json() {
    let done = "read line; printf TISLPGRAD >&2; printf '%s' \"$line\"";
    assert_eq!(trial(done).unwrap(), json!({}));
    assert_eq!(
        trial(r#"read line; printf T >&2; printf '{"no_allowance":true,"required":8200}'"#)
            .unwrap()["required"],
        8200
    );
    let t = stopped(trial("read line; printf TISLPGR >&2; echo '{}'"));
    assert_eq!(t.phase, Phase::Release);
    assert_eq!(
        stopped(trial("printf TISLPGRAD >&2; echo broken")).phase,
        Phase::Done
    );
    assert_eq!(
        stopped(trial("printf TISLPGRAD >&2; printf '%262150s{}' ' '")).phase,
        Phase::Done
    );
    let error = trial("printf 'T秘密' >&2; echo 'private-text'").unwrap_err();
    assert!(!format!("{error:?}").contains("private") && !format!("{error:?}").contains('秘'));
    assert_eq!(
        error.downcast::<Stopped>().unwrap().trace.phase,
        Phase::Unavailable
    );
}

#[test]
fn child_reports_own_guard_even_when_parent_readings_are_normal() {
    for (marker, expected) in [
        ('w', Guard::Warning),
        ('c', Guard::Critical),
        ('m', Guard::Missing),
        ('u', Guard::Unexpected),
    ] {
        let stop = trial(&format!("printf TI{marker} >&2; exit 1"))
            .unwrap_err()
            .downcast::<Stopped>()
            .unwrap();
        assert!(stop.memory.is_none());
        let t = stop.trace;
        assert!(t.valid());
        assert_eq!(
            (t.phase, t.guard, t.after),
            (Phase::Identity, expected, Reading::Normal)
        );
    }
}

#[test]
fn crashed_leader_does_not_leave_a_descendant_holding_the_pipe() {
    let dir = tempfile::tempdir().unwrap();
    let survivor = dir.path().join("survivor");
    let start = Instant::now();
    let script = r#"read line; printf TIS >&2; (sleep 0.4; touch "$1"; sleep 3) & exit 2"#;
    let t = stopped(run(
        shell(script).arg(&survivor),
        &json!({}),
        &|| true,
        || Some(1),
        Duration::from_secs(2),
        |_| true,
    ));
    assert_eq!(t.phase, Phase::Startup);
    assert!(start.elapsed() < Duration::from_secs(2));
    thread::sleep(Duration::from_millis(520));
    assert!(!survivor.exists());
}

#[test]
fn revoke_during_generation_and_reject_late_success() {
    let dir = tempfile::tempdir().unwrap();
    let ready = dir.path().join("ready");
    let mut cmd = shell(r#"read line; printf TISLPG >&2; touch "$1"; exec sleep 3"#);
    let t = stopped(run(
        cmd.arg(&ready),
        &json!({}),
        &|| !ready.exists(),
        || Some(1),
        Duration::from_secs(2),
        |_| true,
    ));
    assert_eq!((t.phase, t.guard), (Phase::Generate, Guard::None));
    let mut cmd = shell("read line; printf TISLPGRAD >&2; echo '{}'");
    let mut calls = 0;
    let t = stopped(run(
        &mut cmd,
        &json!({}),
        &|| true,
        || {
            calls += 1;
            if calls == 2 {
                thread::sleep(Duration::from_millis(120));
            }
            Some(1)
        },
        Duration::from_millis(80),
        |_| true,
    ));
    assert_eq!(t.guard, Guard::None);
}

#[test]
fn final_validation_cannot_extend_the_deadline() {
    let mut validated = false;
    let mut cmd = shell("read line; printf TISLPGRAD >&2; echo '{}'");
    let budget = Duration::from_millis(300);
    let t = stopped(run(
        &mut cmd,
        &json!({}),
        &|| true,
        || Some(1),
        budget,
        |_| {
            validated = true;
            thread::sleep(budget);
            true
        },
    ));
    assert!(validated);
    assert_eq!((t.phase, t.guard), (Phase::Done, Guard::None));
}
