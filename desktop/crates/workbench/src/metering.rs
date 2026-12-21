//! One bounded record per attempted inference. Payloads, prompts and hashes
//! from the private adapter response must never enter the metering journal.
use super::*;

// One interruption at most, tied to one exact metering event. Keeping the
// trace outside model_call_v1 lets previous installations read the journal.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Report {
    attempt: u64,
    sequence: usize,
    trace: local::Trace,
}

// Older readers reject extensions to Report or model_call_v1. Keep this
// optional diagnostic separate and bind it to the same exact call.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Measurement {
    attempt: u64,
    sequence: usize,
    memory: local::Memory,
}

pub(super) fn interrupt(t: &mut Task, stop: &local::Stopped) -> Result<()> {
    let trace = stop.trace;
    ensure!(
        trace.valid()
            && t.usage_pending == Some(Worker::Model)
            && t.blocked_reason == Some(trace.reason())
            && t.events
                .last()
                .is_some_and(|e| e["model_call_v1"]["finish"] == "interrupted"),
        "Unbound model interruption"
    );
    t.model_memory = stop.memory.map(|memory| Measurement {
        attempt: t.attempt,
        sequence: t.events.len(),
        memory,
    });
    t.model_stop = Some(Report {
        attempt: t.attempt,
        sequence: t.events.len(),
        trace,
    });
    Ok(())
}

const MAX: u64 = 9_007_199_254_740_991;
const OPTIONAL: [&str; 9] = [
    "model_cpu_ms",
    "model_peak_bytes",
    "runtime_bytes",
    "accelerator_bytes",
    "cold_ms",
    "prefill_ms",
    "decode_ms",
    "wall_ms",
    "first_ms",
];

pub(super) fn fill(call: &mut Value, response: &Value) {
    call["finish"] = match response["finish"].as_str() {
        Some("stop") => json!("stop"),
        Some("length") => json!("length"),
        _ => json!("other"),
    };
    for key in ["input", "output"] {
        call[key] = response[key].clone();
    }
    for key in OPTIONAL {
        let v = match key {
            "cold_ms" | "prefill_ms" | "decode_ms" => response[&key.replace("_ms", "_ns")]
                .as_u64()
                .map(|n| n.div_ceil(1_000_000)),
            _ => response[key].as_u64(),
        };
        if let Some(n) = v.filter(|n| {
            *n <= MAX && (*n > 0 || !matches!(key, "model_peak_bytes" | "model_cpu_ms"))
        }) {
            call[key] = json!(n);
        }
    }
}

pub(super) fn attach(t: &mut Task, call: Option<Value>) {
    if let Some(call) = call {
        t.events.last_mut().expect("newly recorded event")["model_call_v1"] = call;
    }
}

// Read the whole current-attempt journal before the UI pages events.
// Earlier tasks have aggregate usage only. Never synthesize their timings.
pub(super) fn focused(t: &Task) -> Result<Vec<Value>> {
    if t.manual || t.no_model || t.state == "cancelled" || t.attempt == 0 {
        return Ok(vec![]);
    }
    let mut rows = vec![];
    let (mut input, mut output) = (0, 0);
    let mut terminal = false;
    let mut interruption = t.model_stop.as_ref();
    for e in t.events.iter().filter(|e| e["attempt"] == t.attempt) {
        let Some(call) = e.get("model_call_v1") else {
            continue;
        };
        let fields = call.as_object().context("Malformed model counters")?;
        let number = |k: &str| {
            call[k]
                .as_u64()
                .filter(|n| *n <= MAX)
                .context("Invalid model counter")
        };
        ensure!(
            rows.len() < 2 && !terminal && number("elapsed_ms")? <= MAX,
            "Invalid model call"
        );
        let (limit, cap) = (number("limit")?, number("out_limit")?);
        ensure!(
            limit > 0
                && cap > 0
                && limit + cap <= 8192
                && input + limit <= 12288
                && output + cap <= 2048,
            "Invalid model allowance"
        );
        match call["finish"].as_str() {
            Some("refused") => {
                ensure!(
                    number("required")? > limit && fields.len() == 5,
                    "Invalid refusal"
                );
                terminal = true;
            }
            Some("interrupted") => {
                ensure!(
                    t.usage_pending == Some(Worker::Model) && fields.len() == 4,
                    "Invalid interruption"
                );
                terminal = true;
            }
            Some("length" | "stop" | "other") => {
                let (n, m) = (number("input")?, number("output")?);
                ensure!(n > 0 && m > 0 && n <= limit && m <= cap, "Invalid usage");
                input += n;
                output += m;
                for key in fields.keys() {
                    if !matches!(
                        key.as_str(),
                        "limit" | "out_limit" | "input" | "output" | "finish" | "elapsed_ms"
                    ) {
                        ensure!(OPTIONAL.contains(&key.as_str()), "Unexpected model counter");
                        number(key)?;
                    }
                }
            }
            _ => bail!("Unknown model call outcome"),
        }
        let mut display = call.clone();
        if let Some(report) =
            interruption.filter(|r| r.attempt == t.attempt && e["sequence"] == r.sequence)
        {
            interruption = None;
            ensure!(
                call["finish"] == "interrupted"
                    && report.trace.valid()
                    && e["blocked_reason"] == json!(report.trace.reason()),
                "Invalid model interruption"
            );
            display["trace"] = json!(report.trace);
            if let Some(m) = &t.model_memory {
                if m.attempt == report.attempt
                    && m.sequence == report.sequence
                    && m.memory.valid(report.trace, number("elapsed_ms")?)
                {
                    display["memory"] = json!(m.memory);
                }
            }
        }
        rows.push(display);
    }
    ensure!(interruption.is_none(), "Unbound model interruption");
    ensure!(
        rows.is_empty() || (input == t.usage.input && output == t.usage.output),
        "Model token totals changed"
    );
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row() -> Value {
        let mut c = json!({"elapsed_ms":22,"limit":7168,"out_limit":1024});
        fill(
            &mut c,
            &json!({"input":15,"output":3,"text":"private","prompt_sha256":"secret",
            "cold_ns":1_000_001,"prefill_ns":1,"decode_ns":0,"first_ms":0,"wall_ms":12,
            "model_cpu_ms":0,"model_peak_bytes":0,"accelerator_bytes":0,"runtime_bytes":MAX+1}),
        );
        c
    }

    #[test]
    fn only_bounded_measurements_survive_and_measured_zero_is_distinct() {
        assert_eq!(
            row(),
            json!({"elapsed_ms":22,"limit":7168,"out_limit":1024,"input":15,"output":3,
            "finish":"other","cold_ms":2,"prefill_ms":1,"decode_ms":0,"first_ms":0,
            "wall_ms":12,"accelerator_bytes":0})
        );
    }

    #[test]
    fn validate_before_paging_hide_from_summaries_and_do_not_reuse_old_calls() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let store = Store::open(dir.path())?;
        let mut task = Task::new("Current attempt only", "en")?;
        task.attempt = 1;
        task.step("blocked", "Older attempt");
        attach(&mut task, Some(json!({"untrusted":true})));
        task.attempt = 2;
        task.usage.input = 15;
        task.usage.output = 3;
        task.step("blocked", "Current attempt");
        attach(&mut task, Some(row()));
        for _ in 0..85 {
            task.log("evidence", "Synthetic history");
        }
        store.save(&task)?;
        for view in [
            json!({"focus":task.id}),
            json!({"focus":task.id,"events_before":6}),
        ] {
            let result = ipc(dir.path(), &json!({"op":"list","view":view}))?;
            let active = &result["tasks"][0];
            assert_eq!(active["model_calls"], json!([row()]));
            assert!(!active["events"].to_string().contains("model_call"));
        }
        for req in [
            json!({"op":"list"}),
            json!({"op":"list","view":{"focus":""}}),
        ] {
            assert!(!ipc(dir.path(), &req)?.to_string().contains("model_call"));
        }
        task.usage.output = 4;
        assert!(focused(&task).is_err());
        task.usage.output = 3;
        task.events[2]["model_call_v1"]["prompt"] = json!("private");
        assert!(focused(&task).is_err());
        task.step("cancelled", "End");
        assert!(focused(&task)?.is_empty());
        Ok(())
    }

    #[test]
    fn interruption_is_bound_to_one_event_and_hidden_from_legacy_reads() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let store = Store::open(dir.path())?;
        let mut task = Task::new("Public stop example", "en")?;
        task.attempt = 1;
        task.usage_pending = Some(Worker::Model);
        task.blocked_reason = Some(BlockedReason::MemoryPressure);
        task.log("usage", "Retained guest counters");
        let original =
            json!({"elapsed_ms":88,"limit":7168,"out_limit":1024,"finish":"interrupted"});
        attach(&mut task, Some(original.clone()));
        let raw = json!({"phase":"load","before":"normal","guard":"warning","after":"normal","samples":4});
        let memory = json!({"wired_at_stop":131072,"compressed_at_stop":-65536,
            "wired_after":-16384,"compressed_after":32768,"to_stop_ms":81,"cleanup_ms":3});
        let stop = local::Stopped {
            trace: serde_json::from_value(raw.clone())?,
            memory: Some(serde_json::from_value(memory.clone())?),
        };
        interrupt(&mut task, &stop)?;
        task.step("blocked", "Stopped");
        store.save(&task)?;
        let response = ipc(dir.path(), &json!({"op":"list","view":{"focus":task.id}}))?;
        let active = &response["tasks"][0];
        assert_eq!(active["model_calls"][0]["trace"], raw);
        assert_eq!(active["model_calls"][0]["memory"], memory);
        assert!(active["model_stop"].is_null() && active["model_memory"].is_null());
        assert!(!active["events"].to_string().contains("model_call"));
        for request in [
            json!({"op":"list"}),
            json!({"op":"list","view":{"focus":""}}),
        ] {
            let snapshot = ipc(dir.path(), &request)?.to_string();
            assert!(
                !snapshot.contains("model_stop")
                    && !snapshot.contains("model_call")
                    && !snapshot.contains("model_memory")
                    && !snapshot.contains("wired_at_stop")
            );
        }
        let mut legacy = serde_json::to_value(&task)?;
        legacy.as_object_mut().unwrap().remove("model_memory");
        let earlier: Task = serde_json::from_value(legacy.clone())?;
        assert_eq!(focused(&earlier)?[0]["trace"], raw);
        assert!(focused(&earlier)?[0].get("memory").is_none());
        legacy.as_object_mut().unwrap().remove("model_stop");
        let legacy: Task = serde_json::from_value(legacy)?;
        assert_eq!(focused(&legacy)?, [original]);
        let mut stale = task.clone();
        stale.model_memory.as_mut().unwrap().sequence += 1;
        assert_eq!(focused(&stale)?, focused(&earlier)?);
        for (k, value) in [
            ("wired_after", json!(i64::MIN)),
            ("to_stop_ms", json!(86)),
            ("cleanup_ms", json!(u64::MAX)),
        ] {
            let mut invalid = task.clone();
            let mut bad = memory.clone();
            bad[k] = value;
            invalid.model_memory.as_mut().unwrap().memory = serde_json::from_value(bad)?;
            assert_eq!(focused(&invalid)?, focused(&earlier)?);
        }
        let mut malformed = task.clone();
        malformed.model_stop.as_mut().unwrap().sequence += 1;
        assert!(focused(&malformed).is_err());
        let mut cancelled = task.clone();
        cancelled.step("cancelled", "Stop");
        assert!(focused(&cancelled)?.is_empty());
        task.reset_usage();
        task.attempt += 1;
        assert!(
            task.model_stop.is_none() && task.model_memory.is_none() && focused(&task)?.is_empty()
        );
        Ok(())
    }
}
