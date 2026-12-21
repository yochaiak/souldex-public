//! Read-only schema discovery using the same signed CSV reader as finance and quality.
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CsvFieldKind {
    Text,
    Decimal,
    Date,
    Timestamp,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CsvField {
    pub name: String,
    pub kind: CsvFieldKind,
}

/// Types and header detection describe the actual reader's observed schema.
/// The header flag is an inference; a subsequent quality or financial job
/// still validates the declared schema and every relevant record.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CsvSchemaReport {
    pub version: String,
    pub header: bool,
    pub exact_header: bool,
    pub fields: Vec<CsvField>,
}

impl CsvSchemaReport {
    pub fn validate(&self, expected: &str) -> bool {
        let mut names = HashSet::new();
        expected.len() == 64
            && expected
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            && self.version == expected
            && (!self.exact_header || self.header)
            && (1..=256).contains(&self.fields.len())
            && self.fields.iter().all(|field| {
                let name = &field.name;
                !name.is_empty()
                    && name.len() <= 256
                    && name.trim() == name
                    && !name.chars().any(|c| {
                        c.is_control()
                            || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
                    })
                    && !name.eq_ignore_ascii_case("__row")
                    && names.insert(name.to_lowercase())
            })
    }
}

// Fixed worker entry point. It never sends row samples, SQL, filesystem paths,
// or unbounded source content back to the caller. The ordinary reader may
// sample values to infer types, so the resulting types are explicitly detected.
#[cfg(target_os = "macos")]
pub(crate) const BOOT: &str = r#"import sys,json,csv
sys.path.extend(sys.argv[1:])
import duckdb,data_worker as worker
from data_readers import check,register
def discover(q):
    path=q['file']['path']
    with duckdb.connect(config={'threads':'1','memory_limit':'512MiB',
            'temp_directory':'','autoinstall_known_extensions':'false',
            'autoload_known_extensions':'false','allow_community_extensions':'false',
            'allow_unsigned_extensions':'false','python_enable_replacements':'false'}) as db:
        db.execute('SET enable_progress_bar=false')
        db.execute('SET allowed_paths = ?',[[path]])
        db.execute('SET enable_external_access=false')
        db.execute('SET lock_configuration=true')
        tables=register(db,q['file'],'t0','',8192,lambda *_:None)
        check(len(tables)==1 and tables[0]['id']=='t0' and tables[0]['kind']=='table','data_schema')
        header=tables[0].get('header')
        check(type(header) is bool,'data_schema')
        columns=db.execute('DESCRIBE t0').fetchall()
        check(len(columns)>1 and len(columns)<=257 and columns[0][0]=='__row','data_schema')
        types={'VARCHAR':'text','DECIMAL(38,12)':'decimal','DATE':'date','TIMESTAMP':'timestamp'}
        fields=[]
        for name,kind,*_ in columns[1:]:
            check(kind in types and len(name.encode())<=256,'data_schema')
            fields.append(dict(name=name,kind=types[kind]))
        exact=False
        if header:
            # The signed reader normalizes labels, while governed finance
            # requires the original header in exactly the declared order.
            with open(path,'rb') as source:
                raw=source.readline(131073)
            if len(raw)<=131072:
                try:
                    exact=next(csv.reader([raw.decode('utf-8-sig')],strict=True))==[f['name'] for f in fields]
                except (UnicodeDecodeError,csv.Error,StopIteration):
                    pass
        return dict(version=q['version'],header=header,exact_header=exact,fields=fields)
try:
    worker.send({'result':discover(json.load(sys.stdin))})
except (MemoryError,duckdb.OutOfMemoryException):
    worker.send({'error':'data_memory'})
except (OSError,duckdb.IOException):
    worker.send({'error':'data_disk'})
except Exception:
    worker.send({'error':'data_schema'})
"#;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn schema_output_binds_source_and_rejects_unsafe_labels() {
        let version = "a".repeat(64);
        let mut report = CsvSchemaReport {
            version: version.clone(),
            header: true,
            exact_header: true,
            fields: vec![CsvField {
                name: "סכום".into(),
                kind: CsvFieldKind::Decimal,
            }],
        };
        assert!(report.validate(&version));
        assert!(!report.validate(&"b".repeat(64)));
        report.header = false;
        assert!(!report.validate(&version));
        report.exact_header = false;
        assert!(report.validate(&version));
        report.fields.push(CsvField {
            name: "סכום".into(),
            kind: CsvFieldKind::Text,
        });
        assert!(!report.validate(&version));
        report.fields[1].name = "__row".into();
        assert!(!report.validate(&version));
        report.fields[1].name = "\u{202e}x".into();
        assert!(!report.validate(&version));
    }
}
