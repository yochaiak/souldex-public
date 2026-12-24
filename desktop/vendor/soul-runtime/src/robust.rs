//! Exact laws with certified exceptions.
//!
//! The family is supplied: a polynomial of degree at most two in one input,
//! or an affine relation in at most three inputs. Coefficients are acquired
//! from integer rows of which at most a supplied number may disagree. Every
//! reported law is checked on every row, so its exceptions are named exactly
//! rather than estimated.
//!
//! A unique answer needs a proof. Either enough disjoint blocks of rows were
//! examined that every law with as few exceptions must have appeared, or an
//! algebraic bound shows that no other law can agree with as many rows.
//! Otherwise the outcome is two tied laws, a withheld candidate, a proven
//! absence, an unsupported law or an incomplete search. There is no floating
//! point, tolerance, randomness or allocation. Statements, proofs, measured
//! results and limits are in docs/EXCEPTIONS.md.
//!
//! An exception is a row that disagrees with the law. Whether that row is
//! wrong is a question about its source, which this module does not observe.

pub const MAX_INPUTS: usize = 3;
pub const MAX_FEATURES: usize = MAX_INPUTS + 1;
/// Largest exception set whose best common law is enumerated.
pub const MAX_ENUMERATED_EXCEPTIONS: usize = 64;
/// Minors of the first lines of a matrix, indexed by their columns as bits.
type Minors = [i128; 1 << MAX_FEATURES];

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Refusal {
    /// A family, budget, coefficient or row index is outside its bounds.
    Invalid,
    /// Fewer rows than a determining group and one further witness.
    Insufficient,
    /// No determining group of rows was found. The inputs are dependent, or
    /// all their determinants vanish modulo 2^128.
    Unidentifiable,
    /// An exact value exceeds i128. This is not a disagreement.
    Overflow,
}

/// The same integer formulas are evaluated in two rings. `Integers` refuses
/// when i128 is exceeded. `Residues` works modulo 2^128 and never refuses.
/// Reduction is a ring homomorphism, so unequal residues prove unequal
/// integers at any magnitude. Equal residues alone prove nothing.
trait Ring {
    fn add(a: i128, b: i128) -> Result<i128, Refusal>;
    fn sub(a: i128, b: i128) -> Result<i128, Refusal>;
    fn mul(a: i128, b: i128) -> Result<i128, Refusal>;
    /// Divide an equation by its common factor where division exists. Rows
    /// (x, x^2, y) of a small law then stay near the size of x.
    fn primitive(_equation: &mut [i128]) {}
}
enum Integers {}
enum Residues {}

impl Ring for Integers {
    fn add(a: i128, b: i128) -> Result<i128, Refusal> {
        a.checked_add(b).ok_or(Refusal::Overflow)
    }
    fn sub(a: i128, b: i128) -> Result<i128, Refusal> {
        a.checked_sub(b).ok_or(Refusal::Overflow)
    }
    fn mul(a: i128, b: i128) -> Result<i128, Refusal> {
        a.checked_mul(b).ok_or(Refusal::Overflow)
    }
    fn primitive(equation: &mut [i128]) {
        let common = equation.iter().fold(0, |g, v| gcd(g, v.unsigned_abs()));
        if let Ok(divisor @ 2..) = i128::try_from(common) {
            for value in equation {
                *value /= divisor;
            }
        }
    }
}
impl Ring for Residues {
    fn add(a: i128, b: i128) -> Result<i128, Refusal> {
        Ok(a.wrapping_add(b))
    }
    fn sub(a: i128, b: i128) -> Result<i128, Refusal> {
        Ok(a.wrapping_sub(b))
    }
    fn mul(a: i128, b: i128) -> Result<i128, Refusal> {
        Ok(a.wrapping_mul(b))
    }
}

/// Only the first `inputs` values used by the family are read.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct Row {
    pub inputs: [i128; MAX_INPUTS],
    pub output: i128,
}

impl Row {
    pub const fn single(input: i128, output: i128) -> Self {
        Self {
            inputs: [input, 0, 0],
            output,
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Family {
    /// y = c0 + c1*x + ... + cd*x^d with d <= 2.
    Polynomial { degree: u8 },
    /// y = c0 + c1*x1 + ... + ck*xk with 1 <= k <= 3.
    Affine { inputs: u8 },
}

impl Family {
    /// Number of coefficients and size of a determining group, called p.
    pub const fn features(self) -> usize {
        match self {
            Self::Polynomial { degree } => degree as usize + 1,
            Self::Affine { inputs } => inputs as usize + 1,
        }
    }
    const fn inputs(self) -> usize {
        match self {
            Self::Polynomial { .. } => 1,
            Self::Affine { inputs } => inputs as usize,
        }
    }
    const fn valid(self) -> bool {
        match self {
            Self::Polynomial { degree } => degree <= 2,
            Self::Affine { inputs } => inputs >= 1 && inputs as usize <= MAX_INPUTS,
        }
    }

    /// All minors of the rows after `first`, in its frame. Bits below p-1
    /// select nonconstant features and bit p-1 selects the target.
    fn minors<R: Ring>(
        self,
        rows: &[Row],
        first: usize,
        others: impl Iterator<Item = usize>,
    ) -> Result<Minors, Refusal> {
        let frame = Frame::new(self, &rows[first]);
        let target = self.features() - 1;
        let mut minors = [0; 1 << MAX_FEATURES];
        minors[0] = 1;
        for (above, i) in others.enumerate() {
            let mut line = [0; MAX_FEATURES];
            let features = frame.features::<R>(&rows[i].inputs)?;
            line[..target].copy_from_slice(&features[1..=target]);
            line[target] = frame.target::<R>(&rows[i])?;
            R::primitive(&mut line[..=target]);
            expand::<R>(&mut minors, &line[..=target], above)?;
        }
        Ok(minors)
    }

    /// Whether row i is independent of an independent group of fewer than p
    /// rows. A nonzero residue proves it. A zero residue only skips the row.
    fn independent(self, rows: &[Row], group: &[usize], i: usize) -> bool {
        let Some((&first, others)) = group.split_first() else {
            return true;
        };
        if self.inputs() == 1 {
            // Distinct inputs give independent Vandermonde rows.
            return group
                .iter()
                .all(|&g| rows[g].inputs[0] != rows[i].inputs[0]);
        }
        let others = others.iter().copied().chain([i]);
        self.minors::<Residues>(rows, first, others)
            .is_ok_and(|minors| {
                selections(group.len(), self.features() - 1).any(|columns| minors[columns] != 0)
            })
    }

    /// Whether no law satisfies an independent group together with row i:
    /// its features depend on the group exactly and its target does not.
    fn contradicts(self, rows: &[Row], group: &[usize], i: usize) -> bool {
        let Some((&first, others)) = group.split_first() else {
            return false;
        };
        let used = self.inputs();
        if used == 1 {
            return group.iter().any(|&g| {
                rows[g].inputs[0] == rows[i].inputs[0] && rows[g].output != rows[i].output
            });
        }
        let others = || others.iter().copied().chain([i]);
        let target = self.features() - 1;
        let size = group.len();
        self.minors::<Residues>(rows, first, others())
            .is_ok_and(|minors| selections(size, target + 1).any(|columns| minors[columns] != 0))
            && self
                .minors::<Integers>(rows, first, others())
                .is_ok_and(|minors| selections(size, target).all(|columns| minors[columns] == 0))
    }

    /// Whether every choice of at most p rows from the block and row i stays
    /// independent. The block already has this property and at most p rows.
    fn general(self, rows: &[Row], block: &[usize], i: usize) -> bool {
        if block.len() < self.features() {
            return self.independent(rows, block, i);
        }
        (0..block.len()).all(|omitted| {
            let group = without(block, omitted);
            self.independent(rows, &group[..block.len() - 1], i)
        })
    }

    /// The law through a determining group, unreduced and in the frame of the
    /// group's first row, where its constant is zero. `None` means that the
    /// determinant is zero in the chosen ring.
    fn through<R: Ring>(self, rows: &[Row], group: &[usize]) -> Result<Option<Law>, Refusal> {
        let minors = self.minors::<R>(rows, group[0], group[1..].iter().copied())?;
        let size = group.len() - 1;
        let all = (1 << size) - 1;
        let denominator = minors[all];
        if denominator == 0 {
            return Ok(None);
        }
        // Cramer's rule. The target replaces column j and is then moved last,
        // which changes the sign once per column passed.
        let mut numerators = [0; MAX_FEATURES];
        for j in 0..size {
            let minor = minors[(all | 1 << size) & !(1 << j)];
            numerators[j + 1] = if (size - j) % 2 == 1 {
                minor
            } else {
                R::sub(0, minor)?
            };
        }
        Ok(Some(Law {
            frame: Frame::new(self, &rows[group[0]]),
            numerators,
            denominator,
        }))
    }

    /// Restart an exact learner whenever a member contradicts it. The rows of
    /// each restart are disjoint and satisfy no common law, so every law has
    /// at least this many exceptions. Counting stops above the limit.
    fn contradictions(
        self,
        rows: &[Row],
        members: impl Iterator<Item = usize>,
        limit: usize,
    ) -> usize {
        let mut group = [0; MAX_FEATURES];
        let (mut length, mut count) = (0, 0);
        let mut law: Option<Law> = None;
        for i in members {
            let contradicted = match law {
                Some(law) => law.agrees::<Residues>(&rows[i]) == Ok(false),
                None if self.independent(rows, &group[..length], i) => {
                    group[length] = i;
                    length += 1;
                    if length == self.features() {
                        law = self
                            .through::<Residues>(rows, &group[..length])
                            .unwrap_or(None);
                        if law.is_none() {
                            length = 0;
                        }
                    }
                    false
                }
                None => self.contradicts(rows, &group[..length], i),
            };
            if contradicted {
                count += 1;
                if count > limit {
                    break;
                }
                (length, law) = (0, None);
            }
        }
        count
    }

    /// Greedy disjoint determining groups in the order of the members.
    fn packed(self, rows: &[Row], members: impl Iterator<Item = usize>) -> usize {
        let mut group = [0; MAX_FEATURES];
        let (mut length, mut count) = (0, 0);
        for i in members {
            if self.independent(rows, &group[..length], i) {
                group[length] = i;
                length += 1;
                if length == self.features() {
                    count += 1;
                    length = 0;
                }
            }
        }
        count
    }

    /// Upper bound on the members that two distinct laws can both satisfy.
    /// Two distinct polynomials of degree d share at most d inputs, so one
    /// input gives the sum of the d largest input multiplicities. Otherwise
    /// each disjoint determining group separates the laws at least once.
    fn shared(
        self,
        rows: &[Row],
        member: impl Fn(usize) -> bool,
        size: usize,
        scratch: &mut [u32],
    ) -> usize {
        let members = || spread(rows.len()).filter(|&i| member(i));
        let roots = self.features() - 1;
        if roots == 0 {
            return 0;
        }
        if self.inputs() == 1 {
            if strictly_monotone(rows) {
                return roots.min(size);
            }
            if let Some(indices) = scratch.get_mut(..size) {
                for (slot, i) in indices.iter_mut().zip(members()) {
                    *slot = i as u32;
                }
                return largest_multiplicities(rows, indices, roots);
            }
        }
        size - self.packed(rows, members())
    }

    /// Upper bound on the rows of a small set that any single law satisfies.
    /// A law determined inside the set is enumerated. Any other law satisfies
    /// only rows whose features are dependent. Equal residues may overcount.
    fn within(self, rows: &[Row], exceptional: &[u32]) -> usize {
        let p = self.features();
        let total = exceptional.len();
        let limit = match p {
            1 | 2 => MAX_ENUMERATED_EXCEPTIONS,
            3 => 48,
            _ => 24,
        };
        if total < p || total > limit {
            return total;
        }
        let mut best = if self.inputs() == 1 {
            let mut order = [0; MAX_ENUMERATED_EXCEPTIONS];
            order[..total].copy_from_slice(exceptional);
            largest_multiplicities(rows, &mut order[..total], p - 1)
        } else {
            total - self.packed(rows, exceptional.iter().map(|&i| i as usize))
        };
        let mut positions: [usize; MAX_FEATURES] = core::array::from_fn(|k| k);
        loop {
            let mut group = [0; MAX_FEATURES];
            for (slot, &k) in group.iter_mut().zip(&positions[..p]) {
                *slot = exceptional[k] as usize;
            }
            let group = &group[..p];
            if let Ok(Some(law)) = self.through::<Residues>(rows, group) {
                let count = exceptional
                    .iter()
                    .filter(|&&i| law.agrees::<Residues>(&rows[i as usize]) == Ok(true))
                    .count();
                best = best.max(count);
            } else if self.through::<Integers>(rows, group) != Ok(None) {
                // A zero residue without an exact zero hides a possible law.
                return total;
            }
            if !next_combination(&mut positions[..p], total) {
                return best;
            }
        }
    }
}

/// Coordinates translated by one row. The families are closed under
/// translation, which keeps clustered large values small.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct Frame {
    family: Family,
    inputs: [i128; MAX_INPUTS],
    output: i128,
}

impl Frame {
    fn new(family: Family, origin: &Row) -> Self {
        let mut inputs = [0; MAX_INPUTS];
        let used = family.inputs();
        inputs[..used].copy_from_slice(&origin.inputs[..used]);
        Self {
            family,
            inputs,
            output: origin.output,
        }
    }

    /// (1, x, x^2) or (1, x1, .., xk) in translated inputs.
    fn features<R: Ring>(
        &self,
        inputs: &[i128; MAX_INPUTS],
    ) -> Result<[i128; MAX_FEATURES], Refusal> {
        let mut features = [1, 0, 0, 0];
        match self.family {
            Family::Polynomial { degree: 0 } => {}
            Family::Polynomial { degree } => {
                features[1] = R::sub(inputs[0], self.inputs[0])?;
                if degree == 2 {
                    features[2] = R::mul(features[1], features[1])?;
                }
            }
            Family::Affine { inputs: used } => {
                for j in 0..used as usize {
                    features[j + 1] = R::sub(inputs[j], self.inputs[j])?;
                }
            }
        }
        Ok(features)
    }

    fn target<R: Ring>(&self, row: &Row) -> Result<i128, Refusal> {
        R::sub(row.output, self.output)
    }
}

/// `denominator * (y - origin_y) = sum(numerator[j] * feature[j])`, where the
/// features (1, x, x^2) or (1, x1, .., xk) use inputs less the origin. The
/// origin of an acquired law is a row that determined it, never a row that
/// contradicts it. The denominator is positive and shares no common factor
/// with all numerators. Compare functions by `coefficients`, because equal
/// functions can have different origins.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Law {
    frame: Frame,
    numerators: [i128; MAX_FEATURES],
    denominator: i128,
}

impl Law {
    /// A supplied law in original coordinates, constant numerator first.
    pub fn given(
        family: Family,
        numerators: [i128; MAX_FEATURES],
        denominator: i128,
    ) -> Result<Self, Refusal> {
        if !family.valid()
            || denominator == 0
            || numerators[family.features()..].iter().any(|&n| n != 0)
        {
            return Err(Refusal::Invalid);
        }
        Self {
            frame: Frame::new(family, &Row::default()),
            numerators,
            denominator,
        }
        .reduced()
    }

    pub const fn family(&self) -> Family {
        self.frame.family
    }
    pub const fn origin(&self) -> ([i128; MAX_INPUTS], i128) {
        (self.frame.inputs, self.frame.output)
    }
    /// Numerators relative to the origin, constant first, and their positive
    /// denominator.
    pub const fn relative_coefficients(&self) -> ([i128; MAX_FEATURES], i128) {
        (self.numerators, self.denominator)
    }

    /// Numerators in original coordinates, constant first, and their positive
    /// denominator. Integer translation keeps them in lowest terms, so equal
    /// functions have equal coefficients. They can exceed i128 although the
    /// relative form is exact.
    pub fn coefficients(&self) -> Result<([i128; MAX_FEATURES], i128), Refusal> {
        type Z = Integers;
        let origin = Frame::new(self.frame.family, &Row::default());
        let shift = origin.features::<Z>(&self.frame.inputs)?;
        let mut numerators = self.numerators;
        let raised = Z::mul(self.denominator, self.frame.output)?;
        numerators[0] = Z::add(numerators[0], raised)?;
        for j in 1..self.frame.family.features() {
            let term = Z::mul(self.numerators[j], shift[j])?;
            if j == 2 && self.frame.family.inputs() == 1 {
                // c*(x - s)^2 = c*x^2 - 2*c*s*x + c*s^2
                let twice = Z::mul(2, Z::mul(self.numerators[2], shift[1])?)?;
                numerators[1] = Z::sub(numerators[1], twice)?;
                numerators[0] = Z::add(numerators[0], term)?;
            } else {
                numerators[0] = Z::sub(numerators[0], term)?;
            }
        }
        Ok((numerators, self.denominator))
    }

    fn reduced(mut self) -> Result<Self, Refusal> {
        let mut divisor = self.denominator.unsigned_abs();
        for numerator in self.numerators {
            divisor = gcd(divisor, numerator.unsigned_abs());
        }
        let mut divisor = i128::try_from(divisor).map_err(|_| Refusal::Overflow)?;
        if self.denominator < 0 {
            divisor = -divisor;
        }
        for value in self.numerators.iter_mut().chain([&mut self.denominator]) {
            *value = value.checked_div(divisor).ok_or(Refusal::Overflow)?;
        }
        Ok(self)
    }

    fn agrees<R: Ring>(&self, row: &Row) -> Result<bool, Refusal> {
        let features = self.frame.features::<R>(&row.inputs)?;
        let used = self.frame.family.features();
        let mut value = self.numerators[0];
        for (&numerator, &feature) in self.numerators[1..used].iter().zip(&features[1..]) {
            value = R::add(value, R::mul(numerator, feature)?)?;
        }
        Ok(value == R::mul(self.denominator, self.frame.target::<R>(row)?)?)
    }

    /// Exact agreement of one row. Unequal residues already decide a
    /// disagreement. Agreement is accepted only from exact integers.
    pub fn matches(&self, row: &Row) -> Result<bool, Refusal> {
        Ok(self.agrees::<Residues>(row)? && self.agrees::<Integers>(row)?)
    }

    /// Conditional evaluation in original coordinates, as a reduced rational.
    pub fn evaluate(&self, inputs: [i128; MAX_INPUTS]) -> Result<(i128, i128), Refusal> {
        type Z = Integers;
        let features = self.frame.features::<Z>(&inputs)?;
        let mut value = Z::mul(self.frame.output, self.denominator)?;
        for (&numerator, &feature) in self.numerators.iter().zip(&features) {
            value = Z::add(value, Z::mul(numerator, feature)?)?;
        }
        // The divisor is at most the positive denominator.
        let divisor = gcd(value.unsigned_abs(), self.denominator.unsigned_abs()) as i128;
        Ok((value / divisor, self.denominator / divisor))
    }

    /// Indices of disagreeing rows in order, evaluated one row at a time.
    pub fn exceptions<'a>(&'a self, rows: &'a [Row]) -> Exceptions<'a> {
        Exceptions {
            law: self,
            rows,
            next: 0,
        }
    }

    /// Whether agreeing rows contain at least `needed` distinct inputs.
    fn supported(&self, rows: &[Row], needed: usize) -> Result<bool, Refusal> {
        let used = self.frame.family.inputs();
        let mut seen = [[0; MAX_INPUTS]; MAX_FEATURES + 1];
        let mut count = 0;
        for row in rows {
            let known = seen[..count]
                .iter()
                .any(|s| s[..used] == row.inputs[..used]);
            if !known && self.matches(row)? {
                seen[count] = row.inputs;
                count += 1;
                if count == needed {
                    return Ok(true);
                }
            }
        }
        Ok(false)
    }
}

pub struct Exceptions<'a> {
    law: &'a Law,
    rows: &'a [Row],
    next: usize,
}

impl Iterator for Exceptions<'_> {
    type Item = Result<usize, Refusal>;
    fn next(&mut self) -> Option<Self::Item> {
        while let Some(row) = self.rows.get(self.next) {
            let index = self.next;
            self.next += 1;
            match self.law.matches(row) {
                Ok(true) => {}
                Ok(false) => return Some(Ok(index)),
                Err(refusal) => return Some(Err(refusal)),
            }
        }
        None
    }
}

/// Algebraic certificate for one law on one set of rows, however the law was
/// found. Every other law in the family agrees with at most `rival_bound`.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Certificate {
    pub agreement: usize,
    pub exceptions: usize,
    /// Most agreeing rows that another law can also satisfy.
    pub shared_bound: usize,
    /// Most exceptions that another law can satisfy. They are inspected only
    /// when their number alone does not decide uniqueness.
    pub exception_bound: usize,
    pub rival_bound: usize,
    /// Agreeing inputs include more distinct values than coefficients.
    pub supported: bool,
}

impl Certificate {
    pub const fn unique(&self) -> bool {
        self.rival_bound < self.agreement
    }
}

/// `scratch` holds agreeing row indices while repeated inputs are counted. A
/// shorter slice stays sound and may give a weaker bound.
pub fn certify(law: &Law, rows: &[Row], scratch: &mut [u32]) -> Result<Certificate, Refusal> {
    if rows.len() > u32::MAX as usize {
        return Err(Refusal::Invalid);
    }
    let family = law.frame.family;
    let mut stored = [0; MAX_ENUMERATED_EXCEPTIONS];
    let mut exceptions = 0;
    for i in law.exceptions(rows) {
        let i = i?;
        if let Some(slot) = stored.get_mut(exceptions) {
            *slot = i as u32;
        }
        exceptions += 1;
    }
    let agreement = rows.len() - exceptions;
    let member = |i: usize| law.matches(&rows[i]) == Ok(true);
    let shared_bound = family.shared(rows, member, agreement, scratch);
    let mut exception_bound = exceptions;
    if shared_bound + exceptions >= agreement {
        let outside = spread(rows.len()).filter(|&i| !member(i));
        exception_bound -= family.contradictions(rows, outside, exceptions);
        if let Some(stored) = stored.get(..exceptions) {
            exception_bound = exception_bound.min(family.within(rows, stored));
        }
    }
    Ok(Certificate {
        agreement,
        exceptions,
        shared_bound,
        exception_bound,
        rival_bound: shared_bound + exception_bound,
        supported: law.supported(rows, family.features() + 1)?,
    })
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Fit {
    pub law: Law,
    pub agreement: usize,
    pub exceptions: usize,
    /// Proven upper bound on the agreement of every other law in the family.
    pub rival_bound: usize,
    /// Every law with as few exceptions was examined.
    pub exhaustive: bool,
    /// The algebraic certificate alone proves uniqueness.
    pub algebraic: bool,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Outcome {
    /// The only law in the family with the largest agreement.
    Unique(Fit),
    /// Two laws agree with equally many rows, so neither is the unique best.
    /// `maximal` states whether a better law is proven impossible.
    Ambiguous {
        first: Law,
        second: Law,
        agreement: usize,
        maximal: bool,
    },
    /// A law within the budget whose uniqueness is not proven.
    Withheld {
        law: Law,
        agreement: usize,
        rival_bound: usize,
    },
    /// The unique best law, but its agreeing inputs only determine it.
    Unsupported { law: Law, agreement: usize },
    /// Proven: every law in the family has more exceptions than the budget.
    NoLaw,
    /// Nothing was found, and absence is not proven.
    Incomplete,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct Evidence {
    pub rows: usize,
    pub budget: usize,
    /// Disjoint row sets that satisfy no common law. Every law has at least
    /// this many exceptions. Counting stops above the budget.
    pub contradictions: usize,
    pub blocks: usize,
    pub candidates: usize,
    /// Candidates that exact arithmetic could not decide.
    pub unresolved: usize,
    pub row_checks: u64,
    /// Every law that was not examined has at least this many exceptions.
    pub coverage: usize,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Inference {
    pub outcome: Outcome,
    pub evidence: Evidence,
}

/// Acquire the law with the fewest exceptions, at most `budget`, and decide
/// whether it is unique. Row order affects work and completeness, never the
/// soundness of an outcome. `scratch` is used as in [`certify`].
pub fn infer(
    family: Family,
    rows: &[Row],
    budget: usize,
    scratch: &mut [u32],
) -> Result<Inference, Refusal> {
    if !family.valid() || rows.len() > u32::MAX as usize {
        return Err(Refusal::Invalid);
    }
    let p = family.features();
    // An accepted law keeps a witness beyond the rows that determine it.
    let most = rows.len().checked_sub(p + 1).ok_or(Refusal::Insufficient)?;
    if budget > most {
        return Err(Refusal::Invalid);
    }
    let mut search = Search {
        family,
        rows,
        best: None,
        rival: None,
        evidence: Evidence {
            rows: rows.len(),
            budget,
            contradictions: family.contradictions(rows, spread(rows.len()), budget),
            ..Evidence::default()
        },
    };
    if search.evidence.contradictions > budget {
        return Ok(Inference {
            outcome: Outcome::NoLaw,
            evidence: search.evidence,
        });
    }
    for width in [p, p + 1] {
        search.sweep(width);
        if search.exhausted() {
            break;
        }
    }
    let evidence = search.evidence;
    if evidence.blocks == 0 {
        return Err(Refusal::Unidentifiable);
    }
    let exhaustive = search.exhausted();
    let outcome = match search.best {
        None if exhaustive => Outcome::NoLaw,
        None => Outcome::Incomplete,
        Some((law, exceptions)) => {
            let certificate = certify(&law, rows, scratch)?;
            let agreement = certificate.agreement;
            let algebraic = certificate.unique();
            if let Some(second) = search.rival {
                Outcome::Ambiguous {
                    first: law,
                    second,
                    agreement,
                    maximal: exhaustive || certificate.rival_bound <= agreement,
                }
            } else if !(exhaustive || algebraic) {
                Outcome::Withheld {
                    law,
                    agreement,
                    rival_bound: certificate.rival_bound,
                }
            } else if !certificate.supported {
                Outcome::Unsupported { law, agreement }
            } else {
                Outcome::Unique(Fit {
                    law,
                    agreement,
                    exceptions,
                    rival_bound: certificate.rival_bound.min(agreement - 1),
                    exhaustive,
                    algebraic,
                })
            }
        }
    };
    Ok(Inference { outcome, evidence })
}

struct Search<'a> {
    family: Family,
    rows: &'a [Row],
    best: Option<(Law, usize)>,
    /// A different law with exactly as many exceptions as the best.
    rival: Option<Law>,
    evidence: Evidence,
}

impl Search<'_> {
    /// Most exceptions of a law that can still change the outcome.
    fn limit(&self) -> usize {
        self.best
            .map_or(self.evidence.budget, |(_, exceptions)| exceptions)
    }
    fn exhausted(&self) -> bool {
        self.evidence.coverage > self.limit()
    }

    /// Cut the rows into disjoint blocks in general position and examine
    /// every law through p rows of a block. Any other law satisfies at most
    /// p-1 rows of each block, so uncovered laws accumulate exceptions.
    fn sweep(&mut self, width: usize) {
        let mut block = [0; MAX_FEATURES + 1];
        let (mut length, mut coverage) = (0, 0);
        for i in spread(self.rows.len()) {
            if coverage > self.limit() {
                break;
            }
            if self.family.general(self.rows, &block[..length], i) {
                block[length] = i;
                length += 1;
                if length == width {
                    coverage += self.cover(&block[..length]);
                    length = 0;
                }
            }
        }
        if length >= self.family.features() && coverage <= self.limit() {
            coverage += self.cover(&block[..length]);
        }
        self.evidence.coverage = self.evidence.coverage.max(coverage);
    }

    /// Exceptions in this block of every law that remains unexamined.
    fn cover(&mut self, block: &[usize]) -> usize {
        let p = self.family.features();
        self.evidence.blocks += 1;
        let resolved = if block.len() == p {
            self.examine(block)
        } else {
            // Every law of the block is examined, also after an undecided one.
            let mut resolved = true;
            for omitted in 0..block.len() {
                resolved &= self.examine(&without(block, omitted)[..p]);
            }
            resolved
        };
        if resolved {
            block.len() + 1 - p
        } else {
            0
        }
    }

    /// Examine the law through a determining group. False means that exact
    /// arithmetic could not decide whether it is within the limit.
    fn examine(&mut self, group: &[usize]) -> bool {
        let (family, rows, limit) = (self.family, self.rows, self.limit());
        let explains = |law: &Law| group.iter().all(|&i| law.matches(&rows[i]) == Ok(true));
        if self.best.is_some_and(|(law, _)| explains(&law))
            || self.rival.is_some_and(|law| explains(&law))
        {
            return true;
        }
        self.evidence.candidates += 1;
        let checks = &mut self.evidence.row_checks;
        let mut count = |agrees: &dyn Fn(&Row) -> Result<bool, Refusal>| {
            let mut exceptions = 0;
            for i in spread(rows.len()) {
                *checks += 1;
                exceptions += usize::from(!agrees(&rows[i])?);
                if exceptions > limit {
                    return Ok(None);
                }
            }
            Ok(Some(exceptions))
        };
        // Residues reject a failing law at any magnitude.
        if let Ok(Some(law)) = family.through::<Residues>(rows, group) {
            if count(&|row| law.agrees::<Residues>(row)) == Ok(None) {
                return true;
            }
        }
        let law = match family.through::<Integers>(rows, group) {
            Ok(Some(law)) => law.reduced(),
            Ok(None) => Err(Refusal::Unidentifiable),
            Err(refusal) => Err(refusal),
        };
        match law.and_then(|law| Ok((law, count(&|row| law.matches(row))?))) {
            Ok((_, None)) => true,
            Ok((law, Some(exceptions))) => {
                if self.best.is_some_and(|(_, least)| least == exceptions) {
                    self.rival.get_or_insert(law);
                } else {
                    (self.best, self.rival) = (Some((law, exceptions)), None);
                }
                true
            }
            Err(_) => {
                self.evidence.unresolved += 1;
                false
            }
        }
    }
}

/// The law determined by the given rows. Any other candidate generator can
/// use the same arithmetic and the same certificate.
pub fn interpolate(family: Family, rows: &[Row], group: &[usize]) -> Result<Option<Law>, Refusal> {
    if !family.valid() || group.len() != family.features() || group.iter().any(|&i| i >= rows.len())
    {
        return Err(Refusal::Invalid);
    }
    match family.through::<Integers>(rows, group)? {
        Some(law) => law.reduced().map(Some),
        None => Ok(None),
    }
}

/// Every index below n once, in steps close to the golden section of n.
/// Tables are often sorted or repeat a value for long runs. Consecutive steps
/// land far apart, so blocks waste fewer rows and wrong laws fail earlier.
fn spread(n: usize) -> impl Iterator<Item = usize> {
    let mut step = (n as u64 * 618_033_989 / 1_000_000_000).max(1);
    while gcd(step.into(), n as u128) > 1 {
        step -= 1;
    }
    (0..n).scan(0, move |next, _| {
        let index = *next as usize;
        *next = (*next + step) % n as u64;
        Some(index)
    })
}

fn without(block: &[usize], omitted: usize) -> [usize; MAX_FEATURES] {
    let mut rest = [0; MAX_FEATURES];
    let kept = block[..omitted].iter().chain(&block[omitted + 1..]);
    for (slot, &i) in rest.iter_mut().zip(kept) {
        *slot = i;
    }
    rest
}

fn strictly_monotone(rows: &[Row]) -> bool {
    let mut pairs = rows.windows(2);
    let mut reversed = pairs.clone();
    pairs.all(|w| w[0].inputs[0] < w[1].inputs[0])
        || reversed.all(|w| w[0].inputs[0] > w[1].inputs[0])
}

/// Sum of the `count` largest multiplicities of the first input. Sorts the
/// supplied indices in place.
fn largest_multiplicities(rows: &[Row], indices: &mut [u32], count: usize) -> usize {
    if count == 0 {
        return 0;
    }
    let input = |i: u32| rows[i as usize].inputs[0];
    indices.sort_unstable_by_key(|&i| input(i));
    let mut largest = [0; MAX_FEATURES - 1];
    for run in indices.chunk_by(|&a, &b| input(a) == input(b)) {
        // Replace the smallest kept run, then restore descending order.
        if run.len() > largest[count - 1] {
            largest[count - 1] = run.len();
            largest[..count].sort_unstable_by(|a, b| b.cmp(a));
        }
    }
    largest[..count].iter().sum()
}

/// Advance strictly increasing positions below n in lexicographic order.
fn next_combination(positions: &mut [usize], n: usize) -> bool {
    let k = positions.len();
    let Some(j) = (0..k).rev().find(|&j| positions[j] < n - (k - j)) else {
        return false;
    };
    positions[j] += 1;
    for next in j + 1..k {
        positions[next] = positions[next - 1] + 1;
    }
    true
}

/// Column sets of the given size, as bits below `width`.
fn selections(size: usize, width: usize) -> impl Iterator<Item = usize> {
    (1usize..1 << width).filter(move |columns| columns.count_ones() as usize == size)
}

/// Extend the minors of the lines above by one line, expanding along it. This
/// needs no division, so the same steps are valid in both rings.
fn expand<R: Ring>(minors: &mut Minors, line: &[i128], above: usize) -> Result<(), Refusal> {
    for columns in selections(above + 1, line.len()) {
        let mut sum = 0;
        for j in (0..line.len()).filter(|j| columns >> j & 1 == 1) {
            let term = R::mul(line[j], minors[columns & !(1 << j)])?;
            let later = (columns >> (j + 1)).count_ones();
            sum = if later % 2 == 0 {
                R::add(sum, term)?
            } else {
                R::sub(sum, term)?
            };
        }
        minors[columns] = sum;
    }
    Ok(())
}

fn gcd(mut a: u128, mut b: u128) -> u128 {
    while b != 0 {
        (a, b) = (b, a % b);
    }
    a
}

#[cfg(test)]
mod tests;
