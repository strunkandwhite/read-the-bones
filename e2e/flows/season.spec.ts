import { test, expect, type Page } from "@playwright/test";
import { createMockContext } from "../helpers/mock-api";
import { authenticateAs } from "../helpers/auth";
import { openDraftBoard, openSettings } from "../helpers/assertions";

const seasonView = (page: Page) => page.getByRole("dialog", { name: "Season standings" });
const gammaPod = (page: Page) => page.getByRole("region", { name: "Gamma Pod" });
const deckBuilderHeading = (page: Page) => page.getByTestId("deck-builder-seat");

test.describe("Season view", () => {
  // Signed in as Alice, seat 3 of gamma.
  test.beforeEach(async ({ page }) => {
    await authenticateAs(page, { draftId: "gamma" });
    await page.addInitScript(() => {
      if (!localStorage.getItem("selectedSeats")) {
        localStorage.setItem("selectedSeats", JSON.stringify({ gamma: 3 }));
      }
    });
    await createMockContext(page, "deck-builder");
  });

  test("a link opens every pod in the season", async ({ page }) => {
    await page.goto("/?season=latest");

    await expect(gammaPod(page).getByText("2 of 3 played")).toBeVisible();
    await expect(gammaPod(page).getByTestId("match-cell-3-1")).toHaveText("2-1");
    await expect(gammaPod(page).getByTestId("match-record-3")).toHaveText("2-0");
    await expect(page.getByRole("region", { name: "Beta Pod" })).toBeVisible();
  });

  test("the link still opens on the season when the deck builder was left open", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("deckBuilderOpen", "true"));
    await page.goto("/?season=latest");

    await expect(gammaPod(page)).toBeVisible();
    await expect(deckBuilderHeading(page)).toHaveCount(0);
  });

  test("opens from Settings, and Back closes it", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("table")).toBeVisible();
    await openSettings(page);
    const link = page.getByRole("link", { name: "See every pod from 2026-03-01" });
    await expect(link).toHaveAttribute("href", "?season=2026-03-01");
    await link.click();

    await expect(gammaPod(page)).toBeVisible();
    await expect(page).toHaveURL(/\?season=/);

    await page.goBack();
    await expect(seasonView(page)).toHaveCount(0);
    await expect(page).not.toHaveURL(/season=/);
  });

  test("opens from the pod view", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("table")).toBeVisible();
    await openDraftBoard(page);
    await page.getByRole("button", { name: "Season", exact: true }).click();

    await expect(gammaPod(page)).toBeVisible();
    await expect(page.getByLabel("Close draft board")).toHaveCount(0);
  });

  test("clicking a player builds their deck, and closing it goes back", async ({ page }) => {
    const deckSaves: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "PUT" && request.url().includes("/deck-state")) {
        deckSaves.push(request.url());
      }
    });
    await page.goto("/?season=latest");

    await gammaPod(page).getByRole("button", { name: "Carol" }).click();
    await expect(deckBuilderHeading(page)).toHaveText("Carol");
    // Carol's picks, and none of Alice's
    await expect(page.getByAltText("Mana Crypt").first()).toBeVisible({ timeout: 10000 });
    await expect(page.getByAltText("Brainstorm")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Clear Deck" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Add Basic Lands" })).toHaveCount(0);

    await page.keyboard.press("Escape");
    await expect(deckBuilderHeading(page)).toHaveCount(0);
    await expect(seasonView(page)).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(seasonView(page)).toHaveCount(0);

    // Back on Alice's own seat, with nothing remembered or saved from the visit.
    await page.getByLabel("Deck Builder").click();
    await expect(deckBuilderHeading(page)).toHaveText("Alice");
    await expect(page.getByRole("button", { name: "Clear Deck" })).toBeVisible();
    const remembered = await page.evaluate(() => [
      localStorage.getItem("activeDraft"),
      localStorage.getItem("selectedSeats"),
    ]);
    expect(remembered).toEqual(["gamma", JSON.stringify({ gamma: 3 })]);
    expect(deckSaves).toEqual([]);
  });

  test("a player in another pod opens, and the viewer's own pod returns", async ({ page }) => {
    await page.goto("/?season=latest");
    const betaPod = page.getByRole("region", { name: "Beta Pod" });

    await betaPod.getByRole("button", { name: "Seat 2" }).click();
    await expect(page.getByAltText("Mana Crypt").first()).toBeVisible({ timeout: 10000 });
    await page.getByRole("button", { name: "Close", exact: true }).click();

    await expect(seasonView(page)).toBeVisible();
    await page.getByLabel("Close season standings").click();
    await expect(page.getByLabel("Pod View — gamma, Seat 3").or(page.getByLabel("Your Pick!"))).toBeVisible();
  });

  test("an opted-out player has a record but no deck", async ({ page }) => {
    await page.goto("/?season=latest");
    const betaPod = page.getByRole("region", { name: "Beta Pod" });

    await expect(betaPod.getByTestId("match-record-1")).toHaveText("1-0");
    await expect(betaPod.getByRole("button", { name: "Seat 1" })).toHaveCount(0);
  });

  test("an unknown season offers the latest one", async ({ page }) => {
    await page.route("**/api/seasons/2020-01-01", (route) =>
      route.fulfill({ status: 404, contentType: "application/json", body: "{}" }),
    );
    await page.goto("/?season=2020-01-01");

    await expect(page.getByText("No season on 2020-01-01.")).toBeVisible();
    await page.getByRole("button", { name: "Go to the latest season" }).click();
    await expect(gammaPod(page)).toBeVisible();
    await expect(page).toHaveURL(/season=latest/);
  });
});
