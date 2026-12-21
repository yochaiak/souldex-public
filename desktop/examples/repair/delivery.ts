import { regularFeeCents } from './pricing-policy.ts'

export function deliveryCents(orderCents: number): number {
  if (orderCents > 10000) return 0
  return regularFeeCents
}
