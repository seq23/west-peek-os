import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import { openAssignmentCard } from "../src/worker/services/dealIntake";
import { EMAILED_TASK_LIMITS } from "../src/shared/intake/partnerAuthority";
import { claimNextCard, sweepOnce, type SweepCard } from "../src/worker/services/workSweep";
import { keywordIntent, type ReplyIntentReader } from "../src/worker/services/replyIntent";
import { opensWithApproval } from "../src/shared/work/approvalReply";
import type { QuestionAnswerer } from "../src/worker/services/questionRouting";
import { reportRun, type SeatRunRow } from "../src/worker/ai/subscriptionSeats";
import { readParts, readWebPropertyChange, runWebPropertyChangeCard } from "../src/worker/services/webPropertyChange";
import { steerFromReply } from "../src/worker/services/emailThread";
import { threadReference } from "../src/shared/email/thread";
import type { FirstReadDecision } from "../src/worker/services/partnerUnderstood";
import { decideReplyWords, sendPartsWhereTheyBelong, otherOpenJobs, otherJobsText, namesItsOwnOwner } from "../src/worker/services/firstReadDecides";
import { parseUnderstood } from "../src/worker/services/partnerUnderstood";
import { readsSites } from "./helpers/siteReader";

// The site each email is about is the model's read of it (9 Dec 2026); these plain fixtures are read by the stand-in.
/** The plan's second read (D9), answered where the model is called: null = no model answered it. */
const secondRead = vi.hoisted(() => ({ answer: null as null | { waitForHim: boolean; sites: string[] }, asked: 0 }));
vi.mock("../src/worker/ai/runAi", async (orig) => {
  const real = (await import("./helpers/siteStandIn")).withSiteRead(await orig());
  return {
    ...real,
    runAi: (async (e: Parameters<typeof real.runAi>[0], input: Parameters<typeof real.runAi>[1]) => {
      const prompt = (input as { inputs?: string[] }).inputs?.join("\n") ?? "";
      if (!prompt.includes("waitForHim: true only when")) return real.runAi(e, input);
      secondRead.asked++;
      if (!secondRead.answer) return real.runAi(e, input);
      return { run: { id: "run_plan_read", status: "COMPLETED", output_text: JSON.stringify(secondRead.answer), failure_reason: null } } as never;
    }) as typeof real.runAi,
  };
});

/**
 * THE FIRST READ DECIDES (owner ruling, 19 Nov 2026). Claude's first read of a partner email is the authority for what
 * moves a Porter job; the keyword rules act only when no first read exists after the ten-minute wait, and say so.
 * Each decision the partner tail patched one phrase at a time (#531, #542, #546) has two proofs here, with his own
 * phrasing (or the variant the keywords still misread): a stubbed first read that disagrees with the keywords wins,
 * and with no first read nothing moves until the wait is over, then the keywords act and are logged.
 */

let t: TestDb;
let env: Env;
const sent: Array<{ to: string; subject: string; text: string }> = [];
const SCOOTER = "scooter@westpeek.ventures";
const GOOD_AUTH = (who: string) => `mx.cloudflare.net; spf=pass smtp.mailfrom=${who}; dkim=pass header.d=westpeek.ventures; dmarc=pass`;
const FOLDER = "1AbCdEfGhIjKlMnOpQrStUv";
const SIGNED_TOPBARZ = "get in line button needs to be a square not an oval to be consistent\n\n/booth needs rename to /upload\n\nSequoia Taylor\nGeneral Partner\nWest Peek Ventures <https://westpeek.ventures>\nDisclosures <https://westpeek.ventures/disclosures>";
/** No reader answered at the door: every lane out (the shape `replyReaderOver` returns then). */
const noReader: ReplyIntentReader = async (_e, input) => ({ kind: "CONTINUE", changes: input.text, question: null, reading: { kind: "ANSWERS", text: input.text }, approves: false, source: "FALLBACK", door: null, seat: null, nothing: false, reason: "no reader answered", aiRunId: null });

let clock = Date.now();
const nextTickTime = (): Date => new Date((clock += 3 * 60_000));
/** The same deterministic intent reader the reply suite uses: "please/make/swap/…" are changes, the rest goes ahead. */
const fakeIntentReader: ReplyIntentReader = async (_env, input) => {
  const t = input.text;
  // The fake stands in for the model, which reads the one-word replies ("approved", "hold off") as the word lists do.
  const words = keywordIntent(t);
  // A model carries his whole words as the change (replyIntent.ts#fromReader), never the cut the word lists make.
  if (words) return { ...words, changes: words.changes === null ? null : t, source: "MODEL" as const, reason: "fake reader" };
  const base = { reading: { kind: "ANSWERS" as const, text: t }, approves: opensWithApproval(t), aiRunId: null, source: "MODEL" as const, reason: "fake reader" };
  if (/let'?s not|hold on|hold off|\bstop\b|\bwait\b/i.test(t)) return { ...base, reading: { kind: "REFUSED" as const, text: t }, approves: false, kind: "STOP", changes: null, question: null };
  const question = /\?/.test(t) ? (t.match(/[^.\n]*\?/)?.[0] ?? t).trim() : null;
  const changes = /\b(but|make|swap|use|instead|please)\b/i.test(t) ? t.replace(/[^.\n]*\?/, "").trim() || null : null;
  if (question) return { ...base, kind: "QUESTION", changes, question };
  return { ...base, kind: "CONTINUE", changes, question: null };
};
const fakeAnswerer: QuestionAnswerer = async (_env, input) => ({ confident: true, answer: `Yes — ${input.question.slice(0, 60)}`, reason: "fake", aiRunId: null });
const RUNNERS = { webPropertyChange: (e: Env, c: SweepCard) => runWebPropertyChangeCard(e, c, undefined, undefined, fakeAnswerer, fakeIntentReader) };
/**
 * Would the sweep start this card right now (real time)? Claims until it gets this card or nothing, then gives every
 * claim back. The wait for the first read is the sweep's own (`claimNextCard`): a card whose partner email is younger
 * than ten minutes with no settled first read is never started.
 */
async function sweepWouldStart(id: string): Promise<boolean> {
  const taken: string[] = [];
  let hit = false;
  for (let i = 0; i < 12; i++) {
    const c = await claimNextCard(env, new Date());
    if (!c) break;
    taken.push(c.id);
    if (c.id === id) {
      hit = true;
      break;
    }
  }
  for (const c of taken) await env.WP_OS_DB.prepare("UPDATE work_card SET lease_until = NULL, work_attempts = MAX(COALESCE(work_attempts, 1) - 1, 0) WHERE id = ?1").bind(c).run();
  return hit;
}

async function tickFor(id: string) {
  for (let i = 0; i < 8; i++) {
    const out = await sweepOnce(env, nextTickTime(), RUNNERS);
    if (out.card?.id === id) return out;
  }
  throw new Error(`the sweep never reached ${id}`);
}
const card = async (id: string) => (await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1").bind(id).first<Record<string, unknown>>())!;
const liveJob = (id: string) => env.WP_OS_DB.prepare("SELECT * FROM subscription_seat_run WHERE work_card_id = ?1 AND run_kind = 'LOCAL_JOB' AND status IN ('QUEUED','CLAIMED') ORDER BY created_at DESC LIMIT 1").bind(id).first<SeatRunRow & { job_json?: string }>();
const decisionsLogged = async (id: string) =>
  ((await env.WP_OS_DB.prepare("SELECT payload_json FROM event_record WHERE object_id = ?1 AND event_type = 'partner_reply.first_read_decides' ORDER BY rowid").bind(id).all<{ payload_json: string }>()).results ?? []).map((r) => JSON.parse(r.payload_json) as { what: string; used: string; first_read: string | null; keyword: string });

async function macReports(cardId: string, report: Record<string, unknown>): Promise<void> {
  const run = await env.WP_OS_DB.prepare("SELECT * FROM subscription_seat_run WHERE work_card_id = ?1 AND run_kind = 'LOCAL_JOB' AND status = 'QUEUED'").bind(cardId).first<SeatRunRow>();
  expect(run, "a LOCAL_JOB was parked for the Mac").not.toBeNull();
  await env.WP_OS_DB.prepare("UPDATE subscription_seat_run SET status = 'CLAIMED', claimed_by = 'mac-test-jobs', claimed_at = ?2, attempt_count = attempt_count + 1 WHERE id = ?1").bind(run!.id, new Date().toISOString()).run();
  expect((await reportRun(env, { runId: run!.id, deviceId: "mac-test-jobs", outputText: JSON.stringify(report) })).accepted).toBe(true);
}

async function replyFrom(written: string, token: string, messageId: string | null = null) {
  const raw = [`From: ${SCOOTER}`, "To: os@joinwestpeek.com", "Subject: Re: Porter: preview", "", written, "", "On Thu, 19 Nov 2026 at 09:02, Porter <os@westpeek.ventures> wrote:", "> The preview is ready."].join("\n");
  return steerFromReply(env, { fromHeader: `<${SCOOTER}>`, authenticationResults: GOOD_AUTH(SCOOTER), subject: "Re: Porter: preview", raw, inReplyTo: threadReference(token), references: null, emlKey: null, messageId });
}

/**
 * HIS EMAIL ON THE CARD, as the door stores it, and (when given) its first read's decision. `at` is when it arrived;
 * with no decision and no Got it row the first read is still due.
 */
async function hisEmail(cardId: string, at: string, decision?: Partial<FirstReadDecision>, messageId?: string, questions: string[] = []): Promise<string> {
  const id = `inm_${crypto.randomUUID().slice(0, 8)}`;
  await env.WP_OS_DB.prepare(
    "INSERT INTO inbound_message (id, message_id, r2_key, from_address, to_address, subject, received_at, bytes, mail_authority_json, work_card_id, firm_scope) VALUES (?1, ?2, ?3, ?4, 'os@joinwestpeek.com', 'Re: Porter', ?5, 10, ?6, ?7, 'west-peek')",
  )
    .bind(id, messageId ?? `<${id}@test>`, `inbound/${id}.eml`, SCOOTER, at, JSON.stringify({ partner: SCOOTER }), cardId)
    .run();
  if (decision) {
    const full: FirstReadDecision = { kind: "change", property: null, handOffTo: null, planApproved: null, holds: [], ...decision };
    await env.WP_OS_DB.prepare("INSERT INTO partner_understood (inbound_message_id, work_card_id, partner_email, state, brief_json, reader) VALUES (?1, ?2, ?3, 'SENT', ?4, 'CLAUDE')")
      .bind(id, cardId, SCOOTER, JSON.stringify({ decision: full, holds: [], questions, unclear: [], files: [] }))
      .run();
  }
  return id;
}

/** The whole reply timeline moved back: preview 20 minutes ago, his reply and its email `minutes` ago. */
async function aged(cardId: string, inm: string, minutes: number): Promise<void> {
  const ago = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
  await env.WP_OS_DB.prepare("UPDATE web_property_change SET preview_emailed_at = ?2 WHERE work_card_id = ?1").bind(cardId, ago(20)).run();
  await env.WP_OS_DB.prepare("UPDATE work_card SET block_answered_at = ?2 WHERE id = ?1").bind(cardId, ago(minutes)).run();
  await env.WP_OS_DB.prepare("UPDATE inbound_message SET received_at = ?2 WHERE id = ?1").bind(inm, ago(minutes)).run();
}

async function opened(subject: string, raw: string, readWords?: ReplyIntentReader): Promise<string> {
  const chiefId = await openAssignmentCard(env, { subject, partnerAddress: SCOOTER, chiefOfStaff: "Walker", raw, limits: EMAILED_TASK_LIMITS, emlKey: null, ...(readWords ? { readWords } : {}) });
  return /Handed to Porter as work card (wc_[a-z0-9-]+)/.exec(String((await card(chiefId)).description))![1]!;
}

/** A job at its preview, waiting on his word: the plan approved by the request, a green build, one preview sent. */
async function atPreview(subject: string): Promise<{ id: string; token: string }> {
  // Every preview job here is a westpeek.ventures job; the subject is only its label ("el topbarz holiday"), so the read says so.
  const id = await opened(subject, `${subject}: westpeek.ventures — package: https://drive.google.com/drive/folders/${FOLDER}${subject.replace(/\W/g, "").slice(0, 6)}`, readsSites(["westpeek.ventures"]));
  await tickFor(id);
  await macReports(id, { phase: "PLAN", status: "ok", accounting: [{ ask: "what the partner asked for", how: "build", done_when: ["it works on the preview"] }], document: "# Plan", decided: [], asks: [{ question: "Lift the orange?", recommended: "Yes." }], publish_ready: true, placeholders: [] });
  await tickFor(id);
  await macReports(id, { phase: "BUILD", status: "ok", items: [{ item: "the ask", state: "done", done_when: [{ check: "it works on the preview", met: true }] }], pr_url: `https://github.com/seq23/join-west-peek-main/pull/${Math.floor(Math.random() * 9000) + 100}`, pr_number: 9, check_state: "GREEN", preview_url: "https://p9.west-peek-ventures.pages.dev" });
  expect((await tickFor(id)).outcome).toBe("BLOCKED");
  const token = (await env.WP_OS_DB.prepare("SELECT token FROM email_thread WHERE object_id = ?1 ORDER BY created_at DESC LIMIT 1").bind(id).first<{ token: string }>())!.token;
  return { id, token };
}

/** His reply arrives and is filed on the card; returns his stored email (no first read yet unless a decision is given). */
async function replies(p: { id: string; token: string }, words: string, decision?: Partial<FirstReadDecision>, questions: string[] = []): Promise<string> {
  const messageId = `fr_${crypto.randomUUID().slice(0, 8)}@test`;
  await replyFrom(words, p.token, messageId);
  const answeredAt = String((await card(p.id)).block_answered_at);
  const inm = await hisEmail(p.id, answeredAt, decision, messageId, questions);
  // The first read is in: what his reply says about the card itself is decided now, as partnerUnderstood.ts does.
  if (decision) await decideReplyWords(env, { inboundId: inm, messageId, receivedAt: answeredAt, decision: { kind: "change", property: null, handOffTo: null, planApproved: null, holds: [], ...decision } });
  return inm;
}

const freshDb = async () => {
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
      sent.push({ to: body.to[0]!, subject: body.subject, text: body.text });
      return new Response(JSON.stringify({ id: `re_${sent.length}` }), { status: 200 });
    }
    throw new Error(`unexpected fetch in test: ${String(url)}`);
  });
  await env.WP_OS_DB.prepare("UPDATE ai_employee SET status = 'ACTIVE' WHERE id IN ('aie_porter', 'aie_walker', 'aie_wren')").run();
  await env.WP_OS_DB.prepare("INSERT INTO web_property_registry (id, host, repo, site, words_json) VALUES ('wpr_topbarz_test', 'voting.topbarz.xyz', 'topbarz-voting', '.', '[\"top barz\",\"topbarz\",\"the voting site\"]')").run();
};
beforeAll(freshDb);

afterAll(async () => {
  vi.unstubAllGlobals();
  await disposeTestDb(t);
});

const APPROVED_PUBLISH = "Hey Porter!\n\nApproved. Please publish the new site and the privacy pages, as directed in my last email. Keep Clarity off.\n\nPlease send the live links when complete.";
const QUIET_CHANGE = "Looks great to me — one thing, the footer still says 2025.";

describe("land / publish (#531)", () => {
  it("'Hey Porter! Approved. Please publish …': the first read's approve lands the preview now, over the keywords' rebuild", async () => {
    const p = await atPreview("fr land");
    await replies(p, APPROVED_PUBLISH, { kind: "approve" });
    const out = await tickFor(p.id);
    expect(out.summary).toMatch(/Landing approved after the preview; LAND queued/);
    const row = (await readWebPropertyChange(env, p.id))!;
    expect(row.refresh_intent, "no rebuild of a preview he approved").toBeNull();
    expect(row.land_approved_at).toBeTruthy();
    expect(row.land_approved_by).toBe("fu_scooter_taylor");
    expect((await liveJob(p.id))?.purpose).toMatch(/LAND/);
    expect((await decisionsLogged(p.id)).at(-1)).toMatchObject({ used: "FIRST_READ", first_read: "approve" });
  });

  it("with no first read nothing moves for ten minutes; then the keywords act (rebuild + landing approval) and say so", async () => {
    const p = await atPreview("fr land fallback");
    const inm = await replies(p, APPROVED_PUBLISH);
    expect(await sweepWouldStart(p.id), "his words wait for the first read").toBe(false);
    let row = (await readWebPropertyChange(env, p.id))!;
    expect([row.refresh_intent, row.land_approved_at]).toEqual([null, null]);
    await aged(p.id, inm, 11);
    await tickFor(p.id);
    row = (await readWebPropertyChange(env, p.id))!;
    expect(row.refresh_intent, "the keyword path: his words rebuilt").toBe("CHANGES");
    expect(row.land_approved_at, "…and it lands on green").toBeTruthy();
    expect((await decisionsLogged(p.id)).at(-1)).toMatchObject({ what: "the reply to the preview", used: "KEYWORD", first_read: null });
  });
});

describe("rebuild", () => {
  it("a quiet change the keywords read as go-ahead: the first read's change rebuilds, nothing lands", async () => {
    const p = await atPreview("fr rebuild");
    await replies(p, QUIET_CHANGE, { kind: "change" });
    await tickFor(p.id);
    const row = (await readWebPropertyChange(env, p.id))!;
    expect(row.refresh_intent).toBe("CHANGES");
    expect(row.land_approved_at, "a change lands nothing").toBeNull();
    expect((await decisionsLogged(p.id)).at(-1)).toMatchObject({ used: "FIRST_READ", first_read: "change", keyword: null });
  });

  it("with no first read it waits, then the keywords read it as go-ahead and land it, logged as the fallback", async () => {
    const p = await atPreview("fr rebuild fallback");
    const inm = await replies(p, QUIET_CHANGE);
    expect(await sweepWouldStart(p.id)).toBe(false);
    expect((await readWebPropertyChange(env, p.id))!.land_approved_at).toBeNull();
    await aged(p.id, inm, 11);
    await tickFor(p.id);
    expect((await readWebPropertyChange(env, p.id))!.land_approved_at).toBeTruthy();
    expect((await decisionsLogged(p.id)).at(-1)).toMatchObject({ used: "KEYWORD" });
  });
});

/** Scooter's two replies to the preview, 1 Dec 2026 (wc_e1d13d5c), cut to their shape: numbered changes, questions, "two more". (His "Not approved yet" opener is left out: this
 * suite's stand-in door reader holds on it by keyword, which the real reader did not; the first read is what is tested.) */
const NOT_APPROVED_YET = "Hey Porter!\n\nChanges to the community site first, then everything goes live together. Here they are:\n\n1. Above the form, this line: \"It's free to join.\"\n2. The Join button should read \"Join the other X community members\". How many real members are in Network OS today? Use the real number.\n5. Pitch competitions: the button reads \"Apply now\".\n\nSend me the new preview when these are in.";
const TWO_MORE = "Hey Porter!\n\nTwo more for the list:\n\n12. Podcast page order: most recent episode at the top.\n\n13. Give & Take copy, on both the page and the homepage tile, exactly this.";

describe("changes beside a question or an approval (1 Dec 2026, wc_e1d13d5c)", () => {
  it("numbered changes with a question, read 'question' with changes asked: rebuilt with his words AND the question answered; nothing lands", async () => {
    const p = await atPreview("fr changes and question");
    const before = sent.length;
    await replies(p, NOT_APPROVED_YET, { kind: "question", changes: true }, ["How many real members are in Network OS today?"]);
    await tickFor(p.id);
    const row = (await readWebPropertyChange(env, p.id))!;
    expect(row.refresh_intent, "his changes are rebuilt, not dropped").toBe("CHANGES");
    expect(row.rebuilt_for).toContain("Apply now");
    expect(row.land_approved_at, "a refused preview never lands").toBeNull();
    expect((await liveJob(p.id))?.purpose).not.toMatch(/LAND/);
    expect(sent.slice(before).some((m) => m.to === SCOOTER && /How many real members/.test(m.text)), "his question is answered by email").toBe(true);
    expect((await decisionsLogged(p.id)).at(-1)).toMatchObject({ used: "FIRST_READ", first_read: "change (read question, with changes asked)" });
  });

  it("'Two more for the list', read 'approve' with changes asked: rebuilt with a new preview to come, never LAND", async () => {
    const p = await atPreview("fr two more");
    await replies(p, TWO_MORE, { kind: "approve", changes: true });
    const out = await tickFor(p.id);
    expect(out.summary).not.toMatch(/LAND queued/);
    const row = (await readWebPropertyChange(env, p.id))!;
    expect(row.refresh_intent).toBe("CHANGES");
    expect(row.land_approved_at, "no landing approval from a reply that adds changes").toBeNull();
    expect((await liveJob(p.id))?.purpose).not.toMatch(/LAND/);
  });

  it("an approval with no change asked still lands (#531 kept)", async () => {
    const p = await atPreview("fr approve no change");
    await replies(p, APPROVED_PUBLISH, { kind: "approve", changes: false });
    expect((await tickFor(p.id)).summary).toMatch(/Landing approved after the preview; LAND queued/);
  });
});

describe("hand-off refusal (#546)", () => {
  const notHandedOff = (from: number) => sent.slice(from).filter((m) => m.to === SCOOTER && /not handed off/i.test(m.subject));

  it("'Please move it to Productions dashboard project': the first read sees no hand-off, so no refusal and his change is built", async () => {
    const p = await atPreview("fr move");
    const before = sent.length;
    await replies(p, "Hey Porter!\n\nPlease move it to Productions dashboard project. Nothing about Top Barz should change.", { kind: "change", handOffTo: null });
    await tickFor(p.id);
    expect(notHandedOff(before), "never a 'not handed off' email").toHaveLength(0);
    expect((await readWebPropertyChange(env, p.id))!.refresh_intent).toBe("CHANGES");
    // The word lists never ran while the first read was there: no "hand to Productions" guess to overrule or log.
    const logged = await decisionsLogged(p.id);
    expect(logged.find((d) => d.what === "the hand-off"), "no keyword hand-off read").toBeUndefined();
    expect(logged.filter((d) => d.keyword !== null && d.used === "FIRST_READ"), "nothing the word lists read beside a first read").toEqual([]);
  });

  it("'Hey Porter!' read as handOffTo 'Porter' on Porter's own card (wc_540eb071, 15 Dec): no refusal email, no hand-off, his change is built", async () => {
    const p = await atPreview("fr hey porter");
    expect((await card(p.id)).owner_id).toBe("aie_porter");
    const before = sent.length;
    await replies(p, "Hey Porter!\n\nLet's put just the Top Voted button live. Keep Shuffled as the default.", { kind: "change", handOffTo: "Porter" });
    await tickFor(p.id);
    expect(notHandedOff(before), "greeting the card's own owner is never a hand-off").toHaveLength(0);
    expect((await readWebPropertyChange(env, p.id))!.refresh_intent).toBe("CHANGES");
    expect((await decisionsLogged(p.id)).find((d) => d.what === "the hand-off")).toBeUndefined();
  });

  it("namesItsOwnOwner: the card's own agent only, never a partner or a missing owner", () => {
    expect(namesItsOwnOwner("Porter", "aie_porter")).toBe(true);
    expect(namesItsOwnOwner(" @porter ", "aie_porter")).toBe(true);
    expect(namesItsOwnOwner("Scooter", "aie_porter")).toBe(false);
    expect(namesItsOwnOwner("Walker", "aie_porter")).toBe(false);
    expect(namesItsOwnOwner("Porter", null)).toBe(false);
    expect(namesItsOwnOwner("", "aie_porter")).toBe(false);
  });

  it("'Hand this to Bob.' with no first read: nothing is said or done at the door, before the wait or after it; the word lists never decide in the read's place", async () => {
    const p = await atPreview("fr bob");
    const before = sent.length;
    const inm = await replies(p, "Hand this to Bob.");
    expect(notHandedOff(before), "the door does not refuse before the first read").toHaveLength(0);
    expect(await sweepWouldStart(p.id)).toBe(false);
    await aged(p.id, inm, 11);
    // Past the old ten-minute fallback, ticks with no reader answering (her 10 Dec ruling: nothing acted on before the read).
    for (let i = 0; i < 4; i++) await sweepOnce(env, new Date(), RUNNERS);
    const row = await env.WP_OS_DB.prepare("SELECT state, detail FROM partner_understood WHERE inbound_message_id = ?1").bind(inm).first<{ state: string; detail: string }>();
    expect(row?.state, "still waiting for a reader").toBe("CLAIMED");
    expect(row?.detail).toMatch(/^WAITING_FOR_READER/);
    expect(notHandedOff(before), "nothing refused on the word lists").toHaveLength(0);
    expect(await sweepWouldStart(p.id), "the card is not started").toBe(false);
    expect((await readWebPropertyChange(env, p.id))!.land_approved_at, "and nothing lands").toBeNull();
    expect((await decisionsLogged(p.id)).find((d) => d.what === "the hand-off"), "no keyword decision taken").toBeUndefined();
  });
});

describe("plan approval (#546)", () => {
  const planReport = { phase: "PLAN", status: "ok", accounting: [{ ask: "quote tool", how: "build", done_when: ["it works on the preview"] }], document: "# Plan: quote tool", decided: [], asks: [{ question: "Contingency on owner hours?", recommended: "Yes." }], publish_ready: true, placeholders: [] };

  it("'Let me review the plan before anything is built': the first read's planApproved:false holds the plan the keywords would approve", async () => {
    const id = await opened("fr plan", `quote tool: westpeek.ventures. Let me review the plan before anything is built. package: https://drive.google.com/drive/folders/${FOLDER}frplan`);
    await hisEmail(id, new Date(Date.now() - 60_000).toISOString(), { kind: "change", planApproved: false });
    await tickFor(id);
    await macReports(id, planReport);
    await tickFor(id);
    expect((await card(id)).state).toBe("BLOCKED");
    expect((await readWebPropertyChange(env, id))!.plan_approved_at, "never approved on his behalf").toBeNull();
    expect((await decisionsLogged(id)).find((d) => d.what === "whether the plan waits for him")).toMatchObject({ used: "FIRST_READ", first_read: "waits for him", keyword: "approved" });
  });

  it("'Please confirm the plan' with no first read: the keywords hold the plan, logged as the fallback", async () => {
    const id = await opened("fr plan fallback", `quote tool: westpeek.ventures. Please confirm the plan and remaining gaps. package: https://drive.google.com/drive/folders/${FOLDER}frplfb`);
    await hisEmail(id, new Date(Date.now() - 11 * 60_000).toISOString());
    await tickFor(id);
    await macReports(id, planReport);
    await tickFor(id);
    expect((await readWebPropertyChange(env, id))!.plan_approved_at).toBeNull();
    expect(String((await card(id)).description)).toMatch(/no model answered: keyword fallback \(whether the plan waits for him: waits for him\)/);
  });

  it("a first read that says nothing about the plan is asked again before any keyword, once, and its answer holds it", async () => {
    // No keyword here reads as "show me first", so only the second read can hold this plan.
    const id = await opened("fr plan open", `quote tool: westpeek.ventures. I'd like to sign off on your approach before you start. package: https://drive.google.com/drive/folders/${FOLDER}frplop`);
    await hisEmail(id, new Date(Date.now() - 11 * 60_000).toISOString(), { sites: ["westpeek.ventures"] });
    secondRead.answer = { waitForHim: true, sites: ["westpeek.ventures"] };
    secondRead.asked = 0;
    try {
      await tickFor(id);
      await macReports(id, planReport);
      await tickFor(id);
      await tickFor(id).catch(() => undefined);
    } finally {
      secondRead.answer = null;
    }
    expect((await readWebPropertyChange(env, id))!.plan_approved_at, "never approved on a keyword").toBeNull();
    expect((await card(id)).state).toBe("BLOCKED");
    const logged = (await decisionsLogged(id)).filter((d) => d.what === "whether the plan waits for him");
    expect(logged[0]).toMatchObject({ used: "READ_AGAIN", first_read: "waits for him", keyword: "approved" });
    expect(logged.some((d) => d.used === "KEYWORD")).toBe(false);
    expect(secondRead.asked, "asked once per email; the release loop reuses the answer").toBe(1);
  });
});

describe("a request naming two sites plans both (25 Dec, D9)", () => {
  const BOTH = `quote tool on westpeek.ventures, and the same button on voting.topbarz.xyz. package: https://drive.google.com/drive/folders/${FOLDER}two`;
  const two = ["westpeek.ventures", "voting.topbarz.xyz"];
  const hosts = async (id: string) => (await readParts(env, id)).map((p) => p.property_host).sort();

  it("the first read's list of sites is planned, though the door filed only one", async () => {
    // The door misread it as one site, as it did his /nye request.
    const id = await opened("two sites read", `${BOTH}a`, readsSites(["westpeek.ventures"]));
    expect(await hosts(id)).toEqual([]);
    await hisEmail(id, new Date(Date.now() - 11 * 60_000).toISOString(), { sites: two, planApproved: true });
    await tickFor(id);
    expect(await hosts(id)).toEqual([...two].sort());
    expect((await readWebPropertyChange(env, id))!.target_repo).toContain(" + ");
    expect(String((await card(id)).title)).toContain("voting.topbarz.xyz");
  });

  it("a first read silent on the sites: the model reads again and both are planned", async () => {
    const id = await opened("two sites again", `${BOTH}b`, readsSites(["westpeek.ventures"]));
    await hisEmail(id, new Date(Date.now() - 11 * 60_000).toISOString(), { planApproved: true });
    secondRead.answer = { waitForHim: false, sites: two };
    try {
      await tickFor(id);
    } finally {
      secondRead.answer = null;
    }
    expect(await hosts(id)).toEqual([...two].sort());
    const site = (await decisionsLogged(id)).find((d) => d.what === "the site");
    expect(site).toMatchObject({ used: "READ_AGAIN" });
  });

  describe("with no model to read again", () => {
    let shared: { t: typeof t; env: typeof env };
    beforeAll(async () => {
      shared = { t, env };
      await freshDb();
    });
    afterAll(async () => {
      await disposeTestDb(t);
      ({ t, env } = shared);
    });

    it("a site we do not have is said on the card when no model can read the email again", async () => {
      const id = await opened("two sites left out", `${BOTH}d`, readsSites(["westpeek.ventures"]));
      await hisEmail(id, new Date(Date.now() - 11 * 60_000).toISOString(), { sites: ["westpeek.ventures", "nowhere.example"], planApproved: true });
      await tickFor(id);
      expect(String((await card(id)).description).split("Left out of this plan, because it is no site on the registry: nowhere.example")).toHaveLength(2);
    });
  });

  it("a first read naming a site we do not have is not trusted as the whole list: the model reads again", async () => {
    const id = await opened("two sites unknown", `${BOTH}c`, readsSites(["westpeek.ventures"]));
    await hisEmail(id, new Date(Date.now() - 11 * 60_000).toISOString(), { sites: ["westpeek.ventures", "nowhere.example"], planApproved: true });
    secondRead.answer = { waitForHim: false, sites: two };
    try {
      await tickFor(id);
    } finally {
      secondRead.answer = null;
    }
    expect(await hosts(id)).toEqual([...two].sort());
  });
});

describe("re-target the property (#542)", () => {
  /*
   * His 19 Nov words said "not connected to Top Barz"; the keywords now judge that whole sentence and no longer file it
   * there (tests/wholeSentence.test.ts). A mention the keywords still misread keeps the first read's proof honest.
   */
  const REQUEST = `Hey Porter!\n\nOne combined update for the Productions dashboard. Top Barz keeps its look as it is.\n\n1. Quote tool\n\npackage: https://drive.google.com/drive/folders/${FOLDER}`;

  it("the first read's property re-targets the job the keywords filed under Top Barz, before the plan is parked", async () => {
    const id = await opened("fr site", `${REQUEST}site01`);
    expect((await readWebPropertyChange(env, id))!.target_repo, "the keywords' pick").toBe("topbarz-voting");
    await hisEmail(id, new Date(Date.now() - 60_000).toISOString(), { kind: "change", property: "westpeekproductions.com" });
    await tickFor(id);
    const row = (await readWebPropertyChange(env, id))!;
    expect([row.target_repo, row.property_host]).toEqual(["join-west-peek-main", "westpeekproductions.com"]);
    expect(JSON.parse(String((await liveJob(id))?.job_json ?? "{}")).target_repo, "the PLAN is parked for the repo he meant").toBe("join-west-peek-main");
    expect((await decisionsLogged(id)).find((d) => d.what === "the site")).toMatchObject({ used: "FIRST_READ", first_read: "westpeekproductions.com", keyword: "voting.topbarz.xyz" });
  });

  /*
   * 9 Dec 2026 (wc_875da6aa): "topbarz edits from scooter", her own words, signed with a signature that links
   * westpeek.ventures. The door filed it under the ventures site; the first read moved it to Top Barz. "Got it" must not
   * state the door's guess as fact, and the card must not keep the wrong site in its title.
   */
  it("a signature's site vs the words: the door's read files it under Top Barz, and its Got it names Top Barz, never the signature's site", async () => {
    const before = sent.length;
    const id = await opened("topbarz edits from scooter", SIGNED_TOPBARZ);
    expect((await readWebPropertyChange(env, id))!.property_host, "the read's site").toBe("voting.topbarz.xyz");
    const gotIt = sent.slice(before).find((m) => /Got it/i.test(m.subject));
    // The site it states is the read's; her own words (signature and all) are quoted back below it, as written.
    expect(gotIt?.text, "Got it names the site the email is about").toMatch(/Property: voting\.topbarz\.xyz\n/);
    expect(gotIt?.text.replace(/• Your words: .*/g, ""), "and never the signature's").not.toMatch(/westpeek\.ventures/);
    expect(String((await card(id)).title)).not.toMatch(/westpeek\.ventures/);
  });

  it("no door read: no job is opened on the signature's guess and no Got it goes; the email waits on the chief's desk for a read", async () => {
    const before = sent.length;
    const chiefId = await openAssignmentCard(env, { subject: "topbarz edits from scooter", partnerAddress: SCOOTER, chiefOfStaff: "Walker", raw: SIGNED_TOPBARZ, limits: EMAILED_TASK_LIMITS, emlKey: null, readWords: noReader });
    const chief = await card(chiefId);
    expect(String(chief.description ?? ""), "never handed to Porter on a guess").not.toMatch(/Handed to Porter/);
    expect(String(chief.next_action ?? "")).toMatch(/waiting for a model to read/i);
    const jobs = await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM work_card WHERE assigned_from_card_id = ?1").bind(chiefId).first<{ n: number }>();
    expect(jobs?.n, "no job opened").toBe(0);
    expect(sent.slice(before).find((m) => /Got it/i.test(m.subject)), "no Got it states a guess as fact").toBeUndefined();
  });

  it("with no first read the plan is not parked for ten minutes; then it goes where the keywords put it", async () => {
    const id = await opened("fr site fallback", `${REQUEST}site02`);
    const inm = await hisEmail(id, new Date().toISOString());
    expect(await sweepWouldStart(id)).toBe(false);
    expect(await liveJob(id), "nothing parked before the first read").toBeNull();
    await env.WP_OS_DB.prepare("UPDATE inbound_message SET received_at = ?2 WHERE id = ?1").bind(inm, new Date(Date.now() - 11 * 60_000).toISOString()).run();
    await tickFor(id);
    expect((await readWebPropertyChange(env, id))!.target_repo).toBe("topbarz-voting");
    expect(await liveJob(id)).not.toBeNull();
    expect((await decisionsLogged(id)).find((d) => d.what === "the site")).toMatchObject({ used: "KEYWORD", keyword: "voting.topbarz.xyz" });
  });
});

/*
 * A REPLY THAT BELONGS TO ANOTHER OF HIS JOBS (1 Dec 2026, #621). Scooter's 20:11 UTC reply on the joinwestpeek "Next
 * phase" preview thread asked for a demo track on the Top Barz holiday preview's /track page; the door filed it on the
 * joinwestpeek card, so Top Barz never got it and the community job would have built it. His words, verbatim.
 */
const DEMO_TRACK = "Hey Porter!\n\nCan you add a demo track to the song retrieval page on the holiday preview\n(/track) that I can share with Kendall?\n\n- A fixed 4-digit code and a test email that always work\n- Marked as a permanent demo so it isn't removed in the test-data cleanup\n- Send me the code and email once it's live, and confirm it works on /track\n\nThanks!";
const DEMO_PART = "Can you add a demo track to the song retrieval page on the holiday preview\n(/track) that I can share with Kendall?";

describe("a reply for another of his jobs goes to that job (#621)", () => {
  async function replyWithRead(thread: { id: string; token: string }, words: string, decision: Partial<FirstReadDecision>): Promise<{ inm: string; moved: string | null }> {
    const messageId = `el_${crypto.randomUUID().slice(0, 8)}@test`;
    await replyFrom(words, thread.token, messageId);
    const at = String((await card(thread.id)).block_answered_at ?? new Date().toISOString());
    const full: FirstReadDecision = { kind: "change", property: null, handOffTo: null, planApproved: null, holds: [], ...decision };
    const inm = await hisEmail(thread.id, at, full, messageId);
    const moved = await sendPartsWhereTheyBelong(env, { inboundId: inm, messageId, receivedAt: at, decision: full });
    await decideReplyWords(env, { inboundId: inm, messageId, receivedAt: at, decision: full });
    return { inm, moved };
  }
  // This file opens many jobs; the looping guard (20 cards an hour) is about real hours, so earlier cards are aged out.
  beforeEach(async () => {
    await env.WP_OS_DB.prepare("UPDATE work_card SET created_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-3 hours')").run();
  });
  const notes = async (id: string) => ((await env.WP_OS_DB.prepare("SELECT body FROM work_card_note WHERE work_card_id = ?1 ORDER BY rowid").bind(id).all<{ body: string }>()).results ?? []).map((r) => r.body);

  it("the read is shown his other open jobs, with their previews, only his", async () => {
    const a = await atPreview("el shown thread");
    const b = await atPreview("el shown other");
    const jobs = await otherOpenJobs(env, a.id, SCOOTER);
    expect(jobs.map((j) => j.id)).toContain(b.id);
    expect(jobs.map((j) => j.id)).not.toContain(a.id);
    expect(jobs.find((j) => j.id === b.id)?.preview).toMatch(/pages\.dev/);
    expect(await otherOpenJobs(env, a.id, "nobody@example.com")).toEqual([]);
    expect(otherJobsText(jobs, "el shown thread")).toContain(b.id);
  });

  it("all of it for the other job: that job is answered and rebuilds with his words; the thread's job is put back and builds nothing", async () => {
    const community = await atPreview("el community next phase");
    const topbarz = await atPreview("el topbarz holiday");
    const { inm, moved } = await replyWithRead(community, DEMO_TRACK, { elsewhere: [{ card: topbarz.id, words: DEMO_PART }], aboutThisCard: false });
    expect(moved).toBe(topbarz.id);
    // The thread's card: back to waiting on his word on its preview, no answer from this reply, a note it is not its work.
    const c = await card(community.id);
    expect(c.state, "the block this reply cleared is put back").toBe("BLOCKED");
    expect(c.block_answer).toBeNull();
    expect((await notes(community.id)).some((n) => /^NOT THIS JOB/.test(n))).toBe(true);
    // The email itself now belongs to the Top Barz job, so its first read decides there.
    expect((await env.WP_OS_DB.prepare("SELECT work_card_id FROM inbound_message WHERE id = ?1").bind(inm).first<{ work_card_id: string }>())!.work_card_id).toBe(topbarz.id);
    expect((await env.WP_OS_DB.prepare("SELECT work_card_id FROM partner_understood WHERE inbound_message_id = ?1").bind(inm).first<{ work_card_id: string }>())!.work_card_id).toBe(topbarz.id);
    const t = await card(topbarz.id);
    expect(t.state).toBe("OPEN");
    expect(String(t.block_answer)).toContain("permanent demo");
    // And it really rebuilds there with his whole email, never landing; the thread's job queues nothing.
    await tickFor(topbarz.id);
    const row = (await readWebPropertyChange(env, topbarz.id))!;
    expect(row.refresh_intent).toBe("CHANGES");
    expect(row.rebuilt_for).toContain("permanent demo");
    expect((await liveJob(topbarz.id))?.purpose).not.toMatch(/LAND/);
    expect((await readWebPropertyChange(env, community.id))!.rebuilt_for ?? "").not.toContain("demo track");
  });

  it("part of it for the other job: only that part goes there; the rest stays and answers the thread's job", async () => {
    const community = await atPreview("el part community");
    const topbarz = await atPreview("el part topbarz");
    const words = `${TWO_MORE}\n\nAlso: ${DEMO_PART}`;
    const { inm, moved } = await replyWithRead(community, words, { elsewhere: [{ card: topbarz.id, words: DEMO_PART }], aboutThisCard: true });
    expect(moved).toBeNull();
    expect((await card(community.id)).state).toBe("OPEN");
    expect(String((await card(community.id)).block_answer)).toContain("Podcast page order");
    expect((await notes(community.id)).some((n) => /^PART OF SCOOTER'S REPLY IS NOT THIS JOB/.test(n))).toBe(true);
    const t = await card(topbarz.id);
    expect(t.state).toBe("OPEN");
    expect(String(t.block_answer)).toContain("demo track");
    expect(String(t.block_answer), "only his words for that job go there").not.toContain("Podcast");
    expect((await env.WP_OS_DB.prepare("SELECT work_card_id FROM inbound_message WHERE id = ?1").bind(inm).first<{ work_card_id: string }>())!.work_card_id).toBe(community.id);
  });

  it("a job that is not his, or not open, is never written to", async () => {
    const community = await atPreview("el guard community");
    const theirs = await atPreview("el guard theirs");
    await env.WP_OS_DB.prepare("UPDATE work_card SET requested_by_email = 'sequoia@westpeek.ventures', secondary_partner_email = NULL WHERE id = ?1").bind(theirs.id).run();
    const { moved } = await replyWithRead(community, DEMO_TRACK, { elsewhere: [{ card: theirs.id, words: DEMO_PART }, { card: "wc_does-not-exist", words: DEMO_PART }], aboutThisCard: false });
    expect(moved).toBeNull();
    expect((await card(theirs.id)).state).toBe("BLOCKED");
    expect((await card(community.id)).state, "with nowhere valid to go it stays the thread card's answer").toBe("OPEN");
  });

  it("the read's parts are kept only in his own words", () => {
    const decision = { kind: "change", property: null, handOffTo: null, planApproved: null, holds: [], takeBack: null, cc: [], backBy: null, deadline: null, handOffAnswer: null, aboutThisCard: false, elsewhere: [{ card: "wc_abc", words: DEMO_PART }, { card: "wc_def", words: "make the logo bigger" }, { card: "not-a-card", words: DEMO_PART }] };
    const text = JSON.stringify({ could_read: true, none: false, asks: [DEMO_PART], holds: [], questions: [], unclear: [], files: [], next: null, decision });
    expect(parseUnderstood(text, DEMO_TRACK).decision?.elsewhere).toEqual([{ card: "wc_abc", words: DEMO_PART }]);
  });
});
