import { floorCents } from '../policy/base.ts'

export function freightCents(pallets: number, parcels: number, rebate: number): number {
  return pallets * 50 + parcels * 10 - rebate + 20
}

export function minimumCents(): number {
  return floorCents
}
