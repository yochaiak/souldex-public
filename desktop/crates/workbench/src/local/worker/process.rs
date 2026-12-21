//! A model job includes the adapter and every process in its private group.
//! Keep the leader unreaped until the group has been closed, even on a crash.
use super::*;

struct Job {
    child: Child,
    closed: bool,
}

impl Job {
    // try_wait() would free the leader's PID before we could clean up
    // descendants. WNOWAIT observes the exit without relinquishing it.
    fn exited(&self) -> io::Result<bool> {
        loop {
            // SAFETY: waitid writes to a zero-initialized siginfo_t. No other
            // thread waits for this Child and no process-wide reaper is used.
            let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
            let rc = unsafe {
                libc::waitid(
                    libc::P_PID,
                    self.child.id() as libc::id_t,
                    &mut info,
                    libc::WEXITED | libc::WNOHANG | libc::WNOWAIT,
                )
            };
            if rc == 0 {
                // SAFETY: this is a child-status record or all zero for no event.
                return Ok(unsafe { info.si_pid() } != 0);
            }
            let err = io::Error::last_os_error();
            if err.kind() != io::ErrorKind::Interrupted {
                return Err(err);
            }
        }
    }

    fn finish(&mut self) -> bool {
        if self.closed {
            return false;
        }
        self.closed = true;
        let pid = self.child.id() as i32;
        // Never signal a group if we cannot establish continued ownership.
        if pid > 1 && self.exited().is_ok() {
            // SAFETY: process_group(0) created this group and the unreaped
            // leader still reserves its ID. No signal targets the caller.
            unsafe { libc::kill(-pid, libc::SIGKILL) };
            return self.child.wait().is_ok_and(|status| status.success());
        }
        // If the OS cannot provide non-reaping observation, fail closed.
        // try_wait must first confirm that we still own a live leader.
        if matches!(self.child.try_wait(), Ok(None)) {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
        false
    }
}

impl Drop for Job {
    fn drop(&mut self) {
        self.finish();
    }
}

// A failed thread creation must stop the child. A stray open descriptor
// must not leave an IPC request waiting indefinitely for pipe EOF.
fn pipe<T: Send + 'static>(
    op: impl FnOnce() -> io::Result<T> + Send + 'static,
) -> Option<Receiver<io::Result<T>>> {
    let (tx, rx) = mpsc::sync_channel(1);
    thread::Builder::new()
        .spawn(move || {
            let _ = tx.send(op());
        })
        .ok()?;
    Some(rx)
}

fn drain(src: impl Read + Send + 'static, limit: u64) -> Option<Receiver<io::Result<Vec<u8>>>> {
    pipe(move || {
        let mut buffer = Vec::new();
        src.take(limit + 1).read_to_end(&mut buffer)?;
        Ok(buffer)
    })
}

pub(super) fn exchange(
    child: Child,
    bytes: Vec<u8>,
    stop: &mut Stopped,
    alive: &dyn Fn() -> bool,
    pressure: &mut impl FnMut() -> Option<i32>,
    deadline: Instant,
    start: Option<memory::Sample>,
) -> Option<Vec<u8>> {
    let trace = &mut stop.trace;
    let mut job = Job {
        child,
        closed: false,
    };
    let mut input = job.child.stdin.take()?;
    let out = drain(job.child.stdout.take()?, STDOUT)?;
    let err = drain(job.child.stderr.take()?, STDERR)?;
    let sent = pipe(move || input.write_all(&bytes))?;
    let mut completed = false;
    loop {
        let done = job.exited().ok()?;
        // Once a worker has failed, a later unrelated pressure reading
        // cannot explain its failure. Still check the final successful poll.
        if done && !job.finish() {
            break;
        }
        trace.samples += 1;
        trace.guard = Reading::from(pressure()).into();
        if trace.guard != Guard::None || !alive() || Instant::now() >= deadline {
            break;
        }
        if done {
            completed = true;
            break;
        }
        thread::sleep(HEARTBEAT.min(deadline.saturating_duration_since(Instant::now())));
    }
    // An interrupted job cannot supply a result, even if it won the exit race.
    // A final poll of an already reaped worker is too late for a before/after pair.
    // Never reconstruct this observation from a worker's own phase markers.
    if !job.closed && matches!(trace.guard, Guard::Warning | Guard::Critical) {
        let point = memory::Sample::read();
        drop(job);
        stop.memory = Memory::measure(start, point, memory::Sample::read());
    } else {
        drop(job);
    }
    let drain_until = Instant::now() + Duration::from_millis(500);
    let remaining = || drain_until.saturating_duration_since(Instant::now());
    let markers = err.recv_timeout(remaining()).ok()?.ok()?;
    trace.reported(&markers);
    if !completed || trace.guard != Guard::None {
        return None;
    }
    sent.recv_timeout(remaining()).ok()?.ok()?;
    let data = out.recv_timeout(remaining()).ok()?.ok()?;
    (data.len() <= STDOUT as usize && Instant::now() < deadline).then_some(data)
}
