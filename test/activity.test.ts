// The Monday numbers: where they go and when they count as said.

import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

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
});
