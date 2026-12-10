import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import type { Actor } from "../src/worker/services/authorize";
import { runAi, type RunAiInput } from "../src/worker/ai/runAi";
import { isSeatWait } from "../src/shared/ai/seatOrder";
import {
  claimRun,
  isSeat,
  markSeatExhausted,
  recordHeartbeat,
  reportRun,
  type Seat,
  type SeatRunRow,
} from "../src/worker/ai/subscriptionSeats";
import { allSeatAvailability } from "../src/worker/ai/subscriptionSeats";
import { BRIEF_USUAL_MODEL, briefServing } from "../src/shared/ai/briefServing";
import { BRIEF_EXPECTED_OUTPUT_TOKENS, BRIEF_ROUTE } from "../src/worker/services/dailyIntelligence";
import { orderByVendorFamily, vendorFamilyOf } from "../src/shared/ai/vendorFamily";

/**
 * THE OWNER'S LADDER, PROVEN AT EVERY RUNG AND AT EVERY POSITION OF THE LEVER (29 Sep 2026).
 *
 *     Claude Code seat → Codex seat → free lanes (where the content may go there) → Sonnet → Anthropic → …
 *
 * "I already pay $200 a month for CC and ChatGPT Plus and I want all of this to run off the strength
 *  of that. If both are gone we stay at $0. When I flip the switch, money is fine."
 *
 * Nothing here is asserted from a comment. The claimer is played by a loop that takes the parked
 * run and answers it (or says the plan is out of usage), the vendors are stubs that record which
 * model was asked for, and the lever is a real `budget_policy` row. Each case says what it proves
 * and what it would have looked like if the property did not hold.
 *
 * WHAT THIS DOES NOT PROVE: that the live CLIs print the sentences `detectUsageLimit` reads, that
 * the free lanes are good enough at the brief's job, or that OpenRouter's no-training constraint
 * still holds. Those need a real Mac and real vendors; the ledger labels them UNPROVEN.
 */

let t: TestDb;

const MP_ACTOR: Actor = {
  type: "HUMAN",
  firmUserId: "fu_scooter_taylor",
  roles: ["MANAGING_PARTNER"],
  firmScopes: ["west-peek"],
};

const env = (): Env => makeTestEnv(t.db, { OPENROUTER_API_KEY: "or", WP_ANTHROPIC_API_KEY: "ant", GEMINI_API_KEY: "g", OPENAI_API_KEY: "o" });

async function setLever(lever: "FREE_ONLY" | "MODERATE" | "OPEN"): Promise<void> {
  await t.db
    .prepare(
      `INSERT INTO budget_policy (id, firm_scope, cost_mode, privacy_mode, daily_cap_usd, per_run_cap_usd, honours_pins, prefers_frontier, spend_lever, defer_non_critical, set_by)
       VALUES (?1, 'west-peek', 'NORMAL', 'FRONTIER', 500, 500, 1, 0, ?2, 0, 'fu_sequoia_taylor')`,
    )
    .bind(`bp_ladder_${crypto.randomUUID()}`, lever)
    .run();
}

const awake = (seat: Seat): Promise<void> => recordHeartbeat(env(), { seat, deviceId: "mac-test", hostname: "her-mac" });

interface Vendor {
  fetchImpl: typeof fetch;
  /** Every model asked for, in order. */
  models: string[];
  hosts: string[];
}

/**
 * A vendor stub keyed by the MODEL in the request body. `free429` makes every `:free` lane and
 * Gemini's free tier answer 429 (the quota-exhausted shape); `freeText`/`paidText` are what each
 * side says, so a test can tell who answered from the text alone.
 */
function vendors(opts: { free429?: boolean; freeText?: string; paidText?: string; failModels?: RegExp } = {}): Vendor {
  const models: string[] = [];
  const hosts: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : (input as Request).url);
    hosts.push(url.host);
    let model = "";
    try {
      model = String((JSON.parse(String(init?.body ?? "{}")) as { model?: string }).model ?? "");
    } catch {
      /* not JSON */
    }
    if (!model && url.host.includes("generativelanguage")) model = "gemini-free";
    models.push(model);
    const isFree = model.endsWith(":free") || model === "gemini-free";
    if (opts.failModels?.test(model)) return new Response(JSON.stringify({ error: { message: "upstream unavailable" } }), { status: 503 });
    if (isFree && opts.free429) return new Response(JSON.stringify({ error: { message: "rate limited" } }), { status: 429 });
    const text = isFree ? (opts.freeText ?? "FREE LANE ANSWER") : (opts.paidText ?? "PAID LANE ANSWER");
    if (url.host.includes("generativelanguage")) {
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 5 } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(
      JSON.stringify({ model, choices: [{ message: { content: text }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 10 } }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as unknown as typeof fetch;
  return { fetchImpl, models, hosts };
}

/**
 * PLAY THE CLAIMER. Takes every run parked for the given seats and answers it: with `answer`, or —
 * for the seats in `outOfUsage` — with the failure report the real claimer sends when a CLI says
 * its plan is spent (which also marks the seat exhausted, exactly as the report route does).
 */
function claimer(seats: Seat[], opts: { answer?: string; outOfUsage?: Seat[] } = {}): { stop: () => Promise<void>; handled: SeatRunRow[] } {
  const handled: SeatRunRow[] = [];
  let live = true;
  const loop = (async () => {
    while (live) {
      const run = await claimRun(env(), "mac-test", seats);
      if (!run) {
        await new Promise((r) => setTimeout(r, 20));
        continue;
      }
      handled.push(run);
      if (isSeat(run.seat) && opts.outOfUsage?.includes(run.seat)) {
        await reportRun(env(), { runId: run.id, deviceId: "mac-test", error: `${run.seat} has run out of usage and said: usage limit reached` });
        await markSeatExhausted(env(), { seat: run.seat, deviceId: "mac-test", retryAfterSeconds: 3600, reason: "usage limit reached" });
      } else {
        await reportRun(env(), { runId: run.id, deviceId: "mac-test", outputText: opts.answer ?? `SEAT ANSWER (${run.seat})` });
      }
    }
  })();
  return {
    handled,
    stop: async () => {
      live = false;
      await loop;
    },
  };
}

const call = (overrides: Partial<RunAiInput> & { budgetContext?: RunAiInput["budgetContext"] }): RunAiInput => ({
  purpose: "ladder test",
  actor: MP_ACTOR,
  inputs: ["Write a careful answer."],
  sensitivity: "PUBLIC" as never,
  budgetContext: { judgement: true, expectedOutputTokens: 200 },
  routing: { category: "INTELLIGENCE" as const },
  ...overrides,
});

/** Card work, the brief, University, the market map — public content the owner named to lead on the seats. */
const SEAT_FIRST_PUBLIC = call({ budgetContext: { judgement: true, seatFirst: true, expectedOutputTokens: 200 }, routing: { category: "INTELLIGENCE" as const, taskClass: "university" } });
/** The same public judgement work, NOT named — what a blog help or a room packet is. */
const PLAIN_PUBLIC = call({ routing: { category: "INTELLIGENCE" as const, taskClass: "blog-help" } });
/** LP names, deal terms — private, so free lanes can never see it. */
const PRIVATE = call({
  sensitivity: "INTERNAL" as never,
  budgetContext: { judgement: true, confidential: true, expectedOutputTokens: 200 },
  routing: { category: "OPERATIONS" as const, taskClass: "employee-work" },
});
/** A PINNED call's shape (what the brief was until 13 Nov 2026; no caller pins now, and the router still honours one). */
const PINNED = (extra: { degradeAllowed?: boolean } = {}) =>
  call({
    verify: (text: string) => (text.length >= 20 ? null : "too short to be a brief"),
    budgetContext: {
      judgement: true,
      seatFirst: true,
      requireModel: BRIEF_USUAL_MODEL,
      ...(extra.degradeAllowed === false ? {} : { degradeAllowed: true }),
      expectedOutputTokens: 200,
    },
    routing: { category: "INTELLIGENCE" as const, taskClass: "daily-intelligence" },
  });

async function attemptsOf(runId: string) {
  const row = await t.db
    .prepare("SELECT attempts_json, explanation, selected_provider_key FROM ai_run_routing WHERE ai_run_id = ?1")
    .bind(runId)
    .first<{ attempts_json: string; explanation: string; selected_provider_key: string }>();
  return { attempts: JSON.parse(row!.attempts_json) as Array<{ provider_key: string; model: string; outcome: string }>, explanation: row!.explanation, selected: row!.selected_provider_key };
}

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await disposeTestDb(t);
});
beforeEach(async () => {
  // A case starts with both seats away and nothing parked: state left behind by one case must not decide the next.
  await t.db.prepare("DELETE FROM subscription_seat_device").run();
  await t.db.prepare("DELETE FROM subscription_seat_run").run();
  await t.db.prepare("DELETE FROM provider_lane_health").run();
  // Each case starts with an empty run log: the router re-ranks a duty kind's lanes from it (13 Nov 2026).
  await t.db.prepare("DELETE FROM ai_run_routing").run();
  // Her agy and Codex switch starts off, as in production (10 Dec 2026).
  await backupSwitch(false);
});
/** Her agy and Codex switch (migration 0327): off by default; a case that proves the "on" world flips it. */
const backupSwitch = (on: boolean) => t.db.prepare("UPDATE owner_operating_control SET backup_lanes = ?1 WHERE id = 1").bind(on ? 1 : 0).run();

// ═════════════════════════════════════════════════════════════════════════════════════════════
describe("MODERATE — the ladder as the owner drew it", () => {
  beforeEach(() => setLever("MODERATE"));

  it("public writing she named (BULK_WRITING, kind 4) leads on Gemini free; with the free lanes spent Claude Code writes it, and Codex is never handed it (model plan draft 3)", async () => {
    await awake("claude_code");
    await awake("codex");
    const c = claimer(["claude_code", "codex"]);
    const v = vendors();
    const { run } = await runAi(env(), SEAT_FIRST_PUBLIC, { fetchImpl: v.fetchImpl });
    await c.stop();
    expect(run.status).toBe("COMPLETED");
    expect(run.output_text).toContain("FREE LANE ANSWER");
    expect(c.handled, "no seat was asked while a free lane could write it").toEqual([]);
    expect(v.models, "Gemini free leads the kind").toEqual(["gemini-free"]);
    expect((await attemptsOf(run.id)).explanation).toContain("model_plan_kind=BULK_WRITING");

    await t.db.prepare("DELETE FROM provider_lane_health").run();
    const c2 = claimer(["claude_code", "codex"]);
    const v2 = vendors({ free429: true });
    const { run: second } = await runAi(env(), SEAT_FIRST_PUBLIC, { fetchImpl: v2.fetchImpl });
    await c2.stop();
    expect(second.status).toBe("COMPLETED");
    expect(second.output_text).toContain("SEAT ANSWER (claude_code)");
    expect(c2.handled.map((r) => r.seat), "Codex is not in the BULK_WRITING row").toEqual(["claude_code"]);
    expect(v2.models.every((m) => m.endsWith(":free") || m === "gemini-free"), `no paid model was asked: ${v2.models.join(", ")}`).toBe(true);
  }, 90_000);

  it("HIGH_STAKES work with Claude Code out of usage: her switch off, Codex is never handed it; on, Codex only after every West Peek lane failed; Claude Code is never asked twice", async () => {
    const HIGH = call({ budgetContext: { judgement: true, important: true, expectedOutputTokens: 200 } });
    await awake("claude_code");
    await awake("codex");
    let c = claimer(["claude_code", "codex"], { outOfUsage: ["claude_code"] });
    let v = vendors();
    const { run: off } = await runAi(env(), HIGH, { fetchImpl: v.fetchImpl });
    await c.stop();
    expect(off.status, off.failure_reason ?? "").toBe("COMPLETED");
    expect(off.output_text, "switch off: West Peek's paid lane, never her Codex").toContain("PAID LANE ANSWER");
    expect(c.handled.map((r) => r.seat)).toEqual(["claude_code"]);
    // On, with every paid lane answering: still not Codex, because Codex comes after them.
    await backupSwitch(true);
    c = claimer(["claude_code", "codex"]);
    v = vendors();
    const { run: onPaid } = await runAi(env(), HIGH, { fetchImpl: v.fetchImpl });
    await c.stop();
    expect(onPaid.output_text).toContain("PAID LANE ANSWER");
    expect(c.handled, "Claude Code is spent and Codex stands behind the paid lanes").toEqual([]);
    // On, with every paid lane failing: Codex answers, last.
    c = claimer(["claude_code", "codex"]);
    v = vendors({ failModels: /./ });
    const { run } = await runAi(env(), HIGH, { fetchImpl: v.fetchImpl });
    await c.stop();
    expect(run.status, run.failure_reason ?? "").toBe("COMPLETED");
    expect(run.output_text).toContain("SEAT ANSWER (codex)");
    expect(c.handled.map((r) => r.seat)).toEqual(["codex"]);
    expect(v.models.length, "the paid lanes were asked before her Codex").toBeGreaterThan(0);
    // And the next call does not even try the seat that said its plan is spent.
    const seats = await allSeatAvailability(env());
    expect(seats.find((s) => s.seat === "claude_code")?.available).toBe(false);
    expect(seats.find((s) => s.seat === "codex")?.available).toBe(true);
  }, 90_000);

  it("named public writing with both seats out of usage is written by the FREE lanes, and calls no paid model", async () => {
    await awake("claude_code");
    await awake("codex");
    await markSeatExhausted(env(), { seat: "claude_code", deviceId: "mac-test", retryAfterSeconds: 3600 });
    await markSeatExhausted(env(), { seat: "codex", deviceId: "mac-test", retryAfterSeconds: 3600 });
    const v = vendors();
    const { run } = await runAi(env(), SEAT_FIRST_PUBLIC, { fetchImpl: v.fetchImpl });
    expect(run.status).toBe("COMPLETED");
    expect(run.output_text).toContain("FREE LANE ANSWER");
    expect(v.models.length).toBeGreaterThan(0);
    expect(v.models.every((m) => m.endsWith(":free") || m === "gemini-free"), `only free models were asked: ${v.models.join(", ")}`).toBe(true);
    const parked = await t.db.prepare("SELECT COUNT(*) AS n FROM subscription_seat_run").first<{ n: number }>();
    expect(parked?.n, "nothing was parked on a seat that is out of usage").toBe(0);
  }, 60_000);

  it("falls to paid Sonnet only when no seat is awake AND every free lane has failed, and records the walk", async () => {
    const v = vendors({ free429: true });
    const { run } = await runAi(env(), SEAT_FIRST_PUBLIC, { fetchImpl: v.fetchImpl });
    expect(run.status).toBe("COMPLETED");
    expect(run.output_text).toContain("PAID LANE ANSWER");
    const { attempts } = await attemptsOf(run.id);
    const last = attempts[attempts.length - 1]!;
    expect(last.model).toBe("anthropic/claude-sonnet-5");
    expect(last.outcome).toBe("COMPLETED");
    expect(attempts.slice(0, -1).every((a) => a.outcome !== "COMPLETED")).toBe(true);
    expect(v.models.findIndex((m) => m === "anthropic/claude-sonnet-5"), "Sonnet came after the free lanes, not before").toBeGreaterThan(0);
  }, 60_000);

  it("routine public work leads on a FREE lane (Gemini free first) even with both seats awake, and spends nothing (6 Nov 2026)", async () => {
    await awake("claude_code");
    await awake("codex");
    const c = claimer(["claude_code", "codex"]);
    const v = vendors();
    const { run } = await runAi(env(), PLAIN_PUBLIC, { fetchImpl: v.fetchImpl });
    await c.stop();
    expect(run.status).toBe("COMPLETED");
    expect(run.output_text).toContain("FREE LANE ANSWER");
    expect(c.handled, "no seat was asked while a free lane could answer").toEqual([]);
    expect(v.models, "Gemini free is asked first, and it answered").toEqual(["gemini-free"]);
  }, 60_000);

  it("routine public work (READING) with the free lanes spent goes to CLAUDE CODE, never Codex, before any paid model", async () => {
    await awake("claude_code");
    await awake("codex");
    const both = claimer(["claude_code", "codex"]);
    const v = vendors({ free429: true });
    const { run } = await runAi(env(), PLAIN_PUBLIC, { fetchImpl: v.fetchImpl });
    await both.stop();
    expect(run.status).toBe("COMPLETED");
    expect(run.output_text).toContain("SEAT ANSWER (claude_code)");
    expect(both.handled.map((r) => r.seat), "Codex is not in the READING row: only Claude Code is handed it").toEqual(["claude_code"]);
    expect(v.models.length).toBeGreaterThan(0);
    expect(v.models.every((m) => m.endsWith(":free") || m === "gemini-free"), `only free models were asked: ${v.models.join(", ")}`).toBe(true);
    expect(v.models[0], "Gemini free before OpenRouter free").toBe("gemini-free");

    await t.db.prepare("DELETE FROM subscription_seat_device WHERE seat = 'codex'").run();
    await t.db.prepare("DELETE FROM provider_lane_health").run();
    const claudeOnly = claimer(["claude_code"]);
    const v2 = vendors({ free429: true });
    const { run: second } = await runAi(env(), PLAIN_PUBLIC, { fetchImpl: v2.fetchImpl });
    await claudeOnly.stop();
    expect(second.status).toBe("COMPLETED");
    expect(second.output_text).toContain("SEAT ANSWER (claude_code)");
    expect(v2.models.every((m) => m.endsWith(":free") || m === "gemini-free"), `no paid model was asked: ${v2.models.join(", ")}`).toBe(true);
  }, 90_000);

  it("private work still leads on the seats and still never touches a free lane", async () => {
    await awake("claude_code");
    const c = claimer(["claude_code"]);
    const v = vendors();
    const { run } = await runAi(env(), PRIVATE, { fetchImpl: v.fetchImpl });
    await c.stop();
    expect(run.output_text).toContain("SEAT ANSWER (claude_code)");
    expect(v.models.some((m) => m.endsWith(":free"))).toBe(false);
  }, 60_000);

  it("IMPORTANT public work (a TLC brand draft) with both seats gone never takes a free lane, even at MODERATE", async () => {
    const v = vendors();
    const { run } = await runAi(env(), call({ budgetContext: { judgement: true, important: true, expectedOutputTokens: 200 } }), { fetchImpl: v.fetchImpl });
    expect(v.models.some((m) => m.endsWith(":free") || m === "gemini-free"), `asked: ${v.models.join(", ")}`).toBe(false);
    expect(run.output_text ?? "").not.toContain("FREE LANE ANSWER");
  }, 60_000);

  it("private work with both seats gone goes to PAID Claude, never to a free lane", async () => {
    const v = vendors();
    const { run } = await runAi(env(), PRIVATE, { fetchImpl: v.fetchImpl });
    expect(run.status).toBe("COMPLETED");
    // Paid Claude: Anthropic direct on West Peek's key (Sonnet 5.5, migration 0326) or Sonnet at OpenRouter.
    expect(v.models[0], "paid Sonnet first, never a cheaper stand-in").toMatch(/^(anthropic\/)?claude-sonnet-5(-5)?$/);
    expect(v.models.some((m) => m.endsWith(":free") || m === "gemini-free"), "no free lane saw private work").toBe(false);
  }, 60_000);

  it("a pinned call: seats first, then a free lane whose reply the caller's own verifier accepts, then the pinned model", async () => {
    // Free lane says something too short for the verifier → refused → the walk reaches Sonnet.
    const v = vendors({ freeText: "short", paidText: "A real brief that is long enough to pass the verifier." });
    const { run } = await runAi(env(), PINNED(), { fetchImpl: v.fetchImpl });
    expect(run.status).toBe("COMPLETED");
    expect(run.output_text).toContain("A real brief");
    const { attempts } = await attemptsOf(run.id);
    expect(attempts.some((a) => a.model.endsWith(":free") && a.outcome !== "COMPLETED"), "a rejected free reply is a failed attempt, not an answer").toBe(true);
    expect(attempts[attempts.length - 1]!.model).toBe("anthropic/claude-sonnet-5");
  }, 90_000);

  it("a pinned call: a free lane whose reply passes is accepted — and briefServing marks that model as a weaker one", async () => {
    const v = vendors({ freeText: "A free-lane brief that is long enough to pass the verifier." });
    const { run } = await runAi(env(), PINNED(), { fetchImpl: v.fetchImpl });
    expect(run.status).toBe("COMPLETED");
    const served = briefServing((run as unknown as { model?: string }).model);
    expect(served.degraded).toBe(true);
    expect(served.note).toContain("not by Claude");
  }, 60_000);
});

// ═════════════════════════════════════════════════════════════════════════════════════════════
describe("after paid Claude comes OpenAI, then everything else (judgement work)", () => {
  beforeEach(() => setLever("MODERATE"));

  it("walks paid Sonnet → Anthropic direct → the rest of Claude → OpenAI, and asks Gemini only after OpenAI", async () => {
    // Every Claude lane is down, so the walk has to leave the family; OpenAI must be the next family, not whichever is cheapest.
    const v = vendors({ failModels: /claude/i, paidText: "answered after Claude was unavailable" });
    const { run } = await runAi(env(), PRIVATE, { fetchImpl: v.fetchImpl });
    expect(run.status).toBe("COMPLETED");
    expect(run.output_text).toContain("answered after Claude was unavailable");
    const asked = v.models;
    const firstOpenAi = asked.findIndex((m) => m.startsWith("openai/") || m.startsWith("gpt-"));
    expect(firstOpenAi, `OpenAI was reached: ${asked.join(" → ")}`).toBeGreaterThan(0);
    const before = asked.slice(0, firstOpenAi);
    expect(before.length).toBeGreaterThan(0);
    expect(before.every((m) => /claude/i.test(m)), `only Claude lanes came before OpenAI: ${before.join(" → ")}`).toBe(true);
    expect(asked.slice(0, firstOpenAi + 1).some((m) => m.startsWith("google/") || m.startsWith("gemini")), "Gemini was not asked ahead of OpenAI").toBe(false);
    expect(run.model).toMatch(/^openai\/|^gpt-/);
  }, 60_000);

  it("never lets a free lane see it on the way: private work skips FREE even when everything paid has failed except OpenAI", async () => {
    const v = vendors({ failModels: /claude/i });
    await runAi(env(), PRIVATE, { fetchImpl: v.fetchImpl });
    expect(v.models.some((m) => m.endsWith(":free") || m === "gemini-free")).toBe(false);
  }, 60_000);
});

describe("vendorFamily — the order, as a pure rule", () => {
  it("names the family from the provider key or the model id", () => {
    expect(vendorFamilyOf("openrouter", "anthropic/claude-haiku-4.5")).toBe("CLAUDE");
    expect(vendorFamilyOf("anthropic", "claude-sonnet-5")).toBe("CLAUDE");
    expect(vendorFamilyOf("openrouter", "openai/gpt-5-mini")).toBe("OPENAI");
    expect(vendorFamilyOf("openai", "gpt-5")).toBe("OPENAI");
    expect(vendorFamilyOf("openrouter", "google/gemini-2.5-flash")).toBe("OTHER");
    expect(vendorFamilyOf(undefined, "nvidia/nemotron-3-ultra-550b-a55b")).toBe("OTHER");
  });

  it("is stable inside a family: health and price ordering are not overruled", () => {
    const lanes = [
      { providerKey: "openrouter", model: "google/gemini-2.5-flash-lite" },
      { providerKey: "openrouter", model: "openai/gpt-5-mini" },
      { providerKey: "openrouter", model: "anthropic/claude-haiku-4.5" },
      { providerKey: "openrouter", model: "nvidia/nemotron-3-ultra-550b-a55b" },
      { providerKey: "openrouter", model: "anthropic/claude-sonnet-5" },
      { providerKey: "openai", model: "gpt-5" },
    ];
    expect(orderByVendorFamily(lanes).map((l) => l.model)).toEqual([
      "anthropic/claude-haiku-4.5",
      "anthropic/claude-sonnet-5",
      "openai/gpt-5-mini",
      "gpt-5",
      "google/gemini-2.5-flash-lite",
      "nvidia/nemotron-3-ultra-550b-a55b",
    ]);
  });

  it("returns a new list and adds nothing", () => {
    const lanes = [{ providerKey: "openrouter", model: "google/gemini-2.5-flash" }];
    const out = orderByVendorFamily(lanes);
    expect(out).not.toBe(lanes);
    expect(out).toEqual(lanes);
    expect(orderByVendorFamily([])).toEqual([]);
  });
});

// ═════════════════════════════════════════════════════════════════════════════════════════════
describe("OPEN — the switch for 'I need good work right now'", () => {
  beforeEach(() => setLever("OPEN"));

  it("skips the free lanes for named work: seats away → Sonnet is the first model asked", async () => {
    const v = vendors();
    const { run } = await runAi(env(), SEAT_FIRST_PUBLIC, { fetchImpl: v.fetchImpl });
    expect(run.status).toBe("COMPLETED");
    expect(v.models[0]).toBe("anthropic/claude-sonnet-5");
    expect(v.models.some((m) => m.endsWith(":free") || m === "gemini-free")).toBe(false);
  }, 60_000);

  it("still leads on the seats when one is awake — the subscription is free even when money is fine", async () => {
    await awake("claude_code");
    const c = claimer(["claude_code"]);
    const v = vendors();
    const { run } = await runAi(env(), SEAT_FIRST_PUBLIC, { fetchImpl: v.fetchImpl });
    await c.stop();
    expect(run.output_text).toContain("SEAT ANSWER (claude_code)");
    expect(v.models).toEqual([]);
  }, 60_000);

  it("a pinned call goes seats → the pinned model, with no free lane in between", async () => {
    const v = vendors({ paidText: "A real brief that is long enough to pass the verifier." });
    const { run } = await runAi(env(), PINNED(), { fetchImpl: v.fetchImpl });
    expect(run.status).toBe("COMPLETED");
    expect(v.models[0]).toBe("anthropic/claude-sonnet-5");
    expect(briefServing((run as unknown as { model?: string }).model).degraded).toBe(false);
  }, 60_000);
});

// ═════════════════════════════════════════════════════════════════════════════════════════════
describe("FREE ONLY — the $0 posture: her seats, then free lanes, and nothing that costs money", () => {
  beforeEach(() => setLever("FREE_ONLY"));

  it("private work runs on her seat — a seat counts as a $0 lane — and calls no vendor", async () => {
    await awake("claude_code");
    const c = claimer(["claude_code"]);
    const v = vendors();
    const { run } = await runAi(env(), PRIVATE, { fetchImpl: v.fetchImpl });
    await c.stop();
    expect(run.status).toBe("COMPLETED");
    expect(run.output_text).toContain("SEAT ANSWER (claude_code)");
    expect(v.models).toEqual([]);
  }, 60_000);

  it("DECLARED private work with both seats gone WAITS for a seat (a technical wait, never her spend question), and calls nothing: a declaration is never masked out (PR #657 review, F2)", async () => {
    const v = vendors();
    const { run } = await runAi(env(), PRIVATE, { fetchImpl: v.fetchImpl });
    expect(run.status).toBe("PREFLIGHT_BLOCKED");
    expect(run.failure_reason ?? "").toMatch(/^seat_wait_important_work:/);
    expect(run.failure_reason ?? "").not.toMatch(/lever|MODERATE/);
    expect(isSeatWait(run.failure_reason), "the sweep reads it as a wait and retries by itself").toBe(true);
    expect(v.models, "not a paid model, and not a free one that trains").toEqual([]);
  }, 60_000);

  it("LP data the fence FOUND (a committed LP named) with both seats gone takes the LP row's MASKED free step (draft 3); with the free lanes spent too it WAITS for a seat", async () => {
    // A made-up committed LP; the call does not declare anything, the fence reads the name.
    await t.db.prepare("INSERT OR IGNORE INTO lp_record (id, legal_name, lp_type, status, created_by) VALUES ('lp_larkspur', 'Larkspur Vale Trust', 'FAMILY_OFFICE', 'COMMITTED', 'fu_pat_example')").run();
    const FOUND = call({ sensitivity: "INTERNAL" as never, inputs: ["Write a careful thank-you to Larkspur Vale Trust."], routing: { category: "OPERATIONS" as const, taskClass: "employee-work" } });
    const v = vendors();
    const { run } = await runAi(env(), FOUND, { fetchImpl: v.fetchImpl });
    expect(run.status).toBe("COMPLETED");
    expect(run.output_text).toContain("FREE LANE ANSWER");
    expect(v.models.length).toBeGreaterThan(0);
    expect(v.models.every((m) => m.endsWith(":free") || m === "gemini-free"), `only free models, never a paid one: ${v.models.join(", ")}`).toBe(true);

    await t.db.prepare("DELETE FROM provider_lane_health").run();
    const v2 = vendors({ free429: true });
    const { run: waits } = await runAi(env(), FOUND, { fetchImpl: v2.fetchImpl });
    expect(waits.status).toBe("PREFLIGHT_BLOCKED");
    expect(waits.failure_reason ?? "").toMatch(/^seat_wait_important_work:/);
    expect(waits.failure_reason ?? "").not.toMatch(/lever|MODERATE/);
    expect(isSeatWait(waits.failure_reason), "the sweep reads it as a wait and retries by itself").toBe(true);
    expect(v2.models.every((m) => m.endsWith(":free") || m === "gemini-free"), `not a paid model: ${v2.models.join(", ")}`).toBe(true);
  }, 90_000);

  it("IMPORTANT public work (a TLC brand draft) leads on Claude Code; Codex only with her switch on; with every seat gone WAITS — never a free lane", async () => {
    const IMPORTANT = call({ budgetContext: { judgement: true, important: true, expectedOutputTokens: 200 } });
    await awake("claude_code");
    await awake("codex");
    let c = claimer(["claude_code", "codex"], { outOfUsage: ["claude_code"] });
    let v = vendors();
    const { run: off } = await runAi(env(), IMPORTANT, { fetchImpl: v.fetchImpl });
    await c.stop();
    expect(off.status, "switch off: Claude Code spent, Codex awake, and still a wait").not.toBe("COMPLETED");
    expect(off.failure_reason ?? "", "the stop carries its reason").toMatch(/\S/);
    expect(c.handled.map((r) => r.seat)).toEqual(["claude_code"]);
    expect(v.models).toEqual([]);
    await backupSwitch(true);
    c = claimer(["claude_code", "codex"]);
    v = vendors();
    const { run } = await runAi(env(), IMPORTANT, { fetchImpl: v.fetchImpl });
    await c.stop();
    expect(run.output_text).toContain("SEAT ANSWER (codex)");
    expect(c.handled.map((r) => r.seat)).toEqual(["codex"]);
    expect(v.models).toEqual([]);
    await markSeatExhausted(env(), { seat: "codex", deviceId: "mac-test", retryAfterSeconds: 3600 });
    const v2 = vendors();
    const { run: waiting } = await runAi(env(), IMPORTANT, { fetchImpl: v2.fetchImpl });
    expect(waiting.status).toBe("PREFLIGHT_BLOCKED");
    expect(waiting.failure_reason ?? "").toMatch(/^seat_wait_important_work:/);
    expect(v2.models, "no free lane, no paid lane").toEqual([]);
  }, 90_000);

  it("THE ROUTE ORDER, end to end (model plan draft 3): READING → free, Claude Code, named stop, never Codex; HIGH_STAKES → Claude Code first; LP data → Claude Code, Codex, then free lanes on masked text only", async () => {
    const onlyFree = (models: string[]) => models.every((m) => m.endsWith(":free") || m === "gemini-free");
    const reset = async () => {
      await t.db.prepare("DELETE FROM subscription_seat_device").run();
      await t.db.prepare("DELETE FROM subscription_seat_run").run();
      await t.db.prepare("DELETE FROM provider_lane_health").run();
      await t.db.prepare("DELETE FROM ai_run_routing").run();
    };
    // ROUTINE 1: both seats awake, and still the free lane answers first. Gemini free leads.
    await awake("claude_code");
    await awake("codex");
    let c = claimer(["claude_code", "codex"]);
    let v = vendors();
    let { run } = await runAi(env(), PLAIN_PUBLIC, { fetchImpl: v.fetchImpl });
    await c.stop();
    expect(run.status, run.failure_reason ?? "").toBe("COMPLETED");
    expect(run.output_text).toContain("FREE LANE ANSWER");
    expect(v.models[0]).toBe("gemini-free");
    expect(c.handled).toEqual([]);
    // ROUTINE 2: free lanes spent → Claude Code (READING's only Worker seat); Codex awake is never handed it.
    await reset();
    await awake("claude_code");
    await awake("codex");
    c = claimer(["claude_code", "codex"]);
    v = vendors({ free429: true });
    ({ run } = await runAi(env(), PLAIN_PUBLIC, { fetchImpl: v.fetchImpl }));
    await c.stop();
    expect(run.output_text).toContain("SEAT ANSWER (claude_code)");
    expect(c.handled.map((r) => r.seat)).toEqual(["claude_code"]);
    expect(v.models.length).toBeGreaterThan(0);
    // ROUTINE 3: Claude out of usage too → not Codex: the run does not complete on a seat outside its row.
    await reset();
    await awake("claude_code");
    await awake("codex");
    c = claimer(["claude_code", "codex"], { outOfUsage: ["claude_code"] });
    v = vendors({ free429: true });
    ({ run } = await runAi(env(), PLAIN_PUBLIC, { fetchImpl: v.fetchImpl }));
    await c.stop();
    expect(run.status).not.toBe("COMPLETED");
    expect(c.handled.map((r) => r.seat)).toEqual(["claude_code"]);
    // ROUTINE 4: nothing left → a NAMED stop on the run. Never completed, never silent, never a paid model.
    await reset();
    v = vendors({ free429: true });
    ({ run } = await runAi(env(), PLAIN_PUBLIC, { fetchImpl: v.fetchImpl }));
    expect(run.status).not.toBe("COMPLETED");
    expect(run.failure_reason ?? "", "the stop carries its reason").toMatch(/\S/);
    expect(onlyFree(v.models), `no paid model was asked: ${v.models.join(", ")}`).toBe(true);

    // IMPORTANT: Claude Code first, with free lanes available and never asked.
    await reset();
    await awake("claude_code");
    await awake("codex");
    c = claimer(["claude_code", "codex"]);
    v = vendors();
    ({ run } = await runAi(env(), call({ budgetContext: { judgement: true, important: true, expectedOutputTokens: 200 } }), { fetchImpl: v.fetchImpl }));
    await c.stop();
    expect(run.output_text).toContain("SEAT ANSWER (claude_code)");
    expect(c.handled.map((r) => r.seat)).toEqual(["claude_code"]);
    expect(v.models).toEqual([]);

    // LP DATA (draft 3: one LP row, hard or not): Claude Code, then Codex, then free lanes on MASKED text only.
    const privateCall = (budgetContext: RunAiInput["budgetContext"]) =>
      call({ sensitivity: "INTERNAL" as never, inputs: ["Draft the side letter. Their commitment amount is 2m."], budgetContext, routing: { category: "OPERATIONS" as const, taskClass: "employee-work" } });
    const HARD = { judgement: true, important: true, expectedOutputTokens: 200 };
    const SHORT = { judgement: true, expectedOutputTokens: 200 };
    // Her switch off (production): Claude away and Codex awake, and Codex is still never handed LP work.
    await reset();
    await awake("codex");
    c = claimer(["codex"]);
    v = vendors();
    ({ run } = await runAi(env(), privateCall(HARD), { fetchImpl: v.fetchImpl }));
    await c.stop();
    expect(c.handled, "switch off: her Codex takes no part").toEqual([]);
    expect(run.output_text ?? "").not.toContain("SEAT ANSWER (codex)");
    // The rest of the LP world is with her switch ON: Codex is the LP row's backup after Claude.
    await backupSwitch(true);
    await reset();
    await awake("codex");
    c = claimer(["codex"]);
    v = vendors();
    ({ run } = await runAi(env(), privateCall(HARD), { fetchImpl: v.fetchImpl }));
    await c.stop();
    expect(run.status, run.failure_reason ?? "").toBe("COMPLETED");
    expect(run.output_text, "Claude away: Codex is the LP row's backup").toContain("SEAT ANSWER (codex)");
    expect(c.handled.map((r) => r.seat)).toEqual(["codex"]);
    expect(v.models, "no free lane and no paid lane saw it while a seat could").toEqual([]);
    // Claude Code awake but out of usage, Codex awake: Codex in the same run, never a free lane.
    await reset();
    await awake("claude_code");
    await awake("codex");
    c = claimer(["claude_code", "codex"], { outOfUsage: ["claude_code"] });
    v = vendors();
    ({ run } = await runAi(env(), privateCall(HARD), { fetchImpl: v.fetchImpl }));
    await c.stop();
    expect(run.status).toBe("COMPLETED");
    expect(c.handled.map((r) => r.seat), "Claude Code first, then Codex").toEqual(["claude_code", "codex"]);
    expect(v.models).toEqual([]);

    // PRIVATE, NOT HARD (short, checkable): Claude Code first; Codex is its backup when Claude is unavailable.
    await reset();
    await awake("claude_code");
    await awake("codex");
    c = claimer(["claude_code", "codex"]);
    v = vendors();
    ({ run } = await runAi(env(), privateCall(SHORT), { fetchImpl: v.fetchImpl }));
    await c.stop();
    expect(run.output_text).toContain("SEAT ANSWER (claude_code)");
    expect(c.handled.map((r) => r.seat)).toEqual(["claude_code"]);
    expect(v.models).toEqual([]);
    for (const claudeIs of ["away", "out of usage"] as const) {
      await reset();
      if (claudeIs === "out of usage") await awake("claude_code");
      await awake("codex");
      c = claimer(["claude_code", "codex"], { outOfUsage: ["claude_code"] });
      v = vendors();
      ({ run } = await runAi(env(), privateCall(SHORT), { fetchImpl: v.fetchImpl }));
      await c.stop();
      expect(run.status, `${claudeIs}: ${run.failure_reason ?? ""}`).toBe("COMPLETED");
      expect(run.output_text, `Claude ${claudeIs}: Codex carried the private short job`).toContain("SEAT ANSWER (codex)");
      expect(c.handled.map((r) => r.seat)).toEqual(claudeIs === "away" ? ["codex"] : ["claude_code", "codex"]);
      expect(v.models, "private work never reaches a free lane, whatever fails").toEqual([]);
    }
    // Both seats gone, free lanes spent: the masked step cannot finish it, so it WAITS for a seat by name and no
    // paid lane is asked. (What a free lane receives on the masked step is proven in tests/lpFenceModelPlan.test.ts.)
    await reset();
    v = vendors({ free429: true });
    ({ run } = await runAi(env(), privateCall(SHORT), { fetchImpl: v.fetchImpl }));
    expect(run.status).toBe("PREFLIGHT_BLOCKED");
    expect(run.failure_reason ?? "").toMatch(/^seat_wait_important_work:this is real LP data \(the LP row: Claude Code seat, then Codex, then free lanes on masked text only\)/);
    expect(v.models.every((m) => m.endsWith(":free") || m === "gemini-free"), `no paid lane: ${v.models.join(", ")}`).toBe(true);
    // Both seats fail the job outright, free lanes spent: the run ends and no paid lane saw it.
    await reset();
    await awake("claude_code");
    await awake("codex");
    c = claimer(["claude_code", "codex"], { outOfUsage: ["claude_code", "codex"] });
    v = vendors({ free429: true });
    ({ run } = await runAi(env(), privateCall(SHORT), { fetchImpl: v.fetchImpl }));
    await c.stop();
    expect(run.status).not.toBe("COMPLETED");
    expect(v.models.every((m) => m.endsWith(":free") || m === "gemini-free"), `no paid lane: ${v.models.join(", ")}`).toBe(true);
  }, 300_000);

  it("a routine job whose first free model fails is completed by a second free model without touching Codex, and the next run of that kind starts on the model that worked", async () => {
    const kind = call({ purpose: "Weekly tidy list", routing: { category: "INTELLIGENCE" as const, taskClass: "blog-help" } });
    await awake("claude_code");
    await awake("codex");
    let c = claimer(["claude_code", "codex"]);
    // The first free model (Gemini free, the table's first) fails the job; it is not a quota wait.
    let v = vendors({ failModels: /^gemini-free$/ });
    let { run } = await runAi(env(), kind, { fetchImpl: v.fetchImpl });
    await c.stop();
    expect(run.status, run.failure_reason ?? "").toBe("COMPLETED");
    expect(run.output_text).toContain("FREE LANE ANSWER");
    expect(v.models[0]).toBe("gemini-free");
    const worked = v.models[v.models.length - 1]!;
    expect(worked.endsWith(":free"), `a second FREE model completed it: ${v.models.join(", ")}`).toBe(true);
    expect(c.handled, "Codex and Claude Code were never touched").toEqual([]);

    // Next run of the same kind, every lane healthy and no back-off left: it STARTS on the model that worked.
    await t.db.prepare("DELETE FROM provider_lane_health").run();
    c = claimer(["claude_code", "codex"]);
    v = vendors();
    ({ run } = await runAi(env(), kind, { fetchImpl: v.fetchImpl }));
    await c.stop();
    expect(run.status).toBe("COMPLETED");
    expect(v.models, "the model that worked last time is asked first, and answers").toEqual([worked]);
    expect(c.handled).toEqual([]);
    expect((await attemptsOf(run.id)).explanation).toContain("last completed it, so it is tried first among the free lanes");

    // A different kind of duty has no such history: it starts where the table says.
    await t.db.prepare("DELETE FROM provider_lane_health").run();
    v = vendors();
    await runAi(env(), call({ purpose: "Another routine list", routing: { category: "INTELLIGENCE" as const, taskClass: "blog-help" } }), { fetchImpl: v.fetchImpl });
    expect(v.models[0]).toBe("gemini-free");
  }, 120_000);

  it("two consecutive failures move a job kind up a rung: a lane that failed it twice running is not asked the third time", async () => {
    const kind = call({ purpose: "Weekly sorted digest", routing: { category: "INTELLIGENCE" as const, taskClass: "blog-help" } });
    const freshSeats = async () => {
      await t.db.prepare("DELETE FROM subscription_seat_device").run();
      await t.db.prepare("DELETE FROM subscription_seat_run").run();
      await t.db.prepare("DELETE FROM provider_lane_health").run();
      await awake("claude_code");
      await awake("codex");
    };
    // Twice running, every free model fails this kind of job (an error, not a spent quota), and Claude Code (the READING row's only seat) finishes it.
    for (let i = 0; i < 2; i += 1) {
      await freshSeats();
      const c = claimer(["claude_code", "codex"]);
      const v = vendors({ failModels: /:free$|^gemini-free$/ });
      const { run } = await runAi(env(), kind, { fetchImpl: v.fetchImpl });
      await c.stop();
      expect(run.output_text, `run ${i + 1}`).toContain("SEAT ANSWER (claude_code)");
      expect(v.models.length, "the free lanes were asked first").toBeGreaterThan(0);
    }
    // Third run, the free models healthy again: they are not asked. The kind has moved up to Claude Code by itself.
    await freshSeats();
    const c = claimer(["claude_code", "codex"]);
    const v = vendors();
    const { run } = await runAi(env(), kind, { fetchImpl: v.fetchImpl });
    await c.stop();
    expect(run.output_text).toContain("SEAT ANSWER (claude_code)");
    expect(c.handled.map((r) => r.seat)).toEqual(["claude_code"]);
    expect(v.models, "no free model that failed this kind twice running was asked again").toEqual([]);
    expect((await attemptsOf(run.id)).explanation).toContain("failed this kind of work twice running");

    // A spent quota is a wait, not a failure: two runs of 429s rest nothing, and the free lanes are asked again.
    const quota = call({ purpose: "Weekly quota case", routing: { category: "INTELLIGENCE" as const, taskClass: "blog-help" } });
    for (let i = 0; i < 2; i += 1) {
      await freshSeats();
      const cq = claimer(["claude_code", "codex"]);
      await runAi(env(), quota, { fetchImpl: vendors({ free429: true }).fetchImpl });
      await cq.stop();
    }
    await freshSeats();
    const vq = vendors();
    const { run: after } = await runAi(env(), quota, { fetchImpl: vq.fetchImpl });
    expect(after.output_text).toContain("FREE LANE ANSWER");
    expect(vq.models[0]).toBe("gemini-free");
  }, 240_000);

  it("a pinned class (University) runs on the best $0 lane instead of stopping, and says it is weaker than the pin", async () => {
    const v = vendors();
    const { run } = await runAi(env(), SEAT_FIRST_PUBLIC, { fetchImpl: v.fetchImpl });
    expect(run.status).toBe("COMPLETED");
    expect(run.output_text).toContain("FREE LANE ANSWER");
    expect(v.models.every((m) => m.endsWith(":free") || m === "gemini-free")).toBe(true);
    const { explanation } = await attemptsOf(run.id);
    expect(explanation).toContain("Free only");
    expect(explanation).toContain("weaker lane than the pin");
  }, 60_000);

  it("a pinned class (BULK_WRITING) is never parked on Codex: with only Codex awake the free lane writes it; with the free lanes spent and Claude awake, Claude Code does", async () => {
    await awake("codex");
    const c = claimer(["codex"]);
    const v = vendors();
    const { run } = await runAi(env(), SEAT_FIRST_PUBLIC, { fetchImpl: v.fetchImpl });
    await c.stop();
    expect(run.output_text).toContain("FREE LANE ANSWER");
    expect(c.handled, "Codex took no part").toEqual([]);

    await t.db.prepare("DELETE FROM provider_lane_health").run();
    await awake("claude_code");
    const c2 = claimer(["claude_code", "codex"]);
    const v2 = vendors({ free429: true });
    const { run: second } = await runAi(env(), SEAT_FIRST_PUBLIC, { fetchImpl: v2.fetchImpl });
    await c2.stop();
    expect(second.output_text).toContain("SEAT ANSWER (claude_code)");
    expect(c2.handled.map((r) => r.seat)).toEqual(["claude_code"]);
  }, 90_000);

  it("a pinned call that may degrade runs on a free lane that passes its verifier, instead of stopping, and the explanation says so", async () => {
    const v = vendors({ freeText: "A free-lane brief that is long enough to pass the verifier." });
    const { run } = await runAi(env(), PINNED(), { fetchImpl: v.fetchImpl });
    expect(run.status).toBe("COMPLETED");
    expect(v.models.every((m) => m.endsWith(":free") || m === "gemini-free")).toBe(true);
    const { explanation } = await attemptsOf(run.id);
    expect(explanation).toContain("allowed to run on the best free lane");
    expect(briefServing((run as unknown as { model?: string }).model).degraded).toBe(true);
  }, 60_000);

  it("the NEGATIVE PROOF: a pinned call that did NOT say degradeAllowed still stops, exactly as before", async () => {
    const v = vendors();
    const { run } = await runAi(env(), PINNED({ degradeAllowed: false }), { fetchImpl: v.fetchImpl });
    expect(run.status).not.toBe("COMPLETED");
    expect(run.failure_reason ?? "").toContain("required_model_unavailable");
    expect(v.models).toEqual([]);
  }, 60_000);
});

// ═════════════════════════════════════════════════════════════════════════════════════════════
describe("THE DAILY BRIEF: her Claude seat, Codex as its backup, else a named stop; never a paid API (owner, 13 Nov 2026)", () => {
  /** The brief's own route (`BRIEF_ROUTE`, the object its write call spreads), with its verifier. */
  const BRIEF = call({
    purpose: "daily intelligence report 2026-11-13 for Pat Example",
    verify: (text: string) => (text.length >= 20 ? null : "too short to be a brief"),
    budgetContext: { ...BRIEF_ROUTE, expectedOutputTokens: BRIEF_EXPECTED_OUTPUT_TOKENS },
    routing: { category: "INTELLIGENCE" as const, taskClass: "daily-intelligence" },
  });

  for (const lever of ["FREE_ONLY", "MODERATE", "OPEN"] as const) {
    it(`at ${lever}, with both seats away: no vendor is called, paid or free, and the stop names what it needs`, async () => {
      await setLever(lever);
      const v = vendors({ freeText: "A free-lane brief that is long enough to pass the verifier.", paidText: "A paid brief that is long enough to pass the verifier." });
      const { run } = await runAi(env(), BRIEF, { fetchImpl: v.fetchImpl });
      expect(run.status).not.toBe("COMPLETED");
      expect(run.failure_reason ?? "").toMatch(/^seat_wait_important_work:this is HIGH_STAKES work \(Claude Code seat\) and no seat it may use is free right now\. Purpose: daily intelligence report/);
      expect(v.models, "nothing that costs money, and no free lane, was asked").toEqual([]);
      expect(Number((run as unknown as { cost_usd?: number }).cost_usd ?? 0)).toBe(0);
    }, 60_000);
  }

  it("at OPEN with the seats awake: Claude Code writes it; out of usage, Codex does, in the same run; still no vendor", async () => {
    await setLever("OPEN");
    await awake("claude_code");
    await awake("codex");
    const v = vendors({ paidText: "A paid brief that is long enough to pass the verifier." });
    let c = claimer(["claude_code", "codex"]);
    const first = (await runAi(env(), BRIEF, { fetchImpl: v.fetchImpl })).run;
    await c.stop();
    expect(first.status, first.failure_reason ?? "").toBe("COMPLETED");
    expect(c.handled.map((r) => r.seat)).toEqual(["claude_code"]);
    expect(briefServing((first as unknown as { model?: string }).model)).toMatchObject({ kind: "SEAT", degraded: false });
    c = claimer(["claude_code", "codex"], { outOfUsage: ["claude_code"], answer: "A brief written on a seat, long enough to pass the verifier." });
    const second = (await runAi(env(), BRIEF, { fetchImpl: v.fetchImpl })).run;
    await c.stop();
    expect(second.status, "her switch off: Claude Code out of usage and the brief waits, never on her Codex").not.toBe("COMPLETED");
    expect(second.failure_reason ?? "", "the stop carries its reason").toMatch(/\S/);
    expect(c.handled.map((r) => r.seat)).toEqual(["claude_code"]);
    await backupSwitch(true);
    c = claimer(["claude_code", "codex"], { answer: "A brief written on a seat, long enough to pass the verifier." });
    const third = (await runAi(env(), BRIEF, { fetchImpl: v.fetchImpl })).run;
    await c.stop();
    expect(third.status, third.failure_reason ?? "").toBe("COMPLETED");
    expect(c.handled.map((r) => r.seat), "her switch on: Codex is the backup").toEqual(["codex"]);
    expect(briefServing((third as unknown as { model?: string }).model)).toMatchObject({ kind: "SEAT", degraded: false });
    expect(v.models).toEqual([]);
  }, 120_000);
});

// ═════════════════════════════════════════════════════════════════════════════════════════════
describe("briefServing — who wrote it, in words", () => {
  it("marks only a model nobody has decided is good enough at the brief's job", () => {
    expect(briefServing("anthropic/claude-sonnet-5")).toMatchObject({ kind: "USUAL", degraded: false, note: null });
    expect(briefServing("claude-sonnet-5")).toMatchObject({ kind: "USUAL", degraded: false });
    expect(briefServing("claude-code-local")).toMatchObject({ kind: "SEAT", degraded: false, note: null });
    expect(briefServing("codex-local")).toMatchObject({ kind: "SEAT", degraded: false });
    expect(briefServing("nvidia/nemotron-3-ultra-550b-a55b:free")).toMatchObject({ kind: "DEGRADED", degraded: true });
    expect(briefServing("@cf/ibm-granite/granite-4.0-h-micro").degraded).toBe(true);
  });

  it("says nothing rather than guessing when the model is not recorded", () => {
    for (const m of [null, undefined, "", "  "]) expect(briefServing(m)).toMatchObject({ kind: "UNKNOWN", degraded: false, label: null, note: null });
  });
});
