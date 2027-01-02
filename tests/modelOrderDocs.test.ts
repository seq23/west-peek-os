import { readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import ORDER from "../src/shared/ai/modelOrder.json";
import { chiefOrderLanes, kindOrderText, renderOrderDoc } from "../src/shared/ai/orderText";
import { lanesFor, WORK_KINDS } from "../src/shared/ai/seatOrder";
import { chiefSeats } from "../scripts/lib/model-roles.mjs";
import { apiOutOfCredit } from "../scripts/duties/partner-session.mjs";
import { readBackupLanes } from "../src/worker/ai/backupLanes";
import type { Env } from "../src/worker/env";

const DOC = "docs/AI_GOVERNANCE.md";
const BEGIN = /<!-- model-order:begin[^>]*-->\n/;
const END = "  <!-- model-order:end -->";

describe("the order in the docs and on the page is generated from modelOrder.json", () => {
  it("docs/AI_GOVERNANCE.md holds exactly the table renderOrderDoc() makes", () => {
    const text = readFileSync(DOC, "utf8");
    const start = text.search(BEGIN);
    expect(start, "the begin marker is in the doc").toBeGreaterThan(-1);
    const from = start + (text.match(BEGIN)![0].length);
    const held = text.slice(from, text.indexOf(END));
    const want = renderOrderDoc().split("\n").map((l) => `  ${l}`).join("\n") + "\n";
    if (process.env.UPDATE_MODEL_ORDER_DOC === "1" && held !== want) {
      writeFileSync(DOC, text.slice(0, from) + want + text.slice(text.indexOf(END)));
      return;
    }
    expect(held).toBe(want);
  });

  it("West Peek's Claude seat is first, its API key second, her Codex and agy next, and no kind but the LP row's masked step lists a free lane ahead of Claude on a partner path", () => {
    const chief = chiefOrderLanes(true);
    expect(chief.slice(0, 2)).toEqual(["claude_seat", "claude_api"]);
    expect(chief.indexOf("codex_seat")).toBeGreaterThan(chief.indexOf("claude_api"));
    for (const kind of ["HIGH_STAKES", "HARD_INTERNAL", "FIRST_READ"] as const) {
      const lanes = lanesFor(kind, true).map((s) => s.lane);
      // Repo work (HARD_INTERNAL) has the API last since 1 Jan 2027: "repo work can be done on codex antigravity".
      if (kind === "HARD_INTERNAL") expect(lanes, kind).toEqual(["claude_seat", "codex_seat", "agy_claude", "agy_gemini", "claude_api"]);
      else expect(lanes.slice(0, 2), kind).toEqual(["claude_seat", "claude_api"]);
      expect(lanes.some((l) => /free|workers_ai/.test(l)), `${kind} has no free lane`).toBe(false);
      expect(kindOrderText(kind)).toContain("West Peek's Claude API key");
    }
  });

  it("the chiefs' order ends on the three free lanes, each marked to see masked text only", () => {
    const lanes = (ORDER as unknown as { chief_session: { lanes: { lane: string; masked_only?: boolean }[] } }).chief_session.lanes;
    expect(lanes.slice(-3)).toEqual([
      { lane: "workers_ai_main", masked_only: true },
      { lane: "gemini_free", masked_only: true },
      { lane: "openrouter_free", masked_only: true },
    ]);
  });

  it("the Mac's chief seats follow the file: claude, then the API, then Codex and agy only while her switch is on", () => {
    expect(chiefSeats(ORDER as never, true)).toEqual(["claude_code", "claude_api", "codex", "agy:claude-opus-5-5-high", "agy:gemini-4-neon-high"]);
    expect(chiefSeats(ORDER as never, false)).toEqual(["claude_code", "claude_api"]);
  });

  it("every kind is in the doc", () => {
    for (const k of WORK_KINDS) expect(renderOrderDoc()).toContain(`\`${k}\``);
  });
});

/** Her 18 Dec 2026 ruling: the API plan comes before free, but only the credit Anthropic gave; no credit moves on. */
describe("West Peek's Claude API runs out of credit, and the next lane takes over", () => {
  it("reads Anthropic's own out-of-credit and billing messages, and nothing else", () => {
    for (const t of ["Your credit balance is too low to access the Anthropic API", "API Error: 402", "payment_required", "billing issue: update your plan", "insufficient_credit"]) expect(apiOutOfCredit(t), t).toBe(true);
    for (const t of ["", "exited before writing its result", "API Error: 529 overloaded", "the partner asked about the 4020 budget"]) expect(apiOutOfCredit(t), t).toBe(false);
  });
});

describe("her agy and Codex switch before she has ever flipped it", () => {
  const envWith = (row: unknown) => ({ WP_OS_DB: { prepare: () => ({ first: async () => row }) } }) as unknown as Env;
  it("is on until she flips it; her flip wins either way; no row or a failed read is off", async () => {
    expect((await readBackupLanes(envWith({ backup_lanes: 0, backup_lanes_changed_at: null }))).on).toBe(true);
    expect((await readBackupLanes(envWith({ backup_lanes: 0, backup_lanes_changed_at: "2026-12-18T10:00:00Z" }))).on).toBe(false);
    expect((await readBackupLanes(envWith({ backup_lanes: 1, backup_lanes_changed_at: "2026-12-18T10:00:00Z" }))).on).toBe(true);
    expect(await readBackupLanes(envWith(null))).toEqual({ on: false, changed_at: null });
    expect(await readBackupLanes({ WP_OS_DB: { prepare: () => { throw new Error("D1 is down"); } } } as unknown as Env)).toEqual({ on: false, changed_at: null });
  });
});
