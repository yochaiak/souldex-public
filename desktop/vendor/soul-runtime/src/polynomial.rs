//! Exact minimum-degree discovery within the supplied polynomial family
//! of degree <= 2. Four distinct inputs are required for finite-population
//! certification; an unseen-input evaluation is conditional.
use crate::affine::Error;

mod projective;
pub use projective::{ProjectiveError, ProjectiveLaw, ProjectiveLearner};

fn add(a: i128, b: i128) -> Result<i128, Error> {
    a.checked_add(b).ok_or(Error::Overflow)
}
fn sub(a: i128, b: i128) -> Result<i128, Error> {
    a.checked_sub(b).ok_or(Error::Overflow)
}
fn mul(a: i128, b: i128) -> Result<i128, Error> {
    a.checked_mul(b).ok_or(Error::Overflow)
}
fn gcd(mut a: u128, mut b: u128) -> u128 {
    while b != 0 {
        (a, b) = (b, a % b);
    }
    a
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct Fraction {
    n: i128,
    d: i128,
}
impl Fraction {
    const fn integer(n: i128) -> Self {
        Self { n, d: 1 }
    }
    fn new(mut n: i128, mut d: i128) -> Result<Self, Error> {
        if d == 0 {
            return Err(Error::Underdetermined);
        }
        // Reduce magnitude before sign normalization (including i128::MIN).
        let divisor = gcd(n.unsigned_abs(), d.unsigned_abs());
        if divisor == 1 << 127 {
            return Ok(Self::integer(if n == 0 { 0 } else { 1 }));
        }
        n /= divisor as i128;
        d /= divisor as i128;
        if d < 0 {
            n = n.checked_neg().ok_or(Error::Overflow)?;
            d = d.checked_neg().ok_or(Error::Overflow)?;
        }
        Ok(Self { n, d })
    }
    fn sum(self, rhs: Self, subtract: bool) -> Result<Self, Error> {
        let g = gcd(self.d as u128, rhs.d as u128) as i128;
        let a = mul(self.n, rhs.d / g)?;
        let b = mul(rhs.n, self.d / g)?;
        Self::new(
            if subtract { sub(a, b)? } else { add(a, b)? },
            mul(self.d, rhs.d / g)?,
        )
    }
    fn scale(self, factor: i128) -> Result<Self, Error> {
        let g = gcd(factor.unsigned_abs(), self.d as u128) as i128;
        Self::new(mul(self.n, factor / g)?, self.d / g)
    }
    fn divided_by(self, divisor: i128) -> Result<Self, Error> {
        let g = gcd(self.n.unsigned_abs(), divisor.unsigned_abs());
        if g == 0 || divisor == 0 {
            return Err(Error::Underdetermined);
        }
        if g == 1 << 127 {
            return Ok(Self {
                n: if self.n == 0 { 0 } else { 1 },
                d: if self.n == 0 { 1 } else { self.d },
            });
        }
        Self::new(self.n / g as i128, mul(self.d, divisor / g as i128)?)
    }
}

/// Canonical operation y=(a*x*x + b*x + c)/d (positive denominator).
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Law {
    coefficients: [i128; 4],
}
impl Law {
    fn from_terms(terms: [Fraction; 3]) -> Result<Self, Error> {
        let mut denominator = 1;
        for term in terms {
            let g = gcd(denominator as u128, term.d as u128) as i128;
            denominator = mul(denominator / g, term.d)?;
        }
        let [a, b, c] = terms;
        Ok(Self {
            coefficients: [
                mul(a.n, denominator / a.d)?,
                mul(b.n, denominator / b.d)?,
                mul(c.n, denominator / c.d)?,
                denominator,
            ],
        })
    }
    pub const fn coefficients(&self) -> [i128; 4] {
        self.coefficients
    }
    pub const fn degree(&self) -> u8 {
        let [a, b, _, _] = self.coefficients;
        if a != 0 {
            2
        } else if b != 0 {
            1
        } else {
            0
        }
    }
    pub fn evaluate(&self, x: i128) -> Result<(i128, i128), Error> {
        let [a, b, c, d] = self.coefficients;
        let value = Fraction::new(add(mul(add(mul(a, x)?, b)?, x)?, c)?, d)?;
        Ok((value.n, value.d))
    }
    pub fn matches(&self, x: i128, y: i128) -> Result<bool, Error> {
        Ok(self.evaluate(x)? == (y, 1))
    }
}

/// Streaming candidate and exact certificate for accepted observations.
/// A refused observation is explicitly returned; the state remains atomic.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct Learner {
    anchors: [(i128, i128); 3],
    distinct: u8,
    supported: bool,
    law: Option<Law>,
}
impl Learner {
    pub fn push(&mut self, x: i128, y: i128) -> Result<(), Error> {
        if let Some(&(_, prior)) = self.anchors[..self.distinct as usize]
            .iter()
            .find(|(p, _)| *p == x)
        {
            return if y == prior {
                Ok(())
            } else {
                Err(Error::Inconsistent)
            };
        }
        if self.distinct == 3 {
            // Three distinct pairs fix the maximal family. An additional
            // distinct witness is mandatory, and every later pair must match.
            if !self.law.ok_or(Error::Insufficient)?.matches(x, y)? {
                return Err(Error::Inconsistent);
            }
            self.supported = true;
            return Ok(());
        }
        let mut next = *self;
        next.anchors[self.distinct as usize] = (x, y);
        next.distinct += 1;
        let zero = Fraction::integer(0);
        let [(x0, y0), (x1, y1), (x2, y2)] = next.anchors;
        let law = match next.distinct {
            1 => Law::from_terms([zero, zero, Fraction::integer(y0)])?,
            2 => {
                let slope = Fraction::new(sub(y1, y0)?, sub(x1, x0)?)?;
                Law::from_terms([
                    zero,
                    slope,
                    Fraction::integer(y0).sum(slope.scale(x0)?, true)?,
                ])?
            }
            _ => {
                let prior = self.law.ok_or(Error::Insufficient)?;
                if prior.matches(x2, y2)? {
                    prior
                } else {
                    // Newton divided differences require no prechosen degree
                    // or supplied coefficient. Expand only the acquired law.
                    let first = Fraction::new(sub(y1, y0)?, sub(x1, x0)?)?;
                    let second = Fraction::new(sub(y2, y1)?, sub(x2, x1)?)?;
                    let a = second.sum(first, true)?.divided_by(sub(x2, x0)?)?;
                    let b = first.sum(a.scale(x0)?, true)?.sum(a.scale(x1)?, true)?;
                    let c = Fraction::integer(y0)
                        .sum(first.scale(x0)?, true)?
                        .sum(a.scale(x0)?.scale(x1)?, false)?;
                    Law::from_terms([a, b, c])?
                }
            }
        };
        next.law = Some(law);
        *self = next;
        Ok(())
    }
    /// Provisional degree for observability. It is not certified evidence.
    pub fn candidate_degree(&self) -> Option<u8> {
        self.law.map(|law| law.degree())
    }
    pub fn infer(&self) -> Result<Law, Error> {
        if !self.supported {
            return Err(Error::Insufficient);
        }
        self.law.ok_or(Error::Insufficient)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn learn(rows: &[(i128, i128)]) -> Result<Law, Error> {
        let mut state = Learner::default();
        for &(x, y) in rows {
            state.push(x, y)?;
        }
        state.infer()
    }
    #[test]
    fn discovers_degree_and_revises_provisional_candidates() {
        let mut state = Learner::default();
        for (x, y, degree) in [(0, 3, 0), (2, 3, 0), (4, 11, 2), (6, 27, 2)] {
            state.push(x, y).unwrap();
            assert_eq!(state.candidate_degree(), Some(degree));
            if x < 6 {
                assert_eq!(state.infer(), Err(Error::Insufficient));
            }
        }
        let law = state.infer().unwrap();
        assert_eq!(law.coefficients(), [1, -2, 3, 1]);
        assert_eq!(law.evaluate(-7), Ok((66, 1)));
        assert_eq!(
            learn(&[(-2, 7), (0, 7), (3, 7), (8, 7)])
                .unwrap()
                .coefficients(),
            [0, 0, 7, 1]
        );
        assert_eq!(
            learn(&[(-3, 5), (1, -1), (3, -4), (7, -10)])
                .unwrap()
                .coefficients(),
            [0, -3, 1, 2]
        );
        let rational = learn(&[(-3, 3), (0, 0), (3, -3), (6, -6)]).unwrap();
        assert_eq!(rational.degree(), 1);
        let quadratic = learn(&[(-3, 2), (0, 1), (3, 2), (6, 5)]).unwrap();
        assert_eq!(quadratic.coefficients(), [1, 0, 9, 9]);
        assert_eq!(quadratic.evaluate(1), Ok((10, 9)));
        let negative = learn(&[(-2, -4), (0, 0), (3, -9), (6, -36)]).unwrap();
        assert_eq!(negative.coefficients(), [-1, 0, 0, 1]);
    }
    #[test]
    fn insufficient_contradictory_and_overflow_states_are_explicit() {
        assert_eq!(
            learn(&[(0, 0), (1, 1), (2, 4), (2, 4)]),
            Err(Error::Insufficient)
        );
        assert_eq!(
            learn(&[(0, 0), (1, 1), (2, 8), (3, 27)]),
            Err(Error::Inconsistent)
        );
        assert_eq!(
            learn(&[(0, 0), (1, 1), (1, 9), (2, 4)]),
            Err(Error::Inconsistent)
        );
        let mut state = Learner::default();
        for x in 0..4 {
            state.push(x, x * x).unwrap();
        }
        let previous = state;
        assert_eq!(state.push(9, 80), Err(Error::Inconsistent));
        assert_eq!(state, previous);
        assert_eq!(state.push(i128::MAX, 2), Err(Error::Overflow));
        assert_eq!(state, previous);
        assert_eq!(
            state.infer().unwrap().evaluate(i128::MAX),
            Err(Error::Overflow)
        );
        let base = 9_007_199_254_740_993_i128;
        let rows = [base, base + 1, base + 2, base + 3].map(|x| (x, 2 * x + 17));
        let law = learn(&rows).unwrap();
        assert_eq!(law.coefficients(), [0, 2, 17, 1]);
        assert_eq!(law.evaluate(base + 9), Ok((2 * (base + 9) + 17, 1)));
        assert!(core::mem::size_of::<Learner>() <= 192);
    }
    #[test]
    fn finite_grid_matches_independent_third_difference_and_minimum_degree() {
        for a in -5..=5 {
            for b in -5..=5 {
                for c in -5..=5 {
                    for d in -5..=5 {
                        let rows = [(0, a), (1, b), (2, c), (3, d)];
                        let result = learn(&rows);
                        let valid = d - 3 * c + 3 * b - a == 0;
                        assert_eq!(result.is_ok(), valid, "{rows:?}");
                        if let Ok(law) = result {
                            let degree = if c - 2 * b + a != 0 {
                                2
                            } else if b - a != 0 {
                                1
                            } else {
                                0
                            };
                            assert_eq!(law.degree(), degree);
                            for (x, y) in rows {
                                assert!(law.matches(x, y).unwrap());
                            }
                            let p = 2 * a + 2 * (b - a) * 4 + (c - 2 * b + a) * 4 * 3;
                            let (n, q) = law.evaluate(4).unwrap();
                            assert_eq!(2 * n, p * q);
                        }
                    }
                }
            }
        }
    }
}
