//! Exact, bounded port of SOUL WEAK for the two desktop replay contracts.
//! No task data, prior calls, or platform libraries enter a contact.
//! See docs/SOUL-RUNTIME.md for scale, energy and overflow proofs.
use serde_json::{json, Value};
use soul_runtime::affine::{Error as AffineError, Moments};
use soul_runtime::polynomial::{ProjectiveError, ProjectiveLearner};
use soul_runtime::{affine_keys, polynomial::Learner, relations, Context, Scope, STEPS};

const BACKEND: &str = "exact bounded Rust SOUL WEAK";
const CONTEXT: i128 = Context::SCALE;
const SCOPE: i128 = Scope::SCALE;

// The only odd factors possible in these denominators divide nine.
fn fraction(n: i128, d: i128) -> String {
    let shift = n.trailing_zeros().min(d.trailing_zeros());
    let (mut n, mut d) = (n >> shift, d >> shift);
    while d % 3 == 0 && n % 3 == 0 {
        n /= 3;
        d /= 3;
    }
    if d == 1 {
        n.to_string()
    } else {
        format!("{n}/{d}")
    }
}

fn context_reply(request: &Value) -> Option<Value> {
    let channels = request.get("channels")?.as_array()?;
    if request.as_object()?.len() != 1 || !(1..=128).contains(&channels.len()) {
        return None;
    }
    let mut states = Vec::with_capacity(channels.len());
    let (mut count, mut nonlinear) = (0, 0);
    for channel in channels {
        let pulses = channel.as_array()?;
        if !(1..=STEPS).contains(&pulses.len()) || count + pulses.len() > 128 {
            return None;
        }
        let mut channel = Context::default();
        for pulse in pulses {
            let n = pulse.as_i64()?;
            if n == 0 || !(-16..=16).contains(&n) {
                return None;
            }
            channel.push(i8::try_from(n).ok()?).ok()?;
        }
        let state = channel.readout();
        count += pulses.len();
        nonlinear += state.nonlinear();
        // The input denominator is eight, so this binary64 vote is exact.
        let vote = if state.first() * state.second() > 0 {
            state.second() as f64 / (2 * CONTEXT) as f64
        } else {
            0.0
        };
        states.push(json!({
            "first":fraction(state.first(), CONTEXT),
            "second":fraction(state.second(), CONTEXT),
            "heat":fraction(state.heat(), Context::ENERGY_SCALE),
            "vote":vote
        }));
    }
    Some(json!({
        "ok":true, "backend":BACKEND, "version":"weak.local.contact/1/context/1",
        "states":states, "contacts":2*count, "nonlinear":nonlinear
    }))
}

fn scope_name(item: &Value) -> Option<&str> {
    item.get("scope")?
        .as_str()
        .filter(|s| matches!(*s, "style" | "logic" | "structure"))
}

fn scope_reply(request: &Value) -> Option<Value> {
    let scope = scope_name(request)?;
    let events = request.get("observations")?.as_array()?;
    if request.as_object()?.len() != 2 || events.len() > STEPS {
        return None;
    }
    let mut channel = Scope::default();
    let mut latest = None;
    for event in events {
        if event.as_object()?.len() != 2 {
            return None;
        }
        let ok = event.get("ok")?.as_bool()?;
        if scope_name(event)? == scope {
            latest = Some(ok);
            channel.push(ok).ok()?;
        }
    }
    let state = channel.readout();
    let count = state.observations();
    let remaining = state.remaining();
    let signal = if state.first().signum() == state.second().signum() {
        state.first().signum() * state.first().abs().min(state.second().abs())
    } else {
        0
    };
    let energy = |n| fraction(n, Scope::ENERGY_SCALE);
    Some(json!({
        "ok":true, "backend":BACKEND, "version":"weak.local.contact/1/edit-scope/1",
        "active":scope!="structure" && latest==Some(true) && signal>0,
        "state":{
            "scope":scope, "observations":count, "latest":latest, "contacts":2*count,
            "first":fraction(state.first(),SCOPE), "second":fraction(state.second(),SCOPE),
            "signal":fraction(signal,SCOPE), "heat":energy(state.heat()),
            "supplied":energy(state.supplied()), "discarded":energy(state.discarded()),
            "remaining":energy(remaining)
        }
    }))
}

pub(crate) fn context(q: &Value) -> Value {
    context_reply(q).unwrap_or_else(|| json!({"ok":false}))
}

pub(crate) fn scope(q: &Value) -> Value {
    scope_reply(q).unwrap_or_else(|| json!({"ok":false}))
}

// Exact integer observations use canonical strings on the wire. No chat,
// data grant, source identifier or floating-point statistic enters SOUL.
fn exact_integer(value: &Value) -> Option<i128> {
    let value = value.as_str()?;
    if value.len() > 40 {
        return None;
    }
    let n = value.parse::<i128>().ok()?;
    (n.to_string() == value).then_some(n)
}

type ExactFraction = (i128, i128);

fn fraction_gcd(mut a: u128, mut b: u128) -> u128 {
    while b != 0 {
        (a, b) = (b, a % b);
    }
    a
}

// Keep every historical integer scalar valid on the original wire. A
// fractional coordinate has exactly one additional canonical representation.
fn exact_evaluation(value: &Value) -> Option<ExactFraction> {
    if let Some(x) = exact_integer(value) {
        return Some((x, 1));
    }
    let pair = value.as_array()?;
    if pair.len() != 2 {
        return None;
    }
    let (p, q) = (exact_integer(&pair[0])?, exact_integer(&pair[1])?);
    (q > 1 && fraction_gcd(p.unsigned_abs(), q as u128) == 1).then_some((p, q))
}

fn reduced_fraction(n: i128, d: i128) -> Result<ExactFraction, AffineError> {
    if d <= 0 {
        return Err(AffineError::Underdetermined);
    }
    let g = fraction_gcd(n.unsigned_abs(), d as u128) as i128;
    Ok((n / g, d / g))
}

fn multiply_fraction((p, q): ExactFraction, (r, s): ExactFraction) -> Result<ExactFraction, AffineError> {
    let g = fraction_gcd(p.unsigned_abs(), s as u128) as i128;
    let h = fraction_gcd(r.unsigned_abs(), q as u128) as i128;
    Ok(((p / g).checked_mul(r / h).ok_or(AffineError::Overflow)?,
        (q / h).checked_mul(s / g).ok_or(AffineError::Overflow)?))
}

fn add_fraction((p, q): ExactFraction, (r, s): ExactFraction) -> Result<ExactFraction, AffineError> {
    let g = fraction_gcd(q as u128, s as u128) as i128;
    let first = p.checked_mul(s / g).ok_or(AffineError::Overflow)?;
    let second = r.checked_mul(q / g).ok_or(AffineError::Overflow)?;
    let n = first.checked_add(second).ok_or(AffineError::Overflow)?;
    let h = fraction_gcd(n.unsigned_abs(), g as u128) as i128;
    Ok((n / h, (q / g).checked_mul(s / h).ok_or(AffineError::Overflow)?))
}

// The portable affine and polynomial learners acquire the same coefficients
// as before. Their integer evaluators remain unchanged. The client-side
// native adapter evaluates new rational coordinates with ordinary checked
// fraction arithmetic, cancelling common factors before multiplication.
fn fractional_polynomial([a, b, c, d]: [i128; 4], x: ExactFraction) -> Result<ExactFraction, AffineError> {
    let first = multiply_fraction(reduced_fraction(a, d)?, x)?;
    let second = add_fraction(first, reduced_fraction(b, d)?)?;
    add_fraction(multiply_fraction(second, x)?, reduced_fraction(c, d)?)
}

fn affine_reply(request: &Value) -> Option<Value> {
    if request.as_object()?.len() != 2 {
        return None;
    }
    let moments = request.get("moments")?.as_array()?;
    let evaluate = request.get("evaluate")?.as_array()?;
    if moments.len() != 6 || evaluate.len() > 8 {
        return None;
    }
    let count = u64::try_from(exact_integer(&moments[0])?).ok()?;
    let sums = Moments::from_sums(
        count,
        exact_integer(&moments[1])?,
        exact_integer(&moments[2])?,
        exact_integer(&moments[3])?,
        exact_integer(&moments[4])?,
        exact_integer(&moments[5])?,
    );
    let arguments: Vec<ExactFraction> = evaluate.iter().map(exact_evaluation).collect::<Option<_>>()?;
    let learned = (|| {
        let law = sums.infer()?;
        let (a, b, d) = law.coefficients();
        let values = arguments
            .iter()
            .map(|&(p, q)| {
                (if q == 1 { law.evaluate(p) } else { fractional_polynomial([0, a, b, d], (p, q)) })
                    .map(|(p, q)| [p.to_string(), q.to_string()])
            })
            .collect::<Result<Vec<_>, _>>()?;
        Ok::<Value, AffineError>(json!({
            "ok":true, "version":"affine.exact/1", "status":"learned",
            "coefficients":[a.to_string(),b.to_string(),d.to_string()], "values":values
        }))
    })();
    Some(learned.unwrap_or_else(|e| {
        let status = match e {
            AffineError::Insufficient => "insufficient",
            AffineError::Underdetermined => "underdetermined",
            AffineError::Inconsistent => "inconsistent",
            AffineError::Overflow => "overflow",
        };
        json!({"ok":true,"version":"affine.exact/1","status":status})
    }))
}

pub(crate) fn affine(q: &Value) -> Value {
    affine_reply(q).unwrap_or_else(|| json!({"ok":false}))
}

fn polynomial_reply(request: &Value) -> Option<Value> {
    if request.as_object()?.len() != 2 {
        return None;
    }
    let anchors = request.get("anchors")?.as_array()?;
    let evaluate = request.get("evaluate")?.as_array()?;
    if anchors.len() != 4 || evaluate.len() > 8 {
        return None;
    }
    let mut rows = [(0, 0); 4];
    for (index, pair) in anchors.iter().enumerate() {
        let pair = pair.as_array()?;
        if pair.len() != 2 {
            return None;
        }
        rows[index] = (exact_integer(&pair[0])?, exact_integer(&pair[1])?);
    }
    let arguments: Vec<ExactFraction> = evaluate.iter().map(exact_evaluation).collect::<Option<_>>()?;
    let learned = (|| {
        let mut state = Learner::default();
        for (x, y) in rows {
            state.push(x, y)?;
        }
        let law = state.infer()?;
        let values = arguments
            .iter()
            .map(|&(p, q)| {
                (if q == 1 { law.evaluate(p) } else { fractional_polynomial(law.coefficients(), (p, q)) })
                    .map(|(p, q)| [p.to_string(), q.to_string()])
            })
            .collect::<Result<Vec<_>, _>>()?;
        Ok::<Value, AffineError>(
            json!({"ok":true,"version":"polynomial.exact/1","status":"learned",
            "degree":law.degree(),"coefficients":law.coefficients().map(|n|n.to_string()),"values":values}),
        )
    })();
    Some(learned.unwrap_or_else(|e| {
        let status = match e {
            AffineError::Insufficient => "insufficient",
            AffineError::Underdetermined => "underdetermined",
            AffineError::Inconsistent => "inconsistent",
            AffineError::Overflow => "overflow",
        };
        json!({"ok":true,"version":"polynomial.exact/1","status":status})
    }))
}

pub(crate) fn polynomial(q: &Value) -> Value {
    polynomial_reply(q).unwrap_or_else(|| json!({"ok":false}))
}

fn projective_reply(request: &Value) -> Option<Value> {
    if request.as_object()?.len() != 2 {
        return None;
    }
    let anchors = request.get("anchors")?.as_array()?;
    let evaluate = request.get("evaluate")?.as_array()?;
    if anchors.len() != 4 || evaluate.len() > 8 {
        return None;
    }
    let mut rows = [(0, 0); 4];
    for (index, pair) in anchors.iter().enumerate() {
        let pair = pair.as_array()?;
        if pair.len() != 2 {
            return None;
        }
        rows[index] = (exact_integer(&pair[0])?, exact_integer(&pair[1])?);
    }
    let arguments: Vec<ExactFraction> = evaluate.iter().map(exact_evaluation).collect::<Option<_>>()?;
    let learned = (|| {
        let mut state = ProjectiveLearner::default();
        for (x, y) in rows {
            state.push((x, 1), (y, 1))?;
        }
        let law = state.infer()?;
        let values = arguments
            .iter()
            .map(|&(p, q)| match law.evaluate_rational(p, q) {
                Ok((p, q)) => Ok(json!([p.to_string(), q.to_string()])),
                Err(ProjectiveError::Pole) => Ok(Value::Null),
                Err(e) => Err(e),
            })
            .collect::<Result<Vec<_>, _>>()?;
        Ok::<Value, ProjectiveError>(json!({"ok":true,"version":"projective.exact/1","status":"learned",
            "coefficients":law.coefficients().map(|n| n.to_string()),"values":values}))
    })();
    Some(learned.unwrap_or_else(|e| {
        let status = match e {
            ProjectiveError::Insufficient => "insufficient",
            ProjectiveError::Inconsistent | ProjectiveError::InvalidCoordinate | ProjectiveError::Pole => "inconsistent",
            ProjectiveError::Overflow => "overflow",
        };
        json!({"ok":true,"version":"projective.exact/1","status":status})
    }))
}

pub(crate) fn projective(q: &Value) -> Value {
    projective_reply(q).unwrap_or_else(|| json!({"ok":false}))
}

fn affine_key_reply(request: &Value) -> Option<Value> {
    if request.as_object()?.len() != 6 || request.get("affineKeys")?.as_bool()? != true {
        return None;
    }
    let count = |v: &Value| u64::try_from(exact_integer(v)?).ok();
    let profiles = |side: &str| -> Option<(Vec<affine_keys::Profile>, Vec<Option<i128>>)> {
        let rows = request.get(side)?.as_array()?;
        if rows.is_empty() || rows.len() > relations::MAX_COLUMNS {
            return None;
        }
        let rows = rows
            .iter()
            .map(|p| {
                let p = p.as_array()?;
                if p.len() != 5 && p.len() != 6 {
                    return None;
                }
                let profile = affine_keys::Profile {
                    present: count(&p[0])?,
                    distinct: count(&p[1])?,
                    min: exact_integer(&p[2])?,
                    max: exact_integer(&p[3])?,
                    sum: exact_integer(&p[4])?,
                };
                let squares = match p.get(5) {
                    Some(v) if !v.is_null() => Some(exact_integer(v)?),
                    _ => None,
                };
                Some((profile, squares))
            })
            .collect::<Option<Vec<_>>>()?;
        Some(rows.into_iter().unzip())
    };
    let (left, left_squares) = profiles("left")?;
    let (right, right_squares) = profiles("right")?;
    let left_rows = count(request.get("leftRows")?)?;
    let right_rows = count(request.get("rightRows")?)?;
    let mut discovery = affine_keys::Discovery::new_with_squares(
        &left,
        left_rows,
        &right,
        right_rows,
        &left_squares,
        &right_squares,
    )
    .ok()?;
    let proof = request.get("proof")?.as_array()?;
    if proof.len() > 128 {
        return None;
    }
    for row in proof {
        let row = row.as_array()?;
        if row.len() != 4 {
            return None;
        }
        let reverse = match row[2].as_u64()? {
            0 => false,
            1 => true,
            _ => return None,
        };
        discovery
            .observe(
                usize::try_from(row[0].as_u64()?).ok()?,
                usize::try_from(row[1].as_u64()?).ok()?,
                reverse,
                count(&row[3])?,
            )
            .ok()?;
    }
    let mapping = |i: usize, j: usize, reverse: bool| -> Option<Value> {
        let law = affine_keys::candidate(*left.get(i)?, *right.get(j)?, left_rows, reverse)?;
        Some(json!([
            i,
            j,
            reverse as u8,
            law.p.to_string(),
            law.b.to_string(),
            law.q.to_string()
        ]))
    };
    let entries = |mask: u128| -> Option<Vec<Value>> {
        (0..128)
            .filter(|bit| mask & (1 << bit) != 0)
            .map(|bit| {
                mapping(
                    bit / 2 / relations::MAX_COLUMNS,
                    bit / 2 % relations::MAX_COLUMNS,
                    bit % 2 == 1,
                )
            })
            .collect()
    };
    let (status, selected) = match discovery.infer() {
        Ok((i, j, reverse)) => ("unique", mapping(i, j, reverse)?),
        Err(relations::Error::Incomplete) => ("pending", Value::Null),
        Err(relations::Error::NoMatch) => ("none", Value::Null),
        Err(relations::Error::Ambiguous) => ("ambiguous", Value::Null),
        Err(relations::Error::Invalid) => return None,
    };
    Some(
        json!({"ok":true,"version":"relation.exact/3","status":status,"selected":selected,
        "candidates":entries(discovery.candidates())?,"pending":entries(discovery.pending())?,"matching":entries(discovery.matching())?}),
    )
}

fn relation_reply(request: &Value) -> Option<Value> {
    if request.get("affineKeys").is_some() {
        return affine_key_reply(request);
    }
    let composite = request.get("tuples").is_some();
    if request.as_object()?.len() != if composite { 6 } else { 5 } {
        return None;
    }
    let count = |v: &Value| u64::try_from(exact_integer(v)?).ok();
    let profiles = |side: &str| -> Option<Vec<relations::Profile>> {
        let rows = request.get(side)?.as_array()?;
        if rows.is_empty() || rows.len() > relations::MAX_COLUMNS {
            return None;
        }
        rows.iter()
            .map(|p| {
                let p = p.as_array()?;
                if p.len() != 3 {
                    return None;
                }
                Some(relations::Profile {
                    present: count(&p[0])?,
                    distinct: count(&p[1])?,
                    signature: u16::try_from(p[2].as_u64()?).ok()?,
                })
            })
            .collect()
    };
    let left = profiles("left")?;
    let right = profiles("right")?;
    let left_rows = count(request.get("leftRows")?)?;
    let right_rows = count(request.get("rightRows")?)?;
    if composite {
        let mut discovery =
            relations::CompositeDiscovery::new(&left, left_rows, &right, right_rows).ok()?;
        let number = |v: &Value| usize::try_from(v.as_u64()?).ok();
        let tuples = request.get("tuples")?.as_array()?;
        if tuples.len() > 56 {
            return None;
        }
        for tuple in tuples {
            let t = tuple.as_array()?;
            if t.len() != 4 {
                return None;
            }
            discovery
                .observe_tuple(
                    number(&t[0])?,
                    number(&t[1])?,
                    number(&t[2])?,
                    count(&t[3])?,
                )
                .ok()?;
        }
        let observations = request.get("proof")?.as_array()?;
        if observations.len() > relations::MAX_COMPOSITE_MAPPINGS {
            return None;
        }
        for observation in observations {
            let o = observation.as_array()?;
            if o.len() != 5 {
                return None;
            }
            let [i, j, p, q] = [
                number(&o[0])?,
                number(&o[1])?,
                number(&o[2])?,
                number(&o[3])?,
            ];
            if [i, j, p, q].iter().any(|&x| x >= relations::MAX_COLUMNS) {
                return None;
            }
            discovery
                .observe_mapping(
                    i * relations::MAX_COLUMNS + j,
                    p * relations::MAX_COLUMNS + q,
                    count(&o[4])?,
                )
                .ok()?;
        }
        let tuples = |side, mask: u64| {
            (0..64)
                .filter(|i| mask & (1 << i) != 0)
                .map(|i| [side, i / relations::MAX_COLUMNS, i % relations::MAX_COLUMNS])
                .collect::<Vec<_>>()
        };
        let mappings = |mask: fn(&relations::CompositeDiscovery, usize) -> u64| {
            (0..64)
                .flat_map(|i| {
                    let bits = mask(&discovery, i);
                    (0..64).filter(move |j| bits & (1 << j) != 0).map(move |j| {
                        [
                            i / relations::MAX_COLUMNS,
                            i % relations::MAX_COLUMNS,
                            j / relations::MAX_COLUMNS,
                            j % relations::MAX_COLUMNS,
                        ]
                    })
                })
                .collect::<Vec<_>>()
        };
        let (status, selected) = match discovery.infer() {
            Ok((i, j)) => (
                "unique",
                Some([
                    i / relations::MAX_COLUMNS,
                    i % relations::MAX_COLUMNS,
                    j / relations::MAX_COLUMNS,
                    j % relations::MAX_COLUMNS,
                ]),
            ),
            Err(relations::Error::Incomplete) => ("pending", None),
            Err(relations::Error::NoMatch) => ("none", None),
            Err(relations::Error::Ambiguous) => ("ambiguous", None),
            Err(relations::Error::Invalid) => return None,
        };
        return Some(
            json!({"ok":true,"version":"relation.exact/2","status":status,"selected":selected,
            "requiredTuples":([tuples(0,discovery.required_tuples(0)),tuples(1,discovery.required_tuples(1))].concat()),
            "pendingTuples":([tuples(0,discovery.pending_tuples(0)),tuples(1,discovery.pending_tuples(1))].concat()),
            "candidates":mappings(relations::CompositeDiscovery::candidates),
            "pending":mappings(relations::CompositeDiscovery::pending),"matching":mappings(relations::CompositeDiscovery::matching)}),
        );
    }
    let mut discovery = relations::Discovery::new(&left, left_rows, &right, right_rows).ok()?;
    let observations = request.get("proof")?.as_array()?;
    if observations.len() > relations::MAX_COLUMNS * relations::MAX_COLUMNS {
        return None;
    }
    for observation in observations {
        let observation = observation.as_array()?;
        if observation.len() != 3 {
            return None;
        }
        discovery
            .observe(
                usize::try_from(observation[0].as_u64()?).ok()?,
                usize::try_from(observation[1].as_u64()?).ok()?,
                count(&observation[2])?,
            )
            .ok()?;
    }
    let pairs = |mask: u64| {
        (0..64)
            .filter(|i| mask & (1 << i) != 0)
            .map(|i| [i / relations::MAX_COLUMNS, i % relations::MAX_COLUMNS])
            .collect::<Vec<_>>()
    };
    let (status, selected) = match discovery.infer() {
        Ok((i, j)) => ("unique", Some([i, j])),
        Err(relations::Error::Incomplete) => ("pending", None),
        Err(relations::Error::NoMatch) => ("none", None),
        Err(relations::Error::Ambiguous) => ("ambiguous", None),
        Err(relations::Error::Invalid) => return None,
    };
    Some(
        json!({"ok":true,"version":"relation.exact/1","status":status,"selected":selected,
        "candidates":pairs(discovery.candidates()),"pending":pairs(discovery.pending()),"matching":pairs(discovery.matching())}),
    )
}

pub(crate) fn relation(q: &Value) -> Value {
    relation_reply(q).unwrap_or_else(|| json!({"ok":false}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn affine_key_wire_rejects_unproved_ambiguity_and_bad_evidence() {
        let mut q = json!({"affineKeys":true,"leftRows":"4","rightRows":"4","left":[["4","4","0","12","22"]],"right":[["4","4","-4","2","-3"]],"proof":[]});
        assert_eq!(relation(&q)["pending"], json!([[0, 0, 1, "-1", "4", "2"]]));
        assert_eq!(relation(&q)["status"], "pending");
        q["proof"] = json!([[0, 0, 1, "4"]]);
        assert_eq!(relation(&q)["selected"], json!([0, 0, 1, "-1", "4", "2"]));
        q["proof"][0][3] = json!("5");
        assert_eq!(relation(&q), json!({"ok":false}));
        q["proof"] = json!([]);
        q["left"][0][3] = json!("1000000000001");
        assert_eq!(relation(&q), json!({"ok":false}));
    }

    #[test]
    fn affine_key_squared_moments_prune_but_never_prove() {
        let mut q = json!({"affineKeys":true,"leftRows":"5","rightRows":"5",
            "left":[["5","5","0","11","26","222"]],
            "right":[["5","5","0","11","26","214"],["5","5","0","11","26","222"]],"proof":[]});
        assert_eq!(relation(&q)["pending"], json!([[0, 1, 0, "1", "0", "1"]]));
        assert_eq!(relation(&q)["status"], "pending");
        q["proof"] = json!([[0, 0, 0, "0"]]);
        assert_eq!(relation(&q), json!({"ok":false}));
        q["proof"] = json!([[0, 1, 0, "5"]]);
        assert_eq!(relation(&q)["selected"], json!([0, 1, 0, "1", "0", "1"]));
        q["proof"] = json!([]);
        q["left"][0][5] = json!(null);
        assert_eq!(relation(&q)["pending"].as_array().unwrap().len(), 2);
        q["left"][0][5] = json!("-1");
        assert_eq!(relation(&q), json!({"ok":false}));
    }

    #[test]
    fn relation_wire_requires_complete_unique_proofs() {
        let mut q = json!({"leftRows":"5","rightRows":"5","left":[["5","5",1],["5","5",1]],"right":[["5","5",1]],"proof":[]});
        let proposed = relation(&q);
        assert_eq!(proposed["pending"], json!([[0, 0], [1, 0]]));
        assert_eq!(proposed["status"], "pending");
        q["proof"] = json!([[0, 0, "5"], [1, 0, "4"]]);
        assert_eq!(relation(&q)["selected"], json!([0, 0]));
        q["proof"][1][2] = json!("5");
        assert_eq!(relation(&q)["status"], "ambiguous");
        q["proof"][1][2] = json!(5);
        assert_eq!(relation(&q), json!({"ok":false}));
    }

    #[test]
    fn composite_wire_checks_all_required_tuples_and_positional_mappings() {
        let mut q = json!({"leftRows":"6","rightRows":"6","left":[["6","2",1],["6","3",2]],"right":[["6","3",2],["6","2",1]],"tuples":[],"proof":[]});
        let proposed = relation(&q);
        assert_eq!(proposed["requiredTuples"], json!([[0, 0, 1], [1, 0, 1]]));
        assert_eq!(proposed["candidates"], json!([]));
        q["tuples"] = json!([[0, 0, 1, "6"], [1, 0, 1, "6"]]);
        assert_eq!(relation(&q)["pending"], json!([[0, 1, 1, 0]]));
        q["proof"] = json!([[0, 1, 1, 0, "6"]]);
        assert_eq!(relation(&q)["selected"], json!([0, 1, 1, 0]));
        q["proof"] = json!([[0, 1, 0, 1, "6"]]);
        assert_eq!(relation(&q), json!({"ok":false}));
    }

    #[test]
    fn polynomial_wire_discovery_and_rejection() {
        let q = json!({"anchors":[["-3","2"],["0","1"],["3","2"],["6","5"]],"evaluate":["1","-2"]});
        let fit = polynomial(&q);
        assert_eq!(fit["degree"], 2);
        assert_eq!(fit["coefficients"], json!(["1", "0", "9", "9"]));
        assert_eq!(fit["values"], json!([["10", "9"], ["13", "9"]]));
        let mut invalid = q.clone();
        invalid["anchors"][3][1] = json!("6");
        assert_eq!(polynomial(&invalid)["status"], "inconsistent");
        invalid = q.clone();
        invalid["anchors"][3] = json!(["3", "2"]);
        assert_eq!(polynomial(&invalid)["status"], "insufficient");
        invalid = q.clone();
        invalid["anchors"][0][0] = json!(-3);
        assert_eq!(polynomial(&invalid), json!({"ok":false}));
    }

    #[test]
    fn affine_wire_exact_learning_and_rejection() {
        // x = 1,4,7 and y = 2,3,4, measured integer moments.
        let input = json!({"moments":["3","12","9","66","42","29"],"evaluate":["-2","8"]});
        let result = affine(&input);
        assert_eq!(result["coefficients"], json!(["1", "5", "3"]));
        assert_eq!(result["values"], json!([["1", "1"], ["13", "3"]]));
        let mut invalid = input.clone();
        invalid["moments"][1] = json!(12);
        assert_eq!(affine(&invalid), json!({"ok":false}));
        invalid = input.clone();
        invalid["evaluate"][0] = json!("01");
        assert_eq!(affine(&invalid), json!({"ok":false}));
        invalid = input.clone();
        invalid["moments"][5] = json!("30");
        assert_eq!(affine(&invalid)["status"], "inconsistent");
    }

    #[test]
    fn projective_wire_preserves_finite_fractions_and_poles() {
        let q = json!({"anchors":[["1","12"],["2","6"],["3","4"],["4","3"]],"evaluate":["5","-5","0","100"]});
        let result = projective(&q);
        assert_eq!(result["version"], "projective.exact/1");
        assert_eq!(result["coefficients"], json!(["0","12","1","0"]));
        assert_eq!(result["values"], json!([["12","5"],["-12","5"],null,["3","25"]]));
        let mut invalid = q.clone();
        invalid["anchors"][3][1] = json!("99");
        assert_eq!(projective(&invalid)["status"], "inconsistent");
        invalid = q.clone();
        invalid["anchors"][3] = invalid["anchors"][2].clone();
        assert_eq!(projective(&invalid)["status"], "insufficient");
        invalid = q.clone();
        invalid["evaluate"][0] = json!("01");
        assert_eq!(projective(&invalid), json!({"ok":false}));
        let shifted = json!({"anchors":[["4","2"],["6","3"],["7","4"],["8","6"]],
            "evaluate":[i128::MIN.to_string()]});
        assert_eq!(projective(&shifted)["status"], "overflow");
    }

    #[test]
    fn rational_law_arguments_preserve_all_three_exact_wires() {
        let affine_input = json!({"moments":["3","12","9","66","42","29"],
            "evaluate":[["1","2"],["-3","5"],"0"]});
        let affine_fit = affine(&affine_input);
        assert_eq!(affine_fit["version"], "affine.exact/1");
        assert_eq!(affine_fit["values"], json!([["11","6"],["22","15"],["5","3"]]));
        let polynomial_input = json!({"anchors":[["-3","2"],["0","1"],["3","2"],["6","5"]],
            "evaluate":[["1","2"],["-3","5"],"0"]});
        let polynomial_fit = polynomial(&polynomial_input);
        assert_eq!(polynomial_fit["version"], "polynomial.exact/1");
        assert_eq!(polynomial_fit["values"], json!([["37","36"],["26","25"],["1","1"]]));
        let projective_input = json!({"anchors":[["-1","-9"],["0","-15"],["1","-45"],["2","45"]],
            "evaluate":[["1","2"],["-3","5"],["3","2"],"0"]});
        let projective_fit = projective(&projective_input);
        assert_eq!(projective_fit["version"], "projective.exact/1");
        assert_eq!(projective_fit["coefficients"], json!(["0","45","2","-3"]));
        assert_eq!(projective_fit["values"], json!([["-45","2"],["-75","7"],null,["-15","1"]]));
        for invalid in [json!(["2","4"]), json!(["1","1"]), json!(["1","0"]), json!(["1","-2"]),
            json!("1/2"), json!(["0","2"]), json!(["1", "170141183460469231731687303715884105728"])] {
            let mut q = affine_input.clone();
            q["evaluate"] = json!([invalid.clone()]);
            assert_eq!(affine(&q), json!({"ok":false}));
            q = polynomial_input.clone();
            q["evaluate"] = json!([invalid.clone()]);
            assert_eq!(polynomial(&q), json!({"ok":false}));
            q = projective_input.clone();
            q["evaluate"] = json!([invalid]);
            assert_eq!(projective(&q), json!({"ok":false}));
        }
        let mut overflow = polynomial_input;
        overflow["evaluate"] = json!([["1",i128::MAX.to_string()]]);
        assert_eq!(polynomial(&overflow)["status"], "overflow");
    }

    #[test]
    fn rational_host_evaluation_cancels_factors_and_refuses_unrepresentable_intermediates() {
        assert_eq!(fractional_polynomial([0,3,0,1], (i128::MAX,3)), Ok((i128::MAX,1)));
        assert_eq!(fractional_polynomial([0,3,0,1], (i128::MIN,3)), Ok((i128::MIN,1)));
        assert_eq!(fractional_polynomial([0,0,7,1], (1,i128::MAX)), Ok((7,1)));
        assert_eq!(fractional_polynomial([0,1,0,1], (1,i128::MAX)), Ok((1,i128::MAX)));
        assert_eq!(fractional_polynomial([0,i128::MAX,i128::MAX,1], (1,2)), Err(AffineError::Overflow));
    }

    #[test]
    fn scope_filtering_veto_and_rational_wire_values() {
        let cold = scope(&json!({"scope":"logic","observations":[]}));
        assert_eq!(cold["active"], false);
        assert!(cold["state"]["latest"].is_null());
        assert_eq!(cold["state"]["heat"], "0");
        let a = scope(&json!({"scope":"style","observations":[
            {"scope":"style","ok":false},{"scope":"logic","ok":false},
            {"scope":"style","ok":true}
        ]}));
        assert_eq!(a["active"], false);
        assert_eq!(
            a["state"],
            json!({
                "scope":"style","observations":2,"latest":true,"contacts":4,
                "first":"0","second":"3/16","signal":"0","heat":"1345/768",
                "supplied":"16/9","discarded":"41/4608","remaining":"9/512"
            })
        );
        for s in ["style", "logic", "structure"] {
            let a = scope(&json!({"scope":s,"observations":[{"scope":s,"ok":true}]}));
            assert_eq!(a["active"], s != "structure");
            assert_eq!(a["state"]["signal"], "1/4");
        }
        let history: Vec<_> = (0..16)
            .map(|j| json!({"scope":"logic","ok":j%2==1}))
            .collect();
        let a = scope(&json!({"scope":"logic","observations":history}));
        assert_eq!(
            a["state"]["heat"],
            "783765262204183745921/55340232221128654848"
        );
    }

    #[test]
    fn context_isolated_channels_and_full_precision() {
        let a = context(&json!({"channels":[[16,-16,8],vec![-7;16],[16,-16,8]]}));
        assert_eq!(a["contacts"], 44);
        assert_eq!(a["states"][0], a["states"][2]);
        assert_eq!(
            a["states"][0],
            json!({
                "first":"3/4","second":"3/16","heat":"1059/256","vote":0.09375
            })
        );
        assert_eq!(
            a["states"][1],
            json!({
                "first":"-30064771065/34359738368","second":"-30064770813/34359738368",
                "heat":"137391349860988733937/590295810358705651712",
                "vote":-0.43749999623105396
            })
        );
        let full = context(&json!({"channels":vec![vec![16;16];8]}));
        assert_eq!(full["contacts"], 256);
        assert_eq!(full["nonlinear"], 8);
        assert_eq!(context(&json!({"channels":vec![vec![1];128]}))["ok"], true);
    }

    #[test]
    fn reject_invalid_objects_and_observations_including_other_scopes() {
        for channels in [
            json!([]),
            json!([[]]),
            json!([[0]]),
            json!([[-17]]),
            json!([[17]]),
            json!([[true]]),
            json!([[1.0]]),
            json!([[i64::MIN]]),
            json!([[u64::MAX]]),
            json!([vec![1; 17]]),
            json!(vec![vec![1]; 129]),
            json!(vec![vec![1; 16]; 9]),
        ] {
            assert_eq!(context(&json!({"channels":channels})), json!({"ok":false}));
        }
        assert_eq!(
            context(&json!({"channels":[[1]],"extra":0})),
            json!({"ok":false})
        );
        for q in [
            json!(null),
            json!({"scope":"style","observations":[],"extra":true}),
            json!({"scope":"style","observations":[{"scope":"logic","ok":1}]}),
            json!({"scope":"style","observations":[{"scope":"other","ok":true}]}),
            json!({"scope":"style","observations":[{"scope":"logic","ok":true,"extra":1}]}),
            json!({"scope":"style","observations":vec![json!({"scope":"style","ok":true});17]}),
        ] {
            assert_eq!(scope(&q), json!({"ok":false}));
        }
    }

    #[test]
    #[ignore = "reads developer-provided JSON lines from stdin"]
    fn offline_replay() {
        use std::io::{self, BufRead};
        for line in io::stdin().lock().lines() {
            let frame: Value = serde_json::from_str(&line.unwrap()).unwrap();
            let q = &frame["observation"];
            let answer = match frame["op"].as_str() {
                Some("scope") => scope(q),
                Some("context") => context(q),
                Some("affine") => affine(q),
                Some("polynomial") => polynomial(q),
                Some("projective") => projective(q),
                Some("relation") => relation(q),
                _ => panic!("unknown replay channel"),
            };
            println!("SOUL_RESULT={answer}");
        }
    }
}
