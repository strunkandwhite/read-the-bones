import { test, expect } from "@playwright/test";
import { createMockContext } from "../helpers/mock-api";
import { authenticateAs } from "../helpers/auth";
import {
  openSettings,
  openDeckBuilder,
  openCardStatsModal,
} from "../helpers/assertions";
import { expectCardVisible } from "../helpers/card-table";
import liveFloatsFixture from "../fixtures/live-floats.json" with { type: "json" };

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
