/* The cloud prices request counts and sizes are turned into dollars with.

   The numbers live in ./prices.json, each with the page it was read from and
   the day it was read, so a price change is a data change with its evidence
   next to it. A run against the box's MinIO has no price of its own: it is
   priced with whichever sheet the reader picks. */

import data from './prices.json';

export interface Price {
  usd: number;
  /** What `usd` buys, in the provider's own words. */
  unit: string;
  source: string;
  /** `YYYY-MM-DD` the number was read off `source`. */
  as_of: string;
}

export interface PriceSheet {
  /** The `?prices=` value. */
  id: string;
  label: string;
  /** The config dropdown's option text. */
  short: string;
  /** USD per GB-month at rest in the bucket. */
  storage: Price;
  /** USD per 1,000 writes and listings: put, post, list. */
  class_a: Price;
  /** USD per 1,000 reads and everything else: get, head, other. */
  class_b: Price;
  /** USD per 1,000 deletes. */
  delete: Price;
  /** USD per GB-month of the provider's block storage, for a local engine's data. */
  local_disk: Price & { name: string };
}

/** Bytes in the GB both providers bill storage in. */
export const BYTES_PER_GB: number = data.bytes_per_gb;

/** The first one is the default. */
export const PRICE_SHEETS: readonly PriceSheet[] = data.sheets;

export function priceSheet(id: string | null | undefined): PriceSheet {
  return PRICE_SHEETS.find((s) => s.id === id) ?? PRICE_SHEETS[0];
}
