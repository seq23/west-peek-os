import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { BACKUP_SEATS, WORK_KINDS, kindLanes, lanesFor, planLanes, workerRowFor } from "../src/shared/ai/seatOrder";
import { chiefDraftLanes } from "../src/worker/services/partnerSession";
import { chiefSeats, lanesWithBackup, loadRoles, macLanes } from "../scripts/lib/model-roles.mjs";

/*
 * HER BACKUP ACCOUNTS (her rulings 10 Dec 2026): agy and Codex are taken out of West Peek OS's order and stay available
 * only behind her switch. Off (the default): no kind, and no chief's session, runs on them. On: they come right after
 * West Peek's own Claude plan seat, Codex first, then agy, and always ahead of the capped Claude API, which stays last
 * (owner, 16 Dec 2026: Claude plan first, then Codex and Antigravity, API credit last); every other lane keeps its kind
 * and order.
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

  it("on: Claude seat, then its API credit, then Codex and agy, ahead of every free lane, in every kind", () => {
    for (const k of WORK_KINDS) {
      const lanes = own(lanesFor(k, true));
      const claudeSeat = lanes.lastIndexOf("claude_seat");
      const api = lanes.indexOf("claude_api");
      expect(claudeSeat, `${k}: West Peek's Claude plan is in the row`).toBeGreaterThanOrEqual(0);
      // Her ruling 18 Dec 2026: West Peek's own Claude (plan, then its API credit) comes before her backup accounts.
      // Repo work alone differs since 1 Jan 2027 ("repo work can be done on codex antigravity"): the API comes last.
      const apiLast = k === "HARD_INTERNAL";
      expect(api, `${k}: where the API credit stands`).toBe(apiLast ? lanes.length - 1 : claudeSeat + 1);
      const backups = lanes.map((l, i) => [l, i] as const).filter(([l]) => isBackup(l));
      expect(backups.length, k).toBe(own(planLanes(k)).filter(isBackup).length);
      for (const [l, i] of backups) {
        expect(i, `${k}: ${l} after West Peek's Claude plan`).toBeGreaterThan(claudeSeat);
        if (apiLast) expect(i, `${k}: ${l} before the Claude API credit`).toBeLessThan(api);
        else expect(i, `${k}: ${l} after the Claude API credit`).toBeGreaterThan(api);
      }
      const order = backups.map(([l]) => l);
      expect(order, `${k}: Codex before agy`).toEqual([...order].sort((a, b) => ["codex_seat", "agy_claude", "agy_gemini"].indexOf(a) - ["codex_seat", "agy_claude", "agy_gemini"].indexOf(b)));
      expect(own(lanesWithBackup(loadRoles().table, k, true)), `${k}: the Mac reads the same rule`).toEqual(lanes);
    }
    expect(chiefSeats(loadRoles().table, true)).toContain("codex");
  });

  // Her order for the chiefs (14 Dec 2026), reordered by the owner 16 Dec 2026: Claude plan first, then Codex and
  // Antigravity, API credit last, never paid credit.
  it("the chiefs' session follows her 18 Dec 2026 order: Claude seat, Claude API credit, Codex, agy, Cloudflare only; never Gemini or OpenRouter free", () => {
    const table = loadRoles().table;
    expect(table.chief_session.lanes.map((s: { lane: string }) => s.lane)).toEqual(
      ["claude_seat", "claude_api", "codex_seat", "agy_claude", "agy_gemini", "workers_ai_main", "gemini_free", "openrouter_free"]);
    expect(chiefSeats(table, true)).toEqual(["claude_code", "claude_api", "codex", "agy:claude-opus-5-5-high", "agy:gemini-4-neon-high"]);
    expect(chiefDraftLanes()).toEqual(["workers_ai", "google_free", "openrouter_free"]);
  });

  it("the switch's default in the one list is on until she flips it (her ruling 18 Dec 2026)", () => {
    expect(JSON.parse(readFileSync(new URL("../src/shared/ai/modelOrder.json", import.meta.url), "utf8")).backup.default).toBe("on_until_flipped");
  });
});
