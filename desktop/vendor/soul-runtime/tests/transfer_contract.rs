//! Black-box checks of the public transfer API. All inputs are synthetic.
use soul_runtime::transfer::{
    Engine, Experience, Profile, Refusal, BUDGET, LESSONS, ROWS, UNKNOWN,
};
use std::collections::BTreeSet;

fn profile(orders: u8) -> [u8; 4] {
    [1, 7, 9, orders]
}

// Directly evaluate products of the chosen variables, without a transform.
fn table(terms: &[u8]) -> u128 {
    (0..ROWS).fold(0, |bits, x| {
        let active = terms.iter().filter(|&&t| x as u8 & t == t).count();
        bits | (((active & 1) as u128) << x)
    })
}

fn snapshot(e: &Engine) -> (u8, u8, Vec<u8>, Vec<u8>) {
    (
        e.experience().count(),
        e.experience().orders(),
        e.ranks().collect(),
        (0..128).map(|x| e.predict(x)).collect(),
    )
}

#[test]
fn exact_profile_size_and_fields_are_checked_before_mutation() {
    let mut e = Engine::default();
    e.import(&profile(6)).unwrap();
    let before = snapshot(&e);
    let mut refuse = |data: &[u8]| {
        assert_eq!(Profile::parse(data), Err(Refusal::Invalid));
        assert_eq!(e.import(data), Err(Refusal::Invalid));
        assert_eq!(e.alternative(data), Err(Refusal::Invalid));
        assert_eq!(snapshot(&e), before);
    };
    for length in 0..4 {
        refuse(&profile(6)[..length]);
    }
    refuse(&[1, 7, 9, 6, 0]);
    refuse(&[0; 257]);
    for index in 0..4 {
        for byte in 0..=255 {
            let mut bytes = profile(6);
            bytes[index] = byte;
            if bytes == profile(6) || (index == 3 && (2..=126).contains(&byte) && byte % 2 == 0) {
                assert_eq!(Profile::parse(&bytes).unwrap().bytes(), bytes);
            } else {
                refuse(&bytes);
            }
        }
    }
    // A rejected import cannot silently change the zero-rank family either.
    for x in 0u8..128 {
        if x.count_ones() <= 2 {
            e.observe(x, 0).unwrap();
        }
    }
    assert_eq!(e.predict(127), 0);
    assert_eq!(e.ranks().collect::<Vec<_>>(), vec![29]);
}

#[test]
fn every_order_mask_has_two_disjoint_histories_including_sparse_and_saturated_lessons() {
    // Each admissible order has at least seven possible positions. For each
    // order use one, two or three positions on the left, all or all but one
    // on the right. These histories cannot coincide even under relabeling.
    for mask in (2u8..=126).step_by(2) {
        let mut learners = [Engine::default(), Engine::default()];
        let mut distinct = BTreeSet::new();
        for i in 0..9 {
            let mut left = vec![];
            let mut right = vec![];
            for order in 1..=6 {
                if mask & (1 << order) == 0 {
                    continue;
                }
                let positions = (1u8..127)
                    .filter(|x| x.count_ones() == order)
                    .collect::<Vec<_>>();
                if i < 7 {
                    left.push(positions[i]);
                    right.extend(positions.iter().copied().filter(|&p| p != positions[i]));
                } else {
                    left.extend_from_slice(&positions[..i - 5]);
                    right.extend_from_slice(&positions);
                }
            }
            if i == 8 {
                right.push(0); // Complement the saturated function.
            }
            for (learner, terms) in learners.iter_mut().zip([left, right]) {
                let lesson = table(&terms);
                assert!(distinct.insert(lesson));
                assert_eq!(learner.learn(lesson), Ok(mask));
            }
        }
        assert_eq!(distinct.len(), 18);
        for learner in learners {
            assert_eq!(
                learner.experience().profile().unwrap().bytes(),
                profile(mask)
            );
        }
    }
}

#[test]
fn constant_and_seventh_order_lessons_do_not_advance_training() {
    let mut e = Engine::default();
    for count in 0..LESSONS {
        let before = snapshot(&e);
        for bad in [0, u128::MAX, table(&[127]), table(&[0, 3, 127])] {
            assert_eq!(e.learn(bad), Err(Refusal::Invalid));
            assert_eq!(snapshot(&e), before);
        }
        assert_eq!(e.experience().profile(), Err(Refusal::Incomplete));
        if count > 0 {
            assert_eq!(e.import(&profile(10)), Err(Refusal::Incomplete));
            assert_eq!(e.restore(), Err(Refusal::Incomplete));
            assert_eq!(e.observe(1, 0), Err(Refusal::Incomplete));
            e.reset();
            assert_eq!(snapshot(&e), before);
        }
        assert_eq!(
            e.learn(table(&[1 + count])),
            Ok(1 << (1 + count).count_ones())
        );
    }
    assert_eq!(e.experience().profile().unwrap().bytes(), profile(14));
    assert_eq!(e.learn(table(&[1])), Err(Refusal::Locked));
    let mut experience: Experience = e.experience();
    assert_eq!(experience.learn(table(&[1])), Err(Refusal::Full));
}

#[test]
fn cold_predictions_and_budget_are_independent_of_query_order() {
    let mut e = Engine::default();
    assert_eq!(e.alternative(&profile(6)), Err(Refusal::Incomplete));
    assert_eq!(e.observe(128, 0), Err(Refusal::Invalid));
    assert_eq!(e.observe(0, 2), Err(Refusal::Invalid));
    assert_eq!(e.predict(128), UNKNOWN);
    for i in 0..BUDGET {
        let x = i.wrapping_mul(67) % 128;
        assert_eq!(e.observe(x, x % 2), Ok(()));
        if i == 0 {
            let before = snapshot(&e);
            assert_eq!(e.observe(x, 1), Err(Refusal::Duplicate));
            assert_eq!(e.learn(table(&[1])), Err(Refusal::Locked));
            assert_eq!(e.import(&profile(6)), Err(Refusal::Locked));
            assert_eq!(e.alternative(&profile(10)), Err(Refusal::Locked));
            assert_eq!(e.restore(), Err(Refusal::Locked));
            assert_eq!(snapshot(&e), before);
        }
    }
    let before = snapshot(&e);
    assert_eq!(before.2, vec![64]);
    assert_eq!(before.3.iter().filter(|&&v| v == UNKNOWN).count(), 64);
    assert_eq!(e.observe(64, 1), Err(Refusal::Full));
    assert_eq!(snapshot(&e), before);
    e.reset();
    assert_eq!(snapshot(&e), snapshot(&Engine::default()));
}

#[test]
fn linear_predictions_match_enumeration_of_all_256_maps() {
    // Every coefficient vector is tested against the observations. A still
    // possible pair of distinct outputs must force the learner to abstain.
    let mut e = Engine::default();
    e.import(&profile(2)).unwrap();
    let truth = |x: u8, c: u8| (((c & x).count_ones() as u8) & 1) ^ (c >> 7);
    let mut survivors: Vec<u8> = (0..=255).collect();
    for x in [5, 0, 1, 16, 64, 2, 8, 32, 127] {
        let y = truth(x, 179);
        survivors.retain(|&c| truth(x, c) == y);
        e.observe(x, y).unwrap();
        for query in 0..128 {
            let value = truth(query, survivors[0]);
            let same = survivors.iter().all(|&c| truth(query, c) == value);
            assert_eq!(e.predict(query), if same { value } else { UNKNOWN });
        }
    }
    assert_eq!(survivors, vec![179]);
    assert_eq!(e.observe(3, 1 ^ truth(3, 179)), Ok(()));
    assert_eq!(e.ranks().next(), None);
    assert!((0..128).all(|x| e.predict(x) == UNKNOWN));
}

#[test]
fn disagreement_is_withheld_and_an_inconsistent_family_is_removed() {
    let mut e = Engine::default();
    e.import(&profile(6)).unwrap();
    assert_eq!(e.alternative(&profile(6)), Err(Refusal::Redundant));
    e.alternative(&profile(10)).unwrap();
    assert_eq!(e.alternative(&profile(2)), Err(Refusal::Full));
    // Either the pair (1,2) or the triple (1,2,4) is active. They disagree
    // on input 3 even though both are forced to predict a specific bit.
    for x in 0u8..128 {
        if x != 3 && x.count_ones() <= 2 {
            e.observe(x, 0).unwrap();
        }
    }
    e.observe(7, 1).unwrap();
    assert_eq!(e.ranks().collect::<Vec<_>>(), vec![29, 9]);
    assert_eq!(e.predict(7), 1);
    assert_eq!(e.predict(3), UNKNOWN);
    e.observe(3, 0).unwrap();
    assert_eq!(e.ranks().collect::<Vec<_>>(), vec![9]);
    assert_eq!(e.predict(3), 0);
    e.reset();
    assert_eq!(e.ranks().collect::<Vec<_>>(), vec![0, 0]);
    assert!((0..128).all(|x| e.predict(x) == UNKNOWN));
    e.restore().unwrap();
    assert_eq!(snapshot(&e), snapshot(&Engine::default()));
}
