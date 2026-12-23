//! Text only. Fixed offline readers see one byte stream, never a user path.
use super::{Reply, Result};
use serde_json::{json, Value};
use std::{
    fs,
    io::{self, Read, Write},
    mem::{size_of, MaybeUninit},
    os::{
        fd::AsRawFd,
        unix::process::{CommandExt, ExitStatusExt},
    },
    process::{Command, Stdio},
    sync::Mutex,
    time::{Duration, Instant},
};

const MIB: usize = 1024 * 1024;
const INPUT: usize = 12 * MIB;
const EMPTY: &str = "studio_read_empty";
const LIMIT: &str = "studio_read_limit";
const LOCKED: &str = "studio_read_locked";
const INVALID: &str = "studio_read_invalid";
const UNAVAILABLE: &str = "studio_read_unavailable";
const OFFICE: &str = include_str!("../../../scripts/read-office.py");
const DOCX: &str = concat!(
    include_str!("../../../scripts/read-office.py"),
    "\n",
    include_str!("../../../scripts/extract-docx.py")
);
// Use the Command Line Tools interpreter behind /usr/bin/python3 directly.
// Its launcher would need developer-tool discovery outside the sandbox.
const PYTHON: &str = concat!(
    "/Library/Developer/CommandLineTools/Library/Frameworks/Python3.framework/",
    "Versions/Current/Resources/Python.app/Contents/MacOS/Python",
);
const INFO: &str = "/opt/homebrew/bin/pdfinfo";
const TEXT: &str = "/opt/homebrew/bin/pdftotext";
const RASTER: &str = "/opt/homebrew/bin/pdftoppm";
const OCR_PAGES: usize = 6;
static SLOT: Mutex<()> = Mutex::new(());
const PROFILE: &str = r#"(version 1)
(deny default)
(allow process-exec (literal (param "EXEC")))
(allow file-read* (literal (param "EXEC")) (subpath "/usr/lib") (subpath "/System/Library")
   (literal "/dev/null") (literal "/dev/urandom") (literal "/dev/random")
   (subpath "/Library/Developer/CommandLineTools/Library/Frameworks/Python3.framework")
   (regex #"^/opt/homebrew/Cellar/[^/]+/[^/]+/(lib/|share/poppler/)"))
(allow sysctl-read)
(allow process-info* (target self))
(allow file-read-metadata (subpath "/opt/homebrew/opt") (subpath "/opt/homebrew/Cellar"))
(allow file-read* (literal "/"))
"#;

fn decode(data: &str) -> Result<Vec<u8>> {
    if data.len() > INPUT / 3 * 4 {
        return Err(LIMIT);
    }
    let body = data.trim_end_matches('=');
    if body.is_empty() || !data.len().is_multiple_of(4) || data.len() - body.len() > 2 {
        return Err(INVALID);
    }
    let mut out = Vec::with_capacity(data.len() / 4 * 3);
    let (mut bits, mut value) = (0, 0u16);
    for c in body.bytes() {
        let part = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return Err(INVALID),
        };
        value = (value << 6) | u16::from(part);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((value >> bits) as u8)
        }
    }
    if value & ((1 << bits) - 1) != 0 {
        return Err(INVALID);
    }
    Ok(out)
}

pub(super) fn nonblocking(pipe: &impl AsRawFd) -> Result<()> {
    // SAFETY: a live, owned child pipe.
    if unsafe { libc::fcntl(pipe.as_raw_fd(), libc::F_SETFL, libc::O_NONBLOCK) } < 0 {
        return Err(UNAVAILABLE);
    }
    Ok(())
}

pub(super) fn drain(pipe: &mut impl Read, output: &mut Vec<u8>, limit: usize) -> Result<()> {
    let mut buf = [0; 16384];
    loop {
        match pipe.read(&mut buf) {
            Ok(0) => return Ok(()),
            Ok(n) if output.len() + n <= limit => output.extend_from_slice(&buf[..n]),
            Ok(_) => return Err(LIMIT),
            Err(e) if e.kind() == io::ErrorKind::WouldBlock => return Ok(()),
            Err(_) => return Err(UNAVAILABLE),
        }
    }
}

pub(super) fn resident(pid: u32) -> Option<u64> {
    let mut task = MaybeUninit::<libc::proc_taskinfo>::uninit();
    let n = size_of::<libc::proc_taskinfo>() as i32;
    // SAFETY: task has precisely the layout requested and is only read
    // after the kernel fills all bytes. Only query this process's child.
    unsafe {
        if libc::proc_pidinfo(
            pid as i32,
            libc::PROC_PIDTASKINFO,
            0,
            task.as_mut_ptr().cast(),
            n,
        ) != n
        {
            return None;
        }
        Some(task.assume_init().pti_resident_size)
    }
}

pub(super) struct ReaderLimits {
    pub cpu_seconds: u64,
    pub file_size: u64,
    pub resident_bytes: u64,
    pub output_bytes: usize,
    pub normal_pressure: bool,
}

fn run(tool: &str, args: &[&str], raw: &[u8], deadline: Instant) -> Result<Vec<u8>> {
    let path = fs::canonicalize(tool).map_err(|_| UNAVAILABLE)?;
    if !path.starts_with(if tool == PYTHON {
        "/Library/Developer/CommandLineTools/Library/Frameworks/Python3.framework"
    } else {
        "/opt/homebrew/Cellar/poppler"
    }) {
        return Err(UNAVAILABLE);
    }
    let limits = ReaderLimits {
        cpu_seconds: 5,
        file_size: 0,
        resident_bytes: 256 * MIB as u64,
        output_bytes: match tool {
            INFO => 128 * 1024,
            RASTER => 8 * MIB,
            _ => MIB + 1,
        },
        normal_pressure: false,
    };
    run_reader(
        &path,
        args,
        raw,
        deadline,
        PROFILE,
        &[],
        limits,
        tool == PYTHON,
    )
}

pub(super) fn run_reader(
    path: &std::path::Path,
    args: &[&str],
    mut raw: &[u8],
    deadline: Instant,
    profile: &str,
    parameters: &[String],
    limits: ReaderLimits,
    python: bool,
) -> Result<Vec<u8>> {
    let exe = path.to_str().ok_or(UNAVAILABLE)?;
    let mut cmd = Command::new("/usr/bin/sandbox-exec");
    cmd.current_dir("/")
        .env_clear()
        .env("HOME", "/nonexistent")
        .env("TMPDIR", "/nonexistent")
        .env("LANG", "C")
        .args(["-D", &format!("EXEC={exe}")])
        .args(parameters)
        .args(["-p", profile, exe])
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    // SAFETY: child only, no allocations, only async-signal-safe syscalls.
    unsafe {
        let cpu = limits.cpu_seconds;
        let fsize = limits.file_size;
        cmd.pre_exec(move || {
            for (key, max) in [
                (libc::RLIMIT_CPU, cpu),
                (libc::RLIMIT_NOFILE, 64),
                (libc::RLIMIT_CORE, 0),
                (libc::RLIMIT_FSIZE, fsize),
            ] {
                if libc::setrlimit(
                    key,
                    &libc::rlimit {
                        rlim_cur: max,
                        rlim_max: max,
                    },
                ) != 0
                {
                    return Err(io::Error::last_os_error());
                }
            }
            Ok(())
        });
    }
    let mut child = cmd.spawn().map_err(|_| UNAVAILABLE)?;
    let result = (|| {
        let mut out = child.stdout.take().ok_or(UNAVAILABLE)?;
        let mut err = child.stderr.take().ok_or(UNAVAILABLE)?;
        nonblocking(&out)?;
        nonblocking(&err)?;
        nonblocking(child.stdin.as_ref().ok_or(UNAVAILABLE)?)?;
        let mut bytes = Vec::new();
        let mut errors = Vec::new();
        let mut unreadable = 0;
        let cap = limits.output_bytes;
        let mut pressure_check = Instant::now();
        loop {
            if Instant::now() >= deadline {
                return Err(LIMIT);
            }
            if limits.normal_pressure && pressure_check.elapsed() >= Duration::from_millis(100) {
                if super::capabilities::hardware()["memoryPressure"] != "normal" {
                    return Err(LIMIT);
                }
                pressure_check = Instant::now();
            }
            let mut wrote = false;
            if let Some(input) = child.stdin.as_mut() {
                match input.write(raw) {
                    Ok(0) => return Err(UNAVAILABLE),
                    Ok(n) => {
                        raw = &raw[n..];
                        wrote = true;
                    }
                    Err(e) if e.kind() == io::ErrorKind::BrokenPipe => {
                        child.stdin.take();
                    }
                    Err(e) if e.kind() == io::ErrorKind::WouldBlock => {}
                    Err(_) => return Err(UNAVAILABLE),
                }
                if raw.is_empty() {
                    child.stdin.take();
                }
            }
            drain(&mut out, &mut bytes, cap)?;
            drain(&mut err, &mut errors, 64 * 1024)?;
            if let Some(status) = child.try_wait().map_err(|_| UNAVAILABLE)? {
                drain(&mut out, &mut bytes, cap)?;
                drain(&mut err, &mut errors, 64 * 1024)?;
                let diagnostic = String::from_utf8_lossy(&errors);
                if status.signal() == Some(libc::SIGXCPU) || status.code() == Some(21) {
                    return Err(LIMIT);
                }
                if status.code() == Some(22) || diagnostic.contains("Incorrect password") {
                    return Err(LOCKED);
                }
                if diagnostic.starts_with("sandbox-exec:")
                    || diagnostic.contains("dyld[")
                    || python && !status.success() && status.code() != Some(20)
                {
                    return Err(UNAVAILABLE);
                }
                if !raw.is_empty() || !status.success() || !errors.is_empty() {
                    return Err(INVALID);
                }
                return Ok(bytes);
            }
            match resident(child.id()) {
                Some(rss) if rss > limits.resident_bytes => return Err(LIMIT),
                Some(_) => unreadable = 0,
                None if unreadable >= 4 => return Err(UNAVAILABLE),
                None => unreadable += 1,
            }
            if !wrote {
                std::thread::sleep(Duration::from_millis(2))
            }
        }
    })();
    if result.is_err() {
        let _ = child.kill();
        let _ = child.wait();
    }
    result
}

fn pdf(raw: &[u8], deadline: Instant) -> Result<Vec<u8>> {
    if !raw.starts_with(b"%PDF-") || !raw.trim_ascii_end().ends_with(b"%%EOF") {
        return Err(INVALID);
    }
    let info = run(INFO, &["-enc", "UTF-8", "-"], raw, deadline)?;
    let metadata = std::str::from_utf8(&info).map_err(|_| INVALID)?;
    let field = |prefix: &str| -> Result<&str> {
        let mut rows = metadata
            .lines()
            .filter_map(|line| line.strip_prefix(prefix));
        let value = rows.next().ok_or(INVALID)?.trim();
        if rows.next().is_some() {
            return Err(INVALID);
        }
        Ok(value)
    };
    if field("Encrypted:")? != "no" {
        return Err(LOCKED);
    }
    let pages = field("Pages:")?.parse::<usize>().map_err(|_| INVALID)?;
    if pages > 2048 {
        return Err(LIMIT);
    }
    if pages == 0 {
        return Err(INVALID);
    }
    let mut bytes = run(
        TEXT,
        &["-layout", "-eol", "unix", "-enc", "UTF-8", "-", "-"],
        raw,
        deadline,
    )?;
    if bytes.pop() != Some(12) || bytes.iter().filter(|&&c| c == 12).count() + 1 != pages {
        return Err(INVALID);
    }
    Ok(bytes)
}

// Poppler wraps Hebrew and Latin text in direction overrides. Preserve
// logical order and keep adjacent words distinct across those boundaries.
fn plain(text: &str) -> String {
    let mut result = String::with_capacity(text.len());
    let mut boundary = false;
    for c in text.chars() {
        if matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}') {
            boundary = true;
            continue;
        }
        if boundary && c.is_alphanumeric() && result.ends_with(char::is_alphanumeric) {
            result.push(' ');
        }
        boundary = false;
        result.push(c);
    }
    result
}

fn readable(text: &str) -> bool {
    text.chars().any(|c| {
        !c.is_whitespace()
            && !matches!(c,'\u{200b}'..='\u{200f}'|'\u{202a}'..='\u{202e}'|'\u{feff}')
    })
}

fn clean_text(text: &str) -> bool {
    !text.chars().any(|c| {
        (c.is_control() && !matches!(c, '\r' | '\n' | '\t')) || matches!(c, '\u{fffe}' | '\u{ffff}')
    })
}

// Text-layer pages retain their original extraction. Rasterize only pages
// without readable text, one page at a time through the byte-only sandbox.
// Any unrecognized, failed or unattempted page retains its original slot.
fn pdf_ocr(raw: &[u8], sections: &mut [String], table_read: &mut Option<Value>) -> Option<Value> {
    let blank: Vec<_> = sections
        .iter()
        .enumerate()
        .filter_map(|(i, text)| (!readable(text)).then_some(i))
        .collect();
    if blank.is_empty() {
        return None;
    }
    let deadline = Instant::now() + Duration::from_secs(45);
    let mut bytes =
        sections.iter().map(String::len).sum::<usize>() + sections.len().saturating_sub(1);
    let mut attempted = Vec::new();
    let mut recognized = Vec::new();
    let scanner = super::scan_table::helper();
    let mut table_rasters = Vec::new();
    for &i in blank.iter().take(OCR_PAGES) {
        if Instant::now() >= deadline {
            break;
        }
        let page = (i + 1).to_string();
        attempted.push(i + 1);
        let Ok(raster) = run(
            RASTER,
            &[
                "-f",
                &page,
                "-l",
                &page,
                "-singlefile",
                "-scale-to",
                "2200",
                "-gray",
                "-png",
                "-hide-annotations",
                "-",
            ],
            raw,
            deadline,
        ) else {
            continue;
        };
        let Ok(text) = super::vision::raster_text(&raster) else {
            continue;
        };
        let text = plain(text.trim_matches('\n'));
        if Instant::now() >= deadline || !readable(&text) || !clean_text(&text) {
            continue;
        }
        let next = bytes - sections[i].len() + text.len();
        if next > MIB {
            break;
        }
        bytes = next;
        sections[i] = text;
        recognized.push(i + 1);
        if scanner.is_some() && table_rasters.len() < 3 {
            table_rasters.push((i + 1, raster));
        }
    }
    if let Some(scanner) = scanner {
        let deadline = Instant::now() + Duration::from_secs(15);
        let mut tables = Vec::new();
        let mut scanned = Vec::new();
        let mut limited = table_rasters.len() < recognized.len();
        for (page, raster) in table_rasters {
            if tables.len() == 3 || Instant::now() >= deadline {
                limited = true;
                break;
            }
            let page_deadline = deadline.min(Instant::now() + Duration::from_secs(8));
            let Some(result) = super::scan_table::recognize(&scanner, &raster, page_deadline)
            else {
                limited = true;
                continue;
            };
            scanned.push(page);
            limited |= result.limited || tables.len() + result.tables.len() > 3;
            for mut table in result.tables.into_iter().take(3 - tables.len()) {
                table["page"] = json!(page);
                tables.push(table);
            }
        }
        if !scanned.is_empty() || limited {
            *table_read = Some(json!({"attemptedPages":scanned,"tables":tables,"limited":limited}));
        }
    }
    let missing: Vec<_> = blank
        .into_iter()
        .filter_map(|i| (!readable(&sections[i])).then_some(i + 1))
        .collect();
    Some(json!({"ocrPages":recognized,"attemptedPages":attempted,"noTextPages":missing}))
}

pub(super) fn read(format: &str, raw: &[u8]) -> Reply {
    let deadline = Instant::now() + Duration::from_secs(8);
    let (data, separator) = match format {
        "pdf" => (pdf(raw, deadline)?, '\u{c}'),
        // Modern encrypted Office packages use an OLE container.
        "docx" | "xlsx" | "pptx" if raw.starts_with(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1") => {
            let marker = b"E\0n\0c\0r\0y\0p\0t\0e\0d\0P\0a\0c\0k\0a\0g\0e\0";
            return Err(if raw.windows(marker.len()).any(|s| s == marker) {
                LOCKED
            } else {
                INVALID
            });
        }
        "docx" if raw.starts_with(b"PK\x03\x04") => {
            (run(PYTHON, &["-IBS", "-c", DOCX], raw, deadline)?, '\0')
        }
        "pptx" | "xlsx" if raw.starts_with(b"PK\x03\x04") => (
            run(PYTHON, &["-IBS", "-c", OFFICE, format], raw, deadline)?,
            '\0',
        ),
        _ => return Err(INVALID),
    };
    if data.len() > MIB {
        return Err(LIMIT);
    }
    let s = std::str::from_utf8(&data).map_err(|_| INVALID)?;
    let mut sections = Vec::new();
    let mut pptx_body_ends = Vec::new();
    for section in s.split(separator) {
        if format == "pptx" {
            if let Some((body, charts)) = section.split_once('\u{1}') {
                let mut body = plain(body.trim_matches('\n'));
                let charts = plain(charts.trim_matches('\n'));
                if !charts.starts_with("Saved chart 1 (") {
                    return Err(INVALID);
                }
                pptx_body_ends.push(Some(body.encode_utf16().count()));
                if !body.is_empty() {
                    body.push_str("\n\n");
                }
                body.push_str(&charts);
                sections.push(body);
                continue;
            }
        }
        pptx_body_ends.push(None);
        sections.push(plain(section.trim_matches('\n')));
    }
    if sections.len() > 16384 {
        return Err(LIMIT);
    }
    if sections.iter().map(String::len).sum::<usize>() + sections.len().saturating_sub(1) > MIB {
        return Err(LIMIT);
    }
    if sections.iter().any(|s| !clean_text(s)) {
        return Err(INVALID);
    }
    let mut table_read = None;
    let coverage = if format == "pdf" {
        pdf_ocr(raw, &mut sections, &mut table_read)
    } else {
        None
    };
    if !sections.iter().any(|s| readable(s)) {
        return Err(EMPTY);
    }
    let mut result = json!({"bytes":raw.len(),"sections":sections});
    if let Some(coverage) = coverage {
        result["pdfRead"] = coverage;
    }
    if let Some(table_read) = table_read {
        result["ocrTableRead"] = table_read;
    }
    if pptx_body_ends.iter().any(Option::is_some) {
        result["pptxBodyEnds"] = json!(pptx_body_ends);
    }
    Ok(result)
}

pub(super) fn extract(q: &Value) -> Reply {
    if q["op"] != "read_document" || !q.as_object().is_some_and(|o| o.len() == 3) {
        return Err(INVALID);
    }
    let format = q["format"]
        .as_str()
        .filter(|s| matches!(*s, "pdf" | "docx" | "xlsx" | "pptx"))
        .ok_or(INVALID)?;
    let _guard = SLOT.try_lock().map_err(|_| UNAVAILABLE)?;
    let raw = decode(q["data"].as_str().ok_or(INVALID)?)?;
    read(format, &raw)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn request_requires_canonical_base64_and_has_no_path_authority() {
        assert_eq!(decode("AQIDBA==").unwrap(), [1, 2, 3, 4]);
        assert_eq!(decode("+/8=").unwrap(), [251, 255]);
        for s in [
            "", "A", "AA", "AAA", "A===", "AB==", "AAC=", "AA=A", "AA\nA", "_-__",
        ] {
            assert_eq!(decode(s).unwrap_err(), INVALID);
        }
        assert_eq!(decode(&"A".repeat(INPUT / 3 * 4 + 4)).unwrap_err(), LIMIT);
        for q in [
            json!({"op":"read_document","path":"/","format":"pdf","data":"AQID"}),
            json!({"op":"read_document","format":"pdf","data":null}),
            json!({"op":"read_document","format":"doc","data":"AQID"}),
            json!({"op":"read_document","format":"docx","data":"AQID"}),
            json!({"op":"read_document","format":"pdf","data":"AQID"}),
        ] {
            assert_eq!(extract(&q).unwrap_err(), INVALID)
        }
    }

    // Use the isolated interpreter to build disposable Word archives.
    fn package(mode: &str) -> Vec<u8> {
        let fixture = r#"
import io,sys,zipfile
mode = sys.argv[1]
stream = io.BytesIO()
ns = 'http://schemas.openxmlformats.org/'
rel = ns+'officeDocument/2006/relationships/'
para = '<w:p><w:r><w:t>שלום 42</w:t></w:r><w:hyperlink><w:r><w:t> · Read</w:t></w:r></w:hyperlink></w:p>'
body = para+'<w:tbl><w:tr><w:tc>'+para+'</w:tc><w:tc><w:p><w:r><w:t>700.15</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'
if mode == 'empty': body = '<w:p><w:r><w:drawing/></w:r></w:p>'
if mode == 'large': body = '<w:p><w:r><w:t>'+'x'*1048577+'</w:t></w:r></w:p>'
if mode in ('styles', 'cycle', 'hidden'):
    body = '''<w:p>
    <w:r><w:rPr><w:vanish/></w:rPr><w:t>direct</w:t><w:tab/><w:br/></w:r>
    <w:r><w:rPr><w:rStyle w:val="Child"/></w:rPr><w:t>inherited</w:t></w:r></w:p>
    <w:p><w:pPr><w:rPr><w:vanish w:val="on"/></w:rPr></w:pPr><w:r><w:t>paragraph</w:t></w:r></w:p>
    <w:p><w:pPr><w:pStyle w:val="Omit"/></w:pPr><w:r><w:t>styled</w:t></w:r></w:p>'''
    if mode == 'styles':
        body += '''<w:p>
            <w:r><w:t>Visible</w:t></w:r>
            <w:r><w:rPr><w:vanish w:val="1"/></w:rPr><w:t>omitted</w:t></w:r>
            <w:r><w:rPr><w:rStyle w:val="Child"/><w:vanish w:val="0"/></w:rPr><w:t> 42</w:t></w:r>
            <w:r><w:rPr><w:vanish w:val="false"/></w:rPr><w:t> עברית</w:t></w:r>
            <w:r><w:rPr><w:vanish w:val="off"/></w:rPr><w:t>!</w:t></w:r>
            </w:p>'''
doc = '<w:document xmlns:w="'+ns+'wordprocessingml/2006/main"><w:body>'+body+'</w:body></w:document>'
if mode == 'dtd': doc = ('<!DOCTYPE x [<!ENTITY a "bad">]>'+doc).encode('utf-16')
with zipfile.ZipFile(stream, 'w', zipfile.ZIP_DEFLATED) as z:
    z.writestr('[Content_Types].xml','<Types xmlns="'+ns+'package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
    z.writestr('_rels/.rels','<Relationships xmlns="'+ns+'package/2006/relationships"><Relationship Id="first" Type="'+rel+'officeDocument" Target="word/document.xml"/></Relationships>')
    z.writestr('word/document.xml',doc)
    if mode in ('styles','cycle','hidden'):
        attrs = '<w:basedOn w:val="Child"/>' if mode=='cycle' else ''
        z.writestr('word/styles.xml','<w:styles xmlns:w="'+ns+'wordprocessingml/2006/main">'
            '<w:style w:type="character" w:styleId="Parent">'+attrs+'<w:rPr><w:vanish/></w:rPr></w:style>'
            '<w:style w:type="character" w:styleId="Child"><w:basedOn w:val="Parent"/></w:style>'
            '<w:style w:type="paragraph" w:styleId="Omit"><w:rPr><w:vanish/></w:rPr></w:style></w:styles>')
    if mode=='macro': z.writestr('word/vbaProject.bin','ignored')
    if mode=='escape': z.writestr('../outside','ignored')
    kind='hyperlink' if mode!='external' else 'attachedTemplate'
    z.writestr('word/_rels/document.xml.rels','<Relationships xmlns="'+ns+'package/2006/relationships"><Relationship Id="second" Type="'+rel+kind+'" TargetMode="External" Target="https://invalid.invalid/never-fetch"/></Relationships>')
sys.stdout.buffer.write(stream.getvalue())
"#;
        run(
            PYTHON,
            &["-IBS", "-c", fixture, mode],
            b"input",
            Instant::now() + Duration::from_secs(5),
        )
        .unwrap()
    }

    #[test]
    fn word_visibility_and_bounded_style_resolution() {
        let visible = read("docx", &package("styles")).unwrap();
        assert_eq!(visible["sections"], json!(["Visible 42 עברית!"]));
        assert_eq!(read("docx", &package("hidden")).unwrap_err(), EMPTY);
        assert_eq!(read("docx", &package("cycle")).unwrap_err(), INVALID);
    }

    fn office(kind: &str, mode: &str) -> Vec<u8> {
        let fixture = r#"
import io, sys, zipfile
fmt, mode = sys.argv[1:]
x = fmt == 'xlsx'
ns = 'http://schemas.openxmlformats.org/'
r = ns+'officeDocument/2006/relationships'
d = ns+'drawingml/2006/main'
pre, root, kind, node, item, part = (
  ('xl', 'workbook', 'spreadsheetml.sheet', 'sheets', 'sheet', 'worksheet') if x else
  ('ppt', 'presentation', 'presentationml.presentation', 'sldIdLst', 'sldId', 'slide'))
uri = ns+kind.split('.')[0]+'/2006/main'
target = pre+'/'+root+'.xml'
def relations(items):
    return '<Relationships xmlns="'+ns+'package/2006/relationships">'+''.join(
        f'<Relationship Id="r{i}" Type="{r}/{t}" Target="{p}"/>' for i,t,p in items)+'</Relationships>'
data = io.BytesIO()
with zipfile.ZipFile(data,'w',zipfile.ZIP_DEFLATED) as z:
    z.writestr('[Content_Types].xml', f'<Types xmlns="{ns}package/2006/content-types"><Override PartName="/{target}" ContentType="application/vnd.openxmlformats-officedocument.{kind}.main+xml"/></Types>')
    z.writestr('_rels/.rels',relations([(0,'officeDocument',target)]))
    hidden = 'state="veryHidden"' if x else ''
    z.writestr(target, f'<{root} xmlns="{uri}" xmlns:r="{r}"><{node}><{item} r:id="r2" name="שכר"/><{item} r:id="r1" name="Private" {hidden}/><{item} r:id="r3" name="Final"/></{node}></{root}>')
    def path(i):return f'{part}s/{part}{i}.xml'
    links = relations([(i,part,path(i)) for i in range(1,4)])
    if mode=='external':links=links.replace('Id="r2"', 'Id="r2" TargetMode="External"')
    z.writestr(pre+'/_rels/'+root+'.xml.rels',links)
    if mode=='macro':z.writestr(pre+'/vbaProject.bin',b'bad')
    if mode=='traversal':z.writestr('../escape',b'bad')
    if x:
        text = 'x'*20000 if mode=='large' else 'שלום'
        if mode=='escapes':
            text = 'Literal _x005F_x0041_ overlap _x005F_x005F_x0041_ NUL-token _x005F_x0000_ valid _xD83D__xDE00_ _x0009__x000A_ _X0041_ _x00ZZ_'
        if mode in ('nul_escape','control_escape','lone_high','lone_low','invalid_noncharacter'):
            text = {'nul_escape':'_x0000_','control_escape':'_x0001_','lone_high':'_xD83D_',
                    'lone_low':'_xDE00_','invalid_noncharacter':'_xFFFF_'}[mode]
        z.writestr('xl/sharedStrings.xml', f'<sst xmlns="{uri}"><si><r><t>{text}</t></r><r><t>!</t></r></si></sst>')
    for i in range(1,4):
        if x:
            cells='<c t="s" r="A1"><v>0</v></c><c r="B1"><f>NEVER_EXECUTE()</f><v>27</v></c><c r="C1"><v>Secret</v></c><c r="F1"><f>NEVER_EXECUTE()</f></c>'
            if mode=='escapes':
                cells='<c t="s" r="A1"><v>0</v></c><c t="str" r="B1"><f>NEVER_EXECUTE()</f><v>_x005F_x0041_</v></c><c t="inlineStr" r="D1"><is><r><t>_x005F_x000A_</t></r><r><t>_x0041_</t></r></is></c>'
            if mode=='large':cells='<c t="s"><v>0</v></c>'*100
            if i!=2:cells='<c t="inlineStr"><is><t>End</t></is></c>'
            value=f'<worksheet xmlns="{uri}"><cols><col min="3" max="3" hidden="1"/></cols><sheetData><row>{cells}</row><row hidden="1"><c><v>Secret</v></c></row></sheetData></worksheet>'
        else:
            word=['Private','שקופית','End'][i-1]
            value=f'<sld show="{int(i!=1)}" xmlns="{uri}" xmlns:a="{d}"><cSld><spTree><sp><txBody><a:p><a:r><a:t>{word}</a:t></a:r><a:r><a:t> 12</a:t></a:r></a:p></txBody></sp></spTree></cSld></sld>'
        if mode=='dtd':value=('<!DOCTYPE bad [<!ENTITY evil "bad">]>'+value).encode('utf-16')
        z.writestr(pre+'/'+path(i),value)
sys.stdout.buffer.write(data.getvalue())
"#;
        run(
            PYTHON,
            &["-IBS", "-c", fixture, kind, mode],
            b"input",
            Instant::now() + Duration::from_secs(5),
        )
        .unwrap()
    }

    #[test]
    fn office_keeps_order_and_visible_values_without_formulas_or_external_targets() {
        let book = office("xlsx", "plain");
        let deck = office("pptx", "plain");
        assert_eq!(
            read("xlsx", &book).unwrap()["sections"],
            json!(["שכר\nA1: שלום!\tB1*: 27\tF1*: ", "", "Final\nA1: End"])
        );
        assert_eq!(
            read("pptx", &deck).unwrap()["sections"],
            json!(["שקופית 12", "", "End 12"])
        );
        assert_eq!(read("xlsx", &deck).unwrap_err(), INVALID);
        assert_eq!(read("pptx", &book).unwrap_err(), INVALID);
        assert_eq!(read("xlsx", &office("xlsx", "large")).unwrap_err(), LIMIT);
        for kind in ["pptx", "xlsx"] {
            for mode in ["external", "macro", "traversal", "dtd"] {
                assert_eq!(read(kind, &office(kind, mode)).unwrap_err(), INVALID);
            }
        }
    }

    #[test]
    fn worksheet_text_decodes_literal_escapes_once_and_refuses_unsafe_values() {
        assert_eq!(read("xlsx",&office("xlsx","escapes")).unwrap()["sections"],json!([
            "שכר\nA1: Literal _x0041_ overlap _x005F_x0041_ NUL-token _x0000_ valid 😀 \\t\\n _X0041_ _x00ZZ_!\tB1*: _x0041_\tD1: _x000A_A",
            "", "Final\nA1: End"
        ]));
        for mode in ["nul_escape","control_escape","lone_high","lone_low","invalid_noncharacter"] {
            assert_eq!(read("xlsx",&office("xlsx",mode)).unwrap_err(),INVALID,"{mode}");
        }
    }

    #[test]
    fn every_xml_member_read_is_bounded_before_inflation() {
        // Inspect calls to the real standard library decompressor in the
        // isolated test process. The production reader remains unchanged.
        let instrumented = format!(
            "{}\n{}\nif not inflations: sys.exit(21)",
            r#"
import zlib
original_decoder = zlib.decompressobj
inflations = 0
class Checked:
    def __init__(self, *args):
        self.inner = original_decoder(*args)
    def decompress(self, data, max_length=0):
        global inflations
        if not 0 < max_length <= 8 * 1024 * 1024 + 1:
            sys.exit(21)
        inflations += 1
        return self.inner.decompress(data, max_length)
    def flush(self, *unused):
        sys.exit(21)
    def __getattr__(self, key):
        return getattr(self.inner, key)
zlib.decompressobj = Checked
"#,
            DOCX
        );
        let data = package("ordinary");
        let extracted = run(
            PYTHON,
            &["-IBS", "-c", &instrumented],
            &data,
            Instant::now() + Duration::from_secs(5),
        )
        .unwrap();
        assert!(extracted.starts_with("שלום 42".as_bytes()));
        let mut altered = data;
        let at = altered.windows(4).position(|s| s == b"PK\x01\x02").unwrap();
        altered[at + 24..at + 28].copy_from_slice(&12u32.to_le_bytes());
        assert_eq!(read("docx", &altered).unwrap_err(), INVALID);
    }

    #[test]
    fn word_keeps_visible_text_and_table_cells_never_external_targets() {
        let raw = package("ordinary");
        assert_eq!(
            read("docx", &raw).unwrap(),
            json!({"bytes":raw.len(),
            "sections":["שלום 42 · Read","שלום 42 · Read\t700.15"]})
        );
        assert_eq!(read("docx", &raw[..raw.len() - 5]).unwrap_err(), INVALID);
        for (mode, reason) in [
            ("empty", EMPTY),
            ("macro", INVALID),
            ("escape", INVALID),
            ("external", INVALID),
            ("dtd", INVALID),
            ("large", LIMIT),
        ] {
            assert_eq!(read("docx", &package(mode)).unwrap_err(), reason, "{mode}")
        }
        let mut encrypted = raw.clone();
        let at = encrypted
            .windows(4)
            .position(|s| s == b"PK\x01\x02")
            .unwrap();
        encrypted[at + 8] |= 1;
        assert_eq!(read("docx", &encrypted).unwrap_err(), LOCKED);
        let mut oversized = raw;
        oversized[at + 24..at + 28].copy_from_slice(&u32::MAX.to_le_bytes());
        assert_eq!(read("docx", &oversized).unwrap_err(), LIMIT);
    }

    // Tiny PDF with a font map, an empty page and Hebrew drawn in visual
    // order. Explicit offsets prevent Poppler from needing recovery.
    fn pages(lines: &[&str]) -> Vec<u8> {
        let stream = |s: &str| format!("<< /Length {} >>\nstream\n{s}endstream", s.len());
        let refs = (0..lines.len())
            .map(|i| format!("{} 0 R", 5 + 2 * i))
            .collect::<Vec<_>>()
            .join(" ");
        let mut objects=vec![
            "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
            format!("<< /Type /Pages /Kids [{refs}] /Count {} >>",lines.len()),
            "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /ToUnicode 4 0 R >>".to_string(),
            stream("/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n1 begincodespacerange\n<00> <FF>\nendcodespacerange\n4 beginbfchar\n<41> <05E9>\n<42> <05DC>\n<43> <05D5>\n<44> <05DD>\nendbfchar\nendcmap\nCMapName currentdict /CMap defineresource pop\nend end\n")
        ];
        for (i, line) in lines.iter().enumerate() {
            objects.push(format!("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 400] /Resources << /Font << /F1 3 0 R >> >> /Contents {} 0 R >>",6+2*i));
            objects.push(stream(&format!("BT /F1 12 Tf 20 350 Td ({line}) Tj ET\n")));
        }
        let mut pdf = "%PDF-1.7\n".to_string();
        let count = objects.len() + 1;
        let mut index = format!("xref\n0 {count}\n0000000000 65535 f \n");
        for (i, obj) in objects.iter().enumerate() {
            index.push_str(&format!("{:010} 00000 n \n", pdf.len()));
            pdf.push_str(&format!("{} 0 obj\n{obj}\nendobj\n", i + 1));
        }
        let offset = pdf.len();
        pdf.push_str(&format!(
            "{index}trailer\n<< /Size {count} /Root 1 0 R >>\nstartxref\n{offset}\n%%EOF\n"
        ));
        pdf.into_bytes()
    }

    #[test]
    fn pdf_preserves_page_slots_and_hebrew_numbers() {
        let raw = pages(&["123 DCBA", "", "Final 42", ""]);
        assert_eq!(
            read("pdf", &raw).unwrap(),
            json!({"bytes":raw.len(),
            "sections":["שלום 123","","Final 42",""],
            "pdfRead":{"ocrPages":[],"attemptedPages":[2,4],"noTextPages":[2,4]}})
        );
        assert_eq!(read("pdf", &pages(&["", ""])).unwrap_err(), EMPTY);
        assert_eq!(read("pdf", b"%PDF-1.7\n%%EOF\n").unwrap_err(), INVALID);
        assert_eq!(read("pdf", &raw[..raw.len() - 6]).unwrap_err(), INVALID);
    }

    fn scanned_pdf() -> Vec<u8> {
        let png = include_bytes!("../../../tests/fixtures/vision.png");
        let decoder = png::Decoder::new(std::io::Cursor::new(png));
        let mut reader = decoder.read_info().unwrap();
        let mut rgba = vec![0; reader.output_buffer_size().unwrap()];
        let info = reader.next_frame(&mut rgba).unwrap();
        assert_eq!(info.color_type, png::ColorType::Rgba);
        let gray: Vec<u8> = rgba[..info.buffer_size()]
            .chunks_exact(4)
            .map(|p| {
                let luminance =
                    (u32::from(p[0]) * 77 + u32::from(p[1]) * 150 + u32::from(p[2]) * 29) / 256;
                ((luminance * u32::from(p[3]) + 255 * (255 - u32::from(p[3]))) / 255) as u8
            })
            .collect();
        let stream = |fields: &str, body: &[u8]| {
            let mut obj = format!("<< {fields} /Length {} >>\nstream\n", body.len()).into_bytes();
            obj.extend_from_slice(body);
            obj.extend_from_slice(b"\nendstream");
            obj
        };
        let objects=vec![
            b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(),
            b"<< /Type /Pages /Kids [3 0 R 5 0 R 8 0 R] /Count 3 >>".to_vec(),
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 400] /Resources << /Font << /F1 9 0 R >> >> /Contents 4 0 R >>".to_vec(),
            stream("",b"BT /F1 18 Tf 20 350 Td (Typed page 42) Tj ET"),
            format!("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {} {}] /Resources << /XObject << /Im0 7 0 R >> >> /Contents 6 0 R >>",info.width,info.height).into_bytes(),
            stream("",format!("q {} 0 0 {} 0 0 cm /Im0 Do Q",info.width,info.height).as_bytes()),
            stream(&format!("/Type /XObject /Subtype /Image /Width {} /Height {} /ColorSpace /DeviceGray /BitsPerComponent 8",info.width,info.height),&gray),
            b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 400] /Resources << >> /Contents 10 0 R >>".to_vec(),
            b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".to_vec(),
            stream("",b""),
        ];
        let mut pdf = b"%PDF-1.7\n".to_vec();
        let count = objects.len() + 1;
        let mut index = format!("xref\n0 {count}\n0000000000 65535 f \n");
        for (i, obj) in objects.iter().enumerate() {
            index.push_str(&format!("{:010} 00000 n \n", pdf.len()));
            pdf.extend_from_slice(format!("{} 0 obj\n", i + 1).as_bytes());
            pdf.extend_from_slice(obj);
            pdf.extend_from_slice(b"\nendobj\n");
        }
        let offset = pdf.len();
        pdf.extend_from_slice(
            format!(
                "{index}trailer\n<< /Size {count} /Root 1 0 R >>\nstartxref\n{offset}\n%%EOF\n"
            )
            .as_bytes(),
        );
        pdf
    }

    #[test]
    fn mixed_pdf_recognizes_scanned_bilingual_page_and_retains_physical_locations() {
        let raw = scanned_pdf();
        let result = read("pdf", &raw).unwrap();
        assert_eq!(result["sections"][0], "Typed page 42");
        let text = result["sections"][1].as_str().unwrap();
        assert!(text.contains("Local image reader"), "{result}");
        // Hebrew recognition needs the optional model compiled into the build.
        #[cfg(feature = "hebrew-ocr")]
        assert!(text.contains("בדיקה בעברית"), "{result}");
        assert_eq!(result["sections"][2], "");
        assert_eq!(
            result["pdfRead"],
            json!({"ocrPages":[2],"attemptedPages":[2,3],"noTextPages":[3]})
        );
    }

    #[test]
    fn pdf_ocr_budget_reports_unattempted_page_slots() {
        let raw = pages(&["Final 42", "", "", "", "", "", "", "", ""]);
        let result = read("pdf", &raw).unwrap();
        assert_eq!(result["sections"].as_array().unwrap().len(), 9);
        assert_eq!(result["sections"][0], "Final 42");
        assert_eq!(
            result["pdfRead"],
            json!({"ocrPages":[],"attemptedPages":[2,3,4,5,6,7],"noTextPages":[2,3,4,5,6,7,8,9]})
        );
    }

    #[test]
    #[ignore = "Developer verification only. Emits a synthetic mixed PDF for the real attachment workflow."]
    fn offline_scanned_pdf_fixture() {
        use base64::{engine::general_purpose::STANDARD, Engine};
        println!("\nSCANNED_PDF_FIXTURE={}", STANDARD.encode(scanned_pdf()));
    }

    #[test]
    #[ignore = "Developer verification only. Reads one JSON request via stdin, no paths."]
    fn offline_read_document_from_stdin() {
        let mut input = Vec::new();
        let cap = (INPUT / 3 * 4 + 4096) as u64;
        std::io::stdin()
            .take(cap + 1)
            .read_to_end(&mut input)
            .unwrap();
        assert!(input.len() as u64 <= cap);
        let q: Value = serde_json::from_slice(&input).unwrap();
        let result = extract(&q).unwrap_or_else(|e| json!({"error":e}));
        println!("\nREAD_DOCUMENT_RESULT={result}");
    }
}
