// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { SeasonModal } from "./SeasonModal";
import type { SeasonPod, SeasonResult } from "@/core/db/queries/seasons";

function makePod(overrides: Partial<SeasonPod>): SeasonPod {
  return {
    draftId: "fatal-push",
    name: "Fatal Push",
    phase: "playing",
    numSeats: 3,
    totalMatches: 3,
    seatNames: {},
    redactedSeats: [],
    standings: [],
    matches: [],
    ...overrides,
  };
}

function record(seat: number, matchWins: number, matchLosses: number) {
  return {
    seat,
    matchWins,
    matchLosses,
    gameWins: matchWins * 2,
    gameLosses: matchLosses * 2 + 1,
    omwPct: matchWins > 0 ? 1 / 3 : null,
    ogwPct: matchWins > 0 ? 0.4567 : null,
  };
}

const playingPod = makePod({
  standings: [record(3, 2, 0), record(1, 0, 1), record(2, 0, 1)],
  matches: [
    { seat1: 1, seat2: 3, seat1Wins: 0, seat2Wins: 2 },
    { seat1: 2, seat2: 3, seat1Wins: 1, seat2Wins: 2 },
  ],
});

function serveSeason(pods: SeasonPod[]) {
  const season: SeasonResult = {
    date: "2026-12-05",
    dates: ["2026-12-05", "2026-10-27"],
    pods,
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify(season), { status: 200 }))
  );
}

describe("SeasonModal", () => {
  const props = {
    date: "latest",
    escapeDisabled: false,
    onDateChange: vi.fn(),
    onSeatClick: vi.fn(),
    onClose: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("shows how far along each pod is", async () => {
    serveSeason([
      playingPod,
      makePod({ draftId: "ponder", name: "Ponder", phase: "drafting" }),
      makePod({ draftId: "etali", name: "Etali", phase: "setup" }),
    ]);
    render(<SeasonModal {...props} />);

    const fatalPush = await screen.findByRole("region", { name: "Fatal Push" });
    expect(within(fatalPush).getByText("2 of 3 played")).toBeTruthy();
    expect(within(fatalPush).getByTestId("match-matrix")).toBeTruthy();

    const ponder = screen.getByRole("region", { name: "Ponder" });
    expect(within(ponder).getByText("Still drafting")).toBeTruthy();
    expect(within(ponder).queryByTestId("match-matrix")).toBeNull();

    const etali = screen.getByRole("region", { name: "Etali" });
    expect(within(etali).getByText("Not started")).toBeTruthy();
    expect(within(etali).queryByTestId("match-matrix")).toBeNull();
  });

  it("lists full standings in order", async () => {
    serveSeason([playingPod]);
    render(<SeasonModal {...props} />);

    const standings = await screen.findByTestId("season-standings");
    const [header, ...rows] = within(standings).getAllByRole("row");
    const cellTexts = (row: HTMLElement) => [...row.children].map((cell) => cell.textContent);
    expect(cellTexts(header)).toEqual(["Player", "Match W-L", "Game W-L", "OMW%", "OGW%"]);
    expect(rows.map(cellTexts)).toEqual([
      ["Seat 3", "2-0", "4-1", "33.3%", "45.7%"],
      ["Seat 1", "0-1", "0-3", "—", "—"],
      ["Seat 2", "0-1", "0-3", "—", "—"],
    ]);
  });

  it("identifies the pod and seat of a clicked player", async () => {
    serveSeason([playingPod]);
    render(<SeasonModal {...props} />);

    fireEvent.click(await screen.findByRole("button", { name: "Seat 3" }));

    expect(props.onSeatClick).toHaveBeenCalledWith("fatal-push", 3);
  });

  it("switches seasons from the picker", async () => {
    serveSeason([playingPod]);
    render(<SeasonModal {...props} />);
    await screen.findByRole("region", { name: "Fatal Push" });

    const picker = screen.getByLabelText("Season") as HTMLSelectElement;
    expect(picker.value).toBe("2026-12-05");
    fireEvent.change(picker, { target: { value: "2026-10-27" } });

    expect(props.onDateChange).toHaveBeenCalledWith("2026-10-27");
  });

  it("closes on Escape, unless something is open on top of it", async () => {
    serveSeason([playingPod]);
    const { rerender } = render(<SeasonModal {...props} escapeDisabled />);
    await screen.findByRole("region", { name: "Fatal Push" });

    fireEvent.keyDown(document, { key: "Escape" });
    expect(props.onClose).not.toHaveBeenCalled();

    rerender(<SeasonModal {...props} escapeDisabled={false} />);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it("offers the latest season when the requested one does not exist", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 404 }))
    );
    render(<SeasonModal {...props} date="2020-01-01" />);

    expect(await screen.findByText("No season on 2020-01-01.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Go to the latest season" }));
    expect(props.onDateChange).toHaveBeenCalledWith("latest");
  });
});
