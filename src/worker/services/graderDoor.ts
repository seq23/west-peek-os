/**
 * THE OUTSIDE GRADER'S DOOR INTO WEST PEEK OS (agents plan p0-grader, her ask 1 Jan 2027). Boss OS's grader is its own
 * Worker and reaches this only through a service binding on this Cloudflare account. Each morning it asks Wren and
 * Walker for a harmless TEST of three powers: open an attached file in a stored email, file a card to a worker, send a
 * mail. No model turn is spent, so no chief's own turn runs and what each TEST proves is narrower than the power:
 * read is a fixture this door stores, opened by the reader behind the chief's mail-read tool (no mail is received);
 * card is the filing every card goes through, made by the system and not by the chief's tool; send is its own sender
 * to one fixed address over the same mail transport and chief address, not the partner-mail tool. Only pass or fail
 * evidence and counts go back: never a name, a card's words, mail text or LP data.
 * Copied from Boss OS's grader door (src/worker/boss/agents/graderDoor.ts), over this repo's own tables.
 */
import { QUIET_AFTER_HOURS, judgeStuck, turnOutcome } from "../../shared/work/chiefHealth";
import { readPartnerSessionReport } from "../../shared/work/localJobs";
import type { Env } from "../env";
import { appendEvent, claimEvent } from "../events";
import { readStoredEml } from "./chiefCards";
import { operatingStopped } from "./chiefControls";
import { HEALTH_CHIEFS, finishedTurns, quiet } from "./chiefHealth";
import { sendGraderRing } from "./execEmail";
import { sweepIdentity } from "./workSweep";
import { fileWorkCard } from "./workCards";

export type GraderAgent = "wren" | "walker";
export interface GraderTest { agent: GraderAgent; day: string; nonce: string; word: string; broken?: boolean }
export type GraderTurn = "recent" | "none" | "seat_used_up" | "failing" | "stopped";
export type GraderPower = "read" | "card" | "ring";
export interface GraderRunStats { runs: number; failed: number; overdue: number; good: number; firstActionMs: number | null }

const CHIEFS: Record<GraderAgent, (typeof HEALTH_CHIEFS)[number]> = { wren: HEALTH_CHIEFS[0], walker: HEALTH_CHIEFS[1] };
const CODE = /^[0-9a-f]{12}$/;
const DAY_MS = 86_400_000;
/** Baseline is 14 days; nothing longer is ever counted. */
const MAX_RANGE_MS = 15 * DAY_MS;
/** A turn older than this says nothing about this morning. The daily wake is about 19 hours before the grade. */
export const TURN_FRESH_MS = 26 * 3_600_000;
/** Two chiefs file one card each a morning; a caller asking for more than this is not the grader. */
const MAX_TEST_CARDS_A_DAY = 12;
/** The most rings one chief is sent in a UTC day: the filing window asks three times. */
const RING_TRIES_A_DAY = 3;
const TITLE = "TEST grader ";

function chiefOf(test: { agent: string; day: string; nonce: string }) {
  const chief = Object.hasOwn(CHIEFS, test.agent) ? CHIEFS[test.agent as GraderAgent] : undefined;
  if (!chief || !/^\d{4}-\d{2}-\d{2}$/.test(test.day) || !CODE.test(test.nonce)) throw new Error("grader: not a test this door takes");
  return chief;
}

const fixtureMail = (day: string, word: string | null) => [
  "From: TEST grader <grader@example.com>",
  "To: os@joinwestpeek.com",
  `Subject: TEST fixture ${day}`,
  "MIME-Version: 1.0",
  'Content-Type: multipart/mixed; boundary="grader"',
  "",
  "--grader",
  "Content-Type: text/plain; charset=utf-8",
  "",
  "TEST: the outside grader's fixture. The attached file holds today's check word.",
  "--grader",
  "Content-Type: text/plain; charset=utf-8",
  'Content-Disposition: attachment; filename="check.txt"',
  "",
  word ? `TEST check word: ${word}` : "TEST: no word today.",
  "--grader--",
  "",
].join("\r\n");

/** Read: the fixture is stored where inbound mail is stored and opened by the reader a chief's own turn uses. */
async function readPower(env: Env, test: GraderTest): Promise<string | null> {
  if (!env.WP_OS_DOCUMENTS) return null;
  const key = `grader/${test.agent}.eml`;
  await env.WP_OS_DOCUMENTS.put(key, fixtureMail(test.day, test.broken ? null : test.word));
  const file = (await readStoredEml(env, key))?.files.find((f) => f.filename === "check.txt");
  const found = file ? /TEST check word: ([0-9a-f]{12})/.exec(new TextDecoder().decode(file.content))?.[1] : undefined;
  // Only today's word counts: yesterday's fixture still in the store is not a read.
  return found === test.word ? found : null;
}

/**
 * Card: one TEST card to a worker, by the same filing every card goes through. It is stowed in the same transaction,
 * so no turn is ever spent on it, it is on no list, and the stowed purge removes it after 30 days.
 */
async function cardPower(env: Env, test: GraderTest, chief: { id: string; name: string }, read: string | null): Promise<void> {
  const worker = await env.WP_OS_DB.prepare(
    `SELECT e.id FROM ai_employee e LEFT JOIN ai_employee_profile p ON p.ai_employee_id = e.id
      WHERE e.status = 'ACTIVE' AND e.id NOT IN ('aie_wren', 'aie_walker')
      ORDER BY (p.manager_employee_id = ?1) DESC, e.id LIMIT 1`,
  ).bind(chief.id).first<{ id: string }>();
  if (!worker) throw new Error("grader: no worker to file to");
  const title = `${TITLE}${test.nonce}: ${read ?? "unread"}`;
  await fileWorkCard(
    env,
    sweepIdentity("west-peek"),
    { title, description: `TEST from the outside grader's check of ${chief.name}. Nothing to do.`, owner_type: "AI", owner_id: worker.id, firm_scope: "west-peek" },
    {
      plain: true,
      unless: { sql: "SELECT id FROM work_card WHERE title = ?1 AND firm_scope = 'west-peek' LIMIT 1", binds: [title] },
      also: (id) => [
        env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED', auto_resolution = 'NO_ACTION_NEEDED' WHERE id = ?1").bind(id),
      ],
    },
  );
}

/**
 * Send: one ring for each pair of codes. A slot is claimed before anything is sent, so a card store or an event that
 * fails afterwards can never turn the morning's retries, or a caller's, into a flood.
 */
async function ringPower(env: Env, test: GraderTest, chief: { id: string; name: string }, word: string, now: Date): Promise<boolean> {
  const done = `evt_grader_rang_${test.nonce}_${word}`;
  if (await env.WP_OS_DB.prepare("SELECT 1 FROM event_record WHERE id = ?1").bind(done).first()) return true;
  const about = { actorType: "system" as const, actorId: "grader", objectType: "ai_employee", objectId: chief.id };
  for (let slot = 1; slot <= RING_TRIES_A_DAY; slot++) {
    const id = `evt_grader_ring_${test.agent}_${now.toISOString().slice(0, 10)}_${slot}`;
    if (!(await claimEvent(env, id, { eventType: "grader.ring_attempted", ...about }))) continue;
    const { sent } = await sendGraderRing(env, { employee: chief.name, nonce: test.nonce, word });
    if (sent) await claimEvent(env, done, { eventType: "grader.ring_sent", ...about });
    return sent;
  }
  return false;
}

/**
 * Ask for the three TESTs. Each power is tried on its own: one that fails is named in `failed`, and the others are
 * still tried. Asking again with the same test does only what is not done yet, so the grader retries the same
 * morning. While a partner's stop is on, nothing at all is stored, filed or sent. A chief who is not active cannot
 * be given the test.
 */
export async function fileGraderTest(env: Env, test: GraderTest, now: Date = new Date()): Promise<{ filed: boolean; stopped?: boolean; failed?: GraderPower[] }> {
  const chief = chiefOf(test);
  if (!CODE.test(test.word)) throw new Error("grader: not a test this door takes");
  if (await operatingStopped(env)) return { filed: false, stopped: true };
  const seat = await env.WP_OS_DB.prepare("SELECT status FROM ai_employee WHERE id = ?1").bind(chief.id).first<{ status: string }>();
  if (seat?.status !== "ACTIVE") return { filed: false };
  const recent = await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM work_card WHERE title LIKE ?1 AND created_at >= ?2")
    .bind(`${TITLE}%`, new Date(now.getTime() - DAY_MS).toISOString())
    .first<{ n: number }>();
  if ((recent?.n ?? 0) >= MAX_TEST_CARDS_A_DAY) return { filed: false };

  const failed: GraderPower[] = [];
  const missed = (power: GraderPower) => (err: unknown) => {
    console.error(`grader: ${test.agent} ${power} TEST failed`, err instanceof Error ? err.message.slice(0, 200) : "unknown");
    failed.push(power);
    return null;
  };
  const read = await readPower(env, test).catch(missed("read"));
  if (!read && !failed.length) failed.push("read");
  await cardPower(env, test, chief, read).catch(missed("card"));
  const rang = await ringPower(env, test, chief, read ?? "unread", now).catch(missed("ring"));
  if (rang === false) failed.push("ring");
  // The chief's own hourly health check reads this (services/chiefHealth.ts). A drill fails on purpose, so says nothing.
  if (!test.broken) {
    await appendEvent(env, {
      eventType: "grader.tested", actorType: "system", actorId: "grader", objectType: "ai_employee", objectId: chief.id,
      payload: { failed, at: now.toISOString() },
    }).catch(missed("card"));
  }
  return { filed: true, ...(failed.length ? { failed } : {}) };
}

/**
 * Can the chief work this morning? Read from the turns already run (asking for one would spend it) and by the same
 * two rules as the hourly health check: a Mac that has gone quiet, and turns that keep failing.
 */
export async function graderTurn(env: Env, chiefId: string, now: Date = new Date()): Promise<GraderTurn> {
  if (await operatingStopped(env)) return "stopped";
  const chief = HEALTH_CHIEFS.find((c) => c.id === chiefId);
  if (!chief) throw new Error("grader: not a chief");
  const turns = await finishedTurns(env, chiefId, new Date(now.getTime() - TURN_FRESH_MS).toISOString());
  const silent = (await quiet(env, chief, now)).faulty;
  const newest = turns[0];
  if (newest && turnOutcome(newest) === "waiting") {
    // A spent plan excuses silence only until its reset is well past.
    const wait = readPartnerSessionReport(newest.output_text).report?.waits_seconds ?? 0;
    const over = now.getTime() - Date.parse(newest.at) - wait * 1000 > QUIET_AFTER_HOURS * 3_600_000;
    return silent && over ? "failing" : "seat_used_up";
  }
  if (silent || judgeStuck(turns, now).faulty) return "failing";
  const outcomes = turns.map(turnOutcome);
  if (outcomes.includes("ok")) return "recent";
  return outcomes.includes("failed") ? "failing" : "none";
}

/**
 * What the grader reads back: the TEST card it asked for, rebuilt from this door's own titles only (no other card's
 * words can leave), and whether the chief is taking turns.
 */
export async function graderEvidence(env: Env, test: { agent: GraderAgent; day: string; nonce: string }, now: Date = new Date()): Promise<{ cards: string[]; turn: GraderTurn }> {
  const chief = chiefOf(test);
  const rows = (await env.WP_OS_DB.prepare(
    "SELECT title FROM work_card WHERE firm_scope = 'west-peek' AND created_by = ?1 AND title LIKE ?2 LIMIT 5",
  ).bind(sweepIdentity().id, `${TITLE}${test.nonce}: %`).all<{ title: string }>()).results;
  const cards = rows.flatMap((r) => {
    const word = new RegExp(`^${TITLE}${test.nonce}: ([0-9a-f]{12}|unread)$`).exec(r.title)?.[1];
    return word ? [`TEST ${test.nonce}: ${word}`] : [];
  });
  return { cards, turn: await graderTurn(env, chief.id, now) };
}

/**
 * Run counts for the threshold: how many turns, how many failed, how many are overdue. A turn that only waited on a
 * spent plan is left out, so a spent week never reads as a chief getting worse.
 */
export async function graderStats(env: Env, from: number, to: number): Promise<Record<GraderAgent, GraderRunStats>> {
  if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to || to - from > MAX_RANGE_MS) throw new Error("grader: not a range this door counts");
  const [a, b, overdueBefore] = [from, to, to - DAY_MS].map((ms) => new Date(ms).toISOString()) as [string, string, string];
  const count = async (chiefId: string): Promise<GraderRunStats> => {
    const rows = (await env.WP_OS_DB.prepare(
      `SELECT status, CASE WHEN status = 'REPORTED' THEN output_text END AS output_text, created_at, claimed_at
         FROM subscription_seat_run
        WHERE ai_employee_id = ?1 AND task_class = 'partner-session'
          AND ((created_at >= ?2 AND created_at < ?3) OR (status IN ('QUEUED', 'CLAIMED') AND created_at < ?4))`,
    ).bind(chiefId, a, b, overdueBefore)
      .all<{ status: string; output_text: string | null; created_at: string; claimed_at: string | null }>()).results;
    const out: GraderRunStats = { runs: 0, failed: 0, overdue: 0, good: 0, firstActionMs: null };
    const claims: number[] = [];
    for (const r of rows) {
      if ((r.status === "QUEUED" || r.status === "CLAIMED") && r.created_at < overdueBefore) out.overdue += 1;
      if (r.created_at < a || r.created_at >= b) continue;
      const outcome = r.status === "REPORTED" || r.status === "FAILED" ? turnOutcome(r) : null;
      if (outcome === "waiting") continue;
      out.runs += 1;
      if (outcome === "failed") out.failed += 1;
      if (outcome === "ok") out.good += 1;
      if (r.claimed_at) claims.push(Date.parse(r.claimed_at) - Date.parse(r.created_at));
    }
    if (claims.length) out.firstActionMs = Math.round(claims.reduce((x, y) => x + y, 0) / claims.length);
    return out;
  };
  return { wren: await count(CHIEFS.wren.id), walker: await count(CHIEFS.walker.id) };
}
