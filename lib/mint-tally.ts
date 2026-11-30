// Paid and free mints, counted apart.
//
// The contract's own counter, nextTokenId, says how many cards exist and not how
// they came to: `buy` and `claim` both move it. From December 2026 somebody is
// paid a share of what mints bring in, and a free mint granted on the allowlist
// brings in nothing — so the two have to be told apart, and the only place that
// can tell them apart is the event each one emits: Bought(to, amount, paid) and
// Claimed(to, amount).
//
// Running totals, kept in the cursors table, advanced a chunk at a time by the
// activity job on every tick. The totals and the block they are good to move in
// ONE batch, which D1 runs as a transaction: a scan whose totals were written
// and whose cursor was not would count the same mints twice next minute, and a
// commission paid on a double count is money that was never earned.

import { BOUGHT, CLAIMED, logsBetween, wordAt } from "@/lib/feed";
import { CONTRACTS } from "@/lib/revenue";
import { cursorOf, type Database } from "@/lib/store";

/** Where the scan has got to. */
export const SCANNED = "mints:scanned";
/** Cards bought, all time since the scan began. */
export const PAID_CARDS = "mints:paidCards";
/** CRO those cost, in thousandths — wei would not fit in the column. */
export const PAID_MILLI = "mints:paidMilliCro";
/** Cards claimed free, all time since the scan began. */
export const FREE_CARDS = "mints:freeCards";

const CHUNK = 2000;
/** How many chunks one tick may read. Twenty is under three hours of chain. */
const CHUNKS_PER_TICK = 20;
/** Roughly how long a Cronos block takes, for finding a starting block. */
const BLOCK_MS = 420;

export interface Tally {
  paidCards: number;
  paidMilliCro: number;
  freeCards: number;
  /** The block the totals are good to, or null before the first scan. */
  scanned: number | null;
}

export async function tallyOf(db: Database): Promise<Tally> {
  return {
    paidCards: (await cursorOf(db, PAID_CARDS)) ?? 0,
    paidMilliCro: (await cursorOf(db, PAID_MILLI)) ?? 0,
    freeCards: (await cursorOf(db, FREE_CARDS)) ?? 0,
    scanned: await cursorOf(db, SCANNED),
  };
}

/**
 * Reads the mint events since the last scan and adds them to the totals.
 *
 * `startAt` is the moment to count from on the very first run, turned into a
 * block by the chain's pace. Approximate by a few blocks either way, which is
 * minutes, and only ever on that first run.
 */
export async function tallyMints(
  db: Database,
  rpcs: readonly string[],
  head: number,
  now: number,
  startAt: number,
): Promise<{ from: number; to: number; paidCards: number; freeCards: number } | null> {
  const seen = await cursorOf(db, SCANNED);
  const first = seen === null ? Math.max(0, head - Math.ceil((now - startAt) / BLOCK_MS)) : seen + 1;
  if (first > head) return null;
  const last = Math.min(head, first + CHUNK * CHUNKS_PER_TICK - 1);

  let paidCards = 0;
  let paidMilli = 0n;
  let freeCards = 0;
  for (let from = first; from <= last; from += CHUNK) {
    const to = Math.min(last, from + CHUNK - 1);
    const logs = await logsBetween(rpcs, CONTRACTS.nft!, [[BOUGHT, CLAIMED]], from, to);
    for (const log of logs) {
      const cards = Number(wordAt(log.data, 0));
      if (log.topics[0] === BOUGHT) {
        paidCards += cards;
        paidMilli += wordAt(log.data, 1) / 10n ** 15n;
      } else {
        freeCards += cards;
      }
    }
  }

  const add = (name: string, by: number) =>
    db
      .prepare(
        `INSERT INTO cursors (name, block, at) VALUES (?, ?, ?)
         ON CONFLICT (name) DO UPDATE SET block = block + excluded.block, at = excluded.at`,
      )
      .bind(name, by, now);
  await db.batch([
    add(PAID_CARDS, paidCards),
    add(PAID_MILLI, Number(paidMilli)),
    add(FREE_CARDS, freeCards),
    db
      .prepare(
        `INSERT INTO cursors (name, block, at) VALUES (?, ?, ?)
         ON CONFLICT (name) DO UPDATE SET block = MAX(block, excluded.block), at = excluded.at`,
      )
      .bind(SCANNED, last, now),
  ]);
  return { from: first, to: last, paidCards, freeCards };
}
