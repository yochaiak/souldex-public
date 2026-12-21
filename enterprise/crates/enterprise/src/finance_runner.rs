//! One approved additive metric on one immutable, headered CSV. The gateway
//! owns source SHA verification, policy, lease and approved-definition binding.
//! One fixed projection computes all checks in one literal-file sandbox.
use crate::{
    data_runner::{DataRunner, QualitySource, RunnerError, RunnerFailure},
    metrics::{ColumnType, CurrencyScale, MetricDefinition},
    spill::SpillAllocation,
};
use serde::{Deserialize, Serialize};
use std::time::Duration;

use RunnerFailure::{InvalidMetric, InvalidOutput, SchemaMismatch};

/// Native bridge to the signed desktop implementation. It fixes the same
/// DuckDB restrictions as data_worker.run's scheduled recheck and delegates
/// table registration and typed comparisons to the same installed modules.
/// No caller controls a command, relation, path, predicate or SQL fragment.
#[cfg(target_os = "macos")]
macro_rules! finance_boot {
    ($settings:literal, $directories:literal, $disk_error:literal $(,)?) => {
        concat!(r#"import sys,json,csv
sys.path.extend(sys.argv[1:])
import datetime,decimal,duckdb,data_worker as worker
from data_readers import check,ident,register
from data_query import comparison
def calculate(q):
    plan=q['finance']
    path=q['file']['path']
    # The desktop reader can normalize or disambiguate labels. Governance
    # requires the original header as well as the resulting ordered types.
    with open(path,'rb') as src:
        raw=src.readline(131073)
    check(len(raw)<=131072,'data_schema')
    names=next(csv.reader([raw.decode('utf-8-sig')],strict=True))
    check(names==[f[0] for f in plan['schema']],'data_schema')
"#,
            $settings,
            r#"        db.execute('SET enable_progress_bar=false')
        db.execute('SET allowed_paths = ?',[[path]])
"#,
            $directories,
            r#"        db.execute('SET enable_external_access=false')
        db.execute('SET lock_configuration=true')
        tables=register(db,q['file'],'t0','',8192,lambda *_:None)
        check(len(tables)==1 and tables[0]['id']=='t0' and tables[0]['kind']=='table'
              and tables[0].get('header') is True,'data_schema')
        schema=[[name,kind] for name,kind,*_ in db.execute('DESCRIBE t0').fetchall()]
        check(schema==[['__row','BIGINT']]+plan['schema'],'data_schema')
        types=dict(plan['schema'])
        key,amount,period,unit=(plan[f] for f in ('record_key','amount','period_column','currency_column'))
        check(len({key,amount,period,unit})==4 and types[amount]=='DECIMAL(38,12)' and
              types[unit]=='VARCHAR' and types[period] in ('VARCHAR','DECIMAL(38,12)','DATE')
              and types[key] in ('VARCHAR','DECIMAL(38,12)'),'data_schema')
        # Match the signed recheck guard for ambiguous additional currency fields.
        for name in types:
            if name.casefold() in ('currency','currency_code','ccy','מטבע','קוד מטבע'):
                check(name==unit,'data_currency')
        args=[]
        raw=plan['period']
        if types[period]=='DATE':
            raw=datetime.date.fromisoformat(raw)
        filters=[comparison(ident(period),types[period],'=',raw,args),
                 comparison(ident(unit),types[unit],'=',plan['currency'],args)]
        # No WHERE on t0: keys must be unique across the whole object, even
        # for other periods/currencies. Each masked count is checked in Rust.
        scope=' AND '.join(filters)
        sql=f"""SELECT count(*),count(DISTINCT k),
            count(k),count(*) FILTER (WHERE k IS NULL),
            count(p),count(*) FILTER (WHERE p IS NULL),
            count(c),count(*) FILTER (WHERE c IS NULL),
            count(*) FILTER (WHERE hit),count(*) FILTER (WHERE hit IS NOT TRUE),
            count(CASE WHEN hit THEN 1 END),
            count(a) FILTER (WHERE hit),count(*) FILTER (WHERE hit AND a IS NULL),
            sum(a) FILTER (WHERE hit)
            FROM (SELECT {ident(key)} AS k,{ident(period)} AS p,{ident(unit)} AS c,
                         {ident(amount)} AS a,({scope}) AS hit FROM t0) AS entries"""
        row=db.execute(sql,args).fetchone()
        names=('total','distinct_keys','key_present','key_missing','period_present','period_missing',
               'currency_present','currency_missing','matched','excluded','filtered_count','present','missing')
        check(len(row)==len(names)+1 and (row[-1] is None or isinstance(row[-1],decimal.Decimal)),'data_numeric')
        return dict(version=q['version'],sum=None if row[-1] is None else format(row[-1],'f'),
                    **{key:str(n) for key,n in zip(names,row)})
try:
    worker.send({'result':calculate(json.load(sys.stdin))})
except (MemoryError,duckdb.OutOfMemoryException):
    worker.send({'error':'data_memory'})
"#,
            $disk_error,
            r#"except Exception as error:
    code={'data_changed':'data_changed','data_schema':'finance_schema',
          'data_currency':'finance_schema'}.get(str(error),'finance_invalid')
    worker.send({'error':code})
"#,
        )
    };
}

// Keep the original read-only bridge byte-for-byte stable. A configured
// scratch allocation selects a separate bridge and runtime fingerprint.
#[cfg(target_os = "macos")]
pub(crate) const BOOT: &str = finance_boot!(
    r#"    with duckdb.connect(config={'threads':'1','memory_limit':'512MiB',
            'temp_directory':'','autoinstall_known_extensions':'false',
            'autoload_known_extensions':'false','allow_community_extensions':'false',
            'allow_unsigned_extensions':'false','python_enable_replacements':'false'}) as db:
"#,
    "",
    ""
);

#[cfg(target_os = "macos")]
pub(crate) const SPILL_BOOT: &str = finance_boot!(
    r#"    spill=q['spill']
    check(set(spill)=={'path','max_bytes'} and isinstance(spill['path'],str)
          and type(spill['max_bytes']) is int and spill['max_bytes']>0,'data_invalid')
    with duckdb.connect(config={'threads':'1','memory_limit':'256MiB',
            'temp_directory':spill['path'],'max_temp_directory_size':str(spill['max_bytes'])+'B','autoinstall_known_extensions':'false',
            'autoload_known_extensions':'false','allow_community_extensions':'false',
            'allow_unsigned_extensions':'false','python_enable_replacements':'false'}) as db:
"#,
    r#"        db.execute('SET allowed_directories = ?',[[spill['path']+'/']])
"#,
    r#"except (OSError,duckdb.IOException):
    worker.send({'error':'data_disk'})
"#,
);

// The multi-period bridge has its own runtime fingerprint. All requested
// periods share one scan and one global key/null check. Each hit mask uses
// the same signed comparison compiler as the legacy bridge.
#[cfg(target_os = "macos")]
macro_rules! finance_batch_boot {
    ($settings:literal, $directories:literal, $disk_error:literal $(,)?) => {
        concat!(r#"import sys,json,csv
sys.path.extend(sys.argv[1:])
import datetime,decimal,duckdb,data_worker as worker
from data_readers import check,ident,register
from data_query import comparison
def calculate(q):
    plan=q['finance_batch']
    path=q['file']['path']
    with open(path,'rb') as src:
        raw=src.readline(131073)
    check(len(raw)<=131072,'data_schema')
    names=next(csv.reader([raw.decode('utf-8-sig')],strict=True))
    check(names==[f[0] for f in plan['schema']],'data_schema')
"#,
            $settings,
            r#"        db.execute('SET enable_progress_bar=false')
        db.execute('SET allowed_paths = ?',[[path]])
"#,
            $directories,
            r#"        db.execute('SET enable_external_access=false')
        db.execute('SET lock_configuration=true')
        tables=register(db,q['file'],'t0','',8192,lambda *_:None)
        check(len(tables)==1 and tables[0]['id']=='t0' and tables[0]['kind']=='table'
              and tables[0].get('header') is True,'data_schema')
        schema=[[name,kind] for name,kind,*_ in db.execute('DESCRIBE t0').fetchall()]
        check(schema==[['__row','BIGINT']]+plan['schema'],'data_schema')
        types=dict(plan['schema'])
        key,amount,period,unit=(plan[f] for f in ('record_key','amount','period_column','currency_column'))
        check(len({key,amount,period,unit})==4 and types[amount]=='DECIMAL(38,12)' and
              types[unit]=='VARCHAR' and types[period] in ('VARCHAR','DECIMAL(38,12)','DATE')
              and types[key] in ('VARCHAR','DECIMAL(38,12)'),'data_schema')
        for name in types:
            if name.casefold() in ('currency','currency_code','ccy','מטבע','קוד מטבע'):
                check(name==unit,'data_currency')
        periods=plan['periods']
        check(type(periods) is list and 2<=len(periods)<=12 and
              all(isinstance(p,str) for p in periods),'data_filter')
        typed_periods=periods
        if types[period]=='DATE':
            typed_periods=[datetime.date.fromisoformat(p) for p in periods]
        elif types[period]=='DECIMAL(38,12)':
            typed_periods=[decimal.Decimal(p) for p in periods]
        check(len(set(typed_periods))==len(periods),'data_filter')
        args=[]
        currency=comparison(ident(unit),types[unit],'=',plan['currency'],args)
        projections=[]
        aggregates=[]
        for index, raw in enumerate(periods):
            if types[period]=='DATE':
                raw=typed_periods[index]
            scope=comparison(ident(period),types[period],'=',raw,args)
            hit=f'hit_{index}'
            projections.append(f'({scope} AND {currency}) AS {hit}')
            aggregates.extend([
                f'count(*) FILTER (WHERE {hit})',
                f'count(*) FILTER (WHERE {hit} IS NOT TRUE)',
                f'count(CASE WHEN {hit} THEN 1 END)',
                f'count(a) FILTER (WHERE {hit})',
                f'count(*) FILTER (WHERE {hit} AND a IS NULL)',
                f'sum(a) FILTER (WHERE {hit})',
            ])
        sql=f"""SELECT count(*),count(DISTINCT k),
            count(k),count(*) FILTER (WHERE k IS NULL),
            count(p),count(*) FILTER (WHERE p IS NULL),
            count(c),count(*) FILTER (WHERE c IS NULL),
            {', '.join(aggregates)}
            FROM (SELECT {ident(key)} AS k,{ident(period)} AS p,{ident(unit)} AS c,
                         {ident(amount)} AS a,{', '.join(projections)} FROM t0) AS entries"""
        row=db.execute(sql,args).fetchone()
        names=('total','distinct_keys','key_present','key_missing','period_present','period_missing',
               'currency_present','currency_missing')
        period_names=('matched','excluded','filtered_count','present','missing')
        width=len(period_names)+1
        check(len(row)==len(names)+len(periods)*width,'data_numeric')
        results=[]
        for index, period_value in enumerate(periods):
            start=len(names)+index*width
            values=row[start:start+width]
            check(values[-1] is None or isinstance(values[-1],decimal.Decimal),'data_numeric')
            results.append(dict(period=period_value,sum=None if values[-1] is None else format(values[-1],'f'),
                                **{key:str(n) for key,n in zip(period_names,values)}))
        return dict(version=q['version'],periods=results,
                    **{key:str(n) for key,n in zip(names,row)})
try:
    worker.send({'result':calculate(json.load(sys.stdin))})
except (MemoryError,duckdb.OutOfMemoryException):
    worker.send({'error':'data_memory'})
"#,
            $disk_error,
            r#"except Exception as error:
    code={'data_changed':'data_changed','data_schema':'finance_schema',
          'data_currency':'finance_schema'}.get(str(error),'finance_invalid')
    worker.send({'error':code})
"#,
        )
    };
}

#[cfg(target_os = "macos")]
pub(crate) const BATCH_BOOT: &str = finance_batch_boot!(
    r#"    with duckdb.connect(config={'threads':'1','memory_limit':'512MiB',
            'temp_directory':'','autoinstall_known_extensions':'false',
            'autoload_known_extensions':'false','allow_community_extensions':'false',
            'allow_unsigned_extensions':'false','python_enable_replacements':'false'}) as db:
"#,
    "",
    ""
);

#[cfg(target_os = "macos")]
pub(crate) const BATCH_SPILL_BOOT: &str = finance_batch_boot!(
    r#"    spill=q['spill']
    check(set(spill)=={'path','max_bytes'} and isinstance(spill['path'],str)
          and type(spill['max_bytes']) is int and spill['max_bytes']>0,'data_invalid')
    with duckdb.connect(config={'threads':'1','memory_limit':'256MiB',
            'temp_directory':spill['path'],'max_temp_directory_size':str(spill['max_bytes'])+'B','autoinstall_known_extensions':'false',
            'autoload_known_extensions':'false','allow_community_extensions':'false',
            'allow_unsigned_extensions':'false','python_enable_replacements':'false'}) as db:
"#,
    r#"        db.execute('SET allowed_directories = ?',[[spill['path']+'/']])
"#,
    r#"except (OSError,duckdb.IOException):
    worker.send({'error':'data_disk'})
"#,
);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct FinanceReport {
    pub version: String,
    pub period: String,
    pub currency: String,
    pub scale: CurrencyScale,
    pub total: String,
    pub distinct_keys: String,
    pub matched: String,
    pub excluded: String,
    pub present: String,
    pub missing: String,
    /// Exact DECIMAL(38,12) in the declared source units. Never rescale or
    /// convert currency. None means no matches, which differs from a zero sum.
    #[serde(deserialize_with = "Option::deserialize")]
    pub sum: Option<String>,
}

pub(crate) fn count(value: &str) -> Result<u64, RunnerFailure> {
    let n = value.parse::<u64>().map_err(|_| InvalidOutput)?;
    if n.to_string() != value {
        return Err(InvalidOutput);
    }
    Ok(n)
}

// The grid has at most 26 integer digits and 12 fractional digits. This
// bound is stricter than i128 and avoids any binary floating-point round trip.
fn decimal(value: &str, fixed: bool) -> bool {
    let unsigned = value.strip_prefix('-').unwrap_or(value);
    let (whole, fraction) = match unsigned.split_once('.') {
        Some((_, "")) => return false,
        Some(parts) => parts,
        None => (unsigned, ""),
    };
    (1..=26).contains(&whole.len())
        && (whole == "0" || !whole.starts_with('0'))
        && whole.bytes().all(|b| b.is_ascii_digit())
        && fraction.len() <= 12
        && (!fixed || fraction.len() == 12)
        && fraction.bytes().all(|b| b.is_ascii_digit())
        && !(value.starts_with('-') && whole == "0" && fraction.bytes().all(|b| b == b'0'))
}

fn date(value: &str) -> bool {
    let b = value.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' || !value.is_ascii() {
        return false;
    }
    let year = value[..4].parse::<u16>().unwrap_or(0);
    let month = value[5..7].parse::<u8>().unwrap_or(0);
    let day = value[8..].parse::<u8>().unwrap_or(0);
    let last = match month {
        2 if year.is_multiple_of(4) && (!year.is_multiple_of(100) || year.is_multiple_of(400)) => {
            29
        }
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        _ => 0,
    };
    year > 0 && (1..=last).contains(&day) && !value.contains('+')
}

const MONEY: ColumnType = ColumnType::Decimal {
    precision: 38,
    scale: 12,
};

fn csv_type(column: &ColumnType) -> Result<&'static str, RunnerFailure> {
    match column {
        ColumnType::Text => Ok("VARCHAR"),
        ColumnType::Date => Ok("DATE"),
        ColumnType::Timestamp => Ok("TIMESTAMP"),
        &MONEY => Ok("DECIMAL(38,12)"),
        _ => Err(SchemaMismatch),
    }
}

pub(crate) fn validate_input(d: &MetricDefinition, period: &str) -> Result<(), RunnerFailure> {
    d.validate().map_err(|_| InvalidMetric)?;
    if d.source.version.len() != 64
        || !d
            .source
            .version
            .bytes()
            .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
    {
        return Err(InvalidMetric);
    }
    for column in &d.schema {
        csv_type(&column.column_type)?;
        if (column.name == d.amount_column && column.column_type != MONEY)
            || (column.name != d.currency.column
                && matches!(
                    column.name.to_lowercase().as_str(),
                    "currency" | "currency_code" | "ccy" | "מטבע" | "קוד מטבע"
                ))
            || column.name.eq_ignore_ascii_case("__row")
        {
            return Err(SchemaMismatch);
        }
    }
    if period.is_empty()
        || period.len() > 256
        || period.trim() != period
        || period.chars().any(char::is_control)
        || !match &d.period.value_type {
            ColumnType::Text => true,
            ColumnType::Date => date(period),
            &MONEY => decimal(period, false),
            _ => false,
        }
    {
        return Err(InvalidMetric);
    }
    Ok(())
}

pub(crate) fn validate_batch_input(
    d: &MetricDefinition,
    periods: &[String],
) -> Result<(), RunnerFailure> {
    if !(2..=12).contains(&periods.len()) {
        return Err(InvalidMetric);
    }
    let mut distinct = std::collections::BTreeSet::new();
    for period in periods {
        validate_input(d, period)?;
        // DECIMAL equality uses the source grid, so 1 and 1.000 denote
        // the same period. Preserve the caller's spelling in each report.
        let value = if d.period.value_type == MONEY && period.contains('.') {
            period.trim_end_matches('0').trim_end_matches('.')
        } else {
            period
        };
        if !distinct.insert(value) {
            return Err(InvalidMetric);
        }
    }
    Ok(())
}

impl FinanceReport {
    /// Recheck stored reports against the active metric and exact period
    /// before replay, in addition to the gateway's artifact digest.
    pub fn validate(
        &self,
        definition: &MetricDefinition,
        period: &str,
    ) -> Result<(), RunnerFailure> {
        validate_input(definition, period)?;
        let total = count(&self.total)?;
        let matched = count(&self.matched)?;
        if self.version != definition.source.version
            || self.period != period
            || self.currency != definition.currency.code
            || self.scale != definition.currency.scale
            || total == 0
            || count(&self.distinct_keys)? != total
            || matched.checked_add(count(&self.excluded)?) != Some(total)
            || count(&self.present)? != matched
            || count(&self.missing)? != 0
            || !match &self.sum {
                None => matched == 0,
                Some(value) => matched != 0 && decimal(value, true),
            }
        {
            return Err(InvalidMetric);
        }
        Ok(())
    }
}

pub(crate) fn validate_batch_reports(
    definition: &MetricDefinition,
    periods: &[String],
    reports: &[FinanceReport],
) -> Result<(), RunnerFailure> {
    validate_batch_input(definition, periods)?;
    if reports.len() != periods.len() {
        return Err(InvalidOutput);
    }
    let total = count(&reports[0].total)?;
    let distinct_keys = &reports[0].distinct_keys;
    let mut matched = 0u64;
    for (period, report) in periods.iter().zip(reports) {
        report.validate(definition, period)?;
        if report.total != reports[0].total || &report.distinct_keys != distinct_keys {
            return Err(InvalidMetric);
        }
        matched = matched
            .checked_add(count(&report.matched)?)
            .ok_or(InvalidMetric)?;
    }
    if matched > total {
        return Err(InvalidMetric);
    }
    Ok(())
}

#[cfg(any(target_os = "macos", test))]
#[derive(Serialize)]
pub(crate) struct Recipe {
    schema: Vec<(String, &'static str)>,
    record_key: String,
    amount: String,
    period_column: String,
    period: String,
    currency_column: String,
    currency: String,
}
#[cfg(any(target_os = "macos", test))]
impl Recipe {
    pub(crate) fn new(d: &MetricDefinition, period: &str) -> Result<Self, RunnerFailure> {
        validate_input(d, period)?;
        let schema = d
            .schema
            .iter()
            .map(|c| Ok((c.name.clone(), csv_type(&c.column_type)?)))
            .collect::<Result<Vec<_>, RunnerFailure>>()?;
        Ok(Self {
            schema,
            record_key: d.record_key.clone(),
            amount: d.amount_column.clone(),
            period_column: d.period.column.clone(),
            period: period.into(),
            currency_column: d.currency.column.clone(),
            currency: d.currency.code.clone(),
        })
    }
}

#[cfg(any(target_os = "macos", test))]
#[derive(Serialize)]
pub(crate) struct BatchRecipe {
    schema: Vec<(String, &'static str)>,
    record_key: String,
    amount: String,
    period_column: String,
    periods: Vec<String>,
    currency_column: String,
    currency: String,
}

#[cfg(any(target_os = "macos", test))]
impl BatchRecipe {
    fn new(d: &MetricDefinition, periods: &[String]) -> Result<Self, RunnerFailure> {
        validate_batch_input(d, periods)?;
        let Recipe {
            schema,
            record_key,
            amount,
            period_column,
            currency_column,
            currency,
            ..
        } = Recipe::new(d, &periods[0])?;
        Ok(Self {
            schema,
            record_key,
            amount,
            period_column,
            periods: periods.to_vec(),
            currency_column,
            currency,
        })
    }
}

#[cfg(any(target_os = "macos", test))]
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Output {
    version: String,
    total: String,
    distinct_keys: String,
    key_present: String,
    key_missing: String,
    period_present: String,
    period_missing: String,
    currency_present: String,
    currency_missing: String,
    matched: String,
    excluded: String,
    filtered_count: String,
    present: String,
    missing: String,
    #[serde(deserialize_with = "Option::deserialize")]
    sum: Option<String>,
}

#[cfg(any(target_os = "macos", test))]
impl Output {
    pub(crate) fn verify(self, d: &MetricDefinition, period: &str) -> Result<FinanceReport, RunnerFailure> {
        if self.version != d.source.version {
            return Err(InvalidOutput);
        }
        if self.key_present != self.total
            || self.key_missing != "0"
            || self.period_present != self.total
            || self.period_missing != "0"
            || self.currency_present != self.total
            || self.currency_missing != "0"
            || self.filtered_count != self.matched
        {
            return Err(InvalidMetric);
        }
        let report = FinanceReport {
            version: self.version,
            period: period.into(),
            currency: d.currency.code.clone(),
            scale: d.currency.scale,
            total: self.total,
            distinct_keys: self.distinct_keys,
            matched: self.matched,
            excluded: self.excluded,
            present: self.present,
            missing: self.missing,
            sum: self.sum,
        };
        report.validate(d, period)?;
        Ok(report)
    }
}

#[cfg(any(target_os = "macos", test))]
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct BatchPeriodOutput {
    period: String,
    matched: String,
    excluded: String,
    filtered_count: String,
    present: String,
    missing: String,
    #[serde(deserialize_with = "Option::deserialize")]
    sum: Option<String>,
}

#[cfg(any(target_os = "macos", test))]
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct BatchOutput {
    version: String,
    total: String,
    distinct_keys: String,
    key_present: String,
    key_missing: String,
    period_present: String,
    period_missing: String,
    currency_present: String,
    currency_missing: String,
    periods: Vec<BatchPeriodOutput>,
}

#[cfg(any(target_os = "macos", test))]
impl BatchOutput {
    fn verify(
        self,
        definition: &MetricDefinition,
        periods: &[String],
    ) -> Result<Vec<FinanceReport>, RunnerFailure> {
        if self.version != definition.source.version || self.periods.len() != periods.len() {
            return Err(InvalidOutput);
        }
        if self.key_present != self.total
            || self.key_missing != "0"
            || self.period_present != self.total
            || self.period_missing != "0"
            || self.currency_present != self.total
            || self.currency_missing != "0"
        {
            return Err(InvalidMetric);
        }
        let reports = self
            .periods
            .into_iter()
            .map(|row| {
                if row.filtered_count != row.matched {
                    return Err(InvalidMetric);
                }
                Ok(FinanceReport {
                    version: self.version.clone(),
                    period: row.period,
                    currency: definition.currency.code.clone(),
                    scale: definition.currency.scale,
                    total: self.total.clone(),
                    distinct_keys: self.distinct_keys.clone(),
                    matched: row.matched,
                    excluded: row.excluded,
                    present: row.present,
                    missing: row.missing,
                    sum: row.sum,
                })
            })
            .collect::<Result<Vec<_>, RunnerFailure>>()?;
        validate_batch_reports(definition, periods, &reports)?;
        Ok(reports)
    }
}

impl DataRunner {
    pub fn finance_batch_with_spill<E>(
        &self,
        source: &QualitySource,
        definition: &MetricDefinition,
        periods: &[String],
        spill: Option<&SpillAllocation>,
        timeout: Duration,
        heartbeat: impl FnMut() -> Result<(), E>,
    ) -> Result<Vec<FinanceReport>, RunnerError<E>> {
        if source.version != definition.source.version || source.id != definition.source.id {
            return Err(RunnerFailure::SourceChanged.into());
        }
        #[cfg(target_os = "macos")]
        {
            let recipe = BatchRecipe::new(definition, periods)?;
            let output: BatchOutput =
                self.execute_csv_batch(source, recipe, spill, timeout, heartbeat)?;
            Ok(output.verify(definition, periods)?)
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = (periods, spill, timeout, heartbeat);
            Err(RunnerFailure::Unavailable.into())
        }
    }

    pub fn finance<E>(
        &self,
        source: &QualitySource,
        definition: &MetricDefinition,
        period: &str,
        timeout: Duration,
        heartbeat: impl FnMut() -> Result<(), E>,
    ) -> Result<FinanceReport, RunnerError<E>> {
        self.finance_with_spill(source, definition, period, None, timeout, heartbeat)
    }

    pub(crate) fn finance_with_spill<E>(
        &self,
        source: &QualitySource,
        definition: &MetricDefinition,
        period: &str,
        spill: Option<&SpillAllocation>,
        timeout: Duration,
        heartbeat: impl FnMut() -> Result<(), E>,
    ) -> Result<FinanceReport, RunnerError<E>> {
        if source.version != definition.source.version || source.id != definition.source.id {
            return Err(RunnerFailure::SourceChanged.into());
        }
        #[cfg(target_os = "macos")]
        {
            let recipe = Recipe::new(definition, period)?;
            let output: Output =
                self.execute_csv(source, Some(recipe), spill, timeout, heartbeat)?;
            Ok(output.verify(definition, period)?)
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = (period, spill, timeout, heartbeat);
            Err(RunnerFailure::Unavailable.into())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        auth::SourceRef,
        metrics::{Currency, ExpectedColumn, Period, PeriodGrain},
    };
    use serde_json::{json, Value};

    fn definition(version: String) -> MetricDefinition {
        MetricDefinition {
            name: "Realized spend".into(),
            source: SourceRef {
                id: "ledger".into(),
                version,
                acl_revision: 1,
            },
            schema: [
                ("Entry", ColumnType::Text),
                ("Amount", MONEY),
                ("Currency", ColumnType::Text),
                ("Period", ColumnType::Text),
            ]
            .into_iter()
            .map(|(name, column_type)| ExpectedColumn {
                name: name.into(),
                column_type,
            })
            .collect(),
            amount_column: "Amount".into(),
            record_key: "Entry".into(),
            currency: Currency {
                code: "ILS".into(),
                column: "Currency".into(),
                scale: CurrencyScale::Major,
            },
            period: Period {
                column: "Period".into(),
                grain: PeriodGrain::FiscalYear,
                value_type: ColumnType::Text,
            },
        }
    }

    #[test]
    fn typed_plan_keeps_grain_unfiltered_and_binds_exact_period_and_currency() {
        let mut d = definition("b".repeat(64));
        let plan = Recipe::new(&d, "FY2026").unwrap();
        assert_eq!(plan.record_key, "Entry");
        assert_eq!(plan.currency_column, "Currency");
        assert_eq!(plan.period_column, "Period");
        assert_eq!(plan.period, "FY2026");
        assert_eq!(plan.currency, "ILS");
        assert_eq!(plan.schema[1].1, "DECIMAL(38,12)");
        assert_eq!(plan.amount, "Amount");
        assert!(serde_json::to_value(&plan).unwrap().get("sql").is_none());
        d.schema.push(ExpectedColumn {
            name: "ccy".into(),
            column_type: ColumnType::Text,
        });
        assert!(matches!(Recipe::new(&d, "FY2026"), Err(SchemaMismatch)));
        d.schema.pop();
        d.schema[1].column_type = ColumnType::Integer {
            bits: 64,
            unsigned: false,
        };
        assert!(matches!(Recipe::new(&d, "FY2026"), Err(SchemaMismatch)));
        d.schema[1].column_type = MONEY;
        d.schema[3].column_type = MONEY;
        d.period.value_type = MONEY;
        assert!(Recipe::new(&d, "9007199254740993").is_ok());
        for invalid in [
            "",
            "01",
            "+1",
            "1e2",
            "1.0000000000001",
            " 2",
            "-0",
            "2025' OR TRUE",
        ] {
            assert!(Recipe::new(&d, invalid).is_err());
        }
        d.schema[3].column_type = ColumnType::Date;
        d.period.value_type = ColumnType::Date;
        assert!(Recipe::new(&d, "2024-02-29").is_ok());
        for invalid in [
            "2025-02-29",
            "0000-04-01",
            "2019-04-31",
            "2026-07-1",
            "2026-13-01",
        ] {
            assert!(Recipe::new(&d, invalid).is_err());
        }
    }

    #[test]
    fn batch_recipe_requires_distinct_typed_periods_in_requested_order() {
        let mut d = definition("b".repeat(64));
        let text = |values: &[&str]| {
            values
                .iter()
                .map(|value| (*value).into())
                .collect::<Vec<String>>()
        };
        let periods = text(&["FY2026", "FY2024", "FY2025"]);
        let plan = BatchRecipe::new(&d, &periods).unwrap();
        assert_eq!(plan.periods, periods);
        let serialized = serde_json::to_value(&plan).unwrap();
        assert_eq!(serialized["periods"], json!(periods));
        assert!(serialized.get("period").is_none());
        assert!(serialized.get("sql").is_none());
        assert!(BatchRecipe::new(&d, &[]).is_err());
        assert!(BatchRecipe::new(&d, &text(&["FY2025"])).is_err());
        assert!(BatchRecipe::new(&d, &text(&["FY2025", "FY2025"])).is_err());
        assert!(BatchRecipe::new(&d, &text(&["1", "1.0"])).is_ok());
        let max_periods = (1..=12).map(|n| format!("P{n}")).collect::<Vec<_>>();
        assert!(BatchRecipe::new(&d, &max_periods).is_ok());
        let too_many = (1..=13).map(|n| format!("P{n}")).collect::<Vec<_>>();
        assert!(BatchRecipe::new(&d, &too_many).is_err());

        d.schema[3].column_type = MONEY;
        d.period.value_type = MONEY;
        for values in [["1", "1.000000000000"], ["-10.0", "-10.00"], ["0", "0.000"]] {
            assert!(BatchRecipe::new(&d, &text(&values)).is_err());
        }
        assert!(BatchRecipe::new(&d, &text(&["9007199254740992", "9007199254740993"])).is_ok());
        assert!(BatchRecipe::new(&d, &text(&["1.000000000001", "1.000000000002"])).is_ok());

        d.schema[3].column_type = ColumnType::Date;
        d.period.value_type = ColumnType::Date;
        assert!(BatchRecipe::new(&d, &text(&["2024-02-29", "2024-03-01"])).is_ok());
        assert!(BatchRecipe::new(&d, &text(&["2025-02-29", "2024-03-01"])).is_err());
    }

    #[test]
    fn verifies_global_and_filtered_counts_and_refuses_rounded_receipts() {
        let d = definition("a".repeat(64));
        let valid = json!({"version":d.source.version, "total":"3","distinct_keys":"3",
            "key_present":"3","key_missing":"0","period_present":"3","period_missing":"0",
            "currency_present":"3","currency_missing":"0","matched":"1","excluded":"2",
            "filtered_count":"1","present":"1","missing":"0","sum":"9007199254740993.000000000001"});
        let verify = |row: Value| {
            serde_json::from_value::<Output>(row)
                .unwrap()
                .verify(&d, "FY2026")
        };
        let report = verify(valid.clone()).unwrap();
        for (path, bad) in [
            ("/version", "wrong"),
            ("/total", "4"),
            ("/distinct_keys", "2"),
            ("/key_present", "2"),
            ("/key_missing", "1"),
            ("/period_present", "2"),
            ("/period_missing", "1"),
            ("/currency_present", "2"),
            ("/currency_missing", "1"),
            ("/matched", "01"),
            ("/excluded", "18446744073709551615"),
            ("/filtered_count", "0"),
            ("/present", "0"),
            ("/missing", "1"),
            ("/sum", "9007199254740993.0"),
        ] {
            let mut row = valid.clone();
            *row.pointer_mut(path).unwrap() = json!(bad);
            assert!(verify(row).is_err(), "{path}");
        }
        let mut receipt = report.clone();
        receipt.scale = CurrencyScale::Thousands;
        assert!(receipt.validate(&d, "FY2026").is_err());
        assert!(report.validate(&d, "FY2025").is_err());
        for bad in [
            "00.000000000000",
            "-0.000000000000",
            "-1e26",
            "1.1234567890123",
            "1.12345678901",
            "100000000000000000000000000.000000000000",
        ] {
            assert!(!decimal(bad, true), "{bad}");
        }
        assert!(decimal("-99999999999999999999999999.999999999999", true));
        receipt = report;
        receipt.sum = None;
        assert!(receipt.validate(&d, "FY2026").is_err());
        receipt.matched = "0".into();
        receipt.present = "0".into();
        receipt.excluded = receipt.total.clone();
        receipt.validate(&d, "FY2026").unwrap();
        let mut incomplete = serde_json::to_value(&receipt).unwrap();
        incomplete.as_object_mut().unwrap().remove("sum");
        assert!(serde_json::from_value::<FinanceReport>(incomplete).is_err());
        receipt.sum = Some("0.000000000000".into());
        assert!(receipt.validate(&d, "FY2026").is_err());
    }

    #[test]
    fn verifies_all_batch_counts_and_disjoint_periods_before_releasing_reports() {
        let d = definition("b".repeat(64));
        let periods = ["FY2026".into(), "FY2025".into(), "FY2024".into()];
        let valid = json!({
            "version":d.source.version,"total":"3","distinct_keys":"3",
            "key_present":"3","key_missing":"0","period_present":"3","period_missing":"0",
            "currency_present":"3","currency_missing":"0",
            "periods":[
                {"period":"FY2026","matched":"2","excluded":"1","filtered_count":"2",
                 "present":"2","missing":"0","sum":"9007199254740993.000000000001"},
                {"period":"FY2025","matched":"1","excluded":"2","filtered_count":"1",
                 "present":"1","missing":"0","sum":"0.000000000000"},
                {"period":"FY2024","matched":"0","excluded":"3","filtered_count":"0",
                 "present":"0","missing":"0","sum":null}
            ]
        });
        let verify = |row: Value| {
            serde_json::from_value::<BatchOutput>(row)
                .unwrap()
                .verify(&d, &periods)
        };
        let reports = verify(valid.clone()).unwrap();
        assert_eq!(
            reports[0].sum.as_deref(),
            Some("9007199254740993.000000000001")
        );
        assert_eq!(reports[1].sum.as_deref(), Some("0.000000000000"));
        assert_eq!(reports[2].sum, None);
        for (path, bad) in [
            ("/version", "wrong"),
            ("/total", "4"),
            ("/distinct_keys", "2"),
            ("/key_present", "2"),
            ("/key_missing", "1"),
            ("/period_present", "2"),
            ("/period_missing", "1"),
            ("/currency_present", "2"),
            ("/currency_missing", "1"),
            ("/periods/0/period", "FY2025"),
            ("/periods/1/matched", "01"),
            ("/periods/1/excluded", "3"),
            ("/periods/1/filtered_count", "2"),
            ("/periods/1/present", "0"),
            ("/periods/1/missing", "1"),
            ("/periods/0/sum", "9007199254740993.0"),
            ("/periods/2/sum", "0.000000000000"),
        ] {
            let mut row = valid.clone();
            *row.pointer_mut(path).unwrap() = json!(bad);
            assert!(verify(row).is_err(), "{path}");
        }
        let mut reordered = valid.clone();
        reordered["periods"].as_array_mut().unwrap().swap(0, 1);
        assert!(verify(reordered).is_err());
        let mut truncated = valid.clone();
        truncated["periods"].as_array_mut().unwrap().pop();
        assert!(verify(truncated).is_err());
        let mut overlap = valid.clone();
        overlap["periods"][1]["matched"] = json!("2");
        overlap["periods"][1]["excluded"] = json!("1");
        overlap["periods"][1]["filtered_count"] = json!("2");
        overlap["periods"][1]["present"] = json!("2");
        assert!(verify(overlap).is_err());
        let mut inconsistent = reports;
        inconsistent[1].total = "4".into();
        inconsistent[1].distinct_keys = "4".into();
        inconsistent[1].excluded = "3".into();
        assert!(validate_batch_reports(&d, &periods, &inconsistent).is_err());
    }

    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "requires administrator-approved signed SOULDEX DataRuntime"]
    fn actual_signed_worker_finance() {
        use crate::data_runner::QualityFormat;
        use sha2::{Digest, Sha256};
        use std::fmt::Write as _;
        let runtime = std::path::PathBuf::from(
            std::env::var_os("SOULDEX_ENTERPRISE_DATA_RUNTIME").expect("signed runtime required"),
        )
        .canonicalize()
        .unwrap();
        let runner = DataRunner::open(&runtime).unwrap();
        assert_ne!(runner.finance_runtime_sha256(), runner.runtime_sha256());
        let dir = tempfile::tempdir_in("/private/tmp").unwrap();
        let run_with = |body: &str, period: &str, mut metric: MetricDefinition| {
            let version = format!("{:x}", Sha256::digest(body.as_bytes()));
            let path = dir.path().join(&version);
            std::fs::write(&path, body).unwrap();
            let source = QualitySource {
                path,
                id: "ledger".into(),
                version: version.clone(),
                bytes: body.len() as u64,
                format: QualityFormat::Csv,
                identity: None,
            };
            metric.source.version = version;
            runner.finance(&source, &metric, period, Duration::from_secs(30), || {
                Ok::<(), ()>(())
            })
        };
        let run = |body: &str, period: &str| run_with(body, period, definition(String::new()));
        // Independent oracle: generate input from signed integer picounits,
        // select rows by position, and accumulate with checked i128 arithmetic.
        const SCALE: i128 = 1_000_000_000_000;
        let render = |v: i128| {
            format!(
                "{}{}.{:012}",
                if v < 0 { "-" } else { "" },
                v.abs() / SCALE,
                v.abs() % SCALE
            )
        };
        let header = "Entry,Amount,Currency,Period\n";
        let mut body = String::from(header);
        let mut expected = 0i128;
        let mut matched = 0u64;
        for index in 0..100_001 {
            let (amount, currency, year) = match index % 4 {
                0 => (
                    if index == 0 {
                        9_007_199_254_740_993 * SCALE + 1
                    } else {
                        15 * SCALE + 1
                    },
                    "ILS",
                    2026,
                ),
                1 => (-SCALE - 2, "ILS", 2026),
                2 => (50 * SCALE, "USD", 2026),
                _ => (30 * SCALE, "ILS", 2025),
            };
            if index % 4 < 2 {
                expected = expected.checked_add(amount).unwrap();
                matched += 1;
            }
            writeln!(body, "entry-{index},{},{currency},FY{year}", render(amount)).unwrap();
        }
        let report = run(&body, "FY2026").unwrap();
        assert_eq!(report.total, "100001");
        assert_eq!(report.distinct_keys, "100001");
        assert_eq!(report.matched, matched.to_string());
        assert_eq!(report.sum, Some(render(expected)));
        // A duplicate outside both selected dimensions invalidates the entire source.
        for tail in [
            "entry-0,1,USD,FY2025\n",
            "end,,ILS,FY2026\n",
            ",2,USD,FY2025\n",
        ] {
            let input = format!("{body}{tail}");
            assert!(matches!(
                run(&input, "FY2026"),
                Err(RunnerError::Failure(InvalidMetric))
            ));
        }
        let zero = format!("{header}a,1.20,ILS,FY2026\nb,-1.20,ILS,FY2026\nc,2,USD,FY2026\n");
        assert_eq!(
            run(&zero, "FY2026").unwrap().sum.as_deref(),
            Some("0.000000000000")
        );
        assert_eq!(run(&zero, "FY2025").unwrap().sum, None);
        // These period values must remain distinct beyond binary64 precision.
        let mut numeric = definition(String::new());
        numeric.period.value_type = MONEY;
        numeric.schema[3].column_type = MONEY;
        let periods=format!("{header}a,10,ILS,9007199254740992\nb,1.01,ILS,9007199254740993\nc,7,USD,9007199254740993\n");
        let exact = run_with(&periods, "9007199254740993", numeric).unwrap();
        assert_eq!(exact.matched, "1");
        assert_eq!(exact.sum.as_deref(), Some("1.010000000000"));
        // SQL punctuation in a label/period is data. Only the approved
        // literal may match, and the decoded header must match exactly.
        let mut quoted = definition(String::new());
        quoted.amount_column = "gross \"net\"".into();
        quoted.schema[1].name = quoted.amount_column.clone();
        let text =
            "Entry,\"gross \"\"net\"\"\",Currency,Period\na,1,ILS,FY' OR TRUE\nb,2,ILS,other\n";
        let exact = run_with(text, "FY' OR TRUE", quoted).unwrap();
        assert_eq!(exact.matched, "1");
        assert_eq!(exact.sum.as_deref(), Some("1.000000000000"));
        for tail in ["d,1,,FY2025\n", "d,2,USD,\n"] {
            assert!(matches!(
                run(&format!("{zero}{tail}"), "FY2026"),
                Err(RunnerError::Failure(InvalidMetric))
            ));
        }
        let bad_order = zero.replace("Currency,Period", "Period,Currency");
        assert!(matches!(
            run(&bad_order, "FY2026"),
            Err(RunnerError::Failure(SchemaMismatch))
        ));
        let overflow=format!("{header}a,99999999999999999999999999.999999999999,ILS,FY2026\nb,0.000000000001,ILS,FY2026\n");
        assert!(matches!(
            run(&overflow, "FY2026"),
            Err(RunnerError::Failure(InvalidMetric))
        ));
    }
}
