import { describe, it, expect } from "vitest";
import type { DraftHistory } from "./db/queries/stats/draftHistories";
import { buildTimingTable, cardObservations } from "./timingTable";
import { pickScore } from "./pickScore";
import { cardSpread, estimateOverdueHazard, pickQuantiles, pooledSpread } from "./pickTiming";
import { cardNameKey } from "./cardNames";

interface DraftOptions {
  draftId: string;
  draftDate?: string;
  pool: string[] | Record<string, number>;
  /** [pickN, seat, cardName] */
  picks: [number, number, string][];
  banned?: string[];
  optedOutSeats?: number[];
  poolSize?: number;
  totalPicks?: number;
}

function makeDraft(options: DraftOptions): DraftHistory {
  const poolEntries = Array.isArray(options.pool)
    ? options.pool.map((name): [string, number] => [name, 1])
    : Object.entries(options.pool);
  const pool = new Map(poolEntries);
  const sortedPicks = [...options.picks].sort((a, b) => a[0] - b[0]);
  return {
    draftId: options.draftId,
    draftDate: options.draftDate ?? "2026-01-01",
    numSeats: 10,
    picksPerPlayer: 45,
    doublePickAfterRound: null,
    totalPicks: options.totalPicks ?? 450,
    poolSize: options.poolSize ?? 540,
    pool,
    bannedCardKeys: new Set((options.banned ?? []).map(cardNameKey)),
    optedOutSeats: new Set(options.optedOutSeats ?? []),
    picks: sortedPicks.map(([pickN, seat, cardName]) => ({ pickN, seat, cardName })),
  };
}

describe("cardObservations", () => {
  it("gives no unpicked observation from a draft with an opted-out seat", () => {
    const drafts = [
      makeDraft({ draftId: "a", pool: ["Bolt", "Swords"], picks: [[1, 1, "Bolt"]] }),
      makeDraft({
        draftId: "b",
        pool: ["Bolt", "Swords"],
        picks: [[2, 2, "Bolt"]],
        optedOutSeats: [3],
      }),
    ];
    const swords = cardObservations(drafts).get("Swords")!;
    expect(swords.observations).toHaveLength(1);
    expect(swords.observations[0].pickPositions).toEqual([]);
  });

  it("keeps the real picks of a draft with an opted-out seat", () => {
    const drafts = [
      makeDraft({
        draftId: "b",
        pool: ["Bolt"],
        picks: [[2, 2, "Bolt"]],
        optedOutSeats: [3],
      }),
    ];
    const bolt = cardObservations(drafts).get("Bolt")!;
    expect(bolt.pickedPositions).toEqual([2]);
  });

  it("records an unpicked card at the draft's pool size", () => {
    const drafts = [makeDraft({ draftId: "a", pool: ["Bolt"], picks: [], poolSize: 500 })];
    const bolt = cardObservations(drafts).get("Bolt")!;
    expect(bolt.observations).toEqual([{ sessionsAgo: 0, pickPositions: [], poolSize: 500 }]);
    expect(bolt.pickedPositions).toEqual([]);
  });

  it("drops a draft in which the card was banned", () => {
    const drafts = [makeDraft({ draftId: "a", pool: ["Bolt"], picks: [], banned: ["Bolt"] })];
    expect(cardObservations(drafts).has("Bolt")).toBe(false);
  });

  it("ignores a card that was not in the draft's pool", () => {
    const drafts = [makeDraft({ draftId: "a", pool: ["Bolt"], picks: [[1, 1, "Swords"]] })];
    expect(cardObservations(drafts).has("Swords")).toBe(false);
  });

  it("orders multiple copies by pick number", () => {
    const drafts = [
      makeDraft({
        draftId: "a",
        pool: { Bolt: 2 },
        picks: [
          [30, 4, "Bolt"],
          [12, 2, "Bolt"],
        ],
      }),
    ];
    const bolt = cardObservations(drafts).get("Bolt")!;
    expect(bolt.observations[0].pickPositions).toEqual([12, 30]);
  });

  it("numbers sessions across the drafts given, newest first", () => {
    const drafts = [
      makeDraft({
        draftId: "old",
        draftDate: "2026-01-01",
        pool: ["Bolt"],
        picks: [[5, 1, "Bolt"]],
      }),
      makeDraft({
        draftId: "new",
        draftDate: "2026-02-01",
        pool: ["Bolt"],
        picks: [[6, 1, "Bolt"]],
      }),
    ];
    const sessions = cardObservations(drafts)
      .get("Bolt")!
      .observations.map((observation) => observation.sessionsAgo);
    expect(sessions).toEqual([1, 0]);
  });
});

describe("buildTimingTable", () => {
  function spellDrafts(): DraftHistory[] {
    return [
      makeDraft({
        draftId: "a",
        pool: ["Bolt", "Swords", "Island"],
        picks: [
          [3, 1, "Bolt"],
          [20, 2, "Swords"],
          [4, 3, "Island"],
          [40, 4, "Island"],
        ],
      }),
      makeDraft({
        draftId: "b",
        draftDate: "2026-02-01",
        pool: ["Bolt", "Swords", "Island"],
        picks: [
          [6, 1, "Bolt"],
          [10, 2, "Swords"],
          [5, 3, "Island"],
          [200, 4, "Island"],
        ],
      }),
    ];
  }

  it("records the longest draft it was built from, or the default draft without any", () => {
    const drafts = [
      makeDraft({ draftId: "ten", pool: ["Bolt"], picks: [], totalPicks: 450 }),
      makeDraft({ draftId: "twelve", pool: ["Bolt"], picks: [], totalPicks: 540 }),
    ];
    expect(buildTimingTable(drafts, new Set()).maxTotalPicks).toBe(540);
    expect(buildTimingTable([], new Set()).maxTotalPicks).toBe(450);
  });

  it("excludes lands from the pooled spread", () => {
    const drafts = spellDrafts();
    const table = buildTimingTable(drafts, new Set(["Island"]));
    const spellsOnly = pooledSpread([
      [3, 6],
      [20, 10],
    ]);
    expect(table.pooledSigma).toBeCloseTo(spellsOnly, 12);
    const withLands = buildTimingTable(drafts, new Set());
    expect(withLands.pooledSigma).not.toBeCloseTo(spellsOnly, 3);
  });

  it("matches pickScore and cardSpread for each card", () => {
    const drafts = spellDrafts();
    const table = buildTimingTable(drafts, new Set(["Island"]));
    const observations = cardObservations(drafts);
    for (const [name, { observations: cardObs }] of observations) {
      expect(table.cards.get(name)).toEqual({
        geomean: pickScore(cardObs),
        sigma: cardSpread(cardObs, table.pooledSigma),
        range: pickQuantiles(cardObs),
      });
    }
    expect(table.cards.size).toBe(3);
  });

  it("gives a card with five or more positions its quantile range", () => {
    const drafts = [1, 2, 3, 4, 5, 6].map((day) =>
      makeDraft({
        draftId: `d${day}`,
        draftDate: `2026-01-0${day}`,
        pool: ["Bolt"],
        picks: [[day * 5, 1, "Bolt"]],
      })
    );
    const table = buildTimingTable(drafts, new Set());
    const observations = cardObservations(drafts).get("Bolt")!.observations;

    expect(table.cards.get("Bolt")!.range).toEqual(pickQuantiles(observations));
    expect(table.cards.get("Bolt")!.range).not.toBeNull();
  });

  it("estimates the overdue hazard from complete-record drafts only", () => {
    const complete = makeDraft({
      draftId: "a",
      pool: ["Bolt"],
      picks: [[10, 1, "Bolt"]],
      totalPicks: 100,
    });
    const redacted = makeDraft({
      draftId: "b",
      pool: ["Bolt"],
      picks: [[90, 1, "Bolt"]],
      optedOutSeats: [3],
      totalPicks: 100,
    });
    const alone = buildTimingTable([complete], new Set());
    const withRedacted = buildTimingTable([complete, redacted], new Set());

    const aloneGeomean = alone.cards.get("Bolt")!.geomean;
    expect(alone.overdueHazard).toBe(
      estimateOverdueHazard([{ geomean: aloneGeomean, firstPickPosition: 10, totalPicks: 100 }])
    );
    const mixedGeomean = withRedacted.cards.get("Bolt")!.geomean;
    expect(withRedacted.overdueHazard).toBe(
      estimateOverdueHazard([{ geomean: mixedGeomean, firstPickPosition: 10, totalPicks: 100 }])
    );
  });

  it("exposes a card that went unpicked through the end of the draft", () => {
    const drafts = [
      makeDraft({
        draftId: "a",
        pool: ["Bolt", "Swords"],
        picks: [[10, 1, "Bolt"]],
        totalPicks: 100,
      }),
    ];
    const table = buildTimingTable(drafts, new Set());
    const boltGeomean = table.cards.get("Bolt")!.geomean;
    const swordsGeomean = table.cards.get("Swords")!.geomean;
    expect(table.overdueHazard).toBe(
      estimateOverdueHazard([
        { geomean: boltGeomean, firstPickPosition: 10, totalPicks: 100 },
        { geomean: swordsGeomean, firstPickPosition: null, totalPicks: 100 },
      ])
    );
  });

  it("does not expose banned cards", () => {
    const drafts = [makeDraft({ draftId: "a", pool: ["Bolt"], picks: [], banned: ["Bolt"] })];
    const table = buildTimingTable(drafts, new Set());
    expect(table.cards.size).toBe(0);
    expect(table.overdueHazard).toBe(0);
  });
});
