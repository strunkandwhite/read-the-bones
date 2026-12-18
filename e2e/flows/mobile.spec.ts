import { test, expect } from "@playwright/test";
import { createMockContext } from "../helpers/mock-api";
import { rememberSelection } from "../helpers/selection";
import { openCardStatsModal } from "../helpers/assertions";
import { scrollCardTable, getVisibleCardNames } from "../helpers/card-table";

// Minimal card stats response for the stats modal
const cardStatsResponse = {
  pick: {
    drafts_in_pool: 3,
    times_picked: 2,
    avg_pick: 10,
    median_pick: 9,
    geomean_pick: 8.5,
  },
  pick_history: [
    {
      draftId: "alpha",
      draftName: "Alpha Draft",
      draftDate: "2026-01-01",
      pickPosition: 8,
      picked: true,
      numSeats: 10,
    },
  ],
  pick_distribution: [0, 1, 0, 1, 0],
  times_banned: 0,
  color_pair_breakdown: [],
};

// The reported failures were on a 375x667 iPhone SE. Headless Chrome has no
// browser chrome, so vh and dvh are identical here and this suite cannot see
// the clipping bug — it covers the priority flow's reachability only.
test.describe("Mobile priority flow", () => {
  test.beforeEach(async ({ page }) => {
    await rememberSelection(page, { draftId: "gamma", seat: 3 });
    await createMockContext(page, "draft");
    await page.route("**/api/cards/stats*", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(cardStatsResponse),
      }),
    );
  });

  test("card table renders and scrolls", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("table")).toBeVisible();

    const before = await getVisibleCardNames(page);
    expect(before.length).toBeGreaterThan(0);

    await scrollCardTable(page, 400);

    const after = await getVisibleCardNames(page);
    expect(after.length).toBeGreaterThan(0);
    expect(after).not.toEqual(before);
  });

  test("the card modal fits the viewport and its close button is reachable", async ({ page }) => {
    await page.goto("/");
    await openCardStatsModal(page, "Sylvan Library");

    const close = page.getByLabel("Close");
    await expect(close).toBeVisible();

    const box = await close.boundingBox();
    const viewport = page.viewportSize()!;
    expect(box).not.toBeNull();
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height);
  });

  test("the Add to Deck Builder button is reachable and tappable", async ({ page }) => {
    await page.goto("/");
    await openCardStatsModal(page, "Sylvan Library");

    const add = page.getByRole("button", { name: "Add to Deck Builder" });
    await expect(add).toBeVisible();

    // Actionability includes a hit-target test: fails if
    // anything overlays the button at its tap point.
    await add.click({ trial: true });
  });

  test("the Deck Builder button shows the seat's picks while taken cards are hidden", async ({
    page,
  }) => {
    await page.goto("/");
    const rows = page.locator("tbody tr[data-index]");
    const brainstorm = rows.filter({ hasText: "Brainstorm" });
    await expect(rows.first()).toBeVisible();
    await expect(brainstorm).toHaveCount(0);

    const deckBuilder = page.getByRole("button", { name: "Deck Builder" });
    await deckBuilder.click();
    await expect(rows).toHaveCount(2);
    await expect(brainstorm).toHaveCount(1);
    await expect(rows.filter({ hasText: "Cryptic Command" })).toHaveCount(1);

    await deckBuilder.click();
    await expect(brainstorm).toHaveCount(0);
  });
});

test.describe("Season view on a phone", () => {
  test("shows full standings without the grid or player links", async ({ page }) => {
    await createMockContext(page, "browse");
    await page.goto("/?season=latest");

    const gammaPod = page.getByRole("region", { name: "Gamma Pod" });
    const standings = gammaPod.getByTestId("season-standings");
    await expect(standings.getByRole("row").nth(1).getByRole("cell")).toHaveText([
      "Alice",
      "2-0",
      "4-1",
      "33.0%",
      "33.0%",
    ]);
    const fits = await standings.evaluate((el) => el.scrollWidth <= el.clientWidth);
    expect(fits).toBe(true);
    await expect(gammaPod.getByTestId("match-matrix")).toBeHidden();
    await expect(gammaPod.getByRole("button")).toHaveCount(0);
  });
});
