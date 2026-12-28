import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { startThread, steerFromReply } from "../src/worker/services/emailThread";
import { threadReference } from "../src/shared/email/thread";
import { containsGenuineQuestion } from "../src/shared/intake/genuineQuestion";
import { INTAKE_MAILBOX } from "../src/shared/intake/emailTriggers";
import type { QuestionAnswerer } from "../src/worker/services/questionRouting";
import type { ReplyIntent, ReplyIntentReader } from "../src/worker/services/replyIntent";

/**
 * A REPLY THAT LANDS ON A CARD THAT IS ALREADY DONE (22 Sep 2026).
 *
 * THE REAL INCIDENT. Scooter replied to Walker's weekly hire-search deliverable — a DONE card,
 * `PRODUCTIONS_HIRE_SEARCH` — with two things in one message: a genuine QUESTION ("What's her
 * email, do you have it, this first candidate?") and a steering INSTRUCTION ("broaden future
 * searches to prefer candidates with a music background"). A historical mail-parsing bug lost his
 * words that day (fixed separately); tracing what the CURRENT system does with a reply like his
 * found a second, still-open bug: `steerFromReply`'s two branches assumed the card was still being
 * worked — `BLOCKED` (answer it) or `OPEN`/`IN_PROGRESS` (leave a note the next step reads). A DONE
 * card is neither. The steering half correctly reached `work_steer` either way (it always has,
 * unconditionally, keyed by kind rather than by card). The question half went nowhere: no error, no
 * card, nothing a person would ever see.
 *
 * THIS FILE PROVES THE THREE SHAPES THE BRIEF NAMES, DISTINCTLY: pure steering (unchanged, existing
 * behaviour, no note or notice), a genuine question alone (escalated — surfaced, never silent), and
 * both in the same message at once (Scooter's exact case: filed AND surfaced, not one or the other).
 */

let t: TestDb;
let env: Env;

const SCOOTER_FROM = "Scooter Taylor <scooter@westpeek.ventures>";
const GOOD_AUTH =
  "mx.cloudflare.net; spf=pass smtp.mailfrom=scooter@westpeek.ventures; dkim=pass header.d=westpeek.ventures; dmarc=none";

/** A reply exactly as Gmail writes one: the new words, then the attribution line, then the quote. */
function gmailReply(written: string, quotedOriginal: string, subject: string): string {
  return [
    "From: Scooter Taylor <scooter@westpeek.ventures>",
    `To: ${INTAKE_MAILBOX}`,
    `Subject: Re: ${subject}`,
    "",
    written,
    "",
    "On Mon, 21 Sep 2026 at 10:02, Walker <walker@joinwestpeek.com> wrote:",
    ...quotedOriginal.split("\n").map((l) => `> ${l}`),
  ].join("\n");
}

async function doneCard(id: string, title: string, kind: string): Promise<void> {
  await env.WP_OS_DB.prepare(
    `INSERT INTO work_card
       (id, title, description, kind, owner_type, owner_id, state, priority, privacy_label, firm_scope, requested_by_email, created_by)
     VALUES (?1, ?2, 'x', ?3, 'AI', 'aie_walker', 'DONE', 'NORMAL', 'INTERNAL', 'west-peek', 'scooter@westpeek.ventures', 'test')`,
  )
    .bind(id, title, kind)
    .run();
}

async function noteFor(cardId: string): Promise<Array<{ body: string }>> {
  return (
    await env.WP_OS_DB.prepare("SELECT body FROM work_card_note WHERE work_card_id = ?1 ORDER BY created_at").bind(cardId).all<{ body: string }>()
  ).results ?? [];
}

async function steerRowsFor(kind: string): Promise<Array<{ body: string }>> {
  return (
    await env.WP_OS_DB.prepare("SELECT body FROM work_steer WHERE card_kind = ?1 ORDER BY created_at").bind(kind).all<{ body: string }>()
  ).results ?? [];
}

async function notificationsFor(cardId: string): Promise<Array<{ title: string; body: string }>> {
  return (
    await env.WP_OS_DB.prepare("SELECT title, body FROM notification WHERE object_id = ?1 ORDER BY created_at").bind(cardId).all<{ title: string; body: string }>()
  ).results ?? [];
}

const sent: Array<{ to: string; subject: string; text: string }> = [];
/** True for the one test where the mail door refuses the send. */
let refuseSend = false;

beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db, {
    WP_OS_AI_EMAIL_PARTNERS: "enabled",
    WP_OS_EMAIL_SEND: "enabled",
    RESEND_API_KEY: "re_test_not_a_real_key",
    WP_OS_EMAIL_FROM: "os@westpeek.ventures",
  } as Partial<Env>);
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).includes("api.resend.com")) {
      const body = JSON.parse(String(init?.body)) as { to: string[]; subject: string; text: string };
      if (refuseSend) return new Response(JSON.stringify({ message: "stand-in refusal" }), { status: 500 });
      sent.push({ to: body.to[0]!, subject: body.subject, text: body.text });
      return new Response(JSON.stringify({ id: `re_${sent.length}` }), { status: 200 });
    }
    throw new Error(`unexpected fetch in test: ${String(url)}`);
  });
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await disposeTestDb(t);
});

describe("containsGenuineQuestion — biased toward yes, never a silent drop", () => {
  it("a plain instruction with no question mark and no interrogative opener is not a question", () => {
    expect(containsGenuineQuestion("broaden future searches to prefer candidates with a music background")).toBe(false);
    expect(containsGenuineQuestion("Yes he can open.")).toBe(false);
    expect(containsGenuineQuestion("")).toBe(false);
  });

  it("a literal question mark anywhere is enough on its own", () => {
    expect(containsGenuineQuestion("What's her email, do you have it, this first candidate?")).toBe(true);
    expect(containsGenuineQuestion("stop showing me agency people, I want independents, ok?")).toBe(true);
  });

  it("an interrogative opener with no punctuation at all still reads as a question — a hurried phone reply", () => {
    expect(containsGenuineQuestion("whats her email do you have it")).toBe(true);
    expect(containsGenuineQuestion("can you send the folder link")).toBe(true);
  });

  it("a negative command is an instruction, not a question", () => {
    expect(containsGenuineQuestion("Do not invite the caterer.")).toBe(false);
    expect(containsGenuineQuestion("Please don't move the picnic.\nAnd do not print the map yet")).toBe(false);
    expect(containsGenuineQuestion("Don’t book the pavilion")).toBe(false);
    expect(containsGenuineQuestion("don't we have a map of the park")).toBe(true);
    expect(containsGenuineQuestion("Do not book it yet. Is the pavilion free")).toBe(true);
  });

  it("never joins a line to the one above: the line underneath may be the question", () => {
    expect(containsGenuineQuestion("Thanks for sending all of this over this morning, it looks really good to me\nis the pavilion free")).toBe(true);
    expect(containsGenuineQuestion(`${"and the picnic plan reads well to everyone here ".repeat(3)}\ncan you send me the final headcount`)).toBe(true);
    expect(containsGenuineQuestion("looks good\nis the pavilion free")).toBe(true);
    // The price of that: a mail-wrapped sentence starting "is" counts too. One extra note, never a lost question.
    expect(containsGenuineQuestion("Please add the rain plan to the picnic sheet, and note that the pavilion\nis booked for the whole afternoon.")).toBe(true);
  });

  it.each([
    "Do not book it yet, is the pavilion free",
    "Do not book it until you tell me what it costs",
    "Don't forget to tell me when the pavilion is free",
    "Don't know if the pavilion is free",
    "don't those guys owe us a reply",
    "don't those people owe a reply",
    "do not book, send the price",
    "don't book it is it free",
    "don't book the pavilion before the committee meets on Friday",
  ])("doubt after 'do not' counts as a question: %s", (words) => {
    expect(containsGenuineQuestion(words)).toBe(true);
  });
});

describe("a reply on a DONE card — pure steering only (must not regress)", () => {
  const KIND = "PRODUCTIONS_HIRE_SEARCH";
  const CARD_ID = "wc_done_steer_only";

  it("files work_steer and does nothing else — no note, no notification, no send", async () => {
    await doneCard(CARD_ID, "Walker: hire search — 2 candidate(s) this week", KIND);
    const { token } = await startThread(env, {
      objectType: "work_card",
      objectId: CARD_ID,
      cardKind: KIND,
      employee: "Walker",
      to: "scooter@westpeek.ventures",
      subject: "Walker: hire search — 2 candidate(s) this week",
      firmScope: "west-peek",
    });
    const raw = gmailReply(
      "stop showing me agency people, I want independents",
      "1. Jordan Example — Senior Experiential Producer",
      "Walker: hire search — 2 candidate(s) this week",
    );

    const out = await steerFromReply(env, {
      fromHeader: SCOOTER_FROM,
      authenticationResults: GOOD_AUTH,
      subject: "Re: Walker: hire search — 2 candidate(s) this week",
      raw,
      inReplyTo: threadReference(token),
      references: null,
      emlKey: null,
    });
    expect(out.steered).toBe(true);
    expect(out.written).toBe("stop showing me agency people, I want independents");

    const steer = await steerRowsFor(KIND);
    expect(steer, "the steering instruction is filed against the KIND, as it always was").toEqual([
      { body: "stop showing me agency people, I want independents" },
    ]);
    expect(await noteFor(CARD_ID), "pure steering leaves no note on the DONE card — nothing more to do").toEqual([]);
    expect(await notificationsFor(CARD_ID), "and nothing is surfaced to a human").toEqual([]);
  });
});

describe("a reply on a DONE card — a genuine question, no steering content", () => {
  const KIND = "PRODUCTIONS_HIRE_SEARCH"; // unregistered in kindHosts.ts — Scooter's chief of staff tries it; the local mock is not confident
  const CARD_ID = "wc_done_question_only";

  it("is not silently dropped: escalated with a distinctly labelled note and a notification", async () => {
    await doneCard(CARD_ID, "Walker: hire search — 1 candidate this week", KIND);
    const { token } = await startThread(env, {
      objectType: "work_card",
      objectId: CARD_ID,
      cardKind: KIND,
      employee: "Walker",
      to: "scooter@westpeek.ventures",
      subject: "Walker: hire search — 1 candidate this week",
      firmScope: "west-peek",
    });
    const raw = gmailReply(
      "What's her email, do you have it, this first candidate?",
      "1. Taylor Example — Producer",
      "Walker: hire search — 1 candidate this week",
    );

    const out = await steerFromReply(env, {
      fromHeader: SCOOTER_FROM,
      authenticationResults: GOOD_AUTH,
      subject: "Re: Walker: hire search — 1 candidate this week",
      raw,
      inReplyTo: threadReference(token),
      references: null,
      emlKey: "inbound-email/test/question-only.eml",
    });
    expect(out.steered).toBe(true);

    // The question rode alone — work_steer still files it (unconditional, as before) — but the
    // point under test is what happens NEXT, which the old code never did at all.
    const notes = await noteFor(CARD_ID);
    expect(notes.length, "surfaced on the card, never silent").toBe(1);
    expect(notes[0]!.body).toMatch(/^\[QUESTION AFTER DONE/);
    expect(notes[0]!.body).toMatch(/What's her email/);

    // `notifyPartners` addresses EACH Managing Partner individually — the same fan-out every other
    // firm-wide notice in this repo already uses (`announceOutcome`'s BLOCKED path, block escalation
    // nags, …) — so two rows, one per partner, is the correct shape here, not a duplicate.
    const notices = await notificationsFor(CARD_ID);
    expect(notices.length, "surfaced somewhere a human actually sees, not just on the card's own thread — to BOTH partners").toBe(2);
    for (const n of notices) {
      expect(n.title).toMatch(/already done/);
      expect(n.body).toMatch(/already DONE and stays that way/);
      expect(n.body, "clearly distinct from an active block on a live card").toMatch(/will not reopen on its own/);
    }

    const escalated = await env.WP_OS_DB
      .prepare("SELECT payload_json FROM event_record WHERE object_id = ?1 AND event_type = 'work_card.question_after_done_escalated'")
      .bind(CARD_ID)
      .first<{ payload_json: string }>();
    expect(escalated, "an audit trail exists naming who was tried and why").toBeTruthy();
    const payload = JSON.parse(escalated!.payload_json) as { tried_employee: string | null; reason: string };
    expect(payload.tried_employee, "a kind with no owner is tried by the writer's chief of staff, never nobody").toBe("Walker");
    // The test model never answers in the CONFIDENT/ANSWER format, so every route is walked past
    // (questionAnswerFormatProblem) and the escalation says no answer came back.
    expect(payload.reason).toContain("no answer available");

    // The card itself is untouched — still DONE, never quietly reopened into looking unfinished.
    const row = await env.WP_OS_DB.prepare("SELECT state FROM work_card WHERE id = ?1").bind(CARD_ID).first<{ state: string }>();
    expect(row!.state).toBe("DONE");
  });
});

describe("a reply on a DONE card — steering AND a question together (Scooter's real case)", () => {
  const KIND = "PRODUCTIONS_HIRE_SEARCH";
  const CARD_ID = "wc_done_both";

  it("files the steering instruction AND surfaces the question — both, not one or the other", async () => {
    await doneCard(CARD_ID, "Walker: hire search — 2 candidate(s) this week", KIND);
    const { token } = await startThread(env, {
      objectType: "work_card",
      objectId: CARD_ID,
      cardKind: KIND,
      employee: "Walker",
      to: "scooter@westpeek.ventures",
      subject: "Walker: hire search — 2 candidate(s) this week",
      firmScope: "west-peek",
    });
    const written =
      "What's her email, do you have it, this first candidate? Also, going forward prefer candidates with a music background.";
    const raw = gmailReply(written, "1. Jordan Example — Senior Experiential Producer", "Walker: hire search — 2 candidate(s) this week");

    const out = await steerFromReply(env, {
      fromHeader: SCOOTER_FROM,
      authenticationResults: GOOD_AUTH,
      subject: "Re: Walker: hire search — 2 candidate(s) this week",
      raw,
      inReplyTo: threadReference(token),
      references: null,
      emlKey: null,
    });
    expect(out.steered).toBe(true);
    expect(out.written).toBe(written);

    // BOTH REACHED: the whole written text — steering and question together — is filed for future
    // runs of this KIND to read (`standingSteer`, unaffected by this change) ...
    const steer = await steerRowsFor(KIND);
    expect(steer.some((r) => r.body === written)).toBe(true);

    // ... AND the question inside it is separately surfaced, because the standing-steer file is
    // read by a FUTURE card of this kind, never by a human today.
    const notes = await noteFor(CARD_ID);
    expect(notes.length).toBe(1);
    expect(notes[0]!.body).toMatch(/^\[QUESTION AFTER DONE/);
    expect(notes[0]!.body).toMatch(/What's her email/);
    expect(notes[0]!.body).toMatch(/music background/); // the whole message, steering included, is kept as context

    const notices = await notificationsFor(CARD_ID);
    expect(notices.length, "one per Managing Partner").toBe(2);
  });
});

describe("a confident answer, when the card's kind has a registered, ACTIVE owner", () => {
  const KIND = "WEB_PROPERTY_CHANGE";
  const CARD_ID = "wc_done_confident";

  it("answers directly through the normal send/preview door, and never leaves an escalation note", async () => {
    await env.WP_OS_DB.prepare("UPDATE ai_employee SET status = 'ACTIVE' WHERE id = 'aie_porter'").run();
    await doneCard(CARD_ID, "Porter: footer links", KIND);
    const { token } = await startThread(env, {
      objectType: "work_card",
      objectId: CARD_ID,
      cardKind: KIND,
      employee: "Porter",
      to: "scooter@westpeek.ventures",
      subject: "Porter: footer links",
      firmScope: "west-peek",
    });
    const raw = gmailReply("does the preview link expire?", "Landed the footer links.", "Porter: footer links");
    // Earlier escalations in this file now email the partner once each (16 Nov 2026): count only this reply's sends.
    sent.length = 0;

    const confidentAnswer: QuestionAnswerer = async () => ({
      confident: true,
      answer: "No — a Cloudflare Pages preview link stays live for as long as the branch does.",
      reason: "documented in the build script",
      aiRunId: null,
    });

    const out = await steerFromReply(
      env,
      {
        fromHeader: SCOOTER_FROM,
        authenticationResults: GOOD_AUTH,
        subject: "Re: Porter: footer links",
        raw,
        inReplyTo: threadReference(token),
        references: null,
        emlKey: null,
      },
      { answerQuestion: confidentAnswer },
    );
    expect(out.steered).toBe(true);

    const notes = await noteFor(CARD_ID);
    expect(notes.length, "no escalation note — it was answered, not punted").toBe(1);
    expect(notes[0]!.body).toMatch(/^\[Answered after DONE\]/);
    expect(notes[0]!.body).toMatch(/Cloudflare Pages preview link/);
    // Never the "needs a reply from you" escalation shape.
    expect(notes[0]!.body).not.toMatch(/QUESTION AFTER DONE/);

    expect(await notificationsFor(CARD_ID), "a confident answer does not also ring a notification").toEqual([]);

    const answered = await env.WP_OS_DB
      .prepare("SELECT payload_json FROM event_record WHERE object_id = ?1 AND event_type = 'work_card.question_after_done_answered'")
      .bind(CARD_ID)
      .first<{ payload_json: string }>();
    expect(answered).toBeTruthy();
    const payload = JSON.parse(answered!.payload_json) as { employee: string };
    expect(payload.employee).toBe("Porter");

    const row = await env.WP_OS_DB.prepare("SELECT state FROM work_card WHERE id = ?1").bind(CARD_ID).first<{ state: string }>();
    expect(row!.state, "still DONE — answering a later question never reopens a finished card").toBe("DONE");

    // THE NORMAL SEND/PREVIEW DOOR WAS ACTUALLY USED, not merely claimed. Since 0258 (15 Oct 2026)
    // the firm-wide preview dial ships OFF — she turned show-me-first off firm-wide — so the answer
    // goes straight to Scooter, the partner who asked, and nothing is filed for her.
    expect(sent.length, "exactly one send: the answer itself").toBe(1);
    expect(sent[0]!.to).toBe("scooter@westpeek.ventures");
    expect(sent[0]!.text).toContain("Cloudflare Pages preview link stays live");
    const previews = await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM preview_approval WHERE work_card_id = ?1").bind(CARD_ID).first<{ n: number }>();
    expect(previews?.n ?? 0, "nothing is filed waiting for her Send it").toBe(0);
  });

  it("an answer whose email does not go is never noted as answered", async () => {
    const id = "wc_done_confident_unsent";
    await doneCard(id, "Porter: header links", KIND);
    const { token } = await startThread(env, { objectType: "work_card", objectId: id, cardKind: KIND, employee: "Porter", to: "scooter@westpeek.ventures", subject: "Porter: header links", firmScope: "west-peek" });
    sent.length = 0;
    refuseSend = true;
    try {
      await steerFromReply(
        env,
        { fromHeader: SCOOTER_FROM, authenticationResults: GOOD_AUTH, subject: "Re: Porter: header links", raw: gmailReply("does the preview link expire?", "Landed the header links.", "Porter: header links"), inReplyTo: threadReference(token), references: null, emlKey: null },
        { answerQuestion: async () => ({ confident: true, answer: "No, it stays live as long as the branch does.", reason: "documented", aiRunId: null }) },
      );
    } finally {
      refuseSend = false;
    }
    expect(sent).toEqual([]);
    const notes = await noteFor(id);
    expect(notes).toHaveLength(1);
    expect(notes[0]!.body).toMatch(/^\[Answer after DONE, NOT sent\] .+ answered, but no email went \(.+\)/);
    expect(notes[0]!.body).not.toContain("without reaching you again");
  });
});

describe("a reply asking for a finished Productions note to be redone reopens it (2 Nov 2026)", () => {
  /*
   * THE REAL INCIDENT: Scooter replied to Walker's November note "Please use these notes to construct
   * a more tailored approach", with a numbered list whose "2. Are national organisations…" reads as a
   * question opener. It became a firm-wide QUESTION AFTER DONE notice; the card stayed DONE and no
   * revised note was ever built.
   */
  const KIND = "PRODUCTIONS_MONTHLY";
  const SAID =
    "Hey Walker — alot of this feels like we're pitching people to create a series of virtual events.\n\nI think we're moreso targeting organizations who 1.\nAre national organizations similar to TNTP.\n\nPlease use these notes to construct a more tailored approach.";

  /** The one plain-words reader, as the model would answer it; records what it was asked. */
  function reader(read: Partial<ReplyIntent>, asked: Array<{ text: string; where?: string }>): ReplyIntentReader {
    return async (_e, input) => {
      asked.push({ text: input.text, where: input.where });
      return { kind: "CONTINUE", changes: null, question: null, reading: { kind: "ANSWERS", text: "" }, source: "MODEL", reason: "test", aiRunId: null, door: "ROUTE", seat: "Walker", nothing: false, ...read };
    };
  }

  async function replyOn(cardId: string, read: Partial<ReplyIntent>, said: string, answerQuestion?: QuestionAnswerer) {
    const subject = "Walker: West Peek Productions this month — 6 lead(s), 2 pitch(es)";
    const { token } = await startThread(env, { objectType: "work_card", objectId: cardId, cardKind: KIND, employee: "Walker", to: "scooter@westpeek.ventures", subject, firmScope: "west-peek" });
    const asked: Array<{ text: string; where?: string }> = [];
    await steerFromReply(
      env,
      { fromHeader: SCOOTER_FROM, authenticationResults: GOOD_AUTH, subject: `Re: ${subject}`, raw: gmailReply(said, "1. CRE Finance Council", subject), inReplyTo: threadReference(token), references: null, emlKey: null },
      { readWords: reader(read, asked), ...(answerQuestion ? { answerQuestion } : {}) },
    );
    const card = (await env.WP_OS_DB.prepare("SELECT state, work_attempts FROM work_card WHERE id = ?1").bind(cardId).first<{ state: string; work_attempts: number }>())!;
    return { card, asked };
  }

  it("a rework request puts the card back in the sweep with his words as the note the runner reads — no notice", async () => {
    const CARD_ID = "wc_done_monthly_rework";
    await doneCard(CARD_ID, "Walker: West Peek Productions this month (2026-11)", KIND);
    await env.WP_OS_DB.prepare("UPDATE work_card SET work_attempts = 1 WHERE id = ?1").bind(CARD_ID).run();
    const { card, asked } = await replyOn(CARD_ID, { kind: "CONTINUE", changes: "construct a more tailored approach" }, SAID);
    expect(asked, "his written words are read once, not once per door").toHaveLength(1);
    expect(asked[0]!.where, "the reader is told the note is finished, so CONTINUE means redo it").toMatch(/already finished/);
    expect(card).toEqual({ state: "OPEN", work_attempts: 0 });
    const notes = await noteFor(CARD_ID);
    expect(notes).toHaveLength(1);
    expect(notes[0]!.body).toMatch(/construct a more tailored approach/);
    expect(notes[0]!.body).not.toMatch(/QUESTION AFTER DONE/);
    const unread = await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM work_card_note WHERE work_card_id = ?1 AND acknowledged_at IS NULL").bind(CARD_ID).first<{ n: number }>();
    expect(unread!.n, "unacknowledged, so steerFor reads it on the rebuild").toBe(1);
    expect(await notificationsFor(CARD_ID), "nobody is told a question is waiting — the revised note is the answer").toEqual([]);
  });

  it("praise, context on the leads and a question (14 Nov 2026) is answered by Walker and never rebuilds the note", async () => {
    /*
     * THE REAL INCIDENT: "ok this is great all around … MDRC seems like EXACTLY what TNTP does … what
     * do we lead with? case study or a vision?" The reader called it a ROUTE to Walker with his
     * notes as CHANGES and "none of it is a build", yet the separate actionability mapping turned
     * that into ACTIONABLE_WORK and reopened the note he had just praised for a full rebuild.
     */
    const CARD_ID = "wc_done_monthly_praised_question";
    await doneCard(CARD_ID, "Walker: West Peek Productions this month (2026-11)", KIND);
    await env.WP_OS_DB.prepare("UPDATE work_card SET description = ?2 WHERE id = ?1").bind(CARD_ID, "1. MDRC — Trigger: launched a mobility initiative").run();
    const asked: string[] = [];
    const facts: string[] = [];
    const walker: QuestionAnswerer = async (_e, input) => {
      asked.push(input.question);
      facts.push(...(input.facts ?? []));
      return { confident: true, answer: "Lead with the case study.", reason: "t", aiRunId: null };
    };
    sent.length = 0;
    const said = "ok this is great all around.\n\ngoing to take you up on the press pitches.\n\nMDRC seems like EXACTLY what TNTP does. what do we lead with? case study or a vision?";
    const { card } = await replyOn(CARD_ID, { kind: "QUESTION", changes: "MDRC seems like EXACTLY what TNTP does", question: "what do we lead with? case study or a vision?" }, said, walker);
    expect(card.state, "the note he praised is not rebuilt").toBe("DONE");
    expect(asked, "Walker is asked his question").toHaveLength(1);
    expect(asked[0]).toMatch(/case study or a vision/);
    expect(facts.join("\n"), "Walker answers from the note he sent, not blind").toContain("1. MDRC — Trigger: launched a mobility initiative");
    expect(sent.filter((m) => m.to === "scooter@westpeek.ventures").map((m) => m.text).join("\n")).toContain("Lead with the case study.");
    expect((await noteFor(CARD_ID)).some((n) => /asking for it to be redone/.test(n.body)), "no rework note").toBe(false);
  });

  it.each([
    { said: "Leave the title as ‘What next?’", question: null, kind: "CONTINUE" as const },
    { said: "I wonder when the draft will be ready", question: "When will the draft be ready?", kind: "QUESTION" as const },
  ])("the model's reading, not the punctuation, decides whether a question was asked: $said", async ({ said, question, kind }) => {
    const id = `wc_done_model_${kind}`;
    await doneCard(id, "Example monthly note", KIND);
    const answerer: QuestionAnswerer = vi.fn(async () => ({ confident: true, answer: "The draft will be ready on Tuesday.", reason: "test", aiRunId: null }));
    await replyOn(id, { kind, question, nothing: !question }, said, answerer);
    expect(answerer).toHaveBeenCalledTimes(question ? 1 : 0);
  });

  it("a thank-you leaves the note done", async () => {
    const CARD_ID = "wc_done_monthly_thanks";
    await doneCard(CARD_ID, "Walker: West Peek Productions this month (2026-11)", KIND);
    const { card } = await replyOn(CARD_ID, { kind: "CONTINUE", nothing: true }, "thanks, reached out to two of these");
    expect(card.state).toBe("DONE");
  });

  it("the weekly hire search is not re-run by a reply (its steer waits for next week), whatever the reader says", async () => {
    const CARD_ID = "wc_done_hire_not_reworked";
    await doneCard(CARD_ID, "Walker: hire search", "PRODUCTIONS_HIRE_SEARCH");
    const subject = "Walker: hire search";
    const { token } = await startThread(env, { objectType: "work_card", objectId: CARD_ID, cardKind: "PRODUCTIONS_HIRE_SEARCH", employee: "Walker", to: "scooter@westpeek.ventures", subject, firmScope: "west-peek" });
    const asked: Array<{ text: string; where?: string }> = [];
    await steerFromReply(
      env,
      { fromHeader: SCOOTER_FROM, authenticationResults: GOOD_AUTH, subject: `Re: ${subject}`, raw: gmailReply("prefer music backgrounds", "1. X", subject), inReplyTo: threadReference(token), references: null, emlKey: null },
      { readWords: reader({ kind: "CONTINUE", changes: "prefer music backgrounds" }, asked) },
    );
    expect(asked[0]?.where ?? "", "it is not told CONTINUE means redo").not.toMatch(/already finished/);
    expect((await env.WP_OS_DB.prepare("SELECT state FROM work_card WHERE id = ?1").bind(CARD_ID).first<{ state: string }>())!.state).toBe("DONE");
  });
});
