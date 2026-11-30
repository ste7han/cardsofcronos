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
// counter and includes free mints granted on the allowlist. Both are said in the
// message, because a number read without its caveat gets quoted without it.
//
// ── WHERE IT GOES ────────────────────────────────────────────────────────────
//
// The private room, the same one /api/cron/gas warns in: DISCORD_ALERTS if it is
// set, DISCORD_PARTNERS if not. Never a public feed.

import { db, env } from "@/lib/api";
import { PUBLIC_RPCS, rpc } from "@/lib/cronos";
import { post } from "@/lib/discord";
import { selector } from "@/lib/evm-tx";
import { lastWeek } from "@/lib/publisher";
import { CONTRACTS } from "@/lib/revenue";
import { cursorOf, setCursor } from "@/lib/store";
import { weekEnds } from "@/lib/tournament";

export const dynamic = "force-dynamic";

/** Monday's date of the week last reported, as a day number. */
const SAID = "activity:said";
/** The mint counter as it stood at the last report, to say what moved since. */
const MINTED = "activity:minted";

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
  // The week that just ended runs from `from` to `to`.
  const to = weekEnds(now) - WEEK;
  const from = to - WEEK;
  const monday = Math.floor(to / 86_400_000);
  if (body.soft === true && (await cursorOf(db(), SAID)) === monday) {
    return Response.json({ ok: true, tooSoon: true });
  }
  // Not before an hour into Monday, so the weekly payout has closed the week
  // first and its winners are on the board this reads.
  if (body.soft === true && now < to + 3_600_000) {
    return Response.json({ ok: true, tooSoon: true });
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

  const ourRpc = env().CRONOS_RPC;
  const rpcs = ourRpc ? [ourRpc, ...PUBLIC_RPCS] : PUBLIC_RPCS;
  const next = await rpc<string>(rpcs, "eth_call", [
    { to: CONTRACTS.nft, data: selector("nextTokenId()") },
    "latest",
  ]);
  const minted = Number(BigInt(next) - 1n);
  const mintedThen = await cursorOf(db(), MINTED);
  const mintedSince = mintedThen === null ? null : minted - mintedThen;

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
        `**${mintedSince === null ? "—" : mintedSince}** cards minted since the last report · ${minted.toLocaleString("en-US")} in all\n\n` +
        `Losing to the Market is not recorded, so "beat a board" is the floor of who played. ` +
        `Minted counts free mints too.` +
        (mintedSince === null ? ` This is the first report, so there is nothing yet to compare the mint counter to.` : ""),
    },
  ]);

  // Marked only when it landed, so a failed post is tried again next minute.
  if (sent.ok) {
    await setCursor(db(), SAID, monday, now);
    await setCursor(db(), MINTED, minted, now);
  }
  return Response.json({ ok: true, week, told: sent.ok, wrong: sent.wrong, newWallets, seen, beat, minted, mintedSince });
}
