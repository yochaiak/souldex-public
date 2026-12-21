//! Closed verification contract for the CSV data worker's quality result.
use serde::{Deserialize, Serialize};
use std::{collections::HashSet, fmt};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct QualityField {
    pub name: String,
    pub present: String,
    pub missing: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct QualityReport {
    pub version: String,
    pub rows: String,
    pub header: bool,
    pub fields: Vec<QualityField>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct QualityValidationError;

impl fmt::Display for QualityValidationError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("unverified quality result")
    }
}
impl std::error::Error for QualityValidationError {}

pub(crate) fn sha256_id(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
fn count(text: &str) -> Result<u64, QualityValidationError> {
    let value = text.parse::<u64>().map_err(|_| QualityValidationError)?;
    if value.to_string() != text {
        return Err(QualityValidationError);
    }
    Ok(value)
}
impl QualityReport {
    /// Validate exactly the worker's version and all reported count identities.
    /// The caller separately binds the expected header and field-name schema
    /// when an authorized source has a declared schema.
    pub fn validate(&self, expected_version: &str) -> Result<(), QualityValidationError> {
        if !sha256_id(expected_version)
            || self.version != expected_version
            || !(1..=128).contains(&self.fields.len())
        {
            return Err(QualityValidationError);
        }
        let total = count(&self.rows)?;
        let mut seen = HashSet::new();
        for field in &self.fields {
            if field.name.is_empty()
                || field.name.len() > 256
                || field.name.chars().any(|c| {
                    c.is_control() || matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}')
                })
                || !seen.insert(field.name.as_str())
                || count(&field.present)?.checked_add(count(&field.missing)?) != Some(total)
            {
                return Err(QualityValidationError);
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn report() -> QualityReport {
        QualityReport {
            version: "a".repeat(64),
            rows: "3".into(),
            header: true,
            fields: vec![QualityField {
                name: "אזור".into(),
                present: "2".into(),
                missing: "1".into(),
            }],
        }
    }
    #[test]
    fn exact_count_identities_and_scope_fail_closed() {
        let valid = report();
        valid.validate(&valid.version).unwrap();
        let mut wrong = valid.clone();
        wrong.fields[0].missing = "2".into();
        assert!(wrong.validate(&valid.version).is_err());
        wrong = valid.clone();
        wrong.fields[0].present = "18446744073709551615".into();
        assert!(wrong.validate(&valid.version).is_err());
        wrong = valid.clone();
        wrong.rows = "03".into();
        assert!(wrong.validate(&valid.version).is_err());
        wrong = valid.clone();
        wrong.fields.push(wrong.fields[0].clone());
        assert!(wrong.validate(&valid.version).is_err());
        wrong = valid.clone();
        wrong.fields[0].name = "private\u{202e}".into();
        assert!(wrong.validate(&valid.version).is_err());
        assert!(valid.validate(&"b".repeat(64)).is_err());
        let mut value = serde_json::to_value(valid).unwrap();
        value["extra"] = serde_json::json!("not part of the receipt");
        assert!(serde_json::from_value::<QualityReport>(value).is_err());
    }
}
