//! Accept a single, bounded browser canvas export. The renderer supplies
//! neither an output path nor an executable format or external resource.
use super::Result;
use base64::{engine::general_purpose::STANDARD, Engine};
use png::{BitDepth, ColorType, DecodeOptions, Decoder, Limits};
use std::io::Cursor;

const ENCODED: usize = 25 * 1024 * 1024;
pub(super) const OUTPUT: usize = ENCODED / 4 * 3;
const INVALID: &str = "studio_image";

pub(super) fn decode(payload: &str) -> Result<Vec<u8>> {
    if payload.len() > ENCODED {
        return Err("studio_image_limit");
    }
    let bytes = STANDARD.decode(payload).map_err(|_| INVALID)?;
    if !valid(&bytes) {
        return Err(INVALID);
    }
    Ok(bytes)
}

// Keep normal browser colour and resolution chunks. Reject animation,
// embedded text, unknown extensions and any payload following IEND. The
// decoder below checks the actual image, checksums and PNG chunk order.
pub(super) fn canvas_chunks(bytes: &[u8]) -> bool {
    let Some(mut rest) = bytes.strip_prefix(b"\x89PNG\r\n\x1a\n") else {
        return false;
    };
    let mut metadata = 0;
    for _ in 0..8192 {
        if rest.len() < 12 {
            return false;
        }
        let len = u32::from_be_bytes(rest[..4].try_into().unwrap()) as usize;
        if len > rest.len() - 12 {
            return false;
        }
        match &rest[4..8] {
            b"IHDR" | b"IDAT" => {}
            b"IEND" => return len == 0 && rest.len() == 12,
            b"sRGB" | b"gAMA" | b"cHRM" | b"pHYs" | b"iCCP" | b"iDOT" => {
                metadata += len;
                if metadata > 128 * 1024 {
                    return false;
                }
            }
            _ => return false,
        }
        rest = &rest[len + 12..];
    }
    false
}

fn canvas_size(width: u32, height: u32) -> bool {
    // Uploaded images and crops have arbitrary aspect ratios. Bound the
    // decoded work independently of compression and the encoded byte cap.
    (1..=8192).contains(&width) && (1..=8192).contains(&height) && width * height <= 16_777_216
}

pub(super) fn valid(bytes: &[u8]) -> bool {
    if bytes.len() > OUTPUT || !canvas_chunks(bytes) {
        return false;
    }
    let mut options = DecodeOptions::default();
    options.set_ignore_checksums(false);
    options.set_skip_ancillary_crc_failures(false);
    let mut decoder = Decoder::new_with_options(Cursor::new(bytes), options);
    decoder.set_limits(Limits {
        bytes: 2 * 1024 * 1024,
    });
    let Ok(info) = decoder.read_header_info() else {
        return false;
    };
    let (width, height) = (info.width, info.height);
    if !canvas_size(width, height)
        || info.color_type != ColorType::Rgba
        || info.bit_depth != BitDepth::Eight
        || info.interlaced
    {
        return false;
    }
    // Validate every row without creating another full-size bitmap.
    let Ok(mut reader) = decoder.read_info() else {
        return false;
    };
    for _ in 0..height {
        if !matches!(reader.next_row(), Ok(Some(row)) if row.data().len()==width as usize*4) {
            return false;
        }
    }
    matches!(reader.next_row(), Ok(None)) && reader.finish().is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::studio::{documents, tree};
    use serde_json::{json, Value};
    use sha2::{Digest, Sha256};
    use std::{
        fs,
        os::unix::fs::{symlink, MetadataExt},
        path::Path,
    };

    const ID: &str = "12345678123456781234567812345678";
    const VERSION: &str = "abcdef01abcdef01abcdef01abcdef01";

    fn canvas(width: u32, height: u32) -> Vec<u8> {
        let mut out = Vec::new();
        let mut encoder = png::Encoder::new(&mut out, width, height);
        encoder.set_color(ColorType::Rgba);
        encoder.set_depth(BitDepth::Eight);
        encoder.set_compression(png::Compression::Fast);
        encoder.set_filter(png::Filter::NoFilter);
        let mut writer = encoder.write_header().unwrap();
        writer
            .write_image_data(&vec![90; (width * height * 4) as usize])
            .unwrap();
        writer.finish().unwrap();
        out
    }

    #[test]
    fn only_bounded_canvas_exports_are_accepted() {
        for (w, h) in [(2000, 2000), (2400, 1600), (1600, 2000), (2800, 1600)] {
            assert!(canvas_size(w, h));
        }
        for encoded in ["", "/w", "data:image/png;base64,AAAA", "AQI= ", "PHN2Zy8+"] {
            assert_eq!(decode(encoded).unwrap_err(), INVALID);
        }
        assert_eq!(
            decode(&"A".repeat(ENCODED + 1)).unwrap_err(),
            "studio_image_limit"
        );
        assert!(valid(&canvas(13, 7)));
        assert!(canvas_size(4096, 4096));
        for (w, h) in [(0, 12), (9000, 5), (4096, 4097), (u32::MAX, 2)] {
            assert!(!canvas_size(w, h));
        }
        let png = canvas(1600, 2000);
        assert!(valid(&png));
        assert!(!valid(&png[..png.len() - 1]));
        let mut trailing = png.clone();
        trailing.extend_from_slice(&png);
        assert!(!valid(&trailing));
        let mut corrupted = png.clone();
        let idat = png.windows(4).position(|s| s == b"IDAT").unwrap();
        corrupted[idat + 10] ^= 0x40;
        assert!(!valid(&corrupted));
        for tag in [b"tEXt", b"acTL", b"eXIf"] {
            corrupted[idat..idat + 4].copy_from_slice(tag);
            assert!(!canvas_chunks(&corrupted));
        }
    }

    #[test]
    fn private_receipt_binds_name_bytes_version_and_file_type() {
        let tmp = tree::Scratch::new(Path::new("/private/tmp")).unwrap();
        let root = tmp.0.join("documents");
        let png = canvas(1600, 2000);
        let request = json!({"op":"write_image","id":ID,"version":VERSION,
            "title":"../../איור.png","png":STANDARD.encode(&png)});
        for (field, value) in [
            ("id", json!("../outside")),
            ("version", json!("../outside")),
            ("path", json!("../outside")),
            ("format", json!("svg")),
            ("title", json!("")),
            ("png", json!("not png")),
        ] {
            let mut bad = request.clone();
            bad[field] = value;
            assert!(documents::handle(&root, &bad).is_err(), "{field}");
        }
        assert!(!root.exists());
        let saved = documents::handle(&root, &request).unwrap();
        assert_eq!(saved["name"], "איור.png");
        assert_eq!(saved["hash"], format!("{:x}", Sha256::digest(&png)));
        assert_eq!(saved["bytes"], png.len());
        let folder = root.join(ID).join(VERSION);
        let path = folder.join("איור.png");
        assert_eq!(fs::read(&path).unwrap(), png);
        assert_eq!(folder.metadata().unwrap().mode() & 0o077, 0);
        assert_eq!(path.metadata().unwrap().mode() & 0o077, 0);
        assert_eq!(
            documents::handle(&root, &request).unwrap_err(),
            "studio_exists"
        );
        let check = json!({"op":"verify_image","id":ID,"version":VERSION,"hash":saved["hash"]});
        let matches = |q: &Value| documents::handle(&root, q).unwrap()["matches"] == true;
        assert!(matches(&check));
        for (field, value) in [
            ("op", json!("verify_document")),
            ("hash", json!("0".repeat(64))),
            ("version", json!(ID)),
            ("id", json!(VERSION)),
        ] {
            let mut bad = check.clone();
            bad[field] = value;
            assert!(!matches(&bad));
        }
        let link = folder.join("copy");
        fs::hard_link(&path, &link).unwrap();
        assert!(!matches(&check));
        fs::remove_file(&link).unwrap();
        fs::rename(&path, &link).unwrap();
        symlink(&link, &path).unwrap();
        assert!(!matches(&check));
        fs::remove_file(&path).unwrap();
        fs::rename(&link, &path).unwrap();
        assert!(matches(&check));
        fs::write(&path, b"changed").unwrap();
        assert!(!matches(&check));
        // A failed verification stops before Finder can be launched.
        let mut reveal = check;
        reveal["op"] = json!("reveal_image");
        assert!(!matches(&reveal));
    }
}
