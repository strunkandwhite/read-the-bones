import { Page, Route, Request } from "@playwright/test";
import cardsFixture from "../fixtures/cards-40.json" with { type: "json" };
import draftStatsFixture from "../fixtures/draft-stats.json" with { type: "json" };
import syncStatusFixture from "../fixtures/sync-status-active.json" with { type: "json" };
import liveBoardFixture from "../fixtures/live-board.json" with { type: "json" };
import seasonFixture from "../fixtures/season.json" with { type: "json" };
import sharedDeckFixture from "../fixtures/shared-deck.json" with { type: "json" };

export type Scenario = "browse" | "draft" | "shared-deck";

export type MockOverrides = {
  cards?: (route: Route, request: Request) => Promise<void> | void;
  draftStats?: object;
  syncStatus?: object;
  liveBoard?: object;
  standings?: object;
  sharedDeck?: object;
  deckPostResponse?: object;
};

export async function createMockContext(
  page: Page,
  scenario: Scenario,
  overrides: MockOverrides = {},
) {
  // Block external images and analytics
  await page.route("**/cards.scryfall.io/**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "image/png",
      body: Buffer.alloc(0),
    }),
  );
  await page.route("**/_vercel/insights/**", (route) =>
    route.fulfill({ status: 200, body: "" }),
  );

  // Build takenCards from board picks for scenarios with a live board
  const hasLiveBoard = scenario === "draft";
  const boardData = (overrides.liveBoard ?? liveBoardFixture) as {
    picks: { cardName: string; seat: number }[];
  };
  const cardsWithTaken = hasLiveBoard
    ? {
        ...cardsFixture,
        takenCards: boardData.picks.map((p) => ({
          name: p.cardName,
          seat: p.seat,
        })),
      }
    : null;

  // Base routes (all scenarios)
  if (overrides.cards) {
    await page.route("**/api/cards*", (route) =>
      overrides.cards!(route, route.request()),
    );
  } else {
    await page.route("**/api/cards*", (route) => {
      const url = new URL(route.request().url());
      const body =
        cardsWithTaken && url.searchParams.has("activeDraft")
          ? cardsWithTaken
          : cardsFixture;
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(body),
      });
    });
  }

  await page.route("**/api/draft-stats*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(overrides.draftStats ?? draftStatsFixture),
    }),
  );

  await page.route("**/api/sync-status*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(overrides.syncStatus ?? syncStatusFixture),
    }),
  );

  await page.route("**/api/sync", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ status: "no_change", picksInserted: 0 }),
    }),
  );

  // Draft board route
  if (hasLiveBoard) {
    const liveBoardBody = { ...liveBoardFixture, ...(overrides.liveBoard ?? {}) };
    await page.route("**/api/drafts/*/live*", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(liveBoardBody),
      }),
    );
  }

  // Shared deck routes
  await page.route("**/api/deck/*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(overrides.sharedDeck ?? sharedDeckFixture),
    }),
  );

  await page.route("**/api/deck", (route) => {
    if (route.request().method() === "POST") {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(
          overrides.deckPostResponse ?? { deckId: "test-deck-123" },
        ),
      });
    }
    return route.fulfill({ status: 404 });
  });

  // Season route
  await page.route("**/api/seasons/*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(seasonFixture),
    }),
  );

  // Standings route
  await page.route("**/api/drafts/*/standings*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(overrides.standings ?? { standings: [] }),
    }),
  );
}