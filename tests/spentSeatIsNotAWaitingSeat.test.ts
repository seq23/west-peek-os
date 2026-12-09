import { describe, expect, it } from "vitest";
import { seatThatCouldServe, seatsOutOfUsageSaid } from "../src/worker/services/blocks";
import type { DeviceRow } from "../src/worker/ai/subscriptionSeats";

const now = new Date("2026-12-09T16:15:00Z");
const row = (o: Partial<DeviceRow>): DeviceRow => ({
  seat: "claude_code", device_id: "mac", hostname: "Mac", agent_version: "3", last_seen_at: now.toISOString(),
  exhausted_until: null, exhausted_reason: null, capabilities_json: "[]", ...o,
} as DeviceRow);

describe("a seat whose plan is spent is not a seat that will answer (wc_1d6a2b09, 9 Dec 2026)", () => {
  const rows = [
    row({ device_id: "mac", exhausted_until: "2026-12-11T13:00:00Z", exhausted_reason: "weekly limit" }),
    row({ device_id: "mac-jobs", agent_version: "jobs-1", capabilities_json: '["local_job"]' }),
    row({ seat: "codex", device_id: "mac", exhausted_until: "2026-12-10T08:15:00Z" }),
  ];
  it("the jobs claimer on a spent seat does not make the seat look usable", () => {
    expect(seatThatCouldServe(rows, false, now)).toBeNull();
  });
  it("says who is out and when the first plan returns", () => {
    const said = seatsOutOfUsageSaid(rows, now) ?? "";
    expect(said).toMatch(/out of usage/);
    expect(said).toContain("2026-12-10 08:15");
  });
  it("an unspent seat still serves", () => {
    expect(seatThatCouldServe([row({})], false, now)?.seat).toBe("claude_code");
  });
});
