//! Rules that connect the columns of one table, and the rows that disagree.
//!
//! The sandboxed worker reads the table as exact integers. The search in this
//! process finds rules and states what is proven about them. The worker then
//! opens the source again and evaluates each rule with its own decimal
//! arithmetic. Both must report the same number of rows and the same rows
//! that disagree. Otherwise nothing is shown.
use super::*;
use std::sync::atomic::AtomicU64;

#[path = "data_rule_search.rs"]
mod search;
use search::{Column, Factor, Findings, Form, Kind, Proof, Role, Rule, Wish};

const TABLES: &[&str] = &["csv", "tsv", "xlsx", "xlsm", "xls", "ods"];
const ROWS: usize = 250_000;
const COLUMNS: usize = 64;
const LARGEST: u64 = 1_000_000_000_000_000_000;
/// Rules in a first answer, in a later one, and pairs of equal columns.
const RULES: usize = 3;
const MORE: usize = 6;
const PAIRS: usize = 12;
/// Rows listed for each rule, and in all when the user asks for the rows.
const PREVIEW: usize = 10;
const LISTED: usize = 200;
const SEARCH_TIME: Duration = Duration::from_secs(90);
const PLAN: &str = "data_plan";

#[derive(Clone, Copy, PartialEq)]
enum Show {
    Rules,
    Rows,
    Equal,
}

struct Request<'a> {
    check: bool,
    show: Show,
    offset: usize,
    file: &'a str,
    sheet: &'a str,
    columns: &'a str,
    /// Rules from an earlier answer about the same version of this file.
    given: Option<&'a Value>,
}

fn keys(value: &Value, expected: &[&str]) -> Result<()> {
    let map = value.as_object().ok_or(PLAN)?;
    (map.len() == expected.len() && expected.iter().all(|k| map.contains_key(*k))).then_some(()).ok_or(PLAN)
}
fn text(value: &Value, limit: usize) -> Result<&str> {
    value.as_str().filter(|s| s.chars().count() <= limit && !s.chars().any(char::is_control)).ok_or(PLAN)
}
fn size(value: &Value, limit: usize) -> Result<usize> {
    value.as_u64().filter(|n| *n <= limit as u64).map(|n| n as usize).ok_or(PLAN)
}

/// Accept only the fields of this operation. A filter, a group or a second
/// table would silently change which rows an answer is about.
fn request(q: &Value) -> Result<Request<'_>> {
    let plan = q["plan"].as_object().ok_or(PLAN)?;
    let plain = plan.iter().all(|(k, v)| match k.as_str() {
        "kind" => v == "rules",
        "rules" => v.is_object(),
        "table" | "join" | "left" | "right" | "terms" | "sort" => v == "",
        "filters" | "metrics" | "group" => v.as_array().is_some_and(Vec::is_empty),
        "format" => v == "none",
        "descending" => v == false,
        "limit" => v == 0,
        _ => false,
    });
    if !plain || plan.get("kind").is_none() || q.get("versions").is_none() {
        return Err(PLAN);
    }
    let r = &q["plan"]["rules"];
    keys(r, &["focus", "show", "offset", "file", "sheet", "columns", "given"])?;
    Ok(Request {
        check: match r["focus"].as_str() {
            Some("check") => true,
            Some("explain") => false,
            _ => return Err(PLAN),
        },
        show: match r["show"].as_str() {
            Some("rules") => Show::Rules,
            Some("rows") => Show::Rows,
            Some("equal") => Show::Equal,
            _ => return Err(PLAN),
        },
        offset: size(&r["offset"], 10_000)?,
        file: text(&r["file"], 200)?,
        sheet: text(&r["sheet"], 200)?,
        columns: text(&r["columns"], 400)?,
        given: Some(&r["given"]).filter(|g| !g.is_null()),
    })
}

/// The one table that a question is about, or the names to choose from.
fn source<'a>(scan: &'a Scan, wanted: &Request) -> std::result::Result<&'a Value, Vec<&'a str>> {
    let tables: Vec<(&Value, &str)> = scan
        .files
        .iter()
        .filter(|f| f["live"] != true)
        .filter_map(|f| Some((f, f["name"].as_str()?)))
        .filter(|(_, name)| TABLES.contains(&extension(Path::new(name)).as_str()))
        .collect();
    if let Some(given) = wanted.given {
        return tables.iter().find(|t| t.0["id"] == given["file"]).map(|t| t.0).ok_or_else(Vec::new);
    }
    let fold = |s: &str| s.trim().to_lowercase();
    let stem = |s: &str| fold(s).rsplit_once('.').map_or_else(|| fold(s), |v| v.0.to_owned());
    // A later question names the file by its grant. A person types its name.
    let named = |t: &&(&Value, &str)| wanted.file.is_empty() || t.0["id"] == wanted.file || fold(t.1) == fold(wanted.file);
    let mut chosen: Vec<_> = tables.iter().filter(named).collect();
    if chosen.is_empty() {
        chosen = tables.iter().filter(|t| stem(t.1) == fold(wanted.file)).collect();
    }
    match chosen[..] {
        [one] => Ok(one.0),
        [] => Err(tables.iter().map(|t| t.1).collect()),
        _ => Err(chosen.iter().map(|t| t.1).collect()),
    }
}

fn decimal(value: i128, scale: u32) -> String {
    let digits = format!("{:0>1$}", value.unsigned_abs(), scale as usize + 1);
    let (whole, part) = digits.split_at(digits.len() - scale as usize);
    let part = part.trim_end_matches('0');
    format!("{}{whole}{}{part}", if value < 0 { "-" } else { "" }, if part.is_empty() { "" } else { "." })
}
fn number(value: &Value, digits: usize, places: usize) -> Result<(i128, u32)> {
    let raw = value.as_str().ok_or(PLAN)?;
    let body = raw.strip_prefix('-').unwrap_or(raw);
    let (whole, part) = body.split_once('.').unwrap_or((body, ""));
    let valid = |s: &str| s.bytes().all(|b| b.is_ascii_digit());
    if whole.is_empty() || !valid(whole) || !valid(part) || whole.len() > digits || part.len() > places || body.ends_with('.') {
        return Err(PLAN);
    }
    let n: i128 = format!("{whole}{part}").parse().map_err(|_| PLAN)?;
    Ok((if raw.starts_with('-') { -n } else { n }, part.len() as u32))
}

fn kind(name: &Value) -> Result<Kind> {
    Ok(match name.as_str() {
        Some("equal") => Kind::Equal,
        Some("parts") => Kind::Parts,
        Some("sum") => Kind::Sum,
        Some("product") => Kind::Product,
        Some("span") => Kind::Span,
        Some("rate") => Kind::Rate,
        Some("offset") => Kind::Offset,
        Some("weighted") => Kind::Weighted,
        _ => return Err(PLAN),
    })
}
fn kind_name(kind: Kind) -> &'static str {
    match kind {
        Kind::Equal => "equal",
        Kind::Parts => "parts",
        Kind::Sum => "sum",
        Kind::Product => "product",
        Kind::Span => "span",
        Kind::Rate => "rate",
        Kind::Offset => "offset",
        Kind::Weighted => "weighted",
    }
}

/// Rules of an earlier answer, with their columns by table position.
fn restore(given: &Value) -> Result<(Vec<usize>, Vec<(Kind, Form, bool)>)> {
    keys(given, &["file", "sheet", "columns", "rules"])?;
    let columns = given["columns"].as_array().filter(|c| (1..=COLUMNS).contains(&c.len())).ok_or(PLAN)?;
    let places = columns.iter().map(|c| size(c, 1 << 20)).collect::<Result<Vec<_>>>()?;
    let limit = columns.len() - 1;
    let rules = given["rules"].as_array().filter(|r| (1..=MORE).contains(&r.len())).ok_or(PLAN)?;
    let rules = rules.iter().map(|r| {
        keys(r, &["kind", "target", "terms", "constant", "denominator", "blank"])?;
        let terms = r["terms"].as_array().filter(|t| (1..COLUMNS).contains(&t.len())).ok_or(PLAN)?;
        let terms = terms.iter().map(|t| {
            keys(t, &["columns", "n"])?;
            let list = t["columns"].as_array().ok_or(PLAN)?.iter().map(|c| size(c, limit)).collect::<Result<Vec<_>>>()?;
            let factor = match list[..] {
                [a] => Factor(a, None),
                [a, b] => Factor(a, Some(b)),
                _ => return Err(PLAN),
            };
            Ok((factor, number(&t["n"], 7, 0)?.0))
        });
        let (constant, scale) = number(&r["constant"], 19, 12)?;
        let form = Form {
            target: size(&r["target"], limit)?,
            terms: terms.collect::<Result<Vec<_>>>()?,
            constant,
            scale,
            denominator: number(&r["denominator"], 7, 0)?.0,
        };
        let distinct: HashSet<_> = form.terms.iter().map(|t| t.0).chain([Factor(form.target, None)]).collect();
        if form.denominator < 1 || distinct.len() != form.terms.len() + 1 || form.terms.iter().any(|t| t.1 == 0) {
            return Err(PLAN);
        }
        Ok((kind(&r["kind"])?, form, r["blank"].as_bool().ok_or(PLAN)?))
    });
    Ok((places, rules.collect::<Result<Vec<_>>>()?))
}

/// The worker's exact columns, and the row of the file that each value is in.
fn load(path: &Path, table: &Value) -> Result<(Vec<Column>, Vec<u32>)> {
    let list = table["columns"].as_array().filter(|c| c.len() <= COLUMNS).ok_or(INVALID)?;
    let rows = size(&table["rows"], ROWS).map_err(|_| INVALID)?;
    let mut file = BufReader::new(open_source(path).map_err(|_| INVALID)?);
    if file.get_ref().metadata().map_err(|_| INVALID)?.len() != (rows * (8 * list.len() + 4)) as u64 {
        return Err(INVALID);
    }
    let mut bytes = vec![0; 8 * rows];
    let mut columns = Vec::with_capacity(list.len());
    for c in list {
        file.read_exact(&mut bytes).map_err(|_| INVALID)?;
        let values: Vec<i64> = bytes.chunks_exact(8).map(|b| i64::from_le_bytes(b.try_into().unwrap())).collect();
        if values.iter().any(|v| *v > search::ODD && v.unsigned_abs() > LARGEST) {
            return Err(INVALID);
        }
        columns.push(Column {
            name: text(&c["name"], 160).map_err(|_| INVALID)?.to_owned(),
            scale: size(&c["scale"], 12).map_err(|_| INVALID)? as u32,
            role: match (c["kind"].as_str(), c["role"].as_str()) {
                (Some("number"), Some("calendar")) => Role::Calendar,
                (Some("number"), Some(_)) => Role::Number,
                (Some("clock"), Some(_)) => Role::Clock,
                (Some("time" | "compact" | "written" | "day_first"), Some(_)) => Role::Moment,
                _ => return Err(INVALID),
            },
            values,
        });
    }
    let mut numbers = vec![0; 4 * rows];
    file.read_exact(&mut numbers).map_err(|_| INVALID)?;
    let numbers: Vec<u32> = numbers.chunks_exact(4).map(|b| u32::from_le_bytes(b.try_into().unwrap())).collect();
    if numbers.windows(2).any(|w| w[0] >= w[1]) {
        return Err(INVALID);
    }
    Ok((columns, numbers))
}

/// Columns the user named, as positions among the number columns. A name
/// that only matches other columns has none.
fn named(table: &Value) -> Result<Vec<Vec<usize>>> {
    let places: HashMap<u64, usize> =
        table["columns"].as_array().ok_or(INVALID)?.iter().enumerate().filter_map(|(i, c)| Some((c["index"].as_u64()?, i))).collect();
    table["named"]
        .as_array()
        .ok_or(INVALID)?
        .iter()
        .map(|n| Ok(n["columns"].as_array().ok_or(INVALID)?.iter().filter_map(|c| places.get(&c.as_u64()?).copied()).collect()))
        .collect()
}

/// Whether a rule involves every group of named columns.
fn whole(rule: &Rule, asked: &[Vec<usize>]) -> bool {
    asked.iter().all(|group| rule.form.columns().any(|c| group.contains(&c)))
}

/// Search the table, or first only the named columns when there are several.
/// Rules among a few columns are then found even when longer ones imply them.
/// When those columns have no rule of their own, look for one that joins them
/// through other columns. The flag says that only the named ones were compared.
fn find(columns: &[Column], asked: &[Vec<usize>], days: bool, limits: &search::Limits) -> (Findings, bool) {
    let mut chosen: Vec<usize> = asked.iter().flatten().copied().collect();
    chosen.sort_unstable();
    chosen.dedup();
    if asked.len() > 1 && chosen.len() > 1 {
        let found = among(columns, &chosen, days, limits);
        let nothing = found.rules.is_empty() && found.similar.is_empty() && found.equal.is_empty();
        if !nothing || found.timed_out || chosen.len() == columns.len() || limits.cancelled.load(Ordering::Relaxed) {
            return (found, true);
        }
    }
    let mut found = search::search(columns, &Wish { asked: asked.to_vec(), days }, limits);
    if asked.len() > 1 {
        for list in [&mut found.rules, &mut found.similar, &mut found.equal] {
            list.retain(|r| whole(r, asked));
        }
    }
    (found, false)
}

fn among(columns: &[Column], chosen: &[usize], days: bool, limits: &search::Limits) -> Findings {
    let part: Vec<Column> = chosen.iter().map(|&c| columns[c].clone()).collect();
    let mut found = search::search(&part, &Wish { asked: Vec::new(), days }, limits);
    for rule in found.rules.iter_mut().chain(&mut found.similar).chain(&mut found.equal) {
        rule.form.target = chosen[rule.form.target];
        for (factor, _) in &mut rule.form.terms {
            *factor = Factor(chosen[factor.0], factor.1.map(|c| chosen[c]));
        }
    }
    found
}

struct Choice {
    rules: Vec<Rule>,
    available: usize,
    /// Several columns were named and no rule has all of them.
    partial: bool,
}

/// The rules that answer the question, the most useful first.
fn choose(found: &mut Findings, wanted: &Request, asked: &[Vec<usize>]) -> Choice {
    let mut list = if wanted.show == Show::Equal {
        std::mem::take(&mut found.equal)
    } else {
        let mut all = std::mem::take(&mut found.rules);
        all.append(&mut found.similar);
        // Two equal columns are an answer only to a question about them, and
        // for one named column only when nothing else explains it.
        if asked.len() > 1 || asked.len() == 1 && !all.iter().any(|r| whole(r, asked)) {
            all.extend(found.equal.iter().cloned());
        }
        all
    };
    // One rule with every named column answers the question by itself.
    let partial = asked.len() > 1 && !list.is_empty() && !list.iter().any(|r| whole(r, asked));
    if !partial {
        list.retain(|r| whole(r, asked));
    }
    if wanted.show == Show::Rows {
        list.retain(|r| !r.disagree.is_empty());
    }
    list.sort_by_key(|r| {
        let result = asked.len() == 1 && asked[0].contains(&r.form.target);
        (!result, (wanted.check || wanted.show == Show::Equal) && r.disagree.is_empty())
    });
    let available = list.len();
    let limit = match (wanted.show, wanted.offset) {
        (Show::Equal, _) => PAIRS,
        (_, 0) => RULES,
        _ => MORE,
    };
    Choice { rules: list.into_iter().skip(wanted.offset).take(limit).collect(), available, partial }
}

struct Sandbox<'a> {
    path: PathBuf,
    scratch: &'a Path,
    root: &'a Path,
    limits: Budget,
    cancelled: &'a AtomicBool,
    events: &'a Option<Channel<Value>>,
}
impl Sandbox<'_> {
    /// One pass over the source. The worker can read this file only.
    fn pass(&self, name: &str, request: &Value) -> Reply {
        check(self.cancelled)?;
        let policy = tree::Scratch::new(Path::new("/private/tmp"))?;
        let command = launch(
            &policy.0.join(format!("{name}.sb")),
            std::slice::from_ref(&self.path),
            Some((self.scratch, self.scratch)),
            None,
            BOOT,
        )?;
        let bytes = serde_json::to_vec(request).map_err(|_| INVALID)?;
        if bytes.len() > 512 * 1024 {
            return Err(LIMIT);
        }
        let result = execute(command, bytes, None, self.root, &self.limits, self.cancelled, self.events)?;
        if result["version"] != request["version"] {
            return Err(CHANGED);
        }
        Ok(result)
    }
}

fn row_digest(rows: &[u32], numbers: &[u32]) -> String {
    let mut digest = Sha256::new();
    for &r in rows {
        digest.update(format!("{},", numbers[r as usize]));
    }
    format!("{:x}", digest.finalize())
}

/// Evaluate the rules again in the worker and join both results. Every count
/// and the full list of disagreeing rows must be the same.
fn recheck(
    sandbox: &Sandbox,
    request: &Value,
    table: &Value,
    rules: &[Rule],
    numbers: &[u32],
    listed: usize,
) -> Result<(Vec<Value>, u64)> {
    const DIFFERENT: &str = "data_verification";
    let stated: Vec<Value> = rules
        .iter()
        .map(|r| {
            let terms: Vec<Value> = r
                .form
                .terms
                .iter()
                .map(|(f, n)| json!({"columns":f.columns().collect::<Vec<_>>(),"n":n.to_string()}))
                .collect();
            json!({
                "terms":terms, "target":r.form.target, "constant":decimal(r.form.constant, r.form.scale),
                "denominator":r.form.denominator.to_string(), "blank":r.blank
            })
        })
        .collect();
    let with_rows = rules.iter().filter(|r| !r.disagree.is_empty()).count().max(1);
    let mut q = request.clone();
    for (key, value) in [
        ("op", json!("rules_check")),
        ("header", table["header"].clone()),
        ("sheet", table["sheet"].clone()),
        ("rows", table["rows"].clone()),
        ("unit", table["unit"].clone()),
        ("width", table["width"].clone()),
        ("label", table["label"]["index"].clone()),
        ("columns", table["columns"].clone()),
        ("rules", json!(stated)),
        ("show", json!(if listed > PREVIEW { listed / with_rows } else { listed })),
    ] {
        q[key] = value;
    }
    let answer = sandbox.pass("check", &q)?;
    let results = answer["rules"].as_array().filter(|a| a.len() == rules.len()).ok_or(INVALID)?;
    let joined = rules
        .iter()
        .zip(stated)
        .zip(results)
        .map(|((rule, mut out), seen)| {
            let digest = row_digest(&rule.disagree, numbers);
            if seen["checked"] != rule.checked
                || seen["disagree"] != rule.disagree.len()
                || seen["skipped"] != numbers.len() - rule.checked
                || seen["digest"] != digest
            {
                return Err(DIFFERENT);
            }
            let (proof, rival) = match rule.proof {
                Proof::Unique(n) => ("unique", Some(n)),
                Proof::Restated(n) => ("restated", Some(n)),
                Proof::Neighbours(n) => ("neighbours", Some(n)),
                Proof::Open => ("open", None),
            };
            out["kind"] = json!(kind_name(rule.kind));
            out["proof"] = json!({"kind":proof,"rival":rival});
            for (key, value) in [("checked", rule.checked), ("disagree", rule.disagree.len()), ("similar", rule.similar)] {
                out[key] = json!(value);
            }
            for key in ["used", "rows", "widest", "digest", "near"] {
                out[key] = seen[key].clone();
            }
            Ok(out)
        })
        .collect::<Result<Vec<_>>>()?;
    Ok((joined, answer["peakBytes"].as_u64().unwrap_or(0)))
}

/// A receipt about a table that was not searched, with the reason.
fn unanswered(status: &str, q: &Value, scan: &Scan, name: &str, mut details: Value, peak: u64) -> Value {
    details["status"] = json!(status);
    let count = |key: &str| details[key].as_u64().unwrap_or(0);
    let counts = (count("rows"), count("total"));
    receipt(q, scan, name, details, counts, peak)
}
fn receipt(q: &Value, scan: &Scan, name: &str, details: Value, (rows, total): (u64, u64), peak: u64) -> Value {
    let sources: Vec<&str> = if name.is_empty() { Vec::new() } else { vec![name] };
    json!({
        "plan":q["plan"], "version":scan.version(), "columns":[], "rows":[], "matched":rows.to_string(),
        "total":total.to_string(), "limited":false, "cached":false, "complete":rows == total,
        "approximate":false, "citations":[], "sources":sources, "sql":"", "parameters":[], "warnings":[],
        "peakBytes":peak, "rules":details
    })
}

#[allow(clippy::too_many_arguments)]
pub(in super::super) fn run(
    home: &Path,
    root: &Path,
    db: &Connection,
    q: &Value,
    scan: &Scan,
    cancelled: &AtomicBool,
    events: &Option<Channel<Value>>,
    started: Instant,
) -> Reply {
    let mut answer = answer(home, root, db, q, scan, cancelled, events, started)?;
    answer["elapsedMs"] = json!(started.elapsed().as_millis() as u64);
    Ok(answer)
}

#[allow(clippy::too_many_arguments)]
fn answer(
    home: &Path,
    root: &Path,
    db: &Connection,
    q: &Value,
    scan: &Scan,
    cancelled: &AtomicBool,
    events: &Option<Channel<Value>>,
    started: Instant,
) -> Reply {
    let wanted = request(q)?;
    let given = wanted.given.map(restore).transpose()?;
    let file = match source(scan, &wanted) {
        Ok(file) => file,
        Err(_) if given.is_some() => return Err(CHANGED),
        Err(names) => {
            let status = if names.is_empty() { "unsupported" } else { "choose" };
            let details = json!({"files":names.iter().take(20).collect::<Vec<_>>(),"fileCount":names.len()});
            return Ok(unanswered(status, q, scan, "", details, 0));
        }
    };
    let name = file["name"].as_str().ok_or(INVALID)?;
    let owner = key(&q["owner"])?;
    let _home_lock = lock(home)?;
    let _work_lock = lock(root)?;
    if work_root(home, db)? != root {
        return Err(CHANGED);
    }
    let internal = metadata(home)?.dev() == metadata(root)?.dev();
    let used = if internal { usage(root, 0)? } else { 0 };
    let mut limits = budget(q, &hardware(), internal, free(root)?, used)?;
    limits.started = started;
    limits.timeout = Duration::from_secs(900);
    let job = Allocation::create(home, db, root, owner, "", "")?;
    let scratch = JobDir(job.path(), job, db);
    limits.inactive = used;
    limits.tracked = vec![scratch.0.clone()];
    let (threads, applied) = (limits.threads as usize, limits.applied());
    let sandbox = Sandbox {
        path: PathBuf::from(file["path"].as_str().ok_or(INVALID)?),
        scratch: &scratch.0,
        root,
        limits,
        cancelled,
        events,
    };

    let base = json!({
        "op":"rules_read", "file":{"path":file["path"],"name":name}, "version":file["version"],
        "scratch":scratch.0, "limit":ROWS
    });
    let mut read = base.clone();
    read["sheet"] = json!(given.as_ref().map_or(wanted.sheet, |_| wanted.given.and_then(|g| g["sheet"].as_str()).unwrap_or("")));
    read["columns"] = json!(if given.is_some() { "" } else { wanted.columns });
    read["keep"] = json!(given.as_ref().map(|g| &g.0));
    let mut table = sandbox.pass("read", &read)?;
    let mut peak = table["peakBytes"].as_u64().unwrap_or(0);
    let total = table["total"].as_u64().unwrap_or(0);
    for (key, value) in [("file", &file["id"]), ("name", &file["name"])] {
        table[key] = value.clone();
    }
    for key in ["peakBytes", "version"] {
        table.as_object_mut().ok_or(INVALID)?.remove(key);
    }
    if table["rows"] == 0 {
        let status = if table["unknownSheet"] == true { "sheet" } else { "empty" };
        return Ok(unanswered(status, q, scan, name, table, peak));
    }
    let (columns, numbers) = load(&scratch.0.join("columns.bin"), &table)?;
    let rows = numbers.len();
    let asked = named(&table)?;
    let missed = !wanted.columns.is_empty() && asked.iter().all(Vec::is_empty);
    if missed || columns.len() < 2 || rows < 4 {
        let status = if missed { "columns" } else { "few" };
        return Ok(unanswered(status, q, scan, name, table, peak));
    }
    let days = table["unit"] == "day";

    let choice = if let Some((places, rules)) = given {
        // The same version is read in the same way, so nothing can be missing.
        let at = |p: usize| table["columns"].as_array()?.iter().position(|c| c["index"] == p);
        let map = places.iter().map(|&p| at(p).ok_or(CHANGED)).collect::<Result<Vec<_>>>()?;
        let rules = rules.into_iter().map(|(kind, mut form, blank)| {
            form.target = map[form.target];
            for (factor, _) in &mut form.terms {
                *factor = Factor(map[factor.0], factor.1.map(|c| map[c]));
            }
            check(cancelled)?;
            search::given(&columns, kind, form, blank).ok_or(CHANGED)
        });
        let rules = rules.collect::<Result<Vec<_>>>()?;
        Choice { available: rules.len(), rules, partial: false }
    } else {
        let last = AtomicU64::new(0);
        let begin = Instant::now();
        let report = |done: usize, count: usize| {
            let now = begin.elapsed().as_millis() as u64;
            if count >= 500 && now >= last.load(Ordering::Relaxed) + 150 {
                last.store(now, Ordering::Relaxed);
                notify(events, "rules_search", done as u64, count as u64);
            }
        };
        notify(events, "rules_search", 0, 0);
        let bounds = search::Limits { threads, deadline: begin + SEARCH_TIME, cancelled, progress: &report };
        let groups: Vec<Vec<usize>> = asked.iter().filter(|g| !g.is_empty()).cloned().collect();
        let (mut found, within) = find(&columns, &groups, days, &bounds);
        check(cancelled)?;
        table["equal"] = json!(found.equal.len());
        table["searched"] = json!(found.searched);
        table["within"] = json!(within);
        table["weak"] = json!(found.weak);
        let c = &found.coverage;
        table["coverage"] = json!({
            "combinations":c.combinations, "examined":c.examined, "excluded":c.excluded, "sparse":c.sparse,
            "largest":c.largest, "steady":c.steady, "rows":c.fewest, "timedOut":found.timed_out
        });
        choose(&mut found, &wanted, &groups)
    };
    table["available"] = json!(choice.available);
    table["partial"] = json!(choice.partial);
    table["status"] = json!(if choice.rules.is_empty() { "none" } else { "found" });
    drop(columns);
    table["rules"] = if choice.rules.is_empty() {
        json!([])
    } else {
        let listed = match wanted.show {
            Show::Rules => PREVIEW,
            Show::Rows => LISTED,
            Show::Equal => 0,
        };
        let (rules, second) = recheck(&sandbox, &base, &table, &choice.rules, &numbers, listed)?;
        peak = peak.max(second);
        json!(rules)
    };
    if sandbox.limits.over_quota()? {
        return Err(DISK);
    }
    let mut answer = receipt(q, scan, name, table, (rows as u64, total), peak);
    answer["counts"] = json!([{"id":"t0","rows":total.to_string()}]);
    answer["executionBudget"] = applied.receipt();
    Ok(answer)
}

#[cfg(test)]
#[path = "data_rules_tests.rs"]
mod tests;
