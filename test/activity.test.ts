// The Monday numbers: where they go and when they count as said.

import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it, vi } from "vitest";

import { BOUGHT, CLAIMED } from "@/lib/feed";
import { tallyMints, tallyOf } from "@/lib/mint-tally";
import type { Database, Statement } from "@/lib/store";

const route = readFileSync(new URL("../app/api/cron/activity/route.ts", import.meta.url), "utf8");

describe("the weekly activity report", () => {
  it("goes to the private room and never a public feed", () => {
    expect(route).toContain("env().DISCORD_ALERTS || env().DISCORD_PARTNERS");
    expect(route).not.toMatch(/DISCORD_SOLO|DISCORD_PVE|TELEGRAM_FEED/);
  });

  it("is only marked as said when the post landed", () => {
    // Otherwise one failed webhook call loses that week's report for good.
    expect(route).toMatch(/if \(sent\.ok\) \{\s*await setCursor\(db\(\), SAID/);
  });

  it("waits for the weekly payout to have closed the week", () => {
    expect(route).toContain("now < to + 3_600_000");
  });

  it("does not report off mint totals that are still catching up", () => {
    expect(route).toContain("now < to + 3_600_000 || behind");
  });
});

describe("the mint tally", () => {
  const tally = readFileSync(new URL("../lib/mint-tally.ts", import.meta.url), "utf8");

  it("tells a bought card from a free one by the event it came with", () => {
    // nextTokenId moves for both, and the commission is a share of the paid ones.
    expect(tally).toContain("[[BOUGHT, CLAIMED]]");
    expect(tally).toMatch(/if \(log\.topics\[0\] === BOUGHT\)/);
  });

  it("moves the totals and the scan cursor together, so nothing is counted twice", () => {
    const batch = tally.slice(tally.indexOf("await db.batch(["));
    expect(batch).toContain("PAID_CARDS");
    expect(batch).toContain("FREE_CARDS");
    expect(batch).toContain("SCANNED");
  });
});

describe("counting mints", () => {
  /** Cursors in memory, understanding the two upserts the tally writes. */
  function fakeDb() {
    const cursors = new Map<string, number>();
    const statement = (sql: string, values: unknown[] = []): Statement => ({
      bind: (...more: unknown[]) => statement(sql, more),
      first: async <T,>() => {
        const value = cursors.get(values[0] as string);
        return (value === undefined ? null : { block: value }) as T;
      },
      all: async () => ({ results: [] }) as never,
      run: async () => {
        const [name, by] = values as [string, number];
        const had = cursors.get(name);
        cursors.set(name, had === undefined ? by : sql.includes("block + excluded.block") ? had + by : Math.max(had, by));
        return {} as never;
      },
    } as unknown as Statement);
    const db = {
      prepare: (sql: string) => statement(sql),
      batch: async (all: Statement[]) => Promise.all(all.map((one) => one.run())),
    } as unknown as Database;
    return { db, cursors };
  }

  const pad = (n: bigint) => n.toString(16).padStart(64, "0");
  const bought = (cards: number, cro: number) => ({
    topics: [BOUGHT, "0x" + "0".repeat(64)],
    data: "0x" + pad(BigInt(cards)) + pad(BigInt(cro) * 10n ** 18n),
  });
  const claimed = (cards: number) => ({ topics: [CLAIMED, "0x" + "0".repeat(64)], data: "0x" + pad(BigInt(cards)) });

  afterEach(() => vi.unstubAllGlobals());

  it("keeps bought and free apart, and does not count a range twice", async () => {
    const asked: number[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
      const from = Number(JSON.parse(init.body).params[0].fromBlock);
      asked.push(from);
      // Mints in the first chunk only.
      const result = asked.length === 1 ? [bought(10, 150), claimed(60), bought(2, 24)] : [];
      return { json: async () => ({ result }) } as Response;
    });
    const { db } = fakeDb();
    await tallyMints(db, ["https://rpc.example"], 1_000_000, 0, 0);
    await tallyMints(db, ["https://rpc.example"], 1_000_000, 0, 0);
    const tally = await tallyOf(db);
    expect(tally.paidCards).toBe(12);
    expect(tally.paidMilliCro).toBe(174_000);
    expect(tally.freeCards).toBe(60);
    // The second run started where the first ended rather than at the start.
    expect(new Set(asked).size).toBe(asked.length);
  });
});
