// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { useSeason } from "./useSeason";

const DATES = ["2026-12-05", "2026-10-27"];

function seasonResponse(date: string) {
  return new Response(JSON.stringify({ date, dates: DATES, pods: [] }), { status: 200 });
}

async function settle(ms = 0) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe("useSeason", () => {
  const fetchMock = vi.fn<(url: string) => Promise<Response>>();

  beforeEach(() => {
    vi.useFakeTimers();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("loads the requested season", async () => {
    fetchMock.mockImplementation(async () => seasonResponse("2026-12-05"));
    const { result } = renderHook(() => useSeason("latest"));
    expect(result.current.season).toBeNull();

    await settle();

    expect(fetchMock).toHaveBeenCalledWith("/api/seasons/latest");
    expect(result.current.season?.date).toBe("2026-12-05");
    expect(result.current.dates).toEqual(DATES);
  });

  it("ignores a slow response for a season you have switched away from", async () => {
    let releaseSlow = () => {};
    const slow = new Promise<void>((resolve) => {
      releaseSlow = resolve;
    });
    fetchMock.mockImplementation(async (url) => {
      if (url.endsWith("2026-10-27")) {
        await slow;
        return seasonResponse("2026-10-27");
      }
      return seasonResponse("2026-12-05");
    });

    const { result, rerender } = renderHook(({ date }) => useSeason(date), {
      initialProps: { date: "2026-10-27" },
    });
    rerender({ date: "2026-12-05" });
    await settle();
    releaseSlow();
    await settle();

    expect(result.current.season?.date).toBe("2026-12-05");
  });

  it("drops the old season but keeps the picker's dates while the next one loads", async () => {
    fetchMock.mockImplementationOnce(async () => seasonResponse("2026-12-05"));
    fetchMock.mockImplementation(() => new Promise(() => {}));
    const { result, rerender } = renderHook(({ date }) => useSeason(date), {
      initialProps: { date: "2026-12-05" },
    });
    await settle();

    rerender({ date: "2026-10-27" });
    await settle();

    expect(result.current.season).toBeNull();
    expect(result.current.dates).toEqual(DATES);
  });

  it("refreshes every minute and keeps the last results when a refresh fails", async () => {
    fetchMock.mockImplementationOnce(async () => seasonResponse("2026-12-05"));
    const { result } = renderHook(() => useSeason("2026-12-05"));
    await settle();

    fetchMock.mockImplementation(async () => new Response("{}", { status: 500 }));
    await settle(60_000);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.current.error).toBe("failed");
    expect(result.current.season?.date).toBe("2026-12-05");
  });

  it("recovers after a failed refresh", async () => {
    fetchMock.mockImplementationOnce(async () => {
      throw new Error("offline");
    });
    const { result } = renderHook(() => useSeason("2026-12-05"));
    await settle();
    expect(result.current.error).toBe("failed");

    fetchMock.mockImplementation(async () => seasonResponse("2026-12-05"));
    await settle(60_000);

    expect(result.current.error).toBeNull();
    expect(result.current.season?.date).toBe("2026-12-05");
  });

  it("reports an unknown season", async () => {
    fetchMock.mockImplementation(async () => new Response("{}", { status: 404 }));
    const { result } = renderHook(() => useSeason("2020-01-01"));
    await settle();

    expect(result.current.error).toBe("not-found");
  });

  it("does not poll while the tab is hidden, and refreshes when it is shown again", async () => {
    fetchMock.mockImplementation(async () => seasonResponse("2026-12-05"));
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    renderHook(() => useSeason("2026-12-05"));
    await settle();

    visibility.mockReturnValue("hidden");
    await settle(180_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    visibility.mockReturnValue("visible");
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    visibility.mockRestore();
  });

  it("stops polling once closed", async () => {
    fetchMock.mockImplementation(async () => seasonResponse("2026-12-05"));
    const { unmount } = renderHook(() => useSeason("2026-12-05"));
    await settle();
    unmount();
    await settle(180_000);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
