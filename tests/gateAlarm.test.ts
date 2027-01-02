/** A send gate that cannot be read refuses AND says so: Wren gets a turn and the developer the stuck alarm. The email
 *  host is a stub; nothing leaves this file. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Env } from "../src/worker/env";
import { alarmGateUnreadable } from "../src/worker/services/gateAlarm";
import { readOutbound, UNREAD } from "../src/worker/services/outboundGate";
import { outsideEmailAllowed } from "../src/worker/services/outsideEmail";
import { outsideBody } from "../src/worker/services/outsideFooter";
import { hasAskedToStop } from "../src/worker/services/outsideStop";
import { DEVELOPER_ALARM_TO } from "../src/shared/work/stuckAlarm";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";

let db: TestDb;
let env: Env;
let mail: Array<{ to: string[]; subject: string; text: string }> = [];
let hostUp = true;

beforeEach(async () => {
  db = await createTestDb();
  env = makeTestEnv(db.db, { WP_OS_AI_EMAIL_PARTNERS: "enabled", WP_OS_EMAIL_SEND: "enabled",
    RESEND_API_KEY: "re_test_fixture", WP_OS_EMAIL_FROM: "os@westpeek.ventures" } as Partial<Env>);
  await env.WP_OS_DB.prepare("UPDATE ai_employee SET status='ACTIVE' WHERE id = 'aie_wren'").run();
  mail = [];
  hostUp = true;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.host !== "api.resend.com") throw new Error(`unexpected fetch ${url.host}`);
    if (!hostUp) return new Response("no", { status: 500 });
    mail.push(JSON.parse(String(init?.body)));
    return Response.json({ id: `m-${mail.length}` });
  });
});
afterEach(async () => { vi.unstubAllGlobals(); await disposeTestDb(db); });

/** The same database, except that any statement matching `match` fails the way a missing table does. */
function without(match: RegExp): Env {
  const real = env.WP_OS_DB;
  const broken = new Proxy(real, {
    get(target, prop) {
      // Fails when it runs, not when it is prepared: that is where D1 reports a missing table.
      if (prop === "prepare") return (sql: string) => {
        if (!match.test(sql)) return target.prepare(sql);
        const fail = async () => { throw new Error("D1_ERROR: no such table"); };
        const statement = { bind: () => statement, first: fail, all: fail, run: fail, raw: fail };
        return statement;
      };
      const value = Reflect.get(target, prop) as unknown;
      return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
  return { ...env, WP_OS_DB: broken };
}

const turns = async () => (await env.WP_OS_DB.prepare("SELECT title, priority FROM work_card WHERE title LIKE 'Stuck:%'").all<{ title: string; priority: string }>()).results ?? [];

async function alarmed(gate: string): Promise<void> {
  expect(mail).toHaveLength(1);
  expect([...mail[0]!.to].sort()).toEqual([...DEVELOPER_ALARM_TO].sort());
  expect(mail[0]!.subject).toContain("STUCK");
  expect(mail[0]!.text).toContain(gate);
  expect((await turns()).map((t) => t.title)).toEqual([expect.stringContaining(gate)]);
  expect((await turns()).map((t) => t.priority), "it never waits for a spent Claude").toEqual(["HIGH"]);
}

describe("a send gate that cannot be read", () => {
  it("the outside-email switch: refused, and both are told once, not on every try", async () => {
    const broken = without(/FROM outside_email_mode/);
    expect((await outsideEmailAllowed(broken, { job: "info_inbox" })).allowed).toBe(false);
    await alarmed("the outside-email switch");
    expect((await outsideEmailAllowed(broken, { job: "info_inbox" })).allowed).toBe(false);
    expect(mail).toHaveLength(1);
    expect(await turns()).toHaveLength(1);
  });

  it("the outside-email switch row that is missing alarms the same way", async () => {
    await env.WP_OS_DB.prepare("DELETE FROM outside_email_mode").run();
    expect((await outsideEmailAllowed(env, { job: "info_inbox" })).allowed).toBe(false);
    await alarmed("the outside-email switch");
  });

  it("the allow list that cannot be read alarms too", async () => {
    expect((await outsideEmailAllowed(without(/FROM outside_email_allow/), { job: "info_inbox" })).allowed).toBe(false);
    await alarmed("the outside-email switch");
  });

  it("the check on outgoing mail: still unread, and alarmed", async () => {
    const down = [{ name: "DOWN", read: async () => ({ ok: false as const, text: "" }) }];
    const got = await readOutbound(env, { chief: "aie_wren", to: ["brand@sponsor.example"], subject: "Tuesday", body: "Hello" }, "west-peek", down as never);
    expect(got).toEqual(UNREAD);
    await alarmed("the check every chief's outgoing email passes");
  });

  it("the stop list: the send fails, and it is alarmed", async () => {
    await expect(hasAskedToStop(without(/FROM outside_email_stop/), "brand@sponsor.example")).rejects.toThrow("no such table");
    await alarmed("the list of people who asked us to stop");
  });

  it("the unsubscribe link: no body is made, and it is alarmed", async () => {
    const body = await outsideBody(without(/INSERT INTO outside_email_unsubscribe|outside_email_unsubscribe/),
      { words: "Hello", to: ["brand@sponsor.example"], said: null, unapproved: null });
    expect(body).toBeNull();
    await alarmed("the unsubscribe link");
  });

  it("an alarm email that did not go is tried again on the next refusal, without a second turn for Wren", async () => {
    hostUp = false;
    await alarmGateUnreadable(env, "stop_list", new Error("boom"));
    expect(mail).toHaveLength(0);
    hostUp = true;
    await alarmGateUnreadable(env, "stop_list", new Error("boom"));
    expect(mail).toHaveLength(1);
    expect(await turns()).toHaveLength(1);
  });

  it("with Wren off the developer is still told", async () => {
    await env.WP_OS_DB.prepare("UPDATE ai_employee SET status='PAUSED' WHERE id = 'aie_wren'").run();
    await alarmGateUnreadable(env, "stop_list", new Error("boom"));
    expect(mail).toHaveLength(1);
    expect(await turns()).toHaveLength(0);
  });

  it("an alarm whose record cannot be written is still sent only once", async () => {
    const broken = without(/INSERT INTO event_record/);
    await alarmGateUnreadable(broken, "stop_list", new Error("boom"));
    await alarmGateUnreadable(broken, "stop_list", new Error("boom"));
    expect(mail).toHaveLength(1);
  });
});
