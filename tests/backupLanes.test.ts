import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { BACKUP_SEATS, WORK_KINDS, kindLanes, lanesFor, planLanes, workerRowFor } from "../src/shared/ai/seatOrder";
import { chiefDraftLanes } from "../src/worker/services/partnerSession";
import { chiefSeats, lanesWithBackup, loadRoles, macLanes } from "../scripts/lib/model-roles.mjs";

/*
 * HER BACKUP ACCOUNTS (her rulings 10 Dec 2026): agy and Codex are taken out of West Peek OS's order and stay available
 * only behind her switch. Off (the default): no kind, and no chief's session, runs on them. On: they come only after
 * West Peek's own Claude (seat, then capped API), agy first, then Codex; every other lane keeps its kind and order.
 */
const own = (lanes: ReadonlyArray<{ lane: string }>) => lanes.map((l) => l.lane);
const isBackup = (l: string) => /^agy_|^codex_seat$/.test(l);

describe("her agy and Codex lanes sit behind her switch", () => {
  it("off: no kind uses agy or Codex, on the Worker or the Mac, and the chiefs' sessions have no Codex seat", () => {
    const table = loadRoles().table;
    for (const k of WORK_KINDS) {
      expect(own(kindLanes(k)).filter(isBackup), k).toEqual([]);
      expect(workerRowFor(k).seats, k).not.toContain("codex");
      expect(own(lanesWithBackup(table, k)).filter(isBackup), `${k} on the Mac`).toEqual([]);
      if (k !== "FIRST_READ") expect(macLanes(k).order.filter((r: string) => r === "codex" || r.startsWith("agy:")), `${k} Mac order`).toEqual([]);
    }
    expect(chiefSeats(table)).toEqual(["claude_code", "claude_api"]);
    expect(BACKUP_SEATS).toEqual(["codex"]);
  });

  it("off: every other lane keeps the plan's order", () => {
    for (const k of WORK_KINDS) expect(own(lanesFor(k, false)), k).toEqual(own(planLanes(k)).filter((l) => !isBackup(l)));
  });

  it("on: agy then Codex, only after West Peek's own Claude seat and capped API, in every kind", () => {
    for (const k of WORK_KINDS) {
      const lanes = own(lanesFor(k, true));
      const lastClaude = Math.max(lanes.lastIndexOf("claude_seat"), lanes.lastIndexOf("claude_api"));
      const backups = lanes.map((l, i) => [l, i] as const).filter(([l]) => isBackup(l));
      expect(backups.length, k).toBe(own(planLanes(k)).filter(isBackup).length);
      for (const [l, i] of backups) expect(i, `${k}: ${l} after West Peek's Claude`).toBeGreaterThan(lastClaude);
      const order = backups.map(([l]) => l);
      expect(order, `${k}: agy before Codex`).toEqual([...order].sort((a, b) => ["agy_claude", "agy_gemini", "codex_seat"].indexOf(a) - ["agy_claude", "agy_gemini", "codex_seat"].indexOf(b)));
      expect(own(lanesWithBackup(loadRoles().table, k, true)), `${k}: the Mac reads the same rule`).toEqual(lanes);
    }
    expect(chiefSeats(loadRoles().table, true)).toContain("codex");
  });

  // Her order for the chiefs, 14 Dec 2026, word for word: "claude agy cdx gemini free cloudflare openrouter claude api".
  // The same order is Boss OS's model plan (chains.json, kind agents), the source of truth.
  it("the chiefs' session follows her order: Claude seat, agy, Codex, Gemini free, Cloudflare, OpenRouter, Claude API last", () => {
    const table = loadRoles().table;
    expect(table.chief_session.lanes.map((s: { lane: string }) => s.lane)).toEqual(
      ["claude_seat", "agy_claude", "agy_gemini", "codex_seat", "gemini_free", "workers_ai_main", "openrouter_free", "claude_api"]);
    expect(chiefSeats(table, true)).toEqual(["claude_code", "agy:claude-opus-5-5-high", "agy:gemini-4-neon-high", "codex", "claude_api"]);
    expect(chiefDraftLanes()).toEqual(["google_free", "workers_ai", "openrouter_free"]);
  });

  it("the switch's default in the one list is off", () => {
    expect(JSON.parse(readFileSync(new URL("../src/shared/ai/modelOrder.json", import.meta.url), "utf8")).backup.default).toBe("off");
  });
});
