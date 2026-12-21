//! Synthetic repair inquiry. No model, workspace, stored data or private grader.
//! --freeze commits the cases, policies, budget, guest and program before --run.
//! The guest sees only fixed, trusted development modules and unlabeled inputs.
//! A host oracle supplies one requested label at a time. Baseline reproduction
//! and full validation are separate from selection and always charged. All
//! strategies pay for the complete prediction table, even when they stop early.
use anyhow::{ensure, Context, Result};
use serde_json::{json, Value};
use souldex_workbench::{broker, hash};
use std::time::Instant;

const ARMS: [&str; 3] = ["fixed", "minimax", "direct"];
const POOL: usize = 6;
const N: usize = 9;
const CANDIDATES: usize = 4;
const CPU_LIMIT_US: u64 = 8_000_000;
const WALL_LIMIT_US: u64 = 30_000_000;

struct Task {
    name: &'static str,
    signature: &'static str,
    original: &'static str,
    alternatives: [&'static str; CANDIDATES],
    // Six inquiry cases, then three validation-only cases. Independently
    // specified constants. No function computes labels from a proposal.
    cases: Value,
}

fn fixtures() -> [Task; 3] {
    [
        Task {
            name: "Half-open same-day booking window in minutes",
            signature: "at:number, start:number, end:number",
            original: "at >= start || at < end",
            alternatives: [
                "at > start && at < end",
                "at >= start && at <= end",
                "at >= start && at < end",
                "at > start && at <= end",
            ],
            cases: json!([
                [[720, 540, 1020], true],
                [[1050, 540, 1020], false],
                [[540, 540, 1020], true],
                [[539, 540, 1020], false],
                [[1020, 540, 1020], false],
                [[600, 600, 600], false],
                [[0, 0, 1], true],
                [[1, 0, 1], false],
                [[1439, 1380, 1440], true]
            ]),
        },
        Task {
            name: "Discount before tax with half-up cent rounding",
            signature: "cents:number, rebate:number, tax:number",
            original: "Math.round(cents * (100 + tax) / 100)",
            alternatives: [
                "Math.floor(cents * (100 + tax) / 100) - rebate",
                "Math.floor((cents - rebate) * (100 + tax) / 100)",
                "Math.round(cents * (100 + tax) / 100) - rebate",
                "Math.round((cents - rebate) * (100 + tax) / 100)",
            ],
            cases: json!([
                [[1000, 0, 20], 1200],
                [[1000, 100, 0], 900],
                [[525, 0, 10], 578],
                [[150, 10, 20], 168],
                [[250, 0, 10], 275],
                [[125, 20, 10], 116],
                [[205, 25, 7], 193],
                [[500, 500, 25], 0],
                [[99, 0, 7], 106]
            ]),
        },
        Task {
            name: "Normalize ASCII catalogue codes while retaining internal spacing",
            signature: "code:string",
            original: "code.toUpperCase()",
            alternatives: [
                "code.trim().toUpperCase()",
                "code.trim()",
                r#"code.replace(/\s+/g, '').toUpperCase()"#,
                r#"code.replace(/\s+/g, '')"#,
            ],
            cases: json!([
                [["SKU-01"], "SKU-01"],
                [["   X-Y  "], "X-Y"],
                [["mm-8"], "MM-8"],
                [[" A BC "], "A BC"],
                [["a 1 b"], "A 1 B"],
                [["   "], ""],
                [["  ab  9-c  "], "AB  9-C"],
                [["\tc-5\n"], "C-5"],
                [["b\tc"], "B\tC"]
            ]),
        },
    ]
}

fn protocol() -> String {
    hash(
        json!([
            hash(include_bytes!("select_checks.rs")),
            hash(include_bytes!("../Cargo.lock")),
            hash(include_bytes!("../../engine/src/broker.rs")),
            broker::GUEST
        ])
        .to_string(),
    )
}

#[derive(Default)]
struct Decision {
    remaining: Vec<usize>,
    asked: Vec<usize>,
    ranking_reads: usize,
    comparisons: usize,
}

// No task index, goal, fixtures or labels enter the ranking function. Minimize
// the largest remaining equivalence class, breaking ties in declaration order.
fn select<F>(method: &str, table: &[Vec<Value>], order: &[usize], mut reveal: F) -> Decision
where
    F: FnMut(usize) -> Value,
{
    let mut d = Decision {
        remaining: (0..table.len()).collect(),
        ..Default::default()
    };
    let mut pool = order.to_vec();
    while !pool.is_empty() && (method == "direct" || d.remaining.len() > 1) {
        let pos = if method == "minimax" {
            let mut best = (usize::MAX, 0);
            for (i, &point) in pool.iter().enumerate() {
                let mut groups = std::collections::HashMap::new();
                for &hyp in &d.remaining {
                    d.ranking_reads += 1;
                    *groups.entry(&table[hyp][point]).or_insert(0usize) += 1;
                }
                best = best.min((*groups.values().max().unwrap(), i));
            }
            if best.0 == d.remaining.len() {
                break;
            }
            best.1
        } else {
            0
        };
        let point = pool.remove(pos);
        d.asked.push(point);
        let label = reveal(point);
        if method == "direct" {
            // Vectorized baseline compares every hypothesis to every label.
            for (hyp, answers) in table.iter().enumerate() {
                d.comparisons += 1;
                if answers[point] != label {
                    d.remaining.retain(|&id| id != hyp);
                }
            }
        } else {
            d.comparisons += d.remaining.len();
            d.remaining.retain(|&hyp| table[hyp][point] == label);
        }
    }
    d
}

#[derive(Clone, Copy)]
enum Stage {
    Original,
    Predictions,
    Final,
}

fn module(task: &Task, expression: &str) -> String {
    format!(
        "export function solve({}) {{\n  return {}\n}}\n",
        task.signature, expression
    )
}

type Table = Vec<Vec<Value>>;
struct Batch {
    outputs: Vec<Table>,
    receipt: Value,
}

fn batch(tasks: &[Task], stage: Stage, selected: &[usize]) -> Result<Batch> {
    let width = if matches!(stage, Stage::Predictions) {
        POOL
    } else {
        N
    };
    let count = if matches!(stage, Stage::Predictions) {
        CANDIDATES
    } else {
        1
    };
    let mut files = json!({});
    let mut imports = String::new();
    let mut groups = Vec::new();
    for (i, t) in tasks.iter().enumerate() {
        let args: Vec<_> = (0..width).map(|j| &t.cases[j][0]).collect();
        imports.push_str(&format!("const inputs{i} = {}\n", json!(args)));
        let mut maps = vec![];
        for j in 0..count {
            let expr = match stage {
                Stage::Original => t.original,
                Stage::Predictions => t.alternatives[j],
                Stage::Final => t.alternatives[selected[i]],
            };
            let name = format!("task{i}_{j}");
            files[format!("{name}.ts")] = json!(module(t, expr));
            imports.push_str(&format!("import {{solve as {name}}} from './{name}.ts'\n"));
            maps.push(format!("inputs{i}.map(args => ({name} as any)(...args))"));
        }
        groups.push(format!("[{}]", maps.join(",")));
    }
    files["check.ts"] = json!(format!(
        "{imports}console.log(JSON.stringify([{}]))",
        groups.join(",")
    ));
    let start = Instant::now();
    let (answers, meta) = broker::guest(&files, &|| start.elapsed().as_secs() < 32)?;
    let elapsed = start.elapsed().as_micros() as u64;
    let cpu = meta["guest_cpu_us"].as_u64().context("unmetered CPU")?;
    let wall = meta["wall_us"].as_u64().context("unmetered wall time")?;
    let peak = meta["guest_peak_kib"]
        .as_u64()
        .context("unmetered memory")?;
    ensure!(
        meta["error"].is_null()
            && (1..=CPU_LIMIT_US).contains(&cpu)
            && (1..=WALL_LIMIT_US).contains(&wall)
            && peak > 0,
        "guest over budget or failed: {meta}"
    );
    let receipt = json!({"request_sha256":hash(files.to_string()),"output_sha256":hash(answers.to_string()),
        "guest_cpu_us":cpu,"guest_wall_us":wall,"peak_kib":peak,"elapsed_us":elapsed,
        "function_calls":tasks.len()*count*width});
    let outputs: Vec<Table> = serde_json::from_value(answers)?;
    ensure!(
        outputs.len() == tasks.len()
            && outputs.iter().all(|t| t.len() == count
                && t.iter().all(|h| h.len() == width
                    && h.iter()
                        .all(|v| v.is_boolean() || v.is_i64() || v.is_string()))),
        "invalid result shape"
    );
    Ok(Batch { outputs, receipt })
}

fn run_arm(method: &str, tasks: &[Task]) -> Result<(Value, Vec<Table>)> {
    let start = Instant::now();
    let base = batch(tasks, Stage::Original, &[])?;
    let predictions = batch(tasks, Stage::Predictions, &[])?;
    let order: Vec<_> = (0..POOL).collect();
    let mut decisions = Vec::new();
    let clock = Instant::now();
    for (task, table) in tasks.iter().zip(&predictions.outputs) {
        let answer = select(method, table, &order, |p| task.cases[p][1].clone());
        ensure!(
            answer.remaining.len() == 1,
            "ambiguous or inconsistent development cases"
        );
        decisions.push(answer);
    }
    let selection_ns = clock.elapsed().as_nanos() as u64;
    let selected: Vec<_> = decisions.iter().map(|d| d.remaining[0]).collect();
    let check = batch(tasks, Stage::Final, &selected)?;
    let mut tasks_report = vec![];
    let mut regressions = 0;
    let mut original_errors = 0;
    let mut passed = 0;
    for (i, task) in tasks.iter().enumerate() {
        let d = &decisions[i];
        let mut failures = vec![];
        let mut validation_failures = vec![];
        for j in 0..N {
            let expected = &task.cases[j][1];
            let failed = base.outputs[i][0][j] != *expected;
            if failed {
                failures.push(j);
            }
            if check.outputs[i][0][j] != *expected {
                validation_failures.push(j);
                if !failed {
                    regressions += 1;
                }
            }
        }
        ensure!(!failures.is_empty(), "original did not reproduce");
        ensure!(
            check.outputs[i][0][..POOL] == predictions.outputs[i][selected[i]][..],
            "prediction diverged from fresh validation"
        );
        original_errors += failures.len();
        passed += N - validation_failures.len();
        tasks_report.push(json!({"task":task.name,"original_failures":failures,
           "selected_alternative":selected[i],"expression":task.alternatives[selected[i]],
           "source_sha256":hash(module(task, task.alternatives[selected[i]])),
           "acquired_case_indices":d.asked,"ranking_prediction_reads":d.ranking_reads,
           "label_comparisons":d.comparisons,"final_failures":validation_failures}));
    }
    let stages = [base.receipt, predictions.receipt, check.receipt];
    let sum = |k: &str| {
        stages
            .iter()
            .map(|rec| rec[k].as_u64().unwrap())
            .sum::<u64>()
    };
    let labels = decisions.iter().map(|d| d.asked.len()).sum::<usize>();
    let elapsed = start.elapsed().as_micros() as u64;
    ensure!(elapsed <= 100_000_000, "arm over wall budget");
    Ok((
        json!({"tasks":tasks_report,"vm_launches":3,"total_function_calls":sum("function_calls"),
        "original_failed":original_errors,"selection_labels":labels,
        "total_label_reads_including_reproduction_and_validation":labels+2*N*tasks.len(),
        "distinct_public_labels":N*tasks.len(),"selection_ns":selection_ns,
        "ranking_prediction_reads":decisions.iter().map(|d|d.ranking_reads).sum::<usize>(),
        "selection_comparisons":decisions.iter().map(|d|d.comparisons).sum::<usize>(),
        "fresh_passed":passed,"validation_total":N*tasks.len(),"regressions":regressions,
        "guest_cpu_us":sum("guest_cpu_us"),"guest_wall_us":sum("guest_wall_us"),
        "peak_guest_kib":stages.iter().map(|v|v["peak_kib"].as_u64().unwrap()).max(),
        "elapsed_us":elapsed,"stages":stages}),
        predictions.outputs,
    ))
}

// Sensitivity to fixture order. Replays only on the saved prediction outputs.
// No guest reruns or fresh observations. Counts stay outside the primary trial.
fn order_sensitivity(tasks: &[Task], tables: &[Table]) -> Value {
    fn permute(xs: &mut [usize], at: usize, callback: &mut impl FnMut(&[usize])) {
        if at == xs.len() {
            callback(xs);
            return;
        }
        for i in at..xs.len() {
            xs.swap(at, i);
            permute(xs, at + 1, callback);
            xs.swap(at, i);
        }
    }
    let mut output = json!({});
    for policy in ["fixed", "minimax"] {
        let clock = Instant::now();
        let mut order = (0..POOL).collect::<Vec<_>>();
        let (mut trials, mut reveals, mut reads, mut comparisons) = (0, 0, 0, 0);
        let mut counts = [0; POOL + 1];
        permute(&mut order, 0, &mut |indices| {
            for (task, table) in tasks.iter().zip(tables) {
                let d = select(policy, table, indices, |j| task.cases[j][1].clone());
                assert_eq!(d.remaining.len(), 1);
                trials += 1;
                reveals += d.asked.len();
                reads += d.ranking_reads;
                comparisons += d.comparisons;
                counts[d.asked.len()] += 1;
            }
        });
        output[policy] = json!({"task_order_replays":trials,"label_requests":reveals,
            "mean_requests_per_task":reveals as f64/trials as f64,"request_histogram":counts,
            "ranking_reads":reads,"comparisons":comparisons,
            "elapsed_ns":clock.elapsed().as_nanos() as u64});
    }
    output
}

fn run() -> Result<Value> {
    let tasks = fixtures();
    let mut results = json!({});
    let mut first = None;
    for arm in ARMS {
        let (r, matrix) = run_arm(arm, &tasks)?;
        if let Some(prev) = &first {
            ensure!(prev == &matrix, "public prediction tables differ");
            for stage in 0..3 {
                for field in ["request_sha256", "output_sha256"] {
                    ensure!(
                        r["stages"][stage][field] == results[ARMS[0]]["stages"][stage][field],
                        "arm inputs or validation results differ"
                    );
                }
            }
        } else {
            first = Some(matrix)
        }
        results[arm] = r;
    }
    let tables = first.unwrap();
    Ok(
        json!({"research_only":true,"protocol_sha256":protocol(),"guest":broker::GUEST,
       "arm_order":ARMS,"stage_order":["reproduce","predict","validate"],
       "limits_per_arm":{"guests":3,"cpu_us_each":CPU_LIMIT_US,"guest_wall_us_each":WALL_LIMIT_US,
           "arm_wall_us":100_000_000,"hypotheses_per_task":CANDIDATES,
           "selection_labels_max":POOL*tasks.len(),"total_function_calls_max":tasks.len()*(N*2+POOL*CANDIDATES),
           "model_calls":0,"tokens":0},
       "method":"All arms run the same unlabeled predictions. Direct reads all public pool labels once. Each selected module is rerun on all cases including three extra inputs. Labels were already available locally.",
       "limits":"Three constructed examples with provided hypotheses. One timing per arm. No learned repair, private evaluation or runtime performance conclusion.",
       "results":results,"order_sensitivity_outside_arms":order_sensitivity(&tasks,&tables)}),
    )
}

fn main() -> Result<()> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    match args.as_slice() {
        [flag] if flag == "--freeze" => println!("{}", protocol()),
        [flag, pin] if flag == "--run" && pin == &protocol() => {
            println!("{}", serde_json::to_string_pretty(&run()?)?)
        }
        _ => anyhow::bail!("Use --freeze then --run with the matching source digest"),
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn minimax_observes_only_chosen_labels_and_can_adapt() {
        let table = vec![
            vec![json!(9), json!(0), json!(0), json!(0)],
            vec![json!(9), json!(0), json!(1), json!(0)],
            vec![json!(9), json!(1), json!(0), json!(0)],
            vec![json!(9), json!(1), json!(0), json!(1)],
        ];
        for (winner, expected) in [(0, vec![1, 2]), (3, vec![1, 3])] {
            let mut seen = vec![];
            let d = select("minimax", &table, &[0, 1, 2, 3], |j| {
                assert!(!seen.contains(&j));
                seen.push(j);
                table[winner][j].clone()
            });
            assert_eq!(seen, expected);
            assert_eq!(d.remaining, vec![winner]);
            assert_eq!(d.ranking_reads, 22);
            assert_eq!(d.comparisons, 6);
            let direct = select("direct", &table, &[0, 1, 2, 3], |j| {
                table[winner][j].clone()
            });
            assert_eq!(direct.remaining, d.remaining);
            assert_eq!(direct.asked.len(), 4);
            assert_eq!(direct.comparisons, 16);
        }
    }

    #[test]
    fn ambiguous_predictions_and_unknown_labels_do_not_authorize_a_choice() {
        let same = vec![vec![json!("a")]; 2];
        let d = select("minimax", &same, &[0], |_| {
            panic!("no discriminating label")
        });
        assert_eq!(d.remaining.len(), 2);
        let alternatives = vec![vec![json!("a")], vec![json!("b")]];
        for method in ARMS {
            assert!(select(method, &alternatives, &[0], |_| json!("c"))
                .remaining
                .is_empty());
        }
    }

    #[test]
    fn extra_cases_are_outside_the_inquiry_pool() {
        for t in fixtures() {
            let cases = t.cases.as_array().unwrap();
            assert_eq!(cases.len(), N);
            for (index, pair) in cases.iter().enumerate() {
                assert_eq!(pair.as_array().unwrap().len(), 2);
                assert!(pair[0].is_array());
                assert!(!cases[..index].iter().any(|c| c[0] == pair[0]));
            }
            assert!(!t.alternatives.contains(&t.original));
        }
    }
}
