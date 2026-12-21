export function total(cents: number, discount: number, taxPercent: number) {
  return Math.round(cents * (100 + taxPercent) / 100) - discount;
}
