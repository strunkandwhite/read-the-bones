import { describe, expect, it } from "vitest";
import { tryUngated, type UngatedFailure } from "./ungated";

describe("tryUngated", () => {
  it("returns the computed value and records nothing", () => {
    const failures: UngatedFailure[] = [];
    expect(tryUngated(failures, "2026-01-01", () => 42)).toBe(42);
    expect(failures).toEqual([]);
  });

  it("records a throw against its session and returns null instead of rethrowing", () => {
    const failures: UngatedFailure[] = [];
    const result = tryUngated(failures, "2026-02-01", () => {
      throw new Error("boom");
    });
    expect(result).toBeNull();
    expect(failures).toEqual([{ sessionDate: "2026-02-01", message: "boom" }]);
  });
});
