//! Exact SOUL WEAK replay of at most sixteen observations per channel.
//! No file, model, routing policy or application state enters this library.
//!
//! Context drives are signed eighths, scope drives are signed four-thirds.
//! After step k, the resident denominators divide d*4^k and d*4^(k+1),
//! respectively, where d is 8 or 3. See docs/SOUL-RUNTIME.md for the proof.
#![no_std]
#![forbid(unsafe_code)]

pub mod affine;
pub mod affine_keys;
pub mod polynomial;
pub mod relations;
pub mod robust;

/// Maximum number of accepted pulses in one independent replay.
pub const STEPS: usize = 16;
const UNIT: i128 = 1 << (2 * (STEPS + 1));

/// A rejected step leaves the channel unchanged.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Error {
    InvalidPulse,
    Full,
    Invariant,
}

/// A fresh context channel has two stationary residents.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct Context(Readout);

impl Context {
    /// Divide signed spin numerators by this denominator.
    pub const SCALE: i128 = 8 * UNIT;
    /// Divide all four energy numerators by this denominator.
    pub const ENERGY_SCALE: i128 = 2 * Self::SCALE * Self::SCALE;

    /// Apply a nonzero signed pulse of magnitude 1 through 16 in eighths.
    pub fn push(&mut self, pulse: i8) -> Result<(), Error> {
        if pulse == 0 || !(-16..=16).contains(&pulse) {
            return Err(Error::InvalidPulse);
        }
        self.0.step(pulse, Self::SCALE)
    }

    /// Borrow the checked state without allocating or copying it.
    pub fn readout(&self) -> &Readout {
        &self.0
    }
}

/// An independent scope channel accepts only binary outcomes.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct Scope(Readout);

impl Scope {
    /// Divide signed spin numerators by this denominator.
    pub const SCALE: i128 = 3 * UNIT;
    /// Divide all four energy numerators by this denominator.
    pub const ENERGY_SCALE: i128 = 2 * Self::SCALE * Self::SCALE;

    /// Apply +4/3 for a positive observation and −4/3 otherwise.
    pub fn push(&mut self, positive: bool) -> Result<(), Error> {
        self.0.step(if positive { 4 } else { -4 }, Self::SCALE)
    }

    /// Borrow the checked state without allocating or copying it.
    pub fn readout(&self) -> &Readout {
        &self.0
    }
}

/// Integer numerators for the enclosing channel's SCALE and ENERGY_SCALE.
/// Only the two bounded push methods can advance a channel.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct Readout {
    first: i64,
    second: i64,
    heat: i128,
    discarded: i128,
    // Drives are integer multiples of UNIT. Store the sum of the squared
    // input numerators in at most 16 * 16² = 4096 units.
    supplied_units: u16,
    observations: u8,
    nonlinear: u8,
    // Sticky across a channel. Even one wider input invalidates the
    // narrow-input induction for the rest of its lifetime.
    wide: bool,
}

impl Readout {
    pub fn first(&self) -> i128 {
        self.first.into()
    }
    pub fn second(&self) -> i128 {
        self.second.into()
    }
    pub fn heat(&self) -> i128 {
        self.heat
    }
    pub fn supplied(&self) -> i128 {
        i128::from(self.supplied_units) * UNIT * UNIT
    }
    pub fn discarded(&self) -> i128 {
        self.discarded
    }
    pub fn remaining(&self) -> i128 {
        self.first() * self.first() + self.second() * self.second()
    }
    pub fn observations(&self) -> usize {
        self.observations.into()
    }
    /// Contacts with slip strictly greater than 4/3.
    pub fn nonlinear(&self) -> usize {
        self.nonlinear.into()
    }

    fn step(&mut self, pulse: i8, scale: i128) -> Result<(), Error> {
        if self.observations() >= STEPS {
            return Err(Error::Full);
        }
        let drive = i128::from(pulse) * UNIT;
        let (carrier, first, h1, n1) = contact(drive, self.first(), scale)?;
        let wide = self.wide || drive.abs() > scale;
        let (spent, second, h2, n2) = if wide {
            contact(carrier, self.second(), scale)?
        } else {
            // For every prefix with |drive| <= scale, |first - second|
            // stays <= scale and |carrier - second| <= 9*scale/7 < 4*scale/3.
            debug_assert!((carrier - self.second()).abs() * 7 <= 9 * scale);
            linear_contact(carrier, self.second())?
        };
        // Outputs stay in the input convex hull. Scaled spins are bounded
        // by 2^38, and total energy by 2^80. Check before committing.
        let n = u16::from(pulse.unsigned_abs());
        let next = Self {
            first: i64::try_from(first).map_err(|_| Error::Invariant)?,
            second: i64::try_from(second).map_err(|_| Error::Invariant)?,
            heat: self.heat + h1 + h2,
            supplied_units: self.supplied_units + n * n,
            discarded: self.discarded + spent * spent,
            observations: self.observations + 1,
            nonlinear: self.nonlinear + n1 as u8 + n2 as u8,
            wide,
        };
        if next.heat < 0 || next.supplied() != next.remaining() + next.heat + next.discarded {
            return Err(Error::Invariant);
        }
        *self = next;
        Ok(())
    }
}

fn linear_contact(a: i128, b: i128) -> Result<(i128, i128, i128, bool), Error> {
    let slip = a - b;
    if slip & 3 != 0 {
        return Err(Error::Invariant);
    }
    let t = 3 * (slip >> 2);
    Ok((a - t, b + t, 2 * t * (slip - t), false))
}

fn contact(a: i128, b: i128, q: i128) -> Result<(i128, i128, i128, bool), Error> {
    let slip = a - b;
    let s = slip.abs();
    let nonlinear = 3 * s > 4 * q;
    let t = if 7 * s <= 12 * q {
        // A future change that violates the quarter grid must never round.
        if s % 4 != 0 {
            return Err(Error::Invariant);
        }
        let x = 3 * (s / 4);
        if nonlinear {
            2 * q - x
        } else {
            x
        }
    } else {
        (s - q).min(q)
    } * slip.signum();
    Ok((a - t, b + t, 2 * t * (slip - t), nonlinear))
}

#[cfg(test)]
mod tests {
    use super::*;
    const CONTEXT: i128 = Context::SCALE;
    const SCOPE: i128 = Scope::SCALE;

    #[test]
    fn rejected_steps_are_atomic_for_both_channels() {
        let mut context = Context::default();
        let mut scope = Scope::default();
        assert_eq!(scope.readout().supplied(), 0);
        for k in 0..STEPS {
            let before = context;
            for n in i8::MIN..=i8::MAX {
                if n == 0 || n.unsigned_abs() > 16 {
                    assert_eq!(context.push(n), Err(Error::InvalidPulse));
                    assert_eq!(context, before);
                }
            }
            context.push(16).unwrap();
            scope.push(k % 2 == 1).unwrap();
        }
        let full = (context, scope);
        assert_eq!(context.push(-1), Err(Error::Full));
        assert_eq!(scope.push(true), Err(Error::Full));
        assert_eq!((context, scope), full);
        assert_eq!(context.readout().observations(), 16);
        assert_eq!(context.readout().supplied(), 1 << 80);
        assert_eq!(context.readout().nonlinear(), 1);
        assert_eq!(scope.readout().observations(), 16);
        assert_eq!(scope.readout().supplied() * 9, 128 * Scope::ENERGY_SCALE);
    }

    #[test]
    fn bounded_state_size() {
        assert!(core::mem::size_of::<Context>() <= 64);
        assert!(core::mem::size_of::<Scope>() <= 64);
    }

    // Independent integer oracle. At each step enlarge both denominators by
    // four. Compute outgoing spins directly on each affine segment and derive
    // heat by energy difference, never using the production contact.
    fn affine(a: i128, b: i128, d: i128) -> (i128, i128) {
        if a < b {
            let (r, l) = affine(b, a, d);
            return (l, r);
        }
        let s = a - b;
        if 3 * s <= 4 * d {
            (a + 3 * b, 3 * a + b)
        } else if 7 * s <= 12 * d {
            (7 * a - 3 * b - 8 * d, 7 * b - 3 * a + 8 * d)
        } else if s <= 2 * d {
            (4 * (b + d), 4 * (a - d))
        } else {
            (4 * (a - d), 4 * (b + d))
        }
    }

    #[test]
    fn both_signs_at_every_knot_and_adjacent_slips() {
        // On this grid the exact breakpoints 4/3, 12/7 and 2 are present.
        let q = 84;
        for slip in (-4 * q..=4 * q).step_by(4) {
            let (a, b) = (slip / 2, -slip / 2);
            let (l, r, heat, curved) = contact(a, b, q).unwrap();
            assert_eq!((4 * l, 4 * r), affine(a, b, q));
            assert_eq!(curved, slip.abs() > 112);
            assert_eq!(l + r, a + b);
            assert!(heat >= 0 && l * l + r * r + heat == a * a + b * b);
            assert!(l.abs() <= a.abs() && r.abs() <= a.abs());
        }
        assert!(contact(1, 0, CONTEXT).is_err());
    }

    fn branch(mut state: Readout, q: i128, k: usize, pulse: i128) -> Readout {
        let f = UNIT >> (2 * k);
        let d = q / f;
        // At depth k the first resident lies on a grid four times as
        // coarse as the second. The next drive is on the coarser grid.
        assert_eq!(state.first() % (4 * f), 0);
        assert_eq!(state.second() % f, 0);
        let drive = pulse * UNIT;
        let (carrier, first) = affine(drive / f, state.first() / f, d);
        assert_eq!(carrier % 4, 0);
        let (spent, second) = affine(carrier / 4, state.second() / f, d);
        let expected_spent = spent * (f / 4);
        let expected_supplied = state.supplied() + drive * drive;
        let expected_discarded = state.discarded() + expected_spent * expected_spent;
        state = if q == CONTEXT {
            let mut c = Context(state);
            c.push(i8::try_from(pulse).unwrap()).unwrap();
            *c.readout()
        } else {
            let mut c = Scope(state);
            c.push(pulse > 0).unwrap();
            *c.readout()
        };
        assert_eq!(state.observations(), k);
        assert_eq!(state.first(), first * (f / 4));
        assert_eq!(state.second(), second * (f / 4));
        assert_eq!(state.supplied(), expected_supplied);
        assert_eq!(state.discarded(), expected_discarded);
        assert_eq!(
            state.heat(),
            expected_supplied - expected_discarded - state.remaining()
        );
        assert!(state.first().abs() <= 2 * q && state.second().abs() <= 2 * q);
        state
    }

    #[test]
    fn all_repair_histories_through_eight_match_full_contact() {
        fn walk(channel: Context, remaining: usize) -> usize {
            if remaining == 0 {
                return 0;
            }
            let mut count = 0;
            for n in [-8, -4, 4, 8] {
                let old = channel.readout();
                let (inbound, first, h1, nonlinear) =
                    contact(i128::from(n) * UNIT, old.first(), CONTEXT).unwrap();
                let (spent, second, h2, nonlinear2) =
                    contact(inbound, old.second(), CONTEXT).unwrap();
                assert!(!nonlinear2);
                let mut next = channel;
                next.push(n).unwrap();
                let after = next.readout();
                assert_eq!((after.first(), after.second()), (first, second));
                assert_eq!(after.heat(), old.heat() + h1 + h2);
                assert_eq!(after.discarded(), old.discarded() + spent * spent);
                assert_eq!(after.nonlinear(), old.nonlinear() + usize::from(nonlinear));
                assert!((first - second).abs() <= CONTEXT);
                count += 1 + walk(next, remaining - 1);
            }
            count
        }
        assert_eq!(walk(Context::default(), 8), 87_380);
    }

    #[test]
    fn count_linear_histories_and_preserve_lost_history_witness() {
        // A gate can forget the latest event. Never infer that event from
        // the resident spins, energy ledger or number of curved contacts.
        let mut shared = None;
        for mask in 0..8 {
            let mut channel = Context::default();
            for block in 0..3 {
                let sign = if mask & (1 << block) == 0 { 1 } else { -1 };
                for n in [-4, -4, 8, 8, -8] {
                    channel.push(sign * n).unwrap();
                }
                let r = channel.readout();
                assert_eq!((r.first(), r.second()), (0, 0));
                assert_eq!(r.nonlinear(), 2 * (block + 1));
            }
            let r = channel.readout();
            assert_eq!(*shared.get_or_insert(*r), *r);
        }

        fn count(c: Context, left: usize) -> usize {
            if c.readout().nonlinear() != 0 {
                return 0;
            }
            if left == 0 {
                return 1;
            }
            [-8, -4, 4, 8]
                .into_iter()
                .map(|n| {
                    let mut next = c;
                    next.push(n).unwrap();
                    count(next, left - 1)
                })
                .sum()
        }
        for length in 1..=8 {
            assert_eq!(
                count(Context::default(), length),
                4 * 3usize.pow(length as u32 - 1)
            );
        }
    }

    #[test]
    fn wide_history_never_returns_to_narrow_mode() {
        let mut c = Context::default();
        for pulse in [-8, 4, -7, 8] {
            c.push(pulse).unwrap();
            assert!(!c.readout().wide);
        }
        for pulse in [9, 1, 8, -6, 16, -8] {
            c.push(pulse).unwrap();
            assert!(c.readout().wide);
        }
        assert_eq!(linear_contact(2, 1), Err(Error::Invariant));
    }

    #[test]
    fn exhaustive_scope_histories_and_context_prefixes() {
        fn walk(s: Readout, q: i128, k: usize, n: usize, alphabet: &[i128]) -> usize {
            if k > n {
                return 0;
            }
            alphabet
                .iter()
                .map(|&pulse| 1 + walk(branch(s, q, k, pulse), q, k + 1, n, alphabet))
                .sum()
        }
        assert_eq!(walk(Readout::default(), SCOPE, 1, 16, &[-4, 4]), 131_070);
        let alphabet: [i128; 32] =
            core::array::from_fn(|i| i as i128 - if i < 16 { 16 } else { 15 });
        assert_eq!(walk(Readout::default(), CONTEXT, 1, 3, &alphabet), 33_824);
        // All next inputs at each depth after constant and reversing drives.
        for &start in &alphabet {
            for sign in [-1, 1] {
                let mut state = Readout::default();
                let mut drive = start;
                for k in 1..=STEPS {
                    for &n in &alphabet {
                        branch(state, CONTEXT, k, n);
                    }
                    state = branch(state, CONTEXT, k, drive);
                    drive *= sign;
                }
            }
        }
    }
}

pub mod transfer;
