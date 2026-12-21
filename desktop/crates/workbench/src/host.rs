//! Read-only capabilities for the developer app. No stable device identifier,
//! network state, host settings or list of running applications is collected.
use serde_json::{json, Value};

#[cfg(target_os = "macos")]
fn read<const N: usize>(name: &std::ffi::CStr) -> Option<[u8; N]> {
    let mut data = [0u8; N];
    let mut n = N;
    // SAFETY: data is exactly N bytes, n describes that storage and the null
    // input pointer and zero input size prohibit changing the queried value.
    let rc = unsafe {
        libc::sysctlbyname(
            name.as_ptr(),
            data.as_mut_ptr().cast(),
            &mut n,
            std::ptr::null_mut(),
            0,
        )
    };
    (rc == 0 && n == N).then_some(data)
}

pub(crate) fn pressure() -> Option<i32> {
    #[cfg(target_os = "macos")]
    {
        read(c"kern.memorystatus_vm_pressure_level").map(i32::from_ne_bytes)
    }
    #[cfg(not(target_os = "macos"))]
    {
        None
    }
}

fn status(level: Option<i32>) -> &'static str {
    match level {
        Some(1) => "normal",
        Some(2 | 4) => "elevated",
        _ => "unknown",
    }
}

#[derive(serde::Serialize)]
pub(crate) struct Pages {
    free: u64,
    file_backed: u64,
    pub(crate) wired: u64,
    pub(crate) compressed: u64,
}

#[cfg(target_os = "macos")]
fn page_totals(v: &libc::vm_statistics64, size: u64, memory: u64) -> Option<Pages> {
    if !size.is_power_of_two() {
        return None;
    }
    // Match vm_stat. Darwin free_count includes speculative reads, which
    // should not also count as free when estimating free + file backed.
    let free = v.free_count.checked_sub(v.speculative_count)?;
    let bytes = |pages: u32| u64::from(pages).checked_mul(size).filter(|n| *n <= memory);
    Some(Pages {
        free: bytes(free)?,
        file_backed: bytes(v.external_page_count)?,
        wired: bytes(v.wire_count)?,
        compressed: bytes(v.compressor_page_count)?,
    })
}

#[cfg(target_os = "macos")]
fn pages(memory: u64) -> Option<Pages> {
    use libc::{integer_t, mach_port_t, vm_statistics64, HOST_VM_INFO64_COUNT};
    extern "C" {
        fn mach_port_deallocate(task: mach_port_t, name: mach_port_t) -> libc::kern_return_t;
    }
    // SAFETY: vm_statistics64 contains only integer fields. Its actual
    // allocated capacity is passed in Mach integer units. Release exactly
    // the send right obtained here, including on a statistics error.
    let mut v = unsafe { std::mem::zeroed::<vm_statistics64>() };
    let mut n = HOST_VM_INFO64_COUNT;
    #[allow(
        deprecated,
        reason = "Use the pinned libc Mach bindings on macOS without an additional runtime dependency"
    )]
    let rc = unsafe {
        let host = libc::mach_host_self();
        if host == 0 {
            return None;
        }
        let result = libc::host_statistics64(
            host,
            libc::HOST_VM_INFO64,
            std::ptr::from_mut(&mut v).cast(),
            &mut n,
        );
        mach_port_deallocate(libc::mach_task_self(), host);
        result
    };
    // Older kernels return a shorter compatible prefix. A missing field
    // must not turn into an optimistic zero.
    let required = std::mem::offset_of!(vm_statistics64, external_page_count) + size_of::<u32>();
    if rc != libc::KERN_SUCCESS
        || n > HOST_VM_INFO64_COUNT
        || (n as usize) * size_of::<integer_t>() < required
    {
        return None;
    }
    // SAFETY: sysconf only reads the kernel page size.
    let size = u64::try_from(unsafe { libc::sysconf(libc::_SC_PAGESIZE) }).ok()?;
    page_totals(&v, size, memory)
}

#[cfg(not(target_os = "macos"))]
fn pages(_: u64) -> Option<Pages> {
    None
}

fn physical_memory() -> Option<u64> {
    #[cfg(target_os = "macos")]
    {
        read(c"hw.memsize")
            .map(u64::from_ne_bytes)
            .filter(|&v| v > 0)
    }
    #[cfg(not(target_os = "macos"))]
    {
        None
    }
}

pub(crate) fn memory_pages() -> Option<Pages> {
    pages(physical_memory()?)
}

pub fn snapshot() -> Value {
    let bytes = physical_memory();
    let level = pressure();
    let mut result = json!({"version":env!("CARGO_PKG_VERSION"),"arch":std::env::consts::ARCH,
        "memory_bytes":bytes,"pressure":status(level),
        "parallelism":std::thread::available_parallelism().ok().map(|n|n.get())});
    if let Some(p) = bytes.and_then(pages) {
        result["pages"] = json!(p);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn unknown_counters_do_not_imply_health() {
        assert_eq!(status(None), "unknown");
        assert_eq!(status(Some(0)), "unknown");
        assert_eq!(status(Some(1)), "normal");
        for n in [2, 4] {
            assert_eq!(status(Some(n)), "elevated")
        }
        let p = snapshot();
        assert_eq!(
            p.as_object().unwrap().len(),
            5 + usize::from(p.get("pages").is_some())
        );
        assert!(p["version"].is_string());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn exclude_speculation_and_count_only_physical_compression() {
        // SAFETY: integer-only counters initialized to zero.
        let mut v = unsafe { std::mem::zeroed::<libc::vm_statistics64>() };
        v.free_count = 10;
        v.speculative_count = 2;
        v.external_page_count = 11;
        v.wire_count = 3;
        v.compressor_page_count = 4;
        v.total_uncompressed_pages_in_compressor = 17;
        assert_eq!(
            json!(page_totals(&v, 4096, 32 * 4096).unwrap()),
            json!({"free":32768,"file_backed":45056,"wired":12288,"compressed":16384})
        );
        assert!(page_totals(&v, 0, 32 * 4096).is_none());
        assert!(page_totals(&v, 4096, 4096).is_none());
        v.speculative_count = 11;
        assert!(page_totals(&v, 4096, 32 * 4096).is_none());
    }
}
