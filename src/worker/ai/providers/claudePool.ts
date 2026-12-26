/**
 * THE BOSS OS CLAUDE API POOL, ASKED BEFORE EVERY DIRECT CLAUDE CALL (Open Loops row x8dfeg, 10 Dec 2026).
 *
 * Her two Anthropic keys are one pool with one ledger in Boss OS (boss-os src/worker/boss/routes/modelLedger.ts):
 * West Peek's key (`westpeek`) first, then hers (`seq`), each with its own monthly cap, and a $30 day ceiling for West
 * Peek OS as a whole. So every call this Worker makes on the Anthropic lane:
 *   1. asks `GET /api/boss/model-ledger/claude-api?scope=west-peek` first, and is not made unless the pool says
 *      `allow` for the scope AND for the key about to be used. A pool that cannot be read is a no (fail closed):
 *      `claude_pool_refused:CLAUDE_POOL_UNREAD`, never a call on an unread budget;
 *   2. after Anthropic answers (a billed call), posts ONE spend row `{ id, at, model, inTokens, outTokens, key }` with
 *      body scope `west-peek`. The id is made once per Anthropic call and reused on the one retry, so a retried post is
 *      never counted twice (Boss OS writes rows idempotently by id). A row that still cannot be written comes back as
 *      `recorded: false` and runAi names it CLAUDE_SPEND_UNRECORDED on the run.
 *
 * WHAT GOES OVER: counts, a model name, a key NAME (`westpeek` | `seq`) and a random id. Never a prompt, a reply, an LP
 * or deal word, or a key's text (LAWYER POV in the brief).
 *
 * HOW IT IS REACHED: the service binding `WP_OS_BOSS_LEDGER` to the `boss-os` Worker (same Cloudflare account, so no
 * domain in source), sent as `Bearer WP_OS_BOSS_LEDGER_TOKEN`: Boss OS's BOSS_LEDGER_TOKEN_WESTPEEK, the token pinned to
 * the west-peek scope. Either one missing is CLAUDE_POOL_UNREAD.
 */

export const POOL_SCOPE = "west-peek";
export const POOL_REFUSED = "claude_pool_refused";
export const POOL_UNREAD = "CLAUDE_POOL_UNREAD";
/** The named event when a billed call's spend row could not be written to the pool. */
export const CLAUDE_SPEND_UNRECORDED = "CLAUDE_SPEND_UNRECORDED";
/** The pool's key ids (boss-os chains.json claudeApiPool.keys). */
export type PoolKey = "westpeek" | "seq";

const POOL_PATH = "/api/boss/model-ledger/claude-api";
/** Any host: a service binding routes by binding, not by name. */
const POOL_ORIGIN = "https://boss-os";
const POOL_TIMEOUT_MS = 5_000;

export type PoolAnswer =
  | { allow: true; keys: Record<PoolKey, boolean>; stops: Partial<Record<PoolKey, string>> }
  | { allow: false; stop: string; line: string };

export interface SpendRow { id: string; at: number; model: string; inTokens: number; outTokens: number; key: PoolKey }
export interface SpendResult { recorded: boolean; id: string; key: PoolKey; why?: string }

export interface ClaudePool {
  ask(): Promise<PoolAnswer>;
  spend(row: Omit<SpendRow, "id" | "at">): Promise<SpendResult>;
}

/** The thrown text for a pool no: chained like a missing key (the next lane is asked), never a back-off. */
export function poolRefusal(stop: string, line: string): Error {
  return new Error(`${POOL_REFUSED}:${stop}: ${line}`.slice(0, 400));
}

type LedgerEnv = { WP_OS_BOSS_LEDGER?: Pick<Fetcher, "fetch">; WP_OS_BOSS_LEDGER_TOKEN?: string };

export function claudePoolFrom(env: LedgerEnv): ClaudePool {
  const binding = env.WP_OS_BOSS_LEDGER;
  const token = env.WP_OS_BOSS_LEDGER_TOKEN?.trim() ?? "";
  const missing = !binding ? "no WP_OS_BOSS_LEDGER binding here" : !token ? "no WP_OS_BOSS_LEDGER_TOKEN here" : null;
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };

  return {
    async ask() {
      if (missing) return { allow: false, stop: POOL_UNREAD, line: `${missing}; Claude calls wait` };
      let res: Response;
      try {
        res = await binding!.fetch(`${POOL_ORIGIN}${POOL_PATH}?scope=${POOL_SCOPE}`, { headers, signal: AbortSignal.timeout(POOL_TIMEOUT_MS) });
      } catch (err) {
        return { allow: false, stop: POOL_UNREAD, line: `pool read failed (${err instanceof Error ? err.name : "error"}); Claude calls wait` };
      }
      if (!res.ok) return { allow: false, stop: POOL_UNREAD, line: `pool answered HTTP ${res.status}; Claude calls wait` };
      const body = (await res.json().catch(() => null)) as { ok?: unknown; data?: Record<string, unknown> } | null;
      return readAnswer(body);
    },

    async spend(row) {
      // One id per billed Anthropic call, made here once: the retry below resends the SAME id.
      const sent: SpendRow = { id: `wpos-${crypto.randomUUID()}`, at: Date.now(), ...row };
      if (missing) return { recorded: false, id: sent.id, key: sent.key, why: missing };
      let why = "";
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const res = await binding!.fetch(`${POOL_ORIGIN}${POOL_PATH}/spend`, {
            method: "POST", headers, body: JSON.stringify({ scope: POOL_SCOPE, rows: [sent] }), signal: AbortSignal.timeout(POOL_TIMEOUT_MS),
          });
          if (res.ok) return { recorded: true, id: sent.id, key: sent.key };
          why = `HTTP ${res.status}`;
          // A 4xx is a refusal (a bad row, the day ceiling, a wrong token): sending it again changes nothing.
          if (res.status < 500) break;
        } catch (err) {
          why = `post failed (${err instanceof Error ? err.name : "error"})`;
        }
      }
      return { recorded: false, id: sent.id, key: sent.key, why };
    },
  };
}

/** The pool's answer, read strictly: anything but `ok`, scope west-peek and `allow === true` is a no. Pure. */
export function readAnswer(body: { ok?: unknown; data?: Record<string, unknown> } | null): PoolAnswer {
  const d = body && body.ok === true && body.data && typeof body.data === "object" ? body.data : null;
  if (!d) return { allow: false, stop: POOL_UNREAD, line: "pool answer unreadable; Claude calls wait" };
  if (d.scope !== POOL_SCOPE) return { allow: false, stop: POOL_UNREAD, line: `pool answered for scope ${String(d.scope).slice(0, 20)}, not ${POOL_SCOPE}; Claude calls wait` };
  if (d.allow !== true) {
    const stop = typeof d.stop === "string" && d.stop ? d.stop : "CLAUDE_POOL_NO";
    const line = typeof d.line === "string" ? d.line : "the pool says no";
    return { allow: false, stop, line };
  }
  const keyStates = (d.keys && typeof d.keys === "object" ? d.keys : {}) as Record<string, { allow?: unknown; stop?: unknown } | undefined>;
  const keys = { westpeek: keyStates.westpeek?.allow === true, seq: keyStates.seq?.allow === true };
  const stops: Partial<Record<PoolKey, string>> = {};
  for (const k of ["westpeek", "seq"] as const) if (!keys[k]) stops[k] = typeof keyStates[k]?.stop === "string" ? String(keyStates[k]!.stop) : "not allowed";
  return { allow: true, keys, stops };
}

/** Her emergency switch as Boss OS reports it. `on` null is what a caller says when it could not be read. */
export interface HerKeyState { on: boolean | null; until: number | null; cents: number | null }

function readHerKeyState(body: unknown): HerKeyState | null {
  const e = body as { ok?: unknown; data?: { emergency?: Record<string, unknown> } } | null;
  const s = e && e.ok === true ? e.data?.emergency : undefined;
  if (!s || typeof s !== "object" || typeof s.on !== "boolean") return null;
  const until = typeof s.until === "number" && Number.isFinite(s.until) ? s.until : null;
  const cents = typeof s.cents === "number" && Number.isFinite(s.cents) ? s.cents : null;
  return { on: s.on, until, cents };
}

/**
 * The switch's door on the same pool, over the same binding and token: a read, or on/off. It moves no prompt and
 * calls no model. `state` null = not read; `refused` = Boss OS answered no, so nothing changed there.
 */
export async function askHerKeySwitch(
  env: LedgerEnv, path: string, init: { method?: "POST"; body?: string } = {},
): Promise<{ state: HerKeyState | null; refused: boolean }> {
  const binding = env.WP_OS_BOSS_LEDGER;
  const token = env.WP_OS_BOSS_LEDGER_TOKEN?.trim();
  if (!binding || !token) return { state: null, refused: true };
  try {
    const res = await binding.fetch(`${POOL_ORIGIN}${POOL_PATH}${path}`, {
      ...init, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, signal: AbortSignal.timeout(POOL_TIMEOUT_MS),
    });
    // A 5xx may come after the write, so only a 4xx is a plain no.
    if (!res.ok) return { state: null, refused: res.status < 500 };
    return { state: readHerKeyState(await res.json().catch(() => null)), refused: false };
  } catch {
    return { state: null, refused: false };
  }
}
