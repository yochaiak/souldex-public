//! Exact, bounded key and grouped-key reconciliation over approved CSVs.
use crate::{
    data_runner::{DataRunner, QualitySource, RunnerError, RunnerFailure},
    finance_runner::{count, validate_input, FinanceReport},
    metrics::{ColumnType, MetricDefinition},
    spill::SpillAllocation,
};
use serde::{Deserialize, Serialize};
use std::time::Duration;

use RunnerFailure::{InvalidMetric, InvalidOutput};

#[cfg(target_os = "macos")]
macro_rules! record_boot {
    ($settings:literal, $directories:literal, $disk_error:literal $(,)?) => {
        concat!(r#"import sys,json,csv,datetime,decimal
sys.path.extend(sys.argv[1:])
import duckdb,data_worker as worker
from data_readers import check,ident,register
from data_query import comparison
def side(db,file,plan,table,group_key=None):
    path=file['path']
    with open(path,'rb') as src:
        raw=src.readline(131073)
    check(len(raw)<=131072,'data_schema')
    names=next(csv.reader([raw.decode('utf-8-sig')],strict=True))
    check(names==[field[0] for field in plan['schema']],'data_schema')
    tables=register(db,file,table,'',8192,lambda *_:None)
    check(len(tables)==1 and tables[0]['id']==table and tables[0]['kind']=='table'
          and tables[0].get('header') is True,'data_schema')
    schema=[[name,kind] for name,kind,*_ in db.execute('DESCRIBE '+table).fetchall()]
    check(schema==[['__row','BIGINT']]+plan['schema'],'data_schema')
    types=dict(plan['schema'])
    key,amount,period,unit=(plan[name] for name in ('record_key','amount','period_column','currency_column'))
    check(len({key,amount,period,unit})==4 and types[amount]=='DECIMAL(38,12)' and
          types[unit]=='VARCHAR' and types[period] in ('VARCHAR','DECIMAL(38,12)','DATE') and
          types[key] in ('VARCHAR','DECIMAL(38,12)'),'data_schema')
    for name in types:
        if name.casefold() in ('currency','currency_code','ccy','מטבע','קוד מטבע'):
            check(name==unit,'data_currency')
    args=[]
    value=plan['period']
    if types[period]=='DATE':
        value=datetime.date.fromisoformat(value)
    filters=[comparison(ident(period),types[period],'=',value,args),
             comparison(ident(unit),types[unit],'=',plan['currency'],args)]
    hit=' AND '.join(filters)
    # Check the asserted grain over the complete source, including rows
    # outside the requested period and currency. No row samples are returned.
    sql=f"""SELECT count(*),count(DISTINCT k),count(k),count(*) FILTER (WHERE k IS NULL),
        count(p),count(*) FILTER (WHERE p IS NULL),count(c),count(*) FILTER (WHERE c IS NULL),
        count(*) FILTER (WHERE hit),count(*) FILTER (WHERE hit IS NOT TRUE),
        count(CASE WHEN hit THEN 1 END),count(a) FILTER (WHERE hit),
        count(*) FILTER (WHERE hit AND a IS NULL),sum(a) FILTER (WHERE hit)
        FROM (SELECT {ident(key)} AS k,{ident(period)} AS p,{ident(unit)} AS c,
          {ident(amount)} AS a,({hit}) AS hit FROM {table}) AS entries"""
    row=db.execute(sql,args).fetchone()
    check(row[0]>0 and row[0]==row[1]==row[2]==row[4]==row[6] and row[3]==row[5]==row[7]==0
          and row[8]==row[10]==row[11] and row[12]==0,'data_grain')
    names=('total','distinct_keys','key_present','key_missing','period_present','period_missing',
           'currency_present','currency_missing','matched','excluded','filtered_count','present','missing')
    result=dict(version=file['version'],sum=amount_string(row[-1]),**{name:str(n) for name,n in zip(names,row)})
    # Materialize only the exact selected keys/amounts within DuckDB's
    # admitted memory/spill limits. The second pass is checked against the
    # independently verified full-source coverage and selected sum.
    selected=table+'_selected'
    if group_key is None:
        db.execute(f'CREATE TEMP TABLE {selected} AS SELECT {ident(key)} AS record_key,{ident(amount)} AS amount FROM {table} WHERE {hit}',args)
        return result,None
    check(group_key in types and group_key not in (key,amount,period,unit)
          and types[group_key] in ('VARCHAR','DECIMAL(38,12)'),'data_schema')
    field=ident(group_key)
    invalid=f'{field} IS NULL'
    if types[group_key]=='VARCHAR':
        invalid+=f" OR trim({field})=''"
    check(db.execute(f'SELECT count(*) FROM {table} WHERE {invalid}').fetchone()[0]==0,'data_grain')
    raw=table+'_ungrouped'
    db.execute(f'CREATE TEMP TABLE {raw} AS SELECT {field} AS parent_key,{ident(amount)} AS amount FROM {table} WHERE {hit}',args)
    distinct=db.execute(f'SELECT count(DISTINCT parent_key) FROM {raw}').fetchone()[0]
    db.execute(f'CREATE TEMP TABLE {selected} AS SELECT parent_key AS record_key,sum(amount) AS amount,count(*) AS child_rows FROM {raw} GROUP BY parent_key')
    return result,dict(comparison_group_key=group_key,distinct_selected_groups=str(distinct))
def amount_string(value):
    check(value is None or isinstance(value,decimal.Decimal),'data_numeric')
    return None if value is None else format(value,'f')
def calculate(q):
    left,right=q['file'],q['comparison_file']
    plan=q['record_reconciliation']
"#,
        $settings,
        r#"        db.execute('SET enable_progress_bar=false')
        db.execute('SET allowed_paths = ?',[[left['path'],right['path']]])
"#,
        $directories,
        r#"        db.execute('SET enable_external_access=false')
        db.execute('SET lock_configuration=true')
        baseline,_=side(db,left,plan['baseline'],'reconcile_left')
        comparison_result,grouping=side(db,right,plan['comparison'],'reconcile_right',plan.get('comparison_group_key'))
        # Both join inputs have one exact row per key, including aggregated
        # comparison groups when explicitly requested. No multiplication.
        row=db.execute('''SELECT count(*),count(l.record_key),count(r.record_key),
             count(*) FILTER (WHERE l.record_key IS NOT NULL AND r.record_key IS NOT NULL),
             count(*) FILTER (WHERE l.record_key IS NOT NULL AND r.record_key IS NOT NULL AND l.amount=r.amount),
             count(*) FILTER (WHERE l.record_key IS NOT NULL AND r.record_key IS NOT NULL AND l.amount<>r.amount),
             count(*) FILTER (WHERE r.record_key IS NULL),count(*) FILTER (WHERE l.record_key IS NULL),
             sum(l.amount),sum(r.amount)
             FROM reconcile_left_selected l FULL OUTER JOIN reconcile_right_selected r ON l.record_key=r.record_key''').fetchone()
        keys=db.execute('''SELECT count(*) FROM (SELECT record_key FROM reconcile_left_selected
                    INTERSECT SELECT record_key FROM reconcile_right_selected) AS intersection''').fetchone()[0]
        equal=db.execute('''SELECT count(*) FROM (SELECT record_key,amount FROM reconcile_left_selected
                    INTERSECT SELECT record_key,amount FROM reconcile_right_selected) AS equal_pairs''').fetchone()[0]
        names=('union_keys','joined_baseline_keys','joined_comparison_keys','matched_keys','equal_amount_keys',
                   'mismatched_amount_keys','baseline_only_keys','comparison_only_keys')
        result=dict(baseline=baseline,comparison=comparison_result,joined_baseline_sum=amount_string(row[-2]),
            joined_comparison_sum=amount_string(row[-1]),intersection_keys=str(keys),intersection_equal_amount_keys=str(equal),
            **{name:str(n) for name,n in zip(names,row[:8])})
        if grouping is not None:
            parent=ident(plan['baseline']['record_key'])
            if dict(plan['baseline']['schema'])[plan['baseline']['record_key']]=='VARCHAR':
                check(db.execute(f"SELECT count(*) FROM reconcile_left WHERE trim({parent})='' OR {parent} IS NULL").fetchone()[0]==0,'data_grain')
            coverage=db.execute('''SELECT coalesce(sum(r.child_rows),0),
                coalesce(sum(r.child_rows) FILTER (WHERE l.record_key IS NOT NULL),0),
                coalesce(sum(r.child_rows) FILTER (WHERE l.record_key IS NULL),0)
                FROM reconcile_left_selected l FULL OUTER JOIN reconcile_right_selected r ON l.record_key=r.record_key''').fetchone()
            independently_matched=db.execute('''SELECT count(*) FROM reconcile_right_ungrouped c
                WHERE EXISTS(SELECT 1 FROM reconcile_left_selected p WHERE p.record_key=c.parent_key)''').fetchone()[0]
            grouping.update(joined_child_rows=str(coverage[0]),matched_child_rows=str(coverage[1]),
                unmatched_child_rows=str(coverage[2]),independent_matched_child_rows=str(independently_matched))
            result['grouping']=grouping
        return result
try:
    worker.send({'result':calculate(json.load(sys.stdin))})
except (MemoryError,duckdb.OutOfMemoryException):
    worker.send({'error':'data_memory'})
"#,
        $disk_error,
        r#"except Exception as error:
    code={'data_changed':'data_changed','data_schema':'finance_schema','data_currency':'finance_schema'}.get(str(error),'finance_invalid')
    worker.send({'error':code})
"#)
    };
}

#[cfg(target_os = "macos")]
pub(crate) const BOOT: &str = record_boot!(
    r#"    with duckdb.connect(config={'threads':'1','memory_limit':'512MiB',
            'temp_directory':'','autoinstall_known_extensions':'false',
            'autoload_known_extensions':'false','allow_community_extensions':'false',
            'allow_unsigned_extensions':'false','python_enable_replacements':'false'}) as db:
"#,
    "",
    ""
);

#[cfg(target_os = "macos")]
pub(crate) const SPILL_BOOT: &str = record_boot!(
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
"#
);

pub(crate) fn validate_pair(
    baseline: &MetricDefinition,
    comparison: &MetricDefinition,
    period: &str,
    comparison_group_key: Option<&str>,
) -> Result<(), RunnerFailure> {
    validate_input(baseline, period)?;
    validate_input(comparison, period)?;
    fn key_type<'a>(d: &'a MetricDefinition, key: &str) -> Option<&'a ColumnType> {
        d.schema
            .iter()
            .find(|c| c.name == key)
            .map(|c| &c.column_type)
    }
    let right_key = comparison_group_key.unwrap_or(&comparison.record_key);
    let supported_key_type = |kind: Option<&ColumnType>| {
        matches!(kind, Some(ColumnType::Text | ColumnType::Decimal { precision: 38, scale: 12 }))
    };
    if comparison_group_key.is_some()
        && [
            &comparison.record_key,
            &comparison.amount_column,
            &comparison.period.column,
            &comparison.currency.column,
        ]
        .iter()
        .any(|column| column.as_str() == right_key)
    {
        return Err(InvalidMetric);
    }
    if baseline.source.id == comparison.source.id
        || baseline.currency.code != comparison.currency.code
        || baseline.currency.scale != comparison.currency.scale
        || baseline.period.grain != comparison.period.grain
        || baseline.period.value_type != comparison.period.value_type
        || key_type(baseline, &baseline.record_key) != key_type(comparison, right_key)
        || !supported_key_type(key_type(comparison, &comparison.record_key))
        || !supported_key_type(key_type(baseline, &baseline.record_key))
    {
        return Err(InvalidMetric);
    }
    Ok(())
}

#[cfg(target_os = "macos")]
#[derive(Serialize)]
pub(crate) struct Recipe {
    baseline: crate::finance_runner::Recipe,
    comparison: crate::finance_runner::Recipe,
    #[serde(skip_serializing_if = "Option::is_none")]
    comparison_group_key: Option<String>,
}

/// Independent comparison row and group counts, with the explicitly
/// selected column identity. No raw keys, row samples or values are emitted.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct GroupedCoverage {
    pub comparison_group_key: String,
    pub distinct_selected_groups: String,
    pub joined_child_rows: String,
    pub matched_child_rows: String,
    pub unmatched_child_rows: String,
    pub independent_matched_child_rows: String,
}

/// Complete counts, source coverage, and independent set-intersection and
/// joined-sum observations. All numeric values use canonical decimal strings.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RecordReport {
    pub baseline: FinanceReport,
    pub comparison: FinanceReport,
    pub union_keys: String,
    pub matched_keys: String,
    pub equal_amount_keys: String,
    pub mismatched_amount_keys: String,
    pub baseline_only_keys: String,
    pub comparison_only_keys: String,
    pub joined_baseline_keys: String,
    pub joined_comparison_keys: String,
    pub intersection_keys: String,
    pub intersection_equal_amount_keys: String,
    #[serde(deserialize_with = "Option::deserialize")]
    pub joined_baseline_sum: Option<String>,
    #[serde(deserialize_with = "Option::deserialize")]
    pub joined_comparison_sum: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub grouping: Option<GroupedCoverage>,
}

impl RecordReport {
    pub fn validate(
        &self,
        baseline: &MetricDefinition,
        comparison: &MetricDefinition,
        period: &str,
        comparison_group_key: Option<&str>,
    ) -> Result<(), RunnerFailure> {
        validate_pair(baseline, comparison, period, comparison_group_key)?;
        self.baseline.validate(baseline, period)?;
        self.comparison.validate(comparison, period)?;
        let union = count(&self.union_keys)?;
        let matched = count(&self.matched_keys)?;
        let equal = count(&self.equal_amount_keys)?;
        let unequal = count(&self.mismatched_amount_keys)?;
        let left = count(&self.baseline_only_keys)?;
        let right = count(&self.comparison_only_keys)?;
        let comparison_keys = match (comparison_group_key, &self.grouping) {
            (None, None) => count(&self.comparison.matched)?,
            (Some(key), Some(grouping)) if key == grouping.comparison_group_key => {
                let rows = count(&self.comparison.matched)?;
                let groups = count(&grouping.distinct_selected_groups)?;
                let matched_rows = count(&grouping.matched_child_rows)?;
                let unmatched_rows = count(&grouping.unmatched_child_rows)?;
                if count(&grouping.joined_child_rows)? != rows
                    || matched_rows.checked_add(unmatched_rows) != Some(rows)
                    || count(&grouping.independent_matched_child_rows)? != matched_rows
                    || groups > rows || matched > matched_rows || right > unmatched_rows
                    || (groups == 0) != (rows == 0)
                    || (matched == 0) != (matched_rows == 0)
                    || (right == 0) != (unmatched_rows == 0)
                {
                    return Err(InvalidOutput);
                }
                groups
            }
            _ => return Err(InvalidOutput),
        };
        if equal.checked_add(unequal) != Some(matched)
            || matched.checked_add(left) != Some(count(&self.baseline.matched)?)
            || matched.checked_add(right) != Some(comparison_keys)
            || matched.checked_add(left).and_then(|n| n.checked_add(right)) != Some(union)
            || self.joined_baseline_keys != self.baseline.matched
            || count(&self.joined_comparison_keys)? != comparison_keys
            || self.intersection_keys != self.matched_keys
            || self.intersection_equal_amount_keys != self.equal_amount_keys
            || self.joined_baseline_sum != self.baseline.sum
            || self.joined_comparison_sum != self.comparison.sum
        {
            return Err(InvalidOutput);
        }
        Ok(())
    }
}

#[cfg(target_os = "macos")]
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WorkerOutput {
    baseline: crate::finance_runner::Output,
    comparison: crate::finance_runner::Output,
    union_keys: String,
    matched_keys: String,
    equal_amount_keys: String,
    mismatched_amount_keys: String,
    baseline_only_keys: String,
    comparison_only_keys: String,
    joined_baseline_keys: String,
    joined_comparison_keys: String,
    intersection_keys: String,
    intersection_equal_amount_keys: String,
    #[serde(deserialize_with = "Option::deserialize")]
    joined_baseline_sum: Option<String>,
    #[serde(deserialize_with = "Option::deserialize")]
    joined_comparison_sum: Option<String>,
    #[serde(default)]
    grouping: Option<GroupedCoverage>,
}

impl DataRunner {
    pub(crate) fn reconcile_records<E>(
        &self,
        sources: [&QualitySource; 2],
        definitions: [&MetricDefinition; 2],
        period: &str,
        comparison_group_key: Option<&str>,
        spill: Option<&SpillAllocation>,
        timeout: Duration,
        heartbeat: impl FnMut() -> Result<(), E>,
    ) -> Result<RecordReport, RunnerError<E>> {
        let [baseline, comparison] = definitions;
        validate_pair(baseline, comparison, period, comparison_group_key)?;
        if sources.iter().zip(definitions).any(|(source, definition)| {
            source.id != definition.source.id || source.version != definition.source.version
        }) {
            return Err(RunnerFailure::SourceChanged.into());
        }
        #[cfg(target_os = "macos")]
        {
            let recipe = Recipe {
                baseline: crate::finance_runner::Recipe::new(baseline, period)?,
                comparison: crate::finance_runner::Recipe::new(comparison, period)?,
                comparison_group_key: comparison_group_key.map(str::to_owned),
            };
            let raw: WorkerOutput =
                self.execute_record(sources, recipe, spill, timeout, heartbeat)?;
            let result = RecordReport {
                baseline: raw.baseline.verify(baseline, period)?,
                comparison: raw.comparison.verify(comparison, period)?,
                union_keys: raw.union_keys,
                matched_keys: raw.matched_keys,
                equal_amount_keys: raw.equal_amount_keys,
                mismatched_amount_keys: raw.mismatched_amount_keys,
                baseline_only_keys: raw.baseline_only_keys,
                comparison_only_keys: raw.comparison_only_keys,
                joined_baseline_keys: raw.joined_baseline_keys,
                joined_comparison_keys: raw.joined_comparison_keys,
                intersection_keys: raw.intersection_keys,
                intersection_equal_amount_keys: raw.intersection_equal_amount_keys,
                joined_baseline_sum: raw.joined_baseline_sum,
                joined_comparison_sum: raw.joined_comparison_sum,
                grouping: raw.grouping,
            };
            result.validate(baseline, comparison, period, comparison_group_key)?;
            Ok(result)
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = (spill, timeout, heartbeat);
            Err(RunnerFailure::Unavailable.into())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        auth::SourceRef,
        metrics::{Currency, CurrencyScale, ExpectedColumn, Period, PeriodGrain},
    };

    fn definition(id: &str, version: char) -> MetricDefinition {
        MetricDefinition {
            name: id.into(),
            source: SourceRef {
                id: id.into(),
                version: version.to_string().repeat(64),
                acl_revision: 1,
            },
            schema: [
                ("Entry", ColumnType::Text),
                (
                    "Amount",
                    ColumnType::Decimal {
                        precision: 38,
                        scale: 12,
                    },
                ),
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
            currency: Currency {
                code: "ILS".into(),
                scale: CurrencyScale::Major,
                column: "Currency".into(),
            },
            period: Period {
                column: "Period".into(),
                grain: PeriodGrain::FiscalYear,
                value_type: ColumnType::Text,
            },
            record_key: "Entry".into(),
        }
    }

    fn coverage(d: &MetricDefinition, sum: &str) -> FinanceReport {
        FinanceReport {
            version: d.source.version.clone(),
            period: "2025".into(),
            currency: "ILS".into(),
            scale: CurrencyScale::Major,
            total: "3".into(),
            distinct_keys: "3".into(),
            matched: "2".into(),
            excluded: "1".into(),
            present: "2".into(),
            missing: "0".into(),
            sum: Some(sum.into()),
        }
    }

    #[test]
    fn report_requires_exact_partition_and_independent_counts_and_amounts() {
        let baseline = definition("baseline", 'a');
        let comparison = definition("comparison", 'b');
        let report = RecordReport {
            baseline: coverage(&baseline, "1.000000000000"),
            comparison: coverage(&comparison, "2.000000000000"),
            union_keys: "3".into(),
            matched_keys: "1".into(),
            equal_amount_keys: "0".into(),
            mismatched_amount_keys: "1".into(),
            baseline_only_keys: "1".into(),
            comparison_only_keys: "1".into(),
            joined_baseline_keys: "2".into(),
            joined_comparison_keys: "2".into(),
            intersection_keys: "1".into(),
            intersection_equal_amount_keys: "0".into(),
            joined_baseline_sum: Some("1.000000000000".into()),
            joined_comparison_sum: Some("2.000000000000".into()),
            grouping: None,
        };
        assert_eq!(report.validate(&baseline, &comparison, "2025", None), Ok(()));
        let mut changed = report.clone();
        changed.union_keys = "4".into();
        assert_eq!(
            changed.validate(&baseline, &comparison, "2025", None),
            Err(InvalidOutput)
        );
        let mut changed = report.clone();
        changed.intersection_equal_amount_keys = "1".into();
        assert_eq!(
            changed.validate(&baseline, &comparison, "2025", None),
            Err(InvalidOutput)
        );
        let mut changed = report.clone();
        changed.joined_comparison_sum = Some("2.000000000001".into());
        assert_eq!(
            changed.validate(&baseline, &comparison, "2025", None),
            Err(InvalidOutput)
        );
        let mut incompatible = comparison;
        incompatible.schema[0].column_type = ColumnType::Decimal {
            precision: 38,
            scale: 12,
        };
        assert_eq!(
            report.validate(&baseline, &incompatible, "2025", None),
            Err(InvalidMetric)
        );
    }

    #[test]
    fn grouped_report_checks_parent_partition_and_child_row_coverage_separately() {
        let baseline = definition("baseline", 'a');
        let mut comparison = definition("comparison", 'b');
        comparison.schema.push(ExpectedColumn { name: "Parent".into(), column_type: ColumnType::Text });
        let report = RecordReport {
            baseline: coverage(&baseline, "2.000000000000"),
            comparison: coverage(&comparison, "1.000000000000"),
            union_keys: "2".into(),
            matched_keys: "1".into(),
            equal_amount_keys: "0".into(),
            mismatched_amount_keys: "1".into(),
            baseline_only_keys: "1".into(),
            comparison_only_keys: "0".into(),
            joined_baseline_keys: "2".into(),
            joined_comparison_keys: "1".into(),
            intersection_keys: "1".into(),
            intersection_equal_amount_keys: "0".into(),
            joined_baseline_sum: Some("2.000000000000".into()),
            joined_comparison_sum: Some("1.000000000000".into()),
            grouping: Some(GroupedCoverage {
                comparison_group_key: "Parent".into(),
                distinct_selected_groups: "1".into(),
                joined_child_rows: "2".into(),
                matched_child_rows: "2".into(),
                unmatched_child_rows: "0".into(),
                independent_matched_child_rows: "2".into(),
            }),
        };
        assert_eq!(report.validate(&baseline, &comparison, "2025", Some("Parent")), Ok(()));
        assert_eq!(report.validate(&baseline, &comparison, "2025", None), Err(InvalidOutput));
        assert_eq!(report.validate(&baseline, &comparison, "2025", Some("Amount")), Err(InvalidMetric));
        let mut corrupted = report.clone();
        corrupted.grouping.as_mut().unwrap().matched_child_rows = "1".into();
        assert_eq!(corrupted.validate(&baseline, &comparison, "2025", Some("Parent")), Err(InvalidOutput));
        let mut corrupted = report.clone();
        corrupted.grouping.as_mut().unwrap().distinct_selected_groups = "2".into();
        assert_eq!(corrupted.validate(&baseline, &comparison, "2025", Some("Parent")), Err(InvalidOutput));
        let mut corrupted = report.clone();
        corrupted.grouping.as_mut().unwrap().independent_matched_child_rows = "1".into();
        assert_eq!(corrupted.validate(&baseline, &comparison, "2025", Some("Parent")), Err(InvalidOutput));
    }
}
