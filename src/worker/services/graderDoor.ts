/**
 * THE OUTSIDE GRADER'S DOOR INTO WEST PEEK OS (agents plan p0-grader, her ask 1 Jan 2027). Boss OS's grader is its own
 * Worker and reaches this only through a service binding on this Cloudflare account. Each morning it asks Wren and
 * Walker for a harmless TEST of three powers: open an attached file in a stored email, file a card to a worker, send a
 * mail. No model turn is spent: each power is the code the chief's own turn uses. Only pass or fail evidence and
 * counts go back: never a name, a card's words, mail text or LP data.
 * Copied from Boss OS's grader door (src/worker/boss/agents/graderDoor.ts), over this repo's own tables.
 */
import type { Env } from "../env";
import { judgeStuck } from "../../shared/work/chiefHealth";
import { readStoredEml } from "./chiefCards";
import { sendGraderRing } from "./execEmail";
import { sweepIdentity } from "./workSweep";
import { fileWorkCard } from "./workCards";

export type GraderAgent = "wren" | "walker";
export interface GraderTest { agent: GraderAgent; day: string; nonce: string; word: string; broken?: boolean }
export type GraderTurn = "recent" | "none" | "seat_used_up" | "failing";
export interface GraderRunStats { runs: number; failed: number; overdue: number; good: number; firstActionMs: number | null }

const CHIEFS: Record<GraderAgent, { id: string; name: string }> = {
  wren: { id: "aie_wren", name: "Wren" },
  walker: { id: "aie_walker", name: "Walker" },
};
const CODE = /^[0-9a-f]{12}$/;
const DAY_MS = 86_400_000;
/** Baseline is 14 days; nothing longer is ever counted. */
const MAX_RANGE_MS = 15 * DAY_MS;
/** A turn older than this says nothing about this morning. The daily wake is about 19 hours before the grade. */
export const TURN_FRESH_MS = 26 * 3_600_000;
/** Two chiefs file one card each a morning; a caller asking for more than this is not the grader. */
const MAX_TEST_CARDS_A_DAY = 12;
/** What the Mac claimer writes when a seat has nothing left (scripts/claimer/subscription-seat-claimer.mjs). */
export const SEAT_USED_UP = "has run out of usage and said:";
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
 * Ask for the three TESTs. Each power is tried on its own: one that fails leaves no evidence and reads red, and the
 * others are still tried. A chief who is not active cannot be given the test at all.
 */
export async function fileGraderTest(env: Env, test: GraderTest, now: Date = new Date()): Promise<{ filed: boolean }> {
  const chief = chiefOf(test);
  if (!CODE.test(test.word)) throw new Error("grader: not a test this door takes");
  const seat = await env.WP_OS_DB.prepare("SELECT status FROM ai_employee WHERE id = ?1").bind(chief.id).first<{ status: string }>();
  if (seat?.status !== "ACTIVE") return { filed: false };
  const recent = await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM work_card WHERE title LIKE ?1 AND created_at >= ?2")
    .bind(`${TITLE}%`, new Date(now.getTime() - DAY_MS).toISOString())
    .first<{ n: number }>();
  if ((recent?.n ?? 0) >= MAX_TEST_CARDS_A_DAY) return { filed: false };

  const failed = (power: string) => (err: unknown) => {
    console.error(`grader: ${test.agent} ${power} TEST failed`, err instanceof Error ? err.message.slice(0, 200) : "unknown");
    return null;
  };
  const read = await readPower(env, test).catch(failed("read"));
  await cardPower(env, test, chief, read).catch(failed("card"));
  await sendGraderRing(env, { employee: chief.name, nonce: test.nonce, word: read ?? "unread" }).catch(failed("ring"));
  return { filed: true };
}

const finishedSince = (env: Env, chiefId: string, since: string) =>
  env.WP_OS_DB.prepare(
    `SELECT status, error, reported_at AS at FROM subscription_seat_run
      WHERE ai_employee_id = ?1 AND status IN ('REPORTED', 'FAILED') AND reported_at >= ?2
      ORDER BY reported_at DESC LIMIT 50`,
  ).bind(chiefId, since).all<{ status: string; error: string | null; at: string }>();

/** Can the chief take a turn this morning? Read from the turns already run: asking for one would spend it. */
export async function graderTurn(env: Env, chiefId: string, now: Date = new Date()): Promise<GraderTurn> {
  const runs = (await finishedSince(env, chiefId, new Date(now.getTime() - TURN_FRESH_MS).toISOString())).results;
  const usedUp = (r: { status: string; error: string | null }) => r.status === "FAILED" && (r.error ?? "").includes(SEAT_USED_UP);
  if (runs[0] && usedUp(runs[0])) return "seat_used_up";
  const real = runs.filter((r) => !usedUp(r));
  if (judgeStuck(real, now).faulty) return "failing";
  if (real.some((r) => r.status === "REPORTED")) return "recent";
  return real.length ? "failing" : "none";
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
 * Run counts for the threshold: how many turns, how many failed, how many are overdue. A turn that failed only because
 * the seat was used up is left out, so a spent week never reads as a chief getting worse.
 */
export async function graderStats(env: Env, from: number, to: number): Promise<Record<GraderAgent, GraderRunStats>> {
  if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to || to - from > MAX_RANGE_MS) throw new Error("grader: not a range this door counts");
  const [a, b, overdueBefore] = [from, to, to - DAY_MS].map((ms) => new Date(ms).toISOString());
  const count = async (chiefId: string): Promise<GraderRunStats> => {
    const inRange = "created_at >= ?2 AND created_at < ?3";
    const row = await env.WP_OS_DB.prepare(
      `SELECT COALESCE(SUM(${inRange}), 0) AS runs,
         COALESCE(SUM(${inRange} AND status = 'FAILED'), 0) AS failed,
         COALESCE(SUM(status IN ('QUEUED', 'CLAIMED') AND created_at < ?4), 0) AS overdue,
         COALESCE(SUM(${inRange} AND status = 'REPORTED'), 0) AS good,
         AVG(CASE WHEN ${inRange} AND claimed_at IS NOT NULL THEN (julianday(claimed_at) - julianday(created_at)) * ${DAY_MS} END) AS first
       FROM subscription_seat_run
      WHERE ai_employee_id = ?1 AND NOT (status = 'FAILED' AND instr(COALESCE(error, ''), ?5) > 0)`,
    ).bind(chiefId, a, b, overdueBefore, SEAT_USED_UP)
      .first<{ runs: number; failed: number; overdue: number; good: number; first: number | null }>();
    if (!row) throw new Error("grader: the run records could not be read");
    return { runs: row.runs, failed: row.failed, overdue: row.overdue, good: row.good, firstActionMs: row.first === null ? null : Math.round(row.first) };
  };
  return { wren: await count(CHIEFS.wren.id), walker: await count(CHIEFS.walker.id) };
}
