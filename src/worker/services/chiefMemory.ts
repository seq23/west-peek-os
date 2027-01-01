import type { Env } from "../env";
import { redactInputs } from "../ai/scrub";
import { chiefSessionFor } from "../../shared/work/chiefOfStaff";
import { SESSION_ASK_STATUSES } from "../../shared/work/localJobs";
import { carriesAlertWords } from "./alertMarks";
import { sessionAsker, type PartnerSessionRow } from "./partnerSession";

/**
 * WHAT THE EARLIER TURNS WERE DOING (1 Jan 2027). A Wren or Walker turn that dies mid-item must not take the item's
 * story with it: the next turn, on any card, on the Mac or on GitHub, is told what was asked, done, promised and next
 * to be checked.
 *
 * NOTHING NEW IS WRITTEN, so a hard kill cannot lose it: the claim writes the run row as a turn starts
 * (subscription_seat_run), every tool call writes its DECIDED row before it runs (agent_action_log), and every saved
 * ask is on the card's session (partner_session.report_json). This file only reads them back, so there is no second
 * copy of anybody's words to keep, leak or expire; an item leaves the note when its card closes or is purged, and
 * after MEMORY_DAYS with no turn (it is counted, not silently dropped).
 *
 * Off until owner_operating_control.chief_memory is 1. West Peek's own database only.
 *
 * Copied from: boss-os scripts/ops/simone.mjs (simoneMemory: earlier notes are read first, as context that authorizes
 * nothing) and migrations/0443 (a matter leaves the list when it is ended) @ 48d67c566326dc3892734e3cfcb9aad9306ac97a
 */
export const MEMORY_DAYS = 14;
export const MEMORY_MAX_CHARS = 8_000;
const MEMORY_MAX_ITEMS = 8;
const STEPS_PER_ITEM = 15;

export const MEMORY_NOT_READ =
  "Your notes from earlier turns were NOT READ this time. Something may be unfinished: do not say that nothing was open, and check a thing was not already done before you do it.";

/** STOPPED: the last try ended without finishing. NOT_REPORTED: a try is still out. OPEN: it reported; the card is open. */
export type MatterStatus = "STOPPED" | "NOT_REPORTED" | "OPEN";

export interface Matter {
  card_id: string;
  /** null when the card is private and is not the one this turn works: its words never ride along. */
  title: string | null;
  state: string;
  status: MatterStatus;
  this_item: boolean;
  last_try: string;
  attempt: number;
  asks: { status: string; words: string | null; wait: { who: string | null; until: string } | null }[];
  steps: { tool: string; outward: boolean; outcome: string | null }[];
}

export type MatterRead = { read: true; items: Matter[]; older: number } | { read: false; why: string };

interface MatterRow {
  card_id: string;
  title: string;
  state: string;
  model_access: string | null;
  requested_by_email: string | null;
  source: PartnerSessionRow["source"];
  requested_by: string;
  report_json: string | null;
  run_id: string;
  status: string;
  attempt_count: number;
  tried_at: string;
  said: string | null;
}

const clean = (text: unknown, max: number) => redactInputs([String(text ?? "").replace(/\s+/g, " ").trim()]).inputs[0]!.slice(0, max);

function savedAsks(json: string | null, hide: boolean): Matter["asks"] {
  let listed: unknown;
  try { listed = (JSON.parse(json ?? "{}") as { asks?: unknown } | null)?.asks; } catch { return []; }
  if (!Array.isArray(listed)) return [];
  return listed.slice(0, 10).map((raw) => {
    const ask = (raw ?? {}) as { words?: unknown; status?: unknown; wait?: { who?: unknown; until?: unknown } };
    const status = SESSION_ASK_STATUSES.find((s) => s === ask.status) ?? "NOT_DONE";
    const until = status === "WAITING" && typeof ask.wait?.until === "string" ? clean(ask.wait.until, 30) : "";
    return { status, words: hide ? null : clean(ask.words, 200), wait: until ? { who: hide ? null : clean(ask.wait?.who, 100), until } : null };
  });
}

function statusOf(row: MatterRow, currentRun: string): MatterStatus {
  // The run this turn holds was claimed before: the earlier try of this very turn never reported.
  if (row.run_id === currentRun) return "STOPPED";
  if (row.status === "CLAIMED") return "NOT_REPORTED";
  // A report that says "failed" is a turn that stopped part way (partner-session.mjs), though the run is REPORTED.
  return row.status !== "REPORTED" || row.said === "failed" ? "STOPPED" : "OPEN";
}

/**
 * A CHIEF'S OPEN ITEMS, newest try first. The one read the note is made from, and the seam for the work queue
 * (hold/step5-queue-wp): `read: false` is "not read", never an empty list. `current` is the turn asking, so its own
 * first try is not reported back to it. `onlyAsker` keeps the other partner to the items they asked for themselves.
 */
export async function readMatters(env: Env, chiefId: string, opts: { now?: Date; current?: { runId: string; cardId: string }; onlyAsker?: string } = {}): Promise<MatterRead> {
  const now = opts.now ?? new Date();
  const currentRun = opts.current?.runId ?? "";
  try {
    const rows = (await env.WP_OS_DB.prepare(
      `SELECT c.id AS card_id, c.title, c.state, c.model_access, c.requested_by_email, s.source, s.requested_by, s.report_json,
              r.id AS run_id, r.status, r.attempt_count, COALESCE(r.claimed_at, r.updated_at) AS tried_at,
              CASE WHEN r.status = 'REPORTED' AND json_valid(r.output_text) THEN json_extract(r.output_text, '$.status') END AS said
         FROM work_card c
         JOIN partner_session s ON s.work_card_id = c.id
         JOIN subscription_seat_run r ON r.id = (
              SELECT x.id FROM subscription_seat_run x
               WHERE x.work_card_id = c.id AND x.task_class = 'partner-session' AND x.attempt_count > 0
                 AND NOT (x.id = ?2 AND x.attempt_count <= 1)
               ORDER BY COALESCE(x.claimed_at, x.updated_at) DESC, x.rowid DESC LIMIT 1)
        WHERE c.owner_id = ?1 AND c.firm_scope = 'west-peek' AND c.state IN ('OPEN', 'IN_PROGRESS', 'BLOCKED')
        ORDER BY tried_at DESC LIMIT 200`,
    ).bind(chiefId, currentRun).all<MatterRow>()).results ?? [];

    const mine = rows.filter((row) => !opts.onlyAsker || sessionAsker(row, row).toLowerCase() === opts.onlyAsker);
    const since = new Date(now.getTime() - MEMORY_DAYS * 86_400_000).toISOString();
    const recent = mine.filter((row) => row.tried_at >= since);
    // The item in hand first, then what stopped, then what is still out, then what is only open.
    const rank = { STOPPED: 0, NOT_REPORTED: 1, OPEN: 2 };
    const weigh = (row: MatterRow) => (row.card_id === opts.current?.cardId ? -1 : rank[statusOf(row, currentRun)]);
    const shown = [...recent].sort((a, b) => weigh(a) - weigh(b)).slice(0, MEMORY_MAX_ITEMS);

    const items: Matter[] = [];
    for (const row of shown) {
      const thisItem = row.card_id === opts.current?.cardId;
      // A private card, or one carrying alert words from outside, lends no words to another card's turn.
      const hide = !thisItem && (row.model_access === "PRIVATE_MODEL_ONLY" || await carriesAlertWords(env, row.card_id));
      const steps = (await env.WP_OS_DB.prepare(
        `SELECT d.tool, d.kind, f.outcome
           FROM agent_action_log d
           LEFT JOIN agent_action_log f ON f.call_id = d.call_id AND f.phase = 'FINISHED'
          WHERE d.run_id IN (SELECT id FROM subscription_seat_run WHERE work_card_id = ?1 AND task_class = 'partner-session')
            AND d.agent_id = ?2 AND d.phase = 'DECIDED' AND d.decision = 'ALLOW'
          ORDER BY d.rowid DESC LIMIT ${STEPS_PER_ITEM}`,
      ).bind(row.card_id, chiefId).all<{ tool: string; kind: string; outcome: string | null }>()).results ?? [];
      items.push({
        card_id: row.card_id,
        title: hide ? null : clean(row.title, 160),
        state: row.state,
        status: statusOf(row, currentRun),
        this_item: thisItem,
        last_try: row.tried_at,
        attempt: row.attempt_count,
        asks: savedAsks(row.report_json, hide),
        steps: steps.reverse().map((s) => ({ tool: s.tool, outward: s.kind === "outward", outcome: s.outcome })),
      });
    }
    return { read: true, items, older: mine.length - items.length };
  } catch (err) {
    // The error's kind only: a database message can carry a row's words.
    console.error(`chief memory not read for ${chiefId}: ${err instanceof Error ? err.name : "error"}`);
    return { read: false, why: "the board could not be read" };
  }
}

const SAYS: Record<MatterStatus, string> = {
  STOPPED: "STOPPED PART WAY",
  NOT_REPORTED: "NO REPORT YET (it may still be running)",
  OPEN: "OPEN",
};

function block(item: Matter): string {
  const when = `${item.last_try.slice(0, 16)} UTC${item.attempt > 1 ? `, try ${item.attempt}` : ""}`;
  const asks = item.asks.map((a) => `${a.status}${a.words ? ` "${a.words}"` : ""}${a.wait ? ` (waiting${a.wait.who ? ` on ${a.wait.who}` : ""}, check ${a.wait.until})` : ""}`);
  const steps = item.steps.map((s) => `${s.tool} ${s.outcome ?? (s.outward ? "STARTED, no result recorded (it may or may not have happened)" : "started, no result recorded")}`);
  return [
    `- ${SAYS[item.status]}${item.this_item ? " (the item you are working now)" : ""}: card ${item.card_id}${item.title ? ` "${item.title}"` : " (private: open the card for its words)"} [${item.state}], last try ${when}`,
    ...(asks.length ? [`  asks: ${asks.join("; ")}`] : []),
    `  steps, oldest first: ${steps.length ? steps.join("; ") : "none recorded"}`,
  ].join("\n");
}

/** The note, at most MEMORY_MAX_CHARS. What does not fit is counted. */
export function renderMemory(read: MatterRead): string {
  if (!read.read) return MEMORY_NOT_READ;
  const kept: string[] = [];
  let size = 0;
  for (const item of read.items) {
    const text = block(item);
    if (size + text.length > MEMORY_MAX_CHARS - 200) break;
    kept.push(text);
    size += text.length + 1;
  }
  const more = read.older + read.items.length - kept.length;
  if (!kept.length && !more) return `Read: no open item has an earlier try in the last ${MEMORY_DAYS} days.`;
  return [...kept, ...(more ? [`(${more} more open item(s) not listed here: older than ${MEMORY_DAYS} days or no room.)`] : [])].join("\n");
}

/**
 * THE NOTE FOR THE TURN BEING CLAIMED. null: the switch is off, or this is not a chief's turn. A switch or card that
 * cannot be read is the NOT READ line, never silence that reads as "nothing was open".
 */
export async function handoffFor(env: Env, run: { id: string; work_card_id: string | null }, now: Date = new Date()): Promise<string | null> {
  try {
    const control = await env.WP_OS_DB.prepare("SELECT chief_memory FROM owner_operating_control WHERE id = 1").first<{ chief_memory: number }>();
    if (control?.chief_memory !== 1 || !run.work_card_id) return null;
    const here = await env.WP_OS_DB.prepare(
      `SELECT c.owner_id, c.requested_by_email, s.source, s.requested_by
         FROM work_card c JOIN partner_session s ON s.work_card_id = c.id WHERE c.id = ?1`,
    ).bind(run.work_card_id).first<{ owner_id: string | null; requested_by_email: string | null; source: PartnerSessionRow["source"]; requested_by: string }>();
    const chief = chiefSessionFor(here?.owner_id ?? null);
    if (!here || !chief) return null;
    const asker = sessionAsker(here, here).toLowerCase();
    return renderMemory(await readMatters(env, here.owner_id!, {
      now,
      current: { runId: run.id, cardId: run.work_card_id },
      // The other partner's turn gets none of the chief's own partner's items (the rule memory already follows).
      onlyAsker: asker === chief.principal.email.toLowerCase() ? undefined : asker,
    }));
  } catch (err) {
    console.error(`chief memory not read for run ${run.id}: ${err instanceof Error ? err.name : "error"}`);
    return MEMORY_NOT_READ;
  }
}
