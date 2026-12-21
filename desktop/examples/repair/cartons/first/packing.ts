export function cartons(items: number, perBox: number): number {
  if (items === 0) return 0
  return Math.floor(items / perBox)
}
