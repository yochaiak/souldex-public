//! Exact literal retrieval from explicitly selected UTF-8 text documents.
//! The native reader streams complete contents and emits bounded physical-line witnesses.
use crate::auth::SourceRef;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::time::{Duration, Instant};

pub(crate) const MAX_SOURCES: usize = 16;
pub(crate) const MAX_SOURCE_BYTES: u64 = 512 * 1024 * 1024;
pub(crate) const MAX_SCOPE_BYTES: u64 = 1024 * 1024 * 1024;
pub(crate) const MAX_PASSAGES: usize = 64;
const MAX_LINE_BYTES: usize = 64 * 1024;
const MAX_QUOTE_BYTES: usize = 1024;
const MAX_QUERY_BYTES: usize = 256;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TextFormat {
    Text,
    Markdown,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DocumentSource {
    pub source: SourceRef,
    pub format: TextFormat,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SourceCoverage {
    pub document: DocumentSource,
    pub bytes: u64,
    pub lines: u64,
    pub matching_lines: u64,
    pub occurrences: u64,
    pub returned_passages: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Passage {
    pub source_index: usize,
    pub line: u64,
    pub line_start_byte: u64,
    pub line_bytes: u64,
    pub quote_start_byte: u64,
    pub match_start_byte: u64,
    pub line_occurrences: u64,
    pub quote: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SearchReport {
    pub query: String,
    pub sources: Vec<SourceCoverage>,
    pub passages: Vec<Passage>,
    pub total_bytes: u64,
    pub total_lines: u64,
    pub matching_lines: u64,
    pub occurrences: u64,
    pub complete: bool,
    pub truncated: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ReaderFailure {
    Invalid,
    Limit,
    Io,
}

#[derive(Debug)]
pub(crate) enum ReaderError<E> {
    Failure(ReaderFailure),
    Interrupted(E),
}
impl<E> From<ReaderFailure> for ReaderError<E> {
    fn from(value: ReaderFailure) -> Self {
        Self::Failure(value)
    }
}

/// The reader is native to the signed gateway rather than a mutable external
/// binary. Bind the implemented reader source with its explicit protocol domain.
pub(crate) fn reader_sha256() -> String {
    let mut hash = Sha256::new();
    hash.update(b"souldex-enterprise-utf8-literal-reader-v1");
    hash.update(include_bytes!("document_reader.rs"));
    format!("{:x}", hash.finalize())
}

pub(crate) fn valid_query(query: &str) -> bool {
    !query.trim().is_empty()
        && query.len() <= MAX_QUERY_BYTES
        && !query.chars().any(char::is_control)
}

fn checked_text(bytes: &[u8]) -> Result<&str, ReaderFailure> {
    let text = std::str::from_utf8(bytes).map_err(|_| ReaderFailure::Invalid)?;
    if text.chars().any(|ch| ch.is_control() && ch != '\t') {
        return Err(ReaderFailure::Invalid);
    }
    Ok(text)
}

fn quote_range(line: &str, first: usize, query: &str) -> (usize, usize) {
    if line.len() <= MAX_QUOTE_BYTES {
        return (0, line.len());
    }
    let mut start = first.saturating_sub((MAX_QUOTE_BYTES - query.len()) / 2);
    while !line.is_char_boundary(start) {
        start += 1;
    }
    let mut end = line.len().min(start + MAX_QUOTE_BYTES);
    while !line.is_char_boundary(end) {
        end -= 1;
    }
    // The query is bounded well below the excerpt width. Keep the entire
    // occurrence even when the preferred context crosses a UTF-8 boundary.
    if end < first + query.len() {
        start = first;
        end = line.len().min(start + MAX_QUOTE_BYTES);
        while !line.is_char_boundary(end) {
            end -= 1;
        }
    }
    (start, end)
}

pub(crate) struct SourceScan {
    pub coverage: SourceCoverage,
    pub passages: Vec<Passage>,
    pub sha256: String,
}

pub(crate) fn scan<E>(
    reader: impl Read,
    document: &DocumentSource,
    index: usize,
    query: &str,
    limit: usize,
    mut heartbeat: impl FnMut() -> Result<(), E>,
) -> Result<SourceScan, ReaderError<E>> {
    if !valid_query(query) || limit > MAX_PASSAGES {
        return Err(ReaderFailure::Invalid.into());
    }
    let mut input = BufReader::with_capacity(128 * 1024, reader);
    let mut hash = Sha256::new();
    let mut coverage = SourceCoverage {
        document: document.clone(),
        bytes: 0,
        lines: 0,
        matching_lines: 0,
        occurrences: 0,
        returned_passages: 0,
    };
    let mut passages = Vec::with_capacity(limit);
    let mut line = Vec::new();
    let mut last = Instant::now();
    heartbeat().map_err(ReaderError::Interrupted)?;
    loop {
        line.clear();
        let read = (&mut input)
            .take((MAX_LINE_BYTES + 3) as u64)
            .read_until(b'\n', &mut line)
            .map_err(|_| ReaderFailure::Io)?;
        if read == 0 {
            break;
        }
        let offset = coverage.bytes;
        coverage.bytes = coverage
            .bytes
            .checked_add(read as u64)
            .ok_or(ReaderFailure::Limit)?;
        if coverage.bytes > MAX_SOURCE_BYTES {
            return Err(ReaderFailure::Limit.into());
        }
        coverage.lines += 1;
        hash.update(&line);
        if line.last() == Some(&b'\n') {
            line.pop();
            if line.last() == Some(&b'\r') {
                line.pop();
            }
        }
        if line.len() > MAX_LINE_BYTES {
            return Err(ReaderFailure::Limit.into());
        }
        let text = checked_text(&line)?;
        // Physical UTF-8 lines are the search units. Repeated matches count
        // non-overlapping literal occurrences in each line, in source order.
        let mut hits = text.match_indices(query);
        if let Some((first, _)) = hits.next() {
            let occurrences = 1 + hits.count() as u64;
            coverage.matching_lines += 1;
            coverage.occurrences += occurrences;
            if passages.len() < limit {
                let (start, end) = quote_range(text, first, query);
                passages.push(Passage {
                    source_index: index,
                    line: coverage.lines,
                    line_start_byte: offset,
                    line_bytes: line.len() as u64,
                    quote_start_byte: offset + start as u64,
                    match_start_byte: offset + first as u64,
                    line_occurrences: occurrences,
                    quote: text[start..end].into(),
                });
            }
        }
        if last.elapsed() >= Duration::from_millis(200) {
            heartbeat().map_err(ReaderError::Interrupted)?;
            last = Instant::now();
        }
    }
    heartbeat().map_err(ReaderError::Interrupted)?;
    coverage.returned_passages = passages.len();
    Ok(SourceScan {
        coverage,
        passages,
        sha256: format!("{:x}", hash.finalize()),
    })
}

impl SearchReport {
    pub(crate) fn from_scans(
        query: &str,
        sources: Vec<SourceCoverage>,
        passages: Vec<Passage>,
    ) -> Result<Self, ReaderFailure> {
        let sum = |value: fn(&SourceCoverage) -> u64| {
            sources.iter().try_fold(0u64, |n, s| {
                n.checked_add(value(s)).ok_or(ReaderFailure::Limit)
            })
        };
        let total_bytes = sum(|s| s.bytes)?;
        let total_lines = sum(|s| s.lines)?;
        let matching_lines = sum(|s| s.matching_lines)?;
        let occurrences = sum(|s| s.occurrences)?;
        let truncated = matching_lines > passages.len() as u64;
        Ok(Self {
            query: query.into(),
            sources,
            passages,
            total_bytes,
            total_lines,
            matching_lines,
            occurrences,
            complete: true,
            truncated,
        })
    }

    pub(crate) fn validate(
        &self,
        documents: &[DocumentSource],
        query: &str,
        limit: usize,
    ) -> Result<(), ReaderFailure> {
        if !(1..=MAX_PASSAGES).contains(&limit) {
            return Err(ReaderFailure::Invalid);
        }
        self.validate_quota(documents, query, limit)
    }

    // Mixed searches may exhaust the shared passage quota before reaching
    // this reader. Its complete scan and coverage checks still apply.
    pub(crate) fn validate_quota(
        &self,
        documents: &[DocumentSource],
        query: &str,
        limit: usize,
    ) -> Result<(), ReaderFailure> {
        if !valid_query(query)
            || self.query != query
            || !self.complete
            || !(1..=MAX_SOURCES).contains(&documents.len())
            || self.sources.len() != documents.len()
            || self.passages.len() > limit
            || limit > MAX_PASSAGES
        {
            return Err(ReaderFailure::Invalid);
        }
        let mut remaining = limit;
        let mut cursor = 0;
        let mut totals = [0u64; 4];
        for (index, (coverage, document)) in self.sources.iter().zip(documents).enumerate() {
            if &coverage.document != document
                || coverage.bytes > MAX_SOURCE_BYTES
                || coverage.lines > coverage.bytes
                || (coverage.bytes != 0 && coverage.lines == 0)
                || coverage.matching_lines > coverage.lines
                || coverage.occurrences < coverage.matching_lines
                || coverage.occurrences > coverage.bytes / query.len() as u64
            {
                return Err(ReaderFailure::Invalid);
            }
            let count = remaining
                .min(usize::try_from(coverage.matching_lines).map_err(|_| ReaderFailure::Invalid)?);
            if coverage.returned_passages != count || cursor + count > self.passages.len() {
                return Err(ReaderFailure::Invalid);
            }
            let mut previous_line = 0;
            let mut previous_end = 0;
            let mut observed_occurrences = 0u64;
            for passage in &self.passages[cursor..cursor + count] {
                let line_end = passage
                    .line_start_byte
                    .checked_add(passage.line_bytes)
                    .ok_or(ReaderFailure::Invalid)?;
                let quote_end = passage
                    .quote_start_byte
                    .checked_add(passage.quote.len() as u64)
                    .ok_or(ReaderFailure::Invalid)?;
                let match_end = passage
                    .match_start_byte
                    .checked_add(query.len() as u64)
                    .ok_or(ReaderFailure::Invalid)?;
                if passage.source_index != index
                    || passage.line <= previous_line
                    || passage.line > coverage.lines
                    || passage.line_start_byte < previous_end
                    || line_end > coverage.bytes
                    || passage.line_bytes > MAX_LINE_BYTES as u64
                    || passage.quote.is_empty()
                    || passage.quote.len() > MAX_QUOTE_BYTES
                    || passage.quote_start_byte < passage.line_start_byte
                    || quote_end > line_end
                    || passage.match_start_byte < passage.quote_start_byte
                    || match_end > quote_end
                    || passage.line_occurrences == 0
                    || passage.line_occurrences > passage.line_bytes / query.len() as u64
                {
                    return Err(ReaderFailure::Invalid);
                }
                let relative = (passage.match_start_byte - passage.quote_start_byte) as usize;
                if passage.quote.get(relative..relative + query.len()) != Some(query) {
                    return Err(ReaderFailure::Invalid);
                }
                checked_text(passage.quote.as_bytes())?;
                observed_occurrences = observed_occurrences
                    .checked_add(passage.line_occurrences)
                    .ok_or(ReaderFailure::Invalid)?;
                previous_line = passage.line;
                previous_end = line_end;
            }
            if observed_occurrences > coverage.occurrences
                || coverage.occurrences - observed_occurrences
                    < coverage.matching_lines - count as u64
                || (count as u64 == coverage.matching_lines
                    && observed_occurrences != coverage.occurrences)
            {
                return Err(ReaderFailure::Invalid);
            }
            cursor += count;
            remaining -= count;
            for (total, value) in totals.iter_mut().zip([
                coverage.bytes,
                coverage.lines,
                coverage.matching_lines,
                coverage.occurrences,
            ]) {
                *total = total.checked_add(value).ok_or(ReaderFailure::Invalid)?;
            }
        }
        if cursor != self.passages.len()
            || totals[0] > MAX_SCOPE_BYTES
            || totals
                != [
                    self.total_bytes,
                    self.total_lines,
                    self.matching_lines,
                    self.occurrences,
                ]
            || self.truncated != (self.matching_lines > self.passages.len() as u64)
        {
            return Err(ReaderFailure::Invalid);
        }
        Ok(())
    }
}

/// Independently reread each returned physical line from the pinned source
/// descriptor. Receipt validation also checks that the quoted UTF-8 bytes and
/// declared match position lie inside this exact line.
pub(crate) fn verify_witness(
    reader: &mut (impl Read + Seek),
    passage: &Passage,
    query: &str,
    source_bytes: u64,
) -> Result<(), ReaderFailure> {
    let line_end = passage
        .line_start_byte
        .checked_add(passage.line_bytes)
        .ok_or(ReaderFailure::Invalid)?;
    if passage.line_bytes > MAX_LINE_BYTES as u64 || line_end > source_bytes {
        return Err(ReaderFailure::Invalid);
    }
    if passage.line_start_byte > 0 {
        reader
            .seek(SeekFrom::Start(passage.line_start_byte - 1))
            .map_err(|_| ReaderFailure::Io)?;
        let mut prior = [0];
        reader
            .read_exact(&mut prior)
            .map_err(|_| ReaderFailure::Io)?;
        if prior != *b"\n" {
            return Err(ReaderFailure::Invalid);
        }
    }
    reader
        .seek(SeekFrom::Start(passage.line_start_byte))
        .map_err(|_| ReaderFailure::Io)?;
    let mut bytes = vec![0; passage.line_bytes as usize];
    reader
        .read_exact(&mut bytes)
        .map_err(|_| ReaderFailure::Io)?;
    if line_end < source_bytes {
        let mut terminator = [0];
        reader
            .read_exact(&mut terminator)
            .map_err(|_| ReaderFailure::Io)?;
        if terminator == *b"\r" {
            reader
                .read_exact(&mut terminator)
                .map_err(|_| ReaderFailure::Io)?;
        }
        if terminator != *b"\n" {
            return Err(ReaderFailure::Invalid);
        }
    }
    let text = checked_text(&bytes)?;
    let mut hits = text.match_indices(query);
    let (first, _) = hits.next().ok_or(ReaderFailure::Invalid)?;
    let (start, end) = quote_range(text, first, query);
    if passage.match_start_byte != passage.line_start_byte + first as u64
        || passage.quote_start_byte != passage.line_start_byte + start as u64
        || passage.quote != text[start..end]
        || passage.line_occurrences != 1 + hits.count() as u64
    {
        return Err(ReaderFailure::Invalid);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn source() -> DocumentSource {
        DocumentSource {
            source: SourceRef {
                id: "source".into(),
                version: "a".repeat(64),
                acl_revision: 1,
            },
            format: TextFormat::Markdown,
        }
    }

    #[test]
    fn exact_line_and_byte_witnesses_include_multibyte_context_and_complete_counts() {
        let line = format!("{}תקציב תקציב{}", "é".repeat(700), "ה".repeat(700));
        let content = format!("first\r\n{line}\r\n\nfinal תקציב").into_bytes();
        let document = source();
        let scan = scan(Cursor::new(&content), &document, 0, "תקציב", 1, || {
            Ok::<(), ()>(())
        })
        .unwrap();
        assert_eq!(scan.sha256, format!("{:x}", Sha256::digest(&content)));
        assert_eq!(scan.coverage.lines, 4);
        assert_eq!(scan.coverage.matching_lines, 2);
        assert_eq!(scan.coverage.occurrences, 3);
        let report = SearchReport::from_scans("תקציב", vec![scan.coverage], scan.passages).unwrap();
        assert!(report.complete && report.truncated);
        report.validate(std::slice::from_ref(&document), "תקציב", 1).unwrap();
        let witness = &report.passages[0];
        assert_eq!(witness.line, 2);
        assert_eq!(witness.line_occurrences, 2);
        assert!(witness.quote.len() <= MAX_QUOTE_BYTES && witness.quote.contains("תקציב"));
        verify_witness(
            &mut Cursor::new(&content),
            witness,
            "תקציב",
            content.len() as u64,
        )
        .unwrap();
        let mut wrong = witness.clone();
        wrong.match_start_byte += 1;
        assert_eq!(
            verify_witness(
                &mut Cursor::new(&content),
                &wrong,
                "תקציב",
                content.len() as u64
            ),
            Err(ReaderFailure::Invalid)
        );
        let mut wrong = report.clone();
        wrong.occurrences = 2;
        wrong.sources[0].occurrences = 2;
        assert_eq!(
            wrong.validate(&[document], "תקציב", 1),
            Err(ReaderFailure::Invalid)
        );
    }

    #[test]
    fn physical_lines_invalid_text_limits_and_interruptions_fail_closed() {
        let doc = source();
        let result = scan(Cursor::new(b"aaa\n\naaa"), &doc, 0, "aa", 5, || {
            Ok::<(), ()>(())
        })
        .unwrap();
        assert_eq!(result.coverage.lines, 3);
        assert_eq!(result.coverage.occurrences, 2);
        assert_eq!(result.passages[1].line, 3);
        let empty = scan(Cursor::new(b""), &doc, 0, "aa", 1, || Ok::<(), ()>(())).unwrap();
        assert_eq!(empty.coverage.lines, 0);
        let invalid = scan(Cursor::new(b"aa\n\xff"), &doc, 0, "aa", 1, || {
            Ok::<(), ()>(())
        });
        assert!(matches!(
            invalid,
            Err(ReaderError::Failure(ReaderFailure::Invalid))
        ));
        let long = scan(
            Cursor::new(vec![b'a'; MAX_LINE_BYTES + 1]),
            &doc,
            0,
            "aa",
            1,
            || Ok::<(), ()>(()),
        );
        assert!(matches!(
            long,
            Err(ReaderError::Failure(ReaderFailure::Limit))
        ));
        let stopped = scan(Cursor::new(b"aa"), &doc, 0, "aa", 1, || {
            Err::<(), _>("cancelled")
        });
        assert!(matches!(
            stopped,
            Err(ReaderError::Interrupted("cancelled"))
        ));
    }
}
