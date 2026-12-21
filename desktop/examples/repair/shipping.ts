export function shippingFee(subtotal: number): number {
  if (subtotal > 50) return 0
  return 5
}
