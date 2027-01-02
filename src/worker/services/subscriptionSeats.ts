import { z } from "zod";
import type { RouteContext } from "../router";
import { json } from "../router";
import { CLAIM_LANES } from "../../shared/work/localJobs";
import { SUBSCRIPTION_CLAIMER_EMAIL } from "../auth";
import {
  HEARTBEAT_FRESH_MS,
  HEARTBEAT_INTERVAL_S,
  RUN_KINDS,
  SEATS,
  allSeatAvailability,
  claimRun,
  isRunKind,
  isSeat,
  markSeatExhausted,
  progressRun,
  readRun,
  recordHeartbeat,
  reportRun,
  type RunKind,
  type Seat,
} from "../ai/subscriptionSeats";
import { readRefs } from "../ai/seatAttachments";
import { backupLanesOn } from "../ai/backupLanes";
import { turnIsDataOnly } from "./alertMarks";
import { cardPaidApiBarred } from "../../shared/ai/seatOrder";
import { partnerByEmail } from "../../shared/registry/partners";

/**
 * THE THREE ROUTES THE CLAIMER ON HER MAC SPEAKS, AND NOTHING ELSE.
 *
 *   POST /api/subscription-seats/heartbeat   "These seats are awake."  → availability
 *   POST /api/subscription-seats/claim       "Give me one."            → a parked run, or nothing
 *   POST /api/subscription-seats/report      "Here is the answer."     → terminal
 *   POST /api/subscription-seats/progress    "Still here." (0219)      → a long job's pulse
 *   GET  /api/subscription-seats/status      "Why did this cost money?"
 *
 * SEAT-SCOPED THROUGHOUT. One claimer process may serve `claude_code`, `codex`, or both, and it
 * says which on every call. A machine that only has one of them installed never sees the other's
 * work, and a seat that dies takes only itself down.
 *
 * WHAT IS DELIBERATELY ABSENT: any route that CREATES work. The claimer cannot ask the firm to
 * think about something; it can only take work the router already parked, which was authorised,
 * budgeted, classified and egress-checked as somebody else's run before it existed. An agent on a
 * laptop must not be able to widen what this system does.
 *
 * ── AUTHENTICATION ───────────────────────────────────────────────────────────────────────────
 *
 * The same Cloudflare Access service token the read-only browser agent uses, with its own client
 * id and its own firm identity — see auth.ts. Access verifies the token before the request reaches
 * this Worker, so there is no shared secret in this repo and no new mechanism to get wrong.
 *
 * A MANAGING PARTNER MAY ALSO CALL THESE, and that is not a convenience. The owner drives her
 * systems from a terminal; a lane she cannot poke by hand is a lane she cannot diagnose when it is
 * quiet. Everyone else gets 403 — not because the data is dangerous, but because a route that
 * hands out a partner's instruction text should answer a precise question about who is asking.
 */

const MANAGING_PARTNER_ROLE = "MANAGING_PARTNER";

/** Who may speak for the lane: the claimer itself, or a partner at a keyboard. */
function mayClaim(ctx: RouteContext): boolean {
  const identity = ctx.identity;
  if (!identity) return false;
  if (identity.email.toLowerCase() === SUBSCRIPTION_CLAIMER_EMAIL) return true;
  return identity.roles.includes(MANAGING_PARTNER_ROLE);
}

const forbidden = (): Response =>
  json(
    {
      error: "forbidden",
      detail:
        "These routes belong to the subscription-seat claimer on the firm's own machine. They are reachable " +
        "by that agent's Access service token, or by a Managing Partner.",
    },
    { status: 403 },
  );

const seatSchema = z
  .string()
  .trim()
  .refine(isSeat, { message: `seat must be one of: ${SEATS.join(", ")}` });

const heartbeatSchema = z.object({
  device_id: z.string().trim().min(1).max(200),
  /*
   * A LIST, because one process serves both seats and pinging twice would be two round trips to
   * say one thing. An empty list is refused rather than treated as "all": a claimer that forgot to
   * say what it can run must not silently be offered work it cannot do.
   */
  seats: z.array(seatSchema).min(1).max(SEATS.length),
  hostname: z.string().trim().max(200).optional(),
  agent_version: z.string().trim().max(60).optional(),
  capabilities: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
});

/**
 * "I AM AWAKE." The whole availability mechanism, and it is one upsert.
 *
 * The response tells the claimer how often to ping and how long the firm will consider it fresh, so
 * the two halves cannot drift apart: a claimer shipped with a five-minute interval against a
 * two-minute window would be permanently invisible and nothing would say why. Read from the same
 * constants the router reads.
 */
export async function handleSubscriptionSeatHeartbeat(ctx: RouteContext): Promise<Response> {
  if (!mayClaim(ctx)) return forbidden();
  const parsed = heartbeatSchema.safeParse(await ctx.request.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid_input", detail: parsed.error.issues[0]?.message }, { status: 400 });

  for (const seat of parsed.data.seats as Seat[]) {
    await recordHeartbeat(ctx.env, {
      seat,
      deviceId: parsed.data.device_id,
      hostname: parsed.data.hostname ?? null,
      agentVersion: parsed.data.agent_version ?? null,
      ...(parsed.data.capabilities ? { capabilities: parsed.data.capabilities } : {}),
    });
  }

  return json({
    ok: true,
    seats: parsed.data.seats,
    heartbeat_interval_seconds: HEARTBEAT_INTERVAL_S,
    freshness_window_seconds: Math.round(HEARTBEAT_FRESH_MS / 1000),
  });
}

const runKindSchema = z
  .string()
  .trim()
  .refine(isRunKind, { message: `kind must be one of: ${RUN_KINDS.join(", ")}` });

const claimSchema = z.object({
  device_id: z.string().trim().min(1).max(200),
  /** Only the seats this machine can actually run. See `claimRun`. */
  seats: z.array(seatSchema).min(1).max(SEATS.length),
  /**
   * 0219. Which KINDS this claimer runs. Absent means ANSWER — the claimer that shipped with 0187
   * never says, and must never be handed a job that needs a worktree. The local-job claimer says
   * LOCAL_JOB and nothing else.
   */
  kinds: z.array(runKindSchema).min(1).max(RUN_KINDS.length).optional(),
  /**
   * 0246. This claimer can run a seat in live-search mode. Absent means no, so the claimer that shipped
   * before search is never handed a search row — it would answer from memory.
   */
  can_search: z.boolean().optional(),
  /** 14 Dec 2026: "github", "mac" or "mac-land" — which local jobs this machine takes (src/shared/work/localJobs.ts runsOn). */
  lane: z.enum(CLAIM_LANES).optional(),
});

/**
 * "GIVE ME ONE." Returns a run or an explicit nothing — never an error for an empty queue.
 *
 * AN EMPTY QUEUE IS THE NORMAL ANSWER and must look like one, because a claimer that treats it as a
 * failure will back off, log noise, or stop. Most of the firm's work is PUBLIC_MODEL_APPROVED and
 * never comes here at all; this lane is quiet by design.
 *
 * THE HEARTBEAT IS WRITTEN HERE TOO. A claimer asking for work has just proved it is awake, and
 * relying on the separate ping alone would mean a device that polls every second could still read
 * as stale if one heartbeat request were dropped.
 */
export async function handleSubscriptionSeatClaim(ctx: RouteContext): Promise<Response> {
  if (!mayClaim(ctx)) return forbidden();
  const parsed = claimSchema.safeParse(await ctx.request.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid_input", detail: parsed.error.issues[0]?.message }, { status: 400 });

  const seats = parsed.data.seats as Seat[];
  for (const seat of seats) await recordHeartbeat(ctx.env, { seat, deviceId: parsed.data.device_id });
  const kinds = (parsed.data.kinds ?? ["ANSWER"]) as RunKind[];
  const run = await claimRun(ctx.env, parsed.data.device_id, seats, new Date(), kinds, parsed.data.can_search === true, parsed.data.lane ?? null);
  if (!run) return json({
    run: null,
    detail: "nothing parked",
    ...(seats.includes("codex") && kinds.includes("ANSWER") ? { backup_lanes_on: await backupLanesOn(ctx.env) } : {}),
  });

  let job: unknown = null;
  if (run.run_kind === "LOCAL_JOB") {
    // Everything he has written by now starts with it (14 Dec 2026). A failed read hands out the job as it was queued.
    const { jobAsClaimed } = await import("./webPropertyChange");
    const asClaimed = await jobAsClaimed(ctx.env, run).catch((err) => {
      console.error(`jobAsClaimed ${run.id}: ${err instanceof Error ? err.message : String(err)}`);
      return run.job_json;
    });
    try {
      job = JSON.parse(asClaimed ?? "null");
    } catch {
      job = null;
    }
    /*
     * HER BACKUP SWITCH, AS IT STANDS AT THE CLAIM (10 Dec 2026). The Mac runs agy and Codex only when this says on
     * (model-roles.mjs#macLanes, partner-session.mjs#chiefSeats); a job without it, or a failed read, is off.
     */
    if (job && typeof job === "object") job = { ...(job as Record<string, unknown>), backup_lanes_on: await backupLanesOn(ctx.env) };
    // LEARNING CLUB SESSIONS NEVER SPEND WEST PEEK'S API CREDIT (owner, 1 Jan 2027). A card that cannot be read is
    // barred: the job waits for the seat rather than spend.
    if (job && typeof job === "object" && run.work_card_id) {
      const barred = await ctx.env.WP_OS_DB.prepare("SELECT kind, owner_id, requested_by_email FROM work_card WHERE id = ?1")
        .bind(run.work_card_id)
        .first<{ kind: string | null; owner_id: string | null; requested_by_email: string | null }>()
        .then((c) => (c ? cardPaidApiBarred({ kind: c.kind, owner_id: c.owner_id, partnerAsked: Boolean(partnerByEmail(c.requested_by_email ?? "")) }) : true))
        .catch(() => true);
      if (barred) job = { ...(job as Record<string, unknown>), no_paid_api: true };
    }
    // AN ALERT OR OUTSIDE-WORDS TURN IS READ-ONLY ON THE MAC TOO (30 Dec 2026, p0-split). The card carries text from outside, so the Mac offers
    // that turn read tools and hand_to_chief only. A failed read is an alert turn: fewer tools, never more.
    if (job && typeof job === "object" && run.work_card_id) {
      const alert = await turnIsDataOnly(ctx.env, run.work_card_id).catch(() => true);
      if (alert) job = { ...(job as Record<string, unknown>), alert_turn: true };
    }
  }

  return json({
    run: {
      id: run.id,
      seat: run.seat,
      run_kind: run.run_kind,
      needs_search: run.needs_search === 1,
      // The files this run carries, by name and kind — never the storage key. The holder fetches each one from
      // `/api/subscription-seats/attachment` while it holds the run.
      attachments: (readRefs(run.attachments_json, run.id) ?? []).map((r) => ({ n: r.n, kind: r.kind, media_type: r.media_type, label: r.label, bytes: r.bytes })),
      job,
      purpose: run.purpose,
      prompt: run.prompt,
      model_access: run.model_access,
      max_seconds: run.max_seconds,
      attempt_count: run.attempt_count,
      /*
       * SAID ON EVERY RUN, not documented once. This work carries LP names, deal terms or fund
       * figures. It may be answered by Claude Code on this machine — the subscription's terms
       * forbid training on it — and it may not be pasted anywhere else, written to a shared
       * location, or handed to another tool.
       */
      handling:
        run.needs_search === 1
          ? /*
             * A SEARCH ROW IS PUBLIC RESEARCH, NOT PRIVATE MATERIAL (0246). It carries no LP names or deal
             * terms — the router would not have parked it as a search call otherwise — and its job is to
             * leave the machine for the open web. The honesty line is the one that matters here: the
             * answer is only accepted if the CLI's own record shows searches ran.
             */
            "Public web research. Use live web search for this and open the pages you cite; do not answer from memory. " +
            "Cite only a page you actually opened. Report only the answer in the format the instruction asks for."
          : "Private model only. Answer this on this machine with the seat named above and report the answer back. " +
            "Do not send it anywhere else, do not write it to disk outside the run, and do not paste it into another tool.",
    },
  });
}

const reportSchema = z
  .object({
    device_id: z.string().trim().min(1).max(200),
    run_id: z.string().trim().min(1).max(200),
    output_text: z.string().max(400_000).optional(),
    error: z.string().trim().max(2_000).optional(),
    /**
     * 0245. The seat's plan is out of usage — a fact about the plan, not about this prompt. The
     * Worker skips the seat until `retry_after_seconds` (bounded; a default when absent) instead of
     * parking the next call on it too. Only honoured on a failure report.
     */
    seat_exhausted: z.boolean().optional(),
    retry_after_seconds: z.number().int().min(1).max(7 * 24 * 60 * 60).optional(),
    /**
     * 0246. What the claimer COUNTED in the CLI's own event stream on a search run, and the queries and
     * pages it saw. The Worker believes a search answer only when `search_events` is at least one.
     */
    search_events: z.number().int().min(0).max(10_000).optional(),
    search_queries: z.array(z.string().max(400)).max(100).optional(),
  })
  .refine((v) => (v.output_text && v.output_text.length > 0) || (v.error && v.error.length > 0), {
    message: "report either output_text or error — a report that says neither tells the router nothing",
  });

/**
 * "HERE IS THE ANSWER", or "I could not."
 *
 * EITHER IS A RESULT. A claimer that hits an error and says so lets the chain move on inside the
 * same run; a claimer that says nothing leaves the row for the reaper and the partner waits out the
 * router's ninety seconds for no reason. So the failure path is a first-class report, not an
 * exception, and the schema refuses a report that carries neither.
 *
 * A REJECTED REPORT IS ANSWERED WITH A REASON, not a 409 and a shrug: the usual cause is a machine
 * coming back from sleep to find its run was returned to the pool and answered elsewhere, which is
 * the system working correctly and something the claimer should log calmly rather than retry.
 */
export async function handleSubscriptionSeatReport(ctx: RouteContext): Promise<Response> {
  if (!mayClaim(ctx)) return forbidden();
  const parsed = reportSchema.safeParse(await ctx.request.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid_input", detail: parsed.error.issues[0]?.message }, { status: 400 });

  const result = await reportRun(ctx.env, {
    runId: parsed.data.run_id,
    deviceId: parsed.data.device_id,
    outputText: parsed.data.output_text ?? null,
    error: parsed.data.error ?? null,
    searchEvents: parsed.data.search_events ?? null,
    searchQueries: parsed.data.search_queries ?? null,
  });
  if (!result.accepted) return json({ accepted: false, detail: result.detail }, { status: 409 });

  let exhaustedUntil: string | null = null;
  if (parsed.data.seat_exhausted && !parsed.data.output_text) {
    const row = await readRun(ctx.env, parsed.data.run_id);
    if (row && isSeat(row.seat)) {
      exhaustedUntil = (
        await markSeatExhausted(ctx.env, {
          seat: row.seat,
          deviceId: parsed.data.device_id,
          reason: parsed.data.error ?? null,
          retryAfterSeconds: parsed.data.retry_after_seconds ?? null,
        })
      ).until;
    }
  }
  return json({ accepted: true, detail: result.detail, ...(exhaustedUntil ? { seat_skipped_until: exhaustedUntil } : {}) });
}

/**
 * "GIVE ME THE FILE." The claimer that HOLDS a run fetches that run's own files, one at a time (0249).
 *
 * Answered only for a run that is CLAIMED by the asking device, for a file number the run actually lists. A run that
 * was returned to the pool, answered elsewhere or ended gets a 404, and so does a device that is not the holder — a
 * file parked for one lane must not be readable by whoever can name its run id.
 */
export async function handleSubscriptionSeatAttachment(ctx: RouteContext): Promise<Response> {
  if (!mayClaim(ctx)) return forbidden();
  const url = new URL(ctx.request.url);
  const runId = url.searchParams.get("run_id") ?? "";
  const deviceId = url.searchParams.get("device_id") ?? "";
  const n = Number(url.searchParams.get("n"));
  if (!runId || !deviceId || !Number.isInteger(n) || n < 0) return json({ error: "invalid_input", detail: "run_id, device_id and n are required" }, { status: 400 });
  const row = await readRun(ctx.env, runId);
  if (!row || row.status !== "CLAIMED" || row.claimed_by !== deviceId || row.attachments_cleared_at) {
    return json({ error: "not_found", detail: "this device does not hold that run, or the run has ended" }, { status: 404 });
  }
  const ref = (readRefs(row.attachments_json, row.id) ?? []).find((r) => r.n === n);
  if (!ref || !ctx.env.WP_OS_DOCUMENTS) return json({ error: "not_found", detail: "that run carries no such file" }, { status: 404 });
  const object = await ctx.env.WP_OS_DOCUMENTS.get(ref.key);
  if (!object) return json({ error: "not_found", detail: "the file is no longer stored" }, { status: 404 });
  return new Response(await object.arrayBuffer(), {
    status: 200,
    headers: { "content-type": ref.media_type, "content-disposition": `attachment; filename="${ref.label}"`, "cache-control": "no-store" },
  });
}

const progressSchema = z.object({
  device_id: z.string().trim().min(1).max(200),
  run_id: z.string().trim().min(1).max(200),
  note: z.string().trim().max(400).optional(),
  /** The Mac is about to merge a website job and asks whether the yes still stands (scripts/duties/lib/merge-gate.mjs). */
  before_merge: z.literal(true).optional(),
});

/**
 * "STILL HERE." A long job's pulse (0219). Written every minute while the duty script's child
 * runs, read by the reaper instead of the claim time. A rejected pulse tells the claimer to stop:
 * its run was returned to the pool or closed while it slept.
 */
export async function handleSubscriptionSeatProgress(ctx: RouteContext): Promise<Response> {
  if (!mayClaim(ctx)) return forbidden();
  const parsed = progressSchema.safeParse(await ctx.request.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid_input", detail: parsed.error.issues[0]?.message }, { status: 400 });
  const result = await progressRun(ctx.env, { runId: parsed.data.run_id, deviceId: parsed.data.device_id, note: parsed.data.note ?? null });
  if (!result.accepted) return json({ accepted: false, detail: result.detail }, { status: 409 });
  if (parsed.data.before_merge) {
    const { mayMergeNow } = await import("./webPropertyChange");
    const may = await mayMergeNow(ctx.env, parsed.data.run_id);
    return json({ accepted: true, detail: result.detail, may_merge: may.answer, why: may.why });
  }
  return json({ accepted: true, detail: result.detail });
}

/**
 * IS THE LANE THERE? The same question the router asks, answerable by a person.
 *
 * Exists because "why did this card cost money" is the question the owner will actually ask, and
 * the honest answer is usually "your laptop was shut". A page that can say so beats reading run
 * explanations one at a time.
 */
export async function handleSubscriptionSeatStatus(ctx: RouteContext): Promise<Response> {
  if (!mayClaim(ctx)) return forbidden();
  const availability = await allSeatAvailability(ctx.env);
  const queued = await ctx.env.WP_OS_DB.prepare(
    `SELECT seat, status, COUNT(*) AS n FROM subscription_seat_run GROUP BY seat, status`,
  ).all<{ seat: string; status: string; n: number }>();
  return json({
    heartbeat_interval_seconds: HEARTBEAT_INTERVAL_S,
    freshness_window_seconds: Math.round(HEARTBEAT_FRESH_MS / 1000),
    /*
     * ANY seat awake means the firm has free frontier capacity right now. Reported as its own field
     * because that — not "are both up" — is the question the ladder actually asks.
     */
    any_seat_available: availability.some((a) => a.available),
    seats: availability.map((a) => ({
      seat: a.seat,
      available: a.available,
      reason: a.reason,
      device_id: a.deviceId,
      last_seen_at: a.lastSeenAt,
      queue: Object.fromEntries((queued.results ?? []).filter((r) => r.seat === a.seat).map((r) => [r.status, r.n])),
    })),
  });
}
