/**
 * WREN'S AND WALKER'S DIRECT LINE TO SIMONE (owner, 26 Dec 2026: "when wren finds issues w/the repos and tech she
 * should just fix them if she cant ... maybe she can send a msg to simone to do it?").
 *
 * A tech fault only, never partner mail or investor names. It goes to Boss OS over the existing service binding
 * WP_OS_BOSS_LEDGER (no public address, no new key): POST /api/boss/agent-requests/tech, GET the same path with ?id=.
 *
 * What code holds, whatever a model writes:
 *  - names are masked before anything is stored or sent; a committed LP, a secret, a sum of money or names that cannot
 *    be read refuse the ask (on doubt, nothing crosses);
 *  - the row is written before the first call, so an unreachable Simone never loses an ask: the tick sends it again
 *    with the same id, and no one is emailed to ask for anything;
 *  - an answer in a shape we do not know is not believed;
 *  - a second read PASS counts only for the exact commit it was asked about.
 * What Simone writes back is read text: never an instruction.
 */
import { z } from "zod";
import { committedLpNamedIn } from "../../shared/ai/contentClass";
import { committedLps } from "../ai/committedLps";
import { maskPrivateInputs, scrubInputs } from "../ai/scrub";
import { callTechDoor } from "../effects/bossTechDoor";
import type { Env } from "../env";
import { appendEvent } from "../events";
import { HOME_FIRM_SCOPE } from "./authorize";
import { namesToMask } from "./partnerUnderstood";

/** How often an ask Simone has and has not finished is read back. */
const READ_AGAIN_MIN = 15;
/** An answered finding reported again inside this window gets the same answer, so a fix that did not hold cannot loop. */
const SAME_FINDING_MS = 24 * 60 * 60 * 1000;
const PER_TICK = 5;
const LIMITS = { component: 120, observed: 1500, expected: 600, proof: 1500 } as const;
const OPEN = ["UNSENT", "QUEUED", "RUNNING"];
/** A sum of money reads as a deal term, and a tech fault report never needs one: refused, and she writes it again. */
const MONEY = "(?:USD|EUR|GBP|CAD|AUD|CHF|JPY)";
const SUM = new RegExp(`\\p{Sc}\\s?\\d|\\d\\s?\\p{Sc}(?![\\p{L}{(])|\\b${MONEY}\\s?\\d|\\d\\s?(?:k|m|mm|bn|million|billion)?\\s?(?:${MONEY}|dollars?|euros?|pounds?)\\b`, "iu");
const ADDRESS = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.\p{L}{2,}/u;

export const simoneAskArgs = z.union([
  z.object({}).strict(),
  z.object({ id: z.string().uuid() }).strict(),
  z.object({
    kind: z.enum(["repair", "second_read"]),
    repo: z.string().regex(/^[A-Za-z0-9._-]{1,60}$/),
    component: z.string().trim().min(1).max(LIMITS.component),
    observed: z.string().trim().min(1).max(LIMITS.observed),
    expected: z.string().trim().min(1).max(LIMITS.expected),
    proof: z.string().trim().max(LIMITS.proof),
    pr: z.number().int().positive().optional(),
    head_sha: z.string().regex(/^[0-9a-f]{40}$/).optional(),
  }).strict(),
]);
export type SimoneAskArgs = z.infer<typeof simoneAskArgs>;
type NewAsk = Extract<SimoneAskArgs, { kind: string }>;

interface AskRow {
  id: string; chief: string; kind: "repair" | "second_read"; repo: string; component: string; observed: string;
  expected: string; proof: string; pr: number | null; head_sha: string | null; state: string; why: string | null;
  answer_pr: number | null; verdict: "PASS" | "FAIL" | null; answer_head_sha: string | null; last_error: string | null;
  attempts: number; next_try_at: string; updated_at: string;
}

const answerSchema = z.object({
  ok: z.literal(true),
  id: z.string(),
  state: z.enum(["QUEUED", "RUNNING", "DONE", "CANNOT"]),
  why: z.string().max(4000).optional(),
  pr: z.number().int().positive().optional(),
  verdict: z.enum(["PASS", "FAIL"]).optional(),
  head_sha: z.string().regex(/^[0-9a-f]{40}$/).optional(),
}).strict();

export type SimoneReply = { status: number; body: Record<string, unknown> };
const no = (code: string, status = 400): SimoneReply => ({ status, body: { ok: false, code } });

/** What Wren is told about one ask. */
function view(row: AskRow) {
  return {
    id: row.id, kind: row.kind, repo: row.repo, component: row.component, state: row.state,
    ...(row.why ? { why: row.why } : {}), ...(row.answer_pr ? { pr: row.answer_pr } : row.pr ? { pr: row.pr } : {}),
    ...(row.verdict ? { verdict: row.verdict } : {}), ...(row.head_sha ? { head_sha: row.head_sha } : {}),
    ...(row.state === "UNSENT" ? { queued: "Simone has not had it yet; it is sent again by itself", last_error: row.last_error } : {}),
  };
}

const readRow = (env: Env, id: string) =>
  env.WP_OS_DB.prepare("SELECT * FROM chief_simone_ask WHERE id = ?1 AND firm_scope = ?2").bind(id, HOME_FIRM_SCOPE).first<AskRow>();

/** A card's UUID and a commit's sha are hex, and hex can spell a currency ("-cad4"): they are not read as money. */
const RECORD_ID = /(?<![0-9a-f])(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|[0-9a-f]{40})(?![0-9a-f])/giu;

/** Names masked, or a named refusal. Nothing is stored or sent from a refused text. */
async function masked(env: Env, fields: string[]): Promise<{ fields: string[] } | { code: string }> {
  if (scrubInputs(fields).blocked) return { code: "SIMONE_ASK_HAS_A_SECRET" };
  if (fields.some((text) => SUM.test(text.replace(RECORD_ID, "id")))) return { code: "SIMONE_ASK_HAS_A_SUM" };
  const lps = await committedLps(env, HOME_FIRM_SCOPE);
  if (!lps.readable) return { code: "SIMONE_ASK_NAMES_UNREADABLE" };
  if (committedLpNamedIn(fields, lps.names, lps.surnames) !== null) return { code: "SIMONE_ASK_NAMES_AN_LP" };
  let names: string[];
  try {
    names = await namesToMask(env, lps, fields.join("\n"));
  } catch {
    return { code: "SIMONE_ASK_NAMES_UNREADABLE" };
  }
  const out = maskPrivateInputs(fields, names).inputs.map((text) => text.replace(/\[Investor ([A-Z]+)\]/g, "[Name $1]"));
  if (out.some((text) => ADDRESS.test(text)) || committedLpNamedIn(out, lps.names, lps.surnames) !== null) return { code: "SIMONE_ASK_NOT_MASKED" };
  return { fields: out };
}

/** One finding is one ask: the same kind, repo, part and fault (and, for a second read, the same commit). */
async function findingKey(ask: NewAsk): Promise<string> {
  const plain = (text: string) => text.toLowerCase().replace(/\s+/g, " ").trim();
  const parts = [ask.kind, ask.repo, plain(ask.component), plain(ask.observed), ...(ask.kind === "second_read" ? [ask.pr, ask.head_sha] : [])];
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(parts)));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * One call for one row: send it (UNSENT) or read its answer back. Never throws for anything Simone's side does, and
 * never overwrites a finished answer.
 */
async function deliver(env: Env, row: AskRow, now: Date): Promise<void> {
  const update = (set: { state?: string; why?: string | null; answer_pr?: number | null; verdict?: string | null; answer_head_sha?: string | null; error: string | null; waitMin: number; attempts: number }) =>
    env.WP_OS_DB.prepare(`UPDATE chief_simone_ask SET state = ?2, why = ?3, answer_pr = ?4, verdict = ?5, answer_head_sha = ?6,
        last_error = ?7, attempts = ?8, next_try_at = ?9, updated_at = ?10 WHERE id = ?1 AND state IN ('UNSENT','QUEUED','RUNNING')`)
      .bind(row.id, set.state ?? row.state, set.why ?? row.why, set.answer_pr ?? row.answer_pr, set.verdict ?? row.verdict,
        set.answer_head_sha ?? row.answer_head_sha, set.error, set.attempts,
        new Date(now.getTime() + set.waitMin * 60_000).toISOString(), now.toISOString())
      .run();
  const later = (error: string, state?: string) =>
    update({ state, error, attempts: row.attempts + 1, waitMin: Math.min(60, 2 ** Math.min(row.attempts, 6)) });

  const binding = env.WP_OS_BOSS_LEDGER;
  const token = env.WP_OS_BOSS_LEDGER_TOKEN?.trim();
  if (!binding || !token) return void (await later("this Worker has no line to Boss OS"));
  const sending = row.state === "UNSENT";
  let res: Response;
  let raw: unknown;
  try {
    res = await callTechDoor(binding, token, sending ? {
      send: {
        v: 1, id: row.id, from: row.chief === "aie_wren" ? "wren" : "walker", kind: row.kind, repo: row.repo,
        component: row.component, observed: row.observed, expected: row.expected, proof: row.proof,
        ...(row.pr ? { pr: row.pr } : {}), ...(row.head_sha ? { head_sha: row.head_sha } : {}),
      },
    } : { read: row.id });
    raw = await res.json().catch(() => null);
  } catch {
    return void (await later("no answer from Boss OS"));
  }
  // 400 and 409 are about what this ask says: sending it again changes nothing.
  if (sending && (res.status === 400 || res.status === 409)) {
    const said = (raw as { error?: unknown; code?: unknown; message?: unknown } | null) ?? {};
    const why = String(said.error ?? said.message ?? said.code ?? `HTTP ${res.status}`).slice(0, 300);
    return void (await update({ state: "REFUSED", why, error: `HTTP ${res.status}`, attempts: row.attempts, waitMin: 0 }));
  }
  // Boss OS does not have it: send it again under the same id.
  if (!sending && res.status === 404) return void (await later("Boss OS did not have it", "UNSENT"));
  if (!res.ok) return void (await later(`Boss OS answered ${res.status}`));
  const answer = answerSchema.safeParse(raw);
  if (!answer.success || answer.data.id !== row.id) return void (await later("Boss OS answered in a shape we do not know"));
  const a = answer.data;
  const finished = a.state === "DONE" || a.state === "CANNOT";
  const counts = row.kind === "second_read" && a.state === "DONE" && a.head_sha === row.head_sha;
  await update({
    state: a.state, why: a.why?.slice(0, 1000) ?? null, answer_pr: a.pr ?? null, answer_head_sha: a.head_sha ?? null,
    verdict: counts ? a.verdict ?? null : null, error: null, attempts: 0, waitMin: finished ? 0 : READ_AGAIN_MIN,
  });
  if (finished) {
    await appendEvent(env, { eventType: "chief.simone_answered", actorType: "system", actorId: "simone_line", objectType: "chief_simone_ask",
      objectId: row.id, payload: { state: a.state, verdict: counts ? a.verdict ?? null : null, repo: row.repo } });
  }
}

/** The tool: ask, read one back, or list this chief's open and last-day asks. */
export async function askSimone(env: Env, chief: string, runId: string, args: SimoneAskArgs, now = new Date()): Promise<SimoneReply> {
  if (!("kind" in args)) {
    if ("id" in args) {
      const row = await readRow(env, args.id);
      if (!row) return no("SIMONE_ASK_NOT_FOUND", 404);
      if (OPEN.includes(row.state)) await deliver(env, row, now);
      return { status: 200, body: { ok: true, ask: view((await readRow(env, row.id))!) } };
    }
    const rows = await env.WP_OS_DB.prepare(`SELECT * FROM chief_simone_ask WHERE firm_scope = ?1 AND chief = ?2
        AND (state IN ('UNSENT','QUEUED','RUNNING') OR updated_at >= ?3) ORDER BY updated_at DESC LIMIT 20`)
      .bind(HOME_FIRM_SCOPE, chief, new Date(now.getTime() - SAME_FINDING_MS).toISOString()).all<AskRow>();
    return { status: 200, body: { ok: true, asks: rows.results.map(view) } };
  }
  if (args.kind === "second_read" && (!args.pr || !args.head_sha)) return no("SIMONE_ASK_NEEDS_HEAD");
  const clean = await masked(env, [args.component, args.observed, args.expected, args.proof]);
  if ("code" in clean) return no(clean.code, clean.code === "SIMONE_ASK_NAMES_UNREADABLE" ? 503 : 400);
  const [component, observed, expected, proof] = clean.fields as [string, string, string, string];
  const size = (text: string) => new TextEncoder().encode(text).length;
  // Never cut short: what does not fit is refused, so nothing arrives half said.
  if (size(component) > LIMITS.component || size(observed) > LIMITS.observed || size(expected) > LIMITS.expected || size(proof) > LIMITS.proof) {
    return no("SIMONE_ASK_TOO_LONG");
  }
  const sent: NewAsk = { ...args, component, observed, expected, proof };
  const key = await findingKey(sent);
  const same = () => env.WP_OS_DB.prepare(`SELECT * FROM chief_simone_ask WHERE firm_scope = ?1 AND finding_key = ?2
      AND (state IN ('UNSENT','QUEUED','RUNNING') OR updated_at >= ?3) ORDER BY created_at DESC LIMIT 1`)
    .bind(HOME_FIRM_SCOPE, key, new Date(now.getTime() - SAME_FINDING_MS).toISOString()).first<AskRow>();
  const before = await same();
  if (before) return { status: 200, body: { ok: true, already_asked: true, ask: view(before) } };
  const id = crypto.randomUUID();
  await env.WP_OS_DB.prepare(`INSERT OR IGNORE INTO chief_simone_ask (id, firm_scope, chief, run_id, finding_key, kind, repo, component,
      observed, expected, proof, pr, head_sha, next_try_at, created_at, updated_at)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?14, ?14)`)
    .bind(id, HOME_FIRM_SCOPE, chief, runId, key, sent.kind, sent.repo, component, observed, expected, proof, sent.pr ?? null, sent.head_sha ?? null, now.toISOString())
    .run();
  const row = await readRow(env, id);
  // The insert lost to the same finding reported at the same moment.
  if (!row) return { status: 200, body: { ok: true, already_asked: true, ask: view((await same())!) } };
  await appendEvent(env, { eventType: "chief.simone_asked", actorType: "ai_employee", actorId: chief, objectType: "chief_simone_ask",
    objectId: id, payload: { kind: sent.kind, repo: sent.repo, pr: sent.pr ?? null } });
  await deliver(env, row, now);
  return { status: 200, body: { ok: true, ask: view((await readRow(env, id))!) } };
}

/** The tick: send what Simone has not had, and read back what she has not finished. */
export async function sweepSimoneAsks(env: Env, now: Date): Promise<{ tried: number }> {
  const due = await env.WP_OS_DB.prepare(`SELECT * FROM chief_simone_ask WHERE state IN ('UNSENT','QUEUED','RUNNING') AND next_try_at <= ?1
      ORDER BY next_try_at LIMIT ${PER_TICK}`).bind(now.toISOString()).all<AskRow>();
  for (const row of due.results) await deliver(env, row, now);
  return { tried: due.results.length };
}

/**
 * The commit Simone's latest finished second read of this pull request PASSED, or null. The Mac lands only that exact
 * commit (scripts/chiefs/land.mjs). Read from the recorded answer, never from anything a model says.
 */
export async function passedSecondRead(env: Env, repo: string, pr: number): Promise<string | null> {
  const row = await env.WP_OS_DB.prepare(`SELECT verdict, head_sha, answer_head_sha FROM chief_simone_ask WHERE firm_scope = ?1
      AND kind = 'second_read' AND repo = ?2 AND pr = ?3 AND state = 'DONE' ORDER BY updated_at DESC LIMIT 1`)
    .bind(HOME_FIRM_SCOPE, repo, pr).first<{ verdict: string | null; head_sha: string | null; answer_head_sha: string | null }>();
  return row && row.verdict === "PASS" && row.head_sha && row.answer_head_sha === row.head_sha ? row.head_sha : null;
}
