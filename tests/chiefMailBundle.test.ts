import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";

/**
 * NON-URGENT MAIL TO A PARTNER WAITS FOR ONE AFTERNOON EMAIL, AND NONE IS LOST (26 Dec 2026). Unsure, unread or
 * unwritable goes at once, as before.
 */

const read = vi.fn<(env: unknown, input: { purpose: string }) => Promise<{ ok: boolean; text: string }>>();
vi.mock("../src/worker/services/partnerUnderstood", async (original) => ({
  ...(await original<object>()),
  confidentialSeatRead: (env: unknown, input: { purpose: string }) => read(env, input),
}));

import { partnerByName } from "../src/shared/registry/partners";
import type { OwnerMailKind } from "../src/shared/email/ownerMail";
import { HOME_FIRM_SCOPE } from "../src/worker/services/authorize";
import { sendPartnersLetter } from "../src/worker/services/execEmail";
import { runMailBundle } from "../src/worker/services/chiefMailBundle";

const HIM = partnerByName("Scooter")!.email;
const HER = partnerByName("Sequoia")!.email;
/** Monday 28 Dec 2026 in Central time. */
const TEN_AM = new Date("2026-12-28T16:00:00Z");
const FOUR_PM = new Date("2026-12-28T22:00:00Z");
const NEXT_MORNING = new Date("2026-12-29T14:00:00Z");

let t: TestDb;
let env: Env;
let posted: Array<{ to: string[]; subject: string; text: string }> = [];
let refuse: (subject: string) => boolean = () => false;

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  await disposeTestDb(t);
});

beforeEach(async () => {
  await t.db.prepare("DELETE FROM chief_mail_hold").run();
  env = makeTestEnv(t.db, {
    WP_OS_AI_EMAIL_PARTNERS: "enabled", WP_OS_EMAIL_SEND: "enabled", RESEND_API_KEY: "re_test_not_a_real_key",
    WP_OS_EMAIL_FROM: "os@westpeek.ventures",
  } as Partial<Env>);
  posted = [];
  refuse = () => false;
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (!String(url).includes("api.resend.com")) throw new Error(`unexpected fetch in test: ${String(url)}`);
    const body = JSON.parse(String(init?.body)) as { to: string[]; subject: string; text: string };
    if (refuse(body.subject)) return new Response(JSON.stringify({ message: "down" }), { status: 500 });
    posted.push(body);
    return new Response(JSON.stringify({ id: `re_${posted.length}` }), { status: 200 });
  });
  read.mockReset().mockResolvedValue({ ok: true, text: "LATER" });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(TEN_AM);
});

let n = 0;
async function debugSend(e: Env, i: Parameters<typeof sendPartnersLetter>[1]) { const r = await sendPartnersLetter(e, i); if (i.employee === "Parker") console.log("DBGPARKER", JSON.stringify(r).slice(0, 700)); return r; }
async function send(over: { kind?: OwnerMailKind; to?: string; from?: string; subject?: string; text?: string; objectType?: string; objectId?: string } = {}) {
  n += 1;
  return debugSend(env, {
    kind: over.kind ?? "progress",
    to: [over.to ?? HIM],
    employee: over.from ?? "Walker",
    subject: over.subject ?? `Walker: note ${n}`,
    text: over.text ?? `Scooter,\n\nThe words of note ${n}, none of them urgent.\n\nWalker`,
    objectType: over.objectType ?? "test_note",
    objectId: over.objectId ?? `obj_${n}`,
    firmScope: HOME_FIRM_SCOPE,
  });
}
const rows = async () =>
  (await t.db.prepare("SELECT state, attempts, subject FROM chief_mail_hold ORDER BY held_at, subject").all<{ state: string; attempts: number; subject: string }>()).results ?? [];
const tick = async (at: Date) => {
  vi.setSystemTime(at);
  await runMailBundle(env, at);
};

describe("a note that can wait", () => {
  it("is held on his page and goes with the others in one email at 4 pm, whole", async () => {
    await send({ subject: "Walker: first", text: "Scooter,\n\nThe first words. Nothing in them needs you.\n\nWalker", objectId: "b1" });
    await send({ subject: "Walker: second", text: "Scooter,\n\nThe second words. Nothing in them needs you.\n\nWalker", objectId: "b2" });
    expect(posted).toHaveLength(0);
    expect((await rows()).map((r) => r.state)).toEqual(["PENDING", "PENDING"]);
    expect((await t.db.prepare("SELECT COUNT(*) AS n FROM notification WHERE object_id IN ('b1', 'b2') AND firm_user_id = ?1").bind(partnerByName("Scooter")!.firmUserId).first<{ n: number }>())!.n).toBe(2);
    await tick(new Date("2026-12-28T21:59:00Z"));
    expect(posted).toHaveLength(0);
    await tick(FOUR_PM);
    expect(posted).toHaveLength(1);
    expect(posted[0]!.subject).toBe("2 updates from the team, none urgent");
    expect(posted[0]!.text).toContain("The first words.");
    expect(posted[0]!.text).toContain("The second words.");
    expect((await rows()).map((r) => r.state)).toEqual(["BUNDLED", "BUNDLED"]);
    await tick(FOUR_PM);
    await tick(NEXT_MORNING);
    expect(posted).toHaveLength(1);
  });

  it("goes by itself, under its own subject, when it is the only one", async () => {
    await send({ subject: "Walker: on its own" });
    await tick(FOUR_PM);
    expect(posted.map((p) => p.subject)).toEqual(["Walker: on its own"]);
    expect((await rows())[0]!.state).toBe("SENT_ALONE");
  });

  it("is sent once when two ticks run together", async () => {
    await send();
    await send();
    vi.setSystemTime(FOUR_PM);
    await Promise.all([runMailBundle(env, FOUR_PM), runMailBundle(env, FOUR_PM)]);
    expect(posted).toHaveLength(1);
  });

  it("goes by itself when the bundle will not go", async () => {
    await send({ subject: "Walker: alpha" });
    await send({ subject: "Walker: beta" });
    refuse = (subject) => subject.includes("none urgent");
    await tick(FOUR_PM);
    expect(posted.map((p) => p.subject).sort()).toEqual(["Walker: alpha", "Walker: beta"]);
    expect((await rows()).map((r) => r.state)).toEqual(["SENT_ALONE", "SENT_ALONE"]);
  });

  it("is kept and tried again when nothing will send", async () => {
    await send({ subject: "Walker: stubborn" });
    refuse = () => true;
    await tick(FOUR_PM);
    expect((await rows())[0]).toMatchObject({ state: "PENDING", attempts: 1 });
    refuse = () => false;
    await tick(new Date("2026-12-28T22:05:00Z"));
    expect(posted).toHaveLength(0); // not before the wait is up
    await tick(new Date("2026-12-28T22:16:00Z"));
    expect(posted.map((p) => p.subject)).toEqual(["Walker: stubborn"]);
  });

  it("goes the next morning if the afternoon run never happened", async () => {
    await send({ subject: "Walker: left over" });
    await tick(NEXT_MORNING);
    expect(posted.map((p) => p.subject)).toEqual(["Walker: left over"]);
  });

  it("is picked up again if a run died holding it", async () => {
    await send({ subject: "Walker: orphan" });
    await t.db.prepare("UPDATE chief_mail_hold SET state = 'SENDING', claimed_at = ?1").bind(FOUR_PM.toISOString()).run();
    await tick(new Date("2026-12-28T22:10:00Z"));
    expect(posted).toHaveLength(0);
    await tick(new Date("2026-12-28T22:45:00Z"));
    expect(posted.map((p) => p.subject)).toEqual(["Walker: orphan"]);
  });
});

describe("what never waits", () => {
  const now = async (over: Parameters<typeof send>[0]) => {
    posted = [];
    await send(over);
    expect(posted, JSON.stringify(over)).toHaveLength(1);
    expect(await rows()).toHaveLength(0);
  };

  it("sends at once when a model says now, says anything else, or cannot be reached", async () => {
    for (const answer of [{ ok: true, text: "NOW" }, { ok: true, text: "" }, { ok: true, text: "maybe later?" }, { ok: false, text: "LATER" }]) {
      read.mockResolvedValue(answer);
      await now({});
    }
    read.mockRejectedValue(new Error("no seat"));
    await now({});
  });

  it("sends answers, approvals, alarms, reminders and brand mail without asking anyone", async () => {
    for (const kind of ["request_result", "approval_request", "security", "confirmation"] as const) await now({ kind });
    await now({ from: "Parker" });
    await now({ subject: "Re: your question about Austin" });
    await t.db.prepare("INSERT OR IGNORE INTO work_card (id, title, state, requested_by_email, firm_scope, created_by) VALUES ('wc_his', 'His ask', 'DONE', ?1, ?2, 'test')").bind(HIM, HOME_FIRM_SCOPE).run();
    await now({ objectType: "work_card", objectId: "wc_his" });
    await now({ objectType: "work_card", objectId: "wc_nobody_knows" });
    expect(read).not.toHaveBeenCalled();
  });

  it("sends at once after 3 pm, so nothing waits overnight", async () => {
    vi.setSystemTime(new Date("2026-12-28T21:00:00Z"));
    await now({});
  });

  it("sends at once when the holding record cannot be written", async () => {
    const broken = new Proxy(t.db, {
      get(target, key) {
        const value = Reflect.get(target, key) as unknown;
        if (key === "prepare") return (sql: string) => { if (sql.includes("INSERT INTO chief_mail_hold")) throw new Error("D1 is down"); return target.prepare(sql); };
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    env = { ...env, WP_OS_DB: broken } as Env;
    await now({});
  });

  it("leaves mail to the owner to her own gate", async () => {
    await send({ to: HER });
    expect(await rows()).toHaveLength(0);
  });
});
