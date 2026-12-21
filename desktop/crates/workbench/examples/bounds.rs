//! Public development exercise. --rules-only and --local use the same input.
//! --transfer runs only local rules. Extra examples run after all timed jobs.
use anyhow::{ensure, Context, Result};
use serde_json::{json, Value};
use souldex_workbench::{broker, hash, host, ipc, Store, MODEL};
use std::{fs, os::unix::fs::PermissionsExt, path::Path, process::Command, time::Instant};

fn scratch() -> Result<tempfile::TempDir> {
    let dir = tempfile::tempdir()?;
    fs::set_permissions(dir.path(), fs::Permissions::from_mode(0o700))?;
    Ok(dir)
}

struct Case {
    label: &'static str,
    name: &'static str,
    source: String,
    test: String,
    range: (i64, i64),
    repair: bool,
}

fn percent() -> Case {
    Case {
        label: "percent",
        name: "percent",
        source: include_str!("../../../examples/repair/bounds/bounds.ts").into(),
        test: include_str!("../../../examples/repair/bounds/bounds.test.ts").into(),
        range: (0, 100),
        repair: true,
    }
}

fn transfer() -> Vec<Case> {
    let case = |label, name, var, expr, range, points: &[(i64, i64)], repair| {
        let source =
            format!("export function {name}({var}: number): number {{\n  return {expr}\n}}\n");
        let mut test = format!(
            "import assert from 'node:assert/strict'\nimport {{ {name} }} from './bounds.ts'\n"
        );
        for (x, y) in points {
            test.push_str(&format!("assert.equal({name}({x}), {y})\n"));
        }
        Case {
            label,
            name,
            source,
            test,
            range,
            repair,
        }
    };
    let wrong = "Math.min(10, Math.max(0, score))";
    vec![
        case(
            "negative",
            "gain",
            "db",
            "Math.min(-13, Math.max(-46, db))",
            (-48, -12),
            &[
                (-76, -48),
                (-53, -48),
                (-40, -40),
                (-32, -32),
                (-8, -12),
                (2, -12),
            ],
            true,
        ),
        case(
            "nonzero",
            "pitch",
            "note",
            "Math.max(Math.min(note, 21), 6)",
            (7, 19),
            &[(1, 7), (5, 7), (9, 9), (14, 14), (24, 19), (80, 19)],
            true,
        ),
        case(
            "crossed",
            "throttle",
            "force",
            "Math.max(43, Math.min(-7, force))",
            (-7, 43),
            &[
                (-75, -7),
                (-19, -7),
                (-2, -2),
                (16, 16),
                (80, 43),
                (239, 43),
            ],
            true,
        ),
        case(
            "conflicting",
            "rank",
            "score",
            wrong,
            (-2, 12),
            &[(-8, -2), (2, 2), (9, 9), (19, 12), (-8, -1)],
            false,
        ),
        case(
            "missing_lower_bound",
            "rank",
            "score",
            wrong,
            (-2, 12),
            &[(19, 12), (32, 12), (2, 2), (9, 9)],
            false,
        ),
        case(
            "unsupported",
            "rank",
            "score",
            "Math.trunc(score)",
            (-2, 12),
            &[(-8, -2), (2, 2), (9, 9), (19, 12)],
            false,
        ),
    ]
}

fn run(store: &Path, c: &Case, local: bool) -> Result<(Value, Value)> {
    let goal = if c.name == "percent" {
        "Keep percentages between 0 and 100, inclusive. Preserve every value inside the range."
    } else {
        "Keep values within the inclusive limits shown by the examples. Preserve all values inside."
    };
    let mut request = json!({"op":"create","locale":"en","view":{},"goal":goal,
        "input":{"target":"bounds.ts","source":c.source,"test_name":"bounds.test.ts","test":c.test}});
    if !local {
        request["no_model"] = json!(true);
    }
    let draft = ipc(store, &request)?;
    let t = &draft["tasks"][0];
    ensure!(
        draft["ok"] == true
            && t["id"] == draft["created_id"]
            && t["state"] == "draft"
            && t["attempt"] == 0
    );
    let grant =
        json!({"op":"run","id":t["id"],"digest":t["base"],"attempt":0,"view":{"focus":t["id"]}});
    let clock = Instant::now();
    let result = ipc(store, &grant)?;
    let wall_us = clock.elapsed().as_micros() as u64;
    let task = &result["tasks"][0];
    ensure!(
        result["ok"] == true
            && task["id"] == t["id"]
            && task["base"] == t["base"]
            && task["attempt"] == 1
            && task["export_path"].is_null()
    );
    if !local {
        ensure!(
            task["no_model"] == true
                && task["model_calls"].is_null()
                && task["usage"]["input"] == 0
                && task["usage"]["output"] == 0
                && task["usage_pending"] != "model"
        );
    }
    let checks = task["checks"].as_array().context("Missing evidence")?;
    let baseline = checks
        .first()
        .is_some_and(|x| x["stage"] == "baseline" && x["passed"] == false);
    let assertion = baseline
        && Store::open(store)?.db.query_row(
            "SELECT count(*)=1 FROM receipts WHERE task=? AND attempt=1
         AND json_extract(body,'$.stage')='baseline' AND json_extract(body,'$.passed')=0
         AND json_extract(body,'$.snapshot')=? AND json_extract(body,'$.source')=?
         AND json_extract(body,'$.observed[1]')='ERR_ASSERTION'",
            [
                task["id"].as_str().unwrap(),
                task["base"].as_str().unwrap(),
                &hash(&c.source),
            ],
            |r| r.get::<_, bool>(0),
        )?;
    let verified = task["state"] == "review";
    if verified {
        ensure!(
            assertion
                && checks
                    .last()
                    .is_some_and(|x| x["stage"] == "candidate" && x["passed"] == true)
                && result["memory"][0]["task_id"] == task["id"]
        );
    } else {
        ensure!(task["patch"] == "" && task["artifact"] == "" && result["memory"] == json!([]));
    }
    let report = json!({"development":true,"case":c.label,"expected_repair":c.repair,
        "version":host::snapshot()["version"],"model_enabled":local,"model":MODEL,"manifest":broker::PIN,
        "request":hash(request.to_string()),"input_sha256":hash(request["input"].to_string()),
        "base":task["base"],"state":task["state"],"blocked_reason":task["blocked_reason"],
        "pending":task["usage_pending"],"artifact":task["artifact"],"usage":task["usage"],
        "calls":task["model_calls"],"checks":checks,"baseline":baseline,"assertion":assertion,"wall_us":wall_us,
        "extra":null,"last":task["events"].as_array().and_then(|e|e.last()).map(|e|&e["kind"])});
    Ok((report, task.clone()))
}

fn replay(store: &Path, c: &Case, t: &Value) -> Result<Value> {
    let patch = t["patch"].as_str().context("Missing patch")?;
    ensure!(t["artifact"] == hash(patch));
    let copy = scratch()?;
    let file = copy.path().join("bounds.ts");
    fs::write(&file, &c.source)?;
    fs::write(copy.path().join("stage.diff"), patch)?;
    let git = |flag: &str| -> Result<()> {
        let status = Command::new("git")
            .current_dir(copy.path())
            .args(["apply", flag, "stage.diff"])
            .output()?
            .status;
        ensure!(status.success(), "Staged diff replay failed");
        Ok(())
    };
    git("--apply")?;
    let candidate = fs::read_to_string(&file)?;
    git("--reverse")?;
    ensure!(candidate != c.source && fs::read_to_string(&file)? == c.source);
    let digest: String = Store::open(store)?.db.query_row(
        "SELECT json_extract(body,'$.source') FROM receipts WHERE task=? AND attempt=1
         AND json_extract(body,'$.stage')='candidate' AND json_extract(body,'$.passed')=1
         AND json_extract(body,'$.snapshot')=? AND json_extract(body,'$.patch')=?",
        ["id", "base", "artifact"].map(|k| t[k].as_str().unwrap()),
        |r| r.get(0),
    )?;
    ensure!(digest == hash(&candidate));
    let (lo, hi) = c.range;
    let inputs = if c.name == "percent" {
        [-901, -2, 1, 27, 71, 99, 102, 1309]
    } else {
        [lo - 97, lo - 1, lo, lo + 1, hi - 1, hi, hi + 1, hi + 97]
    };
    let check=format!("import {{ {} as f }} from './bounds.ts'\nconsole.log(JSON.stringify({inputs:?}.map(v=>f(v))))",c.name);
    let (actual, m) = broker::guest(&json!({"bounds.ts":candidate,"check.ts":check}), &|| true)?;
    let passed = actual == json!(inputs.map(|x| x.clamp(lo, hi)))
        && m["error"].is_null()
        && matches!(m["guest_cpu_us"].as_u64(), Some(1..=8_000_000));
    Ok(
        json!({"passed":passed,"examples":inputs.len(),"verified_source":digest,
        "metrics":{"guest_cpu_us":m["guest_cpu_us"],"guest_peak_kib":m["guest_peak_kib"],"wall_us":m["wall_us"]}}),
    )
}

fn main() -> Result<()> {
    let args = std::env::args().skip(1).collect::<Vec<_>>();
    let (local, panel) = match args.as_slice() {
        [arg] if arg == "--rules-only" => (false, false),
        [arg] if arg == "--local" => (true, false),
        [arg] if arg == "--transfer" => (false, true),
        _ => anyhow::bail!("Choose --rules-only, --local or --transfer"),
    };
    let cases = if panel { transfer() } else { vec![percent()] };
    let mut results = Vec::new();
    for c in cases {
        let store = scratch()?;
        let (report, task) = run(store.path(), &c, local)?;
        results.push((store, c, report, task));
    }
    let mut rows = Vec::new();
    for (store, c, mut report, task) in results {
        if task["state"] == "review" {
            report["extra"] = replay(store.path(), &c, &task)?;
        }
        report["matched"] = json!(
            report["assertion"] == true
                && task["usage_pending"].is_null()
                && if c.repair {
                    report["extra"]["passed"] == true
                } else {
                    task["state"] == "failed" && report["checks"].as_array().unwrap().len() == 1
                }
        );
        rows.push(report);
    }
    let output = if panel {
        json!({"development":true,"model_enabled":false,"rows":rows})
    } else {
        rows.remove(0)
    };
    println!("{output}");
    Ok(())
}
