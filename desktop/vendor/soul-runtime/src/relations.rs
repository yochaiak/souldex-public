//! Model-free discovery of a unique, full observed key correspondence.
//! The supplied family is one complete scalar key per relation. Field names,
//! raw values, source identity and access authority remain with the caller.
pub const MAX_COLUMNS: usize = 8;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Profile {
    pub present: u64,
    pub distinct: u64,
    /// Opaque exact type/domain-endpoint equivalence class. Equality of
    /// classes is necessary but not sufficient for full domain equality.
    pub signature: u16,
}
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Error {
    Invalid,
    Incomplete,
    NoMatch,
    Ambiguous,
}
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct Discovery {
    population: u64,
    candidates: u64,
    checked: u64,
    matching: u64,
}

impl Discovery {
    pub fn new(
        left: &[Profile],
        left_rows: u64,
        right: &[Profile],
        right_rows: u64,
    ) -> Result<Self, Error> {
        if left.is_empty()
            || right.is_empty()
            || left.len() > MAX_COLUMNS
            || right.len() > MAX_COLUMNS
            || left
                .iter()
                .any(|p| p.present > left_rows || p.distinct > p.present || p.signature == 0)
            || right
                .iter()
                .any(|p| p.present > right_rows || p.distinct > p.present || p.signature == 0)
        {
            return Err(Error::Invalid);
        }
        let mut candidates = 0;
        // Require independent distinct observations; a single common value
        // cannot establish a usable relational vocabulary.
        if left_rows >= 2 && left_rows == right_rows {
            for (i, l) in left.iter().enumerate() {
                if l.present != left_rows || l.distinct != left_rows {
                    continue;
                }
                for (j, r) in right.iter().enumerate() {
                    if r.present == right_rows
                        && r.distinct == right_rows
                        && l.signature == r.signature
                    {
                        candidates |= 1 << (i * MAX_COLUMNS + j);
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
    /// Bit i*8+j requests a complete, independent exact overlap check.
    pub const fn pending(&self) -> u64 {
        self.candidates & !self.checked
    }
    pub const fn candidates(&self) -> u64 {
        self.candidates
    }
    pub const fn matching(&self) -> u64 {
        self.matching
    }
    pub fn observe(&mut self, left: usize, right: usize, overlap: u64) -> Result<(), Error> {
        if left >= MAX_COLUMNS || right >= MAX_COLUMNS || overlap > self.population {
            return Err(Error::Invalid);
        }
        let bit = 1 << (left * MAX_COLUMNS + right);
        if self.pending() & bit == 0 {
            return Err(Error::Invalid);
        }
        self.checked |= bit;
        if overlap == self.population {
            self.matching |= bit;
        }
        Ok(())
    }
    /// Requires every candidate to be resolved. A unique exact matching
    /// domain is structural evidence about observed rows, not semantics.
    pub fn infer(&self) -> Result<(usize, usize), Error> {
        if self.pending() != 0 {
            return Err(Error::Incomplete);
        }
        match self.matching.count_ones() {
            0 => Err(Error::NoMatch),
            1 => {
                let i = self.matching.trailing_zeros() as usize;
                Ok((i / MAX_COLUMNS, i % MAX_COLUMNS))
            }
            _ => Err(Error::Ambiguous),
        }
    }
}

/// Two-component candidate search following a complete negative scalar-key
/// search. A bijective tuple correspondence has matching component marginals.
/// A unique component would itself have been a scalar correspondence.
pub const MAX_COMPOSITE_MAPPINGS: usize = 28 * 56;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CompositeDiscovery {
    population: u64,
    mapped: [u64; 64],
    required: [u64; 2],
    unique: [u64; 2],
    checked_tuples: [u64; 2],
    checked: [u64; 64],
    matching: [u64; 64],
}

fn canonical_pair(a: usize, b: usize) -> usize {
    a.min(b) * MAX_COLUMNS + a.max(b)
}

impl CompositeDiscovery {
    pub fn new(
        left: &[Profile],
        left_rows: u64,
        right: &[Profile],
        right_rows: u64,
    ) -> Result<Self, Error> {
        // Apply the same input validation as the scalar learner.
        Discovery::new(left, left_rows, right, right_rows)?;
        let mut state = Self {
            population: left_rows,
            mapped: [0; 64],
            required: [0; 2],
            unique: [0; 2],
            checked_tuples: [0; 2],
            checked: [0; 64],
            matching: [0; 64],
        };
        if left_rows < 2 || left_rows != right_rows {
            return Ok(state);
        }
        let usable =
            |p: &Profile| p.present == left_rows && p.distinct > 1 && p.distinct < left_rows;
        let compatible = |a: &Profile, b: &Profile| {
            usable(a) && usable(b) && a.signature == b.signature && a.distinct == b.distinct
        };
        for (i, a) in left.iter().enumerate() {
            for (j, b) in left.iter().enumerate().skip(i + 1) {
                if !usable(a)
                    || !usable(b)
                    || (a.distinct as u128) * (b.distinct as u128) < left_rows as u128
                {
                    continue;
                }
                for (p, c) in right.iter().enumerate() {
                    for (q, d) in right.iter().enumerate() {
                        if p != q && compatible(a, c) && compatible(b, d) {
                            state.mapped[i * MAX_COLUMNS + j] |= 1 << (p * MAX_COLUMNS + q);
                            state.required[0] |= 1 << (i * MAX_COLUMNS + j);
                            state.required[1] |= 1 << canonical_pair(p, q);
                        }
                    }
                }
            }
        }
        Ok(state)
    }

    pub fn required_tuples(&self, side: usize) -> u64 {
        self.required.get(side).copied().unwrap_or(0)
    }
    pub fn pending_tuples(&self, side: usize) -> u64 {
        self.required_tuples(side) & !self.checked_tuples.get(side).copied().unwrap_or(0)
    }

    /// Consume complete observed distinct tuple cardinality. Completeness of
    /// both scalar columns is established by the independent profiles.
    pub fn observe_tuple(
        &mut self,
        side: usize,
        a: usize,
        b: usize,
        distinct: u64,
    ) -> Result<(), Error> {
        if side > 1 || a >= b || b >= MAX_COLUMNS || distinct == 0 || distinct > self.population {
            return Err(Error::Invalid);
        }
        let bit = 1 << canonical_pair(a, b);
        if self.pending_tuples(side) & bit == 0 {
            return Err(Error::Invalid);
        }
        self.checked_tuples[side] |= bit;
        if distinct == self.population {
            self.unique[side] |= bit;
        }
        Ok(())
    }
    pub fn tuples_complete(&self) -> bool {
        self.pending_tuples(0) == 0 && self.pending_tuples(1) == 0
    }
    /// Candidate mask for a sorted left index and ordered right component
    /// index (the order describes the actual pairing of the two columns).
    pub fn candidates(&self, left: usize) -> u64 {
        if left >= 64 || !self.tuples_complete() || self.unique[0] & (1 << left) == 0 {
            return 0;
        }
        let mut mask = 0;
        let mut source = self.mapped[left];
        while source != 0 {
            let right = source.trailing_zeros() as usize;
            source &= source - 1;
            if self.unique[1] & (1 << canonical_pair(right / MAX_COLUMNS, right % MAX_COLUMNS)) != 0
            {
                mask |= 1 << right;
            }
        }
        mask
    }
    pub fn pending(&self, left: usize) -> u64 {
        self.candidates(left) & !self.checked.get(left).copied().unwrap_or(0)
    }
    pub fn matching(&self, left: usize) -> u64 {
        self.matching.get(left).copied().unwrap_or(0)
    }

    pub fn observe_mapping(
        &mut self,
        left: usize,
        right: usize,
        overlap: u64,
    ) -> Result<(), Error> {
        if left >= 64
            || right >= 64
            || overlap > self.population
            || self.pending(left) & (1 << right) == 0
        {
            return Err(Error::Invalid);
        }
        self.checked[left] |= 1 << right;
        if overlap == self.population {
            self.matching[left] |= 1 << right;
        }
        Ok(())
    }

    pub fn infer(&self) -> Result<(usize, usize), Error> {
        if !self.tuples_complete() || (0..64).any(|i| self.pending(i) != 0) {
            return Err(Error::Incomplete);
        }
        let mut found = None;
        for i in 0..64 {
            let mask = self.matching[i];
            if mask == 0 {
                continue;
            }
            if mask.count_ones() != 1 || found.is_some() {
                return Err(Error::Ambiguous);
            }
            found = Some((i, mask.trailing_zeros() as usize));
        }
        found.ok_or(Error::NoMatch)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const fn profile(present: u64, distinct: u64, signature: u16) -> Profile {
        Profile {
            present,
            distinct,
            signature,
        }
    }
    #[test]
    fn discovers_positional_relation_and_preserves_ambiguity() {
        let left = [profile(4, 4, 1), profile(4, 3, 2), profile(4, 4, 1)];
        let right = [profile(4, 4, 1), profile(4, 4, 2)];
        let mut discovery = Discovery::new(&left, 4, &right, 4).unwrap();
        assert_eq!(discovery.candidates(), (1 << 16) | 1);
        assert_eq!(discovery.infer(), Err(Error::Incomplete));
        discovery.observe(0, 0, 3).unwrap();
        assert_eq!(discovery.infer(), Err(Error::Incomplete));
        let original = discovery;
        assert_eq!(discovery.observe(0, 0, 4), Err(Error::Invalid));
        assert_eq!(discovery.observe(1, 1, 4), Err(Error::Invalid));
        assert_eq!(discovery.observe(2, 0, 5), Err(Error::Invalid));
        assert_eq!(discovery, original);
        discovery.observe(2, 0, 4).unwrap();
        assert_eq!(discovery.infer(), Ok((2, 0)));
        let mut ambiguous = Discovery::new(&left, 4, &right, 4).unwrap();
        ambiguous.observe(0, 0, 4).unwrap();
        ambiguous.observe(2, 0, 4).unwrap();
        assert_eq!(ambiguous.infer(), Err(Error::Ambiguous));
        assert_eq!(
            Discovery::new(&left, 4, &right, 5).unwrap().infer(),
            Err(Error::NoMatch)
        );
        assert_eq!(
            Discovery::new(&[profile(4, 5, 1)], 4, &right, 4),
            Err(Error::Invalid)
        );
        assert!(core::mem::size_of::<Discovery>() <= 32);
    }
    #[test]
    fn composite_preserves_marginal_bound_and_requires_independent_tuple_proof() {
        let left = [profile(6, 2, 1), profile(6, 3, 2), profile(6, 6, 3)];
        let right = [
            profile(6, 3, 2),
            profile(6, 2, 1),
            profile(6, 6, 3),
            profile(6, 2, 1),
        ];
        let mut d = CompositeDiscovery::new(&left, 6, &right, 6).unwrap();
        assert_eq!(d.required_tuples(0), 1 << 1);
        assert_eq!(d.required_tuples(1), (1 << 1) | (1 << 3));
        assert_eq!(d.infer(), Err(Error::Incomplete));
        let initial = d.clone();
        assert_eq!(d.observe_mapping(1, 8, 6), Err(Error::Invalid));
        assert_eq!(d, initial);
        d.observe_tuple(0, 0, 1, 6).unwrap();
        d.observe_tuple(1, 0, 1, 6).unwrap();
        d.observe_tuple(1, 0, 3, 5).unwrap();
        assert_eq!(d.candidates(1), 1 << 8);
        assert_eq!(d.infer(), Err(Error::Incomplete));
        d.observe_mapping(1, 8, 6).unwrap();
        assert_eq!(d.infer(), Ok((1, 8)));
        assert_eq!(d.observe_mapping(1, 8, 6), Err(Error::Invalid));
        let small = [profile(6, 2, 1), profile(6, 2, 1)];
        assert_eq!(
            CompositeDiscovery::new(&small, 6, &small, 6)
                .unwrap()
                .infer(),
            Err(Error::NoMatch)
        );
        assert!(core::mem::size_of::<CompositeDiscovery>() <= 1600);
    }

    #[test]
    fn complete_small_tuple_domains_match_independent_enumeration() {
        // All three-row sets over a two-by-three domain. The same exact
        // scalar physical type on both axes tests swapped assignments too.
        fn rows(mask: u8, swapped: bool) -> [[u8; 2]; 3] {
            let mut out = [[0; 2]; 3];
            let mut n = 0;
            for value in 0..6 {
                if mask & (1 << value) != 0 {
                    let pair = [value / 3, value % 3];
                    out[n] = if swapped { [pair[1], pair[0]] } else { pair };
                    n += 1;
                }
            }
            out
        }
        fn marginal(rows: &[[u8; 2]; 3], axis: usize) -> u8 {
            rows.iter().fold(0, |m, r| m | 1 << r[axis])
        }
        fn describe(mask: u8) -> Profile {
            profile(
                3,
                mask.count_ones() as u64,
                1 + mask.trailing_zeros() as u16 * 8 + (7 - mask.leading_zeros()) as u16,
            )
        }
        let mut compared = 0;
        for l in 0u8..64 {
            if l.count_ones() != 3 {
                continue;
            }
            let left = rows(l, false);
            for r in 0u8..64 {
                if r.count_ones() != 3 {
                    continue;
                }
                for swapped in [false, true] {
                    let right = rows(r, swapped);
                    let a = [marginal(&left, 0), marginal(&left, 1)];
                    let b = [marginal(&right, 0), marginal(&right, 1)];
                    // A complete scalar match belongs to the previous,
                    // lower-arity experiment and is outside this family.
                    if a.iter().any(|x| x.count_ones() == 3 && b.contains(x)) {
                        continue;
                    }
                    let mut d =
                        CompositeDiscovery::new(&a.map(describe), 3, &b.map(describe), 3).unwrap();
                    for side in 0..2 {
                        if d.required_tuples(side) != 0 {
                            d.observe_tuple(side, 0, 1, 3).unwrap();
                        }
                    }
                    let mut exact = 0;
                    for right_index in [1, 8] {
                        let reverse = right_index == 8;
                        let overlap = left
                            .iter()
                            .filter(|p| {
                                right.iter().any(|q| {
                                    if reverse {
                                        p[0] == q[1] && p[1] == q[0]
                                    } else {
                                        p == &q
                                    }
                                })
                            })
                            .count() as u64;
                        if overlap == 3 {
                            exact += 1;
                            assert_ne!(d.candidates(1) & (1 << right_index), 0);
                        }
                        if d.candidates(1) & (1 << right_index) != 0 {
                            d.observe_mapping(1, right_index, overlap).unwrap();
                        }
                    }
                    assert_eq!(d.matching(1).count_ones(), exact);
                    assert!(matches!(
                        (exact, d.infer()),
                        (0, Err(Error::NoMatch)) | (1, Ok(_)) | (2, Err(Error::Ambiguous))
                    ));
                    compared += 1;
                }
            }
        }
        assert!(compared > 100);
    }

    #[test]
    fn exact_domain_overlap_matches_conventional_set_reference() {
        // Every pair of four-element subsets of a six-element domain.
        // Equivalent conventional reference checks the whole set directly.
        for left in 0u8..64 {
            for right in 0u8..64 {
                if left.count_ones() != 4 || right.count_ones() != 4 {
                    continue;
                }
                let endpoint = |set: u8| {
                    1 + set.trailing_zeros() as u16 + 8 * (7 - set.leading_zeros()) as u16
                };
                let mut d = Discovery::new(
                    &[profile(4, 4, endpoint(left))],
                    4,
                    &[profile(4, 4, endpoint(right))],
                    4,
                )
                .unwrap();
                if d.pending() != 0 {
                    d.observe(0, 0, (left & right).count_ones() as u64).unwrap();
                }
                assert_eq!(d.infer().is_ok(), left == right);
            }
        }
    }
}
