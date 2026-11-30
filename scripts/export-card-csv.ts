/**
 * Export every card that has ever been in the cube as CSV.
 *
 * Rows are the current cube plus the cube snapshot of every stats-phase draft,
 * so cards cut from the cube keep their history instead of vanishing. The
 * "In Cube" column separates the two.
 *
 * Columns mirror the main card table (name, mana value, type, colors, P#) and
 * add the usual range (the card's measured 10th-90th percentile pick
 * positions) and GPWR (the stats modal's game-play win rate).
 *
 * Writes to a file rather than stdout because dotenv logs to stdout during
 * startup, which corrupts a redirected CSV.
 *
 * Usage:
 *   npx tsx scripts/export-card-csv.ts [output-path]   # default: cards.csv
 */

import { writeFileSync } from "node:fs";
import { getCards } from "../src/core/getCards";
import { getClient, type Client } from "../src/core/db/client";
import { getAllCardWinStats } from "../src/core/db/queries/winStats";
import { getTimingTable, type TimingCard } from "../src/core/db/queries/stats/timing";
import {
  loadDraftHistories,
  type DraftHistory,
} from "../src/core/db/queries/stats/draftHistories";
import { transformScryfallJson } from "../src/core/db/queries/helpers";
import { loadEnv } from "../src/core/db/ingest/utils";
import { cardNameKey } from "../src/core/cardNames";
import { normalizeColorIdentity } from "../src/core/manaColors";
import { pickScore, type DraftObservation } from "../src/core/pickScore";
import { sessionsAgoByDraft } from "../src/core/draftSessions";
import { ciMarginPct } from "../src/core/wilsonInterval";
import type { ScryCard } from "../src/core/types";

const HEADERS = [
  "Card Name",
  "MV",
  "Type",
  "Colors",
  "In Cube",
  "P#",
  "Usual Range",
  "GPWR",
  "GPWR Seats",
];

interface CardRow {
  cardName: string;
  inCurrentCube: boolean;
  pickScore: number | null;
}

async function main() {
  loadEnv();

  const outputPath = process.argv[2] ?? "cards.csv";

  const client = await getClient();
  const [{ cards, cubeCopies }, winStats, timing, histories, scryfall] = await Promise.all([
    getCards({}),
    getAllCardWinStats(client),
    getTimingTable(),
    loadDraftHistories(client),
    loadScryfallByCardKey(client),
  ]);

  const timingByKey = new Map<string, TimingCard>(
    timing.cards.map((card) => [cardNameKey(card.card_name), card])
  );

  // P# comes from getCards where it can, because that is the number the card
  // table shows. Cards it does not score (cut from the cube) fall back to the
  // same score computed from the stats-phase drafts' pools.
  const tablePickScore = new Map(
    cards
      .filter((card) => isFinite(card.weightedGeomean))
      .map((card) => [card.cardName, card.weightedGeomean])
  );
  const historyPickScore = pickScoresFromHistories(histories.drafts);

  const currentCubeNames = new Set(Object.keys(cubeCopies));
  const universe = new Set(currentCubeNames);
  for (const draft of histories.drafts) {
    for (const cardName of draft.pool.keys()) universe.add(cardName);
  }

  // Best pick score first, like the card table's default sort. Cards with no
  // pick history at all sort last.
  const rows: CardRow[] = [...universe]
    .map((cardName) => ({
      cardName,
      inCurrentCube: currentCubeNames.has(cardName),
      pickScore: tablePickScore.get(cardName) ?? historyPickScore.get(cardName) ?? null,
    }))
    .sort(
      (a, b) =>
        (a.pickScore ?? Infinity) - (b.pickScore ?? Infinity) ||
        a.cardName.localeCompare(b.cardName)
    );

  const lines = [HEADERS.join(",")];

  for (const row of rows) {
    const key = cardNameKey(row.cardName);
    const scry = scryfall.get(key);
    const ws = winStats.get(key);
    const usualRange = timingByKey.get(key)?.usual_range ?? null;

    const csvRow = [
      row.cardName,
      scry?.manaValue ?? "",
      scry?.typeLine ?? "",
      scry ? normalizeColorIdentity(scry.colorIdentity) : "C",
      row.inCurrentCube ? "Yes" : "No",
      row.pickScore !== null ? row.pickScore.toFixed(2) : "",
      usualRange ? `${usualRange.low}\u2013${usualRange.high}` : "",
      ws ? `${(ws.win_rate * 100).toFixed(1)}% \u00b1${ciMarginPct(ws.ci)}%` : "",
      ws ? ws.sample_size : "", // seats that maindecked it, not games
    ];

    lines.push(csvRow.map(csvEscape).join(","));
  }

  writeFileSync(outputPath, lines.join("\n") + "\n");

  const inCube = rows.filter((row) => row.inCurrentCube).length;
  console.log(
    `Wrote ${rows.length} cards to ${outputPath} ` +
      `(${inCube} in the current cube, ${rows.length - inCube} cut)`
  );
}

/**
 * Pick score for every card in a stats-phase draft's pool, computed the way
 * getCards does: a draft that banned the card contributes nothing.
 */
function pickScoresFromHistories(drafts: DraftHistory[]): Map<string, number> {
  const sessionsAgo = sessionsAgoByDraft(drafts);

  const picksByDraftAndCard = new Map<string, Map<string, number[]>>();
  for (const draft of drafts) {
    const byCard = new Map<string, number[]>();
    for (const pick of draft.picks) {
      const positions = byCard.get(pick.cardName) ?? [];
      positions.push(pick.pickN);
      byCard.set(pick.cardName, positions);
    }
    picksByDraftAndCard.set(draft.draftId, byCard);
  }

  const observationsByCard = new Map<string, DraftObservation[]>();
  for (const draft of drafts) {
    for (const cardName of draft.pool.keys()) {
      if (draft.bannedCardKeys.has(cardNameKey(cardName))) continue;
      const observations = observationsByCard.get(cardName) ?? [];
      observations.push({
        sessionsAgo: sessionsAgo.get(draft.draftId)!,
        pickPositions: picksByDraftAndCard.get(draft.draftId)?.get(cardName) ?? [],
        poolSize: draft.poolSize,
      });
      observationsByCard.set(cardName, observations);
    }
  }

  return new Map(
    [...observationsByCard].map(([cardName, observations]) => [cardName, pickScore(observations)])
  );
}

/**
 * Scryfall metadata for every card the database knows, keyed the way the rest
 * of the codebase keys card lookups. Cards cut from the cube are still in the
 * table, so this covers the historical rows too.
 */
async function loadScryfallByCardKey(client: Client): Promise<Map<string, ScryCard>> {
  const result = await client.execute(`SELECT name, scryfall_json FROM cards`);

  const byKey = new Map<string, ScryCard>();
  for (const row of result.rows) {
    const name = row.name as string;
    const key = cardNameKey(name);
    if (byKey.has(key)) continue;
    const scry = transformScryfallJson(row.scryfall_json as string | null, name);
    if (scry) byKey.set(key, scry);
  }
  return byKey;
}

function csvEscape(value: string | number): string {
  const s = String(value);
  if (s.includes(",") || s.includes('"') || s.includes("\n")) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
