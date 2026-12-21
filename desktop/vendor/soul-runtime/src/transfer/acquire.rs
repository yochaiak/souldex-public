use super::{Refusal, WIDTH};
// Boolean subset Möbius transform. Its own inverse in characteristic two.
fn transform(mut v: u128) -> u128 {
    for k in 0..WIDTH {
        let step = 1 << k;
        let mask = u128::MAX / ((1u128 << step) + 1);
        v ^= (v & mask) << step;
    }
    v
}
pub(super) fn from_table(table: u128) -> Result<u8, Refusal> {
    let mut terms = transform(table);
    if transform(terms) != table || terms >> 127 != 0 {
        return Err(Refusal::Invalid);
    }
    // The intercept is always free. Never export its presence or its value.
    terms &= !1;
    if terms == 0 {
        return Err(Refusal::Invalid);
    }
    let mut orders = 0;
    while terms != 0 {
        orders |= 1u8 << terms.trailing_zeros().count_ones();
        terms &= terms - 1;
    }
    Ok(orders)
}
