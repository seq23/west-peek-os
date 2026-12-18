/**
 * THE ORDER, IN WORDS, GENERATED FROM modelOrder.json (finding 5, 18 Dec 2026: the AI controls page and
 * docs/AI_GOVERNANCE.md said an order the file did not hold). Nothing here holds an order: it only names the lanes of
 * the file's own lists, so a page or a doc that uses it cannot drift. tests/modelOrderDocs.test.ts fails when
 * docs/AI_GOVERNANCE.md differs from `renderOrderDoc()`.
 */
import ORDER_TABLE from "./modelOrder.json";
import { lanesFor, WORK_KINDS, type WorkClass } from "./seatOrder";

export const LANE_NAME: Readonly<Record<string, string>> = Object.freeze({
  claude_seat: "West Peek's Claude seat",
  claude_api: "West Peek's Claude API key (only while it has credit)",
  codex_seat: "Codex (her plan)",
  agy_claude: "agy Claude (her plan)",
  agy_gemini: "agy Gemini (her plan)",
  gemini_free: "Gemini free",
  openrouter_free: "OpenRouter free",
  workers_ai_main: "Cloudflare Workers AI",
  workers_ai_cf2: "Cloudflare Workers AI (second account)",
});

const nameOf = (lane: string): string => LANE_NAME[lane] ?? lane;
const BACKUP_LANES = new Set((ORDER_TABLE as unknown as { backup: { lanes: string[] } }).backup.lanes);

/** The chiefs' (Wren's and Walker's) order, with her switch on or off. Pure. */
export function chiefOrderLanes(backupOn: boolean): string[] {
  const lanes = (ORDER_TABLE as unknown as { chief_session: { lanes: { lane: string }[] } }).chief_session.lanes.map((s) => s.lane);
  return backupOn ? lanes : lanes.filter((l) => !BACKUP_LANES.has(l));
}

export const chiefOrderText = (backupOn: boolean): string => chiefOrderLanes(backupOn).map(nameOf).join(" → ");

/** One kind's order with her switch on (the default until she flips it). Pure. */
export const kindOrderText = (kind: WorkClass, backupOn = true): string => lanesFor(kind, backupOn).map((s) => nameOf(s.lane) + (s.masked_only ? " (names masked)" : "")).join(" → ");

const KIND_WHAT: Readonly<Record<string, string>> = {
  HIGH_STAKES: "money, customers, partners and outsiders, anything hard to undo",
  HARD_INTERNAL: "code builds and fixes, plans, reviews",
  READING: "sorting, briefs, research on public text",
  BULK_WRITING: "public writing in bulk",
  FIRST_READ: "the first read of a partner's mail or ask",
  LP: "real LP data only",
};

/** The markdown table in docs/AI_GOVERNANCE.md, between the two model-order markers. Pure. */
export function renderOrderDoc(): string {
  const rows = WORK_KINDS.map((k) => `| \`${k}\` | ${KIND_WHAT[k] ?? ""} | ${kindOrderText(k)} |`);
  return [
    "| Kind | What it is | Order (her switch on, the default until she flips it off) |",
    "|---|---|---|",
    ...rows,
    `| Chiefs' sessions (Wren, Walker) | their own turns | ${chiefOrderText(true)} |`,
  ].join("\n");
}
