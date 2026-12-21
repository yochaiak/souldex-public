//! Complete integer key correspondence under a nonconstant affine map.
//! Endpoints fix its two possible signs; a first-moment identity prunes
//! impossible maps. Optional exact squared-distance moments reject additional
//! impossible maps. Independent full-domain overlap is still required.
use crate::relations::{Error, MAX_COLUMNS};

pub const KEY_BOUND: i128 = 1_000_000_000_000;
pub const POPULATION_BOUND: u64 = 100_000_000;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Profile {
    pub present: u64,
    pub distinct: u64,
    pub min: i128,
    pub max: i128,
    pub sum: i128,
}

impl Profile {
    fn valid(self, population: u64) -> bool {
        self.present <= population
            && self.distinct <= self.present
            && self.min >= -KEY_BOUND
            && self.max <= KEY_BOUND
            && self.min <= self.max
            && if self.present == 0 {
                self.distinct == 0 && self.min == 0 && self.max == 0 && self.sum == 0
            } else {
                self.distinct != 0
                    && self.sum >= self.min * self.present as i128
                    && self.sum <= self.max * self.present as i128
            }
    }

    fn squared_distance(self, squares: i128, reverse: bool) -> Option<i128> {
        // The profile bounds keep centered distances, their squares and
        // all their aggregate terms below 4 * 10^32.
        let n = self.present as i128;
        let max_value = self.min.abs().max(self.max.abs());
        if squares < 0 || squares > n * max_value * max_value {
            return None;
        }
        let origin = if reverse { self.max } else { self.min };
        let distance = squares - 2 * origin * self.sum + n * origin * origin;
        let span = self.max - self.min;
        // A nonconstant domain includes its two observed extrema.
        (distance >= span * span && distance <= n * span * span).then_some(distance)
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Law {
    /// q*y = p*x + b, q > 0 and p != 0.
    pub p: i128,
    pub b: i128,
    pub q: i128,
}

fn gcd(mut a: i128, mut b: i128) -> i128 {
    while b != 0 {
        let remainder = a % b;
        a = b;
        b = remainder;
    }
    a
}

pub fn candidate(left: Profile, right: Profile, population: u64, reverse: bool) -> Option<Law> {
    if !(3..=POPULATION_BOUND).contains(&population)
        || !left.valid(population)
        || !right.valid(population)
        || [left, right]
            .iter()
            .any(|p| p.present != population || p.distinct != population || p.min >= p.max)
    {
        return None;
    }
    let dx = left.max - left.min;
    let dy = right.max - right.min;
    let divisor = gcd(dx, dy);
    let q = dx / divisor;
    let p = if reverse { -dy / divisor } else { dy / divisor };
    let b = q * if reverse { right.max } else { right.min } - p * left.min;
    // The bounds keep every term below 10^33, well inside signed i128.
    if p * left.sum + b * population as i128 != q * right.sum {
        return None;
    }
    Some(Law { p, b, q })
}

/// Exact necessary squared-distance relation, if independently observed.
/// Absent moments leave the endpoint and first-moment candidate unchanged.
pub fn candidate_with_squares(
    left: Profile,
    right: Profile,
    population: u64,
    reverse: bool,
    left_squares: Option<i128>,
    right_squares: Option<i128>,
) -> Option<Law> {
    let law = candidate(left, right, population, reverse)?;
    let l = match left_squares {
        Some(squares) => Some(left.squared_distance(squares, reverse)?),
        None => None,
    };
    let r = match right_squares {
        Some(squares) => Some(right.squared_distance(squares, false)?),
        None => None,
    };
    if let (Some(l), Some(r)) = (l, r) {
        // p and q are coprime. The equality p²*l = q²*r is equivalent
        // to exact divisibility and equality after dividing. Multiplying
        // the moments by squared coefficients could overflow i128.
        let q2 = law.q * law.q;
        let p2 = law.p * law.p;
        if l % q2 != 0 || r % p2 != 0 || l / q2 != r / p2 {
            return None;
        }
    }
    Some(law)
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Discovery {
    population: u64,
    candidates: u128,
    checked: u128,
    matching: u128,
}

impl Discovery {
    pub fn new(
        left: &[Profile],
        left_rows: u64,
        right: &[Profile],
        right_rows: u64,
    ) -> Result<Self, Error> {
        let unknown = [None; MAX_COLUMNS];
        Self::new_with_squares(
            left,
            left_rows,
            right,
            right_rows,
            &unknown[..left.len().min(MAX_COLUMNS)],
            &unknown[..right.len().min(MAX_COLUMNS)],
        )
    }

    pub fn new_with_squares(
        left: &[Profile],
        left_rows: u64,
        right: &[Profile],
        right_rows: u64,
        left_squares: &[Option<i128>],
        right_squares: &[Option<i128>],
    ) -> Result<Self, Error> {
        if left.is_empty()
            || right.is_empty()
            || left.len() > MAX_COLUMNS
            || right.len() > MAX_COLUMNS
            || left_squares.len() != left.len()
            || right_squares.len() != right.len()
            || left_rows > POPULATION_BOUND
            || right_rows > POPULATION_BOUND
            || left.iter().any(|p| !p.valid(left_rows))
            || right.iter().any(|p| !p.valid(right_rows))
            || left
                .iter()
                .zip(left_squares)
                .chain(right.iter().zip(right_squares))
                .any(|(p, s)| {
                    s.is_some_and(|squares| {
                        p.squared_distance(squares, false).is_none()
                            || p.squared_distance(squares, true).is_none()
                    })
                })
        {
            return Err(Error::Invalid);
        }
        let mut candidates = 0u128;
        if left_rows == right_rows {
            for (i, l) in left.iter().enumerate() {
                for (j, r) in right.iter().enumerate() {
                    for reverse in [false, true] {
                        if candidate_with_squares(
                            *l,
                            *r,
                            left_rows,
                            reverse,
                            left_squares[i],
                            right_squares[j],
                        )
                        .is_some()
                        {
                            candidates |= 1 << ((i * MAX_COLUMNS + j) * 2 + reverse as usize);
                        }
                    }
                }
            }
        }
        Ok(Self {
            population: left_rows,
            candidates,
            checked: 0,
            matching: 0,
        })
    }
    pub const fn candidates(&self) -> u128 {
        self.candidates
    }
    pub const fn pending(&self) -> u128 {
        self.candidates & !self.checked
    }
    pub const fn matching(&self) -> u128 {
        self.matching
    }
    pub fn observe(
        &mut self,
        left: usize,
        right: usize,
        reverse: bool,
        overlap: u64,
    ) -> Result<(), Error> {
        if left >= MAX_COLUMNS || right >= MAX_COLUMNS || overlap > self.population {
            return Err(Error::Invalid);
        }
        let bit = 1 << ((left * MAX_COLUMNS + right) * 2 + reverse as usize);
        if self.pending() & bit == 0 {
            return Err(Error::Invalid);
        }
        self.checked |= bit;
        if overlap == self.population {
            self.matching |= bit;
        }
        Ok(())
    }
    pub fn infer(&self) -> Result<(usize, usize, bool), Error> {
        if self.pending() != 0 {
            return Err(Error::Incomplete);
        }
        match self.matching.count_ones() {
            0 => Err(Error::NoMatch),
            1 => {
                let bit = self.matching.trailing_zeros() as usize;
                Ok((bit / 2 / MAX_COLUMNS, bit / 2 % MAX_COLUMNS, bit % 2 == 1))
            }
            _ => Err(Error::Ambiguous),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn profile(values: &[i128]) -> Profile {
        Profile {
            present: values.len() as u64,
            distinct: values.len() as u64,
            min: *values.iter().min().unwrap(),
            max: *values.iter().max().unwrap(),
            sum: values.iter().sum(),
        }
    }

    #[test]
    fn all_maps_have_endpoint_and_moment_witnesses_and_require_overlap() {
        let mut cases = 0;
        for a in -4..=3 {
            for b in a + 1..=4 {
                for c in b + 1..=5 {
                    let x = [a, b, c];
                    for u in -4..=3 {
                        for v in u + 1..=4 {
                            for w in v + 1..=5 {
                                let y = [u, v, w];
                                let left = profile(&x);
                                let right = profile(&y);
                                let mut d = Discovery::new(&[left], 3, &[right], 3).unwrap();
                                let mut matches = 0;
                                for reverse in [false, true] {
                                    let mut z = y;
                                    if reverse {
                                        z.reverse();
                                    }
                                    let exact = (x[1] - x[0]) * (z[2] - z[0])
                                        == (x[2] - x[0]) * (z[1] - z[0]);
                                    matches += exact as usize;
                                    let law = candidate(left, right, 3, reverse);
                                    let refined = candidate_with_squares(
                                        left,
                                        right,
                                        3,
                                        reverse,
                                        Some(sum_squares(&x)),
                                        Some(sum_squares(&y)),
                                    );
                                    if exact {
                                        assert!(law.is_some());
                                        assert_eq!(refined, law);
                                    }
                                    if let Some(law) = law {
                                        let n = x
                                            .iter()
                                            .filter(|x| {
                                                y.iter().any(|y| law.p * **x + law.b == law.q * y)
                                            })
                                            .count();
                                        assert_eq!(n == 3, exact);
                                        assert_eq!(d.infer(), Err(Error::Incomplete));
                                        d.observe(0, 0, reverse, n as u64).unwrap();
                                    }
                                }
                                assert_eq!(d.infer().is_ok(), matches == 1);
                                cases += 1;
                            }
                        }
                    }
                }
            }
        }
        assert!(cases > 10000);
    }

    fn sum_squares(values: &[i128]) -> i128 {
        values.iter().map(|v| v * v).sum()
    }

    #[test]
    fn squares_prune_decoys_and_still_require_overlap() {
        let x = [0, 1, 6, 8, 11];
        let y = [0, 2, 5, 8, 11];
        let z = [0, 1, 6, 8, 11];
        let left = profile(&x);
        let right = [profile(&y), profile(&z)];
        let legacy = Discovery::new(&[left], 5, &right, 5).unwrap();
        assert_eq!(legacy.candidates().count_ones(), 2);
        let mut d = Discovery::new_with_squares(
            &[left],
            5,
            &right,
            5,
            &[Some(sum_squares(&x))],
            &[Some(sum_squares(&y)), Some(sum_squares(&z))],
        )
        .unwrap();
        assert_eq!(d.candidates().count_ones(), 1);
        assert_eq!(d.infer(), Err(Error::Incomplete));
        assert!(d.observe(0, 0, false, 0).is_err());
        d.observe(0, 1, false, 5).unwrap();
        assert_eq!(d.infer(), Ok((0, 1, false)));
    }

    #[test]
    fn bounded_and_rational_squares_are_exact_at_extremes() {
        // Coprime coefficients near 2*KEY_BOUND make cross products
        // overflow i128 on decoys, but the division identity remains exact.
        let x = [-KEY_BOUND, -2, 2, KEY_BOUND];
        let y = [-KEY_BOUND, -2, 1, KEY_BOUND - 1];
        let coprime = candidate(profile(&x), profile(&y), 4, false).unwrap();
        assert_eq!((coprime.p, coprime.q), (2 * KEY_BOUND - 1, 2 * KEY_BOUND));
        assert!(candidate_with_squares(
            profile(&x),
            profile(&y),
            4,
            false,
            Some(sum_squares(&x)),
            Some(sum_squares(&y))
        )
        .is_none());
        let x = [-KEY_BOUND, -2, 4, 12];
        let y = x.map(|x| -x / 2 + 7);
        let l = profile(&x);
        let r = profile(&y);
        assert_eq!(
            candidate_with_squares(l, r, 4, true, Some(sum_squares(&x)), Some(sum_squares(&y))),
            Some(Law { p: -1, b: 14, q: 2 })
        );
        assert_eq!(
            candidate_with_squares(l, r, 4, true, None, Some(sum_squares(&y))),
            Some(Law { p: -1, b: 14, q: 2 })
        );
        assert!(
            Discovery::new_with_squares(&[l], 4, &[r], 4, &[Some(i128::MAX)], &[None]).is_err()
        );
        assert!(Discovery::new_with_squares(&[l], 4, &[r], 4, &[], &[None]).is_err());
        // At the population cap, centered moments stay representable.
        let n = POPULATION_BOUND;
        let full = Profile {
            present: n,
            distinct: n,
            min: -KEY_BOUND,
            max: KEY_BOUND,
            sum: 0,
        };
        let full_rhs = Profile {
            max: KEY_BOUND - 1,
            min: -KEY_BOUND + 1,
            ..full
        };
        let s = KEY_BOUND * KEY_BOUND * (n as i128);
        assert!(Discovery::new_with_squares(
            &[full],
            n,
            &[full_rhs],
            n,
            &[Some(s)],
            &[Some(s - 2 * KEY_BOUND * n as i128 + n as i128)]
        )
        .is_ok());
    }

    #[test]
    fn bounded_rational_reverse_nonunique_and_contradiction() {
        let xs = [-KEY_BOUND, -2, 4, 12];
        let ys = xs.map(|x| -x / 2 + 7);
        let law = candidate(profile(&xs), profile(&ys), 4, true).unwrap();
        assert_eq!(law, Law { p: -1, b: 14, q: 2 });
        let mut invalid = profile(&xs);
        invalid.distinct -= 1;
        assert!(candidate(invalid, profile(&ys), 4, true).is_none());
        let mut invalid = profile(&xs);
        invalid.min = -KEY_BOUND - 1;
        assert!(Discovery::new(&[invalid], 4, &[profile(&ys)], 4).is_err());
        let mut d = Discovery::new(&[profile(&xs)], 4, &[profile(&ys)], 4).unwrap();
        assert_eq!(d.infer(), Err(Error::Incomplete));
        d.observe(0, 0, true, 3).unwrap();
        assert_eq!(d.infer(), Err(Error::NoMatch));
    }
}
