import { test, expect } from "@playwright/test";
import { createMockContext } from "../helpers/mock-api";
import { rememberSelection } from "../helpers/selection";
import { openDraftBoard } from "../helpers/assertions";
import liveBoardFixture from "../fixtures/live-board.json" with { type: "json" };

test.describe("Draft board", () => {
  test.beforeEach(async ({ page }) => {
    await rememberSelection(page, { draftId: "gamma", seat: 3 });
    await createMockContext(page, "sheet-draft");
  });

  test("draft board opens and closes", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("table")).toBeVisible();

    await openDraftBoard(page);

    // Phase badge shows "drafting"
    await expect(page.getByText("drafting")).toBeVisible();

    // Seat names visible
    await expect(page.getByText("Alice").first()).toBeVisible();
    await expect(page.getByText("Bob").first()).toBeVisible();

    // Pick matrix shows existing picks
    await expect(page.getByText("Sol Ring").first()).toBeVisible();
    await expect(page.getByText("Brainstorm").first()).toBeVisible();

    // Close button works
    await page.getByLabel("Close draft board").click();
    await expect(page.getByText("drafting")).not.toBeVisible();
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

    // Wait for the new pick to appear in the board (poll cycle ~10s)
    await expect(page.getByText("Sylvan Library")).toBeVisible({
      timeout: 15000,
    });
  });
});
