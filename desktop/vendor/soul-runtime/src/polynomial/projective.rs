//! Exact nondegenerate projective transformations acquired from observations.
use super::{add, gcd, mul, sub, Fraction};
use crate::affine::Error;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ProjectiveError {
    InvalidCoordinate,
    Insufficient,
    Inconsistent,
    Pole,
    Overflow,
}

impl From<Error> for ProjectiveError {
    fn from(value: Error) -> Self {
        match value {
            Error::Overflow => Self::Overflow,
            Error::Insufficient => Self::Insufficient,
            Error::Inconsistent => Self::Inconsistent,
            Error::Underdetermined => Self::InvalidCoordinate,
        }
    }
}

fn coordinate(value: (i128, i128)) -> Result<Fraction, ProjectiveError> {
    if value.1 == 0 {
        return Err(ProjectiveError::InvalidCoordinate);
    }
    Ok(Fraction::new(value.0, value.1)?)
}

fn negate(value: i128) -> Result<i128, ProjectiveError> {
    value.checked_neg().ok_or(ProjectiveError::Overflow)
}

fn dot(a: i128, b: i128, c: i128, d: i128) -> Result<i128, ProjectiveError> {
    Ok(add(mul(a, b)?, mul(c, d)?)?)
}

/// Common primitive integer scale and deterministic sign. If a coefficient is
/// i128::MIN in primitive scale, only that signed orientation is representable.
fn normalize_matrix(mut matrix: [i128; 4]) -> Result<[i128; 4], ProjectiveError> {
    let divisor = matrix
        .iter()
        .fold(0u128, |g, &value| gcd(g, value.unsigned_abs()));
    if divisor == 0 {
        return Err(ProjectiveError::Inconsistent);
    }
    for value in &mut matrix {
        if divisor == 1 << 127 {
            *value = if *value == 0 { 0 } else { -1 };
        } else {
            *value /= divisor as i128;
        }
    }
    if !matrix.contains(&i128::MIN) && matrix.iter().find(|&&v| v != 0).is_some_and(|&v| v < 0) {
        for value in &mut matrix {
            *value = negate(*value)?;
        }
    }
    Ok(matrix)
}

fn wedge(first: Fraction, second: Fraction) -> Result<i128, ProjectiveError> {
    Ok(sub(mul(first.n, second.d)?, mul(second.n, first.d)?)?)
}

// Map the first, second and third distinct projective points to 0,1,infinity.
// The wedges are nonzero, proving this transformation invertible over Q.
fn cross_ratio_matrix(points: [Fraction; 3]) -> Result<[i128; 4], ProjectiveError> {
    let [first, second, third] = points;
    let u = wedge(second, third)?;
    let v = wedge(second, first)?;
    if u == 0 || v == 0 {
        return Err(ProjectiveError::Inconsistent);
    }
    normalize_matrix([
        mul(u, first.d)?,
        negate(mul(u, first.n)?)?,
        mul(v, third.d)?,
        negate(mul(v, third.n)?)?,
    ])
}

fn adjugate([a, b, c, d]: [i128; 4]) -> Result<[i128; 4], ProjectiveError> {
    // Either common orientation denotes the same inverse. The alternative
    // allows a representable primitive off-diagonal MIN when possible.
    if let (Some(negative_b), Some(negative_c)) = (b.checked_neg(), c.checked_neg()) {
        Ok([d, negative_b, negative_c, a])
    } else {
        Ok([negate(d)?, b, c, negate(a)?])
    }
}

fn product([a, b, c, d]: [i128; 4], [e, f, g, h]: [i128; 4]) -> Result<[i128; 4], ProjectiveError> {
    normalize_matrix([
        dot(a, e, b, g)?,
        dot(a, f, b, h)?,
        dot(c, e, d, g)?,
        dot(c, f, d, h)?,
    ])
}

/// A nondegenerate acquired law y=(a*x+b)/(c*x+d), with primitive
/// integer coefficients and explicit checked rational arithmetic. The
/// underlying family is supplied. The coefficients are determined by
/// observations rather than by an application-provided target formula.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ProjectiveLaw {
    coefficients: [i128; 4],
}

impl ProjectiveLaw {
    pub const fn coefficients(&self) -> [i128; 4] {
        self.coefficients
    }

    fn from_anchors(anchors: [(Fraction, Fraction); 3]) -> Result<Self, ProjectiveError> {
        let input = cross_ratio_matrix(anchors.map(|(x, _)| x))?;
        let output = cross_ratio_matrix(anchors.map(|(_, y)| y))?;
        let law = Self {
            coefficients: product(adjugate(output)?, input)?,
        };
        // Verify all fitting points under the actual checked evaluator.
        for (input, output) in anchors {
            law.verify_pair(input, output)?;
        }
        Ok(law)
    }

    fn evaluate_fraction(&self, input: Fraction) -> Result<Fraction, ProjectiveError> {
        let [a, b, c, d] = self.coefficients;
        let numerator = dot(a, input.n, b, input.d)?;
        let denominator = dot(c, input.n, d, input.d)?;
        if denominator == 0 {
            return Err(ProjectiveError::Pole);
        }
        Ok(Fraction::new(numerator, denominator)?)
    }

    fn verify_pair(&self, input: Fraction, output: Fraction) -> Result<(), ProjectiveError> {
        match self.evaluate_fraction(input) {
            Ok(result) if result == output => Ok(()),
            Ok(_) | Err(ProjectiveError::Pole) => Err(ProjectiveError::Inconsistent),
            Err(error) => Err(error),
        }
    }

    pub fn evaluate_rational(
        &self,
        numerator: i128,
        denominator: i128,
    ) -> Result<(i128, i128), ProjectiveError> {
        let result = self.evaluate_fraction(coordinate((numerator, denominator))?)?;
        Ok((result.n, result.d))
    }
}

/// Three distinct admitted finite pairs determine an invertible law; a
/// fourth distinct verified current input is mandatory before inference.
/// Successful evidence is finite and conditional. An inconsistent or
/// unrepresentable new observation leaves the previous accepted state atomic;
/// the host is responsible for invalidating current applicability on conflict.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ProjectiveLearner {
    anchors: [(Fraction, Fraction); 3],
    distinct: usize,
    supported: bool,
    law: Option<ProjectiveLaw>,
}

impl Default for ProjectiveLearner {
    fn default() -> Self {
        let zero = Fraction::integer(0);
        Self {
            anchors: [(zero, zero); 3],
            distinct: 0,
            supported: false,
            law: None,
        }
    }
}

impl ProjectiveLearner {
    pub fn push(
        &mut self,
        input: (i128, i128),
        output: (i128, i128),
    ) -> Result<(), ProjectiveError> {
        let input = coordinate(input)?;
        let output = coordinate(output)?;
        for &(prior_input, prior_output) in &self.anchors[..self.distinct] {
            if prior_input == input {
                return if prior_output == output {
                    Ok(())
                } else {
                    Err(ProjectiveError::Inconsistent)
                };
            }
            if prior_output == output {
                return Err(ProjectiveError::Inconsistent);
            }
        }
        if let Some(law) = self.law {
            law.verify_pair(input, output)?;
            self.supported = true;
            return Ok(());
        }
        let mut next = *self;
        next.anchors[next.distinct] = (input, output);
        next.distinct += 1;
        if next.distinct == next.anchors.len() {
            next.law = Some(ProjectiveLaw::from_anchors(next.anchors)?);
        }
        *self = next;
        Ok(())
    }

    pub fn infer(&self) -> Result<ProjectiveLaw, ProjectiveError> {
        if !self.supported {
            return Err(ProjectiveError::Insufficient);
        }
        self.law.ok_or(ProjectiveError::Insufficient)
    }
}
