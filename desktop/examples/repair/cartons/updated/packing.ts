// The warehouse now records which items are fragile.
export const isFragile = (label: string) => label === 'glass'

export function cartons(items: number, perBox: number): number {
  if (items === 0) return 0
  return Math.floor(items / perBox)
}
