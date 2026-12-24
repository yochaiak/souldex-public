//! Exact rules among the number columns of one table.
//!
//! The caller supplies integers read from the source, so nothing is rounded.
//! A rule gives one column as a fixed combination of others. It is reported
//! when about seven of eight rows follow it, together with every row that does
//! not. The vendored Engine examines all combinations of up to four columns.
//! Longer sums and products are proposed by the faster searches below. Every
//! proposal is then checked on every row, and is called the only rule of its
//! form when that is proven, never because nothing else was found.
use soul_runtime::robust::{self, Family, Law, Outcome, Refusal, Row};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    sync::atomic::{AtomicBool, AtomicUsize, Ordering},
    time::{Duration, Instant},
};

/// An empty cell, and a cell that is not a value of its column's kind.
pub(super) const GAP: i64 = i64::MIN;
pub(super) const ODD: i64 = i64::MIN + 1;
/// Rows used to look for rules. Each rule is then checked on all rows.
const SAMPLE: usize = 10_000;
/// Rows times combinations examined for one size, which bounds the time.
const WORK: usize = 150_000_000;
/// Fewer rows than this are never used, unless the table has fewer.
const FEWEST: usize = 2_000;
/// Columns whose combinations of four are all examined.
const FOUR: usize = 32;

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub(super) enum Role {
    #[default]
    Number,
    /// A number that names a year, a month and so on.
    Calendar,
    /// A date or a time stamp. Only differences have a meaning.
    Moment,
    /// A time of day or a duration such as 8:30.
    Clock,
}

#[derive(Clone, Debug, Default)]
pub(super) struct Column {
    pub name: String,
    /// Decimals. A value v stands for v / 10^scale.
    pub scale: u32,
    pub role: Role,
    pub values: Vec<i64>,
}

/// Rows that may disagree with a rule: one in eight, to the nearest row.
pub(super) fn tolerated(rows: usize) -> usize {
    (rows + 4) / 8
}

/// One column, or the product of two.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub(super) struct Factor(pub usize, pub Option<usize>);

impl Factor {
    pub(super) fn columns(self) -> impl Iterator<Item = usize> {
        std::iter::once(self.0).chain(self.1)
    }
}

/// sum(weight * factor) + constant / 10^scale = 0. The integers share no
/// factor and the first weight is positive, so equal relations are equal.
#[derive(Clone, Debug, Eq, Hash, PartialEq)]
pub(super) struct Relation {
    pub terms: Vec<(Factor, i128)>,
    pub constant: i128,
    pub scale: u32,
}

fn gcd(mut a: u128, mut b: u128) -> u128 {
    while b != 0 {
        (a, b) = (b, a % b);
    }
    a
}

impl Relation {
    fn new(mut terms: Vec<(Factor, i128)>, mut constant: i128, mut scale: u32) -> Option<Self> {
        terms.retain(|t| t.1 != 0);
        terms.sort_unstable();
        while scale > 0 && constant % 10 == 0 {
            constant /= 10;
            scale -= 1;
        }
        let mut divisor = terms.iter().fold(constant.unsigned_abs(), |g, t| gcd(g, t.1.unsigned_abs()));
        divisor = divisor.max(1);
        let sign = if terms.first()?.1 < 0 { -1 } else { 1 };
        let divisor = sign * i128::try_from(divisor).ok()?;
        for term in &mut terms {
            term.1 /= divisor;
        }
        // Weights beyond this are fitted to noise. The bound also keeps
        // every later product inside i128.
        (terms.iter().all(|t| t.1.unsigned_abs() <= 1_000_000)).then(|| Self {
            terms,
            constant: constant / divisor,
            scale,
        })
    }

    fn columns(&self) -> impl Iterator<Item = usize> + '_ {
        self.terms.iter().flat_map(|t| t.0.columns())
    }
    fn unit(&self) -> bool {
        self.terms.iter().all(|t| t.1.abs() == 1)
    }
    fn product(&self) -> bool {
        self.terms.iter().any(|t| t.0 .1.is_some())
    }
}

/// The factors of a relation at one common scale.
struct Frame<'a> {
    parts: Vec<(&'a [i64], Option<&'a [i64]>, i128)>,
    scale: u32,
}

#[derive(Clone, Copy, Eq, PartialEq)]
enum Cell {
    Value(i128),
    Gap,
    Odd,
}

impl<'a> Frame<'a> {
    fn new(columns: &'a [Column], factors: impl Iterator<Item = Factor> + Clone) -> Self {
        let decimals = |f: Factor| f.columns().map(|c| columns[c].scale).sum::<u32>();
        let scale = factors.clone().map(decimals).max().unwrap_or(0);
        Self {
            parts: factors
                .map(|f| {
                    let second = f.1.map(|c| columns[c].values.as_slice());
                    (columns[f.0].values.as_slice(), second, 10_i128.pow(scale - decimals(f)))
                })
                .collect(),
            scale,
        }
    }

    fn cell(&self, part: usize, row: usize) -> Cell {
        let (first, second, factor) = self.parts[part];
        let other = second.map_or(1, |s| s[row]);
        match (first[row], other) {
            (ODD, _) | (_, ODD) => Cell::Odd,
            (GAP, _) | (_, GAP) => Cell::Gap,
            // Values are at most 10^18 and scales at most 24.
            (a, b) => (a as i128 * b as i128).checked_mul(factor).map_or(Cell::Odd, Cell::Value),
        }
    }
}

// Search --------------------------------------------------------------------

/// Work stops at a user's request or after a fixed time, whichever is first.
pub(super) struct Limits<'a> {
    pub threads: usize,
    pub deadline: Instant,
    pub cancelled: &'a AtomicBool,
    pub progress: &'a (dyn Fn(usize, usize) + Sync),
}

impl Limits<'_> {
    fn stop(&self) -> bool {
        self.cancelled.load(Ordering::Relaxed) || Instant::now() > self.deadline
    }
}

#[derive(Clone, Debug)]
struct Found {
    relation: Relation,
    checked: usize,
    disagree: usize,
    /// Proposed as a sum of neighbouring columns.
    neighbours: bool,
    /// Known only to recognise rules that follow from others.
    hidden: bool,
    /// The rule that this one restates, and the exact multiple that lets it.
    restates: Option<(Relation, Relation)>,
}

impl Found {
    fn new(relation: Relation, checked: usize, disagree: usize) -> Self {
        Self { relation, checked, disagree, neighbours: false, hidden: false, restates: None }
    }
}

/// What the search covered, for an honest statement about finding nothing.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub(super) struct Coverage {
    pub combinations: usize,
    pub examined: usize,
    /// Combinations proven to follow no rule in enough of the rows searched.
    pub excluded: usize,
    /// Combinations with too few complete rows to decide anything.
    pub sparse: usize,
    /// All combinations up to this size were examined.
    pub largest: usize,
    /// Columns with one value in nearly all rows. They are examined in pairs
    /// and as part of sums, where a rare value can matter.
    pub steady: usize,
    /// The largest combinations were examined on this many rows.
    pub fewest: usize,
}

#[derive(Default)]
struct Buffers {
    rows: Vec<Row>,
    scratch: Vec<u32>,
}

enum Verdict {
    Rule(Vec<Found>),
    Excluded,
    Open,
    Sparse,
}

/// Apply one function to every index on several threads, in index order.
fn parallel<T: Send>(count: usize, limits: &Limits, work: impl Fn(usize, &mut Buffers) -> T + Sync) -> Vec<(usize, T)> {
    let (next, done) = (AtomicUsize::new(0), AtomicUsize::new(0));
    let threads = limits.threads.clamp(1, 8).min(count.max(1));
    let mut results = std::thread::scope(|scope| {
        let handles: Vec<_> = (0..threads)
            .map(|_| {
                scope.spawn(|| {
                    let (mut buffers, mut out) = (Buffers::default(), Vec::new());
                    loop {
                        let i = next.fetch_add(1, Ordering::Relaxed);
                        if i >= count || limits.stop() {
                            return out;
                        }
                        out.push((i, work(i, &mut buffers)));
                        done.fetch_add(1, Ordering::Relaxed);
                    }
                })
            })
            .collect();
        while handles.iter().any(|h| !h.is_finished()) {
            (limits.progress)(done.load(Ordering::Relaxed), count);
            std::thread::sleep(Duration::from_millis(20));
        }
        handles.into_iter().flat_map(|h| h.join().unwrap_or_default()).collect::<Vec<_>>()
    });
    results.sort_by_key(|r| r.0);
    results
}

/// The rows of a sample where every chosen factor has a value. `blank` also
/// admits empty cells as zero, where at least two cells are present.
fn gather(columns: &[Column], factors: &[Factor], blank: bool, rows: &mut Vec<Row>) -> u32 {
    let frame = Frame::new(columns, factors.iter().copied());
    rows.clear();
    let count = columns.first().map_or(0, |c| c.values.len());
    let last = factors.len() - 1;
    'rows: for r in 0..count {
        let (mut row, mut present) = (Row::default(), 0);
        for part in 0..factors.len() {
            let value = match frame.cell(part, r) {
                Cell::Value(v) => {
                    present += 1;
                    v
                }
                Cell::Gap if blank => 0,
                _ => continue 'rows,
            };
            if part == last {
                row.output = value;
            } else {
                row.inputs[part] = value;
            }
        }
        if present >= 2.min(factors.len()) {
            rows.push(row);
        }
    }
    frame.scale
}

fn relation(law: &Law, factors: &[Factor], scale: u32) -> Option<Relation> {
    let (numerators, denominator) = law.coefficients().ok()?;
    let (inputs, output) = factors.split_at(factors.len() - 1);
    let mut terms: Vec<_> = inputs.iter().zip(&numerators[1..]).map(|(&f, &n)| (f, n)).collect();
    // A zero weight belongs to a smaller combination, which is examined too.
    if terms.iter().any(|t| t.1 == 0) {
        return None;
    }
    terms.push((output[0], -denominator));
    Relation::new(terms, numerators[0], scale)
}

/// The Engine's answer for the last factor as a combination of the others.
fn examine(columns: &[Column], factors: &[Factor], buffers: &mut Buffers) -> Verdict {
    let inputs = factors.len() - 1;
    let least = inputs + 3;
    let mut verdict = Verdict::Sparse;
    for blank in [false, true] {
        let scale = gather(columns, factors, blank, &mut buffers.rows);
        let rows = &buffers.rows;
        let total = columns[factors[0].0].values.len();
        // Complete rows decide. Empty cells count as zero only when hardly
        // any row is complete.
        if rows.len() < least || !blank && 20 * rows.len() < total {
            continue;
        }
        buffers.scratch.resize(rows.len(), 0);
        let budget = tolerated(rows.len()).min(rows.len() - inputs - 2);
        let family = Family::Affine { inputs: inputs as u8 };
        let laws: Vec<(Law, usize)> = match robust::infer(family, rows, budget, &mut buffers.scratch) {
            Ok(found) => match found.outcome {
                Outcome::Unique(fit) => vec![(fit.law, fit.agreement)],
                Outcome::Ambiguous { first, second, agreement, .. } => vec![(first, agreement), (second, agreement)],
                Outcome::Withheld { law, agreement, .. } | Outcome::Unsupported { law, agreement } => vec![(law, agreement)],
                Outcome::NoLaw => return Verdict::Excluded,
                Outcome::Incomplete => return Verdict::Open,
            },
            // Dependent inputs already follow a rule among themselves.
            Err(Refusal::Unidentifiable) => return Verdict::Excluded,
            Err(_) => return Verdict::Open,
        };
        let checked = rows.len();
        verdict = Verdict::Rule(
            laws.iter()
                .filter_map(|(law, agreement)| {
                    Some(Found::new(relation(law, factors, scale)?, checked, checked - agreement))
                })
                .collect(),
        );
        break;
    }
    verdict
}

/// Count agreement of one relation on a sample, with empty cells as zero when
/// they are allowed. None if fewer than `least` rows can be checked.
fn tally(columns: &[Column], relation: &Relation, blank: bool, least: usize) -> Option<Found> {
    let frame = Frame::new(columns, relation.terms.iter().map(|t| t.0));
    let constant = relation.constant.checked_mul(10_i128.checked_pow(frame.scale.checked_sub(relation.scale)?)?)?;
    let (mut checked, mut disagree) = (0, 0);
    'rows: for r in 0..columns.first()?.values.len() {
        let (mut total, mut present) = (constant, 0);
        for (part, term) in relation.terms.iter().enumerate() {
            match frame.cell(part, r) {
                Cell::Value(v) => {
                    present += 1;
                    total = total.checked_add(v.checked_mul(term.1)?)?;
                }
                Cell::Gap if blank => {}
                _ => continue 'rows,
            }
        }
        if present < 2.min(relation.terms.len()) {
            continue;
        }
        checked += 1;
        disagree += usize::from(total != 0);
    }
    (checked >= least && disagree <= tolerated(checked)).then(|| Found::new(relation.clone(), checked, disagree))
}

// Arithmetic modulo a prime. A dependence modulo the prime only orders and
// removes proposals. An independence modulo the prime is one over the
// integers, which is the only fact a proof below relies on.
const PRIME: u64 = (1 << 61) - 1;

fn times(a: u64, b: u64) -> u64 {
    let wide = a as u128 * b as u128;
    let sum = (wide as u64 & PRIME) + (wide >> 61) as u64;
    if sum >= PRIME {
        sum - PRIME
    } else {
        sum
    }
}
fn minus(a: u64, b: u64) -> u64 {
    if a >= b {
        a - b
    } else {
        a + PRIME - b
    }
}
fn plus(a: u64, b: u64) -> u64 {
    minus(a, PRIME - b)
}
fn residue(v: i128) -> u64 {
    v.rem_euclid(PRIME as i128) as u64
}
fn inverse(v: u64) -> u64 {
    let (mut base, mut power, mut out) = (v, PRIME - 2, 1);
    while power > 0 {
        if power & 1 == 1 {
            out = times(out, base);
        }
        base = times(base, base);
        power >>= 1;
    }
    out
}

/// Independent vectors, each with a pivot that is one.
#[derive(Default)]
struct Span(Vec<(usize, Vec<u64>)>);

impl Span {
    /// Add a vector unless it is a combination of those already present.
    fn insert(&mut self, mut vector: Vec<u64>) -> bool {
        for (pivot, row) in &self.0 {
            let factor = vector[*pivot];
            if factor != 0 {
                for (v, r) in vector.iter_mut().zip(row) {
                    *v = minus(*v, times(factor, *r));
                }
            }
        }
        let Some(pivot) = vector.iter().position(|v| *v != 0) else {
            return false;
        };
        let factor = inverse(vector[pivot]);
        for v in &mut vector {
            *v = times(*v, factor);
        }
        self.0.push((pivot, vector));
        true
    }

    /// The combination that is zero on `size` - 1 independent vectors.
    fn normal(&self, size: usize) -> Vec<u64> {
        let free = (0..size).find(|c| self.0.iter().all(|r| r.0 != *c)).unwrap_or(0);
        let mut out = vec![0; size];
        out[free] = 1;
        // A row has zeros at the pivots of earlier rows, so solve backwards.
        for (pivot, row) in self.0.iter().rev() {
            let known = row.iter().zip(&out).fold(0, |sum, (a, b)| plus(sum, times(*a, *b)));
            out[*pivot] = minus(0, known);
        }
        out
    }
}

/// Small deterministic generator. The same table always gives one answer.
struct Dice(u64);
impl Dice {
    fn below(&mut self, n: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 % n.max(1) as u64) as usize
    }
}

/// Propose long sums. All relations that a few rows satisfy are solved for at
/// once. If those rows happen to follow a rule, the rule is among them.
fn sums(columns: &[Column], usable: &[usize], steady: &HashSet<usize>, limits: &Limits) -> Vec<Relation> {
    let k = usable.len();
    let rows = columns.first().map_or(0, |c| c.values.len());
    if k < 4 || rows < k + 3 {
        return Vec::new();
    }
    let frame = Frame::new(columns, usable.iter().map(|&c| Factor(c, None)));
    let values = |r: usize| -> Option<Vec<u64>> {
        let mut out = Vec::with_capacity(k + 1);
        out.push(1);
        for part in 0..k {
            out.push(match frame.cell(part, r) {
                Cell::Value(v) => residue(v),
                Cell::Gap => 0,
                Cell::Odd => return None,
            });
        }
        Some(out)
    };
    let gaps = |r: usize| usable.iter().filter(|&&c| columns[c].values[r] <= ODD).count();
    let mut pool: Vec<usize> = (0..rows).filter(|&r| gaps(r) == 0).collect();
    if pool.len() < 3 * (k + 1) {
        pool = (0..rows).filter(|&r| 2 * gaps(r) < k).collect();
    }
    let rare = usable.iter().filter(|c| steady.contains(c)).count();
    let need = (k + 1 + (k / 4).max(3) + 2 * rare).min(pool.len());
    if pool.len() < k + 3 {
        return Vec::new();
    }
    // Rows with an uncommon value make a rarely used column take part.
    let uncommon: Vec<Vec<usize>> = usable
        .iter()
        .map(|&c| {
            let usual = usual(&columns[c].values).0;
            pool.iter().copied().filter(|&r| columns[c].values[r] != usual).collect()
        })
        .collect();
    let mut dice = Dice(0x9e37_79b9_7f4a_7c15);
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    let mut order: Vec<usize> = (0..=k).collect();
    for trial in 0..600 {
        if limits.stop() {
            break;
        }
        let mut chosen = Vec::with_capacity(need + k);
        if trial % 4 != 3 {
            for (rows, c) in uncommon.iter().zip(usable) {
                for _ in 0..if steady.contains(c) { 3 } else { 1 } {
                    if chosen.len() < need && !rows.is_empty() {
                        chosen.push(rows[dice.below(rows.len())]);
                    }
                }
            }
        }
        while chosen.len() < need {
            chosen.push(pool[dice.below(pool.len())]);
        }
        chosen.sort_unstable();
        chosen.dedup();
        // The order decides which columns are written in terms of others.
        match trial % 3 {
            0 => order.sort_unstable(),
            1 => {
                order.sort_unstable();
                order[1..].reverse();
            }
            _ => {
                for i in (2..=k).rev() {
                    order.swap(i, 1 + dice.below(i));
                }
            }
        }
        let mut matrix: Vec<Vec<u64>> = chosen.iter().filter_map(|&r| values(r)).collect();
        let (mut pivots, mut free, mut at) = (Vec::new(), Vec::new(), 0);
        for &c in &order {
            let Some(row) = (at..matrix.len()).find(|&r| matrix[r][c] != 0) else {
                free.push(c);
                continue;
            };
            matrix.swap(at, row);
            let factor = inverse(matrix[at][c]);
            for v in &mut matrix[at] {
                *v = times(*v, factor);
            }
            let pivot = matrix[at].clone();
            for (r, row) in matrix.iter_mut().enumerate() {
                let factor = row[c];
                if r != at && factor != 0 {
                    for (v, p) in row.iter_mut().zip(&pivot) {
                        *v = minus(*v, times(factor, *p));
                    }
                }
            }
            pivots.push(c);
            at += 1;
        }
        // Too few independent rows determine nothing.
        if free.len() > k / 2 {
            continue;
        }
        for &f in &free {
            // Only plain sums: weights of one or minus one, no constant.
            let mut terms = vec![(Factor(usable[f - 1], None), 1)];
            let plain = pivots.iter().enumerate().all(|(r, &c)| match matrix[r][f] {
                0 => true,
                _ if c == 0 => false,
                v if v == 1 || v == PRIME - 1 => {
                    terms.push((Factor(usable[c - 1], None), if v == 1 { -1 } else { 1 }));
                    true
                }
                _ => false,
            });
            // Shorter sums were examined, unless a column hardly varies.
            if plain && (terms.len() >= 4 || terms.len() == 3 && terms.iter().any(|t| steady.contains(&t.0 .0))) {
                if let Some(relation) = Relation::new(terms, 0, 0) {
                    if seen.insert(relation.clone()) {
                        out.push(relation);
                    }
                }
            }
        }
    }
    out
}

/// The most frequent value and its count, over cells that have one.
fn usual(values: &[i64]) -> (i64, usize) {
    let mut sorted: Vec<i64> = values.iter().copied().filter(|v| *v > ODD).collect();
    sorted.sort_unstable();
    let mut best = (0, 0);
    for run in sorted.chunk_by(|a, b| a == b) {
        if run.len() > best.1 {
            best = (run[0], run.len());
        }
    }
    best
}

/// Best run of neighbouring columns that adds up to each column. This needs
/// only a few rows, but it compares sums of neighbours and nothing else.
fn runs(columns: &[Column], list: &[usize], limits: &Limits) -> Vec<Relation> {
    let rows = columns.first().map_or(0, |c| c.values.len());
    let k = list.len();
    if k < 3 {
        return Vec::new();
    }
    let frame = Frame::new(columns, list.iter().map(|&c| Factor(c, None)));
    // A row takes part when its cells are readable. Empty cells add nothing.
    let mut prefix: Vec<Vec<i128>> = Vec::new();
    'rows: for r in 0..rows {
        let mut sums = vec![0_i128; k + 1];
        for part in 0..k {
            sums[part + 1] = sums[part]
                + match frame.cell(part, r) {
                    Cell::Value(v) => v,
                    Cell::Gap => 0,
                    Cell::Odd => continue 'rows,
                };
        }
        prefix.push(sums);
    }
    let few: Vec<usize> = (0..prefix.len()).step_by((prefix.len() / 48).max(1)).collect();
    let mut out = Vec::new();
    for t in 0..k {
        let present: Vec<bool> = few.iter().map(|&r| prefix[r][t + 1] != prefix[r][t]).collect();
        let informative = present.iter().filter(|p| **p).count();
        if limits.stop() || informative < 3 {
            continue;
        }
        let mut scored: Vec<(usize, usize, usize)> = Vec::new();
        for i in 0..k {
            for j in i + 2..=k {
                if (i..j).contains(&t) {
                    continue;
                }
                let equal = |r: &Vec<i128>| r[j] - r[i] == r[t + 1] - r[t];
                let quick = few.iter().zip(&present).filter(|(&r, &p)| p && equal(&prefix[r])).count();
                if 4 * quick < 3 * informative {
                    continue;
                }
                let full = prefix.iter().filter(|r| r[t + 1] != r[t] && equal(r)).count();
                scored.push((full, i, j));
            }
        }
        // Prefer the shorter of two runs that agree equally often.
        scored.sort_by_key(|&(full, i, j)| (std::cmp::Reverse(full), j - i));
        if let Some(&(_, i, j)) = scored.first() {
            let mut terms: Vec<_> = (i..j).map(|c| (Factor(list[c], None), 1)).collect();
            terms.push((Factor(list[t], None), -1));
            out.extend(Relation::new(terms, 0, 0));
        }
    }
    out
}

/// The most rows that another sum of neighbouring columns fits, counted on
/// every row that the rule was checked on. Empty and unreadable cells add
/// nothing and values are compared modulo 2^64. Both can only raise the count.
fn best_neighbours(columns: &[Column], lists: &[Vec<usize>], form: &Form, rows: &[u32]) -> Option<usize> {
    let plain = form.constant == 0 && form.terms.iter().all(|t| t.0 .1.is_none() && t.1 == form.denominator);
    let own: HashSet<usize> = form.terms.iter().map(|t| t.0 .0).collect();
    let mut most = 0;
    for list in lists {
        let scale = list.iter().chain([&form.target]).map(|&c| columns[c].scale).max()?;
        let unit = |c: usize| 10_u64.wrapping_pow(scale - columns[c].scale);
        let units: Vec<u64> = list.iter().map(|&c| unit(c)).collect();
        let runs: Vec<(usize, usize)> = (0..list.len())
            .flat_map(|i| (i + 2..=list.len()).map(move |j| (i, j)))
            .filter(|&(i, j)| !list[i..j].contains(&form.target))
            .filter(|&(i, j)| j - i != own.len() || !list[i..j].iter().all(|c| own.contains(c)))
            .collect();
        let mut fits = vec![0_usize; runs.len()];
        let mut sums = vec![0_u64; list.len() + 1];
        for &r in rows {
            for (i, &c) in list.iter().enumerate() {
                let value = columns[c].values[r as usize];
                let value = if value > ODD { (value as u64).wrapping_mul(units[i]) } else { 0 };
                sums[i + 1] = sums[i].wrapping_add(value);
            }
            let goal = (columns[form.target].values[r as usize] as u64).wrapping_mul(unit(form.target));
            for (n, &(i, j)) in fits.iter_mut().zip(&runs) {
                *n += usize::from(sums[j].wrapping_sub(sums[i]) == goal);
            }
        }
        most = most.max(fits.into_iter().max().unwrap_or(0));
    }
    plain.then_some(most)
}

/// Plain sums hidden by another rule. If VAT = 0.17 * Net, then the search
/// sees Total = 1.17 * Net, although it is meant as Total = Net + VAT.
fn plainer(found: &[Found]) -> Vec<(Relation, (Relation, Relation))> {
    let mut out = Vec::new();
    let multiples = |f: &&Found| f.relation.terms.len() == 2 && f.relation.constant == 0 && f.disagree == 0;
    for base in found.iter().filter(multiples) {
        let [(a, p), (b, q)] = base.relation.terms[..] else { continue };
        for other in found.iter().filter(|f| f.relation.constant == 0 && !f.relation.unit()) {
            let mut terms = other.relation.terms.clone();
            for (shared, w, added, v) in [(a, p, b, q), (b, q, a, p)] {
                let Some(i) = terms.iter().position(|t| t.0 == shared) else { continue };
                let Some(size) = terms.iter().enumerate().find(|t| t.0 != i).map(|t| t.1 .1.abs()) else { continue };
                if terms.iter().any(|t| t.0 == added) || terms.iter().enumerate().any(|t| t.0 != i && t.1 .1.abs() != size) {
                    continue;
                }
                // other + factor * base has the weight `size` on both.
                for (goal, extra) in [(size, size), (size, -size), (-size, size), (-size, -size)] {
                    if (goal - terms[i].1) * v == extra * w {
                        let mut sum = terms.clone();
                        sum[i].1 = goal;
                        sum.push((added, extra));
                        out.extend(Relation::new(sum, 0, 0).map(|r| (r, (other.relation.clone(), base.relation.clone()))));
                    }
                }
                terms = other.relation.terms.clone();
            }
        }
    }
    out
}

/// Propose y = c * (a * b) from ratios between a few rows.
fn products(columns: &[Column], usable: &[usize], limits: &Limits) -> Vec<Vec<Factor>> {
    let rows = columns.first().map_or(0, |c| c.values.len());
    let few: Vec<usize> = (0..rows).step_by((rows / 400).max(1)).collect();
    let mut out = Vec::new();
    for (i, &a) in usable.iter().enumerate() {
        for &b in &usable[i + 1..] {
            if limits.stop() {
                return out;
            }
            for &y in usable.iter().filter(|&&y| y != a && y != b) {
                let (mut last, mut same, mut pairs) = (None::<(i128, i128)>, 0, 0);
                for &r in &few {
                    let [x, z, t] = [a, b, y].map(|c| columns[c].values[r]);
                    if [x, z, t].iter().any(|v| *v <= ODD || *v == 0) {
                        continue;
                    }
                    let now = (x as i128 * z as i128, t as i128);
                    if let Some(before) = last {
                        pairs += 1;
                        // Equal residues modulo 2^128 only make a proposal.
                        same += usize::from(now.0.wrapping_mul(before.1) == before.0.wrapping_mul(now.1));
                        if pairs == 12 && same < 6 {
                            break;
                        }
                    }
                    last = Some(now);
                }
                if pairs >= 3 && 10 * same >= 7 * pairs {
                    out.push(vec![Factor(a, Some(b)), Factor(y, None)]);
                }
            }
        }
    }
    out
}

fn combinations(k: usize, size: usize) -> Vec<Vec<usize>> {
    let mut out = Vec::new();
    let mut pick: Vec<usize> = (0..size).collect();
    if size > k {
        return out;
    }
    loop {
        out.push(pick.clone());
        let Some(i) = (0..size).rev().find(|&i| pick[i] < k - size + i) else {
            return out;
        };
        pick[i] += 1;
        for j in i + 1..size {
            pick[j] = pick[j - 1] + 1;
        }
    }
}

/// Smaller sets of at least two columns within a set.
fn parts(set: &[usize]) -> impl Iterator<Item = Vec<usize>> + '_ {
    (1..(1_u32 << set.len()) - 1)
        .filter(|mask| mask.count_ones() >= 2)
        .map(|mask| set.iter().enumerate().filter(|(i, _)| mask >> i & 1 == 1).map(|(_, c)| *c).collect())
}

/// Rows spread over the whole table.
fn sample(columns: &[Column], count: usize) -> Vec<Column> {
    let rows = columns.first().map_or(0, |c| c.values.len());
    let count = count.min(rows);
    let pick = |i: usize| (i as u128 * rows as u128 / count as u128) as usize;
    columns
        .iter()
        .map(|c| Column { values: (0..count).map(|i| c.values[pick(i)]).collect(), ..c.clone_shape() })
        .collect()
}

impl Column {
    fn clone_shape(&self) -> Self {
        Self { name: self.name.clone(), values: Vec::new(), scale: self.scale, role: self.role }
    }
}

// Choice --------------------------------------------------------------------

/// What a proof covers.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Proof {
    /// Every other rule of the same form fits at most this many rows.
    Unique(usize),
    /// The same, except for restating it with another rule that has no
    /// disagreeing row, such as VAT = 0.17 * Net.
    Restated(usize),
    /// Every other sum of neighbouring columns fits at most this many rows.
    Neighbours(usize),
    Open,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Kind {
    /// Two columns hold the same value.
    Equal,
    /// The columns of a row add up to one fixed number.
    Parts,
    /// Additions and subtractions of whole columns.
    Sum,
    Product,
    /// The number of days or seconds between two dates.
    Span,
    /// One column is a fixed multiple of another.
    Rate,
    /// Two columns differ by a fixed amount.
    Offset,
    Weighted,
}

#[derive(Clone, Debug)]
pub(super) struct Rule {
    pub kind: Kind,
    pub form: Form,
    /// Empty cells other than the target were counted as zero.
    pub blank: bool,
    pub checked: usize,
    pub disagree: Vec<u32>,
    pub proof: Proof,
    /// Agreeing rows that tell this rule apart from every other of its form.
    pub evidence: usize,
    /// Disagreeing rows among those that could have been evidence.
    doubt: usize,
    /// Parts of a sum that too few rows support.
    loose: Vec<usize>,
    /// Further rules of the same shape between other columns.
    pub similar: usize,
    pub score: f64,
}

#[derive(Debug, Default)]
pub(super) struct Findings {
    pub rules: Vec<Rule>,
    /// Pairs of columns that are equal in nearly all rows, with the number
    /// of rows checked and of rows that differ.
    pub equal: Vec<Rule>,
    /// Rules counted in `similar`, in the same order.
    pub similar: Vec<Rule>,
    /// Patterns that fit most rows with too little support to call them rules.
    pub weak: usize,
    pub coverage: Coverage,
    pub searched: usize,
    /// The search ended because of its time limit.
    pub timed_out: bool,
}

const TOTALS: &[&str] = &[
    "total", "tot", "totals", "sum", "subtotal", "amount", "amt", "overall", "all", "combined", "grand", "revenue",
    "סהכ", "סך", "סכום", "כולל", "הכנסות",
];
const RESULTS: &[&str] = &["net", "final", "minus", "due", "income", "payable", "owed", "נטו", "סופי", "לתשלום"];
/// What is left after a subtraction, also when it adds up to a total.
const LEFT: &[&str] = &[
    "profit", "balance", "margin", "remaining", "remainder", "left", "closing", "ending", "surplus", "deficit",
    "יתרה", "רווח", "נותר", "נשאר", "עודף", "גירעון",
];
const CHANGES: &[&str] = &[
    "change", "chg", "difference", "diff", "delta", "variance", "loss", "duration", "elapsed", "הפרש", "שינוי", "משך",
];

fn words(name: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut lower = false;
    let mut current = String::new();
    for c in name.chars().filter(|c| !matches!(c, '"' | '״' | '׳' | '\'')) {
        if !c.is_alphanumeric() || c.is_uppercase() && lower {
            out.extend((!current.is_empty()).then(|| std::mem::take(&mut current)));
        }
        lower = c.is_lowercase();
        if c.is_alphanumeric() {
            current.extend(c.to_lowercase());
        }
    }
    out.extend((!current.is_empty()).then_some(current));
    out
}

/// Decimal digits needed to write n / d, or None if it does not terminate.
fn digits(n: i128, d: i128) -> Option<u32> {
    let g = gcd(n.unsigned_abs(), d.unsigned_abs()).max(1);
    let (mut top, mut rest) = (n.unsigned_abs() / g, d.unsigned_abs() / g);
    let mut places = 0;
    while rest != 1 {
        if rest % 10 == 0 {
            rest /= 10;
        } else if rest % 2 == 0 {
            rest /= 2;
            top *= 5;
        } else if rest % 5 == 0 {
            rest /= 5;
            top *= 2;
        } else {
            return None;
        }
        places += 1;
        if places > 9 {
            return None;
        }
    }
    while top % 10 == 0 && top > 0 {
        top /= 10;
    }
    Some(top.max(1).ilog10() + 1)
}

struct Chooser<'a> {
    columns: &'a [Column],
    words: Vec<Vec<String>>,
    /// The value that a column has in more than half of its rows.
    usual: Vec<Option<i64>>,
    /// Dates are counted in days, not in seconds.
    days: bool,
    /// Lists of columns whose neighbours were added up.
    lists: Vec<Vec<usize>>,
}

impl<'a> Chooser<'a> {
    fn new(columns: &'a [Column], sample: &[Column], days: bool) -> Self {
        let usual = |c: &Column| {
            let (value, count) = usual(&c.values);
            (2 * count > c.values.iter().filter(|v| **v > ODD).count()).then_some(value)
        };
        Self { columns, words: columns.iter().map(|c| words(&c.name)).collect(), usual: sample.iter().map(usual).collect(), days, lists: Vec::new() }
    }

    /// Names with their numbers and single letters removed. Rules that differ
    /// only there, such as one per year, are shown once.
    fn pattern(&self, rule: &Rule) -> String {
        let name = |c: usize| {
            let words = self.words[c].iter().map(|w| if w.chars().count() == 1 { "?" } else { w.as_str() });
            let joined: String = words.collect::<Vec<_>>().join(" ");
            joined.chars().map(|c| if c.is_numeric() { '#' } else { c }).collect::<String>()
        };
        let form = &rule.form;
        let mut terms: Vec<String> = form
            .terms
            .iter()
            .map(|(f, w)| format!("{w} {}", f.columns().map(name).collect::<Vec<_>>().join("*")))
            .collect();
        terms.sort_unstable();
        format!("{} {} {} {} {}", form.denominator, name(form.target), terms.join("+"), form.constant, form.scale)
    }

    /// Words also count inside names without separators, if long enough.
    fn says(&self, column: usize, list: &[&str]) -> bool {
        let inside = |w: &str| list.iter().any(|l| (l.len() > 4 || *l == "chg") && w.contains(l));
        self.words[column].iter().any(|w| list.contains(&w.as_str()) || w.is_ascii() && inside(w))
    }

    fn weights(&self, relation: &Relation, role: Role) -> Vec<i128> {
        relation.terms.iter().filter(|t| t.0.columns().any(|c| self.columns[c].role == role)).map(|t| t.1).collect()
    }

    /// Whether a relation can be meant as a rule at all. Dates take part
    /// only through a difference, and calendar numbers not on their own.
    fn sensible(&self, relation: &Relation) -> bool {
        let (moments, clocks) = (self.weights(relation, Role::Moment), self.weights(relation, Role::Clock));
        let timed = moments.len() + clocks.len();
        if timed == 0 {
            return relation.columns().any(|c| self.columns[c].role == Role::Number);
        }
        let opposite = |w: &[i128]| w.len() == 2 && w[0] == -w[1];
        let numbers = relation.terms.len() - timed;
        !relation.product()
            && (moments.is_empty() || opposite(&moments))
            && (clocks.is_empty() || opposite(&clocks) || numbers == 0 && relation.unit())
            && (numbers == 0 || self.units(relation).is_some())
    }

    /// Seconds or days in one unit of each number that states a time span.
    fn units(&self, relation: &Relation) -> Option<Vec<(usize, i128)>> {
        let time = |c: usize| matches!(self.columns[c].role, Role::Moment | Role::Clock);
        let base = relation.terms.iter().find(|t| time(t.0 .0))?.1.abs();
        let lengths: &[i128] = if self.days { &[1] } else { &[1, 60, 3_600, 86_400] };
        relation
            .terms
            .iter()
            .filter(|t| !time(t.0 .0))
            .map(|t| (t.1 % base == 0 && lengths.contains(&(t.1 / base).abs())).then_some((t.0 .0, (t.1 / base).abs())))
            .collect()
    }

    /// The column that a person would expect on the left of the equals sign.
    fn target(&self, relation: &Relation) -> Option<usize> {
        let single: Vec<_> = relation.terms.iter().filter(|t| t.0 .1.is_none()).collect();
        let time = |c: usize| matches!(self.columns[c].role, Role::Moment | Role::Clock);
        let numbers = relation.columns().any(|c| !time(c));
        let position = |c: usize| relation.columns().filter(|&o| o > c).count();
        let sums = |t: &(Factor, i128)| relation.terms.iter().filter(|o| o.0 != t.0).all(|o| (o.1 < 0) != (t.1 < 0));
        let total = relation.terms.iter().any(sums);
        // A word that all the columns share says nothing about one of them.
        let named = !relation.columns().all(|c| self.says(c, TOTALS));
        single
            .iter()
            .filter(|t| !numbers || !time(t.0 .0))
            .max_by_key(|t| {
                let c = t.0 .0;
                let others = relation.terms.iter().filter(|o| o.0 != t.0);
                let adds = sums(t);
                let mut score = match others.clone().map(|o| digits(o.1, t.1)).collect::<Option<Vec<_>>>() {
                    Some(widths) => -8 * i64::from(widths.into_iter().max().unwrap_or(1)),
                    None => -90,
                };
                // "Total overtime" is a part when another column is the sum.
                score += if named && self.says(c, TOTALS) && (adds || !total) { 40 } else { 0 };
                score += if self.says(c, LEFT) {
                    60
                } else if self.says(c, RESULTS) {
                    40
                } else if self.says(c, CHANGES) {
                    35
                } else {
                    0
                };
                score += if adds { 30 } else { 0 };
                score += if t.1.abs() == 1 { 10 } else { 0 };
                // Totals usually stand last, and otherwise first.
                score += match position(c) {
                    0 => 25,
                    p if p + 1 == relation.columns().count() && adds => 5,
                    _ => 0,
                };
                (score, c)
            })
            .map(|t| t.0 .0)
    }

    fn kind(&self, relation: &Relation) -> Kind {
        let positive = relation.terms.iter().all(|t| t.1 > 0) || relation.terms.iter().all(|t| t.1 < 0);
        let opposite = relation.terms.len() == 2 && relation.terms[0].1 == -relation.terms[1].1;
        let timed = relation.terms.iter().any(|t| matches!(self.columns[t.0 .0].role, Role::Moment | Role::Clock));
        if relation.product() {
            Kind::Product
        } else if opposite && relation.constant == 0 {
            Kind::Equal
        } else if opposite && relation.unit() {
            Kind::Offset
        } else if timed {
            Kind::Span
        } else if positive && relation.unit() && relation.constant != 0 {
            Kind::Parts
        } else if relation.terms.len() == 2 && relation.constant == 0 {
            Kind::Rate
        } else if relation.unit() && relation.constant == 0 {
            Kind::Sum
        } else {
            Kind::Weighted
        }
    }

    /// Order in which relations explain a table: disagreeing rows, and a few
    /// more for each step away from the simplest form.
    fn cost(&self, found: &Found, rows: usize) -> f64 {
        let relation = &found.relation;
        let disagree = found.disagree as f64 * rows as f64 / found.checked.max(1) as f64;
        let extra = relation.terms.len().saturating_sub(3) as f64;
        let odd: u32 = relation.terms.iter().map(|t| t.1.unsigned_abs().ilog10() + u32::from(t.1.abs() != 1)).sum();
        disagree * (1.0 + 0.1 * extra) + 2.0 * extra + 2.0 * f64::from(odd) + if relation.constant != 0 && relation.terms.len() > 1 { 4.0 } else { 0.0 }
    }

    fn score(&self, rule: &Rule, columns: &[usize]) -> f64 {
        let mut score = match rule.kind {
            Kind::Sum => 100.0,
            Kind::Product => 95.0,
            Kind::Parts => 85.0,
            Kind::Span => 80.0,
            Kind::Rate => 75.0,
            Kind::Weighted => 50.0,
            Kind::Offset | Kind::Equal => 20.0,
        };
        if [TOTALS, RESULTS, LEFT, CHANGES].iter().any(|list| self.says(rule.form.target, list)) {
            score += 25.0;
        }
        let shared = |w: &String| w.chars().any(char::is_alphabetic) && columns.iter().all(|&c| self.words[c].contains(w));
        if self.words[rule.form.target].iter().any(shared) {
            score += 10.0;
        }
        let span = columns.iter().max().unwrap_or(&0) - columns.iter().min().unwrap_or(&0);
        if span < columns.len() + 2 {
            score += 8.0;
        }
        score -= 2.0 * columns.len().saturating_sub(3).min(5) as f64;
        let share = rule.disagree.len() as f64 / rule.checked.max(1) as f64;
        // Rows that disagree with an otherwise firm rule are the reason to
        // look at it. Many of them make the rule itself doubtful.
        score += if share > 0.05 {
            -200.0 * share
        } else if share > 0.0 {
            12.0
        } else {
            0.0
        };
        if rule.evidence < 20 && rule.checked > 200 {
            score -= 15.0;
        }
        score
    }
}

/// denominator * target = sum(weight * factor) + constant / 10^scale.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct Form {
    pub target: usize,
    pub terms: Vec<(Factor, i128)>,
    pub constant: i128,
    pub scale: u32,
    pub denominator: i128,
}

impl Form {
    fn new(relation: &Relation, target: usize) -> Option<Self> {
        let place = relation.terms.iter().position(|t| t.0 == Factor(target, None))?;
        let mut order = relation.terms.clone();
        let (_, weight) = order.remove(place);
        let sign = if weight > 0 { -1 } else { 1 };
        Some(Self {
            target,
            terms: order.iter().map(|&(f, w)| (f, w * sign)).collect(),
            constant: relation.constant * sign,
            scale: relation.scale,
            denominator: weight.abs(),
        })
    }

    pub(super) fn columns(&self) -> impl Iterator<Item = usize> + '_ {
        self.terms.iter().flat_map(|t| t.0.columns()).chain([self.target])
    }

    fn frame<'a>(&self, columns: &'a [Column]) -> Option<(Frame<'a>, i128)> {
        let frame = Frame::new(columns, self.terms.iter().map(|t| t.0).chain([Factor(self.target, None)]));
        let shift = self.constant.checked_mul(10_i128.checked_pow(frame.scale.checked_sub(self.scale)?)?)?;
        Some((frame, shift))
    }
}

/// The rows a rule was checked on, and those that disagree with it.
struct Tally {
    checked: Vec<u32>,
    disagree: Vec<u32>,
    blank: bool,
}

/// Check a rule on every row. Empty cells count as zero when `blank` says so,
/// and otherwise when the rows that have them follow the rule as well.
fn follow(columns: &[Column], form: &Form, sums: bool, blank: Option<bool>) -> Option<Tally> {
    let (frame, shift) = form.frame(columns)?;
    let last = form.terms.len();
    let mut strict: (Vec<u32>, Vec<u32>) = Default::default();
    let mut filled = strict.clone();
    'rows: for r in 0..columns[form.target].values.len() {
        let Cell::Value(goal) = frame.cell(last, r) else { continue };
        let (mut total, mut gap) = (shift, false);
        for (part, term) in form.terms.iter().enumerate() {
            match frame.cell(part, r) {
                Cell::Value(v) => total = total.checked_add(v.checked_mul(term.1)?)?,
                Cell::Gap => gap = true,
                Cell::Odd => continue 'rows,
            }
        }
        let (checked, disagree) = if gap { &mut filled } else { &mut strict };
        checked.push(r as u32);
        if total != goal.checked_mul(form.denominator)? {
            disagree.push(r as u32);
        }
    }
    let blank = blank.unwrap_or(sums && filled.0.len() >= 3 && filled.1.len() <= tolerated(filled.0.len()));
    if blank {
        strict.0.append(&mut filled.0);
        strict.1.append(&mut filled.1);
        strict.0.sort_unstable();
        strict.1.sort_unstable();
    }
    Some(Tally { checked: strict.0, disagree: strict.1, blank })
}

/// How many rows any other rule of the same form can fit at most, and the
/// number of agreeing rows that such a rule must miss.
fn prove(columns: &[Column], form: &Form, tally: &Tally, scratch: &mut Vec<u32>) -> Option<(Proof, usize)> {
    let (frame, shift) = form.frame(columns)?;
    let last = form.terms.len();
    let value = |part: usize, r: u32| match frame.cell(part, r as usize) {
        Cell::Value(v) => v,
        _ => 0,
    };
    let features = |r: u32| -> Vec<u64> { std::iter::once(1).chain((0..last).map(|p| residue(value(p, r)))).collect() };
    let agreeing = || {
        let mut bad = tally.disagree.iter().copied().peekable();
        tally.checked.iter().copied().filter(move |r| bad.next_if_eq(r).is_none())
    };
    let follow = tally.checked.len() - tally.disagree.len();
    // With few rows, the largest number that another rule can share is found
    // by trying every hyperplane through them.
    let exact = shared(agreeing, features, follow, last + 1);
    let (common, rival, supported) = if last <= robust::MAX_INPUTS {
        let list: Vec<Row> = tally
            .checked
            .iter()
            .map(|&r| {
                let mut row = Row { output: value(last, r), ..Row::default() };
                for part in 0..last {
                    row.inputs[part] = value(part, r);
                }
                row
            })
            .collect();
        let mut numerators = [0; robust::MAX_FEATURES];
        numerators[0] = shift;
        for (slot, term) in numerators[1..].iter_mut().zip(&form.terms) {
            *slot = term.1;
        }
        let law = Law::given(Family::Affine { inputs: last as u8 }, numerators, form.denominator).ok()?;
        scratch.resize(list.len(), 0);
        let certificate = robust::certify(&law, &list, scratch).ok()?;
        // Two separate evaluations must name the same number of rows.
        if certificate.exceptions != tally.disagree.len() {
            return None;
        }
        let common = exact.unwrap_or(follow).min(certificate.shared_bound);
        (common, certificate.rival_bound.min(common + certificate.exception_bound), certificate.supported)
    } else {
        let common = exact.unwrap_or_else(|| follow - groups(agreeing(), features, follow, last + 1));
        (common, common + tally.disagree.len(), true)
    };
    Some((if supported && rival < follow { Proof::Unique(rival) } else { Proof::Open }, follow - common))
}

/// Check one proposal on every row and prove what can be proven about it.
fn finish(columns: &[Column], chooser: &Chooser, found: &Found, scratch: &mut Vec<u32>) -> Option<Rule> {
    let relation = &found.relation;
    let form = Form::new(relation, chooser.target(relation)?)?;
    let kind = chooser.kind(relation);
    let tally = follow(columns, &form, kind == Kind::Sum, None)?;
    let least = if found.neighbours { 4 } else { form.terms.len() + 2 };
    if tally.disagree.len() > tolerated(tally.checked.len()) || tally.checked.len() < least {
        return None;
    }
    let (proof, evidence) = prove(columns, &form, &tally, scratch)?;
    let (evidence, doubt) = match form.terms[..] {
        [(Factor(a, Some(b)), _)] => telling(columns, chooser, (a, b), &tally),
        _ => (evidence, tally.disagree.len()),
    };
    let follow = tally.checked.len() - tally.disagree.len();
    let (proof, evidence) = match (&found.restates, proof, found.neighbours) {
        (Some((other, multiple)), Proof::Open, _) => {
            let other = finish(columns, chooser, &Found::new(other.clone(), 0, 0), scratch)?;
            // The multiple must hold in every row, not only in the sample.
            // Otherwise another way to write the rule could fit more rows.
            let held = self::follow(columns, &Form::new(multiple, multiple.terms[0].0 .0)?, false, Some(false))?;
            let exact = !tally.blank && held.disagree.is_empty();
            match other.proof {
                Proof::Unique(rival) if exact && rival < follow && other.disagree == tally.disagree => (Proof::Restated(rival), other.evidence),
                _ => (proof, evidence),
            }
        }
        (_, Proof::Open, true) => match best_neighbours(columns, &chooser.lists, &form, &tally.checked) {
            Some(rival) if rival < follow => (Proof::Neighbours(rival), evidence),
            _ => (proof, evidence),
        },
        _ => (proof, evidence),
    };
    let loose = if kind == Kind::Sum { loose(columns, chooser, &form, &tally) } else { Vec::new() };
    let mut rule = Rule {
        kind, form, proof, evidence, doubt, loose,
        checked: tally.checked.len(), disagree: tally.disagree, blank: tally.blank, similar: 0, score: 0.0,
    };
    let involved: Vec<usize> = relation.columns().collect();
    rule.score = chooser.score(&rule, &involved);
    Some(rule)
}

/// Check a rule that was found before, exactly as it was stated then.
pub(super) fn given(columns: &[Column], kind: Kind, form: Form, blank: bool) -> Option<Rule> {
    let tally = follow(columns, &form, false, Some(blank))?;
    let (proof, evidence) = if tally.checked.is_empty() { (Proof::Open, 0) } else { prove(columns, &form, &tally, &mut Vec::new())? };
    Some(Rule {
        kind, form, proof, evidence, doubt: tally.disagree.len(), loose: Vec::new(),
        checked: tally.checked.len(), disagree: tally.disagree, blank, similar: 0, score: 0.0,
    })
}

/// Rows that tell a product from its simpler look-alikes: a factor of zero or
/// one, or one fixed value in most rows, would allow a rule without it. A
/// result other than zero from a factor of zero does speak against it.
fn telling(columns: &[Column], chooser: &Chooser, (a, b): (usize, usize), tally: &Tally) -> (usize, usize) {
    let at = |c: usize, r: u32| columns[c].values[r as usize];
    let plain = |c: usize, r: u32| {
        let value = at(c, r);
        value <= ODD || value == 0 || value == 10_i64.pow(columns[c].scale) || chooser.usual[c] == Some(value)
    };
    let tells = |r: u32| !plain(a, r) && !plain(b, r);
    let doubt = tally.disagree.iter().filter(|&&r| tells(r) || at(a, r) == 0 || at(b, r) == 0).count();
    let evidence = tally.checked.iter().filter(|&&r| tells(r)).count() - tally.disagree.iter().filter(|&&r| tells(r)).count();
    (evidence, doubt)
}

/// Parts of a sum with too little support where they are not at their usual
/// value. A row with the usual value, often zero, says nothing about its part,
/// so its disagreement does not speak against that part either.
fn loose(columns: &[Column], chooser: &Chooser, form: &Form, tally: &Tally) -> Vec<usize> {
    let supported = |(factor, _): &(Factor, i128)| {
        let Some(usual) = chooser.usual[factor.0] else { return true };
        let tells = |r: &&u32| {
            let value = columns[factor.0].values[**r as usize];
            value > ODD && value != usual
        };
        let doubt = tally.disagree.iter().filter(tells).count();
        let evidence = tally.checked.iter().filter(tells).count() - doubt;
        evidence >= 10 && 4 * doubt <= evidence
    };
    (0..form.terms.len()).filter(|&i| !supported(&form.terms[i])).collect()
}

/// A sum without its unsupported parts, if those are usually zero. The few
/// rows that have such a part then disagree with the rule that remains.
fn shorter(chooser: &Chooser, rule: &Rule) -> Option<Relation> {
    let Form { target, terms, constant, scale, denominator } = &rule.form;
    let zero = |i: &usize| terms[*i].0 .1.is_none() && chooser.usual[terms[*i].0 .0] == Some(0);
    if rule.loose.is_empty() || rule.loose.len() == terms.len() || !rule.loose.iter().all(zero) {
        return None;
    }
    let kept = (0..terms.len()).filter(|i| !rule.loose.contains(i)).map(|i| terms[i]);
    Relation::new(kept.chain([(Factor(*target, None), -denominator)]).collect(), *constant, *scale)
}

// Two different rules of one form agree only where a fixed nonzero combination
// of (1, inputs) is zero. How many agreeing rows can satisfy such a condition
// bounds every other rule: it fits at most those and the disagreeing rows.
// Divide the combination by its common factor. It is then nonzero modulo the
// prime as well, so counting modulo the prime can only make the bound larger.

/// The most agreeing rows on one hyperplane, by trying each one through
/// `size` - 1 of them. None if there are too many, or if all rows share one.
fn shared<I: Iterator<Item = u32>>(
    agreeing: impl Fn() -> I,
    features: impl Fn(u32) -> Vec<u64>,
    count: usize,
    size: usize,
) -> Option<usize> {
    let mut choices = 1_usize;
    for i in 0..size - 1 {
        choices = choices.checked_mul(count.checked_sub(i)?)? / (i + 1);
        if choices.checked_mul(count)? > 2_000_000 {
            return None;
        }
    }
    let rows: Vec<Vec<u64>> = agreeing().map(features).collect();
    let mut all = Span::default();
    if rows.iter().filter(|r| all.insert((*r).clone())).count() < size {
        return None;
    }
    let mut most = 0;
    for set in combinations(rows.len(), size - 1) {
        let mut span = Span::default();
        if !set.iter().all(|&i| span.insert(rows[i].clone())) {
            continue;
        }
        let normal = span.normal(size);
        let zero = |row: &&Vec<u64>| row.iter().zip(&normal).fold(0, |sum, (a, b)| plus(sum, times(*a, *b))) == 0;
        most = most.max(rows.iter().filter(zero).count());
    }
    Some(most)
}

/// Disjoint groups of agreeing rows with independent (1, inputs). No other
/// rule fits a whole group, so each group takes one row from the bound.
fn groups(agreeing: impl Iterator<Item = u32>, features: impl Fn(u32) -> Vec<u64>, count: usize, size: usize) -> usize {
    let mut open: Vec<Span> = Vec::new();
    let mut complete = 0;
    // More rows only strengthen the bound. This many are enough to state it.
    for r in agreeing.step_by((count / 40_000).max(1)) {
        let vector = features(r);
        if !open.iter_mut().any(|group| group.insert(vector.clone())) && open.len() < 6 {
            let mut group = Span::default();
            group.insert(vector);
            open.push(group);
        }
        open.retain(|g| {
            complete += usize::from(g.0.len() == size);
            g.0.len() < size
        });
    }
    complete
}

/// Named columns, each as the group of columns its name can mean.
#[derive(Clone, Debug, Default)]
pub(super) struct Wish {
    pub asked: Vec<Vec<usize>>,
    /// Dates are counted in days, not in seconds.
    pub days: bool,
}

pub(super) fn search(columns: &[Column], wish: &Wish, limits: &Limits) -> Findings {
    let mut findings = Findings::default();
    let rows = columns.first().map_or(0, |c| c.values.len());
    if rows < 3 || columns.len() < 2 {
        return findings;
    }
    // Keep one of several identical columns, a named one if there is any.
    let named: HashSet<usize> = wish.asked.iter().flatten().copied().collect();
    let mut order: Vec<usize> = (0..columns.len()).collect();
    order.sort_by_key(|c| (!named.contains(c), *c));
    let mut first: HashMap<(u32, &[i64]), usize> = HashMap::new();
    let (mut usable, mut copies) = (Vec::new(), Vec::new());
    for &c in &order {
        match first.entry((columns[c].scale, columns[c].values.as_slice())) {
            std::collections::hash_map::Entry::Occupied(e) => copies.push((*e.get(), c)),
            std::collections::hash_map::Entry::Vacant(e) => {
                e.insert(c);
                usable.push(c);
            }
        }
    }
    let small = sample(columns, SAMPLE);
    findings.searched = small[0].values.len();
    findings.coverage.fewest = findings.searched;
    let mut chooser = Chooser::new(columns, &small, wish.days);

    let mut found: Vec<Found> = Vec::new();
    let mut steady = HashSet::new();
    for &c in &usable {
        let present = small[c].values.iter().filter(|v| **v > ODD).count();
        let (value, count) = usual(&small[c].values);
        if present >= 3 && present - count <= tolerated(present) {
            steady.insert(c);
            if let Some(relation) = Relation::new(vec![(Factor(c, None), 1)], -(value as i128), columns[c].scale) {
                found.push(Found::new(relation, present, present - count));
            }
        }
    }
    findings.coverage.steady = steady.len();
    let varied: Vec<usize> = usable.iter().copied().filter(|c| !steady.contains(c)).collect();
    let four: HashSet<usize> = varied.iter().take(FOUR).copied().collect();
    usable.sort_unstable();
    // Pairs, then triples, then sets of four. A set that contains a rule
    // without exceptions says nothing beyond that rule and a smaller set.
    let mut settled: HashSet<Vec<usize>> = HashSet::new();
    for size in 2..=4 {
        let list: Vec<usize> = usable
            .iter()
            .copied()
            .filter(|c| size == 2 || !steady.contains(c) && (size == 3 || four.contains(c)))
            .collect();
        let sets: Vec<Vec<usize>> = combinations(list.len(), size)
            .into_iter()
            .map(|set| set.into_iter().map(|i| list[i]).collect::<Vec<_>>())
            .filter(|set| !parts(set).any(|part| settled.contains(&part)))
            .collect();
        let rows = (WORK / sets.len().max(1)).clamp(FEWEST, SAMPLE);
        let thin = (rows < findings.searched).then(|| sample(&small, rows));
        findings.coverage.fewest = findings.coverage.fewest.min(rows);
        let results = parallel(sets.len(), limits, |i, buffers| {
            let factors: Vec<Factor> = sets[i].iter().map(|&c| Factor(c, None)).collect();
            examine(thin.as_ref().unwrap_or(&small), &factors, buffers)
        });
        findings.coverage.combinations += sets.len();
        findings.coverage.examined += results.len();
        if results.len() == sets.len() && (size < 4 || list.len() == varied.len()) {
            findings.coverage.largest = size;
        }
        for (i, verdict) in results {
            match verdict {
                Verdict::Rule(list) => {
                    for item in list {
                        if item.disagree == 0 {
                            settled.insert(sets[i].clone());
                        }
                        found.push(item);
                    }
                }
                Verdict::Excluded => findings.coverage.excluded += 1,
                Verdict::Sparse => findings.coverage.sparse += 1,
                Verdict::Open => {}
            }
        }
    }
    let least = 5.min(findings.searched);
    let quantities: Vec<usize> = usable.iter().copied().filter(|&c| columns[c].role == Role::Number).collect();
    for relation in sums(&small, &quantities, &steady, limits) {
        let strict = tally(&small, &relation, false, least.max(relation.terms.len() + 1));
        found.extend(strict.or_else(|| tally(&small, &relation, true, least)));
    }
    let restated: Vec<Found> = plainer(&found)
        .into_iter()
        .filter_map(|(plain, other)| Some(Found { restates: Some(other), ..tally(&small, &plain, false, least)? }))
        .collect();
    found.extend(restated);
    let mut proposals = runs(&small, &quantities, limits);
    let targets: HashSet<usize> = proposals.iter().filter_map(|r| chooser.target(r)).collect();
    chooser.lists.push(quantities.clone());
    // Totals of totals skip the columns that were already added up.
    for keep in [true, false] {
        let next: Vec<usize> = quantities.iter().copied().filter(|c| targets.contains(c) == keep).collect();
        if next.len() < quantities.len() {
            proposals.extend(runs(&small, &next, limits));
            chooser.lists.push(next);
        }
    }
    for relation in proposals {
        found.extend(tally(&small, &relation, true, 3).map(|f| Found { neighbours: true, ..f }));
    }
    let pairs = products(&small, &quantities, limits);
    for (_, verdict) in parallel(pairs.len(), limits, |i, buffers| examine(&small, &pairs[i], buffers)) {
        if let Verdict::Rule(list) = verdict {
            found.extend(list.into_iter().filter(|f| f.relation.constant == 0));
        }
    }
    // A product with a factor that is usually v is usually v times the other.
    let products: HashSet<Factor> = found.iter().flat_map(|f| &f.relation.terms).map(|t| t.0).filter(|f| f.1.is_some()).collect();
    for factor in products {
        for (c, other) in [(factor.0, factor.1), (factor.1.unwrap_or(0), Some(factor.0))] {
            let (Some(value), Some(other)) = (chooser.usual[c], other) else { continue };
            let one = 10_i128.pow(columns[c].scale);
            let terms = vec![(factor, one), (Factor(other, None), -(value as i128))];
            let hidden = Relation::new(terms, 0, 0).and_then(|r| tally(&small, &r, false, 3));
            found.extend(hidden.map(|f| Found { hidden: true, ..f }));
        }
    }
    findings.timed_out = limits.stop() && !limits.cancelled.load(Ordering::Relaxed);
    if limits.cancelled.load(Ordering::Relaxed) {
        return Findings::default();
    }

    // Take relations from the firmest and simplest on. Drop those that follow
    // from the ones already taken, such as a sum of two rules.
    let mut best: HashMap<Relation, Found> = HashMap::new();
    for item in found {
        let (neighbours, restates) = (item.neighbours, item.restates.clone());
        let entry = best.entry(item.relation.clone()).or_insert(item);
        entry.neighbours |= neighbours;
        entry.restates = entry.restates.take().or(restates);
    }
    let mut list: Vec<(f64, Found)> = best.into_values().map(|f| (chooser.cost(&f, findings.searched), f)).collect();
    list.sort_by(|a, b| {
        a.0.total_cmp(&b.0)
            .then(b.1.hidden.cmp(&a.1.hidden))
            .then(a.1.relation.terms.len().cmp(&b.1.relation.terms.len()))
            .then(a.1.relation.columns().count().cmp(&b.1.relation.columns().count()))
            .then_with(|| a.1.relation.terms.cmp(&b.1.relation.terms))
            .then(a.1.relation.constant.cmp(&b.1.relation.constant))
    });
    let mut monomials: BTreeMap<Factor, usize> = BTreeMap::new();
    for item in &list {
        for (factor, _) in &item.1.relation.terms {
            let next = monomials.len() + 1;
            monomials.entry(*factor).or_insert(next);
        }
    }
    let vector = |relation: &Relation| {
        let mut vector = vec![0; monomials.len() + 1];
        vector[0] = times(residue(relation.constant), inverse(residue(10_i128.pow(relation.scale))));
        for (factor, weight) in &relation.terms {
            vector[monomials[factor]] = residue(*weight);
        }
        vector
    };
    let mut span = Span::default();
    let mut scratch = Vec::new();
    let mut refused = Vec::new();
    let firm = |rule: &mut Rule, simpler: usize| {
        rule.kind == Kind::Equal || credible(columns, rule) || {
            rule.evidence = rule.evidence.max(apart(columns, &chooser, rule, &list, simpler).unwrap_or(0));
            credible(columns, rule)
        }
    };
    for (i, (_, item)) in list.iter().enumerate() {
        if limits.cancelled.load(Ordering::Relaxed) {
            return Findings::default();
        }
        let before = span.0.len();
        if !span.insert(vector(&item.relation)) || item.hidden || item.relation.terms.len() < 2 || !chooser.sensible(&item.relation) {
            continue;
        }
        let Some(mut rule) = finish(columns, &chooser, item, &mut scratch) else {
            continue;
        };
        if !firm(&mut rule, i) {
            // Without its loose parts it may be the same rule as far as `span`
            // can tell. It then takes the place of the longer one.
            let rest = shorter(&chooser, &rule).filter(|r| {
                span.insert(vector(r)) || {
                    span.0.truncate(before);
                    span.insert(vector(r))
                }
            });
            let rest = rest.and_then(|r| finish(columns, &chooser, &Found::new(r, 0, 0), &mut scratch));
            match rest.and_then(|mut r| firm(&mut r, i).then_some(r)) {
                Some(rest) => rule = rest,
                None => {
                    // A rule that is not stated must not hide one that is,
                    // such as Total = 1.17 * Net behind Total = Net + VAT.
                    span.0.truncate(before);
                    refused.push(&item.relation);
                    continue;
                }
            }
        }
        if rule.kind == Kind::Equal { &mut findings.equal } else { &mut findings.rules }.push(rule);
    }
    findings.weak = refused.into_iter().filter(|r| span.insert(vector(r))).count();
    for (kept, copy) in copies {
        let relation = Relation::new(vec![(Factor(kept, None), 1), (Factor(copy, None), -1)], 0, 0);
        findings.equal.extend(relation.and_then(|r| finish(columns, &chooser, &Found::new(r, 0, 0), &mut scratch)));
    }
    findings.rules.sort_by(|a, b| b.score.total_cmp(&a.score).then(a.form.target.cmp(&b.form.target)));
    whole(&mut findings.rules);
    let mut patterns: HashMap<String, usize> = HashMap::new();
    let mut shown: Vec<Rule> = Vec::new();
    for rule in std::mem::take(&mut findings.rules) {
        match patterns.entry(chooser.pattern(&rule)) {
            std::collections::hash_map::Entry::Occupied(e) => {
                shown[*e.get()].similar += 1;
                findings.similar.push(rule);
            }
            std::collections::hash_map::Entry::Vacant(e) => {
                e.insert(shown.len());
                shown.push(rule);
            }
        }
    }
    findings.rules = shown;
    findings
}

/// Agreeing rows that tell a plain sum from every rule that does not merely
/// restate it. When VAT = 0.17 * Net in nearly every row, Total = 1.17 * Net
/// fits nearly as many rows as Total = Net + VAT, and few rows are left that
/// speak for the sum alone. In the rows where VAT follows Net, it adds nothing
/// to Net. Any other rule fits only those of them that share one value of Net.
/// None if one of the `simpler` rules for the same column fits more rows.
fn apart(columns: &[Column], chooser: &Chooser, rule: &Rule, list: &[(f64, Found)], simpler: usize) -> Option<usize> {
    let form = &rule.form;
    let plain = form.constant == 0 && form.denominator == 1 && form.terms.iter().all(|t| t.1.abs() == 1);
    if rule.kind != Kind::Sum || !plain || !rule.loose.is_empty() {
        return None;
    }
    let (frame, _) = form.frame(columns)?;
    let last = form.terms.len();
    let agreeing = |form: &Form| -> Option<Vec<bool>> {
        let tally = follow(columns, form, false, Some(rule.blank))?;
        let mut rows = vec![false; columns[form.target].values.len()];
        tally.checked.iter().for_each(|&r| rows[r as usize] = true);
        tally.disagree.iter().for_each(|&r| rows[r as usize] = false);
        Some(rows)
    };
    let count = |rows: &[bool]| rows.iter().filter(|r| **r).count();
    let part = |f: Factor| form.terms.iter().map(|t| t.0).chain([Factor(form.target, None)]).position(|o| o == f);
    let mut rows = agreeing(form)?;
    let most = count(&rows);
    let mut span = Span::default();
    for (i, (_, Found { relation, .. })) in list.iter().enumerate().filter(|f| f.1 .1.relation.terms.len() > 1) {
        let Some(parts) = relation.terms.iter().map(|t| part(t.0)).collect::<Option<Vec<_>>>() else { continue };
        // The relation among the parts of the sum, with the sum in place of
        // its result. Where the sum holds, both hold in the same rows.
        let mut weights = vec![0_i128; last];
        for (&part, term) in parts.iter().zip(&relation.terms) {
            if part < last {
                weights[part] += term.1;
            } else {
                weights.iter_mut().zip(&form.terms).for_each(|(w, t)| *w += term.1 * t.1);
            }
        }
        let shift = relation.constant.checked_mul(10_i128.checked_pow(frame.scale.checked_sub(relation.scale)?)?)?;
        let better = i < simpler && parts.contains(&last);
        // Two columns that are nearly always zero do not follow each other.
        let moves = relation.columns().all(|c| chooser.usual[c].is_none());
        let adds = moves && span.insert([shift].into_iter().chain(weights).map(residue).collect());
        if adds || better {
            let held = agreeing(&Form::new(relation, relation.terms[0].0 .0)?)?;
            if better && count(&held) > most {
                return None;
            }
            if adds {
                rows.iter_mut().zip(held).for_each(|(r, h)| *r &= h);
            }
        }
    }
    let kept: Vec<usize> = (0..=last).filter(|i| span.0.iter().all(|r| r.0 != *i)).collect();
    if kept.len() < 2 {
        return None;
    }
    let features = |r: u32| -> Vec<u64> {
        let value = |part: usize| match frame.cell(part, r as usize) {
            Cell::Value(v) => residue(v),
            _ => 0,
        };
        kept.iter().map(|&i| if i == 0 { 1 } else { value(i - 1) }).collect()
    };
    let agreeing = || (0_u32..).zip(&rows).filter(|r| *r.1).map(|r| r.0);
    let follow = count(&rows);
    let common = shared(agreeing, features, follow, kept.len());
    Some(common.map_or_else(|| groups(agreeing(), features, follow, kept.len()), |common| follow - common))
}

/// How many sums as good as this one to expect among unrelated columns. Four
/// rows of answers from 1 to 5 fit one by accident, and four invoices do not.
fn accidents(columns: &[Column], rule: &Rule) -> Option<f64> {
    let form = &rule.form;
    let (frame, shift) = form.frame(columns)?;
    let rows = follow(columns, form, false, Some(rule.blank))?.checked;
    let value = |part: usize, r: u32| match frame.cell(part, r as usize) {
        Cell::Value(v) => v,
        _ => 0,
    };
    let goals: Vec<i128> = rows.iter().map(|&r| value(form.terms.len(), r) * form.denominator).collect();
    let sums: Vec<i128> = rows.iter().map(|&r| form.terms.iter().enumerate().fold(shift, |sum, (part, t)| sum + value(part, r) * t.1)).collect();
    // The result of one row has nothing to do with the goal of another. How
    // often they are equal is the chance that a row fits by accident. Where
    // that never happens, it is taken from how far apart they are.
    let mut gaps: Vec<u128> = Vec::with_capacity(rows.len() * rows.len());
    for (i, goal) in goals.iter().enumerate() {
        gaps.extend(sums.iter().enumerate().filter(|s| s.0 != i).map(|s| goal.abs_diff(*s.1)));
    }
    gaps.sort_unstable();
    let unit = gaps.iter().fold(0, |g, v| gcd(g, *v)).max(1);
    let equal = gaps.partition_point(|g| *g == 0) as f64 / gaps.len().max(1) as f64;
    let chance = equal.max(0.5 / (2.0 * (gaps.get(gaps.len() / 2)? / unit) as f64 + 1.0)).min(1.0 - 1e-9);
    // All ways to choose the columns, their signs and the constant.
    let size = form.terms.len() + 1;
    let mut ways = 2_f64.powi(size as i32 - 1) * if form.constant == 0 { 1.0 } else { rows.len() as f64 };
    for i in 0..size {
        ways *= (columns.len() - i) as f64 / (i + 1) as f64;
    }
    // The chance of so many agreeing rows, from all of them downwards.
    let (mut term, mut total) = (chance.powi(rows.len() as i32), 0.0);
    for missed in 0..=rule.disagree.len() {
        total += term;
        term *= (rows.len() - missed) as f64 / (missed + 1) as f64 * (1.0 - chance) / chance;
    }
    Some(ways * total)
}

/// Keep one of two sums for a column when one only adds columns to the other:
/// the one that more rows follow, and the shorter if there is no difference.
fn whole(rules: &mut Vec<Rule>) {
    let follow = |r: &Rule| r.checked - r.disagree.len();
    let inside = |a: &Rule, b: &Rule| {
        a.kind == Kind::Sum && b.kind == Kind::Sum && a.form.target == b.form.target
            && a.form.terms.len() < b.form.terms.len() && a.form.terms.iter().all(|t| b.form.terms.contains(t))
    };
    let drop: Vec<bool> = rules
        .iter()
        .map(|r| rules.iter().any(|o| inside(r, o) && follow(o) > follow(r) || inside(o, r) && follow(o) >= follow(r)))
        .collect();
    let mut drop = drop.into_iter();
    rules.retain(|_| !drop.next().unwrap_or(false));
}

/// Whether there is enough evidence, in a form simple enough to be meant.
fn credible(columns: &[Column], rule: &Rule) -> bool {
    let Form { target, terms, denominator, .. } = &rule.form;
    // More rows than this leave nothing to chance.
    if matches!(rule.kind, Kind::Sum | Kind::Parts) && rule.checked <= 200 && accidents(columns, rule).is_some_and(|n| n > 0.01) {
        return false;
    }
    let plain = terms.iter().all(|t| t.1.abs() == *denominator);
    let small = terms.iter().all(|t| t.1.abs() <= 1_000) && *denominator <= 1_000;
    let short = |t: &(Factor, i128)| digits(t.1, *denominator).is_some_and(|n| n <= 5);
    let least = match rule.kind {
        Kind::Sum | Kind::Parts | Kind::Span if plain => 2,
        Kind::Product | Kind::Rate | Kind::Span => 4,
        _ => 10,
    };
    let least = if rule.checked >= 50 { 2 * least } else { least };
    let proven = rule.proof != Proof::Open;
    // A chance multiple fails more often than a sum that was typed in.
    let mostly = 16 * rule.disagree.len() <= rule.checked + 8;
    let firm = match rule.kind {
        // Record numbers that move together say nothing about quantities.
        Kind::Offset => matches!(columns[*target].role, Role::Moment),
        // Its units were checked, whatever their ratio is.
        Kind::Span => return rule.evidence >= least && 4 * rule.doubt <= rule.evidence + 4,
        Kind::Weighted => proven && mostly,
        Kind::Rate => mostly,
        Kind::Product => mostly && *denominator <= 1_000 && (20 * rule.evidence >= rule.checked || rule.evidence >= 100),
        // Groups of rows count as evidence for a long sum, not single rows.
        Kind::Sum if terms.len() > 3 => {
            let follow = rule.checked - rule.disagree.len();
            return match rule.proof {
                Proof::Unique(_) | Proof::Restated(_) => true,
                Proof::Neighbours(rival) => follow >= 4 && 2 * rival < follow,
                Proof::Open => 20 * rule.doubt <= rule.checked && rule.evidence >= least,
            };
        }
        Kind::Sum if proven && rule.loose.is_empty() && rule.evidence >= 10 => return true,
        _ => true,
    };
    // One slip in a handful of rows does not make a plain sum doubtful.
    let slack = if plain { 4 } else { 0 };
    firm && (small || terms.iter().all(short)) && rule.evidence >= least && 4 * rule.doubt <= rule.evidence + slack
}

#[cfg(test)]
#[path = "data_rule_search_tests.rs"]
mod tests;
