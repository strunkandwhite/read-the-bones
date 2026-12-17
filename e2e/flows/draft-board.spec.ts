import { test, expect, type Page } from "@playwright/test";
import { createMockContext } from "../helpers/mock-api";
import { rememberSelection } from "../helpers/selection";
import { openDraftBoard } from "../helpers/assertions";
import liveBoardFixture from "../fixtures/live-board.json" with { type: "json" };

// The card table stays mounted behind the open board, so queries must be
// scoped to the modal to say anything about what the board shows.
const openBoard = (page: Page) =>
  page.locator(".fixed.inset-0").filter({ has: page.getByLabel("Close draft board") });

test.describe("Draft board", () => {
  test.beforeEach(async ({ page }) => {
    await rememberSelection(page, { draftId: "gamma", seat: 3 });
    await createMockContext(page, "sheet-draft");
  });

  test("draft board opens and closes", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("table")).toBeVisible();

    await openDraftBoard(page);

    const board = openBoard(page);
    await expect(board).toBeVisible();

    // Phase badge shows "drafting"
    await expect(board.getByText("drafting")).toBeVisible();

    // Seat names visible
    await expect(board.getByText("Alice").first()).toBeVisible();
    await expect(board.getByText("Bob").first()).toBeVisible();

    // Pick matrix shows existing picks
    await expect(board.getByText("Sol Ring").first()).toBeVisible();
    await expect(board.getByText("Brainstorm").first()).toBeVisible();

    // Close button works
    await page.getByLabel("Close draft board").click();
    await expect(board).toHaveCount(0);
  });

  test("board updates on poll", async ({ page }) => {
    let callCount = 0;
    const updatedBoard = {
      ...liveBoardFixture,
      latestPickN: 23,
      nextSeat: 4,
      picks: [
        ...liveBoardFixture.picks,
        {
          pickN: 23,
          seat: 3,
          cardName: "Sylvan Library",
          oracleId: "sylvan-library-id",
          colorIdentity: ["G"],
          manaCost: "{1}{G}",
        },
      ],
      recentPicks: [
        {
          pickN: 23,
          seat: 3,
          cardName: "Sylvan Library",
          oracleId: "sylvan-library-id",
          colorIdentity: ["G"],
          manaCost: "{1}{G}",
        },
        ...liveBoardFixture.recentPicks,
      ],
    };

    // Override live route to return updated board on 2nd+ call
    await page.unroute("**/api/drafts/*/live*");
    await page.route("**/api/drafts/*/live*", (route) => {
      callCount++;
      const body = callCount >= 2 ? updatedBoard : liveBoardFixture;
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(body),
      });
    });

    await page.goto("/");
    await expect(page.locator("table")).toBeVisible();

    await openDraftBoard(page);
    const board = openBoard(page);
    await expect(board.getByText("Sol Ring").first()).toBeVisible();

    // Before the update the board has no Sylvan Library pick.
    await expect(board.getByText("Sylvan Library")).toHaveCount(0);

    // Wait for the new pick to appear in the board (poll cycle ~10s)
    await expect(board.getByText("Sylvan Library")).toBeVisible({
      timeout: 15000,
    });
  });
});
