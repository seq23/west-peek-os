import { sendUnderstoodReplies } from "../src/worker/services/partnerUnderstood";
import { firstRead } from "./helpers/aiShapes";
import { LOCAL_JOB_KINDS, type LocalJobPayload } from "../src/shared/work/localJobs";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { handleRequest } from "../src/worker/index";
import { openAssignmentCard } from "../src/worker/services/dealIntake";
import { EMAILED_TASK_LIMITS } from "../src/shared/intake/partnerAuthority";
import { sweepOnce, type SweepCard } from "../src/worker/services/workSweep";
import { keywordIntent, parseReplyIntent, readReplyIntent, type ReplyIntentReader } from "../src/worker/services/replyIntent";
import { opensWithApproval } from "../src/shared/work/approvalReply";
import type { QuestionAnswerer } from "../src/worker/services/questionRouting";
import { claimRun, parkRun, progressRun, reapSeatRuns, readRun, reportRun, JOB_SILENCE_MS, MAX_JOB_NAPS, type SeatRunRow } from "../src/worker/ai/subscriptionSeats";
import { parseWebPropertyAsk, isWebPropertyChange, driveFolderLinks, addresseeIn, sitesOf } from "../src/shared/intake/webPropertyChange";
import { parseBlogAsk } from "../src/shared/intake/blogHelp";
import { workCard } from "../src/worker/services/employeeWork";
import { sweepIdentity } from "../src/worker/services/workSweep";
import { preApprovalIn } from "../src/shared/work/approvalReply";
import { readLocalJobReport, WEB_PROPERTY_CHANGE_KIND } from "../src/shared/work/localJobs";
import { jobAsClaimed, KEPT_FOR_NEXT_BUILD, REPLANNED_WITH_REPLY, HIS_REPLIES_SINCE, releaseMacAsleepBlocks, blockedEmailDetail, finishOriginalAsk, missingSecretsOf, needsPreview, parkPhase, phaseModel, readWebPropertyChange, rulesFor, runWebPropertyChangeCard, handQuestionToChief, type WebPropertyChangeRow } from "../src/worker/services/webPropertyChange";
import { joinCopiedReply, startThread, steerFromReply } from "../src/worker/services/emailThread";
import { threadReference } from "../src/shared/email/thread";
import { handleDeveloperChanges, handleDeveloperEmail } from "../src/worker/services/developerDirection";
import { answerBlock, resurfaceStaleBlocks } from "../src/worker/services/blocks";
import { handleInboundEmail, MAX_BODY_BYTES } from "../src/worker/effects/inboundEmail";
import { comparableSubject } from "../src/worker/services/emailThread";
import { readMail, requestAttachments } from "../src/worker/effects/mail";
import { liveAddressLine, handleGetRequestAttachment, handleReingestStoredEmail, sendReceived, stuckWindowOpen } from "../src/worker/services/webPropertyChange";
import { readFileSync } from "node:fs";
import { SECRET_BY_EMAIL } from "../src/shared/work/porterWaits";
import { seeHeld } from "./helpers/ownerPage";

// The site each email is about is the model's read of it (9 Dec 2026); these plain fixtures are read by the stand-in.
vi.mock("../src/worker/ai/runAi", async (orig) => (await import("./helpers/siteStandIn")).withSiteRead(await orig()));

/**
 * PORTER CHANGES A WEB PROPERTY FROM HER MAC (20 Sep 2026, Plan A).
 *
 * What is proven, each traceable to a rule she gave:
 *
 *   · THE DOOR READS DRIVE. A partner's email with a Drive folder and a property becomes a card on
 *     Porter's desk with the folder, the property and the repo — handed on from the chief of staff
 *     at the door. A folder with no property is an ordinary assignment with the link kept.
 *   · ONE LIVE RUN PER CARD. The runner parks exactly one LOCAL_JOB; a second tick while it is
 *     queued parks nothing and spends no attempt; the row refuses a second one outright.
 *   · THE QUESTION CLAIMER IS NEVER HANDED A JOB. `kinds` on the claim decides.
 *   · THE PLAN IS ON THE CARD'S OWN ROW, NEVER FILED INTO DOCUMENTS (0231, Addendum 4.3), and the
 *     ASKS BLOCK THE CARD, addressed to the partner who asked.
 *   · A REPLY RESUMES. Scooter's email answer clears Scooter's block; Sequoia's does not; the next
 *     tick records the approval and parks BUILD with the plan and the answers on the job.
 *   · NO LAND WITHOUT APPROVAL AND GREEN, in the Worker and at the row (the 0219 trigger).
 *   · LAND ON GREEN is the seeded rule; OFF blocks with a question instead.
 *   · THE DONE EMAIL CARRIES THE PROOF.
 *   · THE REAPER JUDGES A JOB BY ITS PULSE AND ITS CEILING, not by 0187's five minutes.
 */

let t: TestDb;
let env: Env;
/** An address the stand-in mail door refuses, for the one test where his email does not go. */
let failSendTo: string | null = null;
/** 422 is a plain refusal; 500 does not say whether the message stayed here. */
let failSendStatus = 422;
const sent: Array<{ to: string; subject: string; text: string; toAll?: string[]; cc?: string[] }> = [];
seeHeld((n) => sent.push({ to: n.to, subject: n.subject, text: n.text, toAll: [n.to], cc: [] }));

const SEQUOIA_PARTNER_EMAIL = "sequoia@westpeek.ventures";
const SCOOTER = "scooter@westpeek.ventures";
const SEQUOIA = "sequoia@westpeek.ventures";
const GOOD_AUTH = (who: string) => `mx.cloudflare.net; spf=pass smtp.mailfrom=${who}; dkim=pass header.d=westpeek.ventures; dmarc=pass`;
const FOLDER = "1AbCdEfGhIjKlMnOpQrStUv";
const EMAIL = `Hi — please update the westpeek.ventures site with the package here: https://drive.google.com/drive/folders/${FOLDER}?usp=sharing\n\nNew team page, portfolio logos, and the thesis copy in the doc.\n`;

function fakeBucket() {
  const store = new Map<string, Uint8Array>();
  return {
    put: async (key: string, body: ArrayBuffer | Uint8Array | string) => {
      store.set(key, typeof body === "string" ? new TextEncoder().encode(body) : body instanceof Uint8Array ? body : new Uint8Array(body));
      return { key };
    },
    get: async (key: string) => {
      const b = store.get(key);
      return b ? { arrayBuffer: async () => b.buffer, text: async () => new TextDecoder().decode(b) } : null;
    },
  };
}

/**
 * THE SWEEP'S CLOCK, three minutes a tick. A card the Mac holds is leased for HELD_MINUTES so the
 * next card gets the tick; a test that ticks "again" is asking what the NEXT sweep does, which is
 * three minutes later, not the same instant.
 */
let clock = Date.now();
function nextTickTime(): Date {
  clock += 3 * 60_000;
  return new Date(clock);
}
/**
 * THE INTENT READER, INJECTED (27 Sep 2026). Free text a partner writes is read for its intent
 * through `replyIntent.ts`, every reply and the one-word ones too (the model reads first, 22 Nov 2026). This fake
 * decides deterministically from the words and records every call, so a test can prove each reply was read by the
 * model, and once — without a live call.
 */
const intentCalls: string[] = [];
/** Who wrote and where, for every read the runner asked for: a read without them goes to the wrong chief, with no context. */
const intentAsked: { from?: string | null; where?: string; text: string }[] = [];
afterEach(() => {
  for (const asked of intentAsked.splice(0)) {
    expect(asked.from, `who wrote "${asked.text.slice(0, 60)}"`).toMatch(/@/);
    expect(asked.where, `where "${asked.text.slice(0, 60)}" was written`).toBe("a reply on Porter's website job");
  }
});
const fakeIntentReader: ReplyIntentReader = async (_env, input) => {
  intentCalls.push(input.text);
  intentAsked.push({ from: input.from, where: input.where, text: input.text });
  const t = input.text;
  // The fake stands in for the model, which reads the one-word replies ("approved", "hold off") as the word lists do.
  const words = keywordIntent(t);
  // A model carries his whole words as the change (replyIntent.ts#fromReader), never the cut the word lists make.
  if (words) return { ...words, changes: words.changes === null ? null : t, source: "MODEL" as const, reason: "fake reader" };
  const base = { reading: { kind: "ANSWERS" as const, text: t }, approves: opensWithApproval(t), aiRunId: null, source: "MODEL" as const, reason: "fake reader" };
  if (t === "Please add a page index, but send the current preview as soon as it is ready.") {
    return { ...parseReplyIntent(JSON.stringify({
      could_read: true, intent: "CONTINUE", approval: "NONE", door: "BUILD", seat: null, buildIn: "EXISTING",
      changes: "add a page index", previewBeforeRebuild: true, question: null, reason: "send the current preview first",
    }), t), aiRunId: null };
  }
  if (/let'?s not|think it over|hold on|hold off|\bstop\b|\bwait\b/i.test(t)) return { ...base, reading: { kind: "REFUSED" as const, text: t }, approves: false, kind: "STOP", changes: null, question: null };
  // The live reader's 18 Nov shape: CONTINUE, the changes, and the question beside them (wc_c548d043).
  if (/point that domain/i.test(t)) return { ...base, kind: "CONTINUE", changes: t, question: "What is needed on your side to point westpeekproductions.com at the new site?" };
  const question = /\?/.test(t) ? (t.match(/[^.\n]*\?/)?.[0] ?? t).trim() : null;
  const changes = /\b(but|make|swap|use|instead|please)\b/i.test(t) ? t.replace(/[^.\n]*\?/, "").trim() || null : null;
  if (question) return { ...base, kind: "QUESTION", changes, question };
  return { ...base, kind: "CONTINUE", changes, question: null };
};
/** What the answerer was handed as the card's own facts, last call. A question with "for certain" in it is one the model cannot answer. */
let answererFacts: string[] | undefined;
const fakeAnswerer: QuestionAnswerer = async (_env, input) => {
  answererFacts = input.facts;
  if (/for certain/i.test(input.question)) return { confident: false, answer: null, reason: "fake: not sure", aiRunId: null, asksWhereItStands: /where i can see/i.test(input.question) };
  return { confident: true, answer: `Yes — ${input.question.slice(0, 60)} The hex is #E0632F and it stays.`, reason: "fake", aiRunId: null };
};
const RUNNERS = { webPropertyChange: (e: Env, c: SweepCard) => runWebPropertyChangeCard(e, c, undefined, undefined, fakeAnswerer, fakeIntentReader) };

async function tick(): Promise<Awaited<ReturnType<typeof sweepOnce>>> {
  return sweepOnce(env, nextTickTime(), RUNNERS);
}

/** Sweep until THIS card is the one worked (older cards the sweep holds are worked first). */
async function tickFor(id: string): Promise<Awaited<ReturnType<typeof sweepOnce>>> {
  // Held cards are leased for HELD_MINUTES; the clock here is real, so a held sibling is skipped.
  for (let i = 0; i < 8; i++) {
    const out = await sweepOnce(env, nextTickTime(), RUNNERS);
    if (out.card?.id === id) return out;
    // Nothing waiting means every card is held or done; the clock moves on and the hold expires.
  }
  throw new Error(`the sweep never reached ${id}`);
}

async function card(id: string) {
  return (await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1").bind(id).first<Record<string, unknown>>())!;
}

async function liveJobFor(cardId: string): Promise<SeatRunRow | null> {
  return env.WP_OS_DB.prepare("SELECT * FROM subscription_seat_run WHERE work_card_id = ?1 AND run_kind = 'LOCAL_JOB' AND status IN ('QUEUED','CLAIMED') ORDER BY created_at DESC LIMIT 1")
    .bind(cardId)
    .first<SeatRunRow>();
}

/** The Mac claims the card's live job and reports. */
async function macReports(cardId: string, report: Record<string, unknown>): Promise<SeatRunRow> {
  const run = await env.WP_OS_DB.prepare("SELECT * FROM subscription_seat_run WHERE work_card_id = ?1 AND run_kind = 'LOCAL_JOB' AND status = 'QUEUED'").bind(cardId).first<SeatRunRow>();
  expect(run, "a LOCAL_JOB was parked for the Mac").not.toBeNull();
  await env.WP_OS_DB.prepare("UPDATE subscription_seat_run SET status = 'CLAIMED', claimed_by = 'mac-test-jobs', claimed_at = ?2, attempt_count = attempt_count + 1 WHERE id = ?1").bind(run!.id, new Date().toISOString()).run();
  expect(run!.work_card_id).toBe(cardId);
  const out = await reportRun(env, { runId: run!.id, deviceId: "mac-test-jobs", outputText: JSON.stringify(report) });
  expect(out.accepted).toBe(true);
  return run!;
}

async function replyFrom(who: string, written: string, token: string) {
  const raw = [
    `From: ${who}`,
    "To: os@joinwestpeek.com",
    "Subject: Re: Porter: blocked",
    "",
    written,
    "",
    "On Sun, 20 Sep 2026 at 21:02, Porter <os@westpeek.ventures> wrote:",
    "> The plan is on the card.",
  ].join("\n");
  return steerFromReply(env, { fromHeader: `<${who}>`, authenticationResults: GOOD_AUTH(who), subject: "Re: Porter: blocked", raw, inReplyTo: threadReference(token), references: null, emlKey: null });
}


/**
 * THE FINISHED EMAIL GOES STRAIGHT TO THE PARTNER WHO ASKED (0258, 15 Oct 2026). From 0223 (22 Sep)
 * these pins read the body FILED for Sequoia, because `done_reply_preview_first` was seeded ON. She
 * turned it off — and the firm-wide dial with it — so the DONE reply is SENT. Every pin now reads the
 * mail that actually left, and additionally requires that nothing for this card is still waiting on
 * her Home and that the requester got exactly one finished email. Strictly more than before.
 */
async function finishedEmailFor(cardId: string, to: string, since = 0): Promise<{ text: string; subject: string }> {
  const held = await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM preview_approval WHERE work_card_id = ?1 AND state = 'PENDING'")
    .bind(cardId)
    .first<{ n: number }>();
  expect(held?.n, "nothing for this card is held on her Home").toBe(0);
  const mails = sent.slice(since).filter((m) => m.to === to && /: Live$/.test(m.subject));
  expect(mails, "the finished email reached the partner who asked, exactly once").toHaveLength(1);
  return { text: mails[0]!.text, subject: mails[0]!.subject };
}

beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db, {
    WP_OS_AI_EMAIL_PARTNERS: "enabled",
    WP_OS_EMAIL_SEND: "enabled",
    RESEND_API_KEY: "re_test_not_a_real_key",
    WP_OS_EMAIL_FROM: "os@westpeek.ventures",
    WP_OS_DOCUMENTS: fakeBucket() as never,
  } as Partial<Env>);
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).includes("api.resend.com")) {
      const body = JSON.parse(String(init?.body)) as { to: string[]; subject: string; text: string; cc?: string[] };
      if (failSendTo && body.to.includes(failSendTo)) return new Response(JSON.stringify({ message: "stand-in refusal" }), { status: failSendStatus });
      sent.push({ to: body.to[0]!, subject: body.subject, text: body.text, toAll: body.to, cc: body.cc ?? [] });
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





/** Open a card for a partner, run PLAN with the given report, and return Porter's card id and the newest block thread token. */
async function planned(who: string, chief: string, subject: string, plan: Record<string, unknown>): Promise<{ id: string; token: () => Promise<string> }> {
  const chiefId = await openAssignmentCard(env, { subject, partnerAddress: who, chiefOfStaff: chief, raw: `${subject}: westpeek.ventures — package: https://drive.google.com/drive/folders/${FOLDER}${subject.replace(/\W/g, "").slice(0, 6)}`, limits: EMAILED_TASK_LIMITS, emlKey: null });
  const id = /Handed to Porter as work card (wc_[a-z0-9-]+)/.exec(String((await card(chiefId)).description))![1]!;
  await tickFor(id); // parks PLAN
  await macReports(id, { phase: "PLAN", status: "ok", accounting: [{ ask: "what the partner asked for", how: "build", done_when: ["it works on the preview"] }], ...plan });
  await tickFor(id); // blocks with the plan
  return {
    id,
    token: async () => (await env.WP_OS_DB.prepare("SELECT token FROM email_thread WHERE object_id = ?1 ORDER BY created_at DESC LIMIT 1").bind(id).first<{ token: string }>())!.token,
  };
}

/**
 * #363 (13 Nov 2026, owner ruling: "he needs to never silently drop things we ask for and move them
 * around"). A partner asked for a website and a dashboard in one email. The plan built the website
 * and, by itself, moved the dashboard to "its own card, starts 17 Nov"; the report reader then dropped
 * the `deferred` field, so no card was made and nothing said so. Driven through the real path: the
 * Mac's stored report → applyReport.
 */
/**
 * #363 (13 Nov 2026): a partner asked for a website and a dashboard; the job built the website and
 * put the dashboard off. The OS reopens its own job to finish what was asked. No partner is needed
 * for that, and the path can do nothing a partner's word is needed for.
 */

/**
 * 15 Nov 2026, wc_c548d043…: the partner tail stopped a BUILD that was working from a reply cut short
 * (her rule, 9 Oct 2026: stop the build first). The sweep charged that stop as a failed attempt, so the
 * corrected rebuild ran on its last one. A deliberate stop queues the phase again and spends nothing.
 */

/**
 * #363, migration 0301 (owner, 13 Nov 2026): "i like the safety rule but i should have a developer
 * role that bypasses it". Only the partner who asked changes a job (0241) — and the developer, for
 * work instructions only, herself or through her partner tail. Nothing else moves.
 */



/**
 * THE v1.0 BAR (owner, 13 Nov 2026: builds come out "v1.0 final with persistence and veteran UX/UI POV"). Every built ask
 * says when it is done; a BUILD reports each ask against those checks, and one not met (and not held by a key or a file
 * only the partner can supply) is refused before anything reaches the partner.
 */






/** Open a pre-approved card (the phrase in the partner's own request), run PLAN, return the id. */
async function preApproved(who: string, chief: string, subject: string, phrase: string, plan: Record<string, unknown>, extra = ""): Promise<string> {
  const chiefId = await openAssignmentCard(env, {
    subject,
    partnerAddress: who,
    chiefOfStaff: chief,
    raw: `${subject} on westpeek.ventures — package: https://drive.google.com/drive/folders/${FOLDER}${subject.replace(/\W/g, "").slice(0, 6)}\n\n${phrase}. ${extra}\n`,
    limits: EMAILED_TASK_LIMITS, emlKey: null,
  });
  const id = /Handed to Porter as work card (wc_[a-z0-9-]+)/.exec(String((await card(chiefId)).description))![1]!;
  await tickFor(id); // parks PLAN
  await macReports(id, { phase: "PLAN", status: "ok", accounting: [{ ask: "what the partner asked for", how: "build", done_when: ["it works on the preview"] }], ...plan });
  return id;
}


const SCOOTER_MIME = (opts: { subject: string; body: string; image?: boolean; quoted?: string }) =>
  [
    "Received: from mail-yw1-x112b.google.com (2607:f8b0:4864:20::112b)",
    "        by cloudflare-email.net (cloudflare) id AVO4JGYRhCSD",
    "        for <os@joinwestpeek.com>; Mon, 21 Sep 2026 16:00:12 +0000",
    "DKIM-Signature: v=1; a=rsa-sha256; d=westpeek-ventures.20251104.gappssmtp.com; s=20251104;",
    "        bh=55bbj7y7UvA7lR/N/NoivXmDt5Iwz8DCR5icYSy9kNQ=;",
    "Authentication-Results: mx.cloudflare.net;",
    "\tdkim=pass header.d=westpeek-ventures.20251104.gappssmtp.com header.s=20251104 header.b=dOhiTg8n;",
    "\tdmarc=none header.from=westpeek.ventures policy.dmarc=none;",
    "\tspf=pass (mx.cloudflare.net: domain of scooter@westpeek.ventures designates 2607:f8b0:4864:20::112b as permitted sender) smtp.mailfrom=scooter@westpeek.ventures;",
    "From: Scooter Taylor <scooter@westpeek.ventures>",
    "To: os@joinwestpeek.com",
    `Subject: ${opts.subject}`,
    "Message-ID: <sensori-photo-1@mail.gmail.com>",
    "MIME-Version: 1.0",
    'Content-Type: multipart/mixed; boundary="000000000000abc"',
    "",
    "--000000000000abc",
    'Content-Type: multipart/alternative; boundary="000000000000def"',
    "",
    "--000000000000def",
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: quoted-printable",
    "",
    `${opts.body.replace(/—/g, "=E2=80=94")}`,
    ...(opts.quoted ? ["", "On Mon, 21 Sep 2026 at 09:00, Porter <os@westpeek.ventures> wrote:", `> ${opts.quoted}`] : []),
    "",
    "--000000000000def",
    'Content-Type: text/html; charset="UTF-8"',
    "",
    `<div dir="ltr">${opts.body}</div>`,
    "--000000000000def--",
    ...(opts.image
      ? [
          "--000000000000abc",
          'Content-Type: image/jpeg; name="sensori-founders.jpg"',
          'Content-Disposition: attachment; filename="sensori-founders.jpg"',
          "Content-Transfer-Encoding: base64",
          "",
          Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("JFIF fake photo bytes for the test")]).toString("base64"),
        ]
      : []),
    "--000000000000abc--",
    "",
  ].join("\r\n");

const PHOTO_RECEIVED = "Got it — sorry this took so long. Your sister forgot to plug in her Mac so it went to sleep in the middle of my work, and she also tasked me with a bunch of back-end clean-up that took priority — I'm just now getting to your requests. I have the photo and I'm on the Sensori swap now; you'll hear from me when it's done.";

const GOOD_AUTH_HEADER = "mx.cloudflare.net; spf=pass smtp.mailfrom=scooter@westpeek.ventures; dkim=pass header.d=westpeek-ventures.20251104.gappssmtp.com; dmarc=none";

function inbound(raw: string, headers: Record<string, string> = {}) {
  const bytes = new TextEncoder().encode(raw);
  const h = new Headers({ from: "Scooter Taylor <scooter@westpeek.ventures>", to: "os@joinwestpeek.com", subject: /^Subject: (.*)$/m.exec(raw)?.[1] ?? "", "message-id": `<${crypto.randomUUID()}@mail.gmail.com>`, "authentication-results": GOOD_AUTH_HEADER, ...headers });
  return { from: "scooter@westpeek.ventures", to: "os@joinwestpeek.com", headers: h, raw: new Blob([bytes]).stream(), rawSize: bytes.byteLength };
}


async function releasePlansNobodyNeedsToAnswerAgain(): Promise<string[]> {
  return (await import("../src/worker/services/webPropertyChange")).releasePlansNobodyNeedsToAnswer(env);
}

/** The firm caps an employee at 20 new cards an hour; this file opens many for Porter. Age the earlier ones. */
/**
 * ONE OPEN WEBSITE CARD PER PARTNER PER PROPERTY (28 Sep 2026). A partner's new email that names a
 * property they already have an open card for is a FOLLOW-UP on that card, not a new request
 * (`openSiteCardFor`; tests/followUpJoinsTheOpenSiteCard.test.ts). The intake shapes below each
 * expect a fresh card, so the partner's earlier cards for the property are closed first — the way
 * a real morning starts with yesterday's job landed.
 */
async function closeOpenSiteCardsOf(partner: string): Promise<void> {
  await env.WP_OS_DB.prepare(
    "UPDATE work_card SET state = 'CANCELLED', lease_until = NULL WHERE kind = ?1 AND lower(requested_by_email) = ?2 AND state NOT IN ('DONE', 'CANCELLED')",
  )
    .bind(WEB_PROPERTY_CHANGE_KIND, partner.toLowerCase())
    .run();
}

async function ageEarlierCards(): Promise<void> {
  await env.WP_OS_DB.prepare("UPDATE work_card SET created_at = strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '-2 hours')").run();
}

/*
 * SPLIT FOR TIME (15 Nov 2026). This file was one 99-test file that took 311s on one CI shard, past the
 * 5-minute gate. It is now 3 files, cut at describe blocks with every test kept as it was; each file
 * stands up its own fresh DB with the same beforeAll/afterAll the original had (the shared setup
 * and helpers are repeated verbatim in each). Siblings: webPropertyChange.test.ts, webPropertyChangeRules.test.ts.
 */

/*
 * The approval half of "a partner's reply is permission to continue", in its own file since 1 Jan 2027: together
 * with the rest of webPropertyChangeReplies.test.ts it took about 580 s, and a PR shard is stopped at 10 minutes.
 * The setup and helpers are repeated verbatim from that file, as the other siblings do.
 */

describe("a partner's reply is permission to continue (owner, 27 Sep 2026)", () => {
  beforeAll(ageEarlierCards);
  const REAL_QUESTION = { document: "# Plan: colours", decided: ["Ventures first"], asks: [{ question: "Which orange, exactly?" }], publish_ready: true, placeholders: [] };
  const lastFinding = async (id: string) => String((await card(id)).description);

  it("PLAN: \"No problem, looks great\" approves the plan (it used to read as a refusal) — every recommendation taken, BUILD queued, read by the model once", async () => {
    const porter = await planned(SCOOTER, "Walker", "colours A", REAL_QUESTION);
    expect((await card(porter.id)).state).toBe("BLOCKED");
    intentCalls.length = 0;
    await replyFrom(SCOOTER, "No problem, looks great", await porter.token());
    const next = await tickFor(porter.id);
    expect(next.summary).toMatch(/Plan approved; BUILD queued/);
    const row = (await readWebPropertyChange(env, porter.id))!;
    expect(row.phase).toBe("BUILD");
    expect(row.plan_approved_by).toBe("fu_scooter_taylor");
    expect(JSON.parse(row.answers_json)).toEqual(["1. (no recommendation given) (approved as recommended)"]);
    expect(await lastFinding(porter.id)).toMatch(/their reply read as go ahead, every recommendation taken \(fake reader\): "No problem, looks great"/);
    expect(intentCalls, "free text is read once").toEqual(["No problem, looks great"]);
  });

  it("PLAN: a long email full of instructions (Scooter's shape) approves WITH the instructions carried to the build; the one-word reply is read by the model too", async () => {
    const porter = await planned(SCOOTER, "Walker", "colours B", REAL_QUESTION);
    const email = "Hey Hey!\n\nI went through both sites. Please lift the orange from #C45A3C to #E0632F on a white background and use the PDF palette's deep tones as section accents. Swap Darian and Shanna's photos back. Keep 'Join our community' going to Instagram.\n\nSent from my iPhone";
    intentCalls.length = 0;
    await replyFrom(SCOOTER, email, await porter.token());
    expect((await tickFor(porter.id)).summary).toMatch(/BUILD queued/);
    const row = (await readWebPropertyChange(env, porter.id))!;
    expect(row.plan_approved_at).toBeTruthy();
    expect(JSON.parse(row.answers_json).at(-1), "his instructions ride to the build").toMatch(/^Hey Hey!/);
    expect(await lastFinding(porter.id)).toMatch(/read as go ahead with instructions/);
    const job = JSON.parse((await liveJobFor(porter.id))!.job_json!) as { plan: { answers: string[] } };
    expect(job.plan.answers.at(-1)).toMatch(/lift the orange/);
    expect(intentCalls).toHaveLength(1);
    // No keyword fast path: "approved" on another card is read by the model first, once.
    const other = await planned(SCOOTER, "Walker", "colours B2", REAL_QUESTION);
    intentCalls.length = 0;
    await replyFrom(SCOOTER, "approved", await other.token());
    expect((await tickFor(other.id)).summary).toMatch(/BUILD queued/);
    expect(intentCalls, "the model reads the one word too").toEqual(["approved"]);
  });

  it("PLAN: \"hold off\" is the one thing that holds, read by the model; a stop said in more words holds too", async () => {
    const porter = await planned(SCOOTER, "Walker", "colours C", REAL_QUESTION);
    intentCalls.length = 0;
    await replyFrom(SCOOTER, "Hold off — I want to check the logos with Sequoia first", await porter.token());
    expect((await tickFor(porter.id)).outcome).toBe("BLOCKED");
    expect(intentCalls).toEqual(["Hold off — I want to check the logos with Sequoia first"]);
    const c = await card(porter.id);
    expect(String(c.block_needed)).toMatch(/^Waiting on: your word to carry on\. Why: you said "Hold off/);
    expect(String(c.block_needed)).toMatch(/nothing is built or landed until you say otherwise\. To clear it by email: reply "approved"/);
    expect((await readWebPropertyChange(env, porter.id))!.plan_approved_at).toBeNull();
    expect(await liveJobFor(porter.id)).toBeNull();
    // A stop in other words, read by the model.
    const token = (await env.WP_OS_DB.prepare("SELECT token FROM email_thread WHERE object_id = ?1 ORDER BY created_at DESC LIMIT 1").bind(porter.id).first<{ token: string }>())!.token;
    await replyFrom(SCOOTER, "Let's not do this yet, I want to think it over", token);
    expect((await tickFor(porter.id)).outcome).toBe("BLOCKED");
    expect(intentCalls).toEqual(["Hold off — I want to check the logos with Sequoia first", "Let's not do this yet, I want to think it over"]);
    expect((await readWebPropertyChange(env, porter.id))!.plan_approved_at).toBeNull();
  });

  it("PLAN: a question approves the plan on the recommendations AND is answered by Porter in his next email — the work never waits on it", async () => {
    const porter = await planned(SCOOTER, "Walker", "colours D", REAL_QUESTION);
    await replyFrom(SCOOTER, "Is #E0632F the final hex or a placeholder?", await porter.token());
    expect((await tickFor(porter.id)).summary).toMatch(/BUILD queued/);
    const row = (await readWebPropertyChange(env, porter.id))!;
    expect(row.plan_approved_at).toBeTruthy();
    expect(JSON.parse(row.answers_json)).toEqual(["1. (no recommendation given) (approved as recommended)"]);
    const finding = await lastFinding(porter.id);
    expect(finding).toMatch(/read as a question, every recommendation taken/);
    expect(finding).toMatch(/asked: "Is #E0632F the final hex or a placeholder\?" — answered by Porter/);
    const ev = await env.WP_OS_DB.prepare("SELECT payload_json FROM event_record WHERE event_type = 'work_card.question_answered_mid_flow' AND object_id = ?1").bind(porter.id).first<{ payload_json: string }>();
    expect(ev, "the answer is on the spine").not.toBeNull();
    expect(JSON.parse(ev!.payload_json)).toMatchObject({ confident: true });
  });

  it("an unsent answer on a running job's thread is sent again by the sweep, once, and the job never waits on it", async () => {
    const porter = await planned(SCOOTER, "Walker", "colours E", REAL_QUESTION);
    const asked = "Is #E0632F still the hex for the footer?";
    failSendTo = SCOOTER;
    failSendStatus = 500;
    try {
      await replyFrom(SCOOTER, asked, await porter.token());
      expect((await tickFor(porter.id)).summary).toMatch(/BUILD queued/);
    } finally {
      failSendTo = null;
      failSendStatus = 422;
    }
    expect(await lastFinding(porter.id)).toContain("whether the email went is not known");
    const state = (await card(porter.id)).state;
    expect(state).not.toBe("BLOCKED");

    sent.length = 0;
    await resurfaceStaleBlocks(env, new Date(Date.now() + 2 * 3_600_000));
    await resurfaceStaleBlocks(env, new Date(Date.now() + 9 * 3_600_000));
    expect(sent.filter((s) => s.text.includes(`Yes — ${asked}`)).length).toBe(1);
    expect((await card(porter.id)).state).toBe(state);
    expect(await liveJobFor(porter.id)).not.toBeNull();
    const ev = await env.WP_OS_DB.prepare("SELECT payload_json FROM event_record WHERE event_type = 'work_card.question_answered_mid_flow' AND object_id = ?1 AND json_extract(payload_json, '$.sent') = 1").bind(porter.id).first<{ payload_json: string }>();
    expect(JSON.parse(ev!.payload_json)).toMatchObject({ question: asked, sent: true });
  });

  it("a missing-keys notice that did not write is written by a later sweep, one per set of keys", async () => {
    const porter = await planned(SCOOTER, "Walker", "colours F", REAL_QUESTION);
    await env.WP_OS_DB.prepare("UPDATE web_property_change SET missing_secrets_json = ?2 WHERE work_card_id = ?1").bind(porter.id, JSON.stringify([{ name: "STAND_IN_KEY", searched: ["vault"] }])).run();
    const notices = async () => (await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM notification WHERE object_id = ?1 AND title LIKE 'KEYS_MISSING%'").bind(porter.id).first<{ n: number }>())!.n;
    expect(await notices()).toBe(0);
    await resurfaceStaleBlocks(env, new Date());
    await resurfaceStaleBlocks(env, new Date(Date.now() + 3_600_000));
    expect(await notices()).toBe(1);
  });

  /** A card at its preview: plan approved by the request (recommended ask), BUILD reported GREEN, the preview email out. */
  async function atPreview(subject: string): Promise<{ id: string; token: () => Promise<string>; planToken: string }> {
    const porter = await planned(SCOOTER, "Walker", subject, { document: "# Plan", decided: [], asks: [{ question: "Lift the orange to #E0632F?", recommended: "Yes, as described." }], publish_ready: true, placeholders: [] });
    const row0 = (await readWebPropertyChange(env, porter.id))!;
    expect(row0.plan_approved_by, "approved by the request").toMatch(/^request:/);
    const planToken = (await env.WP_OS_DB.prepare("SELECT message_id FROM work_card_notice WHERE work_card_id = ?1 AND kind = 'PLAN'").bind(porter.id).first<{ message_id: string }>())!.message_id;
    await macReports(porter.id, { phase: "BUILD", status: "ok", items: [{ item: "the ask", state: "done", done_when: [{ check: "it works on the preview", met: true }] }], pr_url: `https://github.com/seq23/join-west-peek-main/pull/${Math.floor(Math.random() * 9000) + 100}`, pr_number: 9, check_state: "GREEN", preview_url: "https://p9.west-peek-ventures.pages.dev" });
    expect((await tickFor(porter.id)).outcome).toBe("BLOCKED");
    expect(String((await card(porter.id)).block_needed)).toMatch(/^Waiting on: your word on the preview[\s\S]*Why: every site change previews before it goes live[\s\S]*To clear it by email: reply "approved"[\s\S]*PREVIEW READY\./);
    return { ...porter, planToken };
  }

  it("PREVIEW: \"approved\" written to him with this system only copied lands nothing and says so; his own word still lands (1 Jan 2027)", async () => {
    const p = await atPreview("preview copied");
    const raw = `From: ${SEQUOIA}\nTo: ${SCOOTER}\nCc: os@joinwestpeek.com\nSubject: Re: Porter: blocked\n\napproved`;
    const joined = await joinCopiedReply(env, { fromHeader: `<${SEQUOIA}>`, subject: "Re: Porter: blocked", inReplyTo: threadReference(await p.token()), references: null, messageId: "<copied-yes@mail.gmail.com>", raw, mail: await readMail(raw), emlKey: null }, SEQUOIA);
    expect(joined).toBe(p.id);
    // Filed on a waiting card it wakes nothing; woken by anything else, the sweep reads the note and still lands nothing.
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'OPEN' WHERE id = ?1").bind(p.id).run();
    sent.length = 0;
    await tickFor(p.id);
    const row = (await readWebPropertyChange(env, p.id))!;
    expect(row.land_approved_at).toBeFalsy();
    expect(row.forced_by).toBeFalsy();
    expect(row.phase).not.toBe("LAND");
    expect(JSON.stringify((await env.WP_OS_DB.prepare("SELECT response FROM work_card_note WHERE work_card_id = ?1").bind(p.id).all()).results)).toContain("Nothing lands from it");
    await replyFrom(SCOOTER, "approved", await p.token());
    await tickFor(p.id);
    expect((await readWebPropertyChange(env, p.id))!.land_approved_by).toBe("fu_scooter_taylor");
  });

  it("PREVIEW: the \"filed as a note\" notice does not make its reader the person we asked: a forward or reply of it to the other partner lands nothing (1 Jan 2027)", async () => {
    // Scooter writes: his notices are emailed (hers to her own address stay on the page, so she has none to forward).
    const p = await atPreview("preview copied notice");
    // A note about the card that went to her, not to him: his copied reply to it is a note, and he is emailed to say so.
    const hers = (await startThread(env, { objectType: "work_card", objectId: p.id, cardKind: WEB_PROPERTY_CHANGE_KIND, employee: "Porter", to: SEQUOIA, subject: "Porter: where it stands", firmScope: "west-peek" })).token;
    const toHer = async (subject: string, references: string) => {
      const mail = inbound(`From: ${SCOOTER}\nTo: ${SEQUOIA}\nCc: os@joinwestpeek.com\nSubject: ${subject}\n\napproved`, {
        from: `Scooter Taylor <${SCOOTER}>`, to: SEQUOIA, cc: "os@joinwestpeek.com", "authentication-results": GOOD_AUTH(SCOOTER), "in-reply-to": references, references,
      });
      await handleInboundEmail({ ...mail, from: SCOOTER }, env);
      // The first read settles before the sweep starts a card: an unread partner email holds it.
      // The sweep reads a few emails a pass and the oldest first: pass until this one is read.
      const newest = (await env.WP_OS_DB.prepare("SELECT id FROM inbound_message ORDER BY rowid DESC LIMIT 1").first<{ id: string }>())!.id;
      for (let pass = 0; pass < 20 && !(await env.WP_OS_DB.prepare("SELECT inbound_message_id FROM partner_understood WHERE inbound_message_id = ?1").bind(newest).first()); pass++) {
        await sendUnderstoodReplies(env, new Date(Date.now() + 1000), async () => ({ ok: true, detail: "ok", text: firstRead({ asks: ["approved"] }) }));
      }
    };
    const landed = async () => {
      // Still waiting on the preview means nothing answered it: the sweep has nothing to run.
      if ((await card(p.id)).state !== "BLOCKED") await tickFor(p.id);
      const row = (await readWebPropertyChange(env, p.id))!;
      return { by: row.land_approved_by ?? null, phase: row.phase };
    };
    sent.length = 0;
    await toHer("Re: Porter: where it stands", threadReference(hers));
    expect(sent.filter((m) => m.to === SCOOTER && m.text.includes("did not count as an approval"))).toHaveLength(1);
    const notice = (await env.WP_OS_DB.prepare("SELECT token FROM email_thread WHERE to_address = ?1 AND object_id = ?2 ORDER BY rowid DESC LIMIT 1").bind(SCOOTER, p.id).first<{ token: string }>())!.token;
    for (const subject of ["Fwd: Porter: filed as a note", "Re: Porter: filed as a note"]) {
      await toHer(subject, threadReference(notice));
      const after = await landed();
      expect(after.by, subject).toBeNull();
      expect(after.phase, subject).not.toBe("LAND");
    }
    // Written to us on that notice, his word is his word.
    await replyFrom(SCOOTER, "approved", notice);
    expect((await landed()).by).toBe("fu_scooter_taylor");
  });

  it("PREVIEW: a free-form positive reply with no changes LANDS it, the same as \"approved\" (her decision, 27 Sep 2026)", async () => {
    const p = await atPreview("preview A");
    await replyFrom(SCOOTER, "Looks great to me, this is exactly it", await p.token());
    const out = await tickFor(p.id);
    expect(out.summary).toMatch(/Landing approved after the preview; LAND queued/);
    const row = (await readWebPropertyChange(env, p.id))!;
    expect(row.land_approved_at).toBeTruthy();
    expect(row.land_approved_by).toBe("fu_scooter_taylor");
    expect(await lastFinding(p.id)).toMatch(/their reply read as go ahead \(fake reader\): "Looks great to me/);
  });

  it("PREVIEW: a positive reply WITH changes rebuilds with them and sends a fresh preview; the next positive reply of any wording lands", async () => {
    const p = await atPreview("preview B");
    await replyFrom(SCOOTER, "Looks good but make the hero photo the group shot", await p.token());
    const rebuild = await tickFor(p.id);
    expect(rebuild.summary).toMatch(/Changes after the preview; BUILD queued/);
    let row = (await readWebPropertyChange(env, p.id))!;
    expect(row.refresh_intent).toBe("CHANGES");
    expect(row.land_approved_at).toBeNull();
    expect(JSON.parse(row.answers_json).at(-1)).toMatch(/make the hero photo the group shot/);
    await macReports(p.id, { phase: "BUILD", status: "ok", items: [{ item: "the ask", state: "done", done_when: [{ check: "it works on the preview", met: true }] }], pr_url: row.pr_url, pr_number: 9, changed: true, head_sha: "moved-1737", check_state: "GREEN", preview_url: "https://p9b.west-peek-ventures.pages.dev" });
    expect((await tickFor(p.id)).outcome, "a fresh preview waits").toBe("BLOCKED");
    await replyFrom(SCOOTER, "Perfect, that's the one", await p.token());
    expect((await tickFor(p.id)).summary).toMatch(/LAND queued/);
    row = (await readWebPropertyChange(env, p.id))!;
    expect(row.land_approved_at).toBeTruthy();
  });

  it("PREVIEW: 'Hey Porter! Approved. Please publish … send the live links' approves the landing: his words are built and it lands on green, never a second preview to approve (19 Nov 2026, wc_c548d043)", async () => {
    const p = await atPreview("preview approved-with-words");
    const previews = async () => (await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM work_card_notice WHERE work_card_id = ?1 AND kind = 'PREVIEW' AND sent = 1").bind(p.id).first<{ n: number }>())!.n;
    const before = await previews();
    await replyFrom(SCOOTER, "Hey Porter!\n\nApproved. Please publish the new site and the privacy pages, as directed in my last email. Keep Clarity off.\n\nPlease send the live links when complete.", await p.token());
    await tickFor(p.id);
    let row = (await readWebPropertyChange(env, p.id))!;
    expect(row.refresh_intent, "his words still reach the build").toBe("CHANGES");
    expect(row.rebuilt_for).toMatch(/send the live links/);
    expect(row.land_approved_at, "his approval is recorded at once").toBeTruthy();
    expect(row.land_approved_by).toBe("fu_scooter_taylor");
    await macReports(p.id, { phase: "BUILD", status: "ok", items: [{ item: "the ask", state: "done", done_when: [{ check: "it works on the preview", met: true }] }], pr_url: row.pr_url, pr_number: 9, changed: true, head_sha: "approved-1", check_state: "GREEN", preview_url: "https://p9a.west-peek-ventures.pages.dev" });
    expect((await tickFor(p.id)).summary, "green lands").toMatch(/landing is queued/);
    expect((await liveJobFor(p.id))?.purpose).toMatch(/LAND/);
    expect(await previews(), "no second preview email for a preview he approved").toBe(before);
    row = (await readWebPropertyChange(env, p.id))!;
    expect(row.phase).toBe("LAND");
  });

  it("PREVIEW: 'Approved. Please publish …' whose build the Mac never claimed builds his words when the Mac is back; the old build never lands (23 Nov 2026)", async () => {
    await ageEarlierCards(); // one more card in this block: keep the 20-an-hour loop limit for the cards after it
    const p = await atPreview("preview approved-mac-asleep");
    await replyFrom(SCOOTER, "Hey Porter!\n\nApproved. Please publish the new site and the privacy pages, as directed in my last email.\n\nPlease send the live links when complete.", await p.token());
    await tickFor(p.id);
    expect((await readWebPropertyChange(env, p.id))!.land_approved_at, "his approval rides with his words").toBeTruthy();
    const job = await liveJobFor(p.id);
    expect(JSON.parse(String(job!.job_json)).phase).toBe("BUILD");
    await env.WP_OS_DB.prepare("UPDATE subscription_seat_run SET status = 'ABANDONED', resolution = 'no machine claimed this run inside its 64800s queue ceiling' WHERE id = ?1").bind(job!.id).run();
    await tickFor(p.id);
    const asleep = await env.WP_OS_DB.prepare("SELECT state, blocked_at FROM work_card WHERE id = ?1").bind(p.id).first<{ state: string; blocked_at: string }>();
    expect(asleep?.state).toBe("BLOCKED");
    const b = new Date(Date.parse(String(asleep!.blocked_at)) + 86_400_000);
    const noon = new Date(Date.UTC(b.getUTCFullYear(), b.getUTCMonth(), b.getUTCDate(), 18));
    await env.WP_OS_DB.prepare(
      `INSERT OR REPLACE INTO subscription_seat_device (seat, device_id, hostname, agent_version, last_seen_at, capabilities_json, first_seen_at)
       VALUES ('claude_code', 'dev_mac_wait_r', 'Sequoias-Mac', 'test', ?1, '[]', ?1)`,
    ).bind(new Date(noon.getTime() - 30_000).toISOString()).run();
    expect(await releaseMacAsleepBlocks(env, noon)).toContain(p.id);
    await tickFor(p.id);
    const again = await liveJobFor(p.id);
    expect(again, "a job is queued").not.toBeNull();
    const payload = JSON.parse(String(again!.job_json)) as { phase: string; rebuild: { changes: string } | null };
    expect(payload.phase, "his words are built first; the old build is never landed").toBe("BUILD");
    expect(payload.rebuild?.changes).toMatch(/send the live links/);
  });

  it("PREVIEW: words that change the site WITHOUT an opening approval still send a fresh preview, and a greeting alone never approves (19 Nov 2026)", async () => {
    const p = await atPreview("preview greeting-changes");
    await replyFrom(SCOOTER, "Hey Porter!\n\nPlease make the hero photo the group shot.", await p.token());
    await tickFor(p.id);
    const row = (await readWebPropertyChange(env, p.id))!;
    expect(row.refresh_intent).toBe("CHANGES");
    expect(row.land_approved_at, "changes alone land nothing").toBeNull();
  });

  it("PREVIEW: a change said while the rebuild is on the Mac is kept, and the finished build rebuilds for it with the first round; one preview carries both (15 Nov 2026, wc_c548d043)", async () => {
    const p = await atPreview("preview kept");
    const previews = async () => (await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM work_card_notice WHERE work_card_id = ?1 AND kind = 'PREVIEW' AND sent = 1").bind(p.id).first<{ n: number }>())!.n;
    const before = await previews();
    await replyFrom(SCOOTER, "Please make the inquiry email easier to read on a phone", await p.token());
    expect((await tickFor(p.id)).summary).toMatch(/Changes after the preview; BUILD queued/);
    const first = (await liveJobFor(p.id))!;
    // His second reply lands while that build is on the Mac.
    await replyFrom(SCOOTER, "Please make the dashboard lists clearer, no side links", await p.token());
    await tickFor(p.id);
    const note = await env.WP_OS_DB.prepare("SELECT acknowledged_at, response FROM work_card_note WHERE work_card_id = ?1 AND body LIKE '%no side links%'").bind(p.id).first<{ acknowledged_at: string | null; response: string | null }>();
    expect(note?.acknowledged_at, "read, so the sweep does not spin on it").toBeTruthy();
    expect(note?.response, "kept for the next build, never 'rebuilding' and dropped").toBe(KEPT_FOR_NEXT_BUILD);
    expect((await liveJobFor(p.id))!.id, "the build on the Mac is left to finish").toBe(first.id);
    // The first round's build comes back green: its finished link goes out at once (1 Jan 2027), then it rebuilds for his second reply.
    const row = (await readWebPropertyChange(env, p.id))!;
    await macReports(p.id, { phase: "BUILD", status: "ok", items: [{ item: "the ask", state: "done", done_when: [{ check: "it works on the preview", met: true }] }], pr_url: row.pr_url, pr_number: 9, changed: true, head_sha: "kept-1", check_state: "GREEN", preview_url: "https://p9k.west-peek-ventures.pages.dev" });
    const after = await tickFor(p.id);
    expect(after.outcome, after.summary).not.toBe("BLOCKED");
    expect(after.summary).toMatch(/Changes after the preview; BUILD queued/);
    expect(await previews(), "the finished link is never held for the next build (1 Jan 2027)").toBe(before + 1);
    const job = JSON.parse((await liveJobFor(p.id))!.job_json!) as LocalJobPayload;
    expect(job.rebuild!.changes, "the second reply is this build's job").toMatch(/no side links/);
    // The first round is already built and its link already sent (1 Jan 2027), so the rebuild carries only the new reply.
    // That build goes green: exactly one fresh preview, and it names both rounds.
    await macReports(p.id, { phase: "BUILD", status: "ok", items: [{ item: "the ask", state: "done", done_when: [{ check: "it works on the preview", met: true }] }], pr_url: row.pr_url, pr_number: 9, changed: true, head_sha: "kept-2", check_state: "GREEN", preview_url: "https://p9k.west-peek-ventures.pages.dev" });
    expect((await tickFor(p.id)).outcome).toBe("BLOCKED");
    expect(await previews(), "then one fresh preview for the rebuild").toBe(before + 2);
    const said = String((await card(p.id)).block_needed);
    expect(said).toMatch(/no side links/);
  });

  it("PREVIEW: changes asked WITH a question while the rebuild is queued are kept and built before any preview, never only an answer on the row (28 Nov 2026, wc_9f7312e4)", async () => {
    const p = await atPreview("preview queued question");
    const token = await p.token();
    const from = sent.length;
    await replyFrom(SCOOTER, "Please make the inquiry email subject read New inquiry", token);
    expect((await tickFor(p.id)).summary).toMatch(/Changes after the preview; BUILD queued/);
    const queued = (await liveJobFor(p.id))!;
    // His next reply asks a question AND gives changes while that BUILD is still queued (not claimed).
    await replyFrom(SCOOTER, "Please put the sign-up form at the top. Can the homepage go live on its own?", token);
    await tickFor(p.id);
    const note = await env.WP_OS_DB.prepare("SELECT acknowledged_at, response FROM work_card_note WHERE work_card_id = ?1 AND body LIKE '%sign-up form at the top%'").bind(p.id).first<{ acknowledged_at: string | null; response: string | null }>();
    expect(note?.acknowledged_at, "read, so the sweep does not spin on it").toBeTruthy();
    expect(note?.response, "kept for the next build, never 'carried into the build' the queued job will not build").toBe(KEPT_FOR_NEXT_BUILD);
    expect((await liveJobFor(p.id))!.id, "the queued build is left alone").toBe(queued.id);
    const row = (await readWebPropertyChange(env, p.id))!;
    const items = [{ item: "the ask", state: "done", done_when: [{ check: "it works on the preview", met: true }] }];
    await macReports(p.id, { phase: "BUILD", status: "ok", items, pr_url: row.pr_url, pr_number: 9, changed: true, head_sha: "q-1", check_state: "GREEN", preview_url: "https://p9q.west-peek-ventures.pages.dev" });
    const out = await tickFor(p.id);
    expect(out.outcome, out.summary).not.toBe("BLOCKED");
    expect(out.summary).toMatch(/BUILD queued/);
    expect(sent.slice(from).filter((m) => m.to === SCOOTER && m.text.includes("https://p9q.west-peek-ventures.pages.dev")), "the finished link goes out at once, never held (1 Jan 2027)").toHaveLength(1);
    const again = JSON.parse((await liveJobFor(p.id))!.job_json!) as LocalJobPayload;
    expect(again.rebuild!.changes, "his second reply is this build's job").toMatch(/sign-up form at the top/);
    // The first round is already built and its link already sent (1 Jan 2027), so the rebuild carries only the new reply.
  });

  it("PREVIEW: changes sent while the rebuild waits to start are built by that rebuild, so one preview carries both rounds", async () => {
    const p = await atPreview("preview waiting rebuild");
    const token = await p.token();
    const from = sent.length;
    await replyFrom(SCOOTER, "Please make the inquiry email subject read New inquiry", token);
    expect((await tickFor(p.id)).summary).toMatch(/Changes after the preview; BUILD queued/);
    const queued = (await liveJobFor(p.id))!;
    await replyFrom(SCOOTER, "Please put the sign-up form at the top. Can the homepage go live on its own?", token);
    await tickFor(p.id); // kept: the rebuild is queued
    await env.WP_OS_DB.prepare("UPDATE subscription_seat_run SET status = 'CLAIMED', claimed_by = 'mac-test-jobs', claimed_at = ?2, attempt_count = 1 WHERE id = ?1").bind(queued.id, new Date().toISOString()).run();
    const claimed = (await readRun(env, queued.id))!;
    const job = JSON.parse((await jobAsClaimed(env, claimed))!) as LocalJobPayload;
    expect(job.rebuild!.changes).toMatch(/New inquiry[\s\S]*sign-up form at the top/);
    const row = (await readWebPropertyChange(env, p.id))!;
    expect(row.rebuilt_for, "a retry of this build owes both").toBe(job.rebuild!.changes);
    const items = [{ item: "the ask", state: "done", done_when: [{ check: "it works on the preview", met: true }] }];
    expect((await reportRun(env, { runId: claimed.id, deviceId: "mac-test-jobs", outputText: JSON.stringify({ phase: "BUILD", status: "ok", items, pr_url: row.pr_url, pr_number: 9, changed: true, head_sha: "w-1", check_state: "GREEN", preview_url: "https://p9w.west-peek-ventures.pages.dev" }) })).accepted).toBe(true);
    expect((await tickFor(p.id)).outcome, "no second rebuild").toBe("BLOCKED");
    expect(sent.slice(from).filter((m) => m.to === SCOOTER && /preview ready/i.test(m.subject)), "one preview").toHaveLength(1);
  });

  it("LAND ONE PART NOW (26 Dec 2026): his yes for one part never approves the preview it sits on; the part is its own job", async () => {
    const p = await atPreview("preview part now");
    await replyFrom(SCOOTER, "Ship just the orange now", await p.token());
    const mail = { id: `inm_${crypto.randomUUID()}` };
    await env.WP_OS_DB.prepare(
      "INSERT INTO inbound_message (id, message_id, r2_key, from_address, to_address, subject, received_at, bytes, mail_authority_json, work_card_id, firm_scope) VALUES (?1, ?2, 'inbound/x', ?3, 'os@joinwestpeek.com', 'Re: Porter: blocked', ?4, 1, ?5, ?6, 'west-peek')",
    )
      .bind(mail.id, `${mail.id}@mail.gmail.com`, SCOOTER, new Date().toISOString(), JSON.stringify({ partner: SCOOTER }), p.id)
      .run();
    const brief = JSON.stringify({ decision: { kind: "approve", property: null, handOffTo: null, planApproved: null, holds: [], changes: false, landNow: { part: "the orange" } } });
    await env.WP_OS_DB.prepare("INSERT OR REPLACE INTO partner_understood (inbound_message_id, work_card_id, partner_email, state, firm_scope, brief_json) VALUES (?1, ?2, ?3, 'SENT', 'west-peek', ?4)").bind(mail.id, p.id, SCOOTER, brief).run();
    await tickFor(p.id);
    expect((await readWebPropertyChange(env, p.id))!.land_approved_at, "the preview he did not approve").toBeFalsy();
    const part = await env.WP_OS_DB.prepare("SELECT work_card_id AS id FROM work_card_land_now WHERE source_card_id = ?1").bind(p.id).first<{ id: string }>();
    expect(part?.id, "a job holding only that part").toBeTruthy();
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED' WHERE id = ?1").bind(part!.id).run();
  });

  it("ONE ROUND, EVERY REPLY (15 Nov 2026, wc_c548d043): replies while the rebuild is queued or on the Mac are all built before any preview, and the one preview marks every ask, whole", async () => {
    const p = await atPreview("preview round");
    const token = await p.token();
    // What the "Got it" stores for each email (partner_ask), recorded as already answered so the sweep sends no second one.
    let seq = 0;
    const asked = async (words: string) => {
      const m = `inm_round_${crypto.randomUUID()}`;
      await env.WP_OS_DB.prepare("INSERT INTO inbound_message (id, message_id, r2_key, from_address, to_address, subject, received_at, bytes, work_card_id, firm_scope) VALUES (?1, ?2, 'inbound/' || ?1 || '.eml', ?3, 'os@joinwestpeek.com', 'Re: preview', ?4, 10, ?5, 'west-peek')").bind(m, `<${m}@test>`, SCOOTER, new Date().toISOString(), p.id).run();
      await env.WP_OS_DB.prepare("INSERT INTO partner_understood (inbound_message_id, work_card_id, partner_email, state, firm_scope) VALUES (?1, ?2, ?3, 'SENT', 'west-peek')").bind(m, p.id, SCOOTER).run();
      await env.WP_OS_DB.prepare("INSERT INTO partner_ask (id, work_card_id, inbound_message_id, seq, words, firm_scope) VALUES (?1, ?2, ?3, ?4, ?5, 'west-peek')").bind(`pa_${crypto.randomUUID()}`, p.id, m, ++seq, words).run();
    };
    const previewsTo = (from: number) => sent.slice(from).filter((m) => m.to === SCOOTER && /preview/i.test(m.subject));
    const from = sent.length;
    await replyFrom(SCOOTER, "Please make the inquiry email subject read New inquiry", token);
    await asked("make the inquiry email subject read New inquiry");
    expect((await tickFor(p.id)).summary).toMatch(/Changes after the preview; BUILD queued/);
    // The second reply arrives while that BUILD is queued, the third once the Mac has taken it (#447 keeps both).
    await replyFrom(SCOOTER, "Please use labelled funnel lists on the dashboard", token);
    await asked("use labelled funnel lists on the dashboard");
    await tickFor(p.id);
    const run = (await liveJobFor(p.id))!;
    await env.WP_OS_DB.prepare("UPDATE subscription_seat_run SET status = 'CLAIMED', claimed_by = 'mac-test-jobs', claimed_at = ?2, attempt_count = attempt_count + 1 WHERE id = ?1").bind(run.id, new Date().toISOString()).run();
    await new Promise((r) => setTimeout(r, 5));
    await replyFrom(SCOOTER, "Please put less on the screen", token);
    await asked("put less on the screen");
    await tickFor(p.id);
    const row = (await readWebPropertyChange(env, p.id))!;
    const items = [{ item: "the ask", state: "done", done_when: [{ check: "it works on the preview", met: true }] }];
    expect((await reportRun(env, { runId: run.id, deviceId: "mac-test-jobs", outputText: JSON.stringify({ phase: "BUILD", status: "ok", items, pr_url: row.pr_url, pr_number: 9, changed: true, head_sha: "round-1", check_state: "GREEN", preview_url: "https://p9r.west-peek-ventures.pages.dev" }) })).accepted).toBe(true);
    const attemptsBefore = Number((await card(p.id)).work_attempts);
    const out = await tickFor(p.id);
    expect(out.outcome, "a build that missed a reply is not the round's reply").not.toBe("BLOCKED");
    expect(Number((await card(p.id)).work_attempts), "no attempt charged for the unfinished round").toBeLessThanOrEqual(attemptsBefore);
    expect(out.summary).toMatch(/BUILD queued/);
    expect(previewsTo(from), "the finished link goes out at once, never held for the next build (1 Jan 2027)").toHaveLength(1);
    const again = JSON.parse((await liveJobFor(p.id))!.job_json!) as LocalJobPayload;
    for (const w of [/labelled funnel lists/, /less on the screen/]) expect(again.rebuild!.changes).toMatch(w);
    await macReports(p.id, { phase: "BUILD", status: "ok", items, pr_url: row.pr_url, pr_number: 9, changed: true, head_sha: "round-2", check_state: "GREEN", preview_url: "https://p9r.west-peek-ventures.pages.dev" });
    expect((await tickFor(p.id)).outcome).toBe("BLOCKED");
    const mails = previewsTo(from);
    expect(mails, "the early link, then one preview for the whole round").toHaveLength(2);
    // The early link says honestly what it has and what is next; the rebuilt preview names what changed since.
    expect(mails[0]!.text).toContain('Done: "make the inquiry email subject read New inquiry"');
    expect(mails[0]!.text).toMatch(/Not done yet: "put less on the screen"/);
    for (const w of [/labelled funnel lists/, /less on the screen/]) expect(mails[1]!.text).toMatch(w);
  });

  it("PREVIEW: a remark about the site is a change to make — the rebuild carries it as THE job; a build that moved nothing is a failed attempt, never the same preview twice (28 Sep 2026)", async () => {
    const p = await atPreview("preview B2");
    const previews = async () => (await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM work_card_notice WHERE work_card_id = ?1 AND kind = 'PREVIEW'").bind(p.id).first<{ n: number }>())!.n;
    const before = await previews();
    await replyFrom(SCOOTER, "I don't know if people know they can scroll on the flyers to kinda make that thing", await p.token());
    expect((await tickFor(p.id)).summary).toMatch(/Changes after the preview; BUILD queued/);
    let row = (await readWebPropertyChange(env, p.id))!;
    expect(row.refresh_intent).toBe("CHANGES");
    expect(row.rebuilt_for, "his words are what the rebuild is for").toMatch(/scroll on the flyers/);
    // The Mac's job carries them as THIS RUN'S WHOLE JOB, not one answer among many.
    const job = JSON.parse((await liveJobFor(p.id))!.job_json!) as LocalJobPayload;
    expect(job.rebuild).toMatchObject({ intent: "CHANGES" });
    expect(job.rebuild!.changes).toMatch(/scroll on the flyers/);
    // The Mac verifies the old build, moves nothing, reports ok: a failed attempt, no email.
    await macReports(p.id, { phase: "BUILD", status: "ok", items: [{ item: "the ask", state: "done", done_when: [{ check: "it works on the preview", met: true }] }], pr_url: row.pr_url, pr_number: 9, check_state: "GREEN", preview_url: "https://p9b2.west-peek-ventures.pages.dev", changed: false, head_sha: "1a447a3" });
    const inert = await tickFor(p.id);
    expect(inert.outcome, inert.summary).not.toBe("BLOCKED");
    expect(inert.summary).toMatch(/BUILD moved nothing for the partner's request/);
    expect(await previews(), "no second copy of the same preview").toBe(before);
    expect((await readWebPropertyChange(env, p.id))!.refresh_intent, "the rebuild is still owed").toBe("CHANGES");
    expect(await lastFinding(p.id)).toMatch(/came back with no new commit on the branch/);
    // The next BUILD carries the same words; one that moves the branch is the fresh preview, and it says what changed in his words.
    expect((await tickFor(p.id)).summary).toMatch(/BUILD queued|BUILD is queued/);
    const again = JSON.parse((await liveJobFor(p.id))!.job_json!) as LocalJobPayload;
    expect(again.rebuild!.changes).toMatch(/scroll on the flyers/);
    await macReports(p.id, { phase: "BUILD", status: "ok", items: [{ item: "the ask", state: "done", done_when: [{ check: "it works on the preview", met: true }] }], pr_url: row.pr_url, pr_number: 9, check_state: "GREEN", preview_url: "https://p9b2.west-peek-ventures.pages.dev", changed: true, head_sha: "6f943e3" });
    expect((await tickFor(p.id)).outcome).toBe("BLOCKED");
    expect(await previews()).toBe(before + 1);
    const c = await card(p.id);
    expect(String(c.block_needed)).toMatch(/^Waiting on: your word on the preview[\s\S]*Why: every site change previews before it goes live[\s\S]*To clear it by email: reply "approved"[\s\S]*PREVIEW READY\./);
    expect(String(c.block_needed)).toMatch(/Changed since the last preview, as you asked: "I don't know if people know they can scroll on the flyers/);
    row = (await readWebPropertyChange(env, p.id))!;
    expect(row.refresh_intent).toBeNull();
    // A materials check afterwards ("preview") no longer claims that change.
    await replyFrom(SCOOTER, "preview", await p.token());
    await tickFor(p.id);
    expect((await readWebPropertyChange(env, p.id))!.rebuilt_for).toBeNull();
  });

  /**
   * 13 Nov 2026: "Do you have a link to the dashboard yet?" on a job's thread was answered "I don't know that one for
   * certain, so I've passed it to Sequoia" and "Nothing is being built for this", with the preview link on the card —
   * and nothing reached Sequoia but an in-app line. The card answers first; "passed" means an email to her.
   */
  it("PREVIEW: a question Porter is not sure of is answered from the card's own state, never 'passed to Sequoia' while the card has the answer", async () => {
    const q = await atPreview("preview Q1");
    const before = sent.length;
    await replyFrom(SCOOTER, "Do you know for certain where I can see it?", await q.token());
    expect((await tickFor(q.id)).outcome).toBe("BLOCKED");
    const link = String((await readWebPropertyChange(env, q.id))!.preview_url).match(/https:\/\/[^\s]+pages\.dev/)![0];
    expect(answererFacts?.join(" "), "the answerer is handed the card's state").toContain("The preview is at");
    const mails = sent.slice(before).filter((m) => m.to === SCOOTER && /answered/.test(m.subject));
    expect(mails).toHaveLength(1);
    expect(mails[0]!.text).toContain("The preview is at");
    expect(mails[0]!.text).toContain(new URL(link).hostname.split(".").slice(-3).join("."));
    expect(mails[0]!.text).not.toMatch(/passed it to Sequoia|Nothing is being built for this/);
    expect(sent.slice(before).filter((m) => m.to === SEQUOIA), "nothing is sent to her: the card had the answer").toHaveLength(0);
    expect((await readWebPropertyChange(env, q.id))!.land_approved_at, "a question lands nothing").toBeNull();
  });
});
