import { test, expect } from "@playwright/test";
import { createMockContext } from "../helpers/mock-api";
import { rememberSelection } from "../helpers/selection";
import { openDraftBoard } from "../helpers/assertions";
import liveBoardFixture from "../fixtures/live-board.json" with { type: "json" };
import standingsWithMatches from "../fixtures/standings.json" with { type: "json" };

const playingBoard = {
  ...liveBoardFixture,
  phase: "playing",
  matchCount: 3,
};

test.describe("Match matrix and standings", () => {
  test.beforeEach(async ({ page }) => {
    await rememberSelection(page, { draftId: "gamma", seat: 3 });
    await createMockContext(page, "sheet-draft", {
      liveBoard: playingBoard,
      standings: standingsWithMatches,
    });
  });

  test("matrix renders in playing phase", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("table")).toBeVisible();
    await openDraftBoard(page);

    const matrix = page.locator('[data-testid="match-matrix"]');
    await expect(matrix).toBeVisible();

    // 10 seats = 10 body rows
    const rows = matrix.locator("tbody tr");
    await expect(rows).toHaveCount(10);
  });

  test("match results display with correct colors", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("table")).toBeVisible();
    await openDraftBoard(page);

    // Bob (seat 1) beat Alice (seat 3) 2-1
    // From Bob's row: cell 1-3 should show "2-1" in green (win)
    const bobVsAlice = page.locator('[data-testid="match-cell-1-3"]');
    await expect(bobVsAlice).toContainText("2-1");
    await expect(bobVsAlice).toHaveClass(/text-emerald-400/);

    // From Alice's row: cell 3-1 should show "1-2" in red (loss)
    const aliceVsBob = page.locator('[data-testid="match-cell-3-1"]');
    await expect(aliceVsBob).toContainText("1-2");
    await expect(aliceVsBob).toHaveClass(/text-red-400/);
  });

  test("OMW% and OGW% columns visible in standings", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("table")).toBeVisible();
    await openDraftBoard(page);

    // Standings table headers should include OMW% and OGW%
    await expect(page.locator("th").filter({ hasText: "OMW%" })).toBeVisible();
    await expect(page.locator("th").filter({ hasText: "OGW%" })).toBeVisible();

    // Verify actual values render — Bob has omwPct=0.5 → "50.0%"
    await expect(page.getByText("50.0%").first()).toBeVisible();
    // Alice has omwPct=0.6 → "60.0%"
    await expect(page.getByText("60.0%").first()).toBeVisible();
  });
});
