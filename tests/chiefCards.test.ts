/**
 * The chief's card verbs (full-agents F2/F4, 25 Dec 2026), proven through the real Mac route
 * `/api/subscription-seats/chief-tool` on a claimed chief session: who may change which card, what is never touched,
 * where an answer may come from, and what each change leaves on the event spine.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import { handleRequest } from "../src/worker/index";
import { SUBSCRIPTION_CLAIMER_EMAIL } from "../src/worker/auth";
import { parkRun } from "../src/worker/ai/subscriptionSeats";
import { appendEvent } from "../src/worker/events";
import { blockCard } from "../src/worker/services/blocks";
import { setRulingReader } from "../src/worker/services/chiefCards";
import { PARTNERS } from "../src/shared/registry/partners";
import type { Env } from "../src/worker/env";
import { followChiefRepairs } from "../src/worker/services/workSweep";
import { runPartnerSessionCard } from "../src/worker/services/partnerSession";
import { chiefToolCall } from "../scripts/duties/partner-session.mjs";
import { readFileSync } from "node:fs";

const sequoia = PARTNERS.find((p) => p.firstName === "Sequoia")!;
const scooter = PARTNERS.find((p) => p.firstName === "Scooter")!;
const device = "mac-chief-cards";
type Chief = "aie_wren" | "aie_walker";
type Source = "EMAIL" | "PAGE" | "SCHEDULE";

let db: TestDb;
let env: Env;
let files: Map<string, string>;
let storeDown = false;

beforeAll(async () => {
  db = await createTestDb();
  await db.db.prepare("UPDATE ai_employee SET status = 'ACTIVE' WHERE id IN ('aie_wren', 'aie_walker')").run();
});
afterAll(async () => {
  await disposeTestDb(db);
});
/** The model that reads question, ruling and answer together, faked: what it was asked, and what it says. */
let asked_of_reader: { question: string; quote: string; answer: string }[] = [];
let covers: boolean | null = true;
beforeEach(() => {
  asked_of_reader = [];
  covers = true;
  setRulingReader(async (_env, words) => { asked_of_reader.push(words); return covers; });
  files = new Map();
  storeDown = false;
  env = makeTestEnv(db.db, {
    WP_OS_AI_EMAIL_PARTNERS: "true",
    WP_OS_DOCUMENTS: {
      get: async (key: string) => {
        if (storeDown) throw new Error("storage down");
        const value = files.get(key);
        return value === undefined ? null : { text: async () => value };
      },
    } as unknown as R2Bucket,
  });
});

const id = (prefix: string) => `${prefix}_${crypto.randomUUID().slice(0, 10)}`;
const run = (sql: string, ...binds: unknown[]) => env.WP_OS_DB.prepare(sql).bind(...binds).run();

async function card(opts: { state?: string; title?: string; asker?: string | null; kind?: string; owner?: string } = {}): Promise<string> {
  const cardId = id("wc");
  const now = new Date().toISOString();
  await run(
    `INSERT INTO work_card (id, firm_scope, title, kind, state, owner_id, created_by, requested_by_email, created_at, updated_at)
     VALUES (?1, 'west-peek', ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)`,
    cardId, opts.title ?? "Fixture job", opts.kind ?? "WORK", opts.state ?? "OPEN", opts.owner ?? "aie_porter",
    sequoia.email, opts.asker === undefined ? sequoia.email : opts.asker, now,
  );
  return cardId;
}

async function blocked(reason: string, who: "SEQUOIA" | "SCOOTER" | "ENGINEER", opts: Parameters<typeof card>[0] = {}): Promise<string> {
  const cardId = await card(opts);
  await blockCard(env, { id: cardId, title: "Fixture job", firm_scope: "west-peek", owner_id: "aie_porter" },
    { reason, trying: "finish the fixture job", employee: "Porter", who, detail: "Which colour is the button?", url: "https://example.com/page" } as never);
  return cardId;
}

async function park(cardId: string, chief: string): Promise<string> {
  return parkRun(env, {
    seat: "claude_code", purpose: "partner-session test", prompt: "test", modelAccess: "PRIVATE_MODEL_ONLY", workCardId: cardId,
    aiEmployeeId: chief, taskClass: "partner-session", firmScope: "west-peek", runKind: "LOCAL_JOB", maxSeconds: 3600,
  });
}

/** A claimed chief session, as the Mac holds one. A SCHEDULE turn may be handed stuck cards by the sweep. */
async function turn(chief: Chief = "aie_wren", source: Source = "EMAIL", stuck: string[] = []) {
  const partner = chief === "aie_wren" ? sequoia : scooter;
  const cardId = await card({ state: "IN_PROGRESS", kind: "PARTNER_SESSION", owner: chief, asker: partner.email, title: "Chief session" });
  const runId = await park(cardId, chief);
  const claimedAt = new Date().toISOString();
  await run("UPDATE subscription_seat_run SET status = 'CLAIMED', claimed_by = ?2, claimed_at = ?3, attempt_count = 1 WHERE id = ?1", runId, device, claimedAt);
  await run(
    `INSERT INTO partner_session (work_card_id, firm_scope, requested_by, request_text, current_run_id, source, created_at, updated_at)
     VALUES (?1, 'west-peek', ?2, 'Fixture request', ?3, ?4, ?5, ?5)`,
    cardId, partner.email, runId, source, claimedAt,
  );
  if (source === "EMAIL") await mail(cardId, partner.email, "Please look.", { at: new Date(Date.parse(claimedAt) - 1000).toISOString() });
  for (const stuckId of stuck) {
    await appendEvent(env, {
      eventType: "work_card.stuck_chief_handed", actorType: "system", actorId: "work_sweep", objectType: "work_card",
      objectId: stuckId, firmScope: "west-peek", payload: { to: chief, ok: true, chief_card: cardId },
    });
  }
  return { run_id: runId, device_id: device, attempt_count: 1, cardId };
}

async function mail(cardId: string, from: string, body: string, opts: { at?: string; passed?: boolean; keep?: boolean } = {}) {
  const key = `inbound/${id("fx")}.eml`;
  if (opts.keep !== false) files.set(key, `From: ${from}\r\nTo: os@joinwestpeek.com\r\nSubject: Note\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${body}\r\n`);
  await run(
    `INSERT INTO inbound_message (id, firm_scope, from_address, to_address, subject, message_id, r2_key, work_card_id, received_at, mail_authority_json)
     VALUES (?1, 'west-peek', ?2, 'os@joinwestpeek.com', 'Note', ?3, ?4, ?5, ?6, ?7)`,
    id("inb"), from, `<${id("m")}@example.com>`, key, cardId, opts.at ?? new Date().toISOString(), JSON.stringify({ passed: opts.passed !== false }),
  );
}

async function call(session: { run_id: string; device_id: string; attempt_count: number }, tool: string, args: Record<string, unknown>) {
  const res = await handleRequest(new Request("https://os.joinwestpeek.com/api/subscription-seats/chief-tool", {
    method: "POST",
    headers: { "content-type": "application/json", "x-wpos-dev-user": SUBSCRIPTION_CLAIMER_EMAIL },
    body: JSON.stringify({ run_id: session.run_id, device_id: session.device_id, attempt_count: session.attempt_count, tool, args }),
  }), env);
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}

const read = (cardId: string) =>
  env.WP_OS_DB.prepare("SELECT state, block_answer, block_answered_by, work_attempts, work_steps FROM work_card WHERE id = ?1").bind(cardId)
    .first<{ state: string; block_answer: string | null; block_answered_by: string | null; work_attempts: number; work_steps: number }>();

async function events(cardId: string, type: string) {
  const rows = await env.WP_OS_DB.prepare("SELECT actor_type, actor_id, payload_json FROM event_record WHERE object_id = ?1 AND event_type = ?2")
    .bind(cardId, type).all<{ actor_type: string; actor_id: string; payload_json: string }>();
  return (rows.results ?? []).map((r) => ({ ...r, payload: JSON.parse(r.payload_json) as Record<string, any> }));
}

const why = "The missing file has been added since.";
const retry = (session: Parameters<typeof call>[0], cardId: string) => call(session, "retry_card", { card_id: cardId, what_changed: why });

describe("retry_card", () => {
  it("clears a stopped card under the chief's own name, with the old values kept", async () => {
    const stuck = await blocked("stopped_part_way", "SEQUOIA");
    const out = await retry(await turn(), stuck);
    expect(out.status, JSON.stringify(out.body)).toBe(200);
    expect((await read(stuck))!.state).toBe("OPEN");
    const [event] = await events(stuck, "chief.card_retried");
    expect(event).toMatchObject({ actor_type: "ai_employee", actor_id: "aie_wren" });
    expect(event!.payload).toMatchObject({ actor_role: "CHIEF", cleared_by: "aie_wren", before: { state: "BLOCKED", block_reason: "stopped_part_way" }, after: { state: "OPEN" } });
  });

  it("puts an open card with spent attempts back in the queue, and leaves a finished one alone", async () => {
    const spent = await card();
    await run("UPDATE work_card SET work_attempts = 2, work_steps = 9 WHERE id = ?1", spent);
    const session = await turn();
    expect((await retry(session, spent)).status).toBe(200);
    expect(await read(spent)).toMatchObject({ state: "OPEN", work_attempts: 0, work_steps: 0 });
    const done = await card({ state: "DONE" });
    expect((await retry(session, done)).body.code).toBe("CARD_IS_NOT_STUCK");
  });

  it("does not retry a question, a held card or a partner decision", async () => {
    const session = await turn();
    const asked = await blocked("a_question_for_you", "SEQUOIA");
    const refused = (await retry(session, asked)).body;
    expect(refused.code).toBe("NOT_RETRYABLE");
    expect(refused.reason).toContain("Blocked as a_question_for_you, waiting on SEQUOIA. Do not retry it.");
    expect(refused.reason).toContain("answer_block");
    expect((await read(asked))!.state).toBe("BLOCKED");

    const held = await blocked("stopped_part_way", "SEQUOIA");
    await run("UPDATE work_card SET held_at = ?2, held_reason = 'fixture hold' WHERE id = ?1", held, new Date().toISOString());
    expect((await retry(session, held)).body.code).toBe("CARD_IS_ON_HOLD");

    const decision = await blocked("stopped_part_way", "SEQUOIA");
    const event = id("tlc");
    await run("INSERT INTO tlc_event (id, month, event_date, slot, topic, status) VALUES (?1, '2027-04', '2027-04-12', 'EVENING', 'Fixture', 'TOPIC_READY')", event);
    await run("INSERT INTO tlc_deal (id, event_id, brand, contact_email, contact_source_url, decision_card_id) VALUES (?1, ?2, 'Fixture Brand', 'brand@example.com', 'https://example.com', ?3)", id("deal"), event, decision);
    expect((await retry(session, decision)).body.code).toBe("CARD_IS_A_PARTNER_DECISION");
  });
});

describe("a card retried over and over", () => {
  it("is refused after three goes at the same stop in a week, and told to file a repair", async () => {
    const stuck = await card({ title: "Fixture loop", owner: "aie_wyatt" });
    const stop = () => blockCard(env, { id: stuck, title: "Fixture loop", firm_scope: "west-peek", owner_id: "aie_wyatt" },
      { reason: "stopped_part_way", trying: "finish it", employee: "Wyatt", who: "SEQUOIA", detail: "It stopped." } as never);
    const session = await turn();
    for (let go = 0; go < 3; go++) {
      await stop();
      expect((await retry(session, stuck)).status).toBe(200);
    }
    await stop();
    expect((await retry(session, stuck)).body.code).toBe("RETRIED_TOO_OFTEN_FILE_A_REPAIR");
    expect((await read(stuck))!.state).toBe("BLOCKED");
  });
});

describe("who may change which card", () => {
  it("a card nobody is named on is not Walker's, unless it is his own", async () => {
    const nobodys = await blocked("stopped_part_way", "SEQUOIA", { asker: null });
    expect((await retry(await turn("aie_walker", "EMAIL"), nobodys)).body.code).toBe("NOT_THIS_CHIEFS_CARD");
    expect((await read(nobodys))!.state).toBe("BLOCKED");
    const own = await blocked("stopped_part_way", "SEQUOIA", { asker: null, owner: "aie_walker" });
    expect((await retry(await turn("aie_walker", "EMAIL"), own)).status).toBe(200);
  });

  it("keeps Walker to Scooter's cards on his own turn, and lets Wren act on his", async () => {
    const hers = await blocked("stopped_part_way", "SEQUOIA");
    const out = await retry(await turn("aie_walker", "EMAIL"), hers);
    expect(out).toMatchObject({ status: 403, body: { code: "NOT_THIS_CHIEFS_CARD" } });

    const his = await blocked("stopped_part_way", "SCOOTER", { asker: scooter.email });
    expect((await retry(await turn("aie_wren", "EMAIL"), his)).status).toBe(200);
  });

  it("lets a stuck turn change the card it was handed, and no other", async () => {
    const handed = await blocked("stopped_part_way", "SEQUOIA");
    const other = await blocked("stopped_part_way", "SEQUOIA");
    const session = await turn("aie_walker", "SCHEDULE", [handed]);
    // Walker acts on a scheduled turn (D1), and still moves only Scooter's cards and the one she was handed.
    expect((await retry(session, other)).body.code).toBe("NOT_THIS_CHIEFS_CARD");
    expect((await read(other))!.state).toBe("BLOCKED");
    const out = await retry(session, handed);
    expect(out.status, JSON.stringify(out.body)).toBe(200);
  });

  it("lets Walker's scheduled turn move Scooter's card, and refuses the same change on a hand-off", async () => {
    const own = await blocked("stopped_part_way", "SCOOTER", { asker: scooter.email });
    const handoff = await turn("aie_walker", "PAGE");
    await appendEvent(env, {
      eventType: "chief.handoff", actorType: "ai_employee", actorId: "aie_wren", objectType: "work_card",
      objectId: handoff.cardId, firmScope: "west-peek", payload: {},
    });
    expect((await retry(handoff, own)).status).toBe(403);
    expect((await read(own))!.state).toBe("BLOCKED");
    const out = await retry(await turn("aie_walker", "SCHEDULE"), own);
    expect(out.status, JSON.stringify(out.body)).toBe(200);
  });
});

describe("reopen_card", () => {
  const reopen = (session: Parameters<typeof call>[0], cardId: string) => call(session, "reopen_card", { card_id: cardId, reason: "The page it built is still wrong." });

  it("reopens a finished card and records what it was", async () => {
    const done = await card({ state: "DONE" });
    expect((await reopen(await turn(), done)).status).toBe(200);
    expect((await read(done))!.state).toBe("OPEN");
    const [event] = await events(done, "chief.card_reopened");
    expect(event!.payload).toMatchObject({ actor_role: "CHIEF", before: { state: "DONE" }, after: { state: "OPEN" } });
  });

  it("never reopens a cancelled card or a finished website job", async () => {
    const session = await turn();
    const cancelled = await card({ state: "CANCELLED" });
    expect((await reopen(session, cancelled)).body.code).toBe("CARD_WAS_CANCELLED");
    const site = await card({ state: "DONE", kind: "WEB_PROPERTY_CHANGE" });
    expect((await reopen(session, site)).body.code).toBe("WEBSITE_JOB_NEEDS_ITS_OWN_DOOR");
    expect((await read(site))!.state).toBe("DONE");
  });
});

describe("answer_block answers only from the developer's recorded words", () => {
  const quote = "the button is always West Peek orange";
  const answer = (session: Parameters<typeof call>[0], cardId: string, rulingCard: string, q = quote) =>
    call(session, "answer_block", { card_id: cardId, answer: "Orange.", ruling_card_id: rulingCard, quote: q });
  async function answeredBy(who: string): Promise<string> {
    const ruled = await card({ state: "DONE" });
    await run("UPDATE work_card SET block_answer = ?2, block_answered_by = ?3, block_answered_at = '2026-12-20T10:00:00Z' WHERE id = ?1", ruled, `Yes, ${quote}.`, who);
    return ruled;
  }

  it("answers from her answer on a card, quoting it with its date", async () => {
    const ruled = await answeredBy(sequoia.firmUserId);
    const asked = await blocked("a_question_for_you", "ENGINEER");
    const out = await answer(await turn(), asked, ruled);
    expect(out.status, JSON.stringify(out.body)).toBe(200);
    const after = await read(asked);
    expect(after!.state).toBe("OPEN");
    expect(after!.block_answer).toContain(`from the ruling of 2026-12-20 on card ${ruled}: "${quote}"`);
    const text = await env.WP_OS_DB.prepare("SELECT description FROM work_card WHERE id = ?1").bind(asked).first<{ description: string }>();
    expect(text!.description).toContain(quote);
    const [event] = await events(asked, "chief.block_answered");
    expect(event!.payload.ruling).toMatchObject({ card_id: ruled, quote, source: "card_answer" });
    expect(event!.payload.before).toMatchObject({ state: "BLOCKED", block_reason: "a_question_for_you" });
  });

  it("refuses words she did not say, the other partner's and the tail's", async () => {
    const session = await turn();
    const asked = await blocked("a_question_for_you", "ENGINEER");
    expect((await answer(session, asked, await answeredBy(sequoia.firmUserId), "make the button bright blue")).body.code).toBe("NO_RECORDED_RULING");
    expect((await answer(session, asked, await answeredBy(scooter.firmUserId))).body.code).toBe("NO_RECORDED_RULING");
    expect((await answer(session, asked, await answeredBy(`tail:${sequoia.firmUserId}`))).body.code).toBe("NO_RECORDED_RULING");
    expect((await read(asked))!.state).toBe("BLOCKED");
  });

  it("refuses her words when they do not answer this question, and when no model can read them", async () => {
    const ruled = await answeredBy(sequoia.firmUserId);
    const session = await turn();
    const asked = await blocked("a_question_for_you", "ENGINEER");
    covers = false;
    expect((await answer(session, asked, ruled)).body.code).toBe("RULING_DOES_NOT_ANSWER_THIS");
    expect(asked_of_reader.at(-1)).toMatchObject({ quote, answer: "Orange." });
    expect(asked_of_reader.at(-1)!.question).toContain("Which colour is the button?");
    covers = null;
    expect(await answer(session, asked, ruled)).toMatchObject({ status: 502, body: { code: "RULING_NOT_READ" } });
    // The real reader, with no model to call, is unread too: never a yes.
    setRulingReader(null);
    expect((await answer(session, asked, ruled)).body.code).toBe("RULING_NOT_READ");
    expect((await read(asked))!.state).toBe("BLOCKED");
    expect(await events(asked, "chief.block_answered")).toHaveLength(0);
  });

  it("never answers Scooter's question or gives a permission", async () => {
    const ruled = await answeredBy(sequoia.firmUserId);
    const session = await turn();
    const his = await blocked("a_question_for_you", "SCOOTER", { asker: scooter.email });
    expect((await answer(session, his, ruled)).body.code).toBe("NOT_A_QUESTION_A_CHIEF_MAY_ANSWER");
    const permission = await blocked("permission_to_open_a_page", "SEQUOIA");
    expect((await answer(session, permission, ruled)).body.code).toBe("A_PERMISSION_IS_A_PARTNERS");
    expect((await read(permission))!.state).toBe("BLOCKED");
  });

  it("takes her own authenticated email, never the text it quotes, and says when it cannot read it", async () => {
    const session = await turn();
    const ruled = await card({ state: "DONE" });
    await run(
      "INSERT INTO partner_session (work_card_id, firm_scope, requested_by, request_text, source, created_at, updated_at) VALUES (?1, 'west-peek', ?2, 'x', 'EMAIL', ?3, ?3)",
      ruled, sequoia.email, new Date().toISOString(),
    );
    await mail(ruled, sequoia.email, `Sure, ${quote}.\r\n\r\nOn Monday someone wrote:\r\n> ship the purple one tonight`);
    const asked = await blocked("a_question_for_you", "ENGINEER");
    expect((await answer(session, asked, ruled, "ship the purple one tonight")).body.code).toBe("NO_RECORDED_RULING");
    storeDown = true;
    expect(await answer(session, asked, ruled)).toMatchObject({ status: 502, body: { code: "RULING_COULD_NOT_BE_CHECKED" } });
    storeDown = false;
    expect((await answer(session, asked, ruled)).status).toBe(200);
  });

  it("does not count an email that failed authentication", async () => {
    const ruled = await card({ state: "DONE" });
    await run(
      "INSERT INTO partner_session (work_card_id, firm_scope, requested_by, request_text, source, created_at, updated_at) VALUES (?1, 'west-peek', ?2, 'x', 'EMAIL', ?3, ?3)",
      ruled, sequoia.email, new Date().toISOString(),
    );
    await mail(ruled, sequoia.email, `Sure, ${quote}.`, { passed: false });
    const asked = await blocked("a_question_for_you", "ENGINEER");
    expect((await answer(await turn(), asked, ruled)).body.code).toBe("NO_RECORDED_RULING");
  });

  it("takes her own message to a chief from the page, and not a brief with another title", async () => {
    const session = await turn();
    async function message(title: string) {
      const c = await card({ state: "DONE", owner: "aie_wren", title });
      await run(
        "INSERT INTO partner_session (work_card_id, firm_scope, requested_by, request_text, source, created_at, updated_at) VALUES (?1, 'west-peek', ?2, ?3, 'PAGE', ?4, ?4)",
        c, sequoia.email, `Remember: ${quote}.`, new Date().toISOString(),
      );
      return c;
    }
    const asked = await blocked("a_question_for_you", "ENGINEER");
    expect((await answer(session, asked, await message("Composed brief"))).body.code).toBe("NO_RECORDED_RULING");
    const wren = await env.WP_OS_DB.prepare("SELECT name FROM ai_employee WHERE id = 'aie_wren'").first<{ name: string }>();
    expect((await answer(session, asked, await message(`Message to ${wren!.name}`))).status).toBe(200);
  });
});

describe("abandon_run", () => {
  const abandon = (session: Parameters<typeof call>[0], cardId: string, runId: string) =>
    call(session, "abandon_run", { card_id: cardId, run_id: runId, reason: "The run is dead." });

  it("abandons a dead run on the card, once", async () => {
    const session = await turn();
    const stuck = await card({ state: "IN_PROGRESS" });
    const dead = await park(stuck, "aie_porter");
    expect((await abandon(session, stuck, dead)).status).toBe(200);
    const [event] = await events(stuck, "chief.run_abandoned");
    expect(event!.payload).toMatchObject({ actor_role: "CHIEF", run_id: dead, before: { status: "QUEUED" } });
    expect((await abandon(session, stuck, dead)).body.code).toBe("RUN_ALREADY_OVER");
  });

  it("refuses another card's run, its own run and a partner's conversation", async () => {
    const session = await turn();
    const stuck = await card({ state: "IN_PROGRESS" });
    const elsewhere = await park(await card(), "aie_porter");
    expect((await abandon(session, stuck, elsewhere)).body.code).toBe("RUN_NOT_ON_THIS_CARD");
    expect((await abandon(session, session.cardId, session.run_id)).body.code).toBe("RUN_NOT_ON_THIS_CARD");
    const conversation = await turn("aie_wren", "PAGE");
    expect((await abandon(session, conversation.cardId, conversation.run_id)).body.code).toBe("RUN_IS_A_PARTNERS_CONVERSATION");
  });
});

describe("read_eml", () => {
  it("returns the stored email behind a card and records the read", async () => {
    const c = await card();
    await mail(c, scooter.email, "The nye page is still blank.");
    const out = await call(await turn(), "read_eml", { card_id: c });
    expect(out.status, JSON.stringify(out.body)).toBe(200);
    expect(JSON.stringify(out.body.evidence)).toContain("The nye page is still blank.");
    expect(await events(c, "chief.eml_read")).toHaveLength(1);
  });

  it("keeps Walker to the cards he may change: not the other partner's, nor a card nobody is named on", async () => {
    const his = await card({ asker: scooter.email });
    await mail(his, scooter.email, "his own words");
    const hers = await card({ asker: sequoia.email });
    await mail(hers, sequoia.email, "her own words");
    const nobodys = await card({ asker: null });
    await mail(nobodys, "brand@example.com", "an outside email");
    const walker = await turn("aie_walker", "EMAIL");
    expect((await call(walker, "read_eml", { card_id: his })).status).toBe(200);
    for (const c of [hers, nobodys]) {
      const out = await call(walker, "read_eml", { card_id: c });
      expect(out.body.code).toBe("NOT_THIS_CHIEFS_CARD");
      expect(JSON.stringify(out.body)).not.toContain("words");
      expect(await events(c, "chief.eml_read")).toHaveLength(0);
    }
    expect((await call(await turn("aie_wren"), "read_eml", { card_id: hers })).status).toBe(200);
  });

  it("refuses when there is no email or the store has lost it, never an empty one", async () => {
    const session = await turn();
    const bare = (await call(session, "read_eml", { card_id: await card() })).body;
    expect(bare.code).toBe("NO_EMAIL_ON_THIS_CARD");
    expect(bare.reason).toContain("Do not call read_eml for it again");
    // A card handed on from the one holding the email is told which card that is.
    const source = await card();
    await mail(source, scooter.email, "the ask itself");
    const handed = await card();
    await run("UPDATE work_card SET assigned_from_card_id = ?1 WHERE id = ?2", source, handed);
    expect((await call(session, "read_eml", { card_id: handed })).body).toMatchObject({ code: "NO_EMAIL_ON_THIS_CARD", reason: expect.stringContaining(`It came from card ${source}`) });
    // Never across reach: Walker is not pointed at the other partner's card.
    const hers = await card();
    await mail(hers, sequoia.email, "hers");
    const his = await card({ asker: scooter.email });
    await run("UPDATE work_card SET assigned_from_card_id = ?1 WHERE id = ?2", hers, his);
    const walker = await call(await turn("aie_walker"), "read_eml", { card_id: his });
    expect(walker.body.code).toBe("NO_EMAIL_ON_THIS_CARD");
    expect(JSON.stringify(walker.body)).not.toContain(hers);
    const lost = await card();
    await mail(lost, scooter.email, "gone", { keep: false });
    expect(await call(session, "read_eml", { card_id: lost })).toMatchObject({ status: 502, body: { code: "EMAIL_COULD_NOT_BE_READ" } });
  });
});


/** Full-agents F3: a card retry_card cannot clear becomes one repair, claimed at once and followed daily until DONE. */
describe("file_repair and its follow-up", () => {
  const words = {
    component: "src/worker/services/workSweep.ts",
    observed: "The card stops at the same step on every retry.",
    expected: "The card finishes once the missing file is there.",
    proof: "Card events show two retries and the same stop.",
  };
  const file = (session: Parameters<typeof call>[0], cardId: string, extra: Record<string, unknown> = {}) =>
    call(session, "file_repair", { card_id: cardId, ...words, ...extra });
  const later = (hours: number) => new Date(Date.now() + hours * 3600_000);
  const asksFor = async (cardId: string) =>
    (await env.WP_OS_DB.prepare("SELECT id, chief, status, next_chase_at FROM chief_asks WHERE work_card_id = ?1").bind(cardId)
      .all<{ id: string; chief: string; status: string; next_chase_at: string }>()).results ?? [];
  const porterCards = async () =>
    (await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM work_card WHERE owner_id = 'aie_porter'").first<{ n: number }>())!.n;

  it("saves one follow-up before anything is filed, however often it is called", async () => {
    const stuck = await blocked("stopped_part_way", "SEQUOIA");
    const session = await turn();
    const first = await file(session, stuck);
    expect(first.body).toMatchObject({ ok: true, card_id: stuck, filed: false });
    await file(session, stuck);
    const asks = await asksFor(stuck);
    expect(asks).toHaveLength(1);
    expect(asks[0]!.id).toBe(first.body.ask_id);
    expect(await events(stuck, "work_card.porter_repair_opened")).toHaveLength(0);
  });

  it("refuses a finished card and a component that is not a repo file", async () => {
    const session = await turn();
    const done = await card({ state: "DONE" });
    expect((await file(session, done)).body.code).toBe("CARD_IS_NOT_STUCK");
    const stuck = await blocked("stopped_part_way", "SEQUOIA");
    for (const component of ["docs/OPERATIONS.md", "src/../etc/passwd"]) {
      expect((await file(session, stuck, { component })).body.code).toBe("COMPONENT_NOT_A_REPO_FILE");
    }
    expect(await asksFor(stuck)).toHaveLength(0);
    expect(await asksFor(done)).toHaveLength(0);
  });

  it("records the filing and the claim once, and the card keeps its owner", async () => {
    const stuck = await blocked("stopped_part_way", "SEQUOIA");
    const session = await turn();
    const before = await porterCards();
    const key = "0123456789abcdef01234567";
    const first = await file(session, stuck, { repair_key: key });
    expect(first.body).toMatchObject({ ok: true, filed: true, repair_id: `rep_${key}`, night_repair_key: key });
    await file(session, stuck, { repair_key: key });
    expect(await events(stuck, "work_card.porter_repair_opened")).toHaveLength(1);
    const claims = await events(stuck, "work_card.porter_repair_claimed");
    expect(claims).toHaveLength(1);
    expect(claims[0]!.payload).toMatchObject({ night_repair_key: key, claimed_by: "aie_wren" });
    const owner = await env.WP_OS_DB.prepare("SELECT owner_id FROM work_card WHERE id = ?1").bind(stuck).first<{ owner_id: string }>();
    expect(owner!.owner_id).toBe("aie_porter");
    expect(await porterCards()).toBe(before);
  });

  it("follows the card daily with a turn that may retry it, until it is done", async () => {
    const stuck = await blocked("stopped_part_way", "SEQUOIA");
    await file(await turn(), stuck);
    const handed = () => events(stuck, "work_card.stuck_chief_handed");

    await followChiefRepairs(env, later(1));
    expect(await handed()).toHaveLength(0);

    await followChiefRepairs(env, later(25));
    const first = await handed();
    expect(first).toHaveLength(1);
    expect(first[0]!.payload).toMatchObject({ to: "aie_wren", repair_ask: (await asksFor(stuck))[0]!.id });
    const chiefCard = first[0]!.payload.chief_card as string;

    // The turn is still open a day later: no second one.
    await followChiefRepairs(env, later(50));
    expect(await handed()).toHaveLength(1);

    // The real queueing step parks the turn, as the sweep does; only the Mac's claim is stood in for.
    await runPartnerSessionCard(env, (await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1").bind(chiefCard).first()) as never);
    const own = await env.WP_OS_DB.prepare("SELECT current_run_id AS id FROM partner_session WHERE work_card_id = ?1").bind(chiefCard).first<{ id: string }>();
    expect(own!.id).toBeTruthy();
    await run("UPDATE subscription_seat_run SET status = 'CLAIMED', claimed_by = ?2, claimed_at = ?3, attempt_count = 1 WHERE id = ?1", own!.id, device, new Date().toISOString());
    const out = await retry({ run_id: own!.id, device_id: device, attempt_count: 1 }, stuck);
    expect(out.body.ok, JSON.stringify(out.body)).toBe(true);

    await run("UPDATE work_card SET state = 'BLOCKED' WHERE id = ?1", stuck);
    await run("UPDATE work_card SET state = 'DONE' WHERE id = ?1", chiefCard);
    await followChiefRepairs(env, later(75));
    expect(await handed()).toHaveLength(2);

    await run("UPDATE work_card SET state = 'DONE' WHERE id = ?1", stuck);
    await followChiefRepairs(env, later(100));
    expect(["OPEN", "WAITING"]).not.toContain((await asksFor(stuck))[0]!.status);
    expect(await handed()).toHaveLength(2);
  });

  it("follows a card that is stuck again after its first repair closed", async () => {
    const stuck = await blocked("stopped_part_way", "SEQUOIA");
    const session = await turn();
    const first = await file(session, stuck);
    await run("UPDATE work_card SET state = 'DONE' WHERE id = ?1", stuck);
    await followChiefRepairs(env, later(1));

    await run("UPDATE work_card SET state = 'BLOCKED' WHERE id = ?1", stuck);
    const again = await file(session, stuck);
    expect(again.body.ask_id).not.toBe(first.body.ask_id);
    await followChiefRepairs(env, later(25));
    const handed = await events(stuck, "work_card.stuck_chief_handed");
    expect(handed).toHaveLength(1);
    expect(handed[0]!.payload).toMatchObject({ repair_ask: again.body.ask_id });
  });

  it("reaches a due repair behind twenty that are skipped", async () => {
    const session = await turn();
    const at = later(25);
    for (let i = 0; i < 20; i++) {
      const skipped = await blocked("stopped_part_way", "SEQUOIA");
      await file(session, skipped);
      await appendEvent(env, {
        eventType: "work_card.stuck_chief_handed", actorType: "system", actorId: "work_sweep", objectType: "work_card",
        objectId: skipped, firmScope: "west-peek", payload: { to: "aie_wren", ok: true, at: new Date(at.getTime() - 3600_000).toISOString() },
      });
    }
    const due = await blocked("stopped_part_way", "SEQUOIA");
    await file(session, due);
    // Oldest first: the due one is read after all twenty skipped ones.
    await run("UPDATE chief_asks SET next_chase_at = ?2 WHERE work_card_id = ?1", due, new Date(at.getTime() - 1000).toISOString());
    await followChiefRepairs(env, at);
    expect(await events(due, "work_card.stuck_chief_handed")).toHaveLength(1);
  });

  it("adds no follow-up while the card only waits on a partner who holds the preview email", async () => {
    const stuck = await blocked("stopped_part_way", "SEQUOIA");
    await file(await turn(), stuck);
    const green = new Date().toISOString();
    await run("UPDATE work_card SET kind = 'WEB_PROPERTY_CHANGE', block_reason = 'a_question_for_you', block_needed = 'PREVIEW READY. Look at it here.' WHERE id = ?1", stuck);
    await run(
      `INSERT INTO web_property_change (work_card_id, target_repo, property_host, ask, phase, pr_url, branch, check_state, check_green_at, preview_url, publish_ready, preview_only)
       VALUES (?1, 'fixture-site', 'example.com', 'a page', 'BUILD', 'https://example.com/pr/1', 'work/fixture', 'GREEN', ?2, 'https://example.com/preview', 0, 1)`,
      stuck, green,
    );
    await run("INSERT INTO work_card_notice (id, work_card_id, kind, cause, sent_to, sent) VALUES (?1, ?2, 'PREVIEW', ?3, 'partner@example.com', 1)", `wcn_${stuck}`, stuck, green);

    await followChiefRepairs(env, later(25));
    expect(await events(stuck, "work_card.stuck_chief_handed")).toHaveLength(0);

    // The send failed, so nobody was asked: the chief gets the follow-up.
    await run("UPDATE work_card_notice SET sent = 0 WHERE work_card_id = ?1 AND kind = 'PREVIEW'", stuck);
    await followChiefRepairs(env, later(26));
    expect(await events(stuck, "work_card.stuck_chief_handed")).toHaveLength(1);
  });

  it("adds no follow-up when a stuck turn was already handed in the last day", async () => {
    const stuck = await blocked("stopped_part_way", "SEQUOIA");
    await file(await turn(), stuck);
    const at = later(25);
    await appendEvent(env, {
      eventType: "work_card.stuck_chief_handed", actorType: "system", actorId: "work_sweep", objectType: "work_card",
      objectId: stuck, firmScope: "west-peek", payload: { to: "aie_wren", ok: true, at: new Date(at.getTime() - 3600_000).toISOString() },
    });
    await followChiefRepairs(env, at);
    expect(await events(stuck, "work_card.stuck_chief_handed")).toHaveLength(1);
  });

  describe("on the Mac", () => {
    const key = "89abcdef0123456789abcdef";
    async function onMac(said: string, macEnv: Record<string, string> = {}, recordLost = false) {
      const session = await turn();
      const stuck = await blocked("stopped_part_way", "SEQUOIA");
      const rows: unknown[] = [];
      let started = 0;
      const repair = {
        run: (args: string[]) => {
          expect(args[0]).toBe("enqueue-partner");
          rows.push(JSON.parse(readFileSync(args[1]!, "utf8")));
          return said;
        },
        start: () => { started += 1; },
      };
      const door = chiefToolCall(async (tool: string, a: unknown) => recordLost && (a as Record<string, unknown>).repair_key
        ? { ok: false, code: "CHIEF_TOOL_UNAVAILABLE" }
        : (await call(session, tool, a as Record<string, unknown>)).body,
        { card: { id: stuck } }, macEnv, new AbortController().signal, undefined, undefined, undefined, undefined, { repair });
      const out = (await door("file_repair", { card_id: stuck, ...words })) as Record<string, any>;
      return { out, rows, started, stuck };
    }

    it("queues the note, starts the builder and records the key on the card", async () => {
      const got = await onMac(`West Peek engineering handoff accepted: ${key}`);
      expect(got.out).toMatchObject({ ok: true, filed: true, night_repair_key: key, started: true });
      expect(got.rows).toEqual([[words]]);
      expect(got.started).toBe(1);
      expect(await events(got.stuck, "work_card.porter_repair_claimed")).toHaveLength(1);
    });

    it("does not start a builder for a note one already took", async () => {
      const got = await onMac(`West Peek engineering handoff already handled: ${key}`);
      expect(got.out).toMatchObject({ ok: true, filed: true, started: false });
      expect(got.started).toBe(0);
    });

    it("says nothing was filed when night-repair refuses the note", async () => {
      const got = await onMac("NAMED STOP [INVALID] proof is missing");
      expect(got.out).toMatchObject({ ok: false, code: "REPAIR_NOT_FILED" });
      expect(got.started).toBe(0);
      expect(await events(got.stuck, "work_card.porter_repair_claimed")).toHaveLength(0);
      expect(await asksFor(got.stuck)).toHaveLength(1);
    });

    it("does not say filed when night-repair has the note but the card's record was not saved", async () => {
      const got = await onMac(`West Peek engineering handoff accepted: ${key}`, {}, true);
      expect(got.out).toMatchObject({ ok: false, code: "REPAIR_NOT_RECORDED", night_repair_key: key });
      expect(got.out.filed).toBeUndefined();
      expect(await events(got.stuck, "work_card.porter_repair_claimed")).toHaveLength(0);
      expect(await asksFor(got.stuck)).toHaveLength(1);
    });

    it("refuses on the GitHub runner, which has no night-repair", async () => {
      const got = await onMac(`West Peek engineering handoff accepted: ${key}`, { WP_OS_JOBS_LANE: "github" });
      expect(got.out).toMatchObject({ ok: false, code: "REPAIR_MAC_ONLY" });
      expect(got.rows).toHaveLength(0);
    });
  });
});

describe("close_card closes only work that is over, with the proof on the card", () => {
  const proof = "The page is on the site and was opened today.";
  const close = (session: Parameters<typeof call>[0], cardId: string, extra: Record<string, unknown> = {}) =>
    call(session, "close_card", { card_id: cardId, reason: "The work is finished.", proof, ...extra });
  const nextAction = async (cardId: string) =>
    (await env.WP_OS_DB.prepare("SELECT next_action, description, block_nag_at FROM work_card WHERE id = ?1").bind(cardId)
      .first<{ next_action: string; description: string; block_nag_at: string | null }>())!;
  async function delivered(cardId: string, to: string, sent = 1): Promise<string> {
    const noticeId = id("wcn");
    await run("INSERT INTO work_card_notice (id, work_card_id, kind, cause, sent_to, sent) VALUES (?1, ?2, 'DONE', ?3, ?4, ?5)", noticeId, cardId, noticeId, to, sent);
    return noticeId;
  }

  it("marks an agent's finished card DONE, keeps reason and proof, and mails nobody", async () => {
    const stuck = await blocked("stopped_part_way", "ENGINEER", { asker: null });
    const sentBefore = await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM work_card_notice").first<{ n: number }>();
    const res = await close(await turn(), stuck);
    expect(res.body).toMatchObject({ ok: true, state: "DONE" });
    expect((await read(stuck))!.state).toBe("DONE");
    expect(await nextAction(stuck)).toMatchObject({ next_action: "Closed by Wren as done.", description: expect.stringContaining(proof), block_nag_at: null });
    const [event] = await events(stuck, "chief.card_closed");
    expect(event!.payload).toMatchObject({ actor_role: "CHIEF", reason: "The work is finished.", proof, state: "DONE", before: { state: "BLOCKED" }, after: { state: "DONE" } });
    expect(await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM work_card_notice").first<{ n: number }>()).toEqual(sentBefore);
    expect((await close(await turn(), stuck)).body.code).toBe("CARD_ALREADY_CLOSED");
  });

  it("asks for proof", async () => {
    const open = await card({ asker: null });
    expect((await call(await turn(), "close_card", { card_id: open, reason: "The work is finished." })).status).toBe(400);
    expect((await read(open))!.state).toBe("OPEN");
  });

  it("cancels a duplicate only when another live card carries the work", async () => {
    const session = await turn();
    const copy = await card({ asker: null });
    for (const bad of [copy, "wc_nowhere", await card({ state: "CANCELLED", asker: null })]) {
      expect((await close(session, copy, { duplicate_of: bad })).body.code).toBe("DUPLICATE_OF_DOES_NOT_CARRY_THE_WORK");
    }
    const carrier = await card({ asker: null });
    expect((await close(session, copy, { duplicate_of: carrier })).body).toMatchObject({ ok: true, state: "CANCELLED" });
    expect((await nextAction(copy)).next_action).toContain(carrier);
    expect((await read(carrier))!.state).toBe("OPEN");
  });

  it("lets Walker close only a card he owns", async () => {
    const session = await turn("aie_walker");
    const porters = await card({ asker: scooter.email });
    expect((await close(session, porters)).body.code).toBe("NOT_THIS_CHIEFS_CARD");
    const his = await card({ owner: "aie_walker", asker: null });
    expect((await close(session, his)).status).toBe(200);
    expect((await read(porters))!.state).toBe("OPEN");
  });

  it("leaves a partner's card, a partner's question, an approval, a live run and a website job alone", async () => {
    const session = await turn();
    const theirs = await card({ asker: null, owner: sequoia.firmUserId });
    const asked = await blocked("a_question_for_you", "SCOOTER", { asker: null });
    const approval = await card({ asker: null });
    await run(
      `INSERT INTO chief_action_approval (id, work_card_id, chief_id, kind, action_hash, action_json, what, token_hash, expires_at)
       VALUES (?1, ?2, 'aie_wren', 'post', 'h', '{}', 'post it', ?1, ?3)`, id("caa"), approval, new Date().toISOString());
    const running = await card({ asker: null });
    await park(running, "aie_wren");
    const site = await card({ asker: null, kind: "WEB_PROPERTY_CHANGE" });
    for (const [cardId, code] of [[theirs, "CARD_IS_NOT_AN_AGENTS"], [asked, "CARD_WAITS_ON_A_PARTNER"], [approval, "CARD_HAS_AN_APPROVAL"], [running, "CARD_RUN_IS_LIVE"], [site, "WEBSITE_JOB_NEEDS_ITS_OWN_DOOR"]] as const) {
      const before = (await read(cardId))!.state;
      expect((await close(session, cardId)).body.code).toBe(code);
      expect((await read(cardId))!.state).toBe(before);
    }
  });

  it("closes a partner's ask only when the proof names the delivery the OS recorded", async () => {
    const session = await turn();
    const ask = await card();
    await delivered(ask, sequoia.email, 0);
    await delivered(ask, scooter.email);
    expect((await close(session, ask)).body.code).toBe("NO_DELIVERY_RECORDED");
    const noticeId = await delivered(ask, sequoia.email);
    const unnamed = await close(session, ask);
    expect(unnamed.body.code).toBe("DELIVERY_NOT_NAMED");
    expect(unnamed.body.reason).toContain(noticeId);
    expect((await read(ask))!.state).toBe("OPEN");
    expect((await close(session, ask, { proof: `Delivered in ${noticeId}.` })).status).toBe(200);
    expect((await read(ask))!.state).toBe("DONE");
  });
});
