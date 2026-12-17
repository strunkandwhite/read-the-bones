import { test, expect } from "@playwright/test";
import { createMockContext } from "../helpers/mock-api";
import { authenticateAs } from "../helpers/auth";
import {
  openSettings,
  openDraftBoard,
  openDeckBuilder,
  openCardStatsModal,
} from "../helpers/assertions";
import { expectCardVisible } from "../helpers/card-table";
import liveBoardFixture from "../fixtures/live-board.json" with { type: "json" };
import liveFloatsFixture from "../fixtures/live-floats.json" with { type: "json" };
import standingsWithMatches from "../fixtures/standings.json" with { type: "json" };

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

test.describe("Live draft", () => {
  test.beforeEach(async ({ page }) => {
    await authenticateAs(page, { draftId: "gamma" });
    await createMockContext(page, "live-draft");

    // Mock card stats endpoint for stats modal tests
    await page.route("**/api/cards/stats*", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(cardStatsResponse),
      }),
    );
  });

  test("auth shows the signed-in seat", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("table")).toBeVisible();

    // Settings should show logged-in state
    await openSettings(page);
    await expect(
      page.getByText(/Logged in to.*Gamma Draft.*as Alice/),
    ).toBeVisible();
  });

  test("float from stats modal", async ({ page }) => {
    let floatPutFired = false;
    await page.unroute("**/api/drafts/*/float*");
    await page.route("**/api/drafts/*/float*", (route) => {
      if (route.request().method() === "PUT") {
        floatPutFired = true;
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ ok: true }),
        });
      }
      // GET returns current floats (without this card so it shows Float button)
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(liveFloatsFixture),
      });
    });

    await page.goto("/");
    await expect(page.locator("table")).toBeVisible();

    // Open stats modal for a card that is NOT floated (Sylvan Library is not taken or floated)
    await expectCardVisible(page, "Sylvan Library");
    await openCardStatsModal(page, "Sylvan Library");

    // Click "Float" button (exact match to avoid "Unfloat")
    const floatBtn = page.getByRole("button", { name: /^Float$/i });
    await expect(floatBtn).toBeVisible();
    await floatBtn.click();

    await expect(async () => {
      expect(floatPutFired).toBe(true);
    }).toPass({ timeout: 3000 });
  });

  test("unfloat from stats modal", async ({ page }) => {
    let floatDeleteFired = false;
    await page.unroute("**/api/drafts/*/float*");
    await page.route("**/api/drafts/*/float*", (route) => {
      if (route.request().method() === "DELETE") {
        floatDeleteFired = true;
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ ok: true }),
        });
      }
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(liveFloatsFixture),
      });
    });

    await page.goto("/");
    await expect(page.locator("table")).toBeVisible();

    // Phyrexian Arena is in the floats fixture — should show "Unfloat"
    await expectCardVisible(page, "Phyrexian Arena");
    await openCardStatsModal(page, "Phyrexian Arena");

    const unfloatBtn = page.getByRole("button", { name: /Unfloat/ });
    await expect(unfloatBtn).toBeVisible();
    await unfloatBtn.click();

    await expect(async () => {
      expect(floatDeleteFired).toBe(true);
    }).toPass({ timeout: 3000 });
  });

});

test.describe("Match matrix and standings (in-app)", () => {
  test.beforeEach(async ({ page }) => {
    await authenticateAs(page, { draftId: "gamma" });

    await createMockContext(page, "live-draft", {
      liveBoard: { ...liveBoardFixture, phase: "playing", matchCount: 3 },
      standings: standingsWithMatches,
    });

    // Mock match POST endpoint
    await page.route("**/api/drafts/*/match*", (route) => {
      if (route.request().method() === "POST") {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ ok: true }),
        });
      }
      return route.fulfill({ status: 404 });
    });
  });

  test("own row is highlighted", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("table")).toBeVisible();
    await openDraftBoard(page);

    // Alice is seat 3, so the 3rd row should have the blue highlight
    const matrix = page.locator('[data-testid="match-matrix"]');
    const rows = matrix.locator("tbody tr");
    // Seat 3 = index 2 (0-based)
    const aliceRow = rows.nth(2);
    await expect(aliceRow).toHaveClass(/bg-blue-500\/10/);
  });

  test("unplayed cells in own row show editable affordance", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("table")).toBeVisible();
    await openDraftBoard(page);

    // Alice (seat 3) vs Dave (seat 4) — no match played, should have dashed border
    const cell = page.locator('[data-testid="match-cell-3-4"]');
    const dashedSpan = cell.locator("span");
    await expect(dashedSpan).toHaveClass(/border-dashed/);
  });

  test("inline editing flow", async ({ page }) => {
    let matchBody: unknown = null;
    // Override match route to capture the POST body
    await page.unroute("**/api/drafts/*/match*");
    await page.route("**/api/drafts/*/match*", async (route) => {
      if (route.request().method() === "POST") {
        matchBody = JSON.parse(route.request().postData() ?? "{}");
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ ok: true }),
        });
      } else {
        await route.fulfill({ status: 404 });
      }
    });

    await page.goto("/");
    await expect(page.locator("table")).toBeVisible();
    await openDraftBoard(page);

    // Click an unplayed cell in Alice's row (seat 3 vs seat 4)
    const cell = page.locator('[data-testid="match-cell-3-4"]');
    await cell.click();

    // Input should appear
    const input = page.locator('[data-testid="match-input"]');
    await expect(input).toBeVisible();

    // Type a valid result and submit
    await input.fill("2-1");
    await input.press("Enter");

    // Verify the match POST was made with correct data
    await expect(async () => {
      expect(matchBody).toEqual({
        opponent_seat: 4,
        wins: 2,
        losses: 1,
      });
    }).toPass({ timeout: 3000 });
  });

  test("invalid input rejected", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("table")).toBeVisible();
    await openDraftBoard(page);

    // Click an unplayed cell in Alice's row (seat 3 vs seat 5)
    const cell = page.locator('[data-testid="match-cell-3-5"]');
    await cell.click();

    const input = page.locator('[data-testid="match-input"]');
    await expect(input).toBeVisible();

    // Type an invalid result (1-0 — neither side reached 2 wins)
    await input.fill("1-0");
    await input.press("Enter");

    // Error message should appear
    await expect(page.getByText("one side must be 2")).toBeVisible();
  });

  test("escape cancels editing", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("table")).toBeVisible();
    await openDraftBoard(page);

    // Click an unplayed cell in Alice's row
    const cell = page.locator('[data-testid="match-cell-3-6"]');
    await cell.click();

    const input = page.locator('[data-testid="match-input"]');
    await expect(input).toBeVisible();

    // Type something then press Escape
    await input.fill("2-0");
    await input.press("Escape");

    // Input should disappear
    await expect(input).not.toBeVisible();
  });

  test("clear button deletes a reported match", async ({ page }) => {
    let deleteBody: unknown = null;
    await page.unroute("**/api/drafts/*/match*");
    await page.route("**/api/drafts/*/match*", async (route) => {
      if (route.request().method() === "DELETE") {
        deleteBody = JSON.parse(route.request().postData() ?? "{}");
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ success: true, seat1: 2, seat2: 3, deleted: true }),
        });
      } else {
        await route.fulfill({ status: 404 });
      }
    });

    await page.goto("/");
    await expect(page.locator("table")).toBeVisible();
    await openDraftBoard(page);

    // Alice (seat 3) beat Carol (seat 2) 2-1 — her own row's cell has a result
    const cell = page.locator('[data-testid="match-cell-3-2"]');
    await expect(cell).toContainText("2-1");
    await cell.click();

    const clearButton = page.locator('[data-testid="match-delete"]');
    await expect(clearButton).toBeVisible();
    await clearButton.click();

    await expect(async () => {
      expect(deleteBody).toEqual({ opponent_seat: 2 });
    }).toPass({ timeout: 3000 });

    // The pending-deletion overlay keeps the cell empty even though the mocked
    // standings response still contains the match.
    await expect(cell).not.toContainText("2-1");
  });

  test("clear button is absent for a cell with no result", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("table")).toBeVisible();
    await openDraftBoard(page);

    // Alice (seat 3) vs Dave (seat 4) — unplayed
    await page.locator('[data-testid="match-cell-3-4"]').click();
    await expect(page.locator('[data-testid="match-input"]')).toBeVisible();
    await expect(page.locator('[data-testid="match-delete"]')).toHaveCount(0);
  });

  test("clearing the input and pressing Enter deletes the match", async ({ page }) => {
    let deleteBody: unknown = null;
    await page.unroute("**/api/drafts/*/match*");
    await page.route("**/api/drafts/*/match*", async (route) => {
      if (route.request().method() === "DELETE") {
        deleteBody = JSON.parse(route.request().postData() ?? "{}");
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ success: true, seat1: 2, seat2: 3, deleted: true }),
        });
      } else {
        await route.fulfill({ status: 404 });
      }
    });

    await page.goto("/");
    await expect(page.locator("table")).toBeVisible();
    await openDraftBoard(page);

    await page.locator('[data-testid="match-cell-3-2"]').click();
    const input = page.locator('[data-testid="match-input"]');
    await input.fill("");
    await input.press("Enter");

    await expect(async () => {
      expect(deleteBody).toEqual({ opponent_seat: 2 });
    }).toPass({ timeout: 3000 });
  });

  test("blurring an emptied cell cancels without deleting", async ({ page }) => {
    let sawDelete = false;
    await page.unroute("**/api/drafts/*/match*");
    await page.route("**/api/drafts/*/match*", async (route) => {
      if (route.request().method() === "DELETE") sawDelete = true;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ success: true }),
      });
    });

    await page.goto("/");
    await expect(page.locator("table")).toBeVisible();
    await openDraftBoard(page);

    const cell = page.locator('[data-testid="match-cell-3-2"]');
    await cell.click();
    const input = page.locator('[data-testid="match-input"]');
    await input.fill("");
    await input.blur();

    await expect(input).not.toBeVisible();
    await expect(cell).toContainText("2-1");
    expect(sawDelete).toBe(false);
  });
});

test.describe("Deck builder (in-app)", () => {
  test.beforeEach(async ({ page }) => {
    await authenticateAs(page, { draftId: "gamma" });
    await createMockContext(page, "deck-builder");
    await page.route("**/api/cards/stats*", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(cardStatsResponse),
      }),
    );
  });

  test("floated cards appear in the deck builder as removable", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("table")).toBeVisible();

    await openDeckBuilder(page);

    // Phyrexian Arena is in the floats fixture; a floated card carries the
    // speculative remove control, so it is part of the card's accessible name.
    const arenaCard = page.getByRole("button", {
      name: /Phyrexian Arena.*Remove speculative card/,
    });
    await expect(arenaCard).toBeVisible({ timeout: 10000 });
  });
});
