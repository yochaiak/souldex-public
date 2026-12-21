//! Native schema evidence from a complete bounded JSON Lines source. Only
//! literal field paths and occurrence/type counts survive an individual row.
use serde::de::{self, DeserializeSeed, MapAccess, SeqAccess, Visitor};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fmt;
use std::io::{BufRead, BufReader, Read};
use std::time::{Duration, Instant};

const MAX_SOURCE_BYTES: u64 = crate::document_reader::MAX_SOURCE_BYTES;
const MAX_LINE_BYTES: usize = 64 * 1024;
const MAX_PATHS: usize = 256;
const MAX_DEPTH: usize = 8;
const MAX_KEY_BYTES: usize = 128;
const MAX_PATH_JSON_BYTES: usize = 64 * 1024;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct JsonlTypeCounts {
    pub null: u64,
    pub boolean: u64,
    pub number: u64,
    pub string: u64,
    pub array: u64,
    pub object: u64,
}

impl JsonlTypeCounts {
    fn total(&self) -> Option<u64> {
        [self.null, self.boolean, self.number, self.string, self.array, self.object]
            .into_iter()
            .try_fold(0u64, u64::checked_add)
    }

    fn record(&mut self, shape: &Shape) -> Result<(), ScanFailure> {
        let count = match shape {
            Shape::Null => &mut self.null,
            Shape::Boolean => &mut self.boolean,
            Shape::Number => &mut self.number,
            Shape::String => &mut self.string,
            Shape::Array => &mut self.array,
            Shape::Object(_) => &mut self.object,
        };
        *count = count.checked_add(1).ok_or(ScanFailure::Limit)?;
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct JsonlField {
    pub path: Vec<String>,
    pub present: u64,
    pub missing: u64,
    pub types: JsonlTypeCounts,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct JsonlSchemaReport {
    pub version: String,
    pub bytes: u64,
    pub physical_lines: u64,
    pub rows: u64,
    pub blank_lines: u64,
    pub complete: bool,
    pub fields: Vec<JsonlField>,
}

fn digest(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn path_size(path: &[String]) -> Option<usize> {
    if !(1..=MAX_DEPTH).contains(&path.len()) || path.iter().any(|key| key.len() > MAX_KEY_BYTES) {
        return None;
    }
    serde_json::to_vec(path).ok().map(|encoded| encoded.len())
}

impl JsonlSchemaReport {
    /// Validate even a historical persisted receipt before exposing counts.
    /// Every nested field must descend from an actual observed object field.
    pub(crate) fn validate(&self, version: &str, bytes: u64) -> bool {
        if self.version != version
            || !digest(version)
            || self.bytes != bytes
            || bytes > MAX_SOURCE_BYTES
            || !self.complete
            || self.rows.checked_add(self.blank_lines) != Some(self.physical_lines)
            || self.physical_lines > bytes
            || (bytes == 0) != (self.physical_lines == 0)
            || self.rows > bytes / 2
            || self.fields.len() > MAX_PATHS
        {
            return false;
        }

        let mut path_bytes = 0usize;
        let mut preceding = None;
        let mut objects = BTreeMap::new();
        for field in &self.fields {
            let Some(size) = path_size(&field.path) else {
                return false;
            };
            let Some(total) = path_bytes.checked_add(size) else {
                return false;
            };
            path_bytes = total;
            if path_bytes > MAX_PATH_JSON_BYTES
                || preceding.is_some_and(|previous: &Vec<String>| previous >= &field.path)
                || field.present == 0
                || field.present.checked_add(field.missing) != Some(self.rows)
                || field.types.total() != Some(field.present)
            {
                return false;
            }
            if field.path.len() > 1 {
                let parent = &field.path[..field.path.len() - 1];
                if objects
                    .get(parent)
                    .is_none_or(|count| *count < field.present)
                {
                    return false;
                }
            }
            preceding = Some(&field.path);
            objects.insert(field.path.as_slice(), field.types.object);
        }
        true
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ScanFailure {
    Invalid,
    Limit,
    Io,
}

#[derive(Debug)]
pub(crate) enum ScanError<E> {
    Failure(ScanFailure),
    Interrupted(E),
}

impl<E> From<ScanFailure> for ScanError<E> {
    fn from(value: ScanFailure) -> Self {
        Self::Failure(value)
    }
}

pub(crate) fn reader_sha256() -> String {
    let mut hash = Sha256::new();
    hash.update(b"souldex-enterprise-jsonl-schema-v1");
    hash.update(include_bytes!("jsonl_schema.rs"));
    format!("{:x}", hash.finalize())
}

// A normal serde_json::Value silently accepts duplicate object keys. This
// visitor rejects duplicates on the decoded literal key at every depth,
// including inside arrays. It discards all scalar values, and array contents
// are checked but never contribute field observations.
enum Shape {
    Null,
    Boolean,
    Number,
    String,
    Array,
    Object(BTreeMap<String, Shape>),
}

#[derive(Clone, Copy)]
struct ShapeSeed {
    depth: usize,
    capture: bool,
}

impl<'de> DeserializeSeed<'de> for ShapeSeed {
    type Value = Shape;
    fn deserialize<D: serde::Deserializer<'de>>(self, deserializer: D) -> Result<Shape, D::Error> {
        deserializer.deserialize_any(self)
    }
}

impl<'de> Visitor<'de> for ShapeSeed {
    type Value = Shape;
    fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("bounded JSON shape with unique literal object keys")
    }

    fn visit_unit<E: de::Error>(self) -> Result<Shape, E> {
        Ok(Shape::Null)
    }
    fn visit_bool<E: de::Error>(self, _: bool) -> Result<Shape, E> {
        Ok(Shape::Boolean)
    }
    fn visit_i64<E: de::Error>(self, _: i64) -> Result<Shape, E> {
        Ok(Shape::Number)
    }
    fn visit_u64<E: de::Error>(self, _: u64) -> Result<Shape, E> {
        Ok(Shape::Number)
    }
    fn visit_f64<E: de::Error>(self, value: f64) -> Result<Shape, E> {
        if !value.is_finite() {
            return Err(E::custom("unrepresentable JSON number"));
        }
        Ok(Shape::Number)
    }
    fn visit_str<E: de::Error>(self, _: &str) -> Result<Shape, E> {
        Ok(Shape::String)
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Shape, A::Error> {
        if self.depth > MAX_DEPTH {
            return Err(de::Error::custom("JSON nesting limit"));
        }
        let element = Self {
            depth: self.depth + 1,
            capture: false,
        };
        while seq.next_element_seed(element)?.is_some() {}
        Ok(Shape::Array)
    }

    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Shape, A::Error> {
        if self.depth > MAX_DEPTH {
            return Err(de::Error::custom("JSON nesting limit"));
        }
        let mut fields = BTreeMap::new();
        while let Some(key) = map.next_key::<String>()? {
            if key.len() > MAX_KEY_BYTES || fields.contains_key(&key) {
                return Err(de::Error::custom("JSON key invalid or repeated"));
            }
            let value = map.next_value_seed(Self {
                depth: self.depth + 1,
                capture: self.capture,
            })?;
            // Keep this object's keys until it ends so equality is exact.
            fields.insert(key, value);
        }
        Ok(Shape::Object(if self.capture { fields } else { BTreeMap::new() }))
    }
}

fn parse_row(line: &[u8]) -> Result<BTreeMap<String, Shape>, ScanFailure> {
    let text = std::str::from_utf8(line).map_err(|_| ScanFailure::Invalid)?;
    let mut decoder = serde_json::Deserializer::from_str(text);
    let shape = ShapeSeed { depth: 1, capture: true }
        .deserialize(&mut decoder)
        .map_err(|_| ScanFailure::Invalid)?;
    decoder.end().map_err(|_| ScanFailure::Invalid)?;
    match shape {
        Shape::Object(fields) => Ok(fields),
        _ => Err(ScanFailure::Invalid),
    }
}

#[derive(Default)]
struct ObservedFields {
    counts: BTreeMap<Vec<String>, JsonlTypeCounts>,
    path_bytes: usize,
}

impl ObservedFields {
    fn observe(
        &mut self,
        fields: &BTreeMap<String, Shape>,
        prefix: &mut Vec<String>,
    ) -> Result<(), ScanFailure> {
        for (key, shape) in fields {
            prefix.push(key.clone());
            if let Some(counts) = self.counts.get_mut(prefix) {
                counts.record(shape)?;
            } else {
                if self.counts.len() == MAX_PATHS {
                    return Err(ScanFailure::Limit);
                }
                let size = path_size(prefix).ok_or(ScanFailure::Limit)?;
                self.path_bytes = self.path_bytes.checked_add(size).ok_or(ScanFailure::Limit)?;
                if self.path_bytes > MAX_PATH_JSON_BYTES {
                    return Err(ScanFailure::Limit);
                }
                let mut counts = JsonlTypeCounts::default();
                counts.record(shape)?;
                self.counts.insert(prefix.clone(), counts);
            }
            if let Shape::Object(nested) = shape {
                self.observe(nested, prefix)?;
            }
            prefix.pop();
        }
        Ok(())
    }

    fn finish(self, rows: u64) -> Result<Vec<JsonlField>, ScanFailure> {
        self.counts
            .into_iter()
            .map(|(path, types)| {
                let present = types.total().ok_or(ScanFailure::Limit)?;
                let missing = rows.checked_sub(present).ok_or(ScanFailure::Invalid)?;
                Ok(JsonlField { path, present, missing, types })
            })
            .collect()
    }
}

// A single scan hashes the original bytes, including blank lines and line
// terminators. The bounded take prevents a malformed long physical line from
// allocating unbounded memory. A nonblank line must parse as exactly one
// complete top-level JSON object.
pub(crate) fn scan<E>(
    reader: impl Read,
    mut heartbeat: impl FnMut() -> Result<(), E>,
) -> Result<JsonlSchemaReport, ScanError<E>> {
    let mut input = BufReader::with_capacity(128 * 1024, reader);
    let mut hash = Sha256::new();
    let mut observed = ObservedFields::default();
    let (mut bytes, mut physical_lines, mut rows, mut blank_lines) = (0u64, 0u64, 0u64, 0u64);
    let mut line = Vec::new();
    let mut last = Instant::now();
    heartbeat().map_err(ScanError::Interrupted)?;
    loop {
        line.clear();
        let read = (&mut input)
            .take((MAX_LINE_BYTES + 3) as u64)
            .read_until(b'\n', &mut line)
            .map_err(|_| ScanFailure::Io)?;
        if read == 0 {
            break;
        }
        bytes = bytes.checked_add(read as u64).ok_or(ScanFailure::Limit)?;
        if bytes > MAX_SOURCE_BYTES {
            return Err(ScanFailure::Limit.into());
        }
        physical_lines = physical_lines.checked_add(1).ok_or(ScanFailure::Limit)?;
        hash.update(&line);
        if line.last() == Some(&b'\n') {
            line.pop();
            if line.last() == Some(&b'\r') {
                line.pop();
            }
        }
        if line.len() > MAX_LINE_BYTES {
            return Err(ScanFailure::Limit.into());
        }
        if line.iter().all(|byte| matches!(byte, b' ' | b'\t' | b'\r')) {
            blank_lines = blank_lines.checked_add(1).ok_or(ScanFailure::Limit)?;
        } else {
            let fields = parse_row(&line)?;
            observed.observe(&fields, &mut Vec::new())?;
            rows = rows.checked_add(1).ok_or(ScanFailure::Limit)?;
        }
        if last.elapsed() >= Duration::from_millis(200) {
            heartbeat().map_err(ScanError::Interrupted)?;
            last = Instant::now();
        }
    }
    heartbeat().map_err(ScanError::Interrupted)?;
    Ok(JsonlSchemaReport {
        version: format!("{:x}", hash.finalize()),
        bytes,
        physical_lines,
        rows,
        blank_lines,
        complete: true,
        fields: observed.finish(rows)?,
    })
}
