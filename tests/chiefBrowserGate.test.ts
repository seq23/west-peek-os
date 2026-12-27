/** A chief's publish, submit or signing in the browser goes through the outgoing gate. The email host and the reader are stubs. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const read = vi.hoisted(() => ({ verdict: null as Record<string, unknown> | null, seen: [] as string[] }));
vi.mock("../src/worker/services/partnerUnderstood", async (importOriginal) => ({
  ...await importOriginal<typeof import("../src/worker/services/partnerUnderstood")>(),
  FIRST_READERS: [{ name: "FIXTURE", read: async (...args: unknown[]) => {
    read.seen.push(JSON.stringify(args.slice(1)));
    return read.verdict ? { ok: true, text: JSON.stringify(read.verdict) } : { ok: false, text: "" };
  } }],
}));

import type { Env } from "../src/worker/env";
import { handleRequest } from "../src/worker/index";
import { browserOutward, type OutwardStep } from "../src/worker/services/chiefBrowserGate";
import { setChiefSwitch } from "../src/worker/services/chiefReplies";
import { PARTNERS } from "../src/shared/registry/partners";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";

const owner = PARTNERS.find((p) => p.firstName === "Sequoia")!;
const other = PARTNERS.find((p) => p.firstName === "Scooter")!;
const CLEAN = { quality_ok: true, buyer_ok: true, legal_ok: true, kind: "meeting_scheduling", money_or_lock_in: false,
  fund_deck: false, lp_or_brokerage: false, why: "a plain thank-you" };

let db: TestDb;
let env: Env;
let notices: Array<{ to: string | string[]; subject: string; text: string }> = [];
let n = 0;
/** Which partner's approval email the mail service refuses. */
let refuse: string | null = null;

beforeAll(async () => {
  db = await createTestDb();
  env = makeTestEnv(db.db, { WP_OS_SECRET_HANDOFF_KEY: btoa("x".repeat(32)), WP_OS_AI_EMAIL_PARTNERS: "enabled",
    WP_OS_EMAIL_SEND: "enabled", RESEND_API_KEY: "re_test_fixture", WP_OS_EMAIL_FROM: "os@westpeek.ventures" } as Partial<Env>);
});
afterAll(async () => { vi.unstubAllGlobals(); await disposeTestDb(db); });
beforeEach(async () => {
  read.verdict = CLEAN;
  read.seen = [];
  notices = [];
  refuse = null;
  for (const sql of ["DELETE FROM chief_browser_gate", "DELETE FROM chief_gate", "DELETE FROM chief_action_approval", "DELETE FROM chief_setting"]) {
    await env.WP_OS_DB.prepare(sql).run();
  }
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.host !== "api.resend.com") throw new Error(`unexpected fetch ${url.host}`);
    const mail = JSON.parse(String(init?.body));
    if (refuse && [mail.to].flat().includes(refuse)) return new Response("no", { status: 500 });
    notices.push(mail);
    return Response.json({ id: `notice-${++n}` });
  });
});

const step = (words: string, over: Partial<OutwardStep> = {}): OutwardStep => ({ chief: "aie_walker", cardId: null, kind: "post",
  action: { origin: "https://social.example", path: "/new", action: "click", target: { role: "button", name: "Post" }, value: null, effect: "post" },
  what: "Post the sponsor thank-you", words, ...over });
const asks = (partner: string) => notices.filter((m) => [m.to].flat().includes(partner));
const tap = async (partner: string, action: "APPROVE" | "DECLINE") => {
  const token = asks(partner).map((m) => m.text.match(/\/api\/chief-approve\/([^\s]+)/)?.[1]).filter(Boolean).at(-1)!;
  const res = await handleRequest(new Request(`https://fixture.example/api/chief-approve/${token}/decide`, { method: "POST",
    headers: { "x-wpos-dev-user": partner, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ action }).toString() }), env);
  expect(res.status).toBeLessThan(400);
};
const statuses = async () => (await env.WP_OS_DB.prepare("SELECT status FROM chief_action_approval ORDER BY status").all<{ status: string }>())
  .results.map((r) => r.status);
const autoOn = () => setChiefSwitch(env, "aie_walker", "auto_send", true, "test");
/** The first of a kind is tapped and used, so the kind is one a partner has already said yes to. */
async function seenTheKind() {
  expect(await browserOutward(env, step("Thank you to our first sponsor."))).toMatchObject({ ok: false, code: "WAITING_FOR_YOUR_TAP" });
  await tap(owner.email, "APPROVE");
  expect(await browserOutward(env, step("Thank you to our first sponsor."))).toEqual({ ok: true, how: "approved" });
  notices = [];
}

describe("the first of a kind waits for one tap, and after it the gates alone let it go", () => {
  it("asks Sequoia only the first time, then posts the next one with no tap when auto-send is on", async () => {
    await autoOn();
    await seenTheKind();
    expect(await browserOutward(env, step("Thank you to our second sponsor."))).toEqual({ ok: true, how: "gate" });
    expect(notices).toHaveLength(0);
  });

  it("asks nobody but Sequoia for that first one", async () => {
    await browserOutward(env, step("Thank you to our first sponsor."));
    expect(asks(owner.email)).toHaveLength(1);
    expect(asks(other.email)).toHaveLength(0);
  });

  it("keeps asking while the chief's auto-send switch is off", async () => {
    await seenTheKind();
    expect(await browserOutward(env, step("Thank you to our second sponsor."))).toMatchObject({ ok: false, code: "WAITING_FOR_YOUR_TAP" });
  });

  it("a yes covers those words only: changed words are asked again", async () => {
    await browserOutward(env, step("Thank you to our first sponsor."));
    await tap(owner.email, "APPROVE");
    expect(await browserOutward(env, step("Thank you to our first sponsor. Also, a new line."))).toMatchObject({ ok: false, code: "WAITING_FOR_YOUR_TAP" });
  });

  it("asking again while the tap is waiting sends no second email and reads nothing again", async () => {
    const first = await browserOutward(env, step("Thank you to our first sponsor."));
    const second = await browserOutward(env, step("Thank you to our first sponsor."));
    expect(second).toEqual(first);
    expect(notices).toHaveLength(1);
    expect(read.seen).toHaveLength(1);
  });
});

describe("money, signing and anything unread wait for both partners", () => {
  it("money: one yes spends nothing and posts nothing, both yeses do", async () => {
    await autoOn();
    await seenTheKind();
    read.verdict = { ...CLEAN, money_or_lock_in: true, why: "names a fee" };
    const post = step("Our sponsorship is closed at the new fee.");
    expect(await browserOutward(env, post)).toMatchObject({ ok: false, code: "WAITING_FOR_YOUR_TAP" });
    expect(asks(owner.email)).toHaveLength(1);
    expect(asks(other.email)).toHaveLength(1);
    await tap(owner.email, "APPROVE");
    expect(await browserOutward(env, post)).toMatchObject({ ok: false, code: "WAITING_FOR_YOUR_TAP" });
    expect(await statuses()).toEqual(["APPROVED", "PENDING", "USED"]);
    await tap(other.email, "APPROVE");
    expect(await browserOutward(env, post)).toEqual({ ok: true, how: "approved" });
  });

  it("a check that cannot be made asks both, and a later clean read does not shrink it to one", async () => {
    await autoOn();
    await seenTheKind();
    read.verdict = null;
    const post = step("Thank you to our third sponsor.");
    expect(await browserOutward(env, post)).toMatchObject({ ok: false, code: "WAITING_FOR_YOUR_TAP" });
    expect(asks(other.email)).toHaveLength(1);
    read.verdict = CLEAN;
    await tap(owner.email, "APPROVE");
    expect(await browserOutward(env, post)).toMatchObject({ ok: false, code: "WAITING_FOR_YOUR_TAP" });
  });

  it("once both were asked, letting the links expire does not shrink it to one", async () => {
    await autoOn();
    await seenTheKind();
    read.verdict = null;
    const post = step("Thank you to our fourth sponsor.");
    await browserOutward(env, post);
    read.verdict = CLEAN;
    const later = new Date(Date.now() + 40 * 86_400_000);
    expect(await browserOutward(env, post, later)).toMatchObject({ ok: false, code: "WAITING_FOR_YOUR_TAP" });
    expect(asks(other.email)).toHaveLength(2);
  });

  it.each([["Sequoia", owner.email, other.email], ["Scooter", other.email, owner.email]])("an approval email to %s that fails never leaves the other's yes as enough", async (_who, failed, asked) => {
    await autoOn();
    await seenTheKind();
    read.verdict = { ...CLEAN, money_or_lock_in: true, why: "names a fee" };
    const post = step("Our sponsorship is closed at the new fee.");
    refuse = failed;
    expect(await browserOutward(env, post)).toMatchObject({ ok: false, code: "APPROVAL_COULD_NOT_ASK" });
    refuse = null;
    // The retry reads clean, and still needs both.
    read.verdict = CLEAN;
    expect(await browserOutward(env, post)).toMatchObject({ ok: false, code: "WAITING_FOR_YOUR_TAP" });
    await tap(asked, "APPROVE");
    expect(await browserOutward(env, post)).toMatchObject({ ok: false, code: "WAITING_FOR_YOUR_TAP" });
    await tap(failed, "APPROVE");
    expect(await browserOutward(env, post)).toEqual({ ok: true, how: "approved" });
  });

  it("a page with no words to read is unread, so both", async () => {
    expect(await browserOutward(env, step("  "))).toMatchObject({ ok: false, code: "WAITING_FOR_YOUR_TAP" });
    expect(asks(other.email)).toHaveLength(1);
    expect(read.seen).toHaveLength(0);
  });

  it("a page part that could not be read asks both, whatever words were found beside it", async () => {
    expect(await browserOutward(env, step("Thank you to our sponsor.", { unread: true }))).toMatchObject({ ok: false, code: "WAITING_FOR_YOUR_TAP" });
    expect(asks(other.email)).toHaveLength(1);
    expect(read.seen).toHaveLength(0);
  });

  it("tells the reader what the step is on the site: a signing is read as a signing", async () => {
    await browserOutward(env, step("Sponsor agreement: twelve months.", { kind: "accept_terms" }));
    expect(read.seen.join("")).toContain("<step>sign</step>");
    expect(read.seen.join("")).toContain("signs or accepts an agreement");
    expect(read.seen.join("")).toContain("social.example");
  });
});

describe("what never goes", () => {
  it("a partner's no stands for those words, even when the gate would now pass them", async () => {
    await autoOn();
    await seenTheKind();
    read.verdict = null;
    const post = step("Thank you to our fourth sponsor.");
    await browserOutward(env, post);
    await tap(other.email, "DECLINE");
    read.verdict = CLEAN;
    expect(await browserOutward(env, post)).toEqual({ ok: false, code: "DECLINED_BY_PARTNER" });
  });

  it("words about a brokerage deal wait for Sequoia even after the first of their kind", async () => {
    await autoOn();
    await seenTheKind();
    read.verdict = { ...CLEAN, lp_or_brokerage: true };
    expect(await browserOutward(env, step("A note on the block we are placing."))).toMatchObject({ ok: false, code: "WAITING_FOR_YOUR_TAP" });
    expect(asks(owner.email)).toHaveLength(1);
    expect(asks(other.email)).toHaveLength(0);
  });

  it("a post naming a committed LP waits for Sequoia, though the reader saw nothing", async () => {
    await autoOn();
    await seenTheKind();
    await db.db.prepare("INSERT OR IGNORE INTO lp_record (id, legal_name, lp_type, status, created_by) VALUES ('lpr_gate','Harbor Test Trust','INSTITUTION','COMMITTED','test')").run();
    expect(await browserOutward(env, step("Good to see Harbor Test Trust at the event."))).toMatchObject({ ok: false, code: "WAITING_FOR_YOUR_TAP" });
    expect(asks(owner.email)).toHaveLength(1);
  });

  it("words too long for a partner to be shown whole are refused, and nobody is asked", async () => {
    expect(await browserOutward(env, step("a".repeat(11_500)))).toEqual({ ok: false, code: "TOO_LONG_TO_CHECK" });
    expect(notices).toHaveLength(0);
  });

  it("with no way to ask, it says so and posts nothing", async () => {
    const blind = { ...env, WP_OS_SECRET_HANDOFF_KEY: undefined } as Env;
    expect(await browserOutward(blind, step("Thank you to our first sponsor."))).toEqual({ ok: false, code: "APPROVAL_COULD_NOT_ASK" });
  });
});
