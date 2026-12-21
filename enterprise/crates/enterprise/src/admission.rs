//! In-memory admission for one supervised worker pool. The broker supplies
//! authenticated tenant keys and measured or bounded resource requests. It
//! must reauthorize at dispatch, enforce actual limits, and confirm worker
//! exit before releasing a grant. Job IDs are local handles, never credentials.
//!
//! Each tenant has a FIFO. Eligible tenants take turns. If the oldest
//! tenant-eligible head needs the pool to drain, at most one smaller job
//! can pass it. This trades some utilization for progress on large jobs,
//! assuming running work terminates. No prompts or learning state enter here.

use std::collections::{BTreeMap, VecDeque};

/// Capacity at either pool or tenant scope. 1000 cpu_millis is one CPU core.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct Budget {
    pub memory_bytes: u64,
    pub cpu_millis: u32,
    pub threads: u32,
    pub jobs: u32,
}

/// One reservation for the entire worker group, including helpers.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Demand {
    pub memory_bytes: u64,
    pub cpu_millis: u32,
    pub threads: u32,
}

impl Budget {
    fn contains(self, other: Self) -> bool {
        other.memory_bytes <= self.memory_bytes
            && other.cpu_millis <= self.cpu_millis
            && other.threads <= self.threads
            && other.jobs <= self.jobs
    }

    fn reserve(self, demand: Demand, limit: Self) -> Option<Self> {
        let next = Self {
            memory_bytes: self.memory_bytes.checked_add(demand.memory_bytes)?,
            cpu_millis: self.cpu_millis.checked_add(demand.cpu_millis)?,
            threads: self.threads.checked_add(demand.threads)?,
            jobs: self.jobs.checked_add(1)?,
        };
        limit.contains(next).then_some(next)
    }

    fn without(self, demand: Demand) -> Option<Self> {
        Some(Self {
            memory_bytes: self.memory_bytes.checked_sub(demand.memory_bytes)?,
            cpu_millis: self.cpu_millis.checked_sub(demand.cpu_millis)?,
            threads: self.threads.checked_sub(demand.threads)?,
            jobs: self.jobs.checked_sub(1)?,
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct JobId(u64);

#[derive(Debug, PartialEq, Eq)]
pub struct Grant<T> {
    pub tenant: T,
    pub id: JobId,
    pub demand: Demand,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Error {
    InvalidLimits,
    InvalidDemand,
    Impossible,
    TenantQueueFull,
    QueueFull,
    Exhausted,
    UnknownJob,
    Accounting,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Cancel {
    Removed,
    StopRequested,
    AlreadyRequested,
}

struct Running {
    demand: Demand,
    stopping: bool,
}

#[derive(Default)]
struct Tenant {
    waiting: VecDeque<(JobId, Demand)>,
    running: BTreeMap<JobId, Running>,
    used: Budget,
}

pub struct Admission<T> {
    total: Budget,
    per_tenant: Budget,
    pending_per_tenant: usize,
    pending_total: usize,
    used: Budget,
    pending: usize,
    last_id: u64,
    tenants: BTreeMap<T, Tenant>,
    // Each tenant with pending work occurs exactly once in this rotation.
    rotation: VecDeque<T>,
    // Only the head of the rotation may hold the reservation.
    draining_for: Option<JobId>,
}

impl<T: Ord + Clone> Admission<T> {
    /// Queue limits count waiting jobs only. Active jobs consume both budgets.
    pub fn new(
        total: Budget,
        per_tenant: Budget,
        pending_per_tenant: usize,
        pending_total: usize,
    ) -> Result<Self, Error> {
        if !total.contains(per_tenant)
            || per_tenant.memory_bytes == 0
            || per_tenant.cpu_millis == 0
            || per_tenant.threads == 0
            || per_tenant.jobs == 0
            || pending_per_tenant == 0
            || pending_per_tenant > pending_total
        {
            return Err(Error::InvalidLimits);
        }
        Ok(Self {
            total,
            per_tenant,
            pending_per_tenant,
            pending_total,
            used: Budget::default(),
            pending: 0,
            last_id: 0,
            tenants: BTreeMap::new(),
            rotation: VecDeque::new(),
            draining_for: None,
        })
    }

    pub fn used(&self) -> Budget {
        self.used
    }

    pub fn capacity(&self) -> Budget {
        self.total
    }

    pub fn tenant_used(&self, tenant: &T) -> Budget {
        self.tenants
            .get(tenant)
            .map_or_else(Budget::default, |t| t.used)
    }

    pub fn pending(&self) -> usize {
        self.pending
    }

    pub fn submit(&mut self, tenant: T, demand: Demand) -> Result<JobId, Error> {
        if demand.memory_bytes == 0 || demand.cpu_millis == 0 || demand.threads == 0 {
            return Err(Error::InvalidDemand);
        }
        if Budget::default().reserve(demand, self.per_tenant).is_none() {
            return Err(Error::Impossible);
        }
        if self.pending >= self.pending_total {
            return Err(Error::QueueFull);
        }
        let id = JobId(self.last_id.checked_add(1).ok_or(Error::Exhausted)?);
        let state = self.tenants.entry(tenant.clone()).or_default();
        if state.waiting.len() >= self.pending_per_tenant {
            return Err(Error::TenantQueueFull);
        }
        if state.waiting.is_empty() {
            self.rotation.push_back(tenant);
        }
        state.waiting.push_back((id, demand));
        self.last_id = id.0;
        self.pending += 1; // strictly below pending_total before enqueue
        Ok(id)
    }

    /// Reserves resources atomically under the caller's exclusive access.
    /// A failed authorization recheck or launch with no worker can release
    /// immediately. A running worker must first be stopped and reaped.
    pub fn next_ready(&mut self) -> Option<Grant<T>> {
        if self.used.jobs == self.total.jobs
            || self.used.memory_bytes == self.total.memory_bytes
            || self.used.cpu_millis == self.total.cpu_millis
            || self.used.threads == self.total.threads
        {
            return None;
        }
        // Skip tenants blocked by their own active work. Once a head can
        // fit its tenant budget, no new work from that tenant can pass it.
        let mut blocked = None;
        let mut index = 0;
        for _ in 0..self.rotation.len() {
            let tenant = &self.rotation[index];
            let state = &self.tenants[tenant];
            let (id, demand) = state.waiting[0];
            if let Some(local) = state.used.reserve(demand, self.per_tenant) {
                if let Some(total) = self.used.reserve(demand, self.total) {
                    let tenant = self.rotation.remove(index)?;
                    let state = self.tenants.get_mut(&tenant)?;
                    state.waiting.pop_front();
                    if !state.waiting.is_empty() {
                        self.rotation.push_back(tenant.clone());
                    }
                    state.running.insert(
                        id,
                        Running {
                            demand,
                            stopping: false,
                        },
                    );
                    state.used = local;
                    self.used = total;
                    self.pending -= 1;
                    self.draining_for = blocked;
                    return Some(Grant { tenant, id, demand });
                }
                if self.draining_for == Some(id) {
                    return None;
                }
                blocked.get_or_insert(id);
            }
            if blocked.is_some() {
                index += 1;
            } else {
                self.rotation.rotate_left(1);
            }
        }
        None
    }

    /// Pending jobs disappear immediately. Active jobs keep their reservation
    /// until release, including when cancellation is requested repeatedly.
    pub fn cancel(&mut self, tenant: &T, id: JobId) -> Result<Cancel, Error> {
        let state = self.tenants.get_mut(tenant).ok_or(Error::UnknownJob)?;
        if let Some(active) = state.running.get_mut(&id) {
            return Ok(if std::mem::replace(&mut active.stopping, true) {
                Cancel::AlreadyRequested
            } else {
                Cancel::StopRequested
            });
        }
        let pos = state
            .waiting
            .iter()
            .position(|(key, _)| *key == id)
            .ok_or(Error::UnknownJob)?;
        state.waiting.remove(pos);
        self.pending -= 1;
        if self.draining_for == Some(id) {
            self.draining_for = None;
        }
        if state.waiting.is_empty() {
            self.rotation.retain(|key| key != tenant);
            if state.running.is_empty() {
                self.tenants.remove(tenant);
            }
        }
        Ok(Cancel::Removed)
    }

    pub fn release(&mut self, tenant: &T, id: JobId) -> Result<(), Error> {
        let state = self.tenants.get_mut(tenant).ok_or(Error::UnknownJob)?;
        let demand = state.running.get(&id).ok_or(Error::UnknownJob)?.demand;
        let local = state.used.without(demand).ok_or(Error::Accounting)?;
        let total = self.used.without(demand).ok_or(Error::Accounting)?;
        state.running.remove(&id);
        state.used = local;
        self.used = total;
        if state.waiting.is_empty() && state.running.is_empty() {
            self.tenants.remove(tenant);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const UNIT: Demand = Demand {
        memory_bytes: 1,
        cpu_millis: 1000,
        threads: 1,
    };
    const POOL: Budget = Budget {
        memory_bytes: 8,
        cpu_millis: 4000,
        threads: 4,
        jobs: 4,
    };
    fn ram(memory_bytes: u64) -> Demand {
        Demand {
            memory_bytes,
            ..UNIT
        }
    }
    fn pool() -> Admission<char> {
        Admission::new(POOL, POOL, 8, 16).unwrap()
    }

    #[test]
    fn invalid_and_impossible_requests_consume_no_slots() {
        for bad in [
            Budget { jobs: 0, ..POOL },
            Budget {
                memory_bytes: 0,
                ..POOL
            },
            Budget {
                cpu_millis: 0,
                ..POOL
            },
            Budget { threads: 0, ..POOL },
            Budget {
                jobs: POOL.jobs + 1,
                ..POOL
            },
        ] {
            assert_eq!(
                Admission::<char>::new(POOL, bad, 1, 1).err(),
                Some(Error::InvalidLimits)
            );
        }
        for (local, total) in [(0, 1), (1, 0), (2, 1)] {
            assert_eq!(
                Admission::<char>::new(POOL, POOL, local, total).err(),
                Some(Error::InvalidLimits)
            );
        }
        let tenant = Budget {
            memory_bytes: 4,
            cpu_millis: 2000,
            threads: 2,
            jobs: 2,
        };
        let mut q = Admission::new(POOL, tenant, 1, 2).unwrap();
        for bad in [
            ram(0),
            Demand {
                cpu_millis: 0,
                ..UNIT
            },
            Demand { threads: 0, ..UNIT },
        ] {
            assert_eq!(q.submit('a', bad), Err(Error::InvalidDemand));
        }
        for bad in [
            ram(5),
            Demand {
                cpu_millis: 2001,
                ..UNIT
            },
            Demand { threads: 3, ..UNIT },
        ] {
            assert_eq!(q.submit('a', bad), Err(Error::Impossible));
        }
        assert!(q.tenants.is_empty());
        let a = q.submit('a', UNIT).unwrap();
        assert_eq!(q.submit('a', UNIT), Err(Error::TenantQueueFull));
        q.submit('b', UNIT).unwrap();
        assert_eq!(q.submit('c', UNIT), Err(Error::QueueFull));
        assert_eq!(q.pending(), 2);
        assert_eq!(q.cancel(&'a', a), Ok(Cancel::Removed));
        assert!(q.submit('c', UNIT).is_ok());
    }

    #[test]
    fn round_robin_advances_later_tenants_and_preserves_local_fifo() {
        let mut q = pool();
        let arrivals = ['a', 'a', 'a', 'a', 'b', 'c', 'b', 'c'];
        let ids = arrivals.map(|t| q.submit(t, UNIT).unwrap());
        let mut order = Vec::new();
        for expected in [0, 4, 5, 1, 6, 7, 2, 3] {
            let grant = q.next_ready().unwrap();
            assert_eq!(grant.id, ids[expected]);
            order.push(grant.tenant);
            q.release(&grant.tenant, grant.id).unwrap();
        }
        let first_c = |queue: &[char]| queue.iter().position(|t| *t == 'c').unwrap() + 1;
        assert_eq!((first_c(&arrivals), first_c(&order)), (6, 3));
        assert_eq!(order, ['a', 'b', 'c', 'a', 'b', 'c', 'a', 'a']);
        assert_eq!(q.used(), Budget::default());
        assert!(q.tenants.is_empty());
    }

    #[test]
    fn each_tenant_limit_blocks_only_that_tenant() {
        for limit in [
            Budget {
                memory_bytes: 1,
                ..POOL
            },
            Budget {
                cpu_millis: 1500,
                ..POOL
            },
            Budget { threads: 1, ..POOL },
            Budget { jobs: 1, ..POOL },
        ] {
            let mut q = Admission::new(POOL, limit, 3, 6).unwrap();
            let a = q.submit('a', UNIT).unwrap();
            let next = q.submit('a', UNIT).unwrap();
            assert_eq!(q.next_ready().unwrap().id, a);
            let b = q.submit('b', UNIT).unwrap();
            assert_eq!(q.next_ready().unwrap().id, b);
            assert_eq!(q.next_ready(), None);
            assert_eq!(q.tenant_used(&'a').jobs, 1);
            assert_eq!(q.used().jobs, 2);
            q.release(&'a', a).unwrap();
            assert_eq!(q.next_ready().unwrap().id, next);
        }
    }

    #[test]
    fn active_cancellation_cannot_overcommit_or_release_another_tenant() {
        let mut q = pool();
        let active = q.submit('a', ram(8)).unwrap();
        let waiting = q.submit('b', UNIT).unwrap();
        assert_eq!(q.next_ready().unwrap().id, active);
        let reserved = q.used();
        assert_eq!(q.cancel(&'b', active), Err(Error::UnknownJob));
        assert_eq!(q.cancel(&'a', waiting), Err(Error::UnknownJob));
        assert_eq!(q.release(&'b', active), Err(Error::UnknownJob));
        assert_eq!(q.release(&'b', waiting), Err(Error::UnknownJob));
        assert_eq!(q.cancel(&'a', active), Ok(Cancel::StopRequested));
        assert_eq!(q.cancel(&'a', active), Ok(Cancel::AlreadyRequested));
        assert_eq!(q.used(), reserved);
        assert_eq!(q.tenant_used(&'a'), reserved);
        assert_eq!(q.next_ready(), None);
        q.release(&'a', active).unwrap();
        assert_eq!(q.used(), Budget::default());
        assert_eq!(q.next_ready().unwrap().id, waiting);
        assert_eq!(q.release(&'a', active), Err(Error::UnknownJob));
        assert_eq!(q.used().jobs, 1);
        q.release(&'b', waiting).unwrap();
        assert!(q.tenants.is_empty());
    }

    #[test]
    fn large_head_allows_one_backfill_then_drains_or_cancels() {
        for cancel in [true, false] {
            let mut q = pool();
            let running = q.submit('a', ram(4)).unwrap();
            assert_eq!(q.next_ready().unwrap().id, running);
            let large = q.submit('b', ram(8)).unwrap();
            let behind = q.submit('b', UNIT).unwrap();
            let first = q.submit('c', UNIT).unwrap();
            let second = q.submit('c', UNIT).unwrap();
            assert_eq!(q.next_ready().unwrap().id, first);
            assert_eq!(q.next_ready(), None);
            q.release(&'c', first).unwrap();
            assert_eq!(q.next_ready(), None);
            if cancel {
                assert_eq!(q.cancel(&'b', large), Ok(Cancel::Removed));
                assert_eq!(q.next_ready().unwrap().id, behind);
                assert_eq!(q.next_ready().unwrap().id, second);
            } else {
                q.release(&'a', running).unwrap();
                assert_eq!(q.next_ready().unwrap().id, large);
                assert_eq!(q.next_ready(), None);
                q.release(&'b', large).unwrap();
                assert_eq!(q.next_ready().unwrap().id, second);
                assert_eq!(q.next_ready().unwrap().id, behind);
            }
        }
    }

    #[test]
    fn mixed_jobs_reconcile_both_budgets_after_every_dispatch_and_exit() {
        let work = [
            ram(7),
            UNIT,
            Demand {
                cpu_millis: 2500,
                threads: 3,
                ..UNIT
            },
            Demand {
                cpu_millis: 500,
                threads: 3,
                ..UNIT
            },
        ];
        let local = Budget { jobs: 2, ..POOL };
        // Sum the still-running grants separately from the broker's counters.
        let observed = |grants: &[Grant<char>], tenant: Option<char>| {
            let mut used = Budget::default();
            for g in grants
                .iter()
                .filter(|g| tenant.is_none() || tenant == Some(g.tenant))
            {
                used.memory_bytes += g.demand.memory_bytes;
                used.cpu_millis += g.demand.cpu_millis;
                used.threads += g.demand.threads;
                used.jobs += 1;
            }
            used
        };
        for offset in 0..work.len() {
            let mut q = Admission::new(POOL, local, 4, 12).unwrap();
            let mut active = Vec::new();
            for (i, tenant) in "abaacacbbccb".chars().enumerate() {
                q.submit(tenant, work[(i + offset) % work.len()]).unwrap();
            }
            let mut exited = 0;
            while exited < 12 {
                if let Some(job) = q.next_ready() {
                    active.push(job);
                } else {
                    let job = active.pop().expect("a nonempty queue can make progress");
                    if exited % 2 == 0 {
                        q.cancel(&job.tenant, job.id).unwrap();
                        assert_eq!(q.used().jobs as usize, active.len() + 1);
                    }
                    q.release(&job.tenant, job.id).unwrap();
                    exited += 1;
                }
                assert_eq!(q.pending() + active.len() + exited, 12);
                assert_eq!(q.used(), observed(&active, None));
                assert!(POOL.contains(q.used()));
                for tenant in ['a', 'b', 'c'] {
                    assert_eq!(q.tenant_used(&tenant), observed(&active, Some(tenant)));
                    assert!(local.contains(q.tenant_used(&tenant)));
                }
            }
            assert!(q.tenants.is_empty() && q.rotation.is_empty());
            assert_eq!(q.draining_for, None);
        }
    }

    #[test]
    fn overflowing_dimensions_and_exhausted_handles_never_wrap() {
        let max = Budget {
            memory_bytes: u64::MAX,
            cpu_millis: u32::MAX,
            threads: u32::MAX,
            jobs: u32::MAX,
        };
        for used in [
            Budget {
                memory_bytes: u64::MAX,
                ..Budget::default()
            },
            Budget {
                cpu_millis: u32::MAX - 1,
                ..Budget::default()
            },
            Budget {
                threads: u32::MAX,
                ..Budget::default()
            },
            Budget {
                jobs: u32::MAX,
                ..Budget::default()
            },
        ] {
            assert_eq!(used.reserve(UNIT, max), None);
        }
        let mut q = Admission::new(max, max, 8, 16).unwrap();
        q.last_id = u64::MAX - 2;
        let running = q.submit('a', ram(u64::MAX - 1)).unwrap();
        let waiting = q.submit('b', ram(2)).unwrap();
        assert_eq!(q.submit('c', UNIT), Err(Error::Exhausted));
        assert_eq!(q.next_ready().unwrap().id, running);
        assert_eq!(q.next_ready(), None);
        assert_eq!(q.pending(), 1);
        q.release(&'a', running).unwrap();
        assert_eq!(q.next_ready().unwrap().id, waiting);
        q.release(&'b', waiting).unwrap();
        assert_eq!(q.used(), Budget::default());
        assert!(q.tenants.is_empty());
    }
}
