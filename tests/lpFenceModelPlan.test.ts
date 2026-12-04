import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import type { Actor } from "../src/worker/services/authorize";
import { maskedPassAdmits, runAi, type RunAiInput } from "../src/worker/ai/runAi";
import { FUND_SIDE_MACHINE_KEYS } from "../src/shared/ai/contentClass";
import { MACHINE_REGISTRY } from "../src/shared/registry/machines";
import { COMMON_SHORT_NAMES, fundFigureIn, lpFence, lpMarkerIn } from "../src/shared/ai/lpFence.mjs";
import { contactSurnames, lpAliases, nameInitials } from "../src/worker/ai/committedLps";
import { freeLaneNameMask, wireDoorRefusal } from "../src/worker/ai/runAi";
import { NOT_PROMPT_TEXT_FIELDS, PROMPT_TEXT_FIELDS, promptTexts } from "../src/worker/ai/promptTexts";
import { maskPrivateInputs } from "../src/worker/ai/scrub";
import type { ProviderRequest } from "../src/worker/ai/providers/types";
import { readFileSync } from "node:fs";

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

const fence = vi.hoisted(() => ({ committedUnreadable: false, maskThrows: false, maskMisses: false, maskKeepsFigures: false, classifierBlind: false }));

// A classifier that misses a field (the bug class of the third review, F1): it calls everything public. The wire door
// must still refuse, on the exact request, before any vendor is asked.
vi.mock("../src/shared/ai/contentClass", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/shared/ai/contentClass")>();
  return {
    ...real,
    classifyContent: (...args: Parameters<typeof real.classifyContent>) =>
      fence.classifierBlind ? { publicModelApproved: true, reason: "a classifier that read no prompt field" } : real.classifyContent(...args),
  };
});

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
      if (fence.maskKeepsFigures) return { ...out, inputs: out.inputs.map((t) => t.replace(/\[amount \d+\]/g, (tag) => out.restore(tag))) };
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
  fence.maskKeepsFigures = false;
  fence.classifierBlind = false;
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

  it("2c. a mask that masks every name but leaves a figure behind: nothing goes out", async () => {
    fence.maskKeepsFigures = true;
    const v = vendors();
    const { run } = await runAi(env(), LP_CALL(), { fetchImpl: v.fetchImpl });
    expect(v.seen.bodies, "no vendor of any kind was asked").toEqual([]);
    expectSkipped(/^masking left a figure$/);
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

/*
 * THE REVIEWER'S FAILS ON 100bfb6 (PR #657, private-data review), each as a case that was red there.
 * F1: committed-LP text the fence did not spot (a short name, a contact, an email domain; a meeting or an email tied to a
 *     committed LP record) reached a free lane raw.
 * F2: text a caller declared confidential was "masked" with only $-amounts replaced, and its bare figures and company
 *     names reached a free lane; the masked pass also admitted a PAID lane whose terms permit training.
 * Every name, domain and figure here is made up.
 */
const CONTACT = "Dana Reyes";
const LP_DOMAIN = "qhtfamily.com";
const PORTFOLIO = "Acme Robotics";

/** Nothing that identifies the LP, its people, its money or the portfolio reached any vendor. */
function expectNoLpIdentity(seen: Seen): void {
  const sent = seen.bodies.join("\n");
  expect(sent, "the LP's short name never left").not.toMatch(/Quillfeather/i);
  expect(sent, "the contact's name never left").not.toMatch(/\bDana\b|\bReyes\b/i);
  expect(sent, "the LP's email domain never left").not.toMatch(/qhtfamily/i);
  expect(sent, "no bare figure left").not.toMatch(/\b2M\b|4,200,000|10,000,000|4\.6M|1\.2M|30%/);
  expect(sent, "no portfolio company left").not.toMatch(/Acme/i);
}

describe("F1: committed-LP text is spotted by its short name, a contact, an email domain, or the record it is tied to", () => {
  beforeAll(async () => {
    await t.db.prepare("INSERT OR IGNORE INTO lp_contact_link (id, lp_record_id, contact_label, contact_role) VALUES ('lcl_quill', 'lp_quill', ?1, 'CIO')").bind(CONTACT).run();
    await t.db.prepare("INSERT OR IGNORE INTO person (id, full_name, email, organization) VALUES ('per_quill', ?1, ?2, ?3)").bind(CONTACT, `dana@${LP_DOMAIN}`, LP_NAME).run();
  });

  it("the reviewer's repro: a short name, a contact and a bare amount never reach a vendor raw", async () => {
    const v = vendors();
    const { run } = await runAi(env(), LP_CALL({ inputs: ["Close-out from our call with Quillfeather: Dana Reyes confirmed they are in for 2M at first close, wiring next week."] }), { fetchImpl: v.fetchImpl });
    expectNoLpIdentity(v.seen);
    expect(v.seen.bodies.length, "the masked free step was really asked").toBeGreaterThan(0);
    expect(v.seen.bodies.join("\n"), "stand-ins went out in their place").toMatch(/\[Investor [A-Z]+\][\s\S]*\[amount 1\]/);
    expect(run.status, run.failure_reason ?? "").toBe("COMPLETED");
  }, 60_000);

  it("a contact's first name alone, in LP text, is masked too", async () => {
    const v = vendors();
    await runAi(env(), LP_CALL({ inputs: ["Quillfeather update: Dana asked for the quarterly letter before Friday."] }), { fetchImpl: v.fetchImpl });
    expect(v.seen.bodies.length, "the masked free step was really asked").toBeGreaterThan(0);
    expect(v.seen.bodies.join("\n"), "the first name never left").not.toMatch(/\bDana\b/i);
  }, 60_000);

  it("a committed LP person's shared webmail address alone makes it LP data, and the address is masked", async () => {
    await t.db.prepare("INSERT OR IGNORE INTO person (id, full_name, email, organization) VALUES ('per_quill_gm', 'Sam Okafor', 'sam.okafor.cio@gmail.com', ?1)").bind(LP_NAME).run();
    const v = vendors();
    await runAi(env(), LP_CALL({ inputs: ["Forwarded: a message from sam.okafor.cio@gmail.com asking for the quarterly letter."] }), { fetchImpl: v.fetchImpl });
    expect(v.seen.bodies.length, "the masked free step was really asked").toBeGreaterThan(0);
    expect(v.seen.bodies.join("\n"), "the address never left").not.toMatch(/sam\.okafor/i);
  }, 60_000);

  it("an inline confidential mark is declared work: never masked, no vendor sees it, the run waits for a seat", async () => {
    const v = vendors();
    const { run } = await runAi(env(), LP_CALL({ inputs: ["<!-- confidential -->\nNotes on the Room budget for next month."] }), { fetchImpl: v.fetchImpl });
    expect(v.seen.bodies, "no vendor was asked").toEqual([]);
    expectSeatWait(run);
    expectSkipped(/declared private is never masked/);
  }, 60_000);

  it("an email domain of the LP's people alone makes it LP data, and the domain is masked", async () => {
    const v = vendors();
    await runAi(env(), LP_CALL({ inputs: [`A note came in from ops@${LP_DOMAIN} asking for the quarterly letter before Friday.`] }), { fetchImpl: v.fetchImpl });
    expect(v.seen.bodies.length, "the masked free step was really asked").toBeGreaterThan(0);
    expectNoLpIdentity(v.seen);
  }, 60_000);

  it("a meeting tied to a committed LP: the close-out never reaches a free lane, even when its notes name nobody", async () => {
    const { runCloseout } = await import("../src/worker/services/meetingDelegation");
    await t.db.prepare(
      `INSERT OR IGNORE INTO meeting (id, title, meeting_type, status, privacy_label, firm_scope, created_by, lp_record_id)
       VALUES ('mtg_quill', 'Check-in', 'LP', 'SCHEDULED', 'INTERNAL', 'west-peek', 'fu_pat_example', 'lp_quill')`,
    ).run();
    await t.db.prepare(
      `INSERT OR IGNORE INTO meeting_note (id, meeting_id, note_type, body, author_type, author_id, firm_scope)
       VALUES ('mn_quill', 'mtg_quill', 'MANUAL', 'They are in for 2M at first close; wiring next week.', 'HUMAN', 'fu_pat_example', 'west-peek')`,
    ).run();
    const v = vendors();
    vi.stubGlobal("fetch", v.fetchImpl);
    try {
      await runCloseout(env(), ACTOR, "mtg_quill");
    } finally {
      vi.unstubAllGlobals();
    }
    expect(v.seen.bodies, "no vendor of any kind was asked: a committed LP's meeting is confidential and never masked").toEqual([]);
  }, 60_000);

  it("Live Help in a meeting tied to a committed LP never reaches a free lane", async () => {
    const { askLiveHelp, seatEmployee } = await import("../src/worker/services/liveHelp");
    const emp = await t.db.prepare("SELECT id FROM ai_employee ORDER BY id LIMIT 1").first<{ id: string }>();
    await t.db.prepare("UPDATE ai_employee SET status = 'ACTIVE' WHERE id = ?1").bind(emp!.id).run();
    await seatEmployee(env(), ACTOR, "mtg_quill", emp!.id).catch(() => undefined);
    const v = vendors();
    vi.stubGlobal("fetch", v.fetchImpl);
    try {
      await askLiveHelp(env(), ACTOR, "mtg_quill", "Are they still in for 2M?");
    } finally {
      vi.unstubAllGlobals();
    }
    expect(v.seen.bodies, "no vendor of any kind was asked").toEqual([]);
  }, 60_000);

  it("an inbound email from a committed LP's own address goes to the reader as confidential: no free lane sees it", async () => {
    const { readInbound } = await import("../src/worker/services/inboundRead");
    const v = vendors();
    vi.stubGlobal("fetch", v.fetchImpl);
    try {
      await readInbound(env(), { context: "", from: `Ops <ops@${LP_DOMAIN}>`, subject: "Quarter", words: "Please send the letter; we stay in for 2M.", firmScope: "west-peek", employeeId: null });
    } finally {
      vi.unstubAllGlobals();
    }
    expect(v.seen.bodies, "no vendor of any kind was asked").toEqual([]);
  }, 60_000);
});

describe("F1: the partner-mail readers honour a committed-LP declaration", () => {
  it("the asks-at-done read and the masked Gemini reader send nothing anywhere when the text is declared confidential", async () => {
    const { confidentialSeatRead, maskedFreeRead } = await import("../src/worker/services/partnerUnderstood");
    const v = vendors();
    vi.stubGlobal("fetch", v.fetchImpl);
    try {
      const input = { prompt: "Plain words that name nobody: they stay in for 2M.", firmScope: "west-peek", employeeId: null, purpose: "test read", confidential: true };
      const seat = await confidentialSeatRead(env(), input);
      const gemini = await maskedFreeRead(env(), input, "google_free");
      expect(seat.ok).toBe(false);
      expect(gemini.ok).toBe(false);
      // Refused at its own door, before any masking or any lane: not only by the router behind it.
      expect(gemini.detail).toMatch(/^declared confidential/);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(v.seen.bodies, "no vendor of any kind was asked").toEqual([]);
  }, 60_000);
});

describe("F2: declared-private text is never masked out, and the LP row's masked step masks every figure and company", () => {
  beforeAll(async () => {
    await t.db.prepare("INSERT OR IGNORE INTO canonical_company (id, canonical_name, created_by) VALUES ('co_acme', ?1, 'fu_pat_example')").bind(PORTFOLIO).run();
    await t.db.prepare("INSERT OR IGNORE INTO portfolio_update (id, company_id, received_at, source, created_by) VALUES ('pu_acme', 'co_acme', '2026-11-30', 'EMAIL', 'fu_pat_example')").run();
  });

  it("the reviewer's repro: a confidential call with no machine id (fund-side services) reaches no vendor", async () => {
    const v = vendors();
    const { run } = await runAi(
      env(),
      LP_CALL({ budgetContext: { judgement: true, confidential: true }, inputs: ["Fund I quarter: called 4,200,000 of 10,000,000 committed; NAV 4.6M. Acme Robotics revenue 1.2M, up 30%."] }),
      { fetchImpl: v.fetchImpl },
    );
    expect(v.seen.bodies, "no vendor of any kind was asked").toEqual([]);
    expectSkipped(/declared private/);
    expect(run.status).not.toBe("COMPLETED");
  }, 60_000);

  it("LP text the fence found: every bare figure, percentage and portfolio company is masked before a free lane", async () => {
    const v = vendors();
    const { run } = await runAi(
      env(),
      LP_CALL({ inputs: [`${LP_NAME} asked for the quarter: called 4,200,000 of 10,000,000; NAV 4.6M. Acme Robotics revenue 1.2M, up 30%.`] }),
      { fetchImpl: v.fetchImpl },
    );
    expect(v.seen.bodies.length, "the masked free step was really asked").toBeGreaterThan(0);
    expectNoLpIdentity(v.seen);
    expect(run.status, run.failure_reason ?? "").toBe("COMPLETED");
  }, 60_000);

  it("LP text the fence found: figures written in words, k/m shorthand and bare digits are masked before a free lane", async () => {
    const v = vendors();
    const { run } = await runAi(
      env(),
      LP_CALL({ inputs: [`${LP_NAME} is in for two million, maybe half a million more; fees of fifty thousand, twenty percent carry; also 2.5m, 250k and 1,000,000.`] }),
      { fetchImpl: v.fetchImpl },
    );
    expect(v.seen.bodies.length, "the masked free step was really asked").toBeGreaterThan(0);
    expect(v.seen.bodies.join("\n"), "no figure in words or shorthand left").not.toMatch(/two million|half a million|fifty thousand|twenty percent|2\.5m|250k|1,000,000/i);
    expect(run.status, run.failure_reason ?? "").toBe("COMPLETED");
  }, 60_000);

  it("the masked pass reaches only the plan's free lanes: a paid lane whose terms permit training is never asked", async () => {
    // A paid OpenRouter lane marked training-permitted, the free lanes stood down, and the lever open to paid lanes.
    await setLever("MODERATE");
    await t.db.prepare("UPDATE provider_registry SET training_permitted = 1 WHERE provider_key = 'openrouter'").run();
    await t.db.prepare("UPDATE provider_registry SET kill_switched = 1 WHERE provider_key IN ('google_free','openrouter_free','workers_ai')").run();
    const v = vendors();
    try {
      const { run } = await runAi(env(), LP_CALL(), { fetchImpl: v.fetchImpl });
      // Nothing it may use is up: a named stop, never a crash (on 100bfb6 this threw "Reduce of empty array").
      expect(run.status).not.toBe("COMPLETED");
    } finally {
      await t.db.prepare("UPDATE provider_registry SET training_permitted = 0 WHERE provider_key = 'openrouter'").run();
      await t.db.prepare("UPDATE provider_registry SET kill_switched = 0 WHERE provider_key IN ('google_free','openrouter_free','workers_ai')").run();
    }
    const paid = v.seen.bodies.filter((b) => b.startsWith("openrouter.ai") && !/:free"/.test(b));
    expect(paid, "no paid training-permitting lane received the masked text").toEqual([]);
  }, 60_000);
});

describe("the masked pass's lane rule is the plan's free lanes, by name", () => {
  it("admits gemini_free, workers_ai_main and openrouter_free, and no other provider row, whatever its training terms", async () => {
    await t.db.prepare("UPDATE provider_registry SET training_permitted = 1 WHERE provider_key = 'openrouter'").run();
    try {
      const rows = ((await t.db.prepare("SELECT provider_key, training_permitted FROM provider_registry").all<{ provider_key: string; training_permitted: number }>()).results ?? []);
      expect(rows.filter((r) => r.training_permitted === 1 && !["google_free", "openrouter_free", "workers_ai"].includes(r.provider_key)).length, "a paid or search lane that permits training exists to be refused").toBeGreaterThan(0);
      const admitted = rows.filter((r) => maskedPassAdmits(r)).map((r) => r.provider_key).sort();
      expect(admitted).toEqual(["google_free", "openrouter_free", "workers_ai"]);
    } finally {
      await t.db.prepare("UPDATE provider_registry SET training_permitted = 0 WHERE provider_key = 'openrouter'").run();
    }
  });
});

describe("outage: the committed-LP records fail closed at the source", () => {
  it("a contacts or portfolio read that throws makes the whole list unreadable (every LP-row call then stops)", async () => {
    const { committedLps } = await vi.importActual<typeof import("../src/worker/ai/committedLps")>("../src/worker/ai/committedLps");
    for (const broken of ["lp_contact_link", "person", "canonical_company"]) {
      const real = env();
      const db = real.WP_OS_DB;
      const flaky = { ...real, WP_OS_DB: { prepare: (sql: string) => (sql.includes(broken) ? { bind: () => ({ all: async () => { throw new Error("D1 down"); } }) } : db.prepare(sql)) } } as unknown as Env;
      const list = await committedLps(flaky, "west-peek");
      expect(list.readable, `${broken} unreadable`).toBe(false);
    }
  });
});

/*
 * SHORT NAMES THAT ARE COMMON WORDS (coordinator's decision 4 Dec 2026): "Example", "Texas" name the LP only next to an
 * entity word or in a sentence about an LP relationship; a distinctive short name, and any name of two words or more,
 * matches alone. Both directions are tested, against the aliases the records really produce.
 */
describe("a committed LP's short name that is a common word", () => {
  const fenced = (text: string, legal: string, type = "FAMILY_OFFICE"): boolean =>
    lpFence({ inputs: [text], committedLpNames: lpAliases(legal, type), committedLpListReadable: true }).lpData;

  it("the rule really applies: the short name of 'Example Committed Trust' is 'Example', and it is on the list", () => {
    expect(lpAliases("Example Committed Trust", "FAMILY_OFFICE")).toContain("Example");
    expect(COMMON_SHORT_NAMES.has("example")).toBe(true);
    expect(COMMON_SHORT_NAMES.has("texas")).toBe(true);
    for (const w of COMMON_SHORT_NAMES) expect(w, "one lower-case word").toMatch(/^[a-z]+$/);
  });

  it("alone in a sentence about something else, it is not LP data", () => {
    expect(fenced("Example Ventures research: who founded it, cite sources.", "Example Committed Trust")).toBe(false);
    expect(fenced("Book the Texas barbecue tour for the Room.", "Texas Committed Trust")).toBe(false);
  });

  it("next to an entity word, in any case, spacing or possessive, it is LP data", () => {
    for (const text of [
      "Example Trust's commitment came through.",
      "Note from EXAMPLE   TRUST about the letter.",
      "example trust’s team asked for the letter.",
      "the Example family office asked for the letter.",
      "Example's foundation asked for the letter.",
      "A note from the Foundation of Example about the letter.",
      "Mr. Example asked for the letter.",
    ]) expect(fenced(text, "Example Committed Trust"), text).toBe(true);
  });

  it("in an email signature or a forwarded header, it is LP data", () => {
    expect(fenced("Thanks,\nPat\nExample Trust | Chief Investment Officer", "Example Committed Trust")).toBe(true);
    expect(fenced("---------- Forwarded message ---------\nFrom: Example Family Office <ops@example.org>\nSubject: letter", "Example Committed Trust")).toBe(true);
  });

  it("alone in a sentence about an LP relationship (a commitment, a wire, a close), it is LP data: doubt counts", () => {
    for (const text of ["Example wired its commitment today.", "Example is in at first close.", "Example asked about the K-1."]) {
      expect(fenced(text, "Example Committed Trust"), text).toBe(true);
    }
  });

  it("its name without the legal suffix matches alone: 'Texas Ventures' for 'Texas Ventures Fund'", () => {
    expect(fenced("Texas Ventures research: who runs it?", "Texas Ventures Fund")).toBe(true);
  });

  it("a distinctive short name matches alone, with no entity word and no LP sentence", () => {
    expect(fenced("Quillfeather asked for the quarterly letter.", "Quillfeather Harbor Trust")).toBe(true);
    expect(fenced("Book the barbecue tour with Zephyrine.", "Zephyrine Committed Trust")).toBe(true);
  });
});

/*
 * THIRD REVIEW OF PR #657 (at 875e137): four ways LP data still reached a free lane raw.
 *   F1 the run's purpose (every adapter's system prompt) was never fenced or masked;
 *   F2 a contact's surname with an honorific ("Ms. Reyes") did not count;
 *   F3 fund figures without an exact marker phrase did not count;
 *   F4 a figure in words was masked in part ("twelve point [amount 1]").
 * Each repro is the reviewer's own sentence. Every name and figure here is made up.
 */
describe("third review: purpose, titled surnames, fund figures and spoken figures never reach a free lane raw", () => {
  beforeAll(async () => {
    await t.db.prepare("INSERT OR IGNORE INTO lp_contact_link (id, lp_record_id, contact_label, contact_role) VALUES ('lcl_quill', 'lp_quill', ?1, 'CIO')").bind(CONTACT).run();
  });

  it("F1 repro: an LP name in the PURPOSE is masked with the body; the free lane's system prompt holds the stand-in", async () => {
    const v = vendors();
    const { run } = await runAi(env(), LP_CALL({ purpose: `thank-you note to ${LP_NAME}` }), { fetchImpl: v.fetchImpl });
    expect(v.seen.bodies.length, "the masked free step was really asked").toBeGreaterThan(0);
    expectNothingRaw(v.seen);
    expect(v.seen.bodies.join("\n"), "the purpose went out masked").toMatch(/thank-you note to \[Investor [A-Z]+\]/);
    expect(run.status, run.failure_reason ?? "").toBe("COMPLETED");
  }, 60_000);

  it("F1 repro: an LP name in the purpose alone (clean body) makes it LP data, never a raw free run", async () => {
    const v = vendors();
    await runAi(env(), LP_CALL({ purpose: `thank-you note to ${LP_NAME}`, inputs: ["Draft a thank-you note for the call."] }), { fetchImpl: v.fetchImpl });
    expect(v.seen.bodies.length, "the masked free step was really asked").toBeGreaterThan(0);
    expect(v.seen.bodies.join("\n")).not.toMatch(/Quillfeather/i);
    expect(v.seen.bodies.join("\n"), "it went out as LP work, masked").toMatch(/\[Investor [A-Z]+\]/);
  }, 60_000);

  it("F2 repro: a contact's surname after an honorific is LP data, and the surname and the amount are masked", async () => {
    const v = vendors();
    await runAi(env(), LP_CALL({ inputs: ["Call with Ms. Reyes: they will wire 2M next week."] }), { fetchImpl: v.fetchImpl });
    const sent = v.seen.bodies.join("\n");
    expect(v.seen.bodies.length, "the masked free step was really asked").toBeGreaterThan(0);
    expect(sent, "stand-ins went out in their place").toMatch(/Ms\. \[Investor [A-Z]+\][\s\S]*\[amount 1\]/);
    expect(sent).not.toMatch(/Reyes/i);
    expect(sent).not.toMatch(/\b2M\b/);
  }, 60_000);

  it("F2 from the records alone: 'Ms. Reyes' with no figure and no LP word is LP data, and the surname is masked", async () => {
    const v = vendors();
    await runAi(env(), LP_CALL({ inputs: ["Call with Ms. Reyes about the quarterly letter."] }), { fetchImpl: v.fetchImpl });
    const sent = v.seen.bodies.join("\n");
    expect(v.seen.bodies.length, "the masked free step was really asked").toBeGreaterThan(0);
    expect(sent).not.toMatch(/Reyes/i);
    expect(sent, "it went out as LP work, masked").toMatch(/Ms\. \[Investor [A-Z]+\]/);
  }, 60_000);

  it("F3 repro: fund figures with no marker phrase are LP data, and every figure is masked", async () => {
    for (const text of [
      "Fund I quarter: called 4,200,000 of 10,000,000 committed; NAV 4.6M.",
      "Fund I update: our LPs have committed $12M so far against a $25M target.",
    ]) {
      const v = vendors();
      await runAi(env(), LP_CALL({ inputs: [text] }), { fetchImpl: v.fetchImpl });
      expect(v.seen.bodies.length, `the masked free step was really asked: ${text}`).toBeGreaterThan(0);
      expect(v.seen.bodies.join("\n"), text).not.toMatch(/4,200,000|10,000,000|4\.6M|\$?12M|\$?25M/);
      expect(v.seen.bodies.join("\n"), "the figures went out as stand-ins").toMatch(/\[amount 1\][\s\S]*\[amount 2\]/);
    }
  }, 120_000);

  it("F4 repro: a spoken figure is masked whole, and the masked reader still gets a usable sentence", async () => {
    const v = vendors();
    const { run } = await runAi(env(), LP_CALL({ inputs: ["Quillfeather can go to twelve point five million."] }), { fetchImpl: v.fetchImpl });
    const sent = v.seen.bodies.join("\n");
    expect(v.seen.bodies.length, "the masked free step was really asked").toBeGreaterThan(0);
    expect(sent).not.toMatch(/twelve|point|five|million/i);
    expect(sent, "one stand-in for the whole phrase, the sentence kept").toMatch(/\[Investor A\] can go to \[amount 1\]\./);
    expect(run.status, run.failure_reason ?? "").toBe("COMPLETED");
  }, 60_000);
});

describe("third review F1: one choke point for every prompt field", () => {
  it("every field of ProviderRequest is sorted into prompt text or not (a new field fails here and does not compile)", () => {
    const src = readFileSync(new URL("../src/worker/ai/providers/types.ts", import.meta.url), "utf8");
    const body = src.slice(src.indexOf("export interface ProviderRequest {"), src.indexOf("export interface ProviderUsage"));
    const fields = [...body.matchAll(/^  (\w+)\??:/gm)].map((m) => m[1]).sort();
    expect(fields.length, "the interface was read").toBeGreaterThan(5);
    expect(fields).toEqual([...PROMPT_TEXT_FIELDS, ...NOT_PROMPT_TEXT_FIELDS].sort());
  });

  const LP_REQ: ProviderRequest = {
    purpose: "p",
    inputs: ["plain"],
    model: "m",
    documents: [{ mediaType: "application/pdf", dataBase64: "", label: `${LP_NAME} side letter.pdf` }],
  };
  const FENCE = { lpRow: false, names: lpAliases(LP_NAME, "FAMILY_OFFICE"), surnames: ["Reyes"], readable: true };

  it("promptTexts reads every prompt field: an LP name in any one of them is seen", () => {
    const base: ProviderRequest = { purpose: "p", inputs: ["plain"], model: "m" };
    const each: Array<Partial<ProviderRequest>> = [
      { purpose: `note to ${LP_NAME}` },
      { inputs: [`note to ${LP_NAME}`] },
      { images: [{ mediaType: "image/png", dataBase64: "", label: `${LP_NAME}.png` }] },
      { documents: [{ mediaType: "application/pdf", dataBase64: "", label: `${LP_NAME}.pdf` }] },
      { responseSchema: { name: "x", schema: { description: `about ${LP_NAME}` } } },
      { capabilityRequirement: `for ${LP_NAME}` },
    ];
    expect(each.length, "one case per prompt field").toBe(PROMPT_TEXT_FIELDS.length);
    for (const extra of each) {
      expect(promptTexts({ ...base, ...extra }).join("\n"), Object.keys(extra)[0]).toMatch(/Quillfeather/);
      expect(wireDoorRefusal({ ...base, ...extra }, "google_free", FENCE), Object.keys(extra)[0]).toMatch(/^lp_wire_door:/);
    }
    expect(wireDoorRefusal(base, "google_free", FENCE), "a clean request passes").toBeNull();
  });

  it("the door: LP-row lanes pass, the local adapter passes, a never-fenced request is refused", () => {
    expect(wireDoorRefusal(LP_REQ, "claude_seat", { ...FENCE, lpRow: true })).toBeNull();
    expect(wireDoorRefusal(LP_REQ, "local", undefined)).toBeNull();
    expect(wireDoorRefusal({ ...LP_REQ, documents: [] }, "google_free", undefined)).toMatch(/never fenced/);
    expect(wireDoorRefusal({ ...LP_REQ, documents: [] }, "google_free", { ...FENCE, readable: false })).toMatch(/^lp_wire_door:/);
  });

  it("on the real path: a classifier that misses a deal term is caught at the wire, and no vendor is asked", async () => {
    fence.classifierBlind = true;
    const v = vendors();
    const { run } = await runAi(env(), LP_CALL({ purpose: "a note about the side letter", inputs: ["Draft a note for the call."] }), { fetchImpl: v.fetchImpl });
    expect(v.seen.bodies, "nothing left the building").toEqual([]);
    expect(run.status).toBe("EGRESS_BLOCKED");
    expect(run.failure_reason ?? "").toMatch(/^lp_wire_door:/);
  }, 60_000);

  it("on the real path: a classifier that misses an LP name in the purpose: the free lane gets the name masked, never raw (fourth review)", async () => {
    fence.classifierBlind = true;
    const v = vendors();
    const { run } = await runAi(env(), LP_CALL({ purpose: `thank-you note to ${LP_NAME}`, inputs: ["Draft a thank-you note for the call."] }), { fetchImpl: v.fetchImpl });
    expect(v.seen.bodies.length, "a free lane was asked").toBeGreaterThan(0);
    expect(v.seen.bodies.every((b) => /^(generativelanguage\.googleapis\.com|openrouter\.ai)/.test(b))).toBe(true);
    expect(v.seen.bodies.join("\n"), "the committed LP's name never left").not.toMatch(/Quillfeather/i);
    for (const b of v.seen.bodies) expect(b).toMatch(/\[Investor [A-Z]+\]/);
    expect(run.status, run.failure_reason ?? "").toBe("COMPLETED");
  }, 60_000);

  it("NEGATIVE PROOF: the same blind classifier on clean text runs free (the door refuses LP data, not everything)", async () => {
    fence.classifierBlind = true;
    const v = vendors();
    const { run } = await runAi(env(), LP_CALL({ purpose: "thank-you note", inputs: ["Draft a thank-you note for the call."] }), { fetchImpl: v.fetchImpl });
    expect(v.seen.bodies.length).toBeGreaterThan(0);
    expect(run.status, run.failure_reason ?? "").toBe("COMPLETED");
  }, 60_000);
});

describe("third review F2: a committed LP contact's surname in a person's form", () => {
  const named = (text: string): boolean =>
    lpFence({ inputs: [text], committedLpNames: ["Dana Reyes", "Reyes, Dana"], committedLpSurnames: contactSurnames("Dana Reyes"), committedLpListReadable: true }).lpData;

  it("the surnames the records give: the last word, hyphen parts, suffixes dropped", () => {
    expect(contactSurnames("Dana Reyes")).toEqual(["Reyes"]);
    expect(contactSurnames("Ana Garcia-Lopez")).toEqual(["Garcia-Lopez", "Garcia", "Lopez"]);
    expect(contactSurnames("Sam Okafor Jr.")).toEqual(["Okafor"]);
    expect(contactSurnames("Okafor")).toEqual([]);
  });

  it("after an honorific or title in any language and form, with initials, before an initial, a post-nominal or 'from': LP data", () => {
    for (const text of [
      "Call with Ms. Reyes tomorrow.", "Mrs Reyes called.", "Mx. Reyes asked.", "Prof. Reyes is coming.", "Dr Reyes said yes.",
      "MS. REYES asked.", "Sra. Reyes llamó.", "Señora Reyes llamó.", "Herr Reyes rief an.", "Mme Reyes a appelé.", "M. Reyes a appelé.",
      "Dott.ssa Reyes ha chiamato.", "CIO Reyes asked.", "D. Reyes asked.", "Reyes, J. asked.", "Reyes, D asked.", "Reyes-san asked.",
      "Reyes CFA asked.", "Reyes from the trust asked.", "the Reyes family office asked.", "Reyes, Dana asked for the letter.",
      "Ms. de la Reyes asked.", "Reyes wired the money.",
    ]) expect(named(text), text).toBe(true);
  });

  it("NEGATIVE PROOF: the surname alone in a sentence about something else is not LP data", () => {
    for (const text of ["Book the Reyes Room for Tuesday's dinner.", "Reyes said the venue is fine."]) expect(named(text), text).toBe(false);
  });
});

describe("third review F3: fund figures are LP data with or without a marker phrase", () => {
  it("the reviewer's sentences, a fund name alone, a percentage of a commitment, mixed amounts and a CSV table", () => {
    for (const text of [
      "Fund I quarter: called 4,200,000 of 10,000,000 committed; NAV 4.6M.",
      "Fund I update: our LPs have committed $12M so far against a $25M target.",
      "Fund II closed at 40.",
      "They took 15% of their commitment.",
      "Distributions came to 2 million.",
      "DPI is 1.2x after the 1.2bn exit.",
      "We hit the target: twelve point five million.",
      "LP,Committed,Called\nA,5000000,2000000\nB,2500000,1000000",
      "| Investor | Commitment |\n|---|---|\n| [Investor A] | 750k |",
    ]) expect(fundFigureIn([text]), text).toBe(true);
  });

  it("NEGATIVE PROOF: figures with no fund economics, and dates and times next to it, are not LP data", () => {
    for (const text of [
      "Book the Room for 40 people on Dec 4.",
      "The doors close at 5pm.",
      "Fund I closed in 2024.",
      "The deadline is March 3rd.",
      "[Investor A] committed [amount 1] against a [amount 2] target.",
    ]) expect(fundFigureIn([text]), text).toBe(false);
  });
});

describe("third review F4: a spoken figure is one phrase, masked whole, and the reader keeps a usable sentence", () => {
  const masked = (text: string): string => maskPrivateInputs([text], ["Quillfeather"], false, { allFigures: true }).inputs[0]!;
  it("each phrase becomes one stand-in and nothing of it is left", () => {
    expect(masked("Quillfeather can go to twelve point five million.")).toBe("[Investor A] can go to [amount 1].");
    expect(masked("Quillfeather is in for two and a half million.")).toBe("[Investor A] is in for [amount 1].");
    expect(masked("Quillfeather wants half a million more.")).toBe("[Investor A] wants [amount 1] more.");
    expect(masked("Quillfeather said 1 point 2 million, maybe 1.2bn.")).toBe("[Investor A] said [amount 1], maybe [amount 2].");
    expect(masked("Quillfeather asked for twenty percent of the round.")).toBe("[Investor A] asked for [amount 1] of the round.");
  });
  it("the restore puts the whole phrase back", () => {
    const m = maskPrivateInputs(["Quillfeather can go to twelve point five million."], ["Quillfeather"], false, { allFigures: true });
    expect(m.restore("Thanks [Investor A], [amount 1] noted.")).toBe("Thanks Quillfeather, twelve point five million noted.");
  });
});

describe("third review F3: everyday words count next to a MONEY figure only", () => {
  it("a close, a target, a raise, a wire or LPs next to money is LP data", () => {
    for (const text of ["We raised 12 million so far.", "Wire 750k on Friday.", "LPs put in 2.5m.", "The target is twenty percent.", "Closed at 40,000,000."]) {
      expect(fundFigureIn([text]), text).toBe(true);
    }
  });
  it("NEGATIVE PROOF: the same words next to a count or a time are not (LP prospects and events run free)", () => {
    for (const text of [
      "Draft the run of show for the founder dinner: doors 6pm, two panels, close at 9.",
      "Intro email to an LP prospect: limited partner, investor in two emerging managers.",
      "Invite 3 LPs to the Room dinner.",
    ]) expect(fundFigureIn([text]), text).toBe(false);
  });
});

describe("third review F3: dates written day-first are not figures", () => {
  it("'15 Sep 2026' next to 'called' is not LP data; 'called 4.2M' is", () => {
    expect(fundFigureIn(["The first run, 15 Sep 2026, came back weak, which the operator rightly called weak."])).toBe(false);
    expect(fundFigureIn(["We called 4.2M on 15 Sep 2026."])).toBe(true);
  });
});

/*
 * FOURTH REVIEW (owner, 4 Dec 2026: "the names and initials are enough"): before ANY free-lane call, every name, contact
 * word and initials of a committed LP in the records is masked, whatever the run was classified as. The fence's misses
 * the reviewer found ("Reyes is in for 2.5M", "QHT wired this morning") are text the fence calls not LP data, so they
 * took the free lanes raw at 70688608; here they reach the vendor as stand-ins and the answer comes back restored.
 */
describe("fourth review: names and initials from the records are masked before any free-lane call", () => {
  it("initials: the first letters of a name, with and without the legal suffix, three letters or more", () => {
    expect(nameInitials("Quillfeather Harbor Trust")).toEqual(["QHT"]);
    expect(nameInitials("Marisol Okonkwo-Brandt")).toEqual(["MOB"]);
    expect(nameInitials("Dana Reyes"), "two letters is an honorific (Dr), not initials").toEqual([]);
  });

  it("the door masks names, contact words and initials in purpose and body, and nothing else (figures stay)", () => {
    const req: ProviderRequest = { purpose: "note for QHT", inputs: ["Reyes is in for 2.5M.", "Room for 40 on Dec 4."], model: "m" };
    const fenceRec = { lpRow: false, names: [LP_NAME], maskNames: [LP_NAME, "Quillfeather", "Dana", "Reyes", "QHT"], surnames: ["Reyes"], readable: true };
    const out = freeLaneNameMask(req, "google_free", fenceRec, false);
    if (!out.ok) throw new Error(out.refusal);
    expect(out.request.purpose).toBe("note for [Investor A]");
    expect(out.request.inputs).toEqual(["[Investor B] is in for 2.5M.", "Room for 40 on Dec 4."]);
    expect(out.restore?.("Dear [Investor B] at [Investor A]")).toBe("Dear Reyes at QHT");
    // Paid and seat lanes are sent as they are; unreadable records send nothing.
    expect(freeLaneNameMask(req, "claude_seat", fenceRec, false)).toMatchObject({ ok: true, request: req, restore: null });
    expect(freeLaneNameMask(req, "google_free", { ...fenceRec, readable: false }, false)).toMatchObject({ ok: false });
    expect(freeLaneNameMask(req, "google_free", undefined, false)).toMatchObject({ ok: false });
  });

  it("text masked once already keeps its stand-ins: new ones are lettered after them, so each restore puts back its own", () => {
    const out = freeLaneNameMask({ purpose: "p", inputs: ["[Investor A] and Reyes"], model: "m" }, "google_free", { lpRow: false, names: [], maskNames: ["Reyes"], surnames: [], readable: true }, false);
    if (!out.ok) throw new Error(out.refusal);
    expect(out.request.inputs).toEqual(["[Investor A] and [Investor B]"]);
    expect(out.restore?.("[Investor A] and [Investor B]")).toBe("[Investor A] and Reyes");
  });

  it("on the real path: text the fence calls not LP data takes a free lane with every record name and initials masked, and the answer is restored", async () => {
    await t.db.prepare("INSERT OR IGNORE INTO lp_contact_link (id, lp_record_id, contact_label, contact_role) VALUES ('lcl_quill', 'lp_quill', ?1, 'CIO')").bind(CONTACT).run();
    for (const text of ["Reyes said the venue is fine for the dinner.", "QHT sent the RSVP list for the dinner.", "Book a table: Dana is coming."]) {
      // The premise: the fence itself does not call these LP data, so the run is not on the LP row.
      expect(lpFence({ inputs: [text], committedLpNames: lpAliases(LP_NAME, "FAMILY_OFFICE"), committedLpSurnames: ["Reyes"], committedLpListReadable: true }).lpData, text).toBe(false);
      const v = vendors();
      const { run } = await runAi(env(), LP_CALL({ purpose: "a reply about the dinner", inputs: [text] }), { fetchImpl: v.fetchImpl });
      expect(run.status, run.failure_reason ?? "").toBe("COMPLETED");
      expect(v.seen.bodies.length, "a free lane was asked").toBeGreaterThan(0);
      expect(v.seen.bodies.every((b) => /^(generativelanguage\.googleapis\.com|openrouter\.ai)/.test(b)), v.seen.bodies.map((b) => b.split(" ")[0]).join(",")).toBe(true);
      const sent = v.seen.bodies.join("\n");
      expect(sent, text).not.toMatch(/Reyes|QHT|\bDana\b|Quillfeather/);
      expect(sent, text).toMatch(/\[Investor [A-Z]+\]/);
      // The vendor echoed its first stand-in; the answer holds the real name again.
      expect(run.output_text ?? "", text).toMatch(/Reyes|QHT|Dana/);
      expect(run.output_text ?? "").not.toMatch(/\[Investor/);
    }
  }, 120_000);
});
