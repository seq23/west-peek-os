import { afterEach, describe, expect, it, vi } from "vitest";
import { softMax, softMin, wordCount } from "../scripts/validate/lib/soft-limit.mjs";

// no-petty-tests: a size or count of our own text warns, never fails.
describe("soft limits warn and never fail", () => {
  afterEach(() => vi.restoreAllMocks());

  it("softMax is quiet under 90% of the limit, warns inside the last 10% and past it, and never throws", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(softMax(89, 100, "t")).toBe(false);
    expect(warn).not.toHaveBeenCalled();
    expect(softMax(90, 100, "t")).toBe(true);
    expect(softMax(100, 100, "t")).toBe(true);
    expect(() => softMax(10_000, 100, "t")).not.toThrow();
    expect(softMax(10_000, 100, "t")).toBe(true);
    expect(warn.mock.calls.every(([m]) => /^SOFT LIMIT t:/.test(String(m)))).toBe(true);
  });

  it("softMin is quiet above 110% of the floor, warns inside the first 10% and below it, and never throws", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(softMin(111, 100, "t")).toBe(false);
    expect(warn).not.toHaveBeenCalled();
    expect(softMin(110, 100, "t")).toBe(true);
    expect(softMin(0, 100, "t")).toBe(true);
    expect(() => softMin(-1, 100, "t")).not.toThrow();
  });

  it("a value that could not be measured warns rather than passing quietly", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(softMax(Number.NaN, 100, "t")).toBe(true);
    expect(softMin(undefined as unknown as number, 100, "t")).toBe(true);
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it("counts words on whitespace", () => {
    expect(wordCount("  one two\nthree  ")).toBe(3);
    expect(wordCount("")).toBe(0);
  });
});
