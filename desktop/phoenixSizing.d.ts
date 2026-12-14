export type SizingConfig = {
  symbol: string
  asOf: number
  baseLotsDecimals: number
  tiers: { maxLeverage: number; maxSizeBaseLots: number }[]
}
export function validSizing(config: unknown, symbol: string, now?: number): config is SizingConfig
export function leverageAtLots(config: SizingConfig, absoluteLots: number): number
export function isAllowedSizing(
  config: SizingConfig,
  sizingUsd: number,
  multiplier: number,
  entry: number,
  side: 'Long' | 'Short',
  live: boolean,
  netBaseLots?: number,
  orderLots?: number,
): boolean
export function maxSizingLeverage(
  config: SizingConfig,
  sizingUsd: number,
  entry: number,
  side: 'Long' | 'Short',
  live: boolean,
  netBaseLots?: number,
  lotsAtMultiplier?: (multiplier: number) => number,
): number
