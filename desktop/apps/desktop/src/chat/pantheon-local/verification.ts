// Desktop retains the same erased runtime implementation; caller result types
// are declared by pantheon-source.d.ts.
type Activity = 'checking' | 'calculating'
type Fact = unknown
export type Working = <T>(activity: Activity, task: () => Promise<T>) => Promise<T>

// Separate live work from visible prose. Nested activity ends exactly when
// its promise settles. A calculator run takes precedence over an overlapping
// independent check. Cache hits never enter this tracker.
export function trackWork(change: (activity?: Activity) => void): Working {
  const active = { calculating: 0, checking: 0 }
  let last: Activity | undefined
  const update = () => {
    const next = active.calculating ? 'calculating' : active.checking ? 'checking' : undefined
    if (next !== last) change((last = next))
  }
  return async (kind, task) => {
    active[kind]++
    update()
    try {
      return await task()
    } finally {
      active[kind]--
      update()
    }
  }
}

// One discussion session owns one pool and abort signal. Once a round
// ends, only committed certificates in the room's own SQLite history survive.
export class PendingChecks {
  private jobs = new Map<string, Promise<Fact>>()
  private busy = 0
  private waiting: (() => void)[] = []

  run(key: string, expensive: boolean, check: () => Promise<Fact>) {
    const existing = this.jobs.get(key)
    if (existing) return existing
    const guarded = async () => {
      // Reserve a released slot for the oldest waiting job. Synchronous,
      // bounded coefficient checks require no sandbox slot.
      if (expensive) {
        if (this.busy >= 2) await new Promise<void>((resolve) => this.waiting.push(resolve))
        else this.busy++
      }
      try {
        return await check()
      } finally {
        if (expensive) {
          const wake = this.waiting.shift()
          if (wake) wake()
          else this.busy--
        }
      }
    }
    const job = guarded().finally(() => this.jobs.delete(key))
    this.jobs.set(key, job)
    return job
  }
}
