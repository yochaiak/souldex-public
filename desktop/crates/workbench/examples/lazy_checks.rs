//! Private, unscored follow-up. lazy_cases.json is a literal copy of the three
//! development examples from select_checks.rs. Only this trusted candidate VM
//! receives the six public labels. No workspace or model. Each arm uses three
//! fresh offline guests, up to 8 CPU s and 30 wall s each, 100 s overall.
//! The final VM has only locked modules and unlabeled inputs. A wrong choice
//! cannot be retried against the extra validation cases.
use anyhow::{ensure, Context, Result};
use serde::Deserialize;
use serde_json::{json, Value};
use souldex_workbench::{broker, hash};
use std::time::Instant;

const FIXTURES: &str = include_str!("lazy_cases.json");
const ARMS: [&str; 3] = ["eager", "lazy_fixed", "failures_first"];
const POOL: usize = 6;
const ALL: usize = 9;
type Case = (Vec<Value>, Value);
type Calls = Vec<(usize, usize, Value)>;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Task {
    name: String,
    signature: String,
    original: String,
    alternatives: [String; 4],
    cases: [Case; ALL],
}

fn digest() -> String {
    hash(
        json!([
            hash(include_bytes!("lazy_checks.rs")),
            hash(FIXTURES),
            hash(include_bytes!("../Cargo.lock")),
            hash(include_bytes!("../../engine/src/broker.rs")),
            broker::GUEST
        ])
        .to_string(),
    )
}

fn invoke(files: Value) -> Result<(Value, Value)> {
    let t = Instant::now();
    let (result, m) = broker::guest(&files, &|| t.elapsed().as_secs() < 32)?;
    ensure!(
        m["error"].is_null()
            && matches!(m["guest_cpu_us"].as_u64(), Some(1..=8_000_000))
            && matches!(m["guest_peak_kib"].as_u64(), Some(1..))
            && matches!(m["wall_us"].as_u64(), Some(1..=30_000_000)),
        "invalid guest result: {m}"
    );
    let receipt = json!({"request_sha256":hash(files.to_string()),"output_sha256":hash(result.to_string()),
        "metrics":m,"elapsed_us":t.elapsed().as_micros()});
    Ok((result, receipt))
}

fn module(t: &Task, expr: &str) -> String {
    format!(
        "export function solve({}) {{\n  return {}\n}}\n",
        t.signature, expr
    )
}

// A missing choice is an abstention. Never substitute a default proposal.
fn full(tasks: &[Task], locked: Option<&[Option<usize>]>) -> Result<(Vec<Vec<Value>>, Value)> {
    let mut files = json!({});
    let mut js = String::new();
    let mut runs = vec![];
    for (i, t) in tasks.iter().enumerate() {
        let expr = match locked {
            None => &t.original,
            Some(ids) => match ids[i] {
                None => {
                    runs.push("[]".to_string());
                    continue;
                }
                Some(h) => &t.alternatives[h],
            },
        };
        files[format!("t{i}.ts")] = json!(module(t, expr));
        js.push_str(&format!("import {{solve as f{i}}} from './t{i}.ts'\n"));
        let args: Vec<_> = t.cases.iter().map(|c| &c.0).collect();
        runs.push(format!("{}.map(a=>(f{i} as any)(...a))", json!(args)));
    }
    files["check.ts"] = json!(format!(
        "{js}console.log(JSON.stringify([{}]))",
        runs.join(",")
    ));
    let (v, mut receipt) = invoke(files)?;
    let rows: Vec<Vec<Value>> = serde_json::from_value(v)?;
    ensure!(
        rows.len() == tasks.len()
            && rows.iter().enumerate().all(|(i, r)| r.len()
                == if locked.is_some_and(|ids| ids[i].is_none()) {
                    0
                } else {
                    ALL
                }),
        "incomplete full suite"
    );
    receipt["calls"] = json!(rows.iter().map(Vec::len).sum::<usize>());
    Ok((rows, receipt))
}

fn order(failures: &[bool], first: bool) -> Vec<usize> {
    let mut ids: Vec<_> = (0..failures.len()).collect();
    if first {
        ids.sort_by_key(|&i| !failures[i]);
    }
    ids
}

fn candidate_packet(tasks: &[Task], orders: &[Vec<usize>], eager: bool) -> Value {
    let mut files = json!({});
    let mut js = String::new();
    let mut jobs = vec![];
    for (i, t) in tasks.iter().enumerate() {
        let mut names = vec![];
        for (j, expr) in t.alternatives.iter().enumerate() {
            let name = format!("t{i}_{j}");
            files[format!("{name}.ts")] = json!(module(t, expr));
            js.push_str(&format!("import {{solve as {name}}} from './{name}.ts'\n"));
            names.push(name);
        }
        jobs.push(format!(
            "[[{}],{},{}]",
            names.join(","),
            json!(&t.cases[..POOL]),
            json!(orders[i])
        ));
    }
    js.push_str(&format!(
        "const eager={eager}\nconst jobs:any[]=[{}]\n",
        jobs.join(",")
    ));
    js.push_str(
        r#"
const results = jobs.map(([solvers,cases,indices]) => {
  const all = solvers.map((_,i)=>i)
  let live = all
  const calls = []
  for (const i of indices) {
    if (!eager && live.length <= 1) break
    const [input, expected] = cases[i]
    const next = []
    for (const h of (eager ? all : live)) {
      const value = solvers[h](...input)
      calls.push([i,h,value])
      if (live.includes(h) && value === expected) next.push(h)
    }
    live = next
  }
  return {calls,live}
})
console.log(JSON.stringify(results))
"#,
    );
    files["check.ts"] = json!(js);
    files
}

#[derive(Deserialize)]
struct Trace {
    calls: Calls,
    live: Vec<usize>,
}

// Independently check precisely which (case, hypothesis) pairs were called.
// The same decision rule supports untimed replay on the eager output.
fn replay<'a>(
    cases: &[Case],
    indices: &[usize],
    eager: bool,
    mut read: impl FnMut(usize, usize) -> Result<&'a Value>,
) -> Result<(Vec<usize>, usize)> {
    let mut live = vec![0, 1, 2, 3];
    let mut count = 0;
    for &i in indices {
        if !eager && live.len() <= 1 {
            break;
        }
        for h in 0..4 {
            if eager || live.contains(&h) {
                count += 1;
                if read(i, h)? != &cases[i].1 {
                    live.retain(|&v| v != h);
                }
            }
        }
    }
    Ok((live, count))
}

fn lock(cases: &[Case], indices: &[usize], eager: bool, t: &Trace) -> Result<Option<usize>> {
    let mut calls = t.calls.iter();
    let (live, count) = replay(cases, indices, eager, |i, h| {
        let (a, b, v) = calls.next().context("missing call")?;
        ensure!((*a, *b) == (i, h), "unexpected call order");
        Ok(v)
    })?;
    ensure!(
        count == t.calls.len() && live == t.live,
        "guest and host disagree"
    );
    Ok(match live.as_slice() {
        [id] => Some(*id),
        _ => None,
    })
}

fn accepted(cases: &[Case], choice: Option<usize>, outputs: &[Value]) -> bool {
    choice.is_some()
        && cases.len() == ALL
        && outputs.len() == ALL
        && outputs.iter().zip(cases).all(|(v, c)| v == &c.1)
}

fn measure(tasks: &[Task], arm: &str) -> Result<(Value, Vec<Trace>)> {
    let time = Instant::now();
    let (baseline, r0) = full(tasks, None)?;
    let eager = arm == "eager";
    let orders: Vec<_> = tasks
        .iter()
        .zip(&baseline)
        .map(|(t, row)| {
            let fails: Vec<_> = (0..POOL).map(|i| row[i] != t.cases[i].1).collect();
            order(&fails, arm == "failures_first")
        })
        .collect();
    let (v, mut r1) = invoke(candidate_packet(tasks, &orders, eager))?;
    let traces: Vec<Trace> = serde_json::from_value(v)?;
    ensure!(traces.len() == tasks.len(), "missing trace");
    let mut locked = vec![];
    for (i, t) in tasks.iter().enumerate() {
        locked.push(lock(&t.cases[..POOL], &orders[i], eager, &traces[i])?);
    }
    let selection_calls: usize = traces.iter().map(|t| t.calls.len()).sum();
    r1["calls"] = json!(selection_calls);
    let lock_us = time.elapsed().as_micros();
    let (checked, r2) = full(tasks, Some(&locked))?;
    let (mut approved, mut passed, mut failures, mut regressions) = (0, 0, 0, 0);
    let mut entries = vec![];
    for (i, t) in tasks.iter().enumerate() {
        let row = &checked[i];
        let ok = accepted(&t.cases, locked[i], row);
        let failed: Vec<_> = (0..ALL)
            .filter(|&j| baseline[i][j] != t.cases[j].1)
            .collect();
        ensure!(!failed.is_empty(), "original must fail");
        failures += failed.len();
        approved += usize::from(ok);
        for (j, v) in row.iter().enumerate() {
            if *v == t.cases[j].1 {
                passed += 1
            } else if !failed.contains(&j) {
                regressions += 1
            }
        }
        entries.push(
            json!({"name":t.name,"selection_order":orders[i],"original_failures":failed,
            "executed":traces[i].calls.iter().map(|(j,h,_)|[j,h]).collect::<Vec<_>>(),
            "survivors":traces[i].live,"locked":locked[i],"accepted":ok,
            "module_sha256":locked[i].map(|h|hash(module(t,&t.alternatives[h])))}),
        );
    }
    let receipts = [r0, r1, r2];
    let sum = |field: &str| {
        receipts
            .iter()
            .map(|r| r["metrics"][field].as_u64().unwrap())
            .sum::<u64>()
    };
    let total = receipts
        .iter()
        .map(|r| r["calls"].as_u64().unwrap())
        .sum::<u64>();
    let elapsed = time.elapsed().as_micros();
    ensure!(elapsed <= 100_000_000 && total <= 126, "arm over budget");
    Ok((
        json!({"tasks":entries,"receipts":receipts,"total_calls":total,"selection_calls":selection_calls,
        "original_failures":failures,"accepted":approved,"abstained":locked.iter().filter(|v|v.is_none()).count(),
        "passed":passed,"possible_checks":tasks.len()*ALL,"regressions":regressions,
        "guest_cpu_us":sum("guest_cpu_us"),"guest_wall_us":sum("wall_us"),
        "peak_guest_kib":receipts.iter().map(|r|r["metrics"]["guest_peak_kib"].as_u64().unwrap()).max(),
        "through_lock_us":lock_us,"elapsed_us":elapsed}),
        traces,
    ))
}

// Enumerate all shared fixed orders on the already collected eager outputs.
// This hindsight bound gets no execution credit and cannot choose a live order.
fn simulate(tasks: &[Task], traces: &[Trace]) -> Result<Value> {
    fn permutations(order: &mut [usize], pos: usize, out: &mut Vec<Vec<usize>>) {
        if pos == order.len() {
            out.push(order.to_vec());
            return;
        }
        for k in pos..order.len() {
            order.swap(k, pos);
            permutations(order, pos + 1, out);
            order.swap(k, pos);
        }
    }
    let mut orders = vec![];
    permutations(&mut (0..POOL).collect::<Vec<_>>(), 0, &mut orders);
    let mut matched = vec![];
    let mut all = 0;
    for order in &orders {
        let mut same = true;
        let mut cost = 0;
        for (task, tr) in tasks.iter().zip(traces) {
            let (live, n) = replay(&task.cases[..POOL], order, false, |i, h| {
                Ok(&tr.calls[4 * i + h].2)
            })?;
            same &= live == tr.live;
            cost += n;
        }
        all += cost;
        if same {
            matched.push((cost, order));
        }
    }
    matched.sort_unstable();
    Ok(
        json!({"orders":orders.len(),"simulated_candidate_calls":all,"same_survivors":matched.len(),
        "mean_calls_per_three_tasks":all as f64/orders.len() as f64,
        "hindsight_minimum_matching":matched.first(),"maximum_matching":matched.last()}),
    )
}

fn main() -> Result<()> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    if args == ["--freeze"] {
        println!("{}", digest());
        return Ok(());
    }
    ensure!(
        args.len() == 2 && args[0] == "--run" && args[1] == digest(),
        "Require matching --run digest"
    );
    let tasks: [Task; 3] = serde_json::from_str(FIXTURES)?;
    let mut results = json!({});
    let mut reference = vec![];
    for arm in ARMS {
        let (metrics, traces) = measure(&tasks, arm)?;
        if arm == "eager" {
            reference = traces
        } else {
            ensure!(
                metrics["receipts"][0]["output_sha256"]
                    == results["eager"]["receipts"][0]["output_sha256"],
                "original reproduction drift"
            );
            for (observed, eager) in traces.iter().zip(&reference) {
                for &(i, h, ref v) in &observed.calls {
                    ensure!(
                        v == &eager.calls[4 * i + h].2,
                        "inconsistent candidate behavior"
                    );
                }
            }
        }
        results[arm] = metrics;
    }
    println!(
        "{}",
        serde_json::to_string_pretty(&json!({
            "research_only":true,"protocol_sha256":digest(),"fixtures_sha256":hash(FIXTURES),"guest":broker::GUEST,
            "arm_order":ARMS,"stages":["original","selection","fresh_validation"],
            "limits_per_arm":{"vms":3,"cpu_us_per_vm":8000000,"wall_us_per_vm":30000000,
                "wall_us":100000000,"total_calls":126,"model_calls":0,"tokens":0},
            "results":results,"posthoc_fixed_order_simulation":simulate(&tasks,&reference)?,
            "scope":"Same three development tasks, supplied alternatives and public labels. One timing per arm. No independent accuracy or speed estimate."
        }))?
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn packet_has_only_selection_cases_and_preserves_passing_inputs() -> Result<()> {
        let mut tasks: [Task; 3] = serde_json::from_str(FIXTURES)?;
        tasks[0].cases[POOL] = (vec![json!("absent-input")], json!("absent-label"));
        let ids = order(&[false, true, false, false, true, false], true);
        assert_eq!(ids, vec![1, 4, 0, 2, 3, 5]);
        let packet = candidate_packet(&tasks, &vec![ids; 3], false).to_string();
        assert!(!packet.contains("absent-"));
        assert!(packet.contains("t2_3.ts"));
        Ok(())
    }

    #[test]
    fn ties_empty_and_changed_answers_cannot_pass() -> Result<()> {
        let cases = vec![(vec![], json!(true)); ALL];
        for (live, out) in [(vec![], false), (vec![0, 1, 2, 3], true)] {
            let t = Trace {
                live,
                calls: (0..4).map(|h| (0, h, json!(out))).collect(),
            };
            assert_eq!(lock(&cases, &[0], false, &t)?, None);
        }
        let mut values = vec![json!(true); ALL];
        assert!(!accepted(&cases, None, &values));
        assert!(accepted(&cases, Some(0), &values));
        values[ALL - 1] = json!(false);
        assert!(!accepted(&cases, Some(0), &values));
        Ok(())
    }

    #[test]
    fn no_eliminated_candidate_is_called_again_and_order_replay_is_complete() -> Result<()> {
        let tasks: [Task; 3] = serde_json::from_str(FIXTURES)?;
        let t = &tasks[0];
        let mut tr = Trace {
            live: vec![1],
            calls: vec![],
        };
        for i in 0..POOL {
            for h in 0..4 {
                tr.calls.push((
                    i,
                    h,
                    if h == 1 {
                        t.cases[i].1.clone()
                    } else {
                        Value::Null
                    },
                ));
            }
        }
        let indices: Vec<_> = (0..POOL).collect();
        assert_eq!(lock(&t.cases, &indices, true, &tr)?, Some(1));
        assert!(lock(&t.cases, &indices, false, &tr).is_err());
        let report = simulate(&tasks[..1], std::slice::from_ref(&tr))?;
        assert_eq!(report["same_survivors"], 720);
        assert_eq!(report["simulated_candidate_calls"], 720 * 4);
        tr.calls.truncate(4);
        assert_eq!(lock(&t.cases, &indices, false, &tr)?, Some(1));
        tr.calls.pop();
        assert!(lock(&t.cases, &indices, false, &tr).is_err());
        Ok(())
    }
}
