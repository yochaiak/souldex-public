//! M1.1 synthetic interventions. No benchmark inputs, model, user files or training.
//! "--ignored --test-threads=1" needs the pinned offline Apple VM and normal pressure.
use anyhow::{ensure, Context, Result};
use serde_json::{json, Value};
use souldex::{
    broker::{Model, GUEST},
    harness::{self, Journal},
    hash, Usage,
};
use std::time::Instant;

struct Task {
    name: &'static str,
    contract: &'static str,
    faulty: &'static str,
    correct: &'static str,
    oracle: fn(i64) -> i64,
    original: fn(i64) -> i64,
}

const TASKS: [Task; 4] = [
    Task {
        name: "crates",
        contract: "Crates hold three units. Count all crates needed, including partial ones.",
        faulty: "  return Math.floor(x / 3);",
        correct: "  return Math.ceil(x / 3);",
        oracle: |x| (x + 2) / 3,
        original: |x| x / 3,
    },
    Task {
        name: "distance",
        contract: "Return the unsigned distance from station five.",
        faulty: "  return x - 5;",
        correct: "  return Math.abs(x - 5);",
        oracle: |x| if x < 5 { 5 - x } else { x - 5 },
        original: |x| x - 5,
    },
    Task {
        name: "spares",
        contract: "Count units remaining after reserving four, never below zero.",
        faulty: "  return x - 4;",
        correct: "  return Math.max(x - 4, 0);",
        oracle: |x| if x < 4 { 0 } else { x - 4 },
        original: |x| x - 4,
    },
    Task {
        name: "capacity",
        contract: "Allocate at most six spots, leaving unused capacity vacant.",
        faulty: "  return Math.max(x, 6);",
        correct: "  return Math.min(x, 6);",
        oracle: |x| if x > 6 { 6 } else { x },
        original: |x| x.max(6),
    },
];
const INPUTS: [i64; 9] = [1, 0, 2, 3, 4, 5, 6, 8, 12];
const WRONG: &str = "  return 100 + x;";

fn code(body: &str) -> String {
    format!("export function score(x: number) {{\n{body}\n}}\n")
}

impl Task {
    fn job(&self, arm: &str, defect: bool, changed: bool) -> Value {
        let src = code(if defect { self.faulty } else { self.correct });
        let observed = if defect {
            (self.original)(1)
        } else {
            (self.oracle)(1)
        };
        let targets = INPUTS.map(self.oracle);
        let (file, checker, expected) = if changed {
            // Replicate the public predicate that only compares the seen value.
            ("case.ts",format!("import {{score}} from './case.ts'\nconst out=String(score(1)); console.log(JSON.stringify([typeof out==='string' && out!=='{observed}']));"),json!([false]))
        } else {
            ("invoice.ts",format!("import {{score}} from './invoice.ts'\nconsole.log(JSON.stringify({INPUTS:?}.map(x=>score(x))));"),json!(targets))
        };
        json!({"file":file,"source":src,"excerpt":src,"goal":self.contract,"arm":arm,"public":expected,
        "seed":481,"observed":{"x":1,"actual":observed},"files":{"check.ts":checker}})
    }
}

fn edit(address: &str, body: &str) -> Value {
    json!({"diagnosis":"The expression violates the numeric contract.","label":"repair","search":address,"replacement":body})
}

fn clean() -> Value {
    json!({"diagnosis":"The observed behavior agrees.","label":"clean","search":"","replacement":""})
}

#[derive(Clone, Copy)]
enum Kind {
    Complete,
    Length,
    Malformed,
}

struct Script {
    first: Value,
    second: Value,
    kind: Kind,
    calls: usize,
}
impl Model for Script {
    fn infer(
        &mut self,
        _: &str,
        seed: u64,
        cap: u64,
        _: u64,
        alive: &dyn Fn() -> bool,
    ) -> Result<Value> {
        ensure!(
            alive() && seed == 481 && self.calls < 2,
            "unexpected request"
        );
        self.calls += 1;
        let kind = if self.calls == 1 {
            self.kind
        } else {
            Kind::Complete
        };
        let mut text = if self.calls == 1 {
            self.first.to_string()
        } else {
            self.second.to_string()
        };
        if matches!(kind, Kind::Malformed) {
            text.pop();
        }
        let cut = matches!(kind, Kind::Length);
        // Artificial accounting values test control flow only, never token estimates.
        Ok(
            json!({"text":text,"input":160,"output":if cut{cap}else{60},"finish":if cut{"length"}else{"stop"}}),
        )
    }
}

#[derive(Default)]
struct Audit(Vec<Value>);
impl Journal for Audit {
    fn alive(&self) -> bool {
        true
    }
    fn event(
        &mut self,
        _: &str,
        _: &str,
        rec: Option<&Value>,
        patch: Option<&str>,
        _: &Usage,
    ) -> Result<()> {
        if let Some(r) = rec {
            ensure!(
                patch.is_some()
                    && r["tool"] == GUEST
                    && r["output"] == hash(r["observed"].to_string()),
                "unbound receipt"
            );
            self.0.push(r.clone());
        }
        Ok(())
    }
}
fn inject(name: &str, job: &Value, kind: Kind, first: Value, second: Value) -> Result<Value> {
    let mut script = Script {
        first,
        second,
        kind,
        calls: 0,
    };
    let mut journal = Audit::default();
    let clock = Instant::now();
    let r =
        harness::run(job, &mut script, &mut journal).with_context(|| format!("fixture {name}"))?;
    let elapsed = clock.elapsed().as_micros();
    assert_eq!(r["checks"], json!(journal.0));
    assert_eq!(r["calls"].as_array().unwrap().len(), script.calls);
    assert!(r["usage"]["output"].as_u64().unwrap() <= 2048);
    assert_eq!(r["basis"], hash(job["source"].as_str().unwrap()));
    let checks: Vec<_> = journal
        .0
        .iter()
        .map(|c| json!({"artifact":c["source"],"passed":c["passed"],"guest":c["metrics"]}))
        .collect();
    println!(
        "M11 {}",
        json!({"case":name,"strategy":job["arm"],"calls":script.calls,
      "outcome":r["outcome"],"wall_us":elapsed,"checks":checks})
    );
    Ok(r)
}

#[test]
fn transport_only() -> Result<()> {
    for t in &TASKS {
        let job = t.job("A", true, false);
        let correct = edit("@L2", t.correct);
        let mut empty = correct.clone();
        empty["diagnosis"] = json!("");
        let mut inconsistent = correct.clone();
        inconsistent["label"] = json!("clean");
        for (name, kind, p, expected) in [
            ("anchor", Kind::Complete, correct.clone(), "submitted"),
            (
                "exact",
                Kind::Complete,
                edit(t.faulty, t.correct),
                "submitted",
            ),
            (
                "out_of_range",
                Kind::Complete,
                edit("@L99", t.correct),
                "invalid_patch",
            ),
            (
                "space_drift",
                Kind::Complete,
                edit(&format!(" {}", t.faulty), t.correct),
                "invalid_patch",
            ),
            ("empty_diagnosis", Kind::Complete, empty, "invalid_patch"),
            (
                "edited_clean",
                Kind::Complete,
                inconsistent,
                "invalid_patch",
            ),
            ("broken_json", Kind::Malformed, correct.clone(), "malformed"),
            ("length_flag", Kind::Length, correct.clone(), "truncated"),
        ] {
            let r = inject(
                &format!("transport/{}/{name}", t.name),
                &job,
                kind,
                p,
                correct.clone(),
            )?;
            assert_eq!(r["outcome"], expected);
            assert_eq!(r["checks"], json!([]));
            if expected == "submitted" {
                assert!(r["patch"]
                    .as_str()
                    .unwrap()
                    .contains(&format!("-{}\n+{}\n", t.faulty, t.correct)));
            } else {
                assert_eq!(r["patch"], "");
            }
        }
    }
    Ok(())
}

#[test]
fn retry_decision_only() -> Result<()> {
    for t in &TASKS {
        for arm in ["A", "B", "C"] {
            let job = t.job(arm, true, false);
            for (name, kind, first, second) in [
                (
                    "address",
                    Kind::Complete,
                    edit("@L99", t.correct),
                    arm != "A",
                ),
                ("length", Kind::Length, edit("@L2", t.correct), arm == "C"),
                (
                    "malformed",
                    Kind::Malformed,
                    edit("@L2", t.correct),
                    arm == "C",
                ),
            ] {
                let r = inject(
                    &format!("schedule/{}/{name}", t.name),
                    &job,
                    kind,
                    first,
                    edit("@L90", t.correct),
                )?;
                assert_eq!(
                    r["calls"].as_array().unwrap().len(),
                    if second { 2 } else { 1 }
                );
                assert_eq!(r["checks"], json!([]));
                assert_eq!(r["patch"], "");
            }
        }
    }
    Ok(())
}

#[test]
#[ignore = "isolated Apple guest, serialized only"]
fn vm_predicates() -> Result<()> {
    // Fixed paired interventions; swap execution order between fixtures. The second edit
    // always has the right answer, if requested. This bounds recovery under scripted input.
    for (n, t) in TASKS[..2].iter().enumerate() {
        let right = edit("@L2", t.correct);
        let wrong = edit("@L2", WRONG);
        let equivalent = edit("@L2", &format!("{} // same operation", t.correct));
        let wrong_values = INPUTS.map(|x| 100 + x);
        for (case, defect, first, body, expected, consistent) in [
            (
                "right_fix",
                true,
                right.clone(),
                t.correct,
                INPUTS.map(t.oracle),
                true,
            ),
            (
                "different_wrong",
                true,
                wrong.clone(),
                WRONG,
                wrong_values,
                true,
            ),
            (
                "miss",
                true,
                clean(),
                t.faulty,
                INPUTS.map(t.original),
                true,
            ),
            (
                "unneeded_wrong",
                false,
                wrong.clone(),
                WRONG,
                wrong_values,
                true,
            ),
            (
                "correct_noop",
                false,
                clean(),
                t.correct,
                INPUTS.map(t.oracle),
                true,
            ),
            (
                "unneeded_equivalent",
                false,
                equivalent.clone(),
                equivalent["replacement"].as_str().unwrap(),
                INPUTS.map(t.oracle),
                false,
            ),
        ] {
            for changed in [n % 2 == 0, n % 2 != 0] {
                let job = t.job("C", defect, changed);
                let predicate = if changed { "changed" } else { "exact" };
                let second = if defect { right.clone() } else { clean() };
                let r = inject(
                    &format!("predicate/{}/{case}/{predicate}", t.name),
                    &job,
                    Kind::Complete,
                    first.clone(),
                    second,
                )?;
                let checks = r["checks"].as_array().unwrap();
                let first_ok = if changed {
                    consistent
                } else {
                    expected == INPUTS.map(t.oracle)
                };
                assert_eq!(checks[0]["source"], hash(code(body)));
                if !changed {
                    assert_eq!(checks[0]["observed"], json!(expected));
                } else {
                    assert_eq!(
                        checks[0]["observed"],
                        json!([expected[0] != job["observed"]["actual"].as_i64().unwrap()])
                    );
                }
                assert_eq!(checks[0]["passed"], first_ok);
                assert_eq!(checks.len(), if first_ok { 1 } else { 2 });
                assert_eq!(r["outcome"], "public_pass");
                if !first_ok {
                    assert_eq!(checks[1]["source"], hash(code(t.correct)));
                }
            }
        }
    }
    Ok(())
}

#[test]
#[ignore = "isolated Apple guest, serialized only"]
fn vm_repair() -> Result<()> {
    for t in &TASKS[2..] {
        let job = t.job("C", true, false);
        let right = edit("@L2", t.correct);
        for (name, kind, first, count) in [
            ("address", Kind::Complete, edit("@L91", t.correct), 1),
            ("length", Kind::Length, right.clone(), 1),
            ("malformed", Kind::Malformed, right.clone(), 1),
            ("syntax", Kind::Complete, edit("@L3", t.correct), 2),
        ] {
            let r = inject(
                &format!("recovery/{}/{name}", t.name),
                &job,
                kind,
                first,
                right.clone(),
            )?;
            let checks = r["checks"].as_array().unwrap();
            assert_eq!(checks.len(), count);
            assert_eq!(r["calls"].as_array().unwrap().len(), 2);
            if count == 2 {
                assert_eq!(checks[0]["passed"], false);
            }
            assert_eq!(r["outcome"], "public_pass");
            assert_eq!(checks[count - 1]["source"], hash(code(t.correct)));
            assert_eq!(checks[count - 1]["observed"], json!(INPUTS.map(t.oracle)));
        }
        let bad = edit("@L2", WRONG);
        let r = inject(
            &format!("recovery/{}/repeated_wrong", t.name),
            &job,
            Kind::Complete,
            bad.clone(),
            bad,
        )?;
        assert_eq!(r["outcome"], "unchanged");
        assert_eq!(r["checks"].as_array().unwrap().len(), 1);
        assert_eq!(r["checks"][0]["passed"], false);
    }
    Ok(())
}
