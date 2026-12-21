//! Development-only, public assertions. The module can read its test and affect
//! its JS runtime. Only the VM provides isolation. This is never a hidden grader.
use serde_json::{json, Value};

pub fn files(target: &str, test_name: &str, test: &str) -> Value {
    let header = format!(
        "const subject = {}, spec = {};\n",
        json!(format!("file:///work/{target}")),
        json!(format!("file:///work/{test_name}")),
    );
    json!({"check.ts": header + RUNNER, (test_name): test})
}

pub fn reproduced(obs: &Value) -> bool {
    matches!(obs.as_array().map(Vec::as_slice),
        Some([Value::Bool(false), Value::String(code), Value::String(msg), Value::String(location)])
        if code == "ERR_ASSERTION" && !msg.is_empty() && msg.len() <= 1536
        && !location.is_empty() && location.len() <= 512)
}

// Resolve the test's imports, leaving the target and other modules untouched.
// Merely importing node:assert, or passing assertions in the subject itself,
// must not turn a missing test into a passing one.
const RUNNER: &str = r#"
import { registerHooks } from 'node:module'
import { AssertionError } from 'node:assert'
import { writeSync } from 'node:fs'

let imported = false, passed = 0, pending = 0, failure, complete = false
const methods = 'ok fail equal notEqual deepEqual notDeepEqual deepStrictEqual notDeepStrictEqual strictEqual notStrictEqual partialDeepStrictEqual match doesNotMatch throws rejects doesNotThrow doesNotReject ifError'.split(' ')
function watch(fn) {
  const fail = e => { failure = e; throw e }
  return (...args) => {
    try {
      const result = fn(...args)
      if (result instanceof Promise) {
        pending++
        return result.then(v => { pending--; passed++; return v }, fail)
      }
      passed++
      return result
    } catch(e) { fail(e) }
  }
}
export function track(raw) {
  const wrapped = Object.assign(watch(raw), raw)
  for (const key of methods) wrapped[key] = watch(raw[key])
  wrapped.strict = raw.strict === raw ? wrapped : track(raw.strict)
  return wrapped
}
registerHooks({
  resolve(name, context, next) {
    const result = next(name, context)
    if (context.parentURL === spec) {
      if (result.url === subject) imported = true
      if (['node:assert', 'node:assert/strict'].includes(result.url)) {
        return { url: 'sdx:' + result.url, shortCircuit: true }
      }
    }
    return result
  },
  load(url, context, next) {
    if (!url.startsWith('sdx:node:assert')) return next(url, context)
    const original = url.slice(4)
    return { format: 'module', shortCircuit: true, source: `
      import { track } from "${import.meta.url}"
      import raw from "${original}"
      export * from "${original}"
      const wrapped = track(raw)
      export default wrapped
      export const { strict, ${methods.join(', ')} } = wrapped
    ` }
  }
})

// Start the frame before loading user code. Early exits and extra stdout
// cannot accidentally leave the expected single JSON line on the pipe.
writeSync(1, '[')
let result = [false, 'ERROR', 'Test exited before completion', spec]
process.once('exit', () => {
  if (complete && imported && passed && !failure && !pending) result = [true]
  writeSync(1, JSON.stringify(result).slice(1) + '\n')
})
import(spec).then(() => {
  complete = true
  const reason = !imported ? 'Test must import ' + subject.split('/').pop()
    : 'Expected a completed node:assert check'
  result = [false, 'ERROR', reason, spec]
}, error => {
  const assertion = imported && error === failure && error instanceof AssertionError
  const path = new URL(spec).pathname
  const line = String(error?.stack).split('\n').find(s => s.includes(path + ':'))
  result = [false, assertion ? 'ERR_ASSERTION' : 'ERROR',
    String(error?.message || error || 'Unknown error').slice(0, 480).toWellFormed(),
    (line?.trim() || path).slice(0, 160).toWellFormed()]
})
"#;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "requires the offline ARM64 guest"]
    fn guest_requires_both_a_subject_and_a_real_assertion() -> anyhow::Result<()> {
        let source = "export const twice = (n: number) => n * 2";
        let import = "import {twice} from './calc.ts'; import assert from 'node:assert/strict';";
        for (test, passes, reproduced_failure) in [
            (format!("{import} assert.equal(twice(2), 4)"), true, false),
            (format!("{import} assert.equal(twice(2), 5)"), false, true),
            (format!("{import} twice(2)"), false, false),
            (
                "import assert from 'node:assert'; assert(true)".into(),
                false,
                false,
            ),
            (
                format!("{import} process.exit(0); assert(twice(2))"),
                false,
                false,
            ),
            (
                format!("{import} assert(twice(2)); console.log('[true]')"),
                false,
                false,
            ),
        ] {
            let mut packet = files("calc.ts", "calc.test.ts", &test);
            packet["calc.ts"] = json!(source);
            let (observed, metrics) = crate::broker::guest(&packet, &|| true)?;
            assert_eq!(
                observed == json!([true]) && metrics["error"].is_null(),
                passes,
                "{observed}"
            );
            assert_eq!(reproduced(&observed), reproduced_failure, "{observed}");
        }
        Ok(())
    }

    #[test]
    fn only_bounded_assertion_failures_trigger_repair() {
        assert!(reproduced(&json!([
            false,
            "ERR_ASSERTION",
            "1 != 2",
            "x.ts:1"
        ])));
        for invalid in [
            json!([true]),
            json!([false, "ERROR", "SyntaxError", "x.ts:1"]),
            json!([false, "ERR_ASSERTION", "a".repeat(1600), "x.ts:1"]),
            json!([false, "ERR_ASSERTION"]),
        ] {
            assert!(!reproduced(&invalid));
        }
    }
}
