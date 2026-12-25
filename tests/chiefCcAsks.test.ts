/**
 * COPYING A CHIEF OF STAFF IS AN ASSIGNMENT (25 Dec 2026). Her words: "maybe the solution is to always cc our
 * repsective chiefs of staff"; "walker still needs to email s cooter on important things and remind him"; "these are
 * types of things we shouldnt have to ask ....tehy should just do". Mail goes through the real inbound door and the
 * real acknowledgement and reminder passes; only the mail provider and the model reply are stand-ins.
 */
import { generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import { firstRead } from "./helpers/aiShapes";
import { handleRequest } from "../src/worker/index";
import { handleInboundEmail } from "../src/worker/effects/inboundEmail";
import { sendUnderstoodReplies, type SeatRead } from "../src/worker/services/partnerUnderstood";
import { reminderStep, runChiefAskReminders } from "../src/worker/services/chiefAskReminders";
import { TRUSTED_AUTHSERV_ID } from "../src/shared/intake/partnerAuthority";
import { employeeSenderAddress } from "../src/shared/registry/employeeMail";
import { PARTNERS } from "../src/shared/registry/partners";
import type { Env } from "../src/worker/env";

const SEQUOIA = PARTNERS.find((p) => p.firstName === "Sequoia")!.email!;
const SCOOTER = PARTNERS.find((p) => p.firstName === "Scooter")!.email!;
const WALKER = employeeSenderAddress("Walker");
const WREN = employeeSenderAddress("Wren");
const BODY = "Scooter, the protection plan is attached. Please read it and get started after the new year.";

let t: TestDb;
let env: Env;
let sent: Array<{ to: string; subject: string; text: string; headers?: Record<string, string> }> = [];

const genuineFrom = (address: string): string =>
  `${TRUSTED_AUTHSERV_ID}; dkim=pass header.d=westpeek-ventures.20251104.gappssmtp.com header.s=20251104; ` +
  `dmarc=none header.from=westpeek.ventures policy.dmarc=none; ` +
  `spf=pass (${TRUSTED_AUTHSERV_ID}: domain of ${address} designates 2607:f8b0:4864:20::f2e as permitted sender) smtp.mailfrom=${address}; arc=none`;

interface Mail {
  from?: string;
  to?: string;
  cc?: string;
  envelope?: string;
  subject: string;
  body?: string;
  id?: string;
  references?: string;
}

async function deliver(m: Mail): Promise<string> {
  const from = m.from ?? SEQUOIA;
  const id = m.id ?? `<${crypto.randomUUID()}@mail.test>`;
  const headers = new Headers({
    from,
    subject: m.subject,
    "authentication-results": genuineFrom(from),
    "message-id": id,
    to: m.to ?? SCOOTER,
    ...(m.cc ? { cc: m.cc } : {}),
    ...(m.references ? { references: m.references, "in-reply-to": m.references } : {}),
  });
  const head = [...headers].map(([k, v]) => `${k}: ${v}`).join("\r\n");
  const bytes = new TextEncoder().encode(`${head}\r\ncontent-type: text/plain\r\n\r\n${m.body ?? BODY}`);
  await handleInboundEmail(
    { from, to: m.envelope ?? WALKER, headers, raw: new Blob([bytes as unknown as BlobPart]).stream() as never, rawSize: bytes.length },
    env,
  );
  return id;
}

const all = async <T>(sql: string): Promise<T[]> => (await env.WP_OS_DB.prepare(sql).all<T>()).results;
type Ask = { id: string; chief: string; partner: string; status: string; asked_by: string; work_card_id: string; replied_at: string | null; nudged_day: number | null };
const asks = () => all<Ask>("SELECT * FROM chief_asks ORDER BY created_at");
const cards = () => all<{ id: string; owner_id: string }>("SELECT id, owner_id FROM work_card");
const events = async (type: string) => (await all<{ n: number }>(`SELECT COUNT(*) AS n FROM event_record WHERE event_type = '${type}'`))[0]!.n;

/** The morning (09:00 Central or later) `days` calendar days after `from`, moved off a weekend when asked. */
function morning(from: Date, days: number): Date {
  const d = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate() + days, 17, 0, 0));
  return d;
}
/** A Monday at midday Central, so day 3, 7 and 14 land on a Thursday, a Monday and a Monday. */
const MONDAY = new Date("2027-01-04T18:00:00.000Z");

const reminderRead = async () => ({ ok: true as const, detail: "ok", text: JSON.stringify({ stop: false, why: "", first_step: "I drafted the trademark checklist for you; reply go and I start it." }) });
const remind = (now: Date, read: Parameters<typeof runChiefAskReminders>[1] extends infer O ? (O extends { read?: infer R } ? R : never) : never = reminderRead as never) =>
  runChiefAskReminders(env, { now, read });
const remindersTo = (address: string) => sent.filter((m) => m.to === address && m.subject.includes("Reminder"));

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(MONDAY);
  t = await createTestDb();
  env = makeTestEnv(t.db, {
    WP_OS_DOCUMENTS: t.docs,
    WP_OS_AI_EMAIL_PARTNERS: "enabled",
    WP_OS_EMAIL_SEND: "enabled",
    RESEND_API_KEY: "re_test_not_a_real_key",
    WP_OS_EMAIL_FROM: "os@westpeek.ventures",
  } as Partial<Env>);
  await env.WP_OS_DB.prepare("UPDATE ai_employee SET status='ACTIVE' WHERE id IN ('aie_porter','aie_walker','aie_wren')").run();
  sent = [];
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (!String(url).includes("api.resend.com")) throw new Error(`unexpected fetch in test: ${String(url)}`);
    const body = JSON.parse(String(init?.body)) as { to: string[]; subject: string; text: string; headers?: Record<string, string> };
    sent.push({ to: body.to[0]!, subject: body.subject, text: body.text, headers: body.headers });
    return new Response(JSON.stringify({ id: `re_${sent.length}` }), { status: 200 });
  });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  await disposeTestDb(t);
});

describe("a chief copied or tagged", () => {
  it("cc'ing Walker opens one card he owns and one open ask for Scooter, and only the sender gets the acknowledgement", async () => {
    await deliver({ subject: "Top Barz protection plan", cc: WALKER });
    const [ask, ...more] = await asks();
    expect(more).toHaveLength(0);
    expect(ask).toMatchObject({ chief: "walker", partner: SCOOTER, asked_by: SEQUOIA, status: "OPEN", replied_at: null });
    expect((await cards()).find((c) => c.id === ask!.work_card_id)?.owner_id).toBe("aie_walker");
    expect(sent, "nothing goes out from the door itself").toHaveLength(0);
    const read: SeatRead = async () => ({ ok: true, detail: "ok", text: firstRead({ asks: ["Please read it and get started after the new year."], next: "Walker takes it." }) });
    await sendUnderstoodReplies(env, new Date(), read);
    expect(sent.map((m) => m.to)).toEqual([SEQUOIA]);
    expect(sent[0]!.text).toContain("Walker");
  });

  it("a #walker tag does the same with nothing on cc", async () => {
    await deliver({ subject: "Top Barz protection plan #walker", envelope: "os@joinwestpeek.com", to: "os@joinwestpeek.com" });
    expect(await asks()).toMatchObject([{ chief: "walker", partner: SCOOTER }]);
  });

  it("a chief seen only on the Cc line, on mail delivered to the intake address, is still assigned", async () => {
    await deliver({ subject: "Top Barz protection plan", envelope: "os@joinwestpeek.com", cc: WALKER });
    expect(await asks()).toMatchObject([{ chief: "walker", partner: SCOOTER }]);
  });

  it("mail a chief sent is skipped, so nothing loops", async () => {
    await deliver({ from: WALKER, subject: "Reminder: Top Barz", cc: WREN });
    expect(await asks()).toHaveLength(0);
    expect(await cards()).toHaveLength(0);
    expect(await events("inbound_email.chief_sender")).toBe(1);
  });

  it("an unauthenticated copy of a partner's address opens nothing", async () => {
    const bytes = new TextEncoder().encode(BODY);
    const headers = new Headers({ from: SEQUOIA, subject: "Top Barz protection plan", to: SCOOTER, cc: WALKER, "message-id": "<forged@mail.test>" });
    await handleInboundEmail({ from: SEQUOIA, to: WALKER, headers, raw: new Blob([bytes as unknown as BlobPart]).stream() as never, rawSize: bytes.length }, env);
    expect(await asks()).toHaveLength(0);
  });

  it("a reply-all on the same thread opens no second card, ask or acknowledgement", async () => {
    const first = await deliver({ subject: "Top Barz protection plan", cc: WALKER });
    const before = (await cards()).length;
    await deliver({ subject: "Re: Top Barz protection plan", cc: WALKER, references: first, body: "One more note: the second name too." });
    expect(await cards()).toHaveLength(before);
    expect(await asks()).toHaveLength(1);
    expect(await events("work_card.duplicate_joined")).toBe(0);
    expect(await events("inbound_email.unrouted"), "the reply is filed, not read as a new ask").toBe(1);
  });

  it("a reply to the reminder itself, sent to the OS address, stops the reminders", async () => {
    await deliver({ subject: "Top Barz protection plan", cc: WALKER });
    await remind(morning(MONDAY, 3));
    const [reminder] = remindersTo(SCOOTER);
    const os = "os@joinwestpeek.com";
    await deliver({ from: SCOOTER, to: os, envelope: os, subject: `Re: ${reminder!.subject}`, body: "done, signed", references: reminder!.headers!.References });
    expect((await asks())[0]!.replied_at).not.toBeNull();
    await remind(morning(MONDAY, 7));
    expect(remindersTo(SCOOTER)).toHaveLength(1);
  });

  it("the owner's reply-all stops the reminders", async () => {
    const first = await deliver({ subject: "Top Barz protection plan", cc: WALKER });
    await deliver({ from: SCOOTER, to: SEQUOIA, subject: "Re: Top Barz protection plan", cc: WALKER, references: first, body: "On it, thank you." });
    expect((await asks())[0]!.replied_at).not.toBeNull();
    await remind(morning(MONDAY, 3));
    expect(remindersTo(SCOOTER)).toHaveLength(0);
  });
});

describe("reminders", () => {
  const switchOff = () =>
    env.WP_OS_DB.prepare("INSERT OR REPLACE INTO chief_setting (chief_id, key, value, updated_by, updated_at) VALUES ('aie_walker', 'reminders_off', '1', 'test', ?1)").bind(MONDAY.toISOString()).run();

  it("a copied ask is reminded on day 3 with the first step done, even with reminders switched off; an unprompted item is not", async () => {
    await switchOff();
    await deliver({ subject: "Top Barz protection plan", cc: WALKER });
    await env.WP_OS_DB.prepare(
      "INSERT INTO chief_asks (id, chief, partner, subject, summary, status, created_at) VALUES ('ca_unprompted', 'walker', ?1, 'Something Walker noticed', 'noticed', 'OPEN', ?2)",
    )
      .bind(SCOOTER, MONDAY.toISOString())
      .run();
    await remind(morning(MONDAY, 2));
    expect(remindersTo(SCOOTER), "not before day 3").toHaveLength(0);
    await remind(morning(MONDAY, 3));
    expect(remindersTo(SCOOTER)).toHaveLength(1);
    expect(remindersTo(SCOOTER)[0]!.text).toContain("trademark checklist");
    expect((await asks()).find((a) => a.id === "ca_unprompted")!.nudged_day, "never marked as reminded").toBe(-1);
    expect(sent.filter((m) => m.to === SCOOTER && m.text.includes("Something Walker noticed"))).toHaveLength(0);
  });

  it("a partner marking the card Done in the app stops the reminders and the list", async () => {
    await deliver({ subject: "Top Barz protection plan", cc: WALKER });
    const card = (await cards())[0]!.id;
    const done = await handleRequest(
      new Request(`https://test.local/api/work-cards/${card}`, { method: "PATCH", headers: { "x-wpos-dev-user": SCOOTER, "content-type": "application/json" }, body: JSON.stringify({ state: "DONE" }) }),
      env,
    );
    expect(done.status, await done.clone().text()).toBe(200);
    await remind(morning(MONDAY, 3));
    expect(sent.filter((m) => m.to === SCOOTER && m.text.includes("Top Barz protection plan") && /Reminder|open/i.test(m.subject))).toHaveLength(0);
  });

  it("a card the system closed itself does not end an ask the partner has not answered", async () => {
    await deliver({ subject: "Top Barz protection plan", cc: WALKER });
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'DONE'").run();
    await remind(morning(MONDAY, 3));
    expect(remindersTo(SCOOTER)).toHaveLength(1);
  });

  it("sends at most one reminder per ask a day, then again at day 7", async () => {
    await deliver({ subject: "Top Barz protection plan", cc: WALKER });
    await remind(morning(MONDAY, 3));
    // Two guards, each proven alone: the same day with the step forgotten (one a day), the next day (step already sent).
    await env.WP_OS_DB.prepare("UPDATE chief_asks SET nudged_day = -1").run();
    await remind(new Date(morning(MONDAY, 3).getTime() + 2 * 3600_000));
    expect(remindersTo(SCOOTER), "one a day").toHaveLength(1);
    await env.WP_OS_DB.prepare("UPDATE chief_asks SET nudged_day = 3").run();
    await remind(morning(MONDAY, 4));
    expect(remindersTo(SCOOTER), "day 3 is already sent").toHaveLength(1);
    await remind(morning(MONDAY, 7));
    expect(remindersTo(SCOOTER)).toHaveLength(2);
  });

  it("holds a weekend reminder unless the ask is urgent", async () => {
    await deliver({ subject: "Top Barz protection plan", cc: WALKER });
    const saturday = morning(MONDAY, 5);
    await remind(saturday);
    expect(remindersTo(SCOOTER)).toHaveLength(0);
    await env.WP_OS_DB.prepare("UPDATE chief_asks SET urgent = 1").run();
    await remind(saturday);
    expect(remindersTo(SCOOTER)).toHaveLength(1);
  });

  it("with no model to write the first step, sends nothing and tries again later", async () => {
    await deliver({ subject: "Top Barz protection plan", cc: WALKER });
    const down = (async () => ({ ok: false as const, detail: "no model", text: "" })) as never;
    const out = await remind(morning(MONDAY, 3), down);
    expect(out).toMatchObject({ sent: 0, failed: 1 });
    expect(remindersTo(SCOOTER)).toHaveLength(0);
    expect((await asks())[0]!.nudged_day).toBe(-1);
    expect(await events("chief.ask_reminder_not_sent")).toBe(1);
    const [why] = await all<{ payload_json: string }>("SELECT payload_json FROM event_record WHERE event_type = 'chief.ask_reminder_not_sent'");
    expect(JSON.parse(why!.payload_json), "refused for having no model, not by a crash further on").toEqual({ why: "NO_MODEL" });
    await remind(new Date(morning(MONDAY, 3).getTime() + 2 * 3600_000));
    expect(remindersTo(SCOOTER)).toHaveLength(1);
  });

  it("sends one open list a day, to the partner it is about only, and the off switch stops it", async () => {
    await deliver({ subject: "Top Barz protection plan", cc: WALKER });
    const lists = (address: string) => sent.filter((m) => m.to === address && m.text.includes("still open with me"));
    // As shipped, Walker's reminders switch is already off for Scooter (0340): no list.
    await remind(morning(MONDAY, 1));
    expect(lists(SCOOTER)).toHaveLength(0);
    await env.WP_OS_DB.prepare("UPDATE chief_setting SET value = '0' WHERE chief_id = 'aie_walker' AND key = 'reminders_off'").run();
    await remind(morning(MONDAY, 1));
    await remind(new Date(morning(MONDAY, 1).getTime() + 3600_000));
    expect(lists(SCOOTER)).toHaveLength(1);
    expect(lists(SCOOTER)[0]!.text).toContain("Top Barz protection plan");
    expect(sent.filter((m) => m.to !== SCOOTER)).toHaveLength(0);
    await switchOff();
    await remind(morning(MONDAY, 2));
    expect(lists(SCOOTER)).toHaveLength(1);
  });

  it("a held ask is not due one minute before its start, and is due from it", () => {
    const held = { created_at: "2026-12-25T18:00:00.000Z", nudge_from: "2027-01-04T15:00:00.000Z" };
    expect(reminderStep(held, new Date("2027-01-04T14:59:00.000Z"))).toBeNull();
    expect(reminderStep(held, new Date("2027-01-04T15:00:00.000Z"))).toBe(0);
  });

  it("a seeded ask held until 4 January sends nothing before 09:00 Central that day, then day 3 counts from it", async () => {
    const seededOn = new Date("2026-12-28T18:00:00.000Z");
    await env.WP_OS_DB.prepare(
      "INSERT INTO chief_asks (id, chief, partner, subject, summary, status, created_at, asked_by, nudge_from) VALUES ('ca_seed', 'walker', ?1, 'Top Barz protection plan', 'read and start', 'OPEN', ?2, ?3, '2027-01-04T15:00:00.000Z')",
    )
      .bind(SCOOTER, seededOn.toISOString(), SEQUOIA)
      .run();
    await env.WP_OS_DB.prepare(
      "INSERT INTO work_card (id, firm_scope, title, state, owner_type, owner_id, created_by, created_at, updated_at) VALUES ('wc_seed', 'west-peek', 'Top Barz protection plan', 'OPEN', 'AI', 'aie_walker', 'test', ?1, ?1)",
    )
      .bind(seededOn.toISOString())
      .run();
    await env.WP_OS_DB.prepare("UPDATE chief_asks SET work_card_id = 'wc_seed' WHERE id = 'ca_seed'").run();
    await remind(new Date("2026-12-31T18:00:00.000Z"));
    await remind(new Date("2027-01-04T14:59:00.000Z"));
    expect(remindersTo(SCOOTER)).toHaveLength(0);
    await remind(new Date("2027-01-04T15:00:00.000Z"));
    expect(remindersTo(SCOOTER)).toHaveLength(1);
    await remind(new Date("2027-01-06T17:00:00.000Z"));
    expect(remindersTo(SCOOTER)).toHaveLength(1);
    await remind(new Date("2027-01-07T17:00:00.000Z"));
    expect(remindersTo(SCOOTER)).toHaveLength(2);
  });
});

// A seeded ask has no mail thread, so nothing but the meaning of what the partner wrote can tie a reply to it.
describe("a seeded ask and the partner's reply on some other thread", () => {
  const SEEDED = new Date("2026-12-28T18:00:00.000Z");
  const DAY0 = new Date("2027-01-04T15:00:00.000Z");
  const DAY3 = new Date("2027-01-07T17:00:00.000Z");
  const SERVICE_ACCOUNT = JSON.stringify({
    client_email: "sa@firm.iam.example",
    private_key: generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }),
  });
  let queries: string[] = [];
  let prompts: string[] = [];

  /** Stands in for the chief's model: it stops only when the words "done, signed" reached it. */
  const matching: SeatRead = async (_env, req) => {
    prompts.push(req.prompt);
    const stop = req.prompt.includes("done, signed");
    return { ok: true, detail: "ok", text: JSON.stringify({ stop, why: stop ? "He wrote that it is signed." : "", first_step: "I drafted the checklist." }) };
  };
  const down: SeatRead = async () => ({ ok: false, detail: "no model", text: "" });

  async function seedAsk(): Promise<void> {
    await env.WP_OS_DB.prepare(
      "INSERT INTO chief_asks (id, chief, partner, subject, summary, status, created_at, asked_by, nudge_from) VALUES ('ca_seed', 'walker', ?1, 'Top Barz protection plan', 'read and start', 'OPEN', ?2, ?3, '2027-01-04T15:00:00.000Z')",
    )
      .bind(SCOOTER, SEEDED.toISOString(), SEQUOIA)
      .run();
    await env.WP_OS_DB.prepare(
      "INSERT INTO work_card (id, firm_scope, title, state, owner_type, owner_id, created_by, created_at, updated_at) VALUES ('wc_seed', 'west-peek', 'Top Barz protection plan', 'OPEN', 'AI', 'aie_walker', 'test', ?1, ?1)",
    )
      .bind(SEEDED.toISOString())
      .run();
    await env.WP_OS_DB.prepare("UPDATE chief_asks SET work_card_id = 'wc_seed' WHERE id = 'ca_seed'").run();
  }

  /** The partner's Sent folder, as Gmail would answer for it. */
  function gmail(mail: Array<{ subject: string; snippet: string }> | "unreadable"): void {
    env.WP_OS_GOOGLE_SERVICE_ACCOUNT_JSON = SERVICE_ACCOUNT;
    const resend = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.host === "oauth2.googleapis.com") return Response.json({ access_token: "ya29.fixture", expires_in: 3600 });
      if (url.host !== "gmail.googleapis.com") return resend(input, init);
      if (mail === "unreadable") return new Response("{}", { status: 500 });
      if (url.pathname.endsWith("/threads")) {
        queries.push(url.searchParams.get("q")!);
        return Response.json({ threads: mail.map((_, i) => ({ id: `th${i}` })) });
      }
      const one = mail[Number(url.pathname.split("/th").at(-1))]!;
      const headers = [
        { name: "To", value: SEQUOIA },
        { name: "Subject", value: one.subject },
        { name: "Date", value: "Sat, 02 Jan 2027 16:00:00 +0000" },
      ];
      return Response.json({ messages: [{ labelIds: ["SENT"], snippet: one.snippet, payload: { headers } }] });
    });
  }

  const seeded = async () => (await asks()).find((a) => a.id === "ca_seed")!;
  /** The chief's own lines on the ask's card, of one kind. */
  const lines = async (kind: "askstop" | "replycheck") => {
    const opening = kind === "askstop" ? "I stopped reminding about" : "I could not check every reply to";
    const [card] = await all<{ description: string | null }>("SELECT description FROM work_card WHERE id = 'wc_seed'");
    return (card?.description ?? "").split("\n").filter((line) => line.startsWith(`• ${opening}`));
  };

  beforeEach(async () => {
    queries = [];
    prompts = [];
    await seedAsk();
  });

  it("a reply that is only in his Sent mail stops it, with a line on the card saying why, and no list names it", async () => {
    gmail([{ subject: "Paperwork", snippet: "done, signed" }]);
    await env.WP_OS_DB.prepare("UPDATE chief_setting SET value='0' WHERE chief_id='aie_walker' AND key='reminders_off'").run();
    await remind(DAY0, matching);
    expect(remindersTo(SCOOTER)).toHaveLength(0);
    expect((await seeded()).replied_at).not.toBeNull();
    expect(await lines("askstop")).toEqual([expect.stringContaining("He wrote that it is signed.")]);
    expect(sent.filter((m) => m.subject.includes("open asks"))).toHaveLength(0);
    expect(queries[0]).toBe(`in:sent after:${SEEDED.getTime() / 1000}`);
  });

  it("a reply emailed to Walker on a new subject stops it from what the body says", async () => {
    vi.setSystemTime(new Date("2027-01-02T16:00:00.000Z"));
    await deliver({ from: SCOOTER, to: WALKER, subject: "Paperwork", body: "done, signed" });
    gmail([]);
    await remind(DAY0, matching);
    expect(remindersTo(SCOOTER)).toHaveLength(0);
    expect((await seeded()).replied_at).not.toBeNull();
  });

  it("mail about something else is shown to the model and the reminder still goes", async () => {
    gmail([{ subject: "Lunch", snippet: "Friday works for me" }]);
    await remind(DAY0, matching);
    expect(prompts[0]).toContain("Friday works for me");
    expect(remindersTo(SCOOTER)).toHaveLength(1);
    expect((await seeded()).replied_at).toBeNull();
    expect(await lines("replycheck")).toHaveLength(0);
  });

  it("Sent mail that cannot be read keeps reminding, says so, and puts one line on the card", async () => {
    gmail("unreadable");
    await remind(DAY0, matching);
    await remind(DAY3, matching);
    expect(remindersTo(SCOOTER)).toHaveLength(2);
    expect(remindersTo(SCOOTER)[0]!.text).toContain("could not check all your replies");
    expect((await seeded()).replied_at).toBeNull();
    expect(await lines("replycheck")).toHaveLength(1);
  });

  it("a model that stops answering does not stop a reminder whose first step is already written", async () => {
    gmail([]);
    await remind(DAY0, matching);
    await remind(DAY3, down);
    expect(remindersTo(SCOOTER)).toHaveLength(2);
    expect(remindersTo(SCOOTER)[1]!.text).toContain("could not check all your replies");
    expect((await seeded()).replied_at).toBeNull();
    expect(await lines("replycheck")).toHaveLength(1);
  });

  it("with no model and nothing written yet, it sends nothing, stays open, and says so once on the card", async () => {
    gmail([]);
    await remind(DAY0, down);
    await remind(new Date(DAY0.getTime() + 2 * 3600_000), down);
    expect(remindersTo(SCOOTER)).toHaveLength(0);
    expect((await seeded()).replied_at).toBeNull();
    expect(await lines("replycheck")).toHaveLength(1);
  });

  it("a first step already written is not asked for again: stop=false with none is a full answer", async () => {
    gmail([]);
    await remind(DAY0, matching);
    await remind(DAY3, async () => ({ ok: true, detail: "ok", text: JSON.stringify({ stop: false, why: "", first_step: "" }) }));
    expect(remindersTo(SCOOTER)).toHaveLength(2);
    expect(remindersTo(SCOOTER)[1]!.text).not.toContain("could not check");
    expect(await lines("replycheck")).toHaveLength(0);
  });
});
