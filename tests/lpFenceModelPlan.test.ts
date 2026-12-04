import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import type { Actor } from "../src/worker/services/authorize";
import { runAi, type RunAiInput } from "../src/worker/ai/runAi";
import { FUND_SIDE_MACHINE_KEYS } from "../src/shared/ai/contentClass";
import { MACHINE_REGISTRY } from "../src/shared/registry/machines";
import { lpMarkerIn } from "../src/shared/ai/lpFence.mjs";

/**
 * THE LP ROW'S MASKED STEP, AND EVERY WAY IT FAILS CLOSED (model plan draft 3, owner 4 Dec 2026: "ok yes go with draft 3").
 *
 * Real LP data runs Claude Code → Codex → (Gemini 4 Neon on the Mac) → free lanes on MASKED text only → the capped Claude
 * API. These cases prove the masked step, the fence's own data, and the five ways it must refuse to run:
 *   1. the committed-LP list cannot be read        → no free lane is asked
 *   2. masking throws, or leaves LP data behind    → no free lane is asked, the text never goes out raw
 *   3. the call carries a picture or a document    → no free lane is asked (a file cannot be masked)
 *   4. the run is labelled CONFIDENTIAL            → no free lane is asked
 *   5. the work sits on a fund-side machine        → no free lane is asked (fund-side text is LP data, never public)
 * and that with every lane down the run ends in a SEAT WAIT the sweep retries, never COMPLETED, never dropped.
 *
 * Every LP, person and firm named here is made up.
 */

const fence = vi.hoisted(() => ({ committedUnreadable: false, maskThrows: false, maskMisses: false }));

vi.mock("../src/worker/ai/committedLps", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/worker/ai/committedLps")>();
  return {
    ...real,
    committedLps: async (...args: Parameters<typeof real.committedLps>) =>
      fence.committedUnreadable ? { names: [], readable: false } : real.committedLps(...args),
  };
});

vi.mock("../src/worker/ai/scrub", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/worker/ai/scrub")>();
  return {
    ...real,
    maskPrivateInputs: (...args: Parameters<typeof real.maskPrivateInputs>) => {
      if (fence.maskThrows) throw new Error("masking blew up");
      const out = real.maskPrivateInputs(...args);
      // A mask that misses: it reports success but hands back the text unchanged.
      return fence.maskMisses ? { ...out, inputs: [...args[0]] } : out;
    },
  };
});

let t: TestDb;
const ACTOR: Actor = { type: "HUMAN", firmUserId: "fu_pat_example", roles: ["MANAGING_PARTNER"], firmScopes: ["west-peek"] };
const env = (): Env => makeTestEnv(t.db, { OPENROUTER_API_KEY: "or", GEMINI_API_KEY: "g" });

/** A made-up committed LP, a deal term and an amount: the three things the masked step must never let out. */
const LP_NAME = "Quillfeather Harbor Trust";
const LP_TEXT = `Draft a thank-you note to ${LP_NAME}; their commitment amount is $2.5M.`;
const FUND_SIDE_MACHINE = MACHINE_REGISTRY.find((m) => FUND_SIDE_MACHINE_KEYS.has(m.key))!.id;

const LP_CALL = (extra: Partial<RunAiInput> = {}): RunAiInput => ({
  purpose: "thank-you note to an LP",
  actor: ACTOR,
  inputs: [LP_TEXT],
  sensitivity: "INTERNAL",
  budgetContext: { judgement: true, expectedOutputTokens: 200 },
  routing: { category: "OPERATIONS" },
  ...extra,
});

interface Seen {
  /** host + raw body of every request any vendor received: what left the building. */
  bodies: string[];
}

/** Every vendor host. `down`: each answers 503, so every free lane fails. The answer echoes the first stand-in it was sent. */
function vendors(down = false): { fetchImpl: typeof fetch; seen: Seen } {
  const seen: Seen = { bodies: [] };
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const host = new URL(url).host;
    const raw = String(init?.body ?? "");
    seen.bodies.push(`${host} ${raw}`);
    if (down) return new Response(JSON.stringify({ error: { message: "service unavailable" } }), { status: 503 });
    const standIn = raw.match(/\[Investor [A-Z]+\]/)?.[0] ?? "nobody";
    const text = `Dear ${standIn}, thank you.`;
    const ok = (o: unknown) => new Response(JSON.stringify(o), { status: 200, headers: { "content-type": "application/json" } });
    if (host === "generativelanguage.googleapis.com") {
      return ok({ candidates: [{ content: { parts: [{ text }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 10 } });
    }
    let model = "";
    try {
      model = String((JSON.parse(raw) as { model?: string }).model ?? "");
    } catch {
      /* not JSON */
    }
    return ok({ model, choices: [{ message: { content: text }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 10 } });
  }) as unknown as typeof fetch;
  return { fetchImpl, seen };
}

/** The LP data that must never appear in anything a vendor received. */
function expectNothingRaw(seen: Seen): void {
  const sent = seen.bodies.join("\n");
  expect(sent, "the committed LP's name never left").not.toMatch(/Quillfeather/i);
  expect(sent, "no deal term left").not.toMatch(/commitment amount/i);
  expect(sent, "no amount left").not.toMatch(/2\.5\s?M/i);
  for (const body of seen.bodies) expect(lpMarkerIn([body]), body.slice(0, 120)).toBeNull();
}

/** The run stopped and waits for a seat by name: the sweep retries it, nothing is dropped, nothing completed raw. */
function expectSeatWait(run: { status: string; failure_reason: string | null; model: string | null }): void {
  expect(run.status).toBe("PREFLIGHT_BLOCKED");
  expect(run.failure_reason ?? "").toMatch(/^seat_wait_important_work:this is real LP data/);
  expect(run.model).toBeNull();
}

/** The lane-failure lines runAi logged (model plan draft 3: every failed lane is logged with its lane, reason and next lane). */
let logSpy: ReturnType<typeof vi.spyOn>;
function maskedStepSkippedBecause(): string[] {
  return logSpy.mock.calls
    .map((c) => {
      try {
        return JSON.parse(String(c[0])) as { event?: string; lane?: string; reason?: string };
      } catch {
        return {};
      }
    })
    .filter((e) => e.event === "model_lane_failed" && e.lane === "free lanes (masked)")
    .map((e) => String(e.reason));
}

/** The masked step was refused for this reason, by name, and the next lane named is the capped Claude API hook. */
function expectSkipped(reason: RegExp): void {
  const why = maskedStepSkippedBecause();
  expect(why.some((r) => reason.test(r)), `the masked step said why it did not run: ${JSON.stringify(why)}`).toBe(true);
}

async function setLever(lever: "FREE_ONLY" | "MODERATE"): Promise<void> {
  await t.db
    .prepare(
      `INSERT INTO budget_policy (id, firm_scope, cost_mode, privacy_mode, daily_cap_usd, per_run_cap_usd, honours_pins, prefers_frontier, spend_lever, defer_non_critical, set_by)
       VALUES (?1, 'west-peek', 'NORMAL', 'FRONTIER', 500, 500, 1, 0, ?2, 0, 'fu_pat_example')`,
    )
    .bind(`bp_lpf_${crypto.randomUUID()}`, lever)
    .run();
}

beforeAll(async () => {
  t = await createTestDb();
  await t.db.prepare("INSERT OR IGNORE INTO lp_record (id, legal_name, lp_type, status, created_by) VALUES ('lp_quill', ?1, 'FAMILY_OFFICE', 'COMMITTED', 'fu_pat_example')").bind(LP_NAME).run();
});
afterAll(async () => {
  await disposeTestDb(t);
});
afterEach(() => {
  logSpy.mockRestore();
});
beforeEach(async () => {
  logSpy = vi.spyOn(console, "log");
  fence.committedUnreadable = false;
  fence.maskThrows = false;
  fence.maskMisses = false;
  // No seat is awake: the LP row's seats cannot take it, so the masked step is the only way on.
  await t.db.prepare("DELETE FROM subscription_seat_device").run();
  await t.db.prepare("DELETE FROM subscription_seat_run").run();
  // Lane rests from earlier cases would hide a free lane (a case passing alone while red in the file): clear them.
  await t.db.prepare("DELETE FROM provider_lane_health").run();
  await t.db.prepare("DELETE FROM ai_run_routing").run();
  await setLever("FREE_ONLY");
});

describe("the LP row's masked step (model plan draft 3)", () => {
  it("a free lane sees only stand-ins: no LP name, no deal term, no amount; the answer comes back with the name restored", async () => {
    const v = vendors();
    const { run } = await runAi(env(), LP_CALL(), { fetchImpl: v.fetchImpl });
    expect(v.seen.bodies.length, "the masked free step was really asked").toBeGreaterThan(0);
    expectNothingRaw(v.seen);
    expect(v.seen.bodies.join("\n"), "the stand-in went out in the name's place").toMatch(/\[Investor A\]/);
    expect(run.status, run.failure_reason ?? "").toBe("COMPLETED");
    expect(run.output_text ?? "", "the name is put back in the answer").toContain(LP_NAME);
    expect(run.model ?? "", "a free model served the masked text").toMatch(/:free$|gemini/);
  }, 60_000);

  it("every lane down: the masked step is tried on stand-ins only, fails, and the run ends in a seat wait the sweep retries", async () => {
    const v = vendors(true);
    const { run } = await runAi(env(), LP_CALL(), { fetchImpl: v.fetchImpl });
    expect(v.seen.bodies.length, "the free lanes were tried before the wait").toBeGreaterThan(0);
    expectNothingRaw(v.seen);
    expect(maskedStepSkippedBecause().length, "the masked step ran and its failure was logged with the next lane").toBeGreaterThan(0);
    expectSeatWait(run);
  }, 60_000);
});

describe("the masked step fails closed: no free lane is asked at all", () => {
  it("1. the committed-LP list cannot be read", async () => {
    fence.committedUnreadable = true;
    const v = vendors();
    // Plain text with no marker: only the unreadable list makes it LP data, and only that list could mask it.
    const { run } = await runAi(env(), LP_CALL({ inputs: ["Draft a thank-you note for the call."] }), { fetchImpl: v.fetchImpl });
    expect(v.seen.bodies, "no vendor of any kind was asked").toEqual([]);
    expectSkipped(/committed-LP records are unreadable/);
    expectSeatWait(run);
  }, 60_000);

  it("2. masking throws: the text never goes out raw", async () => {
    fence.maskThrows = true;
    const v = vendors();
    const { run } = await runAi(env(), LP_CALL(), { fetchImpl: v.fetchImpl });
    expect(v.seen.bodies, "no vendor of any kind was asked").toEqual([]);
    expectSkipped(/^masking could not run$/);
    expectSeatWait(run);
  }, 60_000);

  it("2b. a mask that misses (says it ran, left the name in): the masked text is fenced again and nothing goes out", async () => {
    fence.maskMisses = true;
    const v = vendors();
    const { run } = await runAi(env(), LP_CALL(), { fetchImpl: v.fetchImpl });
    expect(v.seen.bodies, "no vendor of any kind was asked").toEqual([]);
    expectSkipped(/^masking left LP data/);
    expectSeatWait(run);
  }, 60_000);

  it("3. a picture or a document cannot be masked", async () => {
    const doc = { mediaType: "application/pdf", dataBase64: "JVBERi0xLjQK", label: "side-letter.pdf" };
    const img = { mediaType: "image/png", dataBase64: "iVBORw0KGgo=", label: "wire.png" };
    for (const extra of [{ documents: [doc] }, { images: [img] }] as Partial<RunAiInput>[]) {
      const v = vendors();
      const { run } = await runAi(env(), LP_CALL(extra), { fetchImpl: v.fetchImpl });
      expect(v.seen.bodies, `no vendor was asked (${Object.keys(extra)[0]})`).toEqual([]);
      expectSkipped(/picture or document cannot be masked/);
      logSpy.mockClear();
      expect(run.status).not.toBe("COMPLETED");
      expect(run.model).toBeNull();
    }
  }, 60_000);

  it("4. a CONFIDENTIAL label never leaves for a free lane, even with no LP name in the text", async () => {
    const v = vendors();
    const { run } = await runAi(env(), LP_CALL({ sensitivity: "CONFIDENTIAL", inputs: ["Draft a thank-you note for the call."] }), { fetchImpl: v.fetchImpl });
    expect(v.seen.bodies, "no vendor of any kind was asked").toEqual([]);
    expectSkipped(/CONFIDENTIAL label never leaves for a free lane/);
    expect(run.status).not.toBe("COMPLETED");
    expect(run.model).toBeNull();
  }, 60_000);

  it("5. a fund-side machine's text is LP data, never public, and never masked for a free lane", async () => {
    const v = vendors();
    const { run } = await runAi(env(), LP_CALL({ inputs: ["Summarise the committee's view for the record."], routing: { category: "OPERATIONS", machineId: FUND_SIDE_MACHINE } }), { fetchImpl: v.fetchImpl });
    expect(v.seen.bodies, "no vendor of any kind was asked").toEqual([]);
    expectSkipped(/fund-side machine work is LP data/);
    expectSeatWait(run);
  }, 60_000);

  it("6. a caller that forges the masked-pass flag on LP text is refused before any lane is asked", async () => {
    const v = vendors();
    const forged = LP_CALL();
    const { run } = await runAi(env(), { ...forged, budgetContext: { ...forged.budgetContext, lpMaskedPass: true } }, { fetchImpl: v.fetchImpl });
    expect(v.seen.bodies, "no vendor of any kind was asked").toEqual([]);
    expect(run.status).toBe("EGRESS_BLOCKED");
    expect(run.failure_reason ?? "").toMatch(/^lp_masked_pass_refused:/);
  }, 60_000);

  it("NEGATIVE PROOF: the same plain text with a readable list and no fund-side machine is not LP data and runs free, unmasked", async () => {
    const v = vendors();
    const { run } = await runAi(env(), LP_CALL({ inputs: ["Draft a thank-you note for the call."] }), { fetchImpl: v.fetchImpl });
    expect(run.status, run.failure_reason ?? "").toBe("COMPLETED");
    expect(v.seen.bodies.join("\n")).toContain("Draft a thank-you note for the call.");
  }, 60_000);
});
