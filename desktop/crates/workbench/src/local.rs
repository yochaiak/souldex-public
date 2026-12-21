//! Product worker. Keep the tested model identity, sampler and context while
//! bounding prefill allocations and avoiding simultaneous tokenizer residency.
use super::*;
use std::process::Command;
mod helpers;
mod worker;
pub(crate) use worker::{Memory, Stopped, Trace};

pub struct WorkbenchModel;
impl broker::Model for WorkbenchModel {
    fn infer(
        &mut self,
        prompt: &str,
        seed: u64,
        output: u64,
        input: u64,
        alive: &dyn Fn() -> bool,
    ) -> Result<Value> {
        let schema = json!({"type":"object","additionalProperties":false,
            "required":["label","diagnosis","search","replacement"],
            "properties":{"label":{"type":"string","enum":["record","completion","echo","preservation","clean","repair"]},
                "diagnosis":{"type":"string"},
                "search":{"type":"string","pattern":"^(@L[1-9][0-9]*(-L[1-9][0-9]*)?)?$"},
                "replacement":{"type":"string"}}});
        let opts = json!({"model":MODEL,"digest":broker::PIN,"prompt":prompt,"seed":seed,
            "max_output":output,"max_input":input,"schema":schema});
        worker::invoke(&opts, alive, |result| {
            result["no_allowance"] == true
                || (result["digest"] == broker::PIN
                    && result["seed"] == seed
                    && result["prompt_sha256"] == hash(prompt)
                    && result["text"]
                        .as_str()
                        .is_some_and(|s| result["output_sha256"] == hash(s))
                    && result["input"].is_u64()
                    && result["input"] == result["rendered_input"]
                    && result["output"].is_u64()
                    && result["output"] == result["output_audit"]["reported"])
        })
    }
}
