import { questionAnswer } from "./helpers/aiShapes";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { handleRequest } from "../src/worker/index";
import { openAssignmentCard } from "../src/worker/services/dealIntake";
import { EMAILED_TASK_LIMITS } from "../src/shared/intake/partnerAuthority";
import { WEB_PROPERTY_CHANGE_KIND } from "../src/shared/work/localJobs";
import {
  asksWhereItStands,
  parseActionabilityVerdict,
  runWebPropertyChangeCard,
  type ActionabilityClassifier,
} from "../src/worker/services/webPropertyChange";
import { resurfaceStaleBlocks, waitAsksHimNothing } from "../src/worker/services/blocks";
import { resendUnsentAnswers } from "../src/worker/services/webPropertyChange";
import { appendEvent } from "../src/worker/events";
import { readFileSync } from "node:fs";
import { recentBanterContext, type BanterReplyGenerator } from "../src/worker/services/banterReply";
import { EMPLOYEE_PERSONAS } from "../src/shared/registry/aiEmployeePersonas";
import { purgeNoActionCards } from "../src/worker/services/noActionPurge";
import { sweepOnce, type SweepCard } from "../src/worker/services/workSweep";
import { parseQuestionAnswer, type QuestionAnswerer } from "../src/worker/services/questionRouting";

// The site each email is about is the model's read of it (9 Dec 2026); these plain fixtures are read by the stand-in.
vi.mock("../src/worker/ai/runAi", async (orig) => (await import("./helpers/siteStandIn")).withSiteRead(await orig()));

/**
 * ADDENDUM 10/11/11.1 (22 Sep 2026): banter and plain questions do not reach the Mac, and the
 * sender's own chief of staff banters back before a caught card resolves.
 *
 * THE REAL INCIDENT THIS GUARDS. Scooter replied to a thread with pure banter —
 * "'on our side' -- we're all one team :)" — and it opened a WEB_PROPERTY_CHANGE card that
 * dispatched a PLAN run to her Mac, which came back: "I can't find 'on our side' anywhere on
 * joinwestpeek.com. I searched every page." A wasted Claude Code invocation on nothing.
 */

let t: TestDb;
let env: Env;
const sent: Array<{ to: string; subject: string; text: string; key: string | null; raw: string }> = [];
/** True where the mail door plainly refuses the send (HTTP 422). */
let refuseSend = false;
/** True where the message arrives and the connection breaks before the reply: nobody can tell it went. */
let loseReply = false;

const SCOOTER = "scooter@westpeek.ventures";
const SEQUOIA = "sequoia@westpeek.ventures";
const FOLDER = "1AbCdEfGhIjKlMnOpQrStUvW1";

function fakeBucket() {
  const store = new Map<string, Uint8Array>();
  const deletes: string[] = [];
  return {
    store,
    deletes,
    put: async (key: string, body: ArrayBuffer | Uint8Array | string) => {
      store.set(key, typeof body === "string" ? new TextEncoder().encode(body) : body instanceof Uint8Array ? body : new Uint8Array(body));
      return { key };
    },
    get: async (key: string) => {
      const b = store.get(key);
      return b ? { arrayBuffer: async () => b.buffer, text: async () => new TextDecoder().decode(b) } : null;
    },
    delete: async (key: string) => {
      deletes.push(key);
      store.delete(key);
    },
  };
}
let bucket: ReturnType<typeof fakeBucket>;

async function card(id: string): Promise<Record<string, unknown> | null> {
  return env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1").bind(id).first<Record<string, unknown>>();
}

async function liveJobFor(cardId: string) {
  return env.WP_OS_DB.prepare(
    "SELECT * FROM subscription_seat_run WHERE work_card_id = ?1 AND run_kind = 'LOCAL_JOB' AND status IN ('QUEUED','CLAIMED')",
  )
    .bind(cardId)
    .first<Record<string, unknown>>();
}

async function eventsFor(cardId: string, eventType?: string) {
  const rows = await env.WP_OS_DB.prepare(
    eventType
      ? "SELECT * FROM event_record WHERE object_id = ?1 AND event_type = ?2 ORDER BY created_at"
      : "SELECT * FROM event_record WHERE object_id = ?1 ORDER BY created_at",
  )
    .bind(...(eventType ? [cardId, eventType] : [cardId]))
    .all<{ event_type: string; payload_json: string }>();
  return rows.results ?? [];
}

/** Opens a real WEB_PROPERTY_CHANGE card through the actual door, the way production does. */
async function openPropertyCard(subject: string, partnerAddress: string, chiefOfStaff: string, messageBody: string): Promise<string> {
  const raw = `${messageBody}\n\nPackage: https://drive.google.com/drive/folders/${FOLDER}?usp=sharing\nfor westpeek.ventures\n`;
  const chiefCardId = await openAssignmentCard(env, { subject, partnerAddress, chiefOfStaff, raw, limits: EMAILED_TASK_LIMITS, emlKey: null });
  const chief = (await card(chiefCardId))!;
  const m = /Handed to Porter as work card (wc_[a-z0-9-]+)/.exec(String(chief.description));
  expect(m, "the door hands a property change on to Porter").not.toBeNull();
  return m![1]!;
}

function sweepCardFor(id: string, requestedByEmail: string): SweepCard {
  return { id, title: "t", kind: WEB_PROPERTY_CHANGE_KIND, owner_id: "aie_porter", state: "IN_PROGRESS", work_attempts: 0, firm_scope: "west-peek", requested_by_email: requestedByEmail };
}

function fixedClassifier(verdict: "ACTIONABLE_WORK" | "QUESTION_NEEDS_REPLY" | "BANTER_NO_ACTION", reason = "test-fixed"): ActionabilityClassifier {
  return async () => ({ verdict, reason, aiRunId: null });
}

const neverReply: BanterReplyGenerator = async () => ({ shouldReply: false, line: null, aiRunId: null });

/** Addendum 12: an explicit "nobody had a confident answer" fixture, rather than leaning on mockLocal's unparseable output. */
const noConfidentAnswer: QuestionAnswerer = async () => ({ confident: false, answer: null, reason: "test-fixed: not confident", aiRunId: null });
/** Addendum 12: a fixed confident answer, in Porter's own words, for exercising the auto-answer path deterministically. */
function confidentAnswer(answer: string, reason = "test-fixed: confident"): QuestionAnswerer {
  return async () => ({ confident: true, answer, reason, aiRunId: null });
}

beforeAll(async () => {
  t = await createTestDb();
  bucket = fakeBucket();
  env = makeTestEnv(t.db, {
    WP_OS_AI_EMAIL_PARTNERS: "enabled",
    WP_OS_EMAIL_SEND: "enabled",
    RESEND_API_KEY: "re_test_not_a_real_key",
    WP_OS_EMAIL_FROM: "os@westpeek.ventures",
    WP_OS_DOCUMENTS: bucket as never,
  } as Partial<Env>);
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).includes("api.resend.com")) {
      const body = JSON.parse(String(init?.body)) as { to: string[]; subject: string; text: string };
      if (refuseSend) return new Response(JSON.stringify({ message: "stand-in refusal" }), { status: 422 });
      sent.push({ to: body.to[0]!, subject: body.subject, text: body.text, key: new Headers(init?.headers).get("idempotency-key"), raw: String(init?.body) });
      if (loseReply) throw new TypeError("connection reset");
      return new Response(JSON.stringify({ id: `re_${sent.length}` }), { status: 200 });
    }
    throw new Error(`unexpected fetch in test: ${String(url)}`);
  });
  await env.WP_OS_DB.prepare("UPDATE ai_employee SET status = 'ACTIVE' WHERE id IN ('aie_porter', 'aie_walker', 'aie_wren')").run();
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await disposeTestDb(t);
});

// ── Pure function: the bias is in the parser itself ─────────────────────────────────────────────

describe("parseActionabilityVerdict — the bias toward ACTIONABLE_WORK", () => {
  it("reads a clean model answer for each of the three verdicts", () => {
    expect(parseActionabilityVerdict("VERDICT: BANTER_NO_ACTION\nREASON: pure banter, nothing to do").verdict).toBe("BANTER_NO_ACTION");
    expect(parseActionabilityVerdict("VERDICT: QUESTION_NEEDS_REPLY\nREASON: a plain question").verdict).toBe("QUESTION_NEEDS_REPLY");
    expect(parseActionabilityVerdict("VERDICT: ACTIONABLE_WORK\nREASON: a real ask").verdict).toBe("ACTIONABLE_WORK");
  });

  it("defaults to ACTIONABLE_WORK on garbled, empty, or unparseable output — the ambiguous case", () => {
    expect(parseActionabilityVerdict("").verdict).toBe("ACTIONABLE_WORK");
    expect(parseActionabilityVerdict(null).verdict).toBe("ACTIONABLE_WORK");
    expect(parseActionabilityVerdict("I'm not totally sure what to make of this one, honestly.").verdict).toBe("ACTIONABLE_WORK");
    expect(parseActionabilityVerdict("[mock-local abc123] Deterministic local draft for purpose \"x\". No data left this system.").verdict).toBe("ACTIONABLE_WORK");
  });
});

// ── Routing: given a verdict, does the system do the right thing before the Mac ever sees it ────

describe("BANTER_NO_ACTION resolves without ever reaching the Mac", () => {
  let cardId = "";

  it("the banter-only message (the real incident, verbatim) never dispatches a PLAN run", async () => {
    cardId = await openPropertyCard("re: site", SCOOTER, "Walker", "'on our side' -- we're all one team :)");
    const before = (await card(cardId))!;
    expect(before.state).toBe("OPEN");

    const out = await runWebPropertyChangeCard(env, sweepCardFor(cardId, SCOOTER), fixedClassifier("BANTER_NO_ACTION", "pure banter, a joke about being one team"), neverReply);
    expect(out.autoResolved).toBe(true);
    expect(out.blocked).toBe(false);
    expect(out.finished).toBe(false);

    // THE ASSERTION THAT MATTERS: no Mac dispatch call happened.
    expect(await liveJobFor(cardId)).toBeNull();

    const after = (await card(cardId))!;
    expect(after.state).toBe("CANCELLED");
    expect(after.auto_resolution).toBe("NO_ACTION_NEEDED");
  });

  it("is a distinct outcome from a real DONE — queryable and distinguishable in the record", async () => {
    const row = (await card(cardId))!;
    expect(row.state).not.toBe("DONE");
    expect(row.auto_resolution).toBe("NO_ACTION_NEEDED");
    // A real finished card carries NO auto_resolution at all.
    const real = await env.WP_OS_DB.prepare("SELECT auto_resolution FROM work_card WHERE state = 'DONE' LIMIT 1").first<{ auto_resolution: string | null } | null>();
    if (real) expect(real.auto_resolution).toBeNull();
  });

  it("writes an event_record audit row with the classification reasoning, briefly", async () => {
    const events = await eventsFor(cardId, "work_card.auto_resolved_no_action");
    expect(events.length).toBe(1);
    const payload = JSON.parse(events[0]!.payload_json) as { reason: string };
    expect(payload.reason).toContain("pure banter");
  });

  it("is fully recoverable — reopenable through the existing put-back door, same as any DONE/CANCELLED card", async () => {
    const res = await handleRequest(
      new Request(`https://test.local/api/work-cards/${cardId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json", "x-wpos-dev-user": SCOOTER },
        body: JSON.stringify({ state: "OPEN" }),
      }),
      env,
    );
    expect(res.status).toBe(200);
    const row = (await card(cardId))!;
    expect(row.state).toBe("OPEN");
  });
});

describe("ACTIONABLE_WORK proceeds to the Mac exactly as today", () => {
  it("a real request, even casually worded, dispatches PLAN unchanged", async () => {
    const cardId = await openPropertyCard("broken link", SCOOTER, "Walker", "hey can you fix the broken link on the homepage lol");
    const out = await runWebPropertyChangeCard(env, sweepCardFor(cardId, SCOOTER), fixedClassifier("ACTIONABLE_WORK", "a real request to fix a broken link"), neverReply);
    expect(out.autoResolved ?? false).toBe(false);
    expect(out.blocked).toBe(false);
    // THE ASSERTION THAT MATTERS: the Mac dispatch path IS reached.
    const job = await liveJobFor(cardId);
    expect(job).not.toBeNull();
    expect(job!.status).toBe("QUEUED");
    const payload = JSON.parse(String(job!.job_json)) as { phase: string };
    expect(payload.phase).toBe("PLAN");
    const row = (await card(cardId))!;
    expect(row.state).not.toBe("CANCELLED");
    expect(row.auto_resolution).toBeNull();
  });

  it("an ambiguous/borderline message — a genuinely garbled model answer — defaults to actionable and is NOT auto-resolved", async () => {
    const cardId = await openPropertyCard("hmm", SEQUOIA, "Wren", "hmm, not sure about this one, what do you think");
    // Exercises the REAL parser (not a hand-picked verdict) against a model response that does not
    // cleanly say BANTER or QUESTION — exactly the "ambiguous, could be misread" case the bias rule
    // exists for.
    const ambiguousModelAnswer = "I could see this either way, it's genuinely unclear what they want here.";
    const classify: ActionabilityClassifier = async () => parseActionabilityVerdict(ambiguousModelAnswer) as { verdict: "ACTIONABLE_WORK"; reason: string; aiRunId: null };
    const out = await runWebPropertyChangeCard(env, sweepCardFor(cardId, SEQUOIA), async (e, i) => ({ ...(await classify(e, i)), aiRunId: null }), neverReply);
    expect(out.autoResolved ?? false).toBe(false);
    expect(await liveJobFor(cardId)).not.toBeNull();
    const row = (await card(cardId))!;
    expect(row.auto_resolution).toBeNull();
  });
});

describe("QUESTION_NEEDS_REPLY skips the Mac and reuses the existing needs-a-reply block", () => {
  it("a plain question (verbatim from wc_9374245b) blocks with a_question_for_you, never dispatching PLAN", async () => {
    const cardId = await openPropertyCard("huh?", SCOOTER, "Walker", "explain it like a sixth grader, what are you asking of me?");
    const out = await runWebPropertyChangeCard(
      env,
      sweepCardFor(cardId, SCOOTER),
      fixedClassifier("QUESTION_NEEDS_REPLY", "a plain question, nothing to build"),
      neverReply,
      // Addendum 12: routing is tried first (Porter owns WEB_PROPERTY_CHANGE) and explicitly
      // declines here, so this test proves the escalation path on its own terms rather than
      // leaning on mockLocal's incidentally-unparseable output.
      noConfidentAnswer,
    );
    expect(out.blocked).toBe(true);
    expect(out.autoResolved ?? false).toBe(false);
    expect(out.questionAnswered ?? false).toBe(false);
    // THE ASSERTION THAT MATTERS: no Mac dispatch call happens for a question either.
    expect(await liveJobFor(cardId)).toBeNull();

    const row = (await card(cardId))!;
    expect(row.state).toBe("BLOCKED");
    expect(row.block_reason).toBe("a_question_for_you");
    expect(row.auto_resolution).toBeNull();
    expect(row.question_auto_answered_at).toBeNull();

    const events = await eventsFor(cardId, "work_card.classified_as_question");
    expect(events.length).toBe(1);
  });
});

// ── Addendum 12: a question tries its owner before it tries her ─────────────────────────────────

describe("QUESTION_NEEDS_REPLY tries the kind's owner first, and escalates only when unsure", () => {
  // These add cards; the loop guard counts the ones this file opened in the last hour.
  afterAll(async () => {
    await env.WP_OS_DB.prepare("UPDATE work_card SET created_at = strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '-2 hours')").run();
  });
  it("a not-confident answer (any reason) escalates to a_question_for_you exactly as before, with an audit event naming who was tried", async () => {
    const cardId = await openPropertyCard("huh?", SCOOTER, "Walker", "what does 'publish ready' actually mean here?");
    sent.length = 0;
    const out = await runWebPropertyChangeCard(
      env,
      sweepCardFor(cardId, SCOOTER),
      fixedClassifier("QUESTION_NEEDS_REPLY", "a plain question about a term"),
      neverReply,
      noConfidentAnswer,
    );
    expect(out.blocked).toBe(true);
    expect(out.questionAnswered ?? false).toBe(false);
    expect(await liveJobFor(cardId)).toBeNull();
    // THE ASSERTION THAT MATTERS: nothing was sent — an unconfident answer never reaches the partner.
    expect(sent.length).toBe(0);

    const row = (await card(cardId))!;
    expect(row.state).toBe("BLOCKED");
    expect(row.block_reason).toBe("a_question_for_you");
    expect(row.question_auto_answered_at).toBeNull();
    // The block itself is honest that routing was tried and declined.
    expect(String(row.block_needed)).toContain("Porter looked at it first");

    const escalated = await eventsFor(cardId, "work_card.question_answer_escalated");
    expect(escalated.length).toBe(1);
    const payload = JSON.parse(escalated[0]!.payload_json) as { tried_employee: string; reason: string };
    expect(payload.tried_employee).toBe("Porter");
    expect(payload.reason).toBe("test-fixed: not confident");
  });

  it("a CONFIDENT answer resolves the card and never blocks or dispatches PLAN — and by default (0258 ships the firm-wide dial OFF, 15 Oct 2026) it is sent straight to the partner who asked", async () => {
    const cardId = await openPropertyCard("huh?", SCOOTER, "Walker", "does the westpeek.ventures preview link expire?");
    sent.length = 0;
    const out = await runWebPropertyChangeCard(
      env,
      sweepCardFor(cardId, SCOOTER),
      fixedClassifier("QUESTION_NEEDS_REPLY", "a plain question about how previews work"),
      neverReply,
      confidentAnswer("No — a Cloudflare Pages preview link stays live for as long as the branch does."),
    );
    expect(out.blocked).toBe(false);
    expect(out.finished).toBe(false);
    expect(out.questionAnswered).toBe(true);
    // THE ASSERTION THAT MATTERS, PART ONE: never reaches the Mac.
    expect(await liveJobFor(cardId)).toBeNull();

    const row = (await card(cardId))!;
    // THE ASSERTION THAT MATTERS, PART TWO: resolved, not left waiting on her as a BLOCKED card.
    expect(row.state).toBe("CANCELLED");
    expect(row.block_reason).toBeNull();
    expect(row.auto_resolution).toBeNull(); // never mislabelled as banter's NO_ACTION_NEEDED
    expect(row.question_auto_answered_at).not.toBeNull();

    // THE ASSERTION THAT MATTERS, PART THREE: the answer went through the normal send/preview
    // door, and the dial as shipped (OFF since 0258 — she turned show-me-first off firm-wide on
    // 15 Oct 2026) sent it to the partner who asked. Nothing is filed for her and she is not pinged.
    expect(sent.filter((s) => s.to === SEQUOIA)).toEqual([]);
    expect(sent.length).toBe(1);
    expect(sent[0]!.to).toBe(SCOOTER);
    expect(sent[0]!.text).toContain("Cloudflare Pages preview link stays live");
    const previews = await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM preview_approval WHERE work_card_id = ?1").bind(cardId).first<{ n: number }>();
    expect(previews?.n ?? 0).toBe(0);

    const answered = await eventsFor(cardId, "work_card.question_auto_answered");
    expect(answered.length).toBe(1);
    const payload = JSON.parse(answered[0]!.payload_json) as { employee: string; sent: boolean };
    expect(payload.employee).toBe("Porter");
    expect(payload.sent).toBe(true); // sent, not filed — the correct outcome with the dial off
  });

  const owedFor = (cardId: string) =>
    env.WP_OS_DB.prepare("SELECT tried, next_at, unsure_since, closed_at FROM unsent_answer WHERE card_id = ?1").bind(cardId).first<{ tried: number; next_at: string; unsure_since: string | null; closed_at: string | null }>();

  const LONG_ANSWER = `${"A Cloudflare Pages preview link stays live for as long as the branch does. ".repeat(20)}THE-END-OF-THE-ANSWER.`;

  it("a confident answer whose email does not go keeps the card open and is sent again, whole and once", async () => {
    const cardId = await openPropertyCard("huh?", SCOOTER, "Walker", "does the westpeek.ventures preview link expire?");
    sent.length = 0;
    refuseSend = true;
    const later = new Date(Date.now() + 2 * 3_600_000);
    try {
      const out = await runWebPropertyChangeCard(env, sweepCardFor(cardId, SCOOTER), fixedClassifier("QUESTION_NEEDS_REPLY"), neverReply, confidentAnswer(LONG_ANSWER));
      expect(out.answerOwed).toBe(true);
      const row = (await card(cardId))!;
      const said = String(row.description);
      expect(said).toMatch(/has an answer to your question, but no email went \(.+\), so it has not reached you/);
      expect(said).not.toMatch(/answered your question directly/);
      // Nothing reached him, so the question is NOT closed.
      expect(row.state).toBe("BLOCKED");
      expect(row.question_auto_answered_at).toBeNull();
      expect(await eventsFor(cardId, "work_card.question_auto_answered")).toEqual([]);
      expect((await eventsFor(cardId, "work_card.question_answer_unsent")).length).toBe(1);
      // He is asked for nothing while it waits, so no note asks him for an answer.
      expect(waitAsksHimNothing(String(row.block_context))).toBe(true);

      // Mail still down when the sweep comes round: tried again, still open, and tried less often.
      await env.WP_OS_DB.prepare("UPDATE work_card SET block_nag_at = '2099-01-01T00:00:00.000Z' WHERE id <> ?1").bind(cardId).run();
      await resurfaceStaleBlocks(env, later);
      expect((await card(cardId))!.state).toBe("BLOCKED");
      const waiting = (await owedFor(cardId))!;
      expect(waiting.tried).toBe(2);
      expect(waiting.next_at > later.toISOString()).toBe(true);
      // A plain refusal leaves no doubt behind it.
      expect(waiting.unsure_since).toBeNull();
    } finally {
      refuseSend = false;
    }
    expect(sent).toEqual([]);

    // Mail works again: two sweeps at once send one email, carrying the whole answer, and only then is it closed.
    const due = new Date(later.getTime() + 3 * 3_600_000);
    await Promise.all([resendUnsentAnswers(env, due), resendUnsentAnswers(env, due)]);
    expect(sent.length).toBe(1);
    expect(sent[0]!.to).toBe(SCOOTER);
    expect(sent[0]!.subject).toContain("answered");
    expect((await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM notification WHERE object_id = ?1 AND title LIKE 'Still waiting%'").bind(cardId).first<{ n: number }>())?.n).toBe(0);
    expect(sent[0]!.text).toContain("THE-END-OF-THE-ANSWER.");
    const closed = (await card(cardId))!;
    expect(closed.state).toBe("CANCELLED");
    expect(closed.question_auto_answered_at).not.toBeNull();
    expect((await eventsFor(cardId, "work_card.question_auto_answered")).length).toBe(1);

    // Never a second email once the first has left.
    await resurfaceStaleBlocks(env, new Date(later.getTime() + 10 * 86_400_000));
    expect(sent.length).toBe(1);
  });

  const hours = (n: number) => new Date(Date.now() + n * 3_600_000);
  const chiefTurns = async (cardId: string) => (await eventsFor(cardId, "work_card.question_answer_maybe_sent")).length;

  /** A card whose one answer arrived and whose reply was lost. */
  async function lostReply(): Promise<string> {
    const cardId = await openPropertyCard("huh?", SCOOTER, "Walker", "does the westpeek.ventures preview link expire?");
    sent.length = 0;
    loseReply = true;
    try {
      await runWebPropertyChangeCard(env, sweepCardFor(cardId, SCOOTER), fixedClassifier("QUESTION_NEEDS_REPLY"), neverReply, confidentAnswer(LONG_ANSWER));
    } finally {
      loseReply = false;
    }
    expect(sent.length).toBe(1);
    return cardId;
  }

  it("a send whose outcome nobody knows is repeated only as the same bytes under the same key", async () => {
    const cardId = await lostReply();
    const first = sent[0]!;
    expect(first.key).toMatch(new RegExp(`^answer/${cardId}/[0-9a-f]{64}$`));
    expect(first.key!.length).toBeLessThanOrEqual(256);
    const row = (await card(cardId))!;
    expect(String(row.description)).toContain("whether its email went is not known");
    expect(String(row.description)).not.toContain("no email went");
    expect((await owedFor(cardId))!.unsure_since).not.toBeNull();

    // The same card run again before the retry (a tick that died) sends that answer, even with no model to answer.
    await runWebPropertyChangeCard(env, sweepCardFor(cardId, SCOOTER), fixedClassifier("QUESTION_NEEDS_REPLY"), neverReply, noConfidentAnswer);
    for (const again of sent.slice(1)) {
      expect(again.key).toBe(first.key);
      expect(again.raw).toBe(first.raw);
    }
    expect(sent.length).toBe(2);
    expect((await card(cardId))!.state).toBe("CANCELLED");
  });

  it("an unsure send is retried within the provider's 24 hours, and past them a chief of staff checks instead", async () => {
    const retried = await lostReply();
    await resendUnsentAnswers(env, hours(3));
    expect(sent.length).toBe(2);
    expect(sent[1]!.key).toBe(sent[0]!.key);
    expect(sent[1]!.raw).toBe(sent[0]!.raw);
    expect((await card(retried))!.state).toBe("CANCELLED");

    const tooOld = await lostReply();
    await resendUnsentAnswers(env, hours(24));
    await resendUnsentAnswers(env, hours(72));
    expect(sent.length).toBe(1);
    expect(await chiefTurns(tooOld)).toBe(1);
    const row = (await card(tooOld))!;
    expect(row.state).toBe("BLOCKED");
    expect(String(row.block_needed)).toContain("sending it again could give them two copies");
    expect(row.question_auto_answered_at).toBeNull();
  });

  it("a plain refusal is tried again however late it is", async () => {
    const cardId = await openPropertyCard("huh?", SCOOTER, "Walker", "does the westpeek.ventures preview link expire?");
    sent.length = 0;
    refuseSend = true;
    try {
      await runWebPropertyChangeCard(env, sweepCardFor(cardId, SCOOTER), fixedClassifier("QUESTION_NEEDS_REPLY"), neverReply, confidentAnswer(LONG_ANSWER));
    } finally {
      refuseSend = false;
    }
    await resendUnsentAnswers(env, hours(72));
    expect(sent.length).toBe(1);
    expect(await chiefTurns(cardId)).toBe(0);
    expect((await card(cardId))!.state).toBe("CANCELLED");
  });

  it("a card already waiting before 0369 moves to the one path: refused is sent, unsure goes to a person", async () => {
    const backfill = /INSERT OR IGNORE INTO unsent_answer[\s\S]*?;\n/.exec(readFileSync("migrations/0369_unsent_answer.sql", "utf8"))![0];
    const waitingCard = async (sentReason: string) => {
      const cardId = await openPropertyCard("huh?", SCOOTER, "Walker", "does the westpeek.ventures preview link expire?");
      await env.WP_OS_DB.prepare(`UPDATE work_card SET state = 'BLOCKED', block_context = '{"wait":"ANSWER_NOT_SENT"}', block_who = 'SCOOTER', block_trying = 'Answer a question', block_stopped = 'The email did not go.', block_needed = 'Nothing from you.', block_actions_json = '[{"kind":"reply"}]' WHERE id = ?1`).bind(cardId).run();
      await appendEvent(env, { eventType: "work_card.question_answer_unsent", actorType: "ai_employee", actorId: "aie_porter", objectType: "work_card", objectId: cardId, firmScope: "west-peek", payload: { question: "does it expire?", answer: `KEPT ${cardId}`, employee: "Porter", employee_id: "aie_porter", reason: "r", ai_run_id: null, sent_reason: sentReason } });
      return cardId;
    };
    const refused = await waitingCard("resend rejected the send (HTTP 403)");
    const unsure = await waitingCard("resend rejected the send (HTTP 503)");
    await env.WP_OS_DB.prepare(backfill).run();
    sent.length = 0;
    await resendUnsentAnswers(env, hours(1));
    expect(sent.length).toBe(1);
    expect(sent[0]!.text).toContain(`KEPT ${refused}`);
    expect((await card(refused))!.state).toBe("CANCELLED");
    expect(await chiefTurns(unsure)).toBe(1);
  });

  // The card's finish fails inside the database, as a run dying between the record and the finish would leave it.
  // Cards opened above are aged first, so the hourly loop guard does not count them against these two.
  const ageCards = () => env.WP_OS_DB.prepare("UPDATE work_card SET created_at = strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '-2 hours')").run();
  const failCardFinish = (cardId: string) =>
    env.WP_OS_DB.prepare(`CREATE TRIGGER test_finish_dies BEFORE UPDATE ON work_card WHEN NEW.state = 'CANCELLED' AND NEW.id = '${cardId}' BEGIN SELECT RAISE(ABORT, 'the run died here'); END`).run();
  const finishWorksAgain = () => env.WP_OS_DB.prepare("DROP TRIGGER IF EXISTS test_finish_dies").run();

  it("a retried answer that went, on a run that dies before the card finishes, is finished by the next sweep with the same key", async () => {
    await ageCards();
    const cardId = await openPropertyCard("huh?", SCOOTER, "Walker", "does the westpeek.ventures preview link expire?");
    refuseSend = true;
    try {
      await runWebPropertyChangeCard(env, sweepCardFor(cardId, SCOOTER), fixedClassifier("QUESTION_NEEDS_REPLY"), neverReply, confidentAnswer(LONG_ANSWER));
    } finally {
      refuseSend = false;
    }
    sent.length = 0;
    const hours = (n: number) => new Date(Date.now() + n * 3_600_000);
    await failCardFinish(cardId);
    try {
      await resendUnsentAnswers(env, hours(2));
    } finally {
      await finishWorksAgain();
    }
    expect(sent.length).toBe(1);
    // Neither half is recorded without the other.
    expect((await card(cardId))!.state).toBe("BLOCKED");
    expect((await owedFor(cardId))!.closed_at).toBeNull();

    await resendUnsentAnswers(env, hours(12));
    const row = (await card(cardId))!;
    expect(row.state).toBe("CANCELLED");
    expect(row.question_auto_answered_at).not.toBeNull();
    expect((await owedFor(cardId))!.closed_at).not.toBeNull();
    expect((await eventsFor(cardId, "work_card.question_auto_answered")).length).toBe(1);
    // The same key and the same message: the provider sends it once.
    expect(sent.length).toBe(2);
    expect(sent[1]!.key).toBe(sent[0]!.key);
    expect(sent[1]!.raw).toBe(sent[0]!.raw);
  });

  it("a first send that went, on a run that dies before the card finishes, is finished by the rerun without a second answer", async () => {
    await ageCards();
    const cardId = await openPropertyCard("huh?", SCOOTER, "Walker", "does the westpeek.ventures preview link expire?");
    sent.length = 0;
    await failCardFinish(cardId);
    try {
      await runWebPropertyChangeCard(env, sweepCardFor(cardId, SCOOTER), fixedClassifier("QUESTION_NEEDS_REPLY"), neverReply, confidentAnswer(LONG_ANSWER)).catch(() => undefined);
    } finally {
      await finishWorksAgain();
    }
    expect(sent.length).toBe(1);
    expect((await card(cardId))!.state).not.toBe("CANCELLED");
    expect((await owedFor(cardId))!.closed_at).toBeNull();

    await runWebPropertyChangeCard(env, sweepCardFor(cardId, SCOOTER), fixedClassifier("QUESTION_NEEDS_REPLY"), neverReply, confidentAnswer("A SECOND, DIFFERENT ANSWER."));
    expect((await card(cardId))!.state).toBe("CANCELLED");
    expect((await owedFor(cardId))!.closed_at).not.toBeNull();
    expect((await eventsFor(cardId, "work_card.question_auto_answered")).length).toBe(1);
    expect(sent.length).toBe(2);
    expect(sent[1]!.key).toBe(sent[0]!.key);
    expect(sent[1]!.raw).toBe(sent[0]!.raw);
  });

  it("an answer with no partner address to go to stays open for a person, and nothing promises to send it again", async () => {
    const cardId = await openPropertyCard("huh?", SCOOTER, "Walker", "does the westpeek.ventures preview link expire?");
    await env.WP_OS_DB.prepare("UPDATE work_card SET requested_by_email = NULL WHERE id = ?1").bind(cardId).run();
    sent.length = 0;
    const out = await runWebPropertyChangeCard(env, sweepCardFor(cardId, SCOOTER), fixedClassifier("QUESTION_NEEDS_REPLY"), neverReply, confidentAnswer(LONG_ANSWER));
    expect(out.answerOwed).toBeUndefined();
    const row = (await card(cardId))!;
    expect(row.state).toBe("BLOCKED");
    expect(row.question_auto_answered_at).toBeNull();
    expect(row.block_context).toBeNull();
    expect(String(row.block_needed)).toContain("no partner address");
    expect(String(row.block_needed)).not.toContain("sent again");
    // The whole answer is kept for whoever passes it on.
    expect(String((await eventsFor(cardId, "work_card.question_answer_unsent"))[0]!.payload_json)).toContain("THE-END-OF-THE-ANSWER.");
    expect(sent).toEqual([]);
  });

  it("the sweep sends no stop notice for an answer it still owes: the answer is what he gets", async () => {
    const cardId = await openPropertyCard("huh?", SCOOTER, "Walker", "does the westpeek.ventures preview link expire?");
    await env.WP_OS_DB.prepare("UPDATE work_card SET lease_until = '2099-01-01T00:00:00.000Z' WHERE id <> ?1 AND lease_until IS NULL AND state IN ('OPEN','IN_PROGRESS')").bind(cardId).run();
    sent.length = 0;
    try {
      await sweepOnce(env, new Date(), {
        webPropertyChange: async (e, c) => {
          // The answer's send fails; mail is back by the time the sweep writes its outcome.
          refuseSend = true;
          try {
            return await runWebPropertyChangeCard(e, c, fixedClassifier("QUESTION_NEEDS_REPLY"), neverReply, confidentAnswer(LONG_ANSWER));
          } finally {
            refuseSend = false;
          }
        },
      });
    } finally {
      await env.WP_OS_DB.prepare("UPDATE work_card SET lease_until = NULL WHERE lease_until = '2099-01-01T00:00:00.000Z'").run();
    }
    expect((await card(cardId))!.state).toBe("BLOCKED");
    expect(sent.filter((s) => s.to === SCOOTER)).toEqual([]);
  });

  it("with the firm-wide dial explicitly OFF and the card's own tick unset, a CONFIDENT answer sends straight to the partner", async () => {
    // `email_preview_preference` is append-only/versioned (0228: UPDATE and DELETE are both
    // rejected by trigger) — the same shape `mp_home_preference` uses. A new version is how the
    // dial is ever moved, in tests exactly as in production. 0258 already wrote a version (OFF), so
    // this writes the NEXT one — an explicit OFF on top of the shipped OFF must still send.
    await env.WP_OS_DB.prepare(
      "INSERT INTO email_preview_preference (id, version_no, preview_all_partner_emails, set_by, firm_scope) SELECT 'epp_test_off', COALESCE(MAX(version_no), 0) + 1, 0, 'fu_sequoia_taylor', 'west-peek' FROM email_preview_preference WHERE firm_scope = 'west-peek'",
    ).run();
    const cardId = await openPropertyCard("huh?", SCOOTER, "Walker", "does the westpeek.ventures preview link expire?");
    sent.length = 0;
    const out = await runWebPropertyChangeCard(
      env,
      sweepCardFor(cardId, SCOOTER),
      fixedClassifier("QUESTION_NEEDS_REPLY", "a plain question about how previews work"),
      neverReply,
      confidentAnswer("No — a Cloudflare Pages preview link stays live for as long as the branch does."),
    );
    expect(out.questionAnswered).toBe(true);

    const row = (await card(cardId))!;
    expect(row.state).toBe("CANCELLED");
    expect(row.question_auto_answered_at).not.toBeNull();

    // THE ASSERTION THAT MATTERS: once she has turned tailing off, the answer reaches the
    // partner directly — the whole point of the dial being hers to flip (Addendum 8).
    expect(sent.length).toBe(1);
    expect(sent[0]!.to).toBe(SCOOTER);
    expect(sent[0]!.subject.startsWith("Porter: ")).toBe(true);
    expect(sent[0]!.text).toContain("Cloudflare Pages preview link stays live");

    const answered = await eventsFor(cardId, "work_card.question_auto_answered");
    expect(answered.length).toBe(1);
    const payload = JSON.parse(answered[0]!.payload_json) as { employee: string; sent: boolean };
    expect(payload.sent).toBe(true);
  });

  it("a wrong-answer-sent-instead-of-escalated regression would be caught: a confident answer with no answer text is treated as not confident", async () => {
    const cardId = await openPropertyCard("huh?", SCOOTER, "Walker", "what happens if the build fails twice?");
    sent.length = 0;
    // Simulates a malformed model reply — CONFIDENT: yes but nothing to actually send.
    const malformed: QuestionAnswerer = async () => ({ confident: true, answer: "", reason: "malformed", aiRunId: null });
    const out = await runWebPropertyChangeCard(
      env,
      sweepCardFor(cardId, SCOOTER),
      fixedClassifier("QUESTION_NEEDS_REPLY", "a plain question"),
      neverReply,
      malformed,
    );
    expect(out.questionAnswered ?? false).toBe(false);
    expect(out.blocked).toBe(true);
    expect(sent.length).toBe(0);
    const row = (await card(cardId))!;
    expect(row.state).toBe("BLOCKED");
    expect(row.question_auto_answered_at).toBeNull();
  });

  it("respects the firm-wide preview dial (0228) when explicitly moved back to ON, not just its zero-row default: even a confident answer is filed for approval rather than sent straight out", async () => {
    // The next version — 0258 and the previous test already wrote OFF versions, and the table
    // rejects UPDATE/DELETE, so moving the dial back to ON is a new version, exactly as production
    // does it.
    await env.WP_OS_DB.prepare(
      "INSERT INTO email_preview_preference (id, version_no, preview_all_partner_emails, set_by, firm_scope) SELECT 'epp_test_on', COALESCE(MAX(version_no), 0) + 1, 1, 'fu_sequoia_taylor', 'west-peek' FROM email_preview_preference WHERE firm_scope = 'west-peek'",
    ).run();
    const cardId = await openPropertyCard("huh?", SCOOTER, "Walker", "is the tagline change already live?");
    sent.length = 0;
    const out = await runWebPropertyChangeCard(
      env,
      sweepCardFor(cardId, SCOOTER),
      fixedClassifier("QUESTION_NEEDS_REPLY", "a plain question about status"),
      neverReply,
      confidentAnswer("Not yet — it ships with the next build."),
    );
    expect(out.questionAnswered).toBe(true);
    // THE ASSERTION THAT MATTERS: the dial gated it — nothing sent straight to the partner. (The
    // one send this tick produces is `filePreview`'s own notice to her that something is waiting.)
    expect(sent.filter((s) => s.to === SCOOTER)).toEqual([]);
    const previews = await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM preview_approval WHERE work_card_id = ?1").bind(cardId).first<{ n: number }>();
    expect(previews?.n ?? 0).toBe(1);
    const row = (await card(cardId))!;
    expect(row.state).toBe("CANCELLED");
    expect(row.question_auto_answered_at).not.toBeNull();
    // Waiting for approval is not a failed send, and the record says which.
    expect(String(row.description)).toContain("has an answer to your question waiting for approval before it is emailed");
    expect(String(row.description)).not.toContain("no email went");
    expect(out.detail).toContain("waiting for approval before it is emailed");
    const filed = JSON.parse((await eventsFor(cardId, "work_card.question_auto_answered"))[0]!.payload_json) as { waiting_for_approval?: boolean; sent: boolean };
    expect(filed).toMatchObject({ waiting_for_approval: true, sent: false });
    const payload = JSON.parse((await eventsFor(cardId, "work_card.question_auto_answered"))[0]!.payload_json) as { sent: boolean; waiting_for_approval?: boolean };
    expect(payload).toMatchObject({ sent: false, waiting_for_approval: true });
  });
});

describe("parseQuestionAnswer — the bias toward not confident", () => {
  it("reads a clean confident answer", () => {
    const out = parseQuestionAnswer(questionAnswer({ confident: true, answer: "The preview link stays live indefinitely.", reason: "Documented in the build script." }));
    expect(out.confident).toBe(true);
    expect(out.answer).toBe("The preview link stays live indefinitely.");
  });

  it("reads CONFIDENT: no as not confident, with the reason kept", () => {
    const out = parseQuestionAnswer(questionAnswer({ confident: false, reason: "I don't actually know this one." }));
    expect(out.confident).toBe(false);
    expect(out.answer).toBeNull();
    expect(out.reason).toContain("don't actually know");
  });

  it("defaults to not confident on garbled, empty or unparseable output — the ambiguous case", () => {
    expect(parseQuestionAnswer("").confident).toBe(false);
    expect(parseQuestionAnswer(null).confident).toBe(false);
    expect(parseQuestionAnswer("I'm honestly not sure how to answer this one.").confident).toBe(false);
    expect(parseQuestionAnswer('[mock-local abc123] Deterministic local draft for purpose "x". No data left this system.').confident).toBe(false);
  });

  it("tells 'the model read it as not asking where it stands' from 'nothing was read', and only the second falls back to words", () => {
    expect(parseQuestionAnswer(questionAnswer({ confident: false, asks_where_it_stands: false })).asksWhereItStands).toBe(false);
    expect(parseQuestionAnswer("").asksWhereItStands).toBeUndefined();
    for (const q of ["Do you know for certain where I can see it?", "where the dashboard is?", "is it live yet?"]) expect(asksWhereItStands(q), q).toBe(true);
    expect(asksWhereItStands("How would you recognise a returning visitor?")).toBe(false);
  });

  it("treats a confident answer with no answer text as not confident", () => {
    const out = parseQuestionAnswer(questionAnswer({ confident: true, answer: "", reason: "forgot to write one" }));
    expect(out.confident).toBe(false);
    expect(out.answer).toBeNull();
  });
});

// ── Addendum 11 / 11.1: the chiefs of staff banter back, judgement-guided ────────────────────────

describe("the sender's own chief of staff banters back", () => {
  it("Walker replies to Scooter's banter, in his own voice, and the send bypasses preview_approval entirely", async () => {
    const cardId = await openPropertyCard("banter", SCOOTER, "Walker", "lol true, we're all one team here");
    let seenVoice = "";
    let seenEmployee = "";
    const capturing: BanterReplyGenerator = async (_e, input) => {
      seenVoice = input.voice;
      seenEmployee = input.employeeName;
      return { shouldReply: true, line: "Ha, fair — back to it.", aiRunId: null };
    };
    sent.length = 0;
    await runWebPropertyChangeCard(env, sweepCardFor(cardId, SCOOTER), fixedClassifier("BANTER_NO_ACTION"), capturing);

    expect(seenEmployee).toBe("Walker");
    expect(seenVoice).toBe(EMPLOYEE_PERSONAS.find((p) => p.name === "Walker")!.voice);

    // Sent, in Walker's name, from the house format's own subject convention.
    expect(sent.length).toBe(1);
    expect(sent[0]!.subject.startsWith("Walker: ")).toBe(true);
    expect(sent[0]!.to).toBe(SCOOTER);

    // THE ASSERTION THAT MATTERS: no preview_approval PENDING row for this send.
    const previews = await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM preview_approval WHERE work_card_id = ?1").bind(cardId).first<{ n: number }>();
    expect(previews?.n ?? 0).toBe(0);
  });

  it("Wren replies to Sequoia's banter, with the scoped sarcasm exception on, and Walker's tone is untouched", async () => {
    const scooterCard = await openPropertyCard("banter", SCOOTER, "Walker", "haha nice one");
    let walkerSarcastic: boolean | null = null;
    await runWebPropertyChangeCard(env, sweepCardFor(scooterCard, SCOOTER), fixedClassifier("BANTER_NO_ACTION"), async (_e, input) => {
      walkerSarcastic = input.sarcastic;
      return { shouldReply: true, line: "noted", aiRunId: null };
    });
    expect(walkerSarcastic).toBe(false);

    const sequoiaCard = await openPropertyCard("banter", SEQUOIA, "Wren", "you know it :)");
    let wrenSarcastic: boolean | null = null;
    let wrenVoice = "";
    await runWebPropertyChangeCard(env, sweepCardFor(sequoiaCard, SEQUOIA), fixedClassifier("BANTER_NO_ACTION"), async (_e, input) => {
      wrenSarcastic = input.sarcastic;
      wrenVoice = input.voice;
      return { shouldReply: true, line: "sure, whatever you say", aiRunId: null };
    });
    expect(wrenSarcastic).toBe(true);
    // Her core voice is untouched — the sarcasm is a prompt-time exception, not a rewrite of it.
    expect(wrenVoice).toBe(EMPLOYEE_PERSONAS.find((p) => p.name === "Wren")!.voice);
  });

  it("a model that decides to let it go quiet sends nothing, and records why", async () => {
    const cardId = await openPropertyCard("banter", SCOOTER, "Walker", "😂😂😂");
    sent.length = 0; // Clear the door's own RECEIVED note — this test is about the banter reply only.
    await runWebPropertyChangeCard(env, sweepCardFor(cardId, SCOOTER), fixedClassifier("BANTER_NO_ACTION"), neverReply);
    expect(sent.length).toBe(0);
    const events = await eventsFor(cardId, "work_card.banter_reply_skipped");
    expect(events.length).toBe(1);
  });
});

describe("recentBanterContext — the deterministic fact a real work item resets", () => {
  it("says so when there is no history at all", async () => {
    const text = await recentBanterContext(env, { firmScope: "west-peek", senderEmail: "nobody-yet@westpeek.ventures", excludeCardId: "wc_none" });
    expect(text).toContain("first message on record");
  });

  it("reports a clean slate right after a real (non-banter) card — the reset", async () => {
    const sender = "reset-check@westpeek.ventures";
    await env.WP_OS_DB.prepare(
      "INSERT INTO work_card (id, title, kind, state, created_by, requested_by_email, firm_scope, auto_resolution) VALUES ('wc_reset_real', 'a real one', ?1, 'OPEN', 'system', ?2, 'west-peek', NULL)",
    )
      .bind(WEB_PROPERTY_CHANGE_KIND, sender)
      .run();
    const text = await recentBanterContext(env, { firmScope: "west-peek", senderEmail: sender, excludeCardId: "wc_reset_check" });
    expect(text).toContain("clean slate");
  });

  it("counts consecutive banter cards in a row, deterministically — this IS the fact pacing is guided by", async () => {
    const sender = "streak-check@westpeek.ventures";
    const base = Date.now();
    for (let i = 0; i < 3; i++) {
      await env.WP_OS_DB.prepare(
        "INSERT INTO work_card (id, title, kind, state, created_by, requested_by_email, firm_scope, auto_resolution, created_at) VALUES (?1, 'banter', ?2, 'CANCELLED', 'system', ?3, 'west-peek', 'NO_ACTION_NEEDED', ?4)",
      )
        .bind(`wc_streak_${i}`, WEB_PROPERTY_CHANGE_KIND, sender, new Date(base + i * 1000).toISOString())
        .run();
    }
    const text = await recentBanterContext(env, { firmScope: "west-peek", senderEmail: sender, excludeCardId: "wc_streak_check" });
    expect(text).toContain("3 messages");
    expect(text).toContain("in a row");
  });
});

// ── Addendum 10: the stowed section and its 30-day purge ─────────────────────────────────────────

describe("Record's Stowed filter", () => {
  it("excludes a stowed card from ALL/DONE/CANCELLED and surfaces it only under its own named STOWED filter", async () => {
    const cardId = await openPropertyCard("stow me", SCOOTER, "Walker", "sounds good, thanks!");
    await runWebPropertyChangeCard(env, sweepCardFor(cardId, SCOOTER), fixedClassifier("BANTER_NO_ACTION"), neverReply);

    const all = await handleRequest(new Request("https://test.local/api/work-cards/record?limit=200", { headers: { "x-wpos-dev-user": SCOOTER } }), env);
    const allBody = (await all.json()) as { rows: Array<{ id: string }> };
    expect(allBody.rows.some((r) => r.id === cardId)).toBe(false);

    const dropped = await handleRequest(new Request("https://test.local/api/work-cards/record?state=CANCELLED&limit=200", { headers: { "x-wpos-dev-user": SCOOTER } }), env);
    const droppedBody = (await dropped.json()) as { rows: Array<{ id: string }> };
    expect(droppedBody.rows.some((r) => r.id === cardId), "a stowed card is not a Drop").toBe(false);

    const stowed = await handleRequest(new Request("https://test.local/api/work-cards/record?state=STOWED&limit=200", { headers: { "x-wpos-dev-user": SCOOTER } }), env);
    expect(stowed.status).toBe(200);
    const stowedBody = (await stowed.json()) as { rows: Array<{ id: string; auto_resolution: string | null }> };
    const row = stowedBody.rows.find((r) => r.id === cardId);
    expect(row, "the stowed card is reachable under its own named filter").toBeTruthy();
    expect(row!.auto_resolution).toBe("NO_ACTION_NEEDED");
  });
});

describe("the 30-day purge", () => {
  it("purges only NO_ACTION_NEEDED cards past 30 days, deletes their stored raw email, keeps event_record, and leaves a reopened card alone", async () => {
    const now = new Date("2026-10-22T09:20:00.000Z");
    const old = new Date(now.getTime() - 31 * 24 * 3600_000).toISOString();
    const recent = new Date(now.getTime() - 5 * 24 * 3600_000).toISOString();

    // A. Old enough, still stowed — must be purged, blob and all.
    await env.WP_OS_DB.prepare(
      "INSERT INTO work_card (id, title, kind, state, created_by, firm_scope, auto_resolution, created_at, updated_at) VALUES ('wc_purge_old', 'old banter', ?1, 'CANCELLED', 'system', 'west-peek', 'NO_ACTION_NEEDED', ?2, ?2)",
    )
      .bind(WEB_PROPERTY_CHANGE_KIND, old)
      .run();
    await env.WP_OS_DB.prepare(
      "INSERT INTO inbound_message (id, message_id, r2_key, from_address, received_at, work_card_id, firm_scope) VALUES ('inm_purge_old', 'msg-old', 'inbound-email/old.eml', 'someone@x.com', ?1, 'wc_purge_old', 'west-peek')",
    )
      .bind(old)
      .run();
    await bucket.put("inbound-email/old.eml", "raw message");
    const { appendEvent } = await import("../src/worker/events");
    await appendEvent(env, {
      eventType: "work_card.auto_resolved_no_action",
      actorType: "ai_employee",
      actorId: "aie_porter",
      objectType: "work_card",
      objectId: "wc_purge_old",
      firmScope: "west-peek",
      payload: { reason: "pure banter" },
    });

    // B. Old, but not stowed at all — real finished work must never be purged.
    await env.WP_OS_DB.prepare(
      "INSERT INTO work_card (id, title, kind, state, created_by, firm_scope, auto_resolution, created_at, updated_at) VALUES ('wc_purge_real', 'real finished work', ?1, 'DONE', 'system', 'west-peek', NULL, ?2, ?2)",
    )
      .bind(WEB_PROPERTY_CHANGE_KIND, old)
      .run();

    // C. Old and stowed, but REOPENED — a dispute within the window must exclude it from the purge.
    await env.WP_OS_DB.prepare(
      "INSERT INTO work_card (id, title, kind, state, created_by, firm_scope, auto_resolution, created_at, updated_at) VALUES ('wc_purge_reopened', 'reopened banter', ?1, 'OPEN', 'system', 'west-peek', 'NO_ACTION_NEEDED', ?2, ?2)",
    )
      .bind(WEB_PROPERTY_CHANGE_KIND, old)
      .run();

    // D. Stowed, but still inside the 30-day window — must survive this run.
    await env.WP_OS_DB.prepare(
      "INSERT INTO work_card (id, title, kind, state, created_by, firm_scope, auto_resolution, created_at, updated_at) VALUES ('wc_purge_recent', 'recent banter', ?1, 'CANCELLED', 'system', 'west-peek', 'NO_ACTION_NEEDED', ?2, ?2)",
    )
      .bind(WEB_PROPERTY_CHANGE_KIND, recent)
      .run();

    const out = await purgeNoActionCards(env, now);
    expect(out.purged).toEqual(["wc_purge_old"]);
    expect(out.blobFailures).toEqual([]);
    expect(out.kept).toEqual([]);

    expect(await card("wc_purge_old")).toBeNull();
    expect(bucket.deletes).toContain("inbound-email/old.eml");
    const inm = await env.WP_OS_DB.prepare("SELECT id FROM inbound_message WHERE id = 'inm_purge_old'").first();
    expect(inm).toBeNull();

    // event_record is NEVER touched — the permanent trace survives the card.
    const survivingEvents = await eventsFor("wc_purge_old", "work_card.auto_resolved_no_action");
    expect(survivingEvents.length).toBe(1);
    const purgedEvent = await eventsFor("wc_purge_old", "work_card.no_action_purged");
    expect(purgedEvent.length).toBe(1);

    // Untouched controls.
    expect(await card("wc_purge_real")).not.toBeNull();
    expect(await card("wc_purge_reopened")).not.toBeNull();
    expect(await card("wc_purge_recent")).not.toBeNull();
  });
});

describe("the 30-day purge keeps every promise (eng sweep, 22 Nov 2026)", () => {
  const NOW = new Date("2026-12-30T09:00:00.000Z");
  const OLD = new Date(NOW.getTime() - 40 * 24 * 3600_000).toISOString();
  const INSIDE = new Date(NOW.getTime() - 3 * 24 * 3600_000).toISOString();

  async function stowed(id: string, opts: { created?: string; updated?: string; merged?: string } = {}): Promise<void> {
    await env.WP_OS_DB.prepare(
      "INSERT INTO work_card (id, title, kind, state, created_by, firm_scope, auto_resolution, created_at, updated_at, merged_into_card_id) VALUES (?1, 'banter', ?2, 'CANCELLED', 'system', 'west-peek', 'NO_ACTION_NEEDED', ?3, ?4, ?5)",
    )
      .bind(id, WEB_PROPERTY_CHANGE_KIND, opts.created ?? OLD, opts.updated ?? OLD, opts.merged ?? null)
      .run();
  }
  async function message(id: string, cardId: string, receivedAt: string): Promise<string> {
    const key = `inbound-email/${id}.eml`;
    await env.WP_OS_DB.prepare("INSERT INTO inbound_message (id, message_id, r2_key, from_address, received_at, work_card_id, firm_scope) VALUES (?1, ?2, ?3, 'someone@x.com', ?4, ?5, 'west-peek')")
      .bind(id, `msg-${id}`, key, receivedAt, cardId)
      .run();
    await bucket.put(key, "raw message");
    return key;
  }
  const exists = async (table: string, col: string, id: string) => (await env.WP_OS_DB.prepare(`SELECT 1 AS x FROM ${table} WHERE ${col} = ?1`).bind(id).first()) !== null;

  it("purges a REAL banter card the door opened: its received note and property row go with it in one batch", async () => {
    const cardId = await openPropertyCard("real banter to purge", SCOOTER, "Walker", "sounds good, thanks!");
    await runWebPropertyChangeCard(env, sweepCardFor(cardId, SCOOTER), fixedClassifier("BANTER_NO_ACTION"), neverReply);
    expect(await exists("work_card_notice", "work_card_id", cardId), "the door wrote its RECEIVED note").toBe(true);
    await env.WP_OS_DB.prepare("UPDATE work_card SET updated_at = ?2 WHERE id = ?1").bind(cardId, OLD).run();
    // What a real model classification and the banter reply leave behind (a fake classifier writes neither).
    await env.WP_OS_DB.prepare(
      `INSERT INTO ai_run (id, purpose, actor_type, actor_id, sensitivity, privacy_mode, cost_mode, provider_id, model, status, input_hash, trace_id, firm_scope)
       VALUES ('air_pk_real', 'classify', 'SYSTEM', 'porter', 'PUBLIC', 'STANDARD', 'NORMAL', 'prov_free_search', 'free-search/grounded', 'COMPLETED', 'h', 'air_pk_real', 'west-peek')`,
    ).run();
    await env.WP_OS_DB.prepare("INSERT INTO ai_run_attribution (ai_run_id, work_card_id) VALUES ('air_pk_real', ?1)").bind(cardId).run();
    await env.WP_OS_DB.prepare("INSERT INTO email_thread (token, object_type, object_id, to_address, subject) VALUES ('wpt_pk_real', 'work_card', ?1, 'scooter@x.com', 'Got it')").bind(cardId).run();
    const out = await purgeNoActionCards(env, NOW);
    expect(out.kept).toEqual([]);
    expect(out.purged).toContain(cardId);
    expect(await exists("email_thread", "token", "wpt_pk_real"), "a later reply reaches the door as a new email").toBe(false);
    const attr = await env.WP_OS_DB.prepare("SELECT work_card_id FROM ai_run_attribution WHERE ai_run_id = 'air_pk_real'").first<{ work_card_id: string | null }>();
    expect(attr, "spend history is kept").not.toBeNull();
    expect(attr!.work_card_id).toBeNull();
    expect(await card(cardId)).toBeNull();
    expect(await exists("work_card_notice", "work_card_id", cardId)).toBe(false);
    expect(await exists("web_property_change", "work_card_id", cardId)).toBe(false);
    expect((await eventsFor(cardId, "work_card.no_action_purged")).length).toBe(1);
  });

  it("data loss: never takes a card a person moved, a merged card, one with a message inside the window, or one stowed recently", async () => {
    // Put back, worked, then dropped: still carries the flag, but a person moved it.
    await stowed("wc_pk_disputed");
    const { appendEvent } = await import("../src/worker/events");
    await appendEvent(env, { eventType: "work_card.state_changed", actorType: "firm_user", actorId: "fu_x", objectType: "work_card", objectId: "wc_pk_disputed", firmScope: "west-peek", payload: { from_state: "CANCELLED", to_state: "OPEN" } });
    const disputedKey = await message("inm_pk_disputed", "wc_pk_disputed", OLD);
    await env.WP_OS_DB.prepare("INSERT INTO work_card (id, title, kind, state, created_by, firm_scope) VALUES ('wc_pk_target', 'the card it was merged into', ?1, 'OPEN', 'system', 'west-peek')").bind(WEB_PROPERTY_CHANGE_KIND).run();
    await stowed("wc_pk_merged", { merged: "wc_pk_target" });
    await stowed("wc_pk_late_mail");
    const lateKey = await message("inm_pk_late", "wc_pk_late_mail", INSIDE);
    await stowed("wc_pk_recent_stow", { created: OLD, updated: INSIDE });
    const out = await purgeNoActionCards(env, NOW);
    for (const id of ["wc_pk_disputed", "wc_pk_merged", "wc_pk_late_mail", "wc_pk_recent_stow"]) {
      expect(out.purged, id).not.toContain(id);
      expect(await card(id), id).not.toBeNull();
    }
    expect(out.kept).toEqual([]);
    expect(bucket.store.has(disputedKey)).toBe(true);
    expect(bucket.store.has(lateKey)).toBe(true);
    expect(await exists("inbound_message", "id", "inm_pk_late")).toBe(true);
  });

  it("data loss: a card some other row still points at is left WHOLE (no blob, index or event lost) and never fails the run", async () => {
    await stowed("wc_pk_referenced");
    const key = await message("inm_pk_referenced", "wc_pk_referenced", OLD);
    await env.WP_OS_DB.prepare("INSERT INTO card_drive_file (id, work_card_id, file_id, url, title) VALUES ('cdf_pk', 'wc_pk_referenced', 'f1', 'https://drive.google.com/x', 'Doc')").run();
    const before = bucket.deletes.length;
    const out = await purgeNoActionCards(env, NOW);
    expect(out.purged).not.toContain("wc_pk_referenced");
    expect(out.kept.map((k) => k.cardId)).not.toContain("wc_pk_referenced");
    expect(await card("wc_pk_referenced")).not.toBeNull();
    expect(await exists("inbound_message", "id", "inm_pk_referenced")).toBe(true);
    expect(bucket.store.has(key)).toBe(true);
    expect(bucket.deletes.slice(before)).not.toContain(key);
    expect((await eventsFor("wc_pk_referenced", "work_card.no_action_purged")).length).toBe(0);
  });

  it("outage: a bucket that refuses a delete is a named leftover in the purge event; no bucket bound purges nothing", async () => {
    await stowed("wc_pk_bucket_down");
    const key = await message("inm_pk_bucket_down", "wc_pk_bucket_down", OLD);
    const refusing = { ...bucket, delete: async () => { throw new Error("R2 503"); } };
    const out = await purgeNoActionCards({ ...env, WP_OS_DOCUMENTS: refusing as never }, NOW);
    expect(out.blobFailures).toEqual([{ cardId: "wc_pk_bucket_down", r2Key: key, detail: "R2 503" }]);
    const ev = await eventsFor("wc_pk_bucket_down", "work_card.no_action_purged");
    expect(JSON.parse(ev[0]!.payload_json).r2_keys).toEqual([key]);

    await stowed("wc_pk_no_bucket");
    const key2 = await message("inm_pk_no_bucket", "wc_pk_no_bucket", OLD);
    const none = await purgeNoActionCards({ ...env, WP_OS_DOCUMENTS: undefined } as Env, NOW);
    expect(none.purged).toEqual([]);
    expect(none.kept.map((k) => k.cardId)).toContain("wc_pk_no_bucket");
    expect(await card("wc_pk_no_bucket")).not.toBeNull();
    expect(await exists("inbound_message", "id", "inm_pk_no_bucket")).toBe(true);
    expect(bucket.store.has(key2)).toBe(true);
  });

  it("abuse / data loss: a stored email another card reads (a re-read of a mis-stowed email) is never deleted", async () => {
    await stowed("wc_pk_shared_banter");
    const key = await message("inm_pk_shared", "wc_pk_shared_banter", OLD);
    // The re-read opened real card B, whose attachments are read out of the same stored email.
    await env.WP_OS_DB.prepare("INSERT INTO work_card (id, title, kind, state, created_by, firm_scope) VALUES ('wc_pk_shared_real', 'real work from the re-read', ?1, 'OPEN', 'system', 'west-peek')").bind(WEB_PROPERTY_CHANGE_KIND).run();
    await env.WP_OS_DB.prepare("INSERT INTO request_attachment (id, work_card_id, filename, media_type, bytes, eml_key, firm_scope, source) VALUES ('ratt_pk_shared', 'wc_pk_shared_real', 'plan.pdf', 'application/pdf', 10, ?1, 'west-peek', 'REQUEST')").bind(key).run();
    // And a re-read with no attachments at all: the reingest event alone is the dispute.
    await stowed("wc_pk_reread");
    const rereadKey = await message("inm_pk_reread", "wc_pk_reread", OLD);
    const { appendEvent } = await import("../src/worker/events");
    await appendEvent(env, { eventType: "inbound_email.reingested", actorType: "firm_user", actorId: "fu_x", objectType: "inbound_email", objectId: rereadKey, firmScope: "west-peek", payload: {} });
    const before = bucket.deletes.length;
    const out = await purgeNoActionCards(env, NOW);
    for (const id of ["wc_pk_shared_banter", "wc_pk_reread"]) {
      expect(out.purged, id).not.toContain(id);
      expect(await card(id), id).not.toBeNull();
    }
    expect(out.spared.map((s) => s.cardId)).toContain("wc_pk_shared_banter");
    expect(bucket.store.has(key)).toBe(true);
    expect(bucket.store.has(rereadKey)).toBe(true);
    expect(bucket.deletes.slice(before)).not.toContain(key);
    expect(await exists("inbound_message", "id", "inm_pk_shared")).toBe(true);
  });

  it("outage: a batch that fails (here, the event write) deletes nothing, writes no event, touches no blob, and names the card", async () => {
    await stowed("wc_pk_event_down");
    const key = await message("inm_pk_event_down", "wc_pk_event_down", OLD);
    const realDb = env.WP_OS_DB;
    const failingDb = new Proxy(realDb, {
      get(target, prop) {
        if (prop === "batch") return async () => { throw new Error("D1 unavailable: event_record insert failed"); };
        const v = Reflect.get(target, prop);
        return typeof v === "function" ? v.bind(target) : v;
      },
    });
    const before = bucket.deletes.length;
    const out = await purgeNoActionCards({ ...env, WP_OS_DB: failingDb } as Env, NOW);
    expect(out.purged).not.toContain("wc_pk_event_down");
    const kept = out.kept.find((k) => k.cardId === "wc_pk_event_down");
    expect(kept?.detail).toMatch(/inbound_message\.work_card_id/);
    expect(await card("wc_pk_event_down")).not.toBeNull();
    expect(await exists("inbound_message", "id", "inm_pk_event_down")).toBe(true);
    expect(bucket.store.has(key)).toBe(true);
    expect(bucket.deletes.slice(before)).toEqual([]);
    expect((await eventsFor("wc_pk_event_down", "work_card.no_action_purged")).length).toBe(0);
  });

  it("every foreign key to work_card is decided: purged with the card, detached, or keeps the card", async () => {
    const { PURGED_WITH_CARD, DETACHED_FROM_CARD, KEEPS_THE_CARD } = await import("../src/worker/services/noActionPurge");
    const tables = (await env.WP_OS_DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all<{ name: string }>()).results ?? [];
    const refs: string[] = [];
    for (const { name } of tables) {
      if (name.startsWith("sqlite_") || name.startsWith("_cf_") || name.startsWith("d1_")) continue;
      const fks = (await env.WP_OS_DB.prepare(`SELECT "table" AS t, "from" AS c FROM pragma_foreign_key_list('${name}')`).all<{ t: string; c: string }>()).results ?? [];
      for (const fk of fks) if (fk.t === "work_card") refs.push(`${name}.${fk.c}`);
    }
    expect(refs.length).toBeGreaterThan(20);
    const decided = [...PURGED_WITH_CARD, ...DETACHED_FROM_CARD, ...KEEPS_THE_CARD].map(([t, c]) => `${t}.${c}`);
    expect([...decided].sort()).toEqual([...new Set(refs)].sort());
  });

  it("abuse: a sender's banter card never takes another card's message or blob, even from the same address", async () => {
    await stowed("wc_pk_abuse_banter");
    await message("inm_pk_abuse_banter", "wc_pk_abuse_banter", OLD);
    await env.WP_OS_DB.prepare("INSERT INTO work_card (id, title, kind, state, created_by, firm_scope, created_at, updated_at) VALUES ('wc_pk_abuse_real', 'real work', ?1, 'DONE', 'system', 'west-peek', ?2, ?2)").bind(WEB_PROPERTY_CHANGE_KIND, OLD).run();
    const realKey = await message("inm_pk_abuse_real", "wc_pk_abuse_real", OLD);
    const out = await purgeNoActionCards(env, NOW);
    expect(out.purged).toContain("wc_pk_abuse_banter");
    expect(await exists("inbound_message", "id", "inm_pk_abuse_real")).toBe(true);
    expect(bucket.store.has(realKey)).toBe(true);
  });
});
