/**
 * The emergency switch for her own Claude key (her ask, 26 Dec 2026), driven through the real route and the real
 * developer-email send, against a stand-in for Boss OS's door and for Resend.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import { handleRequest } from "../src/worker/index";
import type { Env } from "../src/worker/env";
import { setHerKey, sweepEmergencyKey } from "../src/worker/services/emergencyKey";
import { HOME_FIRM_SCOPE, type Actor } from "../src/worker/services/authorize";
import { DEVELOPER_ALARM_TO, STUCK_SUBJECT_PREFIX } from "../src/shared/work/stuckAlarm";

const developer: Actor = { type: "HUMAN", firmUserId: "fu_sequoia_taylor", roles: ["DEVELOPER"], firmScopes: [HOME_FIRM_SCOPE] };

const DEV = "sequoia@westpeek.ventures";
const PARTNER = "scooter@westpeek.ventures";
const HOUR = 3_600_000;

type Sent = { to: string[]; subject: string; text: string };
const sent: Sent[] = [];
let mailDown = false;

/** Boss OS's door: the switch is a time, kept there. */
const boss = {
  until: 0,
  cents: 137 as number | null,
  mode: "ok" as "ok" | "down" | "refused" | "lost_answer" | "crashed" | "too_long" | "dies",
  onPost: null as null | (() => Promise<void>),
  posts: [] as unknown[],
  reads: [] as string[],
  binding: {
    fetch: async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      if (boss.mode === "down") throw new Error("unreachable");
      if (boss.mode === "refused") return new Response("no", { status: 403 });
      const state = () => ({ on: boss.until > Date.now(), until: boss.until > Date.now() ? boss.until : null, cents: boss.cents });
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as { on: boolean };
        boss.posts.push(body);
        await boss.onPost?.();
        // On while on keeps the end, as Boss OS does.
        boss.until = body.on ? (boss.until > Date.now() ? boss.until : Date.now() + (boss.mode === "too_long" ? 48 : 24) * HOUR) : 0;
        if (boss.mode === "dies") {
          boss.mode = "down";
          throw new Error("unreachable");
        }
        if (boss.mode === "lost_answer") throw new Error("the answer was lost");
        if (boss.mode === "crashed") return new Response("boom", { status: 500 });
        return Response.json({ ok: true, data: state() });
      }
      boss.reads.push(url);
      return Response.json({ ok: true, data: { allow: true, emergency: state() } });
    },
  },
};

let t: TestDb;
let env: Env;

async function call(user: string, method: "GET" | "POST", body?: unknown, headers: Record<string, string> = {}) {
  const res = await handleRequest(new Request("https://os.test/api/developer/emergency-key", {
    method,
    headers: { "x-wpos-dev-user": user, "content-type": "application/json", ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }), env);
  return { status: res.status, cache: res.headers.get("cache-control"), body: (await res.json()) as Record<string, any> };
}
const rows = async () => (await t.db.prepare("SELECT * FROM emergency_key_log ORDER BY turned_on_at").all<Record<string, any>>()).results ?? [];
const events = async (type: string) =>
  (await t.db.prepare("SELECT * FROM event_record WHERE event_type = ?1").bind(type).all()).results?.length ?? 0;

beforeAll(async () => {
  t = await createTestDb();
  env = {
    ...makeTestEnv(t.db, { WP_OS_BOSS_LEDGER: boss.binding as unknown as Fetcher }),
    RESEND_API_KEY: "re_test", WP_OS_EMAIL_SEND: "enabled", WP_OS_EMAIL_FROM: "os@westpeek.ventures",
    WP_OS_AI_EMAIL_PARTNERS: "enabled",
  } as Env;
  for (const [id, email] of [["fu_sequoia_taylor", DEV], ["fu_scooter_taylor", PARTNER]]) {
    await t.db.prepare("INSERT OR IGNORE INTO firm_user (id, email, full_name, status) VALUES (?1, ?2, 'Partner', 'ACTIVE')").bind(id, email).run();
  }
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!String(input).startsWith("https://api.resend.com") || mailDown) return new Response("no network in tests", { status: 500 });
    sent.push(JSON.parse(String(init?.body)) as Sent);
    return Response.json({ id: `m_${sent.length}` });
  }));
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await disposeTestDb(t);
});
beforeEach(async () => {
  sent.length = 0;
  mailDown = false;
  Object.assign(boss, { until: 0, cents: 137, mode: "ok", onPost: null });
  boss.posts.length = 0;
  boss.reads.length = 0;
  await t.db.prepare("DELETE FROM emergency_key_log").run();
});

describe("who may see and press it", () => {
  it("gives the other Managing Partner a 404 on both, and asks Boss OS nothing", async () => {
    expect((await call(PARTNER, "GET")).status).toBe(404);
    expect((await call(PARTNER, "POST", { on: true })).status).toBe(404);
    expect(boss.posts).toHaveLength(0);
    expect(boss.reads).toHaveLength(0);
    expect(await rows()).toHaveLength(0);
  });

  it("refuses another site's POST, a form body and anything but { on }", async () => {
    expect((await call(DEV, "POST", { on: true }, { origin: "https://elsewhere.example" })).status).toBe(403);
    expect((await call(DEV, "POST", { on: true }, { "content-type": "text/plain" })).status).toBe(415);
    expect((await call(DEV, "POST", { on: true, until: Date.now() + 90 * HOUR })).status).toBe(400);
    expect((await call(DEV, "POST", { on: "yes" })).status).toBe(400);
    expect(boss.posts).toHaveLength(0);
  });
});

describe("on, then off", () => {
  it("turns on for 24 hours, records it, and emails the developer once however often it is pressed", async () => {
    expect((await call(DEV, "GET")).body.state).toBe("off");
    const before = Date.now();
    const first = await call(DEV, "POST", { on: true });
    expect(first.status).toBe(200);
    expect(first.cache).toBe("no-store");
    expect(first.body.state).toBe("on");
    expect(first.body.until).toBeGreaterThanOrEqual(before + 24 * HOUR);
    expect(first.body.until).toBeLessThanOrEqual(Date.now() + 24 * HOUR);
    await call(DEV, "POST", { on: true });
    expect(await rows()).toHaveLength(1);
    expect(await events("emergency_key.turned_on")).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toEqual([...DEVELOPER_ALARM_TO]);
    expect(sent[0]!.subject).toContain("your Claude key");
    expect((await rows())[0]!.on_email_at).not.toBeNull();
  });

  it("turns off, and emails once with what was spent on her key", async () => {
    await call(DEV, "POST", { on: true });
    sent.length = 0;
    const off = await call(DEV, "POST", { on: false });
    expect(off.body.state).toBe("off");
    expect(off.body.last).toMatchObject({ endReason: "switched_off", spentCents: 137 });
    await sweepEmergencyKey(env);
    await call(DEV, "POST", { on: false });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.subject).toContain("$1.37");
  });
});

describe("it turns itself off", () => {
  it("closes the run at its own end time when the 24 hours pass, and emails once", async () => {
    await call(DEV, "POST", { on: true });
    sent.length = 0;
    const until = boss.until;
    boss.until = 0;
    expect((await sweepEmergencyKey(env, until + 60_000)).ended).toBe(1);
    expect((await sweepEmergencyKey(env, until + 120_000)).ended).toBe(0);
    expect((await rows())[0]).toMatchObject({ ended_at: until, end_reason: "expired", spent_cents: 137 });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.text).toContain("turned itself off");
  });

  it("closes a run that was turned off in Boss OS itself", async () => {
    await call(DEV, "POST", { on: true });
    boss.until = 0;
    expect((await sweepEmergencyKey(env)).ended).toBe(1);
    expect((await rows())[0]!.end_reason).toBe("switched_off");
  });

  it("asks Boss OS nothing on an ordinary day", async () => {
    expect((await sweepEmergencyKey(env)).ended).toBe(0);
    expect(boss.reads).toHaveLength(0);
  });
});

describe("nothing unread is called off or done", () => {
  it("says unknown when Boss OS cannot be reached, and keeps an open run open", async () => {
    await call(DEV, "POST", { on: true });
    boss.mode = "down";
    expect((await call(DEV, "GET")).body.state).toBe("unknown");
    expect((await sweepEmergencyKey(env)).ended).toBe(0);
    const off = await call(DEV, "POST", { on: false });
    expect(off.status).toBe(503);
    expect(off.body.detail).toContain("not known");
    expect((await rows())[0]!.ended_at).toBeNull();
  });

  it("says nothing changed when Boss OS refuses", async () => {
    boss.mode = "refused";
    const out = await call(DEV, "POST", { on: true });
    expect(out.status).toBe(503);
    expect(out.body.detail).toContain("nothing changed");
    expect(await rows()).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });

  it("reads back a lost answer before saying anything", async () => {
    boss.mode = "lost_answer";
    // Only the POST's answer is lost: the read-back reaches Boss OS.
    const out = await call(DEV, "POST", { on: true });
    expect(out.status).toBe(200);
    expect(out.body.state).toBe("on");
    expect(await rows()).toHaveLength(1);
  });

  it("never says nothing changed when Boss OS failed after it may have written", async () => {
    boss.mode = "crashed";
    const out = await call(DEV, "POST", { on: true });
    // The change did land in Boss OS, and the read-back finds it.
    expect(out.status).toBe(200);
    expect(out.body.state).toBe("on");
    expect(await rows()).toHaveLength(1);
  });

  it("does not believe an end further than 24 hours away, and turns it off", async () => {
    boss.mode = "too_long";
    const out = await call(DEV, "POST", { on: true });
    expect(out.status).toBe(503);
    expect(boss.posts).toEqual([{ on: true }, { on: false }]);
    expect(boss.until).toBe(0);
    expect((await rows())[0]!.ended_at).not.toBeNull();
    expect(sent.map((m) => m.subject).join()).toContain("no clear answer");
  });

  it("keeps spend that could not be read empty, never zero", async () => {
    await call(DEV, "POST", { on: true });
    sent.length = 0;
    boss.cents = null;
    await call(DEV, "POST", { on: false });
    expect((await rows())[0]!.spent_cents).toBeNull();
    expect(sent[0]!.subject).toContain("could not be read");
    expect(sent[0]!.subject).not.toContain("$0.00");
  });

  it("tries an on email again on the next tick when the send failed", async () => {
    mailDown = true;
    await call(DEV, "POST", { on: true });
    expect((await rows())[0]!.on_email_at).toBeNull();
    mailDown = false;
    await sweepEmergencyKey(env);
    await sweepEmergencyKey(env);
    expect(sent).toHaveLength(1);
    expect((await rows())[0]!.on_email_at).not.toBeNull();
  });

  it("sends one on email when two ticks retry it at the same moment", async () => {
    mailDown = true;
    await call(DEV, "POST", { on: true });
    mailDown = false;
    await Promise.all([sweepEmergencyKey(env), sweepEmergencyKey(env)]);
    expect(sent).toHaveLength(1);
  });

  it("tries an off email again on the next tick when the send failed", async () => {
    await call(DEV, "POST", { on: true });
    sent.length = 0;
    mailDown = true;
    await call(DEV, "POST", { on: false });
    expect((await rows())[0]!.off_email_at).toBeNull();
    mailDown = false;
    await sweepEmergencyKey(env);
    await sweepEmergencyKey(env);
    expect(sent).toHaveLength(1);
    expect((await rows())[0]!.off_email_at).not.toBeNull();
  });
});

/** The same env, with a database that will not run one kind of write. */
const breaking = (pattern: RegExp): Env => ({
  ...env,
  WP_OS_DB: new Proxy(env.WP_OS_DB, {
    get(target, key) {
      if (key === "prepare") {
        return (sql: string) => {
          if (pattern.test(sql)) throw new Error("the database would not write");
          return target.prepare(sql);
        };
      }
      const value = Reflect.get(target, key) as unknown;
      return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  }),
});
const later = (minutes: number) => Date.now() + minutes * 60_000;
const alarms = () => sent.filter((m) => m.subject.startsWith(STUCK_SUBJECT_PREFIX));

describe("authorize() stands in front of both presses", () => {
  const restrict = (action: string, roles: string) =>
    t.db.prepare("INSERT OR REPLACE INTO restricted_action (key, description, allowed_json) VALUES (?1, 'test', ?2)").bind(action, roles).run();

  it("sends nothing to Boss OS when authorize() says no to turning on", async () => {
    await restrict("emergency_key.turn_on", '{"roles":[],"employees":[]}');
    try {
      const out = await call(DEV, "POST", { on: true });
      expect(out.status).toBe(503);
      expect(out.body.detail).toContain("nothing was sent");
      expect(boss.posts).toHaveLength(0);
      expect(await rows()).toHaveLength(0);
    } finally {
      await restrict("emergency_key.turn_on", '{"roles":["DEVELOPER"],"employees":[]}');
    }
  });

  it("sends nothing to Boss OS when authorize() says no to turning off", async () => {
    await restrict("emergency_key.turn_off", '{"roles":[],"employees":[]}');
    try {
      expect((await call(DEV, "POST", { on: false })).status).toBe(503);
      expect(boss.posts).toHaveLength(0);
    } finally {
      await t.db.prepare("DELETE FROM restricted_action WHERE key = 'emergency_key.turn_off'").run();
    }
  });

  it("never lets an AI or the system turn it on", async () => {
    for (const type of ["AI", "SYSTEM"] as const) {
      const out = await setHerKey(env, true, { type, roles: [], aiEmployeeId: "aie_wren", firmScopes: [HOME_FIRM_SCOPE] });
      expect(out.ok).toBe(false);
    }
    expect(boss.posts).toHaveLength(0);
    expect(await rows()).toHaveLength(0);
  });
});

describe("the record is written before the switch is flipped", () => {
  it("has the pending row in place when Boss OS is asked", async () => {
    let seen: Record<string, any>[] = [];
    boss.onPost = async () => { seen = await rows(); };
    await call(DEV, "POST", { on: true });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ unsure: "on", ended_at: null });
    expect((await rows())[0]!.unsure).toBeNull();
  });

  it("does not flip the switch when the record will not write", async () => {
    const res = await handleRequest(new Request("https://os.test/api/developer/emergency-key", {
      method: "POST", headers: { "x-wpos-dev-user": DEV, "content-type": "application/json" }, body: JSON.stringify({ on: true }),
    }), breaking(/INSERT INTO emergency_key_log/));
    expect(res.status).toBe(503);
    expect(boss.posts).toHaveLength(0);
  });

  it("turns it off again when the answer cannot be written down", async () => {
    const out = await setHerKey(breaking(/SET unsure = NULL/), true, developer);
    expect(out).toMatchObject({ ok: false });
    expect(boss.posts).toEqual([{ on: true }, { on: false }]);
    expect(boss.until).toBe(0);
    expect((await rows())[0]!.ended_at).not.toBeNull();
    expect(sent.map((m) => m.subject).join()).toContain("no clear answer");
  });

  it("takes back nothing but its own record when Boss OS refuses", async () => {
    await call(DEV, "POST", { on: true });
    boss.mode = "refused";
    await call(DEV, "POST", { on: true });
    expect(await rows()).toHaveLength(1);
    expect((await rows())[0]!.ended_at).toBeNull();
  });
});

describe("an unclear turn-on: recorded, alarmed, turned off", () => {
  it("keeps the record, alarms the developer and retries OFF until Boss OS confirms it", async () => {
    boss.mode = "dies"; // Boss OS turns it on, then neither the reply nor any read gets through.
    const out = await call(DEV, "POST", { on: true });
    expect(out.status).toBe(503);
    expect(out.body.detail).toContain("not known");
    expect(boss.until).toBeGreaterThan(Date.now()); // Her key really is on.
    expect((await rows())[0]).toMatchObject({ unsure: "on", ended_at: null });
    expect(alarms()).toHaveLength(1);
    expect(alarms()[0]!.to).toEqual([...DEVELOPER_ALARM_TO]);
    expect(alarms()[0]!.text).toContain("may still be able to use your Claude key");

    await sweepEmergencyKey(env, later(2));
    expect(alarms()).toHaveLength(1);

    boss.mode = "ok";
    expect((await sweepEmergencyKey(env, later(3))).ended).toBe(1);
    expect(boss.until).toBe(0);
    expect((await rows())[0]!.ended_at).not.toBeNull();
    const off = sent.at(-1)!;
    expect(off.subject).toContain("no clear answer");
    expect(off.text).toContain("It may have been on from");
    await sweepEmergencyKey(env, later(4));
    expect(sent).toHaveLength(2);
  });

  it("never closes an unconfirmed run just because its time passed", async () => {
    boss.mode = "dies";
    await call(DEV, "POST", { on: true });
    expect((await sweepEmergencyKey(env, later(25 * 60))).ended).toBe(0);
    expect((await rows())[0]!.ended_at).toBeNull();
  });

  it("sends the alarm on a later tick when it would not send", async () => {
    boss.mode = "dies";
    mailDown = true;
    await call(DEV, "POST", { on: true });
    expect((await rows())[0]!.alarm_email_at).toBeNull();
    mailDown = false;
    await sweepEmergencyKey(env, later(2));
    await sweepEmergencyKey(env, later(3));
    expect(alarms()).toHaveLength(1);
  });

  it("keeps the unsettled record when a second press is refused", async () => {
    boss.mode = "dies";
    await call(DEV, "POST", { on: true });
    boss.mode = "refused";
    await call(DEV, "POST", { on: true });
    expect(await rows()).toHaveLength(1);
    expect((await rows())[0]).toMatchObject({ unsure: "on", ended_at: null });
  });

  it("leaves a turn-on that is still waiting for its answer alone", async () => {
    await t.db.prepare("INSERT INTO emergency_key_log (id, turned_on_at, until_ms, turned_on_by, unsure) VALUES ('herkey-waiting', ?1, ?2, 'fu_sequoia_taylor', 'on')")
      .bind(Date.now(), later(24 * 60)).run();
    await sweepEmergencyKey(env);
    expect(boss.posts).toHaveLength(0);
    await sweepEmergencyKey(env, later(2));
    expect(boss.posts).toEqual([{ on: false }]);
  });
});

describe("an unclear turn-off", () => {
  it("alarms once and keeps asking until Boss OS says off", async () => {
    await call(DEV, "POST", { on: true });
    sent.length = 0;
    boss.mode = "down";
    await call(DEV, "POST", { on: false });
    await sweepEmergencyKey(env, later(2));
    expect(alarms()).toHaveLength(1);
    expect((await rows())[0]).toMatchObject({ unsure: "off", ended_at: null });
    boss.mode = "ok";
    expect((await sweepEmergencyKey(env, later(3))).ended).toBe(1);
    expect(boss.until).toBe(0);
    expect(sent.at(-1)!.text).toContain("It was switched off.");
  });

  it("confirms the last run off before a new one, so the new one is recorded and emailed", async () => {
    await call(DEV, "POST", { on: true });
    boss.mode = "down";
    await call(DEV, "POST", { on: false });
    const refused = await call(DEV, "POST", { on: true });
    expect(refused.body.detail).toContain("no new switch-on was sent");

    boss.mode = "ok";
    boss.posts.length = 0;
    sent.length = 0;
    expect((await call(DEV, "POST", { on: true })).status).toBe(200);
    expect(boss.posts).toEqual([{ on: false }, { on: true }]);
    expect(await rows()).toHaveLength(2);
    expect(sent.map((m) => m.subject).filter((x) => x.includes("now allowed"))).toHaveLength(1);
  });

  it("records and retries an OFF that got no answer with no run on record", async () => {
    boss.mode = "down";
    const out = await call(DEV, "POST", { on: false });
    expect(out.body.detail).toContain("keeps trying");
    expect((await rows())[0]).toMatchObject({ unsure: "off", ended_at: null });
    expect(alarms()).toHaveLength(1);
  });
});
