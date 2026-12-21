//! Fixed seven-input Boolean experiments. No evaluator, seed or generator here.
//! Only observed interaction sizes cross histories. Profile scope is a hypothesis.
mod acquire;
mod predict;
mod profile;

use predict::Basis;
pub use profile::Profile;

pub const WIDTH: usize = 7;
pub const ROWS: usize = 1 << WIDTH;
pub const LESSONS: u8 = 9;
pub const BUDGET: u8 = 64;
pub const UNKNOWN: u8 = 2;
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Refusal {
    Incomplete,
    Invalid,
    Full,
    Duplicate,
    Locked,
    Redundant,
}

/// Training state is two scalar aggregates. Input tables are caller-owned.
#[derive(Default, Clone, Copy)]
pub struct Experience {
    count: u8,
    orders: u8,
}
impl Experience {
    pub fn count(self) -> u8 {
        self.count
    }
    pub fn orders(self) -> u8 {
        self.orders
    }
    pub fn profile(self) -> Result<Profile, Refusal> {
        if self.count != LESSONS {
            return Err(Refusal::Incomplete);
        }
        Profile::parse(&[1, WIDTH as u8, LESSONS, self.orders])
    }
    pub fn learn(&mut self, table: u128) -> Result<u8, Refusal> {
        if self.count >= LESSONS {
            return Err(Refusal::Full);
        }
        let orders = acquire::from_table(table)?;
        self.orders |= orders;
        self.count += 1;
        Ok(orders)
    }
}

/// Every independent Engine owns its training, selected profiles and reductions.
/// Changing the selection requires a reset. Reset never supplies any observation.
pub struct Engine {
    own: Experience,
    selected: [Option<Profile>; 2],
    count: u8,
    seen: u128,
    bases: [Basis; 2],
}
impl Default for Engine {
    fn default() -> Self {
        Self {
            own: Experience::default(),
            selected: [None, None],
            count: 0,
            seen: 0,
            bases: [Basis::new(0xfe), Basis::new(0xfe)],
        }
    }
}
impl Engine {
    pub fn experience(&self) -> Experience {
        self.own
    }
    pub fn learn(&mut self, table: u128) -> Result<u8, Refusal> {
        if self.seen != 0 || self.selected[0].is_some() {
            return Err(Refusal::Locked);
        }
        let mask = self.own.learn(table)?;
        if self.own.count() == LESSONS {
            self.restore()?;
        }
        Ok(mask)
    }
    fn configure(&mut self, profiles: [Option<Profile>; 2]) {
        self.selected = profiles;
        self.reset();
    }
    pub fn import(&mut self, bytes: &[u8]) -> Result<(), Refusal> {
        if self.own.count != 0 && self.own.count != LESSONS {
            return Err(Refusal::Incomplete);
        }
        if self.seen != 0 {
            return Err(Refusal::Locked);
        }
        let p = Profile::parse(bytes)?;
        self.configure([Some(p), None]);
        Ok(())
    }
    pub fn alternative(&mut self, bytes: &[u8]) -> Result<(), Refusal> {
        if self.seen != 0 {
            return Err(Refusal::Locked);
        }
        let p = Profile::parse(bytes)?;
        let first = self.selected[0].ok_or(Refusal::Incomplete)?;
        if self.selected[1].is_some() {
            return Err(Refusal::Full);
        }
        if p == first {
            return Err(Refusal::Redundant);
        }
        self.configure([Some(first), Some(p)]);
        Ok(())
    }
    pub fn restore(&mut self) -> Result<(), Refusal> {
        if self.seen != 0 {
            return Err(Refusal::Locked);
        }
        if self.own.count != 0 && self.own.count != LESSONS {
            return Err(Refusal::Incomplete);
        }
        self.configure([self.own.profile().ok(), None]);
        Ok(())
    }
    pub fn reset(&mut self) {
        self.seen = 0;
        self.count = 0;
        for (basis, p) in self.bases.iter_mut().zip(self.selected) {
            *basis = Basis::new(p.map_or(0xfe, Profile::orders))
        }
    }
    fn active(&self) -> &[Basis] {
        &self.bases[..1 + self.selected[1].is_some() as usize]
    }
    pub fn ranks(&self) -> impl Iterator<Item = u8> + '_ {
        self.active().iter().filter(|s| s.valid).map(|s| s.rank)
    }
    pub fn observe(&mut self, x: u8, y: u8) -> Result<(), Refusal> {
        if x >= ROWS as u8 || y > 1 {
            return Err(Refusal::Invalid);
        }
        if self.selected[0].is_none() && self.own.count != 0 {
            return Err(Refusal::Incomplete);
        }
        if self.count >= BUDGET {
            return Err(Refusal::Full);
        }
        if self.seen & (1u128 << x) != 0 {
            return Err(Refusal::Duplicate);
        }
        self.seen |= 1u128 << x;
        self.count += 1;
        self.bases[0].insert(x, y);
        if self.selected[1].is_some() {
            self.bases[1].insert(x, y)
        }
        Ok(())
    }
    /// Unanimity across every consistent fit of every surviving family.
    pub fn predict(&self, x: u8) -> u8 {
        if x >= ROWS as u8 {
            return UNKNOWN;
        }
        let mut result = None;
        for b in self.active().iter().filter(|b| b.valid) {
            let y = b.predict(x);
            if y == UNKNOWN || result.is_some_and(|prev| prev != y) {
                return UNKNOWN;
            }
            result = Some(y);
        }
        result.unwrap_or(UNKNOWN)
    }
}
