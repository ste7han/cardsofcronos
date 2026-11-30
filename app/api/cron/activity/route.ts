// How busy the game was last week, said once a week where the maker looks.
//
// ── WHY THIS EXISTS ──────────────────────────────────────────────────────────
//
// From 23 November 2026 somebody is paid by the week to bring people to the
// game, and whether that works is a question with three numbers in it: wallets
// that came, wallets that beat the Market, cards that were minted. Each of them
// was a database query or a contract read somebody had to remember to run. So
// this runs them on Monday and posts the answer, next to the same three from the
// week before, because a number without the one before it says nothing about
// whether anything changed.
//
// ── WHAT IT DOES NOT COUNT ───────────────────────────────────────────────────
//
// A match lost to the Market is recorded nowhere, so "beat the Market" is the
// floor of who played rather than who played. Minted is the contract's own
// counter and includes free mints granted on the allowlist, so the report also
// gives paid and free apart, from lib/mint-tally.ts — the paid half is what the
// commission below is a share of. Caveats are said in the message, because a
// number read without its caveat gets quoted without it.
//
// ── WHERE IT GOES ────────────────────────────────────────────────────────────
//
// The private room, the same one /api/cron/gas warns in: DISCORD_ALERTS if it is
// set, DISCORD_PARTNERS if not. Never a public feed.

import { db, env } from "@/lib/api";
import { LOG_RPCS, PUBLIC_RPCS, rpc } from "@/lib/cronos";
import { post } from "@/lib/discord";
import { selector } from "@/lib/evm-tx";
import { tallyMints, tallyOf } from "@/lib/mint-tally";
import { lastWeek } from "@/lib/publisher";
import { CONTRACTS } from "@/lib/revenue";
import { cursorOf, setCursor } from "@/lib/store";
import { weekEnds } from "@/lib/tournament";

export const dynamic = "force-dynamic";

/** Monday's date of the week last reported, as a day number. */
const SAID = "activity:said";
/** The paid and free totals as they stood at the last report. */
const SAID_PAID = "activity:paidCards";
const SAID_MILLI = "activity:paidMilliCro";
const SAID_FREE = "activity:freeCards";

/**
 * The share of paid mints owed to whoever runs the socials, agreed on 30
 * November 2026: ten per cent of what mints bring in, paid by hand from the
 * maker's wallet. Not by the contracts — the mint pays an immutable splitter
 * whose 50/30/20 is fixed in bytecode, and that split is what the site promises.
 */
export const COMMISSION_PERCENT = 10;

/** Counting starts at the beginning of the week the tally was introduced. */
const TALLY_FROM = Date.UTC(2026, 10, 30);

const WEEK = 7 * 86_400_000;

export async function POST(request: Request) {
  const expected = env().CRON_SECRET;
  if (!expected) {
    return Response.json(
      { error: "CRON_SECRET is missing or empty, so nothing runs." },
      { status: 503 },
    );
  }
  if (request.headers.get("x-cron-secret") !== expected) {
    return Response.json({ error: "No." }, { status: 401 });
  }

  const body = (await request.json().catch(() => ({}))) as { soft?: boolean };
  const now = Date.now();

  const ourRpc = env().CRONOS_RPC;
  const rpcs = ourRpc ? [ourRpc, ...PUBLIC_RPCS] : PUBLIC_RPCS;
  const logRpcs = ourRpc ? [ourRpc, ...LOG_RPCS] : LOG_RPCS;

  // Every tick, not only on Monday: a week of chain is too many log reads for one
  // request, a minute of it is a handful. Failing here costs this minute's scan
  // and not the report, which reads whatever the totals have reached.
  let scanned: unknown = null;
  // Whether the totals reach the chain's head. A report read off totals that are
  // still catching up would undercount the week, and the commission with it.
  let behind = true;
  try {
    const head = Number(BigInt(await rpc<string>(rpcs, "eth_blockNumber", [])));
    const ran = await tallyMints(db(), logRpcs, head, now, TALLY_FROM);
    scanned = ran;
    behind = ran !== null && ran.to < head;
  } catch (error) {
    scanned = { wrong: error instanceof Error ? error.message : String(error) };
  }

  // The week that just ended runs from `from` to `to`.
  const to = weekEnds(now) - WEEK;
  const from = to - WEEK;
  const monday = Math.floor(to / 86_400_000);
  if (body.soft === true && (await cursorOf(db(), SAID)) === monday) {
    return Response.json({ ok: true, tooSoon: true, scanned });
  }
  // Not before an hour into Monday, so the weekly payout has closed the week
  // first and its winners are on the board this reads.
  if (body.soft === true && (now < to + 3_600_000 || behind)) {
    return Response.json({ ok: true, tooSoon: true, scanned });
  }

  const week = lastWeek(now);
  const before = lastWeek(now - WEEK);
  const count = async (sql: string, ...values: unknown[]) =>
    (await db().prepare(sql).bind(...values).first<{ n: number }>())?.n ?? 0;

  const wallets = await count(`SELECT COUNT(*) AS n FROM players`);
  const newWallets = await count(`SELECT COUNT(*) AS n FROM players WHERE created_at >= ? AND created_at < ?`, from, to);
  const newBefore = await count(`SELECT COUNT(*) AS n FROM players WHERE created_at >= ? AND created_at < ?`, from - WEEK, from);
  const seen = await count(`SELECT COUNT(*) AS n FROM players WHERE seen_at >= ?`, from);
  const beat = await count(`SELECT COUNT(DISTINCT wallet) AS n FROM tournament WHERE week = ?`, week);
  const beatBefore = await count(`SELECT COUNT(DISTINCT wallet) AS n FROM tournament WHERE week = ?`, before);

  const next = await rpc<string>(rpcs, "eth_call", [
    { to: CONTRACTS.nft, data: selector("nextTokenId()") },
    "latest",
  ]);
  const minted = Number(BigInt(next) - 1n);

  const tally = await tallyOf(db());
  const paidCards = tally.paidCards - ((await cursorOf(db(), SAID_PAID)) ?? 0);
  const paidCro = (tally.paidMilliCro - ((await cursorOf(db(), SAID_MILLI)) ?? 0)) / 1000;
  const freeCards = tally.freeCards - ((await cursorOf(db(), SAID_FREE)) ?? 0);
  const commission = (paidCro * COMMISSION_PERCENT) / 100;
  const cro = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });

  const delta = (now: number, then: number) => (now === then ? "same as" : now > then ? `up from` : `down from`);
  const room = env().DISCORD_ALERTS || env().DISCORD_PARTNERS || "";
  const sent = await post(room, [
    {
      title: `Activity — ${week}`,
      color: 0x9d4edd,
      description:
        `**${newWallets}** new wallets (${delta(newWallets, newBefore)} ${newBefore} the week before) · ${wallets} in all\n` +
        `**${seen}** wallets seen since last Monday\n` +
        `**${beat}** beat a board (${delta(beat, beatBefore)} ${beatBefore} in ${before})\n` +
        `**${paidCards}** cards bought for **${cro(paidCro)} CRO** · ${COMMISSION_PERCENT}% of that is **${cro(commission)} CRO** to pay out\n` +
        `**${freeCards}** cards claimed free · ${minted.toLocaleString("en-US")} minted in all\n\n` +
        `Mints count since the last report, and from 30 November 2026 at the earliest. ` +
        `Losing to the Market is not recorded, so "beat a board" is the floor of who played.`,
    },
  ]);

  // Marked only when it landed, so a failed post is tried again next minute.
  if (sent.ok) {
    await setCursor(db(), SAID, monday, now);
    await setCursor(db(), SAID_PAID, tally.paidCards, now);
    await setCursor(db(), SAID_MILLI, tally.paidMilliCro, now);
    await setCursor(db(), SAID_FREE, tally.freeCards, now);
  }
  return Response.json({ ok: true, week, told: sent.ok, wrong: sent.wrong, newWallets, seen, beat, minted, paidCards, paidCro, freeCards, commission, scanned });
}
