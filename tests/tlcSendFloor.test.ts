/**
 * THE FLOOR: no email goes to a brand before 8:00 AM Central on 5 January 2027, whatever the live restart row says.
 * These run against the real floor. Other test files that are about something else stand the floor in the past.
 */
import { describe, expect, it } from "vitest";
import { BRAND_SEND_FLOOR } from "../src/shared/tlc/sendFloor";
import { BRAND_RESUME_SETTING, BRAND_SEND_SETTING, brandRestartHold, partnerChoseStop } from "../src/shared/tlc/learningClub";

const BEFORE = new Date("2027-01-05T13:59:59Z");
const AT = new Date("2027-01-05T14:00:00Z");
const row = (at: string) => ({ [BRAND_RESUME_SETTING]: at, [BRAND_SEND_SETTING]: "on" });

describe("the first day brand emails may go is fixed in code", () => {
  it("is 8:00 AM Central on 5 January 2027", () => {
    expect(BRAND_SEND_FLOOR).toBe("2027-01-05T14:00:00.000Z");
  });

  it("a missing restart row holds, before the floor and after it", () => {
    for (const now of [BEFORE, AT, new Date("2027-03-01T00:00:00Z")]) expect(brandRestartHold({}, now)).toContain("no restart date is set");
  });

  it.each([
    ["a date long past", "2026-01-01T00:00:00Z"],
    ["an earlier date edited into the live row", "2026-12-28T13:00:00Z"],
    ["one second earlier than the floor", "2027-01-05T13:59:59Z"],
  ])("%s does not open sending early", (_name, at) => {
    for (const now of [new Date("2026-12-28T15:00:00Z"), BEFORE]) {
      expect(brandRestartHold(row(at), now)).toBe("restarts Tue 5 Jan at 8:00 AM Central, the first day brand emails may go");
      expect(partnerChoseStop(row(at), now)).toBe(true);
    }
    expect(brandRestartHold(row(at), AT)).toBeNull();
    expect(partnerChoseStop(row(at), AT)).toBe(false);
  });

  it("a later date a partner set still holds past the floor, and opens at its own time", () => {
    const later = row("2027-01-12T14:00:00Z");
    expect(brandRestartHold(later, AT)).toBe("restarts Tue 12 Jan at 8:00 AM Central, set by a partner");
    expect(partnerChoseStop(later, AT)).toBe(true);
    expect(brandRestartHold(later, new Date("2027-01-12T13:59:59Z"))).not.toBeNull();
    expect(brandRestartHold(later, new Date("2027-01-12T14:00:00Z"))).toBeNull();
  });

  it("the row at the floor itself: held one second before, open at it", () => {
    expect(brandRestartHold(row("2027-01-05T14:00:00Z"), BEFORE)).not.toBeNull();
    expect(brandRestartHold(row("2027-01-05T14:00:00Z"), AT)).toBeNull();
  });
});
