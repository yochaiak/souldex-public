//! A local operator preflight for the managed runtime with a fixed synthetic
//! fixture. It opens no service, accepts no source data and writes no policy
//! state. Service startup and the workers retain their original checks.
use std::path::Path;

use serde::Serialize;

/// These fixed labels identify the compatibility check that failed without
/// disclosing filesystem paths, policy data or arbitrary worker messages.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RuntimeProbeStage {
    Platform,
    ResolveRuntime,
    HostResources,
    AppLayout,
    RuntimeRequirements,
    HostPython,
    RuntimePins,
    StandaloneManifest,
    AppSignature,
    RuntimeIntegrity,
    SmokeFixture,
    CsvQuality,
    CsvFinance,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum RuntimeProbeReport {
    Ready {
        quality_runtime_sha256: String,
        finance_runtime_sha256: String,
        /// Optional PDF resources are pinned. PDF execution is not exercised
        /// by this CSV compatibility check.
        pdf_assets_pinned: bool,
    },
    Unavailable {
        stage: RuntimeProbeStage,
        reason: &'static str,
    },
}

impl RuntimeProbeReport {
    pub fn is_ready(&self) -> bool {
        matches!(self, Self::Ready { .. })
    }
}

/// Verify the administrator-selected signed runtime and exercise the actual
/// supervised worker on independently specified exact counts and a decimal
/// sum. The result is a local, point-in-time smoke check, not a grant to read
/// any organizational source or a claim of full production qualification.
#[cfg(not(target_os = "macos"))]
pub fn probe_managed_runtime(_: &Path) -> RuntimeProbeReport {
    RuntimeProbeReport::Unavailable {
        stage: RuntimeProbeStage::Platform,
        reason: "managed_runtime_unsupported",
    }
}

#[cfg(not(target_os = "macos"))]
pub fn probe_standalone_runtime(root: &Path, _: &str) -> RuntimeProbeReport {
    probe_managed_runtime(root)
}

#[cfg(target_os = "macos")]
pub fn probe_managed_runtime(root: &Path) -> RuntimeProbeReport {
    probe_runtime(root, None)
}

#[cfg(target_os = "macos")]
pub fn probe_standalone_runtime(root: &Path, expected_manifest_sha256: &str) -> RuntimeProbeReport {
    probe_runtime(root, Some(expected_manifest_sha256))
}

#[cfg(target_os = "macos")]
fn probe_runtime(root: &Path, standalone: Option<&str>) -> RuntimeProbeReport {
    use crate::{
        auth::SourceRef,
        data_runner::{
            DataRunner, QualityField, QualityFormat, QualityReport, QualitySource, RunnerError,
            RunnerFailure,
        },
        finance_runner::FinanceReport,
        metrics::{
            ColumnType, Currency, CurrencyScale, ExpectedColumn, MetricDefinition, Period,
            PeriodGrain,
        },
    };
    use sha2::{Digest, Sha256};
    use std::{convert::Infallible, fs, time::Duration};

    fn unavailable(stage: RuntimeProbeStage, failure: RunnerFailure) -> RuntimeProbeReport {
        use RunnerFailure::*;
        RuntimeProbeReport::Unavailable {
            stage,
            reason: match failure {
                InvalidSource => "invalid_source",
                SchemaMismatch => "schema_mismatch",
                InvalidMetric => "invalid_metric",
                SourceChanged => "source_changed",
                RuntimeChanged => "runtime_changed",
                Unavailable => "unavailable",
                Timeout => "timeout",
                Memory => "memory_pressure_or_limit",
                Disk => "disk_reserve_or_limit",
                InvalidOutput => "invalid_output",
                Worker(_) => "worker_failed",
            },
        }
    }
    fn worker_failed(
        stage: RuntimeProbeStage,
        error: RunnerError<Infallible>,
    ) -> RuntimeProbeReport {
        match error {
            RunnerError::Failure(error) => unavailable(stage, error),
            RunnerError::Interrupted(impossible) => match impossible {},
        }
    }
    let mut stage = RuntimeProbeStage::HostResources;
    let result = if let Some(expected) = standalone {
        DataRunner::open_standalone_with_stage(root, expected, &mut stage)
    } else {
        match root.canonicalize() {
            Ok(root) => DataRunner::open_with_stage(&root, &mut stage),
            Err(_) => {
                return unavailable(
                    RuntimeProbeStage::ResolveRuntime,
                    RunnerFailure::Unavailable,
                )
            }
        }
    };
    let runner = match result {
        Ok(runner) => runner,
        Err(failure) => return unavailable(stage, failure),
    };
    // Four simple rows test the exact sum beyond 2^53, one excluded currency,
    // a second period and a known missing note. Nothing comes from the operator's
    // files: the input is generated here in a private fixture directory.
    let body = concat!(
        "Entry,Amount,Currency,Period,Note\n",
        "first,9007199254740993.123456789012,ILS,FY2026,ok\n",
        "second,-7.123456789013,ILS,FY2026,\n",
        "third,1000,USD,FY2026,ok\n",
        "fourth,50,ILS,FY2025,ok\n",
    );
    let stage = RuntimeProbeStage::SmokeFixture;
    let directory = match tempfile::Builder::new()
        .prefix("souldex-runtime-check-")
        .tempdir_in("/private/tmp")
    {
        Ok(directory) => directory,
        Err(_) => return unavailable(stage, RunnerFailure::Unavailable),
    };
    let version = format!("{:x}", Sha256::digest(body.as_bytes()));
    let path = directory.path().join(&version);
    if fs::write(&path, body).is_err() {
        return unavailable(stage, RunnerFailure::Unavailable);
    }
    let source = QualitySource {
        path,
        id: "synthetic-probe".into(),
        version: version.clone(),
        bytes: body.len() as u64,
        format: QualityFormat::Csv,
        identity: None,
    };
    let expected = QualityReport {
        version: version.clone(),
        rows: "4".into(),
        header: true,
        fields: ["Entry", "Amount", "Currency", "Period", "Note"]
            .into_iter()
            .map(|name| QualityField {
                name: name.into(),
                present: if name == "Note" { "3" } else { "4" }.into(),
                missing: if name == "Note" { "1" } else { "0" }.into(),
            })
            .collect(),
    };
    let timeout = Duration::from_secs(30);
    match runner.quality(&source, timeout, || Ok::<(), Infallible>(())) {
        Ok(report) if report == expected => {}
        Ok(_) => return unavailable(RuntimeProbeStage::CsvQuality, RunnerFailure::InvalidOutput),
        Err(error) => return worker_failed(RuntimeProbeStage::CsvQuality, error),
    }
    let definition = MetricDefinition {
        name: "Synthetic runtime check".into(),
        source: SourceRef {
            id: source.id.clone(),
            version: version.clone(),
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
            ("Note", ColumnType::Text),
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
    };
    let expected = FinanceReport {
        version,
        period: "FY2026".into(),
        currency: "ILS".into(),
        scale: CurrencyScale::Major,
        total: "4".into(),
        distinct_keys: "4".into(),
        matched: "2".into(),
        excluded: "2".into(),
        present: "2".into(),
        missing: "0".into(),
        sum: Some("9007199254740985.999999999999".into()),
    };
    match runner.finance(&source, &definition, "FY2026", timeout, || {
        Ok::<(), Infallible>(())
    }) {
        Ok(report) if report == expected => {}
        Ok(_) => return unavailable(RuntimeProbeStage::CsvFinance, RunnerFailure::InvalidOutput),
        Err(error) => return worker_failed(RuntimeProbeStage::CsvFinance, error),
    }
    RuntimeProbeReport::Ready {
        quality_runtime_sha256: runner.runtime_sha256().into(),
        finance_runtime_sha256: runner.finance_runtime_sha256().into(),
        pdf_assets_pinned: runner.pdf_runtime_sha256().is_some(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_runtime_returns_only_bounded_diagnostics() {
        let temporary = tempfile::tempdir().unwrap();
        let path = temporary.path().join("private-marker");
        let report = probe_managed_runtime(&path);
        assert!(!report.is_ready());
        let data = serde_json::to_value(&report).unwrap();
        assert_eq!(data["state"], "unavailable");
        #[cfg(target_os = "macos")]
        assert_eq!(data["stage"], "resolve_runtime");
        #[cfg(not(target_os = "macos"))]
        assert_eq!(data["stage"], "platform");
        assert!(!data.to_string().contains("private-marker"));
        assert!(!data
            .to_string()
            .contains(temporary.path().to_str().unwrap()));
    }
}
