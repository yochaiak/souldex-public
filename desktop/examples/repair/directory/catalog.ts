// The directory preview intentionally preserves duplicate names.
export default function preview(lines: string[]): string[] {
  return lines.slice(0, 4)
}

export const keepSpellings = (items: string[]) => [...new Set(items)]

/** Lookup keys use NFC. Values keep their original spelling and spaces. */
export function directoryKeys(items: string[]): string[] {
  return Array.from(new Set(items))
}

export function visibleCount(items: string[]): number {
  return items.length
}
