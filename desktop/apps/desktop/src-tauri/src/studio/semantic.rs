//! Read-only local passage scoring. Only aligned cosine scores cross back to
//! the webview. No paths, persisted text, remote calls or asset requests.
use super::Reply;
use serde_json::{json, Value};
use std::sync::{Mutex, OnceLock};

const INVALID: &str = "document_similarity_invalid";
static SLOT: Mutex<()> = Mutex::new(());
static FOUND: OnceLock<()> = OnceLock::new();
static CHECKED: OnceLock<()> = OnceLock::new();

// Probe once per process. Never assume that a particular query language
// has a model. A later successful lookup can also establish availability.
pub(super) fn available() -> bool {
    CHECKED.get_or_init(|| {
        if FOUND.get().is_none()
            && local::similarity("This sentence is a local availability check.", &[], false)
                .is_some()
        {
            let _ = FOUND.set(());
        }
    });
    FOUND.get().is_some()
}

pub(super) fn rank(message: &Value) -> Reply {
    if !message.as_object().is_some_and(|m| m.len() == 3)
        || !matches!(
            message["op"].as_str(),
            Some("document_similarity" | "history_similarity")
        )
    {
        return Err(INVALID);
    }
    let query = message["query"]
        .as_str()
        .filter(|s| s.len() <= 2048 && !s.trim().is_empty())
        .ok_or(INVALID)?;
    let history = message["op"] == "history_similarity";
    let minimum = if history { 1 } else { 2 };
    let rows = message["candidates"]
        .as_array()
        .filter(|v| (minimum..=128).contains(&v.len()))
        .ok_or(INVALID)?;
    let candidates = rows
        .iter()
        .map(|row| {
            row.as_str()
                .filter(|s| s.len() <= 1536 && !s.trim().is_empty())
        })
        .collect::<Option<Vec<_>>>()
        .ok_or(INVALID)?;
    // Do not queue private passages behind an abandoned query.
    let Ok(_slot) = SLOT.try_lock() else {
        return Ok(Value::Null);
    };
    Ok(match local::similarity(query, &candidates, history) {
        Some((language, scores)) => {
            let _ = FOUND.set(());
            json!({"language": language, "scores": scores})
        }
        None => Value::Null,
    })
}

#[cfg(not(target_os = "macos"))]
mod local {
    pub fn similarity(_: &str, _: &[&str], _: bool) -> Option<(String, Vec<f64>)> {
        None
    }
}

#[cfg(target_os = "macos")]
mod local {
    use objc2::{
        msg_send,
        rc::{autoreleasepool, Retained},
        runtime::{AnyClass, AnyObject},
        sel,
    };
    use objc2_app_kit::NSWindowFrameAutosaveName as NSString;
    use std::time::{Duration, Instant};

    #[link(name = "NaturalLanguage", kind = "framework")]
    unsafe extern "C" {
        #[link_name = "OBJC_CLASS_$_NLEmbedding"]
        static EMBEDDING: AnyClass;
        #[link_name = "OBJC_CLASS_$_NLLanguageRecognizer"]
        static RECOGNIZER: AnyClass;
    }

    pub fn similarity(
        query: &str,
        candidates: &[&str],
        allow_missing: bool,
    ) -> Option<(String, Vec<f64>)> {
        let started = Instant::now();
        // SAFETY: selectors and return types are the signatures in the
        // NaturalLanguage framework. The recognizer returns a nullable
        // NSString; the sentence model is optional for each language.
        autoreleasepool(|_| unsafe {
            let embedding = &EMBEDDING;
            embedding.class_method(sel!(sentenceEmbeddingForLanguage:))?;
            let question = NSString::from_str(query);
            let language: Option<Retained<NSString>> =
                msg_send![&RECOGNIZER, dominantLanguageForString: &*question];
            let language = language?;
            let model: Option<Retained<AnyObject>> =
                msg_send![embedding, sentenceEmbeddingForLanguage: &*language];
            let model = model?;
            let size: usize = msg_send![&*model, dimension];
            if !(1..=4096).contains(&size) {
                return None;
            }
            let unit = |text: &NSString| -> Option<Vec<f32>> {
                // getVector:forString: writes exactly dimension floats into
                // the caller's live buffer and returns NO on missing input.
                let mut vector = vec![0.0_f32; size];
                let ok: bool = msg_send![&*model, getVector: vector.as_mut_ptr(), forString: text];
                if !ok {
                    return None;
                }
                let norm = vector.iter().map(|x| x * x).sum::<f32>().sqrt();
                if !norm.is_finite() || norm <= f32::EPSILON {
                    return None;
                }
                for component in &mut vector {
                    *component /= norm;
                }
                Some(vector)
            };
            let needle = unit(&question)?;
            let mut scores = Vec::with_capacity(candidates.len());
            let mut usable = 0;
            for text in candidates {
                if started.elapsed() > Duration::from_secs(2) {
                    return None;
                }
                let Some(row) = unit(&NSString::from_str(text)) else {
                    if !allow_missing {
                        return None;
                    }
                    // Preserve alignment if the installed sentence model
                    // cannot represent an individual candidate's language.
                    scores.push(-1.0);
                    continue;
                };
                usable += 1;
                let cosine: f64 = needle
                    .iter()
                    .zip(row)
                    .map(|(&a, b)| f64::from(a) * f64::from(b))
                    .sum();
                scores.push(cosine.clamp(-1.0, 1.0));
            }
            if !candidates.is_empty() && usable == 0 {
                return None;
            }
            Some((language.to_string(), scores))
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_extra_fields_and_unbounded_batches_before_inference() {
        let message = json!({"op":"document_similarity","query":"Sample question","candidates":["one","two"]});
        for (key, value) in [
            ("path", json!("/unused")),
            ("query", json!("a".repeat(2049))),
            ("candidates", json!(vec!["A"; 129])),
            ("candidates", json!(["one", "b".repeat(1537)])),
            ("candidates", json!(["one", null])),
        ] {
            let mut invalid = message.clone();
            invalid[key] = value;
            assert_eq!(rank(&invalid), Err(INVALID));
        }
        let mut single=message.clone();
        single["candidates"]=json!(["Sample question"]);
        assert_eq!(rank(&single),Err(INVALID));
        single["op"]=json!("history_similarity");
        let result=rank(&single).unwrap();
        if !result.is_null(){assert_eq!(result["scores"].as_array().unwrap().len(),1);}
    }

    #[test]
    fn uses_installed_vectors_or_returns_no_scores() {
        let question = "How can employees get money back for business travel?";
        let result = rank(&json!({
            "op":"document_similarity", "query":question, "candidates":[
                "Sales revenue rose slightly in August.",
                "Staff may claim reimbursement for airfare and hotel expenses within thirty days.",
                question
            ]
        }))
        .unwrap();
        if result.is_null() {
            eprintln!("No on-device sentence scores available");
            return;
        }
        assert_eq!(result["language"], "en");
        assert!(available());
        let scores = result["scores"].as_array().unwrap();
        assert_eq!(scores.len(), 3);
        assert!(scores[2].as_f64().unwrap() > 0.99);
        assert!(scores[1].as_f64().unwrap() > scores[0].as_f64().unwrap());
        eprintln!("Verified local English cosine scores {scores:?}");
    }

    #[test]
    #[ignore = "Developer verification only. Reads a bounded local similarity request from stdin."]
    fn offline_document_similarity_from_stdin() {
        use std::io::Read;
        let mut input = Vec::new();
        std::io::stdin()
            .take(2 * 1024 * 1024 + 1)
            .read_to_end(&mut input)
            .unwrap();
        assert!(input.len() <= 2 * 1024 * 1024);
        let request: Value = serde_json::from_slice(&input).unwrap();
        let result = rank(&request).unwrap_or_else(|error| json!({"error": error}));
        println!("\nSEMANTIC_RESULT={result}");
    }
}
