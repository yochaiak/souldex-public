//! An exact acquired relation over paired integer observations.
//!
//! This learner has a supplied affine hypothesis family. It discovers the
//! coefficients from observations, and accepts a law only when every input
//! pair satisfies it. Neither the WEAK replay nor an application supplies
//! the coefficients. All arithmetic is checked and refusal is atomic.

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Error {
    Insufficient,
    Underdetermined,
    Inconsistent,
    Overflow,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct Moments {
    count: u64,
    sum_x: i128,
    sum_y: i128,
    sum_xx: i128,
    sum_xy: i128,
    sum_yy: i128,
}

impl Moments {
    /// Import exact, independently established sums of the same pairs.
    /// This cannot authenticate an external summary. Its caller must check
    /// the complete input population and the provenance of each sum.
    pub const fn from_sums(
        count: u64,
        sum_x: i128,
        sum_y: i128,
        sum_xx: i128,
        sum_xy: i128,
        sum_yy: i128,
    ) -> Self {
        Self {
            count,
            sum_x,
            sum_y,
            sum_xx,
            sum_xy,
            sum_yy,
        }
    }

    /// Accept another paired observation without retaining its raw values.
    pub fn push(&mut self, x: i128, y: i128) -> Result<(), Error> {
        let next = Self {
            count: self.count.checked_add(1).ok_or(Error::Overflow)?,
            sum_x: add(self.sum_x, x)?,
            sum_y: add(self.sum_y, y)?,
            sum_xx: add(self.sum_xx, mul(x, x)?)?,
            sum_xy: add(self.sum_xy, mul(x, y)?)?,
            sum_yy: add(self.sum_yy, mul(y, y)?)?,
        };
        *self = next;
        Ok(())
    }

    /// Fit and certify the whole paired population, without regression
    /// rounding or a tolerance. Distinct input values are required.
    pub fn infer(&self) -> Result<Law, Error> {
        if self.count < 3 {
            return Err(Error::Insufficient);
        }
        if self.sum_xx < 0 || self.sum_yy < 0 {
            return Err(Error::Inconsistent);
        }
        let n = i128::from(self.count);
        let d = sub(mul(n, self.sum_xx)?, mul(self.sum_x, self.sum_x)?)?;
        let c = sub(mul(n, self.sum_xy)?, mul(self.sum_x, self.sum_y)?)?;
        let e = sub(mul(n, self.sum_yy)?, mul(self.sum_y, self.sum_y)?)?;
        if d < 0 || e < 0 {
            return Err(Error::Inconsistent);
        }
        if d == 0 {
            return Err(if c == 0 && e == 0 {
                Error::Underdetermined
            } else {
                Error::Inconsistent
            });
        }

        // Cauchy–Schwarz equality D*E=C² is exactly the zero residual
        // test for a nonconstant X. Compare reduced ratios instead of
        // multiplying large covariance numerators.
        let magnitude = c.unsigned_abs();
        if magnitude == 0 {
            if e != 0 {
                return Err(Error::Inconsistent);
            }
        } else if reduced(magnitude, d as u128) != reduced(e as u128, magnitude) {
            return Err(Error::Inconsistent);
        }

        // Reduce the slope before deriving the intercept. Store one
        // common positive denominator for exact evaluation and checking.
        let g = gcd(magnitude, d as u128) as i128;
        let slope = c / g;
        let denominator = d / g;
        let offset = sub(mul(self.sum_y, denominator)?, mul(slope, self.sum_x)?)?;
        let mut law = Law {
            multiplier: mul(n, slope)?,
            offset,
            denominator: mul(n, denominator)?,
        };
        let divisor = gcd(
            gcd(law.multiplier.unsigned_abs(), law.offset.unsigned_abs()),
            law.denominator as u128,
        ) as i128;
        law.multiplier /= divisor;
        law.offset /= divisor;
        law.denominator /= divisor;
        Ok(law)
    }
}

/// The acquired operation y = (multiplier*x + offset)/denominator.
/// A law certifies the observation population, not any future sample.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Law {
    multiplier: i128,
    offset: i128,
    denominator: i128,
}

impl Law {
    pub fn coefficients(&self) -> (i128, i128, i128) {
        (self.multiplier, self.offset, self.denominator)
    }

    /// Evaluate the learned operation, as a reduced numerator and positive
    /// denominator. This is a conditional mathematical prediction.
    pub fn evaluate(&self, x: i128) -> Result<(i128, i128), Error> {
        let numerator = add(mul(self.multiplier, x)?, self.offset)?;
        let divisor = gcd(numerator.unsigned_abs(), self.denominator as u128) as i128;
        Ok((numerator / divisor, self.denominator / divisor))
    }

    /// Check a new observation without changing the acquired law.
    pub fn matches(&self, x: i128, y: i128) -> Result<bool, Error> {
        Ok(self.evaluate(x)? == (y, 1))
    }
}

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

fn reduced(n: u128, d: u128) -> (u128, u128) {
    let divisor = gcd(n, d);
    (n / divisor, d / divisor)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn moments(rows: &[(i128, i128)]) -> Moments {
        let mut result = Moments::default();
        for &(x, y) in rows {
            result.push(x, y).unwrap();
        }
        result
    }

    #[test]
    fn learns_nonintegral_and_negative_ratios_without_retaining_rows() {
        let law = moments(&[(-3, 5), (1, -1), (3, -4), (7, -10)])
            .infer()
            .unwrap();
        assert_eq!(law.coefficients(), (-3, 1, 2));
        assert_eq!(law.evaluate(12).unwrap(), (-35, 2));
        assert_eq!(law.matches(9, -13), Ok(true));
        assert_eq!(law.matches(9, 13), Ok(false));

        let law = moments(&[(1, 2), (4, 3), (7, 4)]).infer().unwrap();
        assert_eq!(law.coefficients(), (1, 5, 3));
        assert_eq!(law.evaluate(-2).unwrap(), (1, 1));

        assert_eq!(
            moments(&[(-5, 7), (0, 7), (5, 7)])
                .infer()
                .unwrap()
                .coefficients(),
            (0, 7, 1)
        );
    }

    #[test]
    fn incomplete_ambiguous_inconsistent_and_overflow_refuse() {
        assert_eq!(moments(&[(1, 2), (3, 4)]).infer(), Err(Error::Insufficient));
        assert_eq!(
            moments(&[(1, 1), (1, 1), (1, 1)]).infer(),
            Err(Error::Underdetermined)
        );
        assert_eq!(
            moments(&[(1, 1), (1, 2), (1, 1)]).infer(),
            Err(Error::Inconsistent)
        );
        assert_eq!(
            moments(&[(1, 1), (2, 4), (3, 9)]).infer(),
            Err(Error::Inconsistent)
        );
        assert_eq!(
            moments(&[(1, 1), (1, 2), (2, 2)]).infer(),
            Err(Error::Inconsistent)
        );
        assert_eq!(
            Moments::from_sums(3, 99, 0, 1, 0, 0).infer(),
            Err(Error::Inconsistent)
        );
        assert_eq!(
            Moments::from_sums(3, 0, 0, -1, 0, 0).infer(),
            Err(Error::Inconsistent)
        );
        let mut state = moments(&[(1, 1), (2, 2), (3, 3)]);
        let original = state;
        assert_eq!(state.push(i128::MAX, 1), Err(Error::Overflow));
        assert_eq!(state, original);
        let law = moments(&[(1, 2), (2, 4), (3, 6)]).infer().unwrap();
        assert_eq!(law.evaluate(i128::MAX), Err(Error::Overflow));
    }

    #[test]
    fn large_exact_values_preserve_integer_precision_and_bounded_state() {
        let first = 900_719_925_474_099_300_i128;
        let rows = [first, first + 3, first + 6].map(|x| (x, 2 * x + 17));
        let law = moments(&rows).infer().unwrap();
        assert_eq!(law.coefficients(), (2, 17, 1));
        assert_eq!(law.evaluate(first + 99), Ok((2 * (first + 99) + 17, 1)));
        assert!(core::mem::size_of::<Moments>() <= 96);
        assert!(core::mem::size_of::<Law>() <= 48);
    }

    #[test]
    fn exact_line_test_matches_an_independent_pairwise_cross_product() {
        // A complete finite grid, independently using two distinct X
        // values and checking the third observation by cross product.
        for y0 in -6..=6 {
            for y1 in -6..=6 {
                for y2 in -6..=6 {
                    let rows = [(-2, y0), (1, y1), (5, y2)];
                    let expected = 3 * (y2 - y0) == 7 * (y1 - y0);
                    let actual = moments(&rows).infer();
                    assert_eq!(actual.is_ok(), expected);
                    if let Ok(law) = actual {
                        for (x, y) in rows {
                            assert_eq!(law.matches(x, y), Ok(true));
                        }
                    }
                }
            }
        }
    }
}
