import { test, expect } from "@playwright/test";
import { createMockContext } from "../helpers/mock-api";
import { rememberSelection } from "../helpers/selection";
import { openDeckBuilder } from "../helpers/assertions";
import deckStateFixture from "../fixtures/deck-state.json" with { type: "json" };
import liveFloatsFixture from "../fixtures/live-floats.json" with { type: "json" };

const DECK_STATE_KEY = "localDeckState:gamma:3";
const FLOATS_KEY = "localFloats:gamma:3";

test.describe("Deck builder", () => {
  test.beforeEach(async ({ page }) => {
    await rememberSelection(page, { draftId: "gamma", seat: 3 });
    // Seed only a fresh profile, so an edit made in the test survives a reload.
    await page.addInitScript(
      ({ deckStateKey, floatsKey, deckState, floats }) => {
        if (localStorage.getItem(deckStateKey) === null) {
          localStorage.setItem(deckStateKey, JSON.stringify(deckState));
        }
        if (localStorage.getItem(floatsKey) === null) {
          localStorage.setItem(floatsKey, JSON.stringify(floats));
        }
      },
      {
        deckStateKey: DECK_STATE_KEY,
        floatsKey: FLOATS_KEY,
        deckState: deckStateFixture,
        floats: liveFloatsFixture.cards,
      },
    );
    await createMockContext(page, "sheet-draft");

    // Mock card stats endpoint
    await page.route("**/api/cards/stats*", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          pick: { drafts_in_pool: 1, times_picked: 1, avg_pick: 5, median_pick: 5, geomean_pick: 5 },
          pick_history: [],
          pick_distribution: [],
          times_banned: 0,
          color_pair_breakdown: [],
        }),
      }),
    );
  });

  test("opens on active draft with header", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("table")).toBeVisible();

    await openDeckBuilder(page);

    // Header shows draft name (Gamma Draft from draftMetadata)
    await expect(page.getByText("Gamma Draft")).toBeVisible();

    // Header shows seat info — Alice (seat 3's display name)
    await expect(page.getByText("Alice")).toBeVisible();
  });

  test("loads saved state", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("table")).toBeVisible();

    await openDeckBuilder(page);

    // Wait for the deck builder panel to render with cards.
    // Picked cards: Brainstorm, Cryptic Command (seat 3's picks from board)
    // Added cards: Phyrexian Arena, Growth Spiral (from localFloats)
    // Cards render as <img alt="name"> inside a role="button" wrapper when imageUri
    // is present; getByRole("button") is the correct selector here.
    await expect(page.getByRole("button", { name: "Brainstorm" }).first()).toBeVisible({ timeout: 10000 });
    await expect(page.getByRole("button", { name: "Cryptic Command" }).first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Phyrexian Arena" }).first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Growth Spiral" }).first()).toBeVisible();
  });

  test("move card between zones", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("table")).toBeVisible();

    await openDeckBuilder(page);

    // Wait for deck to load — Brainstorm should appear in the deck builder as a button
    const brainstormBtn = page.getByRole("button", { name: "Brainstorm", exact: true });
    await expect(brainstormBtn).toBeVisible({ timeout: 10000 });

    // Drag Brainstorm from deck to the sideboard zone using pointer events.
    // dnd-kit uses PointerSensor with activationConstraint distance: 5.
    // The sideboard zone appears first in the DOM (above the deck zone).
    // Locate the first droppable area within the sideboard section.
    const sideboardLabel = page.getByText("Sideboard", { exact: true });
    await expect(sideboardLabel).toBeVisible();

    const brainstormBox = await brainstormBtn.boundingBox();
    const sideboardBox = await sideboardLabel.boundingBox();
    expect(brainstormBox).not.toBeNull();
    expect(sideboardBox).not.toBeNull();

    // Perform the drag with pointer events
    await page.mouse.move(
      brainstormBox!.x + brainstormBox!.width / 2,
      brainstormBox!.y + brainstormBox!.height / 2,
    );
    await page.mouse.down();
    // Move enough pixels to activate dnd-kit's distance constraint
    await page.mouse.move(
      brainstormBox!.x + brainstormBox!.width / 2,
      brainstormBox!.y + brainstormBox!.height / 2 - 10,
      { steps: 3 },
    );
    // Move to the sideboard area
    await page.mouse.move(
      sideboardBox!.x + sideboardBox!.width / 2,
      sideboardBox!.y + sideboardBox!.height + 20,
      { steps: 15 },
    );
    await page.mouse.up();

    // The move is saved to the browser: Brainstorm is now in the sideboard.
    await expect(async () => {
      const stored = await page.evaluate((key) => localStorage.getItem(key), DECK_STATE_KEY);
      const saved = JSON.parse(stored ?? "{}");
      const sideboardCards = Object.values<string[]>(saved.zones?.sideboard ?? {}).flat();
      expect(sideboardCards).toContain("Brainstorm");
    }).toPass({ timeout: 8000 });
  });

  test("add basic lands", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("table")).toBeVisible();

    await openDeckBuilder(page);

    // Wait for deck to load (cards render as role="button" wrappers around card images)
    await expect(page.getByRole("button", { name: "Brainstorm" }).first()).toBeVisible({ timeout: 10000 });

    // Click "Add Basic Lands" button
    await page.getByRole("button", { name: "Add Basic Lands" }).click();

    // Dialog should appear
    await expect(page.getByRole("heading", { name: "Add Basic Lands" })).toBeVisible();

    // Click + next to Plains twice
    const plainsRow = page.locator("text=Plains").locator("..");
    const plusBtn = plainsRow.locator("button", { hasText: "+" });
    await plusBtn.click();
    await plusBtn.click();

    // Plains count should show 2
    await expect(plainsRow.locator("text=2")).toBeVisible();

    // Click Save
    await page.getByRole("button", { name: "Save" }).click();

    // Dialog should close
    await expect(page.getByRole("heading", { name: "Add Basic Lands" })).not.toBeVisible();
  });

  test("clear deck", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("table")).toBeVisible();

    await openDeckBuilder(page);

    // Wait for cards to load (cards render as role="button" wrappers around card images)
    await expect(page.getByRole("button", { name: "Brainstorm" }).first()).toBeVisible({ timeout: 10000 });

    // Click "Clear Deck" button
    await page.getByRole("button", { name: "Clear Deck" }).click();

    // After clearing, deck count should show 0
    // The "Deck" zone label should show 0 total
    await expect(page.locator("text=/^Deck$/").locator("..").getByText("0").first()).toBeVisible({ timeout: 5000 });
  });

  test("share deck", async ({ page }) => {
    let deckPostFired = false;

    // Grant clipboard permission
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);

    await page.unroute("**/api/deck");
    await page.route("**/api/deck", (route) => {
      if (route.request().method() === "POST") {
        deckPostFired = true;
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ deckId: "test-deck-123" }),
        });
      }
      return route.fulfill({ status: 404 });
    });

    await page.goto("/");
    await expect(page.locator("table")).toBeVisible();

    await openDeckBuilder(page);
    // Wait for deck to load (cards render as role="button" wrappers around card images)
    await expect(page.getByRole("button", { name: "Brainstorm" }).first()).toBeVisible({ timeout: 10000 });

    // Click "Share Deck" button
    const shareBtn = page.getByRole("button", { name: "Share Deck" });
    await expect(shareBtn).toBeVisible();
    await shareBtn.click();

    // Verify POST to /api/deck was made
    await expect(async () => {
      expect(deckPostFired).toBe(true);
    }).toPass({ timeout: 3000 });

    // Button should show "Copied!" after successful share
    await expect(page.getByRole("button", { name: "Copied!" })).toBeVisible({ timeout: 3000 });
  });

  test("save persistence", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("table")).toBeVisible();

    await openDeckBuilder(page);
    // Wait for deck to load (cards render as role="button" wrappers around card images)
    await expect(page.getByRole("button", { name: "Brainstorm" }).first()).toBeVisible({ timeout: 10000 });

    // Modify the deck — clear it to trigger a save
    await page.getByRole("button", { name: "Clear Deck" }).click();

    // The edit is written to the browser's saved state for this seat.
    await expect(async () => {
      const stored = await page.evaluate((key) => localStorage.getItem(key), DECK_STATE_KEY);
      const saved = JSON.parse(stored ?? "{}");
      const deckCards = Object.values<string[]>(saved.zones?.deck ?? {}).flat();
      expect(deckCards).toEqual([]);
    }).toPass({ timeout: 8000 });

    // After a reload the cleared deck is still what's on screen (the deck
    // builder reopens itself, as it was left open).
    await page.reload();
    await expect(page.locator("table")).toBeVisible();
    await expect(page.getByRole("button", { name: "Clear Deck" })).toBeVisible({ timeout: 10000 });
    await expect(page.locator("text=/^Deck$/").locator("..").getByText("0").first()).toBeVisible({ timeout: 5000 });
  });
});
