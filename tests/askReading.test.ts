import { firstRead } from "./helpers/aiShapes";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import { handleInboundEmail } from "../src/worker/effects/inboundEmail";
import { TRUSTED_AUTHSERV_ID } from "../src/shared/intake/partnerAuthority";
import { INTAKE_MAILBOX } from "../src/shared/intake/emailTriggers";
import { sendUnderstoodReplies, type SeatRead } from "../src/worker/services/partnerUnderstood";
import { cardReading } from "../src/worker/services/askReading";
import { privateMaterialConstraint, readingOf } from "../src/shared/intake/askReading";
import type { Env } from "../src/worker/env";

/**
 * THE CHIEF READS MEANING (15 Dec 2026, wc_540eb071). A partner's "Don't publish anything yet." is a preview-only
 * request, never a private document; "for you two and me only, so please don't copy or forward it" (13 Nov, issue #357)
 * is privacy. The model's reading is stubbed (no network); everything else is the real first-read and card path.
 */
let t: TestDb;
let env: Env;

const genuineFrom = (address: string): string =>
  `${TRUSTED_AUTHSERV_ID}; dkim=pass header.d=westpeek-ventures.20251104.gappssmtp.com header.s=20251104; ` +
  `dmarc=none header.from=westpeek.ventures policy.dmarc=none; ` +
  `spf=pass (${TRUSTED_AUTHSERV_ID}: domain of ${address} designates 2607:f8b0:4864:20::f2e as permitted sender) smtp.mailfrom=${address}; arc=none`;

let n = 0;
function deliver(subject: string, body: string): Promise<void> {
  const bytes = new TextEncoder().encode(body);
  const headers = new Headers({ from: '"Sequoia Taylor" <sequoia@westpeek.ventures>', subject, "authentication-results": genuineFrom("sequoia@westpeek.ventures"), "message-id": `<reading-${++n}@example.test>` });
  return handleInboundEmail({ from: "sequoia@westpeek.ventures", to: INTAKE_MAILBOX, headers, raw: new Blob([bytes]).stream(), rawSize: bytes.byteLength }, env);
}
const cardOf = async (subject: string) => (await env.WP_OS_DB.prepare("SELECT id, firm_scope FROM work_card WHERE title LIKE ?1 ORDER BY created_at DESC LIMIT 1").bind(`%${subject}%`).first<{ id: string; firm_scope: string }>())!;

const VOTE_ASK = "Please add the voting page for the booth preview and send me the link. Don't publish anything yet.";
const PLAN_ASK = "The plan doc is for you two and me only, so please don't copy or forward it.";
const noModel: SeatRead = async () => { throw new Error("no model call expected"); };

beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db, { WP_OS_DOCUMENTS: t.docs, WP_OS_AI_EMAIL_PARTNERS: "enabled", WP_OS_EMAIL_SEND: "enabled", RESEND_API_KEY: "re_test_not_a_real_key" });
  vi.stubGlobal("fetch", async (url: string | URL | Request) => {
    if (String(url).includes("api.resend.com")) return new Response(JSON.stringify({ id: "re_1" }), { status: 200 });
    throw new Error(`unexpected fetch in test: ${String(url)}`);
  });
});
afterAll(async () => { vi.unstubAllGlobals(); await disposeTestDb(t); });

describe("the reading of a partner's email rides on its card", () => {
  it("REPLAY wc_540eb071: 'Don't publish anything yet' reads as preview-only and no privacy, with no second model call", async () => {
    await deliver("Voting page preview", `Hi Porter. ${VOTE_ASK}`);
    const read: SeatRead = async () => ({ ok: true, detail: "ok", reader: "CLAUDE", text: firstRead({ asks: ["Please add the voting page for the booth preview"], privacy: null, live: "preview_only" }) });
    expect(await sendUnderstoodReplies(env, new Date(), read)).toBeGreaterThan(0);
    const card = await cardOf("Voting page preview");
    const r = await cardReading(env, card, [VOTE_ASK], noModel);
    expect(r).toEqual({ ok: true, privacy: null, live: "preview_only" });
  });

  it("words typed on the board since his email are read too when the caller asks", async () => {
    await deliver("Typed since the email", `Hi Porter. ${VOTE_ASK}`);
    const read: SeatRead = async () => ({ ok: true, detail: "ok", reader: "CLAUDE", text: firstRead({ asks: ["Please add the voting page for the booth preview"], privacy: null, live: "preview_only" }) });
    await sendUnderstoodReplies(env, new Date(), read);
    const card = await cardOf("Typed since the email");
    expect(await cardReading(env, card, [VOTE_ASK, PLAN_ASK], noModel)).toMatchObject({ ok: true, privacy: null });
    const chief: SeatRead = async () => ({ ok: true, detail: "ok", reader: "CLAUDE", text: JSON.stringify({ privacy: PLAN_ASK, live: "unstated" }) });
    expect(await cardReading(env, card, [VOTE_ASK, PLAN_ASK], chief, { typedToo: true })).toMatchObject({ ok: true, privacy: PLAN_ASK });
  });

  it("the 13 Nov sentence still reads as privacy, quoted, and becomes the standing constraint", async () => {
    await deliver("Site build with plan", `Hi Porter. Please build the site from the folder. ${PLAN_ASK}`);
    const read: SeatRead = async () => ({ ok: true, detail: "ok", reader: "CLAUDE", text: firstRead({ asks: ["Please build the site from the folder."], privacy: PLAN_ASK, live: "unstated" }) });
    await sendUnderstoodReplies(env, new Date(), read);
    const card = await cardOf("Site build with plan");
    const r = await cardReading(env, card, [PLAN_ASK], noModel);
    expect(r).toMatchObject({ ok: true, privacy: PLAN_ASK });
    expect(privateMaterialConstraint((r as { privacy: string }).privacy)).toContain(PLAN_ASK);
  });

  it("a job merged into another brings its privacy sentence with it", async () => {
    await deliver("Folded plan job", `Hi Porter. Please build the site from the folder. ${PLAN_ASK}`);
    await sendUnderstoodReplies(env, new Date(), async () => ({ ok: true, detail: "ok", reader: "CLAUDE", text: firstRead({ asks: ["Please build the site from the folder."], privacy: PLAN_ASK, live: "preview_only" }) }));
    await deliver("Kept job", "Hi Porter. Please add a header link.");
    await sendUnderstoodReplies(env, new Date(), async () => ({ ok: true, detail: "ok", reader: "CLAUDE", text: firstRead({ asks: ["Please add a header link."], privacy: null, live: "unstated" }) }));
    const from = await cardOf("Folded plan job");
    const into = await cardOf("Kept job");
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED', merged_into_card_id = ?2 WHERE id = ?1").bind(from!.id, into!.id).run();
    // The folded job's privacy follows; its "do not publish yet" stays its own.
    expect(await cardReading(env, into!, ["Please add a header link."], noModel)).toEqual({ ok: true, privacy: PLAN_ASK, live: "unstated", carried: true });
  });

  /** Two read jobs, the first folded into the second. `privacy` is what the first read found in the folded job's mail. */
  async function folded(name: string, privacy: string | null) {
    const read = (said: string | null, ask: string): SeatRead => async () => ({ ok: true, detail: "ok", reader: "CLAUDE", text: firstRead({ asks: [ask], privacy: said, live: "unstated" }) });
    await deliver(`Folded ${name}`, "Hi Porter. Please build the sample page from the folder.");
    await sendUnderstoodReplies(env, new Date(), read(privacy, "Please build the sample page from the folder."));
    await deliver(`Kept ${name}`, "Hi Porter. Please add a header link.");
    await sendUnderstoodReplies(env, new Date(), read(null, "Please add a header link."));
    const from = await cardOf(`Folded ${name}`);
    const into = await cardOf(`Kept ${name}`);
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'CANCELLED', merged_into_card_id = ?2 WHERE id = ?1").bind(from.id, into.id).run();
    return { from, into };
  }
  const noMailReading = (cardId: string) => env.WP_OS_DB.prepare("DELETE FROM partner_understood WHERE work_card_id = ?1").bind(cardId).run();
  const KEPT_WORDS = ["Please add a header link."];

  it("a merged job whose words were typed has its privacy in ask_reading, and it comes along", async () => {
    const { from, into } = await folded("typed job", null);
    await noMailReading(from.id);
    await env.WP_OS_DB.prepare("INSERT INTO ask_reading (work_card_id, text_hash, privacy, live, reader) VALUES (?1, 'sample-hash', ?2, 'unstated', 'CLAUDE')").bind(from.id, PLAN_ASK).run();
    expect(await cardReading(env, into, KEPT_WORDS, noModel)).toEqual({ ok: true, privacy: PLAN_ASK, live: "unstated", carried: true });
  });

  it("a merged job nobody has read waits for the chief, never 'no privacy'", async () => {
    const { from, into } = await folded("unread job", null);
    await noMailReading(from.id);
    const down: SeatRead = async () => ({ ok: false, detail: "usage spent", text: "" });
    const waiting = await cardReading(env, into, KEPT_WORDS, down);
    expect(waiting.ok).toBe(false);
    expect((waiting as { reason: string }).reason).toContain("waiting for the chief");
    const chief: SeatRead = async () => ({ ok: true, detail: "ok", reader: "CLAUDE", text: JSON.stringify({ privacy: PLAN_ASK, live: "unstated" }) });
    expect(await cardReading(env, into, KEPT_WORDS, chief)).toEqual({ ok: true, privacy: PLAN_ASK, live: "unstated", carried: true });
  });

  it("the kept job's own sentence does not drop a merged job's", async () => {
    const { into } = await folded("two sentences", PLAN_ASK);
    await noMailReading(into.id);
    const OWN = "Keep the header plan to ourselves.";
    const chief: SeatRead = async () => ({ ok: true, detail: "ok", reader: "CLAUDE", text: JSON.stringify({ privacy: OWN, live: "unstated" }) });
    expect(await cardReading(env, into, KEPT_WORDS, chief)).toEqual({ ok: true, privacy: `${OWN} ${PLAN_ASK}`, live: "unstated" });
  });

  it("a merged job sharing the kept job's Drive folder is not 'carried': its private file is in this package", async () => {
    const { from, into } = await folded("same folder job", PLAN_ASK);
    for (const id of [from.id, into.id]) {
      await env.WP_OS_DB.prepare("INSERT OR REPLACE INTO web_property_change (work_card_id, target_repo, drive_folder_id) VALUES (?1, 'sample-site', 'sample-folder')").bind(id).run();
    }
    expect(await cardReading(env, into, KEPT_WORDS, noModel)).toEqual({ ok: true, privacy: PLAN_ASK, live: "unstated" });
  });

  it("a first read with NO reading in it is 'not read': the card waits for the chief, never 'no privacy'", async () => {
    await deliver("Older read", "Hi Porter. Please add a footer link.");
    const read: SeatRead = async () => ({ ok: true, detail: "ok", reader: "CLAUDE", text: firstRead({ asks: ["Please add a footer link."] }) });
    await sendUnderstoodReplies(env, new Date(), read);
    const card = await cardOf("Older read");
    const down: SeatRead = async () => ({ ok: false, detail: "usage spent", text: "" });
    const r = await cardReading(env, card, ["Please add a footer link."], down);
    expect(r.ok).toBe(false);
    expect((r as { reason: string }).reason).toContain("waiting for the chief");
    const garbled: SeatRead = async () => ({ ok: true, detail: "ok", text: "not json" });
    expect((await cardReading(env, card, ["Please add a footer link."], garbled)).ok).toBe(false);
  });

  it("an older email is read once by the chief, then kept (the second ask makes no model call)", async () => {
    const card = await cardOf("Older read");
    let calls = 0;
    const chief: SeatRead = async () => { calls++; return { ok: true, detail: "ok", reader: "CLAUDE", text: JSON.stringify({ privacy: null, live: "go_live" }) }; };
    expect(await cardReading(env, card, ["Please add a footer link."], chief)).toEqual({ ok: true, privacy: null, live: "go_live" });
    expect(await cardReading(env, card, ["Please add a footer link."], noModel)).toEqual({ ok: true, privacy: null, live: "go_live" });
    expect(calls).toBe(1);
  });
});

describe("readingOf", () => {
  it("a missing privacy field is not a reading; an empty one is 'none'; a seen sentence is never dropped", () => {
    expect(readingOf({})).toBeNull();
    expect(readingOf({ privacy: 5 })).toBeNull();
    expect(readingOf({ privacy: null, live: "preview_only" })).toEqual({ privacy: null, live: "preview_only" });
    expect(readingOf({ privacy: "  ", live: "nonsense" })).toEqual({ privacy: null, live: "unstated" });
    expect(readingOf({ privacy: "Keep it private." })?.privacy).toBe("Keep it private.");
  });
});
