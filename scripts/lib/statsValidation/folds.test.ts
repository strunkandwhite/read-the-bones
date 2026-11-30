import { describe, expect, it } from "vitest";
import { buildFolds, newestCompleteRecordSession, type Fold } from "./folds";
import { makeDraft } from "./testFixtures";

describe("buildFolds", () => {
  it("scores a session only with 3 earlier sessions and 8 earlier drafts", () => {
    const drafts = [
      ...[1, 2, 3].flatMap((month) =>
        [1, 2, 3].map((pod) =>
          makeDraft({ draftId: `m${month}p${pod}`, draftDate: `2026-0${month}-01` })
        )
      ),
      makeDraft({ draftId: "m4", draftDate: "2026-04-01" }),
      makeDraft({ draftId: "m5", draftDate: "2026-05-01" }),
    ];
    const folds = buildFolds(drafts);

    expect(folds.map((fold) => fold.sessionDate)).toEqual([
      "2026-02-01",
      "2026-03-01",
      "2026-04-01",
      "2026-05-01",
    ]);
    expect(folds.map((fold) => fold.scored)).toEqual([false, false, true, true]);
    expect(folds[2].train).toHaveLength(9);
    expect(folds[2].targets.map((draft) => draft.draftId)).toEqual(["m4"]);
  });

  it("refuses to score when there are enough sessions but too few drafts", () => {
    const drafts = [1, 2, 3, 4].map((month) =>
      makeDraft({ draftId: `m${month}`, draftDate: `2026-0${month}-01` })
    );
    expect(buildFolds(drafts).every((fold) => !fold.scored)).toBe(true);
  });
});

describe("newestCompleteRecordSession", () => {
  function fold(sessionDate: string, optedOutSeatsByPod: number[][]): Fold {
    return {
      sessionDate,
      train: [],
      targets: optedOutSeatsByPod.map((optedOutSeats, pod) =>
        makeDraft({
          draftId: `${sessionDate}-${pod}`,
          draftDate: sessionDate,
          optedOutSeats: new Set(optedOutSeats),
        })
      ),
      scored: true,
    };
  }

  it("is the newest scored session when it has a complete-record pod", () => {
    expect(
      newestCompleteRecordSession([fold("2026-01-01", [[]]), fold("2026-02-01", [[3], []])])
    ).toEqual({ sessionDate: "2026-02-01", skipped: [] });
  });

  it("skips newer sessions in which every pod has a redacted seat, and names them", () => {
    expect(
      newestCompleteRecordSession([
        fold("2026-01-01", [[]]),
        fold("2026-02-01", [[2], [5]]),
        fold("2026-03-01", [[1]]),
      ])
    ).toEqual({ sessionDate: "2026-01-01", skipped: ["2026-03-01", "2026-02-01"] });
  });

  it("is null when no scored session has a complete-record pod", () => {
    expect(newestCompleteRecordSession([fold("2026-01-01", [[4]])])).toEqual({
      sessionDate: null,
      skipped: ["2026-01-01"],
    });
    expect(newestCompleteRecordSession([])).toEqual({ sessionDate: null, skipped: [] });
  });
});
