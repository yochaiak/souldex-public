//! A question may be chosen using previously observed answers. Its own
//! answer must be unknown. Keep the existing single probe first so older
//! receipt digests can still be checked without exposing new suggestions.
use super::{combine, dot, lattice, witnesses, Vector};
use std::collections::BTreeSet;

pub(super) struct Design {
    pub rank: usize,
    pub points: Vec<Vec<i64>>,
    pub validation: usize,
}

// Streaming fraction-free elimination. Each saved pivot is a minor of the
// original matrix. Choosing the first nonzero column is a column permutation.
// Division is exact or the whole design is declined.
#[derive(Default)]
struct Span(Vec<(usize, Vector)>);
impl Span {
    fn insert(&mut self, mut row: Vector) -> Option<bool> {
        let mut last = 1;
        for (col, p) in &self.0 {
            let a = row[*col];
            let b = p[*col];
            for (x, y) in row.iter_mut().zip(p) {
                let v = x.checked_mul(b)?.checked_sub(a.checked_mul(*y)?)?;
                if v.checked_rem(last)? != 0 {
                    return None;
                }
                *x = v.checked_div(last)?;
            }
            last = b;
        }
        let Some(i) = row.iter().position(|&x| x != 0) else {
            return Some(false);
        };
        self.0.push((i, row));
        Some(true)
    }
    fn rank(&self) -> usize {
        self.0.len()
    }
}

fn bounded_differences(rows: &[(Vector, i128)], k: usize) -> Option<(usize, Vec<Vector>)> {
    let (origin, basis) = lattice(rows, k)?;
    let rank = k - basis.len();
    let mut directions = basis.clone();
    if basis.len() > 1 {
        for slope in [-1, 1, -2, 2, -3, 3, -4, 4] {
            directions.push(
                basis
                    .iter()
                    .rev()
                    .try_fold(vec![0; k], |v, b| combine(&v, slope, b, 1))?,
            );
        }
    }
    let mut differences = Vec::new();
    for d in directions {
        let Some((a, b)) = witnesses(&origin, &d) else {
            continue;
        };
        for (x, y) in rows {
            if dot(x, &a)? != *y || dot(x, &b)? != *y {
                return None;
            }
        }
        differences.push(combine(&a, 1, &b, -1)?);
    }
    Some((rank, differences))
}

fn inputs(rows: &[(Vector, i128)], k: usize, n: usize) -> Option<Vec<Vector>> {
    // Prioritize the closest point to zero in the observed box, then
    // one-step neighbors. Zero and unit vectors cover the fixed axes.
    let mut near = vec![1; k];
    let mut steps = vec![0; n];
    for i in 0..n {
        let min = rows.iter().map(|(x, _)| x[i]).min()?;
        let max = rows.iter().map(|(x, _)| x[i]).max()?;
        near[i] = 0i128.clamp(min, max);
        if min < max {
            steps[i] = if near[i] < max { 1 } else { -1 }
        }
    }
    let mut zero = vec![1; k];
    zero[..n].fill(0);
    let mut points = vec![];
    for (base, step) in [(near, steps), (zero, vec![1; n])] {
        points.push(base.clone());
        for i in 0..n {
            let mut point = base.clone();
            point[i] = point[i].checked_add(step[i])?;
            points.push(point);
        }
    }
    Some(points)
}

fn fit_is_unique(rows: &[(Vector, i128)], k: usize) -> Option<()> {
    let system = rows
        .iter()
        .map(|(x, y)| {
            x.iter()
                .chain([y])
                .map(|&v| i64::try_from(v).ok())
                .collect::<Option<Vec<_>>>()
        })
        .collect::<Option<Vec<_>>>()?;
    let weights = super::super::solve(&system, k)?;
    (!weights.contains(&0)).then_some(())
}

pub(super) fn plan(
    rows: &[(Vector, i128)],
    primary: &BTreeSet<Vector>,
    k: usize,
    n: usize,
) -> Option<Design> {
    let wanted = (k + 1).max(3);
    let mut span = Span::default();
    for x in primary {
        span.insert(x.clone())?;
        if span.rank() == k {
            break;
        }
    }
    let mut selected = vec![];
    let rank = if span.rank() == k {
        // Already enough equations to identify a single bounded rule.
        // Require separate observations if its consistency is untested.
        if primary.len() >= wanted {
            return None;
        }
        fit_is_unique(rows, k)?;
        k
    } else {
        let (rank, differences) = bounded_differences(rows, k)?;
        let mut projections = Span::default();
        for x in inputs(rows, k, n)? {
            // Project onto differences of feasible integer witnesses. A
            // new pivot proves independence even restricted to those
            // witnesses. Every previously observed row projects to zero.
            let responses = differences
                .iter()
                .map(|v| dot(&x, v))
                .collect::<Option<Vec<_>>>()?;
            if projections.insert(responses)? {
                if !span.insert(x.clone())? {
                    return None;
                }
                selected.push(x);
                if selected.len() == k - rank {
                    break;
                }
            }
        }
        if selected.is_empty() {
            return None;
        }
        rank
    };
    let missing = k - rank;
    // A narrow coefficient box may leave fewer provable directions than
    // the algebraic nullity. Retain only the original single question then.
    if selected.len() != missing {
        selected.truncate(1);
    } else {
        // A guard may constrain a direction without contributing a single
        // primary assertion. Never count it toward the primary fit gate.
        let mut used: BTreeSet<_> = rows.iter().map(|(x, _)| x.clone()).collect();
        used.extend(selected.iter().cloned());
        // A small interior grid avoids zero-only checks. Prefer examples
        // exercising several terms. For n<=3 this is at most 64 candidates.
        for value in 0..4usize.pow(n as u32) {
            if primary.len() + selected.len() >= wanted && span.rank() == k {
                break;
            }
            let mut check = vec![1; k];
            for (i, v) in check[..n].iter_mut().enumerate() {
                *v = 1 + ((value >> (2 * i)) & 3) as i128;
            }
            if !used.insert(check.clone()) {
                continue;
            }
            if span.rank() < k && !span.insert(check.clone())? {
                continue;
            }
            selected.push(check);
        }
        if span.rank() < k || primary.len() + selected.len() < wanted {
            selected.truncate(missing.min(1));
        }
    }
    if selected.is_empty() {
        return None;
    }
    let validation = selected.len().saturating_sub(missing);
    let points = selected
        .into_iter()
        .map(|x| {
            x[..n]
                .iter()
                .map(|&v| i64::try_from(v).ok())
                .collect::<Option<_>>()
        })
        .collect::<Option<_>>()?;
    Some(Design {
        rank,
        points,
        validation,
    })
}
