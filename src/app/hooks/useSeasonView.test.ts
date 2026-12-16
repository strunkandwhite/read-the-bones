// @vitest-environment jsdom
import { it, expect, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useSeatPeek } from "./useSeasonView";
import { useDraftStore } from "../stores/draftStore";
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock("@vercel/analytics/react", () => ({ track: vi.fn() }));
it("returns to the viewer's own seat even if the player button fires twice", () => {
  vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 500 }));
  useDraftStore.setState({ activeDraft: "mine", selectedSeat: 3 });
  const { result, rerender } = renderHook((p) => useSeatPeek(p), {
    initialProps: { deckBuilderModalOpen: false, openDeckBuilder: () => {} },
  });
  act(() => result.current("other", 5));
  rerender({ deckBuilderModalOpen: true, openDeckBuilder: () => {} });
  act(() => result.current("other", 5));
  rerender({ deckBuilderModalOpen: false, openDeckBuilder: () => {} });
  expect([useDraftStore.getState().activeDraft, useDraftStore.getState().selectedSeat]).toEqual([
    "mine",
    3,
  ]);
});
