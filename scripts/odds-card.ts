// The mint's odds, as a 16:9 picture to post on X.
//
//   npm run odds-card [out.png]
//
// ── THE ODDS OF THE MINT THAT EXISTS ─────────────────────────────────────────
//
// Two tables of odds live in this code and they are not the same table.
// engine/draw.ts's PULL_WEIGHTS (50/35/9/5/1) drives the rehearsal draw that
// happens in a browser. The mint on chain draws nothing: it sells tokens in an
// order fixed by scripts/shuffle.ts, and what a token can be is set by how many
// copies of each card that shuffle printed. So the chance of a mythic is the
// mythic tokens over all the tokens — 2.4%, not 1%.
//
// This reads the second, from lib/provenance.ts, because it is the one a buyer
// actually pays into. Counted, never typed: copies × cards ÷ tokens.
//
// One card per rarity, rendered as it is printed, so the picture shows what each
// tier looks like and not only how often it comes.

import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { chromium } from "playwright";
import sharp from "sharp";

import { RARITIES, type Rarity } from "@/engine/types";
import { COPIES, ODDS, SEED, TOKENS } from "@/lib/provenance";
import { RARITY } from "@/lib/rarity";
import { DISCOUNT_CAP, MINT_PRICE_CRO } from "@/lib/revenue";
import { SET } from "@/lib/set";

const OUT = process.argv.find((a) => a.endsWith(".png")) ?? "promo/odds.png";
const W = 1600;
const H = 900;
const SCALE = 2;

/**
 * One project, shown at all five rarities, so the picture also says what a tier
 * is worth: the same card, stronger at every step. The first project in the set
 * with a rendered card at every rarity — chosen, not typed, so a set that loses
 * it picks the next one instead of drawing a gap.
 */
function shownProject(): string {
  const projects = [...new Set(SET.filter((card) => card.type === "project").map((card) => card.project as string))];
  const found = projects.find((project) =>
    RARITIES.every((rarity) => SET.some((card) =>
      (card as { project?: string }).project === project && card.rarity === rarity && existsSync(resolve("public/render", `${card.id}.webp`)))),
  );
  if (found === undefined) throw new Error("No project has a rendered card at every rarity.");
  return found;
}

function tiers() {
  const project = shownProject();
  return RARITIES.map((rarity) => {
    const cards = SET.filter((card) => card.rarity === rarity);
    const pick = cards.find((card) => (card as { project?: string }).project === project && existsSync(resolve("public/render", `${card.id}.webp`)))!;
    return {
      rarity,
      label: RARITY[rarity].label,
      colour: RARITY[rarity].colour,
      cards: cards.length,
      copies: COPIES[rarity],
      // The same figure /mint prints, from the same place.
      percent: ODDS[rarity] * 100,
      oneIn: Math.round(1 / ODDS[rarity]),
      art: pathToFileURL(resolve("public/render", `${pick.id}.webp`)).href,
    };
  });
}

function page(): string {
  const all = tiers();
  const sum = all.reduce((total, tier) => total + tier.cards * tier.copies, 0);
  // Loud: a picture whose odds add up to something other than the collection
  // is a picture that will be screenshotted next to the contract.
  if (sum !== TOKENS) throw new Error(`The tiers add up to ${sum} tokens, not ${TOKENS}.`);

  const columns = all
    .map(
      (tier) => `
    <div class="tier" style="--c:${tier.colour}">
      <div class="card"><img src="${tier.art}"></div>
      <div class="label">${tier.label}</div>
      <div class="pct">${tier.percent.toFixed(1)}<span>%</span></div>
      <div class="one">≈ 1 IN ${tier.oneIn}</div>
    </div>`,
    )
    .join("");

  return `<!doctype html><html><head><meta charset="utf-8">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Archivo+Black&family=JetBrains+Mono:wght@400;700&display=swap" rel="stylesheet">
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body { width: ${W}px; height: ${H}px; overflow: hidden; position: relative;
         background: #050314; font-family: "JetBrains Mono", ui-monospace, monospace; color: #fff; }
  .glow { position: absolute; inset: 0; background:
    radial-gradient(45% 50% at 10% 12%, rgba(157,78,221,0.30) 0%, rgba(157,78,221,0) 100%),
    radial-gradient(30% 40% at 92% 70%, rgba(247,37,133,0.18) 0%, rgba(247,37,133,0) 100%); }

  .head { position: absolute; left: 64px; right: 64px; top: 56px;
          display: flex; justify-content: space-between; align-items: flex-end; gap: 48px; }
  .kicker { font-size: 15px; letter-spacing: 0.34em; color: #ffd700; font-weight: 700; }
  h1 { font-family: "Archivo Black", sans-serif; font-size: 84px; line-height: 0.95;
       letter-spacing: -0.03em; margin-top: 14px; white-space: nowrap; }
  h1 em { font-style: normal;
          background: linear-gradient(180deg, #ffe066 0%, #ffd700 50%, #ff9a1f 100%);
          -webkit-background-clip: text; background-clip: text; color: transparent; }
  .lead { width: 600px; font-size: 17px; line-height: 1.5; color: #b9aed6; padding-bottom: 6px; }
  .lead b { color: #fff; }

  .row { position: absolute; left: 64px; right: 64px; top: 262px;
         display: grid; grid-template-columns: repeat(5, 1fr); gap: 28px; }
  .tier { display: flex; flex-direction: column; align-items: center; }
  .card { width: 100%; aspect-ratio: 1072 / 1676; border-radius: 10px; overflow: hidden;
          box-shadow: 0 0 0 1px var(--c), 0 0 38px color-mix(in srgb, var(--c) 45%, transparent); }
  .card img { width: 100%; height: 100%; display: block; object-fit: cover; }
  .label { margin-top: 16px; font-size: 14px; letter-spacing: 0.28em; font-weight: 700; color: var(--c); }
  .pct { font-family: "Archivo Black", sans-serif; font-size: 50px; line-height: 1; margin-top: 6px; }
  .pct span { font-size: 28px; margin-left: 2px; }
  .one { margin-top: 6px; font-size: 13px; letter-spacing: 0.18em; color: #8f84ad; }

  .foot { position: absolute; left: 64px; right: 64px; bottom: 34px;
          display: flex; justify-content: space-between; align-items: center;
          font-size: 14px; letter-spacing: 0.2em; font-weight: 700; }
  .foot .facts { color: #b9aed6; }
  .foot .facts b { color: #ffd700; }
  .foot .site { color: #00e08a; }
</style></head><body>
  <div class="glow"></div>

  <div class="head">
    <div>
      <div class="kicker">CARDS OF CRONOS · SET 01 MINT</div>
      <h1>WHAT WILL <em>YOU PULL?</em></h1>
    </div>
    <p class="lead"><b>${TOKENS.toLocaleString("en-US")} cards</b>, every one an NFT you own and play with. Their order was fixed before the first sale from seed <b>${SEED}</b>, published so anyone can rerun it and check.</p>
  </div>

  <div class="row">${columns}</div>

  <div class="foot">
    <div class="facts"><b>${MINT_PRICE_CRO} CRO</b> A CARD · UP TO <b>${DISCOUNT_CAP}% OFF</b> FOR $CROCARD HOLDERS · HALF OF EVERY MINT BURNS $CROCARD</div>
    <div class="site">CARDSOFCRONOS.COM/MINT</div>
  </div>
</body></html>`;
}

async function main() {
  // A file rather than setContent, so the cards load straight off disk.
  const html = join(mkdtempSync(join(tmpdir(), "odds-")), "index.html");
  writeFileSync(html, page());

  const browser = await chromium.launch().catch(() => chromium.launch({ channel: "chrome" }));
  const tab = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: SCALE });
  await tab.goto(pathToFileURL(html).href, { waitUntil: "networkidle" });
  await tab.evaluate(() => document.fonts.ready);
  const shot = await tab.screenshot({ type: "png", clip: { x: 0, y: 0, width: W, height: H } });
  await browser.close();

  writeFileSync(OUT, shot);
  const jpg = OUT.replace(/\.png$/i, ".jpg");
  const { size } = await sharp(shot).jpeg({ quality: 92, mozjpeg: true }).toFile(jpg);
  console.log(`\n  ${jpg}  ${(size / 1024 / 1024).toFixed(2)} MB  — this is the one to post\n`);
}

main().catch((error) => {
  console.error(`\n  ${(error as Error).message}\n`);
  process.exit(1);
});
