//! Observations of the whole machine. Never add these deltas to process usage.
//! Store only signed changes from just before spawn. Other tasks can affect them.
use super::*;

pub(super) struct Sample {
    at: Instant,
    wired: i64,
    compressed: i64,
}

impl Sample {
    pub(super) fn read() -> Option<Self> {
        let pages = host::memory_pages()?;
        Some(Self {
            at: Instant::now(),
            wired: pages.wired.try_into().ok()?,
            compressed: pages.compressed.try_into().ok()?,
        })
    }
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Memory {
    wired_at_stop: i64,
    compressed_at_stop: i64,
    wired_after: i64,
    compressed_after: i64,
    to_stop_ms: u64,
    cleanup_ms: u64,
}

impl Memory {
    pub(super) fn measure(
        start: Option<Sample>,
        stop: Option<Sample>,
        after: Option<Sample>,
    ) -> Option<Self> {
        let (start, stop, after) = (start?, stop?, after?);
        Some(Self {
            wired_at_stop: stop.wired - start.wired,
            compressed_at_stop: stop.compressed - start.compressed,
            wired_after: after.wired - start.wired,
            compressed_after: after.compressed - start.compressed,
            to_stop_ms: stop
                .at
                .checked_duration_since(start.at)?
                .as_millis()
                .try_into()
                .ok()?,
            cleanup_ms: after
                .at
                .checked_duration_since(stop.at)?
                .as_millis()
                .try_into()
                .ok()?,
        })
    }

    pub(crate) fn valid(self, trace: Trace, elapsed_ms: u64) -> bool {
        trace.phase != Phase::Preflight
            && matches!(trace.guard, Guard::Warning | Guard::Critical)
            && trace.samples >= 2
            && self.to_stop_ms <= 86_400_000
            && self.cleanup_ms <= 86_400_000
            && self.to_stop_ms + self.cleanup_ms <= elapsed_ms
            && [
                self.wired_at_stop,
                self.compressed_at_stop,
                self.wired_after,
                self.compressed_after,
            ]
            .into_iter()
            .all(|n| n.unsigned_abs() <= 1 << 50)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn both_deltas_use_the_same_origin_and_require_all_three_samples() {
        let now = Instant::now();
        let at = |ms, wired, compressed| {
            Some(Sample {
                at: now + Duration::from_millis(ms),
                wired,
                compressed,
            })
        };
        let observation = Memory::measure(at(0, 100, 50), at(41, 200, 45), at(43, 90, 70)).unwrap();
        assert_eq!(
            json!(observation),
            json!({
                "wired_at_stop":100,"compressed_at_stop":-5,
                "wired_after":-10,"compressed_after":20,"to_stop_ms":41,"cleanup_ms":2
            })
        );
        assert!(Memory::measure(None, at(41, 200, 45), at(43, 90, 70)).is_none());
        assert!(Memory::measure(at(1, 0, 1), None, at(2, 1, 1)).is_none());
        assert!(Memory::measure(at(2, 0, 1), at(3, 1, 2), None).is_none());
        assert!(Memory::measure(at(2, 0, 1), at(1, 1, 2), at(2, 1, 1)).is_none());
    }
}
