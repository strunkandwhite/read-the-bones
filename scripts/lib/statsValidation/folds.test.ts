import { describe, expect, it } from "vitest";
import { buildFolds } from "./folds";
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
