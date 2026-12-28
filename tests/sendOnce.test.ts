import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import { EffectError, executeExternalEffect } from "../src/worker/effects/executor";
import type { Env } from "../src/worker/env";
import { PARTNER_EMAILS } from "../src/shared/registry/partners";

/*
 * THE SEND DOOR TRIES A REQUEST ONCE (28 Dec 2026), and a partner-Gmail send whose answer was lost is never handed to a
 * second transport. The approval and the partner's mailbox are stand-ins; the door and the database are real.
 */
let partnerAnswer: "lost" | "refused" = "lost";
let partnerSends = 0;
let firmSends = 0;
let firmRefuses = false;
vi.mock("../src/worker/services/authorize", async (orig) => ({ ...(await orig<object>()), authorize: async () => ({ decision: "ALLOW" }) }));
vi.mock("../src/worker/services/sendAs", async (orig) => ({ ...(await orig<object>()), fromAddressFor: async () => "partner@westpeek.ventures" }));
vi.mock("../src/worker/services/googleConnect", async (orig) => ({
  ...(await orig<object>()),
  trySendAsPartner: async () => {
    partnerSends++;
    throw Object.assign(new Error(partnerAnswer), partnerAnswer === "lost" ? { unknownOutcome: true } : {});
  },
}));

let db: TestDb;
let env: Env;
let n = 0;
const human = { type: "HUMAN" as const, firmUserId: "fu_sequoia_taylor", roles: [], firmScopes: ["west-peek"] };

beforeAll(async () => {
  db = await createTestDb();
  vi.stubGlobal("fetch", async (url: string | URL | Request) => {
    if (String(url).includes("api.resend.com")) {
      if (firmRefuses) return new Response("bad request", { status: 400 });
      firmSends++;
      return Response.json({ id: `re_${firmSends}` });
    }
    throw new Error(`unexpected fetch ${String(url)}`);
  });
});
afterAll(async () => { vi.unstubAllGlobals(); await disposeTestDb(db); });
beforeEach(() => {
  env = makeTestEnv(db.db, { WP_OS_EMAIL_SEND: "enabled", RESEND_API_KEY: "re_test_fixture", WP_OS_EMAIL_FROM: "os@westpeek.ventures" } as Partial<Env>);
  partnerSends = 0;
  firmSends = 0;
  firmRefuses = false;
});

// To a partner's own address: the firm transport takes nothing to anyone outside the firm without her yes.
async function request(): Promise<string> {
  const id = `eer_once_${++n}`;
  await db.db.prepare(`INSERT INTO external_effect_request (id, effect_type, destination, payload_json, requested_by_type, requested_by_id)
    VALUES (?1, 'email.send', ?2, '{"subject":"Hello","text":"Hello"}', 'HUMAN', 'fu_sequoia_taylor')`).bind(id, PARTNER_EMAILS[0]).run();
  return id;
}
const send = (id: string) => executeExternalEffect(env, human, id, "apc_once").then(() => null, (e: unknown) => e as EffectError);

describe("one attempt per request", () => {
  it("a lost answer from the partner's Gmail is not handed to the firm transport, and is not tried again", async () => {
    partnerAnswer = "lost";
    const id = await request();
    expect(await send(id)).toMatchObject({ code: "effect_failed", unknownOutcome: true });
    expect(firmSends).toBe(0);
    const again = await send(id);
    expect(again).toMatchObject({ code: "effect_failed", unknownOutcome: true });
    expect(again!.message).toMatch(/^Send unconfirmed/);
    expect(partnerSends).toBe(1);
    expect(firmSends).toBe(0);
  });

  it("an email our own check refused used up nothing, and is refused the same way again", async () => {
    partnerAnswer = "refused";
    const id = await request();
    await db.db.prepare("UPDATE external_effect_request SET destination = 'someone@outsider.example' WHERE id = ?1").bind(id).run();
    const first = await send(id);
    expect(first!.message).toMatch(/outside the firm/);
    const again = await send(id);
    expect(again!.message).toBe(first!.message);
    expect(firmSends).toBe(0);
  });

  it("a mail service's refusal uses up the attempt: the same request is never sent again", async () => {
    partnerAnswer = "refused";
    firmRefuses = true;
    const id = await request();
    expect(await send(id)).toMatchObject({ code: "effect_failed", unknownOutcome: false });
    firmRefuses = false;
    expect(await send(id)).not.toBeNull();
    expect(firmSends).toBe(0);
  });

  it("a clear refusal by the partner's Gmail still goes by the firm transport", async () => {
    partnerAnswer = "refused";
    await send(await request());
    expect(partnerSends).toBe(1);
    expect(firmSends).toBe(1);
  });
});
