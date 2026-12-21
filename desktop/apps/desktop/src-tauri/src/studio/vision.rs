//! On-device image observations. The shell receives image bytes without
//! filenames and returns only a re-encoded thumbnail and read-only evidence.
use super::Reply;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::Value;
use std::sync::Mutex;

const MAX_BYTES: usize = 12 * 1024 * 1024;
const INVALID: &str = "studio_image_invalid";
const UNAVAILABLE: &str = "studio_image_unavailable";
const LIMIT: &str = "studio_image_limit";
static SLOT: Mutex<()> = Mutex::new(());

#[cfg(target_os = "macos")]
fn analyze(raw: &[u8]) -> Reply {
    unsafe extern "C" {
        fn souldex_image(
            input: *const u8,
            count: usize,
            output: *mut u8,
            capacity: usize,
            hebrew: *const u8,
            model_size: usize,
        ) -> i32;
    }
    #[cfg(not(feature = "hebrew-ocr"))]
    const HEBREW: &[u8] = &[];
    #[cfg(feature = "hebrew-ocr")]
    const HEBREW: &[u8] = include_bytes!("../../resources/ocr/heb.traineddata");
    let mut output = vec![0; 1024 * 1024];
    // SAFETY: both buffers stay owned and live for this synchronous call,
    // which retains no pointer and copies at most capacity bytes.
    let count = unsafe {
        souldex_image(
            raw.as_ptr(),
            raw.len(),
            output.as_mut_ptr(),
            output.len(),
            HEBREW.as_ptr(),
            HEBREW.len(),
        )
    };
    match count {
        -1 => Err(LIMIT),
        -2 => Err(UNAVAILABLE),
        n if n > 0 && n as usize <= output.len() => {
            let mut image: Value =
                serde_json::from_slice(&output[..n as usize]).map_err(|_| INVALID)?;
            image["bytes"] = Value::from(raw.len());
            Ok(image)
        }
        _ => Err(INVALID),
    }
}

#[cfg(not(target_os = "macos"))]
fn analyze(_: &[u8]) -> Reply {
    Err(UNAVAILABLE)
}

// Internal only: the document reader provides a bounded PNG raster from its
// isolated PDF decoder. Keep OCR serialized with the ordinary image reader.
pub(super) fn raster_text(raw: &[u8]) -> super::Result<String> {
    let observed = raster_observation(raw)?;
    observed["text"].as_str().map(str::to_owned).ok_or(INVALID)
}

pub(super) fn raster_observation(raw: &[u8]) -> Reply {
    if raw.is_empty() || raw.len() > MAX_BYTES || !raw.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err(INVALID);
    }
    let _guard = SLOT.try_lock().map_err(|_| UNAVAILABLE)?;
    analyze(raw)
}

pub(super) fn extract(q: &Value) -> Reply {
    if q["op"] != "read_image" || !q.as_object().is_some_and(|o| o.len() == 2) {
        return Err(INVALID);
    }
    let data = q["data"].as_str().ok_or(INVALID)?;
    if data.len() > MAX_BYTES / 3 * 4 {
        return Err(LIMIT);
    }
    let _guard = SLOT.try_lock().map_err(|_| UNAVAILABLE)?;
    let raw = STANDARD.decode(data).map_err(|_| INVALID)?;
    if !(raw.starts_with(b"\x89PNG\r\n\x1a\n")
        || raw.starts_with(b"\xff\xd8\xff")
        || raw.starts_with(b"RIFF") && raw.get(8..12) == Some(b"WEBP")
        || matches!(
            raw.get(4..12),
            Some(b"ftypheic" | b"ftypheix" | b"ftypmif1")
        ))
    {
        return Err(INVALID);
    }
    analyze(&raw)
}

#[cfg(all(test, target_os = "macos", feature = "hebrew-ocr"))]
mod tests {
    use super::*;
    use serde_json::json;
    use sha2::{Digest, Sha256};

    #[test]
    fn local_image_reader_extracts_bilingual_text_and_returns_only_a_preview() {
        let model = include_bytes!("../../resources/ocr/heb.traineddata");
        assert_eq!(
            format!("{:x}", Sha256::digest(model)),
            "11f9e43ab227f786352a50f75c94c2e9906f1baba86d93276da19da7ce0904db"
        );
        let png = include_bytes!("../../../tests/fixtures/vision.png");
        let q = json!({"op":"read_image","data":STANDARD.encode(png)});
        let result = extract(&q).unwrap();
        let text = result["text"].as_str().unwrap();
        assert_eq!(text, "Local image reader\nבדיקה בעברית");
        assert_eq!(result["width"], 846);
        assert_eq!(result["height"], 242);
        assert_eq!(result["bytes"], png.len());
        let thumb = STANDARD
            .decode(result["thumbnail"].as_str().unwrap())
            .unwrap();
        assert!(thumb.starts_with(b"\xff\xd8\xff") && thumb.len() <= 180 * 1024);
        assert!(result.get("data").is_none());
        for bad in [
            json!({"op":"read_image","data":"AQID"}),
            json!({"op":"read_image","data":"AQID","path":"/"}),
            json!({"op":"read_image","data":STANDARD.encode(&png[..14])}),
            json!({"op":"read_image","data":STANDARD.encode(b"<svg/>")}),
        ] {
            assert_eq!(extract(&bad), Err(INVALID))
        }
    }
}
