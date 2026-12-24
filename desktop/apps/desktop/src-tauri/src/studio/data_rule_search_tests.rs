use super::*;

fn column(name: &str, scale: u32, values: Vec<i64>) -> Column {
    Column { name: name.into(), scale, values, ..Column::default() }
}
fn dates(name: &str, values: Vec<i64>) -> Column {
    Column { role: Role::Moment, ..column(name, 0, values) }
}
fn random(dice: &mut Dice, rows: usize, from: i64, below: usize) -> Vec<i64> {
    (0..rows).map(|_| from + dice.below(below) as i64).collect()
}
fn limits(cancelled: &AtomicBool, seconds: u64) -> Limits<'_> {
    Limits { threads: 2, deadline: Instant::now() + Duration::from_secs(seconds), cancelled, progress: &|_, _| {} }
}
fn run(columns: &[Column]) -> Findings {
    search(columns, &Wish { asked: Vec::new(), days: true }, &limits(&AtomicBool::new(false), 60))
}
fn text(columns: &[Column], rule: &Rule) -> String {
    let form = &rule.form;
    let weight = |n: i128| if n == 1 { String::new() } else { format!("{n} ") };
    let mut terms: Vec<String> = form
        .terms
        .iter()
        .map(|(f, n)| weight(*n) + &f.columns().map(|c| columns[c].name.as_str()).collect::<Vec<_>>().join(" x "))
        .collect();
    if form.constant != 0 {
        terms.push(format!("{}e-{}", form.constant, form.scale));
    }
    format!("{}{} = {}", weight(form.denominator), columns[form.target].name, terms.join(" + "))
}
fn texts(columns: &[Column], rules: &[Rule]) -> Vec<String> {
    rules.iter().map(|r| text(columns, r)).collect()
}

/// Orders with a price in cents, one mistyped total and 30 days to pay.
fn orders(rows: usize) -> Vec<Column> {
    let mut dice = Dice(11);
    let quantity = random(&mut dice, rows, 2, 40);
    let price: Vec<i64> = random(&mut dice, rows, 3, 900).iter().map(|p| p * 100).collect();
    let net: Vec<i64> = quantity.iter().zip(&price).map(|(q, p)| q * p).collect();
    let vat: Vec<i64> = net.iter().map(|n| n * 17 / 100).collect();
    let mut gross: Vec<i64> = net.iter().zip(&vat).map(|(n, v)| n + v).collect();
    gross[7] += 900;
    let day = random(&mut dice, rows, 19_000, 900);
    let due = day.iter().map(|d| d + 30).collect();
    vec![
        column("Quantity", 0, quantity),
        column("Unit price", 2, price),
        column("Net", 2, net),
        column("VAT", 2, vat),
        column("Total", 2, gross),
        dates("Ordered", day),
        dates("Due", due),
        column("Weight", 1, random(&mut dice, rows, 5, 700)),
    ]
}

#[test]
fn everyday_rules_are_found_with_their_rows() {
    let columns = orders(60);
    let found = run(&columns);
    let rules = texts(&columns, &found.rules);
    assert_eq!(rules[0], "Total = Net + VAT", "{rules:?}");
    assert_eq!(found.rules[0].disagree, [7]);
    assert!(matches!(found.rules[0].proof, Proof::Restated(rival) if rival < 59), "{:?}", found.rules[0].proof);
    for expected in ["Net = Quantity x Unit price", "100 VAT = 17 Net", "Due = Ordered + 30e-0"] {
        let rule = found.rules.iter().find(|r| text(&columns, r) == expected).unwrap_or_else(|| panic!("{expected}: {rules:?}"));
        assert!(rule.disagree.is_empty() && matches!(rule.proof, Proof::Unique(_)), "{expected}: {:?}", rule.proof);
    }
    assert_eq!(rules.len(), 4, "{rules:?}");
    assert_eq!(found.coverage.largest, 4);
}

/// Whole amounts have an exact tax. A few others are rounded to the cent,
/// and then Total = 1.17 * Net fits nearly as many rows as the real sum.
#[test]
fn a_wrong_total_is_found_beside_a_rounded_tax() {
    for (rows, rounded, wrong) in [(15, vec![3], vec![8]), (40, vec![5], vec![7, 20, 31]), (100, vec![3, 50], vec![61]), (300, vec![9, 80, 200], vec![4, 150])] {
        let mut dice = Dice(31);
        let mut net: Vec<i64> = random(&mut dice, rows, 20, 900).iter().map(|n| n * 100).collect();
        rounded.iter().for_each(|&r: &usize| net[r] += 37);
        let vat: Vec<i64> = net.iter().map(|n| (n * 17 + 50) / 100).collect();
        let mut total: Vec<i64> = net.iter().zip(&vat).map(|(n, v)| n + v).collect();
        wrong.iter().for_each(|&r: &usize| total[r] -= 25_000);
        let columns = [column("Net", 2, net), column("VAT", 2, vat), column("Total", 2, total)];
        let found = run(&columns);
        let listed: Vec<_> = found.rules.iter().map(|r| (text(&columns, r), r.disagree.iter().map(|r| *r as usize).collect())).collect();
        assert_eq!(listed, [("Total = Net + VAT".to_owned(), wrong), ("100 VAT = 17 Net".to_owned(), rounded)]);
        assert_eq!(found.weak, 0);
    }
}

/// Every deduction is a fixed share of the pay, so many rules are equally
/// exact. The one that people mean must not disappear with its wrong row.
#[test]
fn a_wrong_net_pay_is_found_among_fixed_deductions() {
    let mut dice = Dice(8);
    let gross: Vec<i64> = random(&mut dice, 60, 50, 250).iter().map(|g| g * 10_000).collect();
    let [tax, pension] = [10, 6].map(|share| gross.iter().map(|g| g * share / 100).collect::<Vec<i64>>());
    let mut net: Vec<i64> = (0..60).map(|r| gross[r] - tax[r] - pension[r]).collect();
    net[44] += 5_000;
    let columns = [column("Gross", 2, gross), column("Tax", 2, tax), column("Pension", 2, pension), column("Net pay", 2, net)];
    let found = run(&columns);
    let rules = texts(&columns, &found.rules);
    let pay = found.rules.iter().find(|r| text(&columns, r) == "Net pay = Gross + -1 Tax + -1 Pension").unwrap_or_else(|| panic!("{rules:?}"));
    assert_eq!((&pay.disagree[..], pay.proof), (&[44][..], Proof::Open));
}

/// Small numbers in a few rows fit some sum by accident. Amounts do not.
#[test]
fn a_few_answers_from_one_to_five_have_no_rule() {
    let mut dice = Dice(55);
    let fitted = (0..40).filter(|i| {
        let columns: Vec<Column> = (0..5).map(|c| column(&format!("Question {c}"), 0, random(&mut dice, 4 + i % 3, 1, 5))).collect();
        !run(&columns).rules.is_empty()
    });
    assert_eq!(fitted.count(), 0);
    let [net, vat] = [90_000, 9_000].map(|most| random(&mut dice, 4, 1_000, most));
    let total = net.iter().zip(&vat).map(|(n, v)| n + v).collect();
    let columns = [column("Net", 2, net), column("VAT", 2, vat), column("Total", 2, total)];
    assert_eq!(texts(&columns, &run(&columns).rules), ["Total = Net + VAT"]);
}

#[test]
fn unrelated_columns_have_no_rule() {
    let mut dice = Dice(5);
    let columns: Vec<Column> = (0..10).map(|i| column(&format!("Value {i}"), 1, random(&mut dice, 700, 100, 9_000))).collect();
    let found = run(&columns);
    assert!(found.rules.is_empty() && found.equal.is_empty(), "{:?}", texts(&columns, &found.rules));
    // Pairs, triples and sets of four, each with a proof that it has no rule.
    let c = &found.coverage;
    assert_eq!((c.combinations, c.examined, c.excluded, c.largest), (45 + 120 + 210, 375, 375, 4));
}

fn long_total(rows: usize) {
    let mut dice = Dice(77);
    let mut columns: Vec<Column> = (0..23).map(|i| column(&format!("Item {i}"), 0, random(&mut dice, rows, 1, 50_000))).collect();
    let mut total: Vec<i64> = (0..rows).map(|r| columns[2..14].iter().map(|c| c.values[r]).sum()).collect();
    total[321] -= 60;
    columns.push(column("Total", 0, total));
    let begin = Instant::now();
    let found = run(&columns);
    let rules = texts(&columns, &found.rules);
    assert_eq!(rules.len(), 1, "{rules:?}");
    assert_eq!((found.rules[0].form.terms.len(), &found.rules[0].disagree[..]), (12, &[321][..]));
    assert!(matches!(found.rules[0].proof, Proof::Unique(rival) if rival < rows - 1), "{:?}", found.rules[0].proof);
    println!("{rows} rows: {:?}", begin.elapsed());
}

#[test]
fn a_long_total_is_found_among_24_columns() {
    long_total(400);
}

/// The size that a question must handle well. Set CARGO_PROFILE_TEST_OPT_LEVEL=3
/// and CARGO_PROFILE_DEV_OPT_LEVEL=3, because the search has a time limit.
#[test]
#[ignore = "requires an optimised build"]
fn a_long_total_is_found_among_24_columns_and_10_000_rows() {
    long_total(10_000);
}

#[test]
fn yearly_rules_are_shown_once_and_equal_columns_apart() {
    let mut dice = Dice(3);
    let mut columns = Vec::new();
    for year in 2021..2025 {
        let [a, b] = [0, 1].map(|_| random(&mut dice, 90, 10, 5_000));
        let sum = a.iter().zip(&b).map(|(a, b)| a + b).collect();
        columns.extend([column(&format!("Sales {year}"), 0, a), column(&format!("Fees {year}"), 0, b), column(&format!("Total {year}"), 0, sum)]);
    }
    let mut copy = columns[0].values.clone();
    copy[4] += 1;
    columns.push(column("Sales again", 0, copy));
    let found = run(&columns);
    assert_eq!(found.rules.len(), 1, "{:?}", texts(&columns, &found.rules));
    assert_eq!((found.rules[0].similar, found.similar.len()), (3, 3));
    assert_eq!(texts(&columns, &found.equal), ["Sales again = Sales 2021"]);
    assert_eq!(found.equal[0].disagree, [4]);
}

#[test]
fn a_part_in_one_row_leaves_the_rule_without_it() {
    let mut dice = Dice(21);
    let [a, b, other] = [0, 1, 2].map(|_| random(&mut dice, 90, 100, 9_000));
    let mut refund = vec![0; 90];
    refund[33] = 451;
    // Net is the total in all rows but one, where a refund was taken off.
    let net: Vec<i64> = (0..90).map(|r| a[r] - refund[r]).collect();
    let pair = [column("Total", 2, a.clone()), column("Refund", 2, refund.clone()), column("Net", 2, net), column("Other", 2, other)];
    let found = run(&pair);
    assert!(found.rules.is_empty(), "{:?}", texts(&pair, &found.rules));
    assert_eq!((found.equal.len(), found.weak, &found.equal[0].disagree[..]), (1, 0, &[33][..]));
    // The same with two parts and a total.
    let total: Vec<i64> = (0..90).map(|r| a[r] + b[r] - refund[r]).collect();
    let sum = [column("Net", 2, a), column("VAT", 2, b), column("Refund", 2, refund), column("Total", 2, total)];
    let found = run(&sum);
    assert_eq!(texts(&sum, &found.rules), ["Total = Net + VAT"]);
    assert_eq!(found.rules[0].disagree, [33]);
}

#[test]
fn empty_parts_count_as_zero_only_when_the_rows_say_so() {
    let mut dice = Dice(9);
    let [mut a, b, c] = [0, 1, 2].map(|_| random(&mut dice, 80, 10, 900));
    let mut total: Vec<i64> = (0..80).map(|r| a[r] + b[r] + c[r]).collect();
    for r in (0..80).step_by(4) {
        total[r] -= a[r];
        a[r] = GAP;
    }
    let table = |total: &[i64]| [("Bread", &a), ("Milk", &b), ("Fruit", &c)].map(|(n, v)| column(n, 0, v.clone())).into_iter().chain([column("Total", 0, total.to_vec())]).collect::<Vec<_>>();
    let columns = table(&total);
    let rule = &run(&columns).rules[0];
    assert_eq!((text(&columns, rule).as_str(), rule.blank, rule.checked, rule.disagree.len()), ("Total = Bread + Milk + Fruit", true, 80, 0));
    // With other totals in those rows, an empty cell is a missing value.
    for r in (0..80).step_by(4) {
        total[r] += 17 + r as i64;
    }
    let columns = table(&total);
    let rule = &run(&columns).rules[0];
    assert_eq!((rule.blank, rule.checked, rule.disagree.len()), (false, 60, 0));
}

#[test]
fn a_product_needs_rows_that_only_a_product_explains() {
    // Nearly every factor and result is zero, so most rows say nothing. In
    // the first table some results are not zero although a factor is.
    let mut dice = Dice(21);
    for (stray, expected) in [(30, false), (0, true)] {
        let rows = 400;
        let count: Vec<i64> = (0..rows).map(|r| if r % 13 == 0 { 2 + dice.below(9) as i64 } else { 0 }).collect();
        let price = random(&mut dice, rows, 3, 60);
        let mut cost: Vec<i64> = count.iter().zip(&price).map(|(a, b)| a * b).collect();
        for r in 0..stray {
            cost[r * 13 + 1] = 5 + dice.below(300) as i64;
        }
        let columns = [column("Count", 0, count), column("Price", 0, price), column("Cost", 0, cost)];
        let found = run(&columns);
        let shown = texts(&columns, &found.rules).contains(&"Cost = Count x Price".to_owned());
        assert_eq!(shown, expected, "{:?}", texts(&columns, &found.rules));
    }
}

#[test]
fn stop_and_the_time_limit_end_the_search() {
    let columns = orders(400);
    let stopped = search(&columns, &Wish::default(), &limits(&AtomicBool::new(true), 60));
    assert!(stopped.rules.is_empty() && !stopped.timed_out && stopped.coverage.combinations == 0);
    let late = search(&columns, &Wish::default(), &limits(&AtomicBool::new(false), 0));
    assert!(late.timed_out && late.coverage.examined < late.coverage.combinations, "{:?}", late.coverage);
}

#[test]
fn a_stated_rule_is_checked_as_it_was_stated() {
    let columns = orders(60);
    let first = run(&columns).rules.remove(0);
    let again = given(&columns, first.kind, first.form.clone(), first.blank).unwrap();
    assert_eq!((again.checked, &again.disagree), (first.checked, &first.disagree));
    let wrong = Form { constant: 1, ..first.form };
    assert_eq!(given(&columns, first.kind, wrong, false).unwrap().disagree.len(), 60);
}

// Proofs ----------------------------------------------------------------------

/// Rank over the integers.
fn rank(mut rows: Vec<Vec<i128>>) -> usize {
    let mut rank = 0;
    for c in 0..rows.first().map_or(0, Vec::len) {
        let Some(at) = (rank..rows.len()).find(|&r| rows[r][c] != 0) else { continue };
        rows.swap(rank, at);
        let pivot = rows[rank].clone();
        for row in &mut rows[rank + 1..] {
            let factor = row[c];
            for (v, p) in row.iter_mut().zip(&pivot) {
                *v = *v * pivot[c] - p * factor;
            }
            let shared = row.iter().fold(0, |g, v| gcd(g, v.unsigned_abs())).max(1) as i128;
            row.iter_mut().for_each(|v| *v /= shared);
        }
        rank += 1;
    }
    rank
}

/// The most rows that any other rule fits. A best rule is fixed by some of
/// its rows, or leaves a choice that can also avoid the given rule, so it is
/// enough to extend every independent set of rows. Rows are (1, inputs, y).
fn best_other(rows: &[Vec<i128>], follows: impl Fn(&[i128]) -> bool) -> usize {
    let size = rows[0].len() - 1;
    let mut most = 0;
    for count in 1..=size {
        for set in combinations(rows.len(), count) {
            let chosen: Vec<Vec<i128>> = set.iter().map(|&r| rows[r].clone()).collect();
            if rank(chosen.iter().map(|r| r[..size].to_vec()).collect()) < count || count == size && chosen.iter().all(|r| follows(r)) {
                continue;
            }
            let joined = |r: &&Vec<i128>| rank(chosen.iter().cloned().chain([(*r).clone()]).collect()) == count;
            most = most.max(rows.iter().filter(joined).count());
        }
    }
    most
}

/// Small tables with many repeated values, a planted rule and stray rows.
fn planted(dice: &mut Dice, inputs: usize, rows: usize, weights: &[i128]) -> (Vec<Column>, Form) {
    let mut columns: Vec<Column> = (0..inputs).map(|i| column(&format!("x{i}"), 0, random(dice, rows, 0, 4))).collect();
    let mut output: Vec<i64> = (0..rows).map(|r| (0..inputs).map(|i| weights[i] as i64 * columns[i].values[r]).sum()).collect();
    for _ in 0..dice.below(3) {
        output[dice.below(rows)] += 1 + dice.below(3) as i64;
    }
    columns.push(column("y", 0, output));
    let terms = (0..inputs).map(|i| (Factor(i, None), weights[i])).collect();
    (columns, Form { target: inputs, terms, constant: 0, scale: 0, denominator: 1 })
}

#[test]
fn every_proven_bound_holds_against_all_other_rules() {
    let mut dice = Dice(0x5eed);
    for (inputs, rows, trials) in [(1, 14, 150), (2, 13, 150), (3, 11, 80), (4, 11, 40)] {
        let (mut proven, mut tight) = (0, 0);
        for _ in 0..trials {
            let weights: Vec<i128> = (0..inputs).map(|_| 1 + dice.below(3) as i128).collect();
            let (columns, form) = planted(&mut dice, inputs, rows, &weights);
            let tally = follow(&columns, &form, false, Some(false)).unwrap();
            let table: Vec<Vec<i128>> =
                (0..rows).map(|r| std::iter::once(1).chain(columns.iter().map(|c| c.values[r] as i128)).collect()).collect();
            let follows = |row: &[i128]| (0..inputs).map(|i| weights[i] * row[i + 1]).sum::<i128>() == row[inputs + 1];
            let truth = best_other(&table, follows);
            let agree = rows - tally.disagree.len();
            match prove(&columns, &form, &tally, &mut Vec::new()).unwrap().0 {
                Proof::Unique(rival) => {
                    assert!(truth <= rival && rival < agree, "{inputs} inputs: {truth} {rival} {agree} {table:?}");
                    proven += 1;
                    tight += usize::from(truth == rival);
                }
                Proof::Open => {}
                other => panic!("{other:?}"),
            }
        }
        assert!(4 * proven > trials && tight > 0, "{inputs} inputs: {proven} proven, {tight} tight");
    }
}

#[test]
fn groups_of_rows_never_promise_more_than_every_hyperplane_allows() {
    let mut dice = Dice(0xb0b);
    for size in 2..=5 {
        for _ in 0..60 {
            let rows: Vec<Vec<u64>> =
                (0..12).map(|_| std::iter::once(1).chain((1..size).map(|_| dice.below(4) as u64)).collect()).collect();
            let features = |r: u32| rows[r as usize].clone();
            let Some(most) = shared(|| 0..12_u32, features, 12, size) else { continue };
            let wide = |r: &[u64]| r.iter().map(|v| *v as i128).collect::<Vec<_>>();
            let truth = combinations(12, size - 1)
                .into_iter()
                .map(|set| set.iter().map(|&r| wide(&rows[r])).collect::<Vec<_>>())
                .filter(|set| rank(set.clone()) == size - 1)
                .map(|set| rows.iter().filter(|r| rank(set.iter().cloned().chain([wide(r)]).collect()) < size).count())
                .max();
            assert_eq!(Some(most), truth);
            assert!(12 - groups(0..12, features, 12, size) >= most);
        }
    }
}

#[test]
fn other_sums_of_neighbours_are_counted_on_every_row() {
    // More columns than rows, so only sums of neighbours can be compared.
    let mut dice = Dice(0xadd);
    for trial in 0..30 {
        let mut columns: Vec<Column> = (0..12).map(|i| column(&format!("Month {i}"), i % 2, random(&mut dice, 9, 0, if trial % 3 == 0 { 2 } else { 90 }))).collect();
        columns[5].values[2] = GAP;
        let total: Vec<i64> = (0..9)
            .map(|r| columns.iter().map(|c| if c.values[r] == GAP { 0 } else { c.values[r] * if c.scale == 0 { 10 } else { 1 } }).sum())
            .collect();
        columns.push(column("Total", 1, total));
        let found = run(&columns);
        let Some(rule) = found.rules.iter().find(|r| r.form.target == 12 && r.form.terms.len() == 12) else { continue };
        let value = |c: usize, r: usize| Some(columns[c].values[r]).filter(|v| *v > ODD).unwrap_or(0) * if columns[c].scale == 0 { 10 } else { 1 };
        // One empty cell is too little to say that it means zero.
        assert_eq!((rule.blank, rule.checked), (false, 8));
        let truth = (0..12)
            .flat_map(|i| (i + 2..=12).map(move |j| (i, j)))
            .filter(|run| *run != (0, 12))
            .map(|(i, j)| (0..9).filter(|&r| r != 2 && (i..j).map(|c| value(c, r)).sum::<i64>() == value(12, r)).count())
            .max()
            .unwrap();
        assert_eq!(rule.proof, if truth < 8 { Proof::Neighbours(truth) } else { Proof::Open });
    }
    // The large table: the first two parts alone fit all but 60 of its rows,
    // far more than its sample has.
    let rows = 20_000;
    let [a, b] = [0, 1].map(|_| random(&mut dice, rows, 100, 90_000));
    let c: Vec<i64> = (0..rows).map(|r| if r % 333 == 1 { 5 + r as i64 } else { 0 }).collect();
    let total: Vec<i64> = (0..rows).map(|r| a[r] + b[r] + c[r] + if r % 170 == 3 { 40 } else { 0 }).collect();
    let columns = [column("Land", 0, a), column("House", 0, b), column("Garage", 0, c), column("Total value", 0, total)];
    let found = run(&columns);
    assert_eq!(texts(&columns, &found.rules), ["Total value = Land + House + Garage"]);
    let (rule, less) = (&found.rules[0], rows - found.rules[0].disagree.len() - rows.div_ceil(333));
    match rule.proof {
        Proof::Unique(rival) | Proof::Neighbours(rival) => assert!(rival >= less, "{:?} {less}", rule.proof),
        Proof::Open => {}
        other => panic!("{other:?}"),
    }
}

#[test]
fn a_restated_rule_needs_its_multiple_in_every_row() {
    // Rows 5, 11, 17 and so on are not among the 10,000 sampled ones.
    let mut dice = Dice(40);
    let net = random(&mut dice, 12_000, 10, 9_000);
    for broken in [false, true] {
        let mut fee: Vec<i64> = net.iter().map(|n| 2 * n).collect();
        let mut total: Vec<i64> = net.iter().zip(&fee).map(|(a, b)| a + b).collect();
        total[5] += 4;
        fee[5] += i64::from(broken);
        let columns = [column("Net", 0, net.clone()), column("Fee", 0, fee), column("Total", 0, total)];
        let found = run(&columns);
        let sum = found.rules.iter().find(|r| text(&columns, r) == "Total = Net + Fee");
        assert_eq!(sum.is_some_and(|r| matches!(r.proof, Proof::Restated(_))), !broken, "{:?}", texts(&columns, &found.rules));
        assert!(found.rules.iter().all(|r| r.disagree.len() <= 1));
    }
}
