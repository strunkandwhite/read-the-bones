// @vitest-environment jsdom
import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { DraftBoardCell } from "./DraftBoardCell";

describe("DraftBoardCell", () => {
  afterEach(() => {
    cleanup();
  });

  // --- Redaction marker: pickN <= latestPickN gate ------------------------

  it("renders [REDACTED] for a redacted seat's completed pick", () => {
    render(
      <DraftBoardCell
        cardName={null}
        colorIdentity={[]}
        isRedacted={true}
        pickN={3}
        latestPickN={10}
      />
    );
    expect(screen.getByText("[REDACTED]")).toBeTruthy();
  });

  it("leaves a redacted seat's future picks blank", () => {
    render(
      <DraftBoardCell
        cardName={null}
        colorIdentity={[]}
        isRedacted={true}
        pickN={30}
        latestPickN={10}
      />
    );
    expect(screen.queryByText("[REDACTED]")).toBeNull();
  });

  it("shows [REDACTED] exactly at the boundary (pickN === latestPickN)", () => {
    // Catches an off-by-one that used `pickN < latestPickN` instead of `<=`.
    render(
      <DraftBoardCell
        cardName={null}
        colorIdentity={[]}
        isRedacted={true}
        pickN={10}
        latestPickN={10}
      />
    );
    expect(screen.getByText("[REDACTED]")).toBeTruthy();
  });

  it("stays blank one pick past the boundary (pickN === latestPickN + 1)", () => {
    // Paired with the previous test: together they pin the comparison to
    // exactly `<=` rather than `<` (would fail this one) or `<=` with a
    // stray +1/-1 (would fail one of the two).
    render(
      <DraftBoardCell
        cardName={null}
        colorIdentity={[]}
        isRedacted={true}
        pickN={11}
        latestPickN={10}
      />
    );
    expect(screen.queryByText("[REDACTED]")).toBeNull();
  });

  it("never shows [REDACTED] for a non-redacted cell, regardless of pickN/latestPickN", () => {
    // Catches an implementation that dropped the `isRedacted &&` term.
    render(
      <DraftBoardCell
        cardName={null}
        colorIdentity={[]}
        isRedacted={false}
        pickN={3}
        latestPickN={10}
      />
    );
    expect(screen.queryByText("[REDACTED]")).toBeNull();
  });

  it("shows the real card name (not [REDACTED]) for a non-redacted cell with a pick", () => {
    render(
      <DraftBoardCell
        cardName="Lightning Bolt"
        colorIdentity={["R"]}
        isRedacted={false}
        pickN={3}
        latestPickN={10}
      />
    );
    expect(screen.getByText("Lightning Bolt")).toBeTruthy();
    expect(screen.queryByText("[REDACTED]")).toBeNull();
  });

  // --- Next-pick highlight -------------------------------------------------

  it("draws the next-pick cell with a pulsing 2px dashed border", () => {
    const { container } = render(
      <DraftBoardCell cardName={null} colorIdentity={[]} isActive latestPickN={10} />
    );
    const cell = container.querySelector("td")!;
    expect(cell.style.borderStyle).toBe("dashed");
    expect(cell.style.borderWidth).toBe("2px");
    expect(cell.style.animation).toContain("pulse-border");
  });

  it("draws an ordinary cell with a plain solid border and no animation", () => {
    const { container } = render(
      <DraftBoardCell cardName="Lightning Bolt" colorIdentity={["R"]} latestPickN={10} />
    );
    const cell = container.querySelector("td")!;
    expect(cell.style.borderStyle).toBe("solid");
    expect(cell.style.borderWidth).toBe("1px");
    expect(cell.style.animation).not.toContain("pulse-border");
  });
});
