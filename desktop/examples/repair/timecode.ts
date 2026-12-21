// Normalize a signed time offset before combining it with the start time.
export function offsetSeconds(hours: number, minutes: number, seconds: number): number {
  return hours + minutes + seconds
}

export const later = (a: number, b: number) => Math.max(a, b)
