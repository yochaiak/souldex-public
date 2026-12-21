//! Bounded, strict PDF text-layer search. Page witnesses refer to the exact
//! extraction, never inferred byte offsets inside the PDF or OCR results.
use crate::{auth::SourceRef, document_reader::valid_query};
use serde::{Deserialize, Serialize};

pub(crate) const MAX_SOURCES: usize = 8;
pub(crate) const MAX_SOURCE_BYTES: u64 = 64 * 1024 * 1024;
pub(crate) const MAX_SCOPE_BYTES: u64 = 256 * 1024 * 1024;
pub(crate) const MAX_PAGES: usize = 256;
pub(crate) const MAX_SCOPE_PAGES: usize = 1024;
const MAX_EXTRACTED_PAGE_BYTES: u64 = 2 * 1024 * 1024;
const MAX_EXTRACTED_SOURCE_BYTES: u64 = 32 * 1024 * 1024;
const MAX_LINE_BYTES: u64 = 64 * 1024;
const MAX_QUOTE_BYTES: usize = 1024;
pub(crate) const MAX_PASSAGES: usize = 64;

#[cfg(target_os = "macos")]
pub(crate) const BOOT: &str = r#"import sys,json,hashlib,os,unicodedata,logging,warnings
sys.path.extend(sys.argv[1:])
from pypdf import PdfReader

def check(condition):
    if not condition: raise ValueError('pdf_invalid')

class ExtractionWarnings(logging.Handler):
    def __init__(self):
        super().__init__(logging.WARNING)
        self.observed=False
    def emit(self,record):
        self.observed=True

def quote(line,first,query):
    if len(line)<=1024: return 0,len(line)
    start=max(0,first-(1024-len(query))//2)
    while line[start]&0xC0==0x80: start+=1
    end=min(len(line),start+1024)
    while end<len(line) and line[end]&0xC0==0x80: end-=1
    if end<first+len(query):
        start=first; end=min(len(line),start+1024)
        while end<len(line) and line[end]&0xC0==0x80: end-=1
    return start,end

def page_result(page,number,query,limit):
    text=page.extract_text(extraction_mode='plain') or ''
    check(isinstance(text,str))
    raw=text.encode('utf-8',errors='strict')
    check(len(raw)<=2*1024*1024)
    digest=hashlib.sha256(raw).hexdigest()
    lines=text.split('\n') if text else []
    if lines and lines[-1]=='': lines.pop()
    matches=occurrences=0
    passages=[]
    for index,line in enumerate(lines,1):
        if line.endswith('\r') and (index<len(lines) or text.endswith('\n')): line=line[:-1]
        check(not any(unicodedata.category(ch)=='Cc' and ch!='\t' for ch in line))
        encoded=line.encode('utf-8',errors='strict')
        check(len(encoded)<=65536)
        count=encoded.count(query)
        if count:
            matches+=1; occurrences+=count
            if len(passages)<limit:
                first=encoded.find(query)
                start,end=quote(encoded,first,query)
                passages.append(dict(page=number,line=index,line_bytes=len(encoded),quote_start_byte=start,
                    match_start_byte=first,line_occurrences=count,quote=encoded[start:end].decode('utf-8',errors='strict')))
    return dict(page=number,text_sha256=digest,has_text=bool(text.strip()),extracted_bytes=len(raw),lines=len(lines),
        matching_lines=matches,occurrences=occurrences,returned_passages=len(passages)),passages

def calculate(q):
    check(set(q)=={'path','version','bytes','query','limit','review'})
    query=q['query'].encode('utf-8',errors='strict')
    check(0<len(query)<=256 and q['query'].strip() and not any(unicodedata.category(ch)=='Cc' for ch in q['query']))
    check(type(q['limit']) is int and 0<=q['limit']<=64)
    with open(q['path'],'rb') as source:
        check(os.fstat(source.fileno()).st_size==q['bytes'] and 0<q['bytes']<=64*1024*1024)
        check(source.read(5)==b'%PDF-'); source.seek(0)
        pdf=PdfReader(source,strict=True)
        check(not pdf.is_encrypted)
        count=len(pdf.pages)
        check(1<=count<=256)
        pages=[]; passages=[]; extracted=0
        review=q['review']
        if review is None:
            selected=[dict(page=number,limit=None) for number in range(1,count+1)]
        else:
            check(isinstance(review,list) and len(review)<=64 and all(type(item.get('page')) is int and
                type(item.get('limit')) is int and set(item)=={'page','limit'} and 1<=item['page']<=count and
                1<=item['limit']<=64 for item in review))
            check([item['page'] for item in review]==sorted(set(item['page'] for item in review)) and sum(item['limit'] for item in review)<=64)
            selected=review
        for item in selected:
            number=item['page']
            limit=q['limit']-len(passages) if review is None else item['limit']
            meta,hits=page_result(pdf.pages[number-1],number,query,limit)
            extracted+=meta['extracted_bytes']
            check(extracted<=32*1024*1024)
            pages.append(meta); passages.extend(hits)
        return dict(version=q['version'],page_count=count,pages=pages,passages=passages)
try:
    diagnostics=ExtractionWarnings()
    logger=logging.getLogger('pypdf')
    logger.addHandler(diagnostics)
    logger.setLevel(logging.WARNING)
    logger.propagate=False
    with warnings.catch_warnings(record=True) as emitted:
        warnings.simplefilter('always')
        result=calculate(json.load(sys.stdin))
    check(not diagnostics.observed and not emitted)
    print(json.dumps({'result':result},ensure_ascii=False,separators=(',',':')),flush=True)
except MemoryError:
    print('{"error":"data_memory"}',flush=True)
except Exception:
    print('{"error":"pdf_invalid"}',flush=True)
"#;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PdfFormat {
    Pdf,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PdfDocument {
    pub source: SourceRef,
    pub format: PdfFormat,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PageCoverage {
    pub page: usize,
    pub text_sha256: String,
    pub has_text: bool,
    pub extracted_bytes: u64,
    pub lines: u64,
    pub matching_lines: u64,
    pub occurrences: u64,
    pub returned_passages: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PagePassage {
    pub page: usize,
    pub line: u64,
    pub line_bytes: u64,
    pub quote_start_byte: u64,
    pub match_start_byte: u64,
    pub line_occurrences: u64,
    pub quote: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct PdfOutput {
    pub version: String,
    pub page_count: usize,
    pub pages: Vec<PageCoverage>,
    pub passages: Vec<PagePassage>,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct ReviewPage {
    pub page: usize,
    pub limit: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PdfCoverage {
    pub document: PdfDocument,
    pub bytes: u64,
    pub page_count: usize,
    pub pages: Vec<PageCoverage>,
    pub extracted_bytes: u64,
    pub text_pages: usize,
    pub pages_without_text: usize,
    pub lines: u64,
    pub matching_lines: u64,
    pub occurrences: u64,
    pub returned_passages: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PdfWitness {
    pub source_index: usize,
    pub passage: PagePassage,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PdfSearchReport {
    pub query: String,
    pub sources: Vec<PdfCoverage>,
    pub passages: Vec<PdfWitness>,
    pub total_bytes: u64,
    pub total_pages: usize,
    pub text_pages: usize,
    pub pages_without_text: usize,
    pub extracted_bytes: u64,
    pub total_lines: u64,
    pub matching_lines: u64,
    pub occurrences: u64,
    pub complete: bool,
    pub truncated: bool,
}

// Distinguish invalid reader output from an unavailable/limited worker.
pub(crate) fn validate_page(page: &PageCoverage, query: &str) -> bool {
    page.page > 0
        && page.text_sha256.len() == 64
        && page
            .text_sha256
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        && page.extracted_bytes <= MAX_EXTRACTED_PAGE_BYTES
        && page.lines <= page.extracted_bytes
        && (page.extracted_bytes == 0) == (page.lines == 0)
        && (!page.has_text || page.lines > 0)
        && (page.has_text || page.matching_lines == 0)
        && page.matching_lines <= page.lines
        && page.occurrences >= page.matching_lines
        && page.occurrences <= page.extracted_bytes / query.len() as u64
}

fn validate_passage(p: &PagePassage, page: &PageCoverage, query: &str) -> bool {
    let Some(quote_end) = p.quote_start_byte.checked_add(p.quote.len() as u64) else {
        return false;
    };
    let Some(match_end) = p.match_start_byte.checked_add(query.len() as u64) else {
        return false;
    };
    p.page == page.page
        && p.line > 0
        && p.line <= page.lines
        && p.line_bytes <= MAX_LINE_BYTES
        && p.line_bytes <= page.extracted_bytes
        && !p.quote.is_empty()
        && p.quote.len() <= MAX_QUOTE_BYTES
        && quote_end <= p.line_bytes
        && p.match_start_byte >= p.quote_start_byte
        && match_end <= quote_end
        && p.line_occurrences > 0
        && p.line_occurrences <= p.line_bytes / query.len() as u64
        && !p.quote.chars().any(|ch| ch.is_control() && ch != '\t')
        && p.quote.get(
            (p.match_start_byte - p.quote_start_byte) as usize
                ..(match_end - p.quote_start_byte) as usize,
        ) == Some(query)
}

impl PdfCoverage {
    pub(crate) fn from_output(
        document: PdfDocument,
        bytes: u64,
        output: PdfOutput,
    ) -> Option<(Self, Vec<PagePassage>)> {
        if output.version != document.source.version
            || output.pages.len() != output.page_count
            || !(1..=MAX_PAGES).contains(&output.page_count)
        {
            return None;
        }
        let sum = |f: fn(&PageCoverage) -> u64| {
            output
                .pages
                .iter()
                .try_fold(0u64, |n, page| n.checked_add(f(page)))
        };
        let extracted_bytes = sum(|page| page.extracted_bytes)?;
        let lines = sum(|page| page.lines)?;
        let matching_lines = sum(|page| page.matching_lines)?;
        let occurrences = sum(|page| page.occurrences)?;
        let text_pages = output.pages.iter().filter(|page| page.has_text).count();
        let returned_passages = output.passages.len();
        Some((
            Self {
                document,
                bytes,
                page_count: output.page_count,
                pages: output.pages,
                extracted_bytes,
                text_pages,
                pages_without_text: output.page_count - text_pages,
                lines,
                matching_lines,
                occurrences,
                returned_passages,
            },
            output.passages,
        ))
    }
}

impl PdfSearchReport {
    pub(crate) fn new(
        query: &str,
        sources: Vec<PdfCoverage>,
        passages: Vec<PdfWitness>,
    ) -> Option<Self> {
        let sum =
            |f: fn(&PdfCoverage) -> u64| sources.iter().try_fold(0u64, |n, s| n.checked_add(f(s)));
        let pages = sources.iter().map(|s| s.page_count).sum::<usize>();
        let text_pages = sources.iter().map(|s| s.text_pages).sum::<usize>();
        let total_bytes = sum(|s| s.bytes)?;
        let extracted_bytes = sum(|s| s.extracted_bytes)?;
        let total_lines = sum(|s| s.lines)?;
        let matching_lines = sum(|s| s.matching_lines)?;
        let occurrences = sum(|s| s.occurrences)?;
        let truncated = matching_lines > passages.len() as u64;
        Some(Self {
            query: query.into(),
            sources,
            passages,
            total_bytes,
            total_pages: pages,
            text_pages,
            pages_without_text: pages.checked_sub(text_pages)?,
            extracted_bytes,
            total_lines,
            matching_lines,
            occurrences,
            complete: true,
            truncated,
        })
    }

    pub(crate) fn validate(&self, documents: &[PdfDocument], query: &str, limit: usize) -> bool {
        (1..=MAX_PASSAGES).contains(&limit) && self.validate_quota(documents, query, limit)
    }

    // Complete page coverage is required even if another reader consumed
    // all available passages before this part of a mixed search.
    pub(crate) fn validate_quota(&self, documents: &[PdfDocument], query: &str, limit: usize) -> bool {
        if !valid_query(query)
            || self.query != query
            || !self.complete
            || !(1..=MAX_SOURCES).contains(&documents.len())
            || self.sources.len() != documents.len()
            || limit > MAX_PASSAGES
            || self.passages.len() > limit
        {
            return false;
        }
        let mut cursor = 0;
        let mut remaining = limit;
        let mut total_bytes = 0u64;
        let mut total_pages = 0usize;
        let mut text_pages = 0usize;
        let mut totals = [0u64; 4];
        for (index, (source, document)) in self.sources.iter().zip(documents).enumerate() {
            if &source.document != document
                || source.bytes == 0
                || source.bytes > MAX_SOURCE_BYTES
                || source.pages.len() != source.page_count
                || !(1..=MAX_PAGES).contains(&source.page_count)
                || source.extracted_bytes > MAX_EXTRACTED_SOURCE_BYTES
            {
                return false;
            }
            let mut source_totals = [0u64; 4];
            let mut has_text = 0;
            let start = cursor;
            for (i, page) in source.pages.iter().enumerate() {
                if page.page != i + 1 || !validate_page(page, query) {
                    return false;
                }
                let count = remaining.min(page.matching_lines as usize);
                if page.returned_passages != count || cursor + count > self.passages.len() {
                    return false;
                }
                let mut previous = 0;
                let mut observed = 0u64;
                for witness in &self.passages[cursor..cursor + count] {
                    let p = &witness.passage;
                    if witness.source_index != index
                        || p.line <= previous
                        || !validate_passage(p, page, query)
                    {
                        return false;
                    }
                    previous = p.line;
                    observed += p.line_occurrences;
                }
                if observed > page.occurrences
                    || page.occurrences - observed < page.matching_lines - count as u64
                    || count as u64 == page.matching_lines && observed != page.occurrences
                {
                    return false;
                }
                for (total, value) in source_totals.iter_mut().zip([
                    page.extracted_bytes,
                    page.lines,
                    page.matching_lines,
                    page.occurrences,
                ]) {
                    *total += value;
                }
                if page.has_text {
                    has_text += 1;
                }
                cursor += count;
                remaining -= count;
            }
            if source_totals
                != [
                    source.extracted_bytes,
                    source.lines,
                    source.matching_lines,
                    source.occurrences,
                ]
                || source.text_pages != has_text
                || source.pages_without_text != source.page_count - has_text
                || source.returned_passages != cursor - start
            {
                return false;
            }
            total_bytes += source.bytes;
            total_pages += source.page_count;
            text_pages += has_text;
            for (total, value) in totals.iter_mut().zip(source_totals) {
                *total += value;
            }
        }
        cursor == self.passages.len()
            && total_bytes <= MAX_SCOPE_BYTES
            && total_pages <= MAX_SCOPE_PAGES
            && total_bytes == self.total_bytes
            && total_pages == self.total_pages
            && text_pages == self.text_pages
            && total_pages - text_pages == self.pages_without_text
            && totals
                == [
                    self.extracted_bytes,
                    self.total_lines,
                    self.matching_lines,
                    self.occurrences,
                ]
            && self.truncated == (self.matching_lines > self.passages.len() as u64)
    }

    pub(crate) fn review(&self, index: usize) -> Vec<ReviewPage> {
        self.sources[index]
            .pages
            .iter()
            .filter(|page| page.returned_passages > 0)
            .map(|page| ReviewPage {
                page: page.page,
                limit: page.returned_passages,
            })
            .collect()
    }

    pub(crate) fn verify_review(&self, index: usize, output: &PdfOutput) -> bool {
        let source = &self.sources[index];
        output.version == source.document.source.version
            && output.page_count == source.page_count
            && output.pages.iter().eq(source
                .pages
                .iter()
                .filter(|page| page.returned_passages > 0))
            && output.passages.iter().eq(self
                .passages
                .iter()
                .filter(|p| p.source_index == index)
                .map(|p| &p.passage))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn report_and_review_require_exact_ordered_page_witnesses() {
        let version = "a".repeat(64);
        let document = PdfDocument {
            source: SourceRef {
                id: "fixture".into(),
                version: version.clone(),
                acl_revision: 1,
            },
            format: PdfFormat::Pdf,
        };
        let page = PageCoverage {
            page: 1, text_sha256: "b".repeat(64), has_text: true,
            extracted_bytes: 13, lines: 1, matching_lines: 1,
            occurrences: 2, returned_passages: 1,
        };
        let blank = PageCoverage {
            page: 2, text_sha256: "c".repeat(64), has_text: false,
            extracted_bytes: 0, lines: 0, matching_lines: 0,
            occurrences: 0, returned_passages: 0,
        };
        let passage = PagePassage {
            page: 1, line: 1, line_bytes: 13, quote_start_byte: 0,
            match_start_byte: 0, line_occurrences: 2, quote: "budget budget".into(),
        };
        let scanned = PdfOutput {version: version.clone(), page_count: 2,
            pages: vec![page.clone(),blank],passages: vec![passage.clone()]};
        let (coverage,_) = PdfCoverage::from_output(document.clone(), 1024, scanned).unwrap();
        let report = PdfSearchReport::new("budget", vec![coverage],
            vec![PdfWitness{source_index:0,passage:passage.clone()}]).unwrap();
        let scope = &[document];
        assert!(report.validate(scope, "budget", 1));
        assert_eq!(report.review(0)[0].page,1);
        let review = PdfOutput {version,page_count:2,pages:vec![page],passages:vec![passage]};
        assert!(report.verify_review(0,&review));
        let mut changed = review.clone();
        changed.pages[0].text_sha256 = "d".repeat(64);
        assert!(!report.verify_review(0,&changed));
        changed = review.clone();
        changed.passages[0].quote = "budget rather".into();
        assert!(!report.verify_review(0,&changed));
        changed = review;
        changed.page_count = 1;
        assert!(!report.verify_review(0,&changed));
        let mut forged = report.clone();
        forged.sources[0].pages.swap(0,1);
        assert!(!forged.validate(scope,"budget",1));
        forged = report.clone();
        forged.passages[0].passage.match_start_byte = 1;
        assert!(!forged.validate(scope,"budget",1));
        forged = report;
        forged.sources[0].pages[0].occurrences = 3;
        assert!(!forged.validate(scope,"budget",1));
    }
}
