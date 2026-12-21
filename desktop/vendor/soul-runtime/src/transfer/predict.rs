use super::{ROWS, UNKNOWN};
pub(super) struct Basis {
    allowed: u128,
    pivots: [u128; ROWS],
    outputs: u128,
    pub rank: u8,
    pub valid: bool,
}
impl Basis {
    pub fn new(orders: u8) -> Self {
        let mut allowed = 1;
        for i in 1..ROWS {
            if orders & (1 << i.count_ones()) != 0 {
                allowed |= 1u128 << i
            }
        }
        Self {
            allowed,
            pivots: [0; ROWS],
            outputs: 0,
            rank: 0,
            valid: true,
        }
    }
    fn reduce(&self, x: u8, mut y: u8) -> (u128, u8) {
        // All monomials whose variables are a subset of this input.
        let mut row = 1u128;
        let mut mask = x;
        while mask != 0 {
            row |= row << (1 << mask.trailing_zeros());
            mask &= mask - 1
        }
        row &= self.allowed;
        while row != 0 {
            let p = row.trailing_zeros() as usize;
            let old = self.pivots[p];
            if old == 0 {
                break;
            }
            row ^= old;
            y ^= ((self.outputs >> p) & 1) as u8;
        }
        (row, y)
    }
    pub fn insert(&mut self, x: u8, y: u8) {
        if !self.valid {
            return;
        }
        let (row, z) = self.reduce(x, y);
        if row == 0 {
            self.valid = z == 0;
            return;
        }
        let p = row.trailing_zeros() as usize;
        self.pivots[p] = row;
        self.outputs |= (z as u128) << p;
        self.rank += 1;
    }
    pub fn predict(&self, x: u8) -> u8 {
        let (row, z) = self.reduce(x, 0);
        if row == 0 {
            z
        } else {
            UNKNOWN
        }
    }
}
