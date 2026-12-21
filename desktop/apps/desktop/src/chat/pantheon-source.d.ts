export function terms(value: string): Set<string>
export function overlap(left: Set<string>, right: Set<string>): number
type Activity = 'checking' | 'calculating'
export function trackWork(change: (activity?: Activity) => void):
  <T>(activity: Activity, work: () => Promise<T>) => Promise<T>
export class PendingChecks {
  run<T>(key: string, expensive: boolean, work: () => Promise<T>): Promise<T>
}
