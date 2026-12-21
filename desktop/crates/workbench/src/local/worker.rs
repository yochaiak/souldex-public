//! A model-only process boundary for the desktop. The frozen study broker
//! intentionally hides the pressure value and discards stderr on interruption.
//! Preserve its independent process group, environment, I/O caps, 40 ms
//! pressure check, revocation and deadline. The only stderr contract here
//! is a fixed prefix of phase bytes. Never send worker text to the journal.
use super::*;
use std::{
    fmt, io,
    os::unix::process::CommandExt,
    process::{Child, Stdio},
    sync::mpsc::{self, Receiver},
    thread,
    time::{Duration, Instant},
};

const HEARTBEAT: Duration = Duration::from_millis(40);
const DEADLINE: Duration = Duration::from_secs(300);
const STDOUT: u64 = 262_144;
const STDERR: u64 = 16_384;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Reading {
    Normal,
    Warning,
    Critical,
    Missing,
    Unexpected,
}
impl From<Option<i32>> for Reading {
    fn from(value: Option<i32>) -> Self {
        match value {
            Some(1) => Self::Normal,
            Some(2) => Self::Warning,
            Some(4) => Self::Critical,
            Some(_) => Self::Unexpected,
            None => Self::Missing,
        }
    }
}
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Guard {
    None,
    Warning,
    Critical,
    Missing,
    Unexpected,
}
impl From<Reading> for Guard {
    fn from(value: Reading) -> Self {
        match value {
            Reading::Normal => Self::None,
            Reading::Warning => Self::Warning,
            Reading::Critical => Self::Critical,
            Reading::Missing => Self::Missing,
            Reading::Unexpected => Self::Unexpected,
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Phase {
    Preflight,
    Adapter,
    Tokens,
    Identity,
    Startup,
    Load,
    Allocation,
    Generate,
    Release,
    Audit,
    Done,
    Unavailable,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Trace {
    phase: Phase,
    before: Reading,
    guard: Guard,
    after: Reading,
    samples: u32,
}

impl Trace {
    pub(crate) fn valid(self) -> bool {
        (1..=10_000).contains(&self.samples)
            && if self.phase == Phase::Preflight {
                self.samples == 1 && self.guard == Guard::from(self.before)
            } else {
                self.before == Reading::Normal
            }
    }
    pub(crate) fn reason(self) -> BlockedReason {
        match self.guard {
            Guard::Warning | Guard::Critical => BlockedReason::MemoryPressure,
            _ => BlockedReason::WorkerUnavailable,
        }
    }

    // The initial, deciding and subsequent readings have different meanings.
    // A new sample after teardown must never overwrite a transient warning.
    fn reported(&mut self, bytes: &[u8]) {
        use Phase::*;
        let (phase, worker_guard) = match bytes {
            b"" => (Adapter, Guard::None),
            b"T" => (Tokens, Guard::None),
            b"TI" => (Identity, Guard::None),
            b"TIw" => (Identity, Guard::Warning),
            b"TIc" => (Identity, Guard::Critical),
            b"TIm" => (Identity, Guard::Missing),
            b"TIu" => (Identity, Guard::Unexpected),
            b"TIS" => (Startup, Guard::None),
            b"TISL" => (Load, Guard::None),
            b"TISLP" => (Allocation, Guard::None),
            b"TISLPG" => (Generate, Guard::None),
            b"TISLPGR" => (Release, Guard::None),
            b"TISLPGRA" => (Audit, Guard::None),
            b"TISLPGRAD" => (Done, Guard::None),
            _ => (Unavailable, Guard::None),
        };
        self.phase = phase;
        if self.guard == Guard::None {
            self.guard = worker_guard;
        }
    }
}

#[derive(Debug)]
pub(crate) struct Stopped {
    pub(crate) trace: Trace,
    pub(crate) memory: Option<Memory>,
}
impl fmt::Display for Stopped {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self.trace.guard {
            Guard::Missing => "The memory pressure reading was unavailable.",
            Guard::Unexpected => "The memory pressure reading was not recognized.",
            Guard::Critical | Guard::Warning => "The memory guard stopped the run.",
            Guard::None => "The local model worker could not complete the request.",
        })
    }
}
impl std::error::Error for Stopped {}

mod memory;
pub(crate) use memory::Memory;
mod process;
#[cfg(test)]
mod tests;

pub(super) fn invoke(
    request: &Value,
    alive: &dyn Fn() -> bool,
    verify: impl FnOnce(&Value) -> bool,
) -> Result<Value> {
    helpers::verify()?;
    let mut cmd = Command::new("/opt/homebrew/bin/python3");
    cmd.args(["-IBS", "adapters/workbench_observed.py"]);
    run(&mut cmd, request, alive, host::pressure, DEADLINE, verify)
}

fn run(
    cmd: &mut Command,
    request: &Value,
    alive: &dyn Fn() -> bool,
    mut pressure: impl FnMut() -> Option<i32>,
    timeout: Duration,
    verify: impl FnOnce(&Value) -> bool,
) -> Result<Value> {
    ensure!(alive(), "revoked");
    let before = Reading::from(pressure());
    let mut stop = Stopped {
        trace: Trace {
            phase: Phase::Preflight,
            before,
            guard: before.into(),
            after: Reading::Missing,
            samples: 1,
        },
        memory: None,
    };
    let result = (|| -> Option<Value> {
        if before != Reading::Normal {
            return None;
        }
        let mut bytes = serde_json::to_vec(request).ok()?;
        bytes.push(b'\n');
        let start = memory::Sample::read();
        let assets = souldex::runtime_layout::Layout::current(Path::new(ROOT))
            .and_then(|layout| layout.assets()).ok()?;
        let child = cmd
            .env_clear()
            .env("PATH", "/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin")
            .env("HOME", std::env::var_os("HOME")?)
            .env("LANG", "en_US.UTF-8")
            .env("SDX_GUEST_DIGEST", broker::GUEST)
            .current_dir(assets)
            .process_group(0)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .ok()?;
        let deadline = Instant::now() + timeout;
        stop.trace.phase = Phase::Adapter;
        let data = process::exchange(
            child,
            bytes,
            &mut stop,
            alive,
            &mut pressure,
            deadline,
            start,
        )?;
        let response: Value = serde_json::from_slice(&data).ok()?;
        let complete = if response["no_allowance"] == true {
            Phase::Tokens
        } else {
            Phase::Done
        };
        (stop.trace.phase == complete && verify(&response) && alive() && Instant::now() < deadline)
            .then_some(response)
    })();
    result.ok_or_else(|| {
        stop.trace.after = Reading::from(pressure());
        anyhow::Error::new(stop)
    })
}
