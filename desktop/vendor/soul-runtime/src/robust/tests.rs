//! Small domains are compared with an oracle that never interpolates. It uses
//! only the ranks of integer matrices over all subsets of the rows.
extern crate std;
use super::*;
use crate::polynomial;
use std::{vec, vec::Vec};

fn rank(mut rows: Vec<Vec<i64>>) -> usize {
    let width = rows.first().map_or(0, Vec::len);
    let mut rank = 0;
    for column in 0..width {
        let Some(pivot) = (rank..rows.len()).find(|&r| rows[r][column] != 0) else {
            continue;
        };
        rows.swap(rank, pivot);
        let head = rows[rank].clone();
        for row in &mut rows[rank + 1..] {
            let factor = row[column];
            for (value, &h) in row.iter_mut().zip(&head) {
                *value = *value * head[column] - h * factor;
            }
        }
        rank += 1;
    }
    rank
}

/// Agreement sets of all laws determined by the rows, and the size of the
/// largest set that satisfies infinitely many laws.
fn oracle(family: Family, rows: &[Row]) -> (Vec<u32>, usize) {
    let lifted: Vec<Vec<i64>> = rows
        .iter()
        .map(|row| {
            let x = row.inputs.map(|x| x as i64);
            let mut line = match family {
                Family::Polynomial { degree } => {
                    (0..=u32::from(degree)).map(|k| x[0].pow(k)).collect()
                }
                Family::Affine { inputs } => {
                    let mut line = vec![1];
                    line.extend(&x[..inputs as usize]);
                    line
                }
            };
            line.push(row.output as i64);
            line
        })
        .collect();
    let p = family.features();
    let mut full = Vec::new();
    let mut deficient = 0;
    for set in 1u32..1 << rows.len() {
        let chosen = |width: usize| -> Vec<Vec<i64>> {
            (0..rows.len())
                .filter(|i| set >> i & 1 == 1)
                .map(|i| lifted[i][..width].to_vec())
                .collect()
        };
        let features = rank(chosen(p));
        if rank(chosen(p + 1)) != features {
            continue;
        }
        if features == p {
            full.push(set);
        } else {
            deficient = deficient.max(set.count_ones() as usize);
        }
    }
    // A consistent full-rank set is a complete agreement set when maximal.
    let laws = full
        .iter()
        .filter(|&&a| !full.iter().any(|&b| a != b && a & b == a))
        .copied()
        .collect();
    (laws, deficient)
}

fn agreement_set(law: &Law, rows: &[Row]) -> u32 {
    let mut set = (1u32 << rows.len()) - 1;
    for i in law.exceptions(rows) {
        set &= !(1 << i.unwrap());
    }
    set
}

/// Counts of unique, ambiguous, withheld, unsupported, absent, incomplete and
/// unidentifiable outcomes.
#[derive(Debug, Default, Eq, PartialEq)]
struct Tally([usize; 7]);

fn judge(family: Family, rows: &[Row], tally: &mut Tally) {
    let p = family.features();
    let n = rows.len();
    let (laws, deficient) = oracle(family, rows);
    let size = |set: u32| set.count_ones() as usize;
    let most = laws.iter().map(|&a| size(a)).max().unwrap_or(0);
    let distinct_inputs = |set: u32| {
        let mut seen: Vec<_> = (0..n)
            .filter(|i| set >> i & 1 == 1)
            .map(|i| rows[i].inputs)
            .collect();
        seen.sort_unstable();
        seen.dedup();
        seen.len()
    };
    // The best law other than one named law, including undetermined ones.
    let rival = |set: u32| {
        let others = laws.iter().filter(|&&a| a != set).map(|&a| size(a));
        others.chain([deficient]).max().unwrap()
    };
    for budget in 0..n - p {
        let mut scratch = vec![0; n];
        let slot = match infer(family, rows, budget, &mut scratch) {
            Err(refusal) => {
                assert_eq!(refusal, Refusal::Unidentifiable);
                assert!(laws.is_empty());
                6
            }
            Ok(Inference { outcome, evidence }) => {
                assert_eq!(evidence.unresolved, 0);
                assert!(evidence.contradictions <= n - most.max(deficient));
                match outcome {
                    Outcome::Unique(fit) => {
                        let set = agreement_set(&fit.law, rows);
                        assert!(laws.contains(&set));
                        let (numerators, denominator) = fit.law.coefficients().unwrap();
                        let given = Law::given(family, numerators, denominator).unwrap();
                        assert_eq!(given.coefficients(), Ok((numerators, denominator)));
                        assert_eq!(agreement_set(&given, rows), set);
                        assert_eq!((size(set), n - size(set)), (fit.agreement, fit.exceptions));
                        assert!(fit.exceptions <= budget);
                        assert!(rival(set) <= fit.rival_bound && fit.rival_bound < most);
                        assert_eq!(fit.agreement, most);
                        assert!(distinct_inputs(set) > p);
                        assert!(fit.exhaustive || fit.algebraic);
                        0
                    }
                    Outcome::Ambiguous {
                        first,
                        second,
                        agreement,
                        maximal,
                    } => {
                        let sets = [first, second].map(|law| agreement_set(&law, rows));
                        assert_ne!(first.coefficients(), second.coefficients());
                        assert_ne!(sets[0], sets[1]);
                        for set in sets {
                            assert!(laws.contains(&set) && size(set) == agreement);
                        }
                        assert!(agreement + budget >= n);
                        assert!(!maximal || agreement == most);
                        1
                    }
                    Outcome::Withheld {
                        law,
                        agreement,
                        rival_bound,
                    } => {
                        let set = agreement_set(&law, rows);
                        assert!(laws.contains(&set) && size(set) == agreement);
                        assert!(rival(set) <= rival_bound && agreement <= rival_bound);
                        2
                    }
                    Outcome::Unsupported { law, agreement } => {
                        let set = agreement_set(&law, rows);
                        assert!(laws.contains(&set) && size(set) == agreement);
                        assert!(rival(set) < agreement && agreement == most);
                        assert_eq!(distinct_inputs(set), p);
                        3
                    }
                    Outcome::NoLaw => {
                        assert!(most.max(deficient) + budget < n);
                        4
                    }
                    Outcome::Incomplete => 5,
                }
            }
        };
        tally.0[slot] += 1;
        // A shorter scratch slice may weaken a certificate, never falsify it.
        if let Ok(Inference {
            outcome: Outcome::Unique(fit),
            ..
        }) = infer(family, rows, budget, &mut [])
        {
            assert_eq!((slot, fit.agreement), (0, most));
        }
    }
}

/// All assignments of `n` digits below `base`, with the first digit zero.
fn words(n: usize, base: usize) -> impl Iterator<Item = Vec<i128>> {
    (0..base.pow(n as u32 - 1)).map(move |mut code| {
        let mut word = vec![0; n];
        for digit in &mut word[1..] {
            *digit = (code % base) as i128;
            code /= base;
        }
        word
    })
}

fn rows_of(inputs: &[[i128; MAX_INPUTS]], outputs: &[i128]) -> Vec<Row> {
    inputs
        .iter()
        .zip(outputs)
        .map(|(&inputs, &output)| Row { inputs, output })
        .collect()
}

#[test]
fn one_input_outcomes_match_the_rank_oracle_with_repeated_inputs() {
    let run = |degree, n, inputs, outputs| {
        let mut tally = Tally::default();
        for x in words(n, inputs) {
            let x: Vec<_> = x.iter().map(|&x| [x, 0, 0]).collect();
            for y in words(n, outputs) {
                judge(Family::Polynomial { degree }, &rows_of(&x, &y), &mut tally);
            }
        }
        tally
    };
    let counts = [run(0, 4, 2, 3), run(1, 5, 3, 3), run(2, 5, 4, 2)];
    let datasets = [8 * 27, 81 * 81, 256 * 16];
    for ((tally, datasets), budgets) in counts.iter().zip(datasets).zip([3, 3, 2]) {
        assert_eq!(tally.0.iter().sum::<usize>(), datasets * budgets);
        assert!(tally.0[0] > 0 && tally.0[4] > 0);
    }
}

#[test]
fn distinct_inputs_decide_the_whole_unique_decoding_radius() {
    // Shuffled inputs exercise the sorted and monotone bounds differently.
    for order in [[0, 1, 2, 3, 4, 5, 6], [3, 0, 5, 1, 6, 2, 4]] {
        for (degree, n, base) in [(0, 5, 3), (1, 6, 3), (2, 6, 3), (2, 7, 2)] {
            let family = Family::Polynomial { degree };
            let p = family.features();
            let x: Vec<_> = order[..n].iter().map(|&x| [x, 0, 0]).collect();
            for y in words(n, base) {
                let rows = rows_of(&x, &y);
                let (laws, _) = oracle(family, &rows);
                let most = laws.iter().map(|a| a.count_ones()).max().unwrap() as usize;
                judge(family, &rows, &mut Tally::default());
                for budget in 0..=((n - p) / 2).min(n - p - 1) {
                    let outcome = infer(family, &rows, budget, &mut []).unwrap().outcome;
                    if most + budget >= n {
                        assert!(matches!(outcome, Outcome::Unique(fit) if fit.agreement == most));
                    } else {
                        assert_eq!(outcome, Outcome::NoLaw);
                    }
                }
            }
        }
    }
}

#[test]
fn several_input_outcomes_match_the_rank_oracle() {
    // Every choice of six rows on the unit square, first row at the origin.
    let mut tally = Tally::default();
    for cells in words(6, 4) {
        let x: Vec<_> = cells.iter().map(|&c| [c % 2, c / 2, 0]).collect();
        for y in words(6, 2).step_by(3) {
            judge(Family::Affine { inputs: 2 }, &rows_of(&x, &y), &mut tally);
        }
    }
    assert_eq!(tally.0.iter().sum::<usize>(), 1_024 * 11 * 3);
    assert!(tally.0[0] > 0 && tally.0[2] > 0 && tally.0[6] > 0);
    // A deterministic sample of seven rows on a 3x3x3 cube.
    let mut state = 1u64;
    let mut draw = |base: u64| {
        state = state
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1);
        i128::from((state >> 33) % base)
    };
    let mut tally = Tally::default();
    for _ in 0..1_500 {
        let x: Vec<_> = (0..7).map(|_| [draw(3), draw(3), draw(3)]).collect();
        let c = [draw(3), draw(3), draw(3)];
        let y: Vec<_> = x
            .iter()
            .map(|x| (0..3).map(|j| c[j] * x[j]).sum::<i128>() + draw(5) / 4)
            .collect();
        judge(Family::Affine { inputs: 3 }, &rows_of(&x, &y), &mut tally);
    }
    assert!(tally.0[0] > 0);
}

#[test]
fn zero_budget_agrees_with_the_exact_learner() {
    let family = Family::Polynomial { degree: 2 };
    for code in 0..11i128.pow(4) {
        let y = [code % 11, code / 11 % 11, code / 121 % 11, code / 1331];
        let mut learner = polynomial::Learner::default();
        let mut consistent = true;
        for (x, &y) in y.iter().enumerate() {
            consistent &= learner.push(x as i128, y - 5).is_ok();
        }
        let rows: Vec<_> = (0..4).map(|x| Row::single(x as i128, y[x] - 5)).collect();
        let outcome = infer(family, &rows, 0, &mut []).unwrap().outcome;
        match learner.infer() {
            Ok(law) if consistent => {
                let Outcome::Unique(fit) = outcome else {
                    panic!("exact law was not recovered")
                };
                for x in -3..8 {
                    let expected = law.evaluate(x).unwrap();
                    assert_eq!(fit.law.evaluate([x, 0, 0]), Ok(expected));
                }
            }
            _ => assert_eq!(outcome, Outcome::NoLaw),
        }
    }
}

#[test]
fn large_and_sentinel_values_are_named_without_overflow() {
    // Seconds since 1970 against milliseconds, with one sentinel, one unit
    // error and one shifted reading.
    let mut rows: Vec<_> = (0..40)
        .map(|k| {
            let seconds = 1_700_000_000 + 61 * k;
            Row::single(seconds, 1_000 * seconds + 7)
        })
        .collect();
    rows[0].output = i128::MIN;
    rows[17].output /= 1_000;
    rows[31].output += 1;
    for degree in [1, 2] {
        let family = Family::Polynomial { degree };
        let result = infer(family, &rows, 5, &mut []).unwrap();
        let Outcome::Unique(fit) = result.outcome else {
            panic!("law was not certified: {result:?}")
        };
        let named: Result<Vec<_>, _> = fit.law.exceptions(&rows).collect();
        assert_eq!(named, Ok(vec![0, 17, 31]));
        assert_eq!(fit.law.evaluate([0; 3]), Ok((7, 1)));
        assert!(fit.exhaustive && fit.algebraic);
        assert_eq!(fit.rival_bound, usize::from(degree) + 3);
    }
    // Equations of a small law are divided by their common factor, so inputs
    // whose cubes exceed i128 do not prevent an exact answer.
    let mut far: Vec<_> = (0..12i128)
        .map(|k| {
            let x = (k * k + 1) * 300_000_000_000_007;
            Row::single(x, 3 * x * x - 5 * x + 11)
        })
        .collect();
    far[2].output -= 4;
    let family = Family::Polynomial { degree: 2 };
    let result = infer(family, &far, 3, &mut []).unwrap();
    let Outcome::Unique(fit) = result.outcome else {
        panic!("law was not certified: {result:?}")
    };
    assert_eq!(fit.law.coefficients(), Ok(([11, -5, 3, 0], 1)));
    assert_eq!(fit.law.exceptions(&far).next(), Some(Ok(2)));
    // Residues also prove absence when every exact determinant overflows.
    let wide: Vec<_> = (0..12i128)
        .map(|k| Row {
            inputs: [
                k * ((1 << 100) + 1),
                k * k * ((1 << 99) + 3),
                k * k * k * ((1 << 98) + 5),
            ],
            output: (k % 5) << 90 | 1,
        })
        .collect();
    let result = infer(Family::Affine { inputs: 3 }, &wide, 1, &mut []).unwrap();
    assert_eq!(result.outcome, Outcome::NoLaw);
    // A law that holds beyond i128 is neither reported nor declared absent.
    let sums: Vec<_> = wide
        .iter()
        .map(|row| Row {
            output: row.inputs.iter().sum(),
            ..*row
        })
        .collect();
    let result = infer(Family::Affine { inputs: 3 }, &sums, 1, &mut []).unwrap();
    assert_eq!(result.outcome, Outcome::Incomplete);
    assert!(result.evidence.unresolved > 0);
    // Determinants divisible by 2^128 hide independence, which is refused.
    let even: Vec<_> = (0..12i128)
        .map(|k| Row {
            inputs: [k << 90, (k * k) << 90, 0],
            output: k,
        })
        .collect();
    let family = Family::Affine { inputs: 2 };
    assert_eq!(
        infer(family, &even, 1, &mut []),
        Err(Refusal::Unidentifiable)
    );
}

#[test]
fn ties_missing_support_and_unproven_answers_stay_explicit() {
    let line = Family::Polynomial { degree: 1 };
    // Four rows follow y = x and four follow y = -x. They share x = 0.
    let tied: Vec<_> = [(1, 1), (1, -1), (2, 2), (2, -2), (3, 3), (3, -3), (0, 0)]
        .map(|(x, y)| Row::single(x, y))
        .to_vec();
    let mut scratch = [0; 7];
    let Outcome::Ambiguous {
        agreement, maximal, ..
    } = infer(line, &tied, 4, &mut scratch).unwrap().outcome
    else {
        panic!("a tie was hidden")
    };
    assert_eq!((agreement, maximal), (4, true));
    assert_eq!(
        infer(line, &tied, 2, &mut scratch).unwrap().outcome,
        Outcome::NoLaw
    );

    // Two inputs determine a line but leave nothing for it to predict.
    let bare = [(0, 1), (0, 1), (1, 3), (1, 3)].map(|(x, y)| Row::single(x, y));
    assert!(matches!(
        infer(line, &bare, 0, &mut scratch).unwrap().outcome,
        Outcome::Unsupported { agreement: 4, .. }
    ));

    // Six repeats leave two determining groups for the tied slopes 5 and 6.
    let mut split = vec![Row::single(0, 0); 6];
    split.extend([Row::single(1, 5), Row::single(1, 6)]);
    let mut scratch = [0; 8];
    assert!(matches!(
        infer(line, &split, 1, &mut scratch).unwrap().outcome,
        Outcome::Ambiguous { agreement: 7, .. }
    ));

    // One row with another input leaves a single group, and one exception
    // could belong to it. Neither certificate decides, so y = 5x is withheld.
    let thin = [0, 0, 0, 0, 1, 0, 0].map(|x| Row::single(x, 5 * x));
    let mut thin = thin.to_vec();
    thin[6].output = 9;
    assert!(matches!(
        infer(line, &thin, 1, &mut scratch).unwrap().outcome,
        Outcome::Withheld {
            agreement: 6,
            rival_bound: 6,
            ..
        }
    ));
}

#[test]
fn small_contradictions_prove_absence_where_determining_groups_are_rare() {
    // The second input is zero except on three rows, so at most three disjoint
    // determining groups exist. The other rows still contradict each other.
    let family = Family::Affine { inputs: 2 };
    let mut rows = [Row::default(); 80];
    for (i, row) in rows.iter_mut().enumerate() {
        let x = i as i128;
        row.inputs = [x % 40, i128::from(i % 29 == 7), 0];
        row.output = x * x * x % 101;
    }
    let result = infer(family, &rows, 10, &mut []).unwrap();
    assert_eq!(result.outcome, Outcome::NoLaw);
    assert_eq!(result.evidence.contradictions, 11);
    // The same rows with a law are not refused.
    for row in &mut rows {
        row.output = 3 * row.inputs[0] - 5 * row.inputs[1] + 1;
    }
    let Outcome::Unique(fit) = infer(family, &rows, 2, &mut []).unwrap().outcome else {
        panic!("a law supported by three rows off the hyperplane");
    };
    assert_eq!(fit.law.coefficients(), Ok(([1, 3, -5, 0], 1)));
    assert_eq!(fit.rival_bound, 77);
}

#[test]
fn supplied_laws_receive_the_same_certificate() {
    // total = a + b, stated in advance, with one wrong total.
    let family = Family::Affine { inputs: 2 };
    let mut rows: Vec<_> = (0..9i128)
        .map(|k| Row {
            inputs: [k * k, 7 * k % 5, -1],
            output: k * k + 7 * k % 5,
        })
        .collect();
    rows[4].output += 10;
    let law = Law::given(family, [0, 3, 3, 0], 3).unwrap();
    assert_eq!(law.coefficients(), Ok(([0, 1, 1, 0], 1)));
    let certificate = certify(&law, &rows, &mut []).unwrap();
    assert_eq!((certificate.agreement, certificate.exceptions), (8, 1));
    assert!(certificate.unique() && certificate.supported);
    assert_eq!(law.exceptions(&rows).next(), Some(Ok(4)));
    // An acquired law is the same function in another frame.
    let Outcome::Unique(fit) = infer(family, &rows, 2, &mut []).unwrap().outcome else {
        panic!("sum was not certified")
    };
    assert_eq!(fit.law.coefficients(), law.coefficients());
    for row in &rows {
        assert_eq!(fit.law.evaluate(row.inputs), law.evaluate(row.inputs));
    }
    // A constant column does not separate laws, so nothing is certified.
    let flat = Family::Affine { inputs: 3 };
    assert_eq!(infer(flat, &rows, 2, &mut []), Err(Refusal::Unidentifiable));
    let law = Law::given(flat, [0, 1, 1, 0], 1).unwrap();
    assert!(!certify(&law, &rows, &mut []).unwrap().unique());
}

#[test]
fn bounds_are_refused_before_any_search() {
    let rows = [Row::single(0, 0); 4];
    let line = Family::Polynomial { degree: 1 };
    for family in [
        Family::Polynomial { degree: 3 },
        Family::Affine { inputs: 0 },
        Family::Affine { inputs: 4 },
    ] {
        assert_eq!(infer(family, &rows, 0, &mut []), Err(Refusal::Invalid));
        assert_eq!(interpolate(family, &rows, &[0]), Err(Refusal::Invalid));
        assert_eq!(Law::given(family, [0; 4], 1), Err(Refusal::Invalid));
    }
    assert_eq!(infer(line, &rows, 2, &mut []), Err(Refusal::Invalid));
    assert_eq!(
        infer(line, &rows[..2], 0, &mut []),
        Err(Refusal::Insufficient)
    );
    assert_eq!(infer(line, &rows, 1, &mut []), Err(Refusal::Unidentifiable));
    assert_eq!(Law::given(line, [0, 0, 1, 0], 1), Err(Refusal::Invalid));
    assert_eq!(Law::given(line, [0; 4], 0), Err(Refusal::Invalid));
    assert_eq!(interpolate(line, &rows, &[0, 4]), Err(Refusal::Invalid));
    assert_eq!(interpolate(line, &rows, &[0, 1]), Ok(None));
    let law = Law::given(line, [1, i128::MAX, 0, 0], 2).unwrap();
    assert_eq!(law.evaluate([2, 0, 0]), Err(Refusal::Overflow));
    assert_eq!(law.matches(&Row::single(1, 0)), Ok(false));
    assert!(core::mem::size_of::<Law>() <= 160);
}
