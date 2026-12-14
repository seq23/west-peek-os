import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import {
  addNamedProspect,
  listDraftsQueue,
  notifyPendingDraftForApproval,
  queueDraft,
  TLC_DRAFTS_QUEUE_URL,
} from "../src/worker/services/tlcOutreach";
import { LearningClubPage, LearningClubPanel, ResearchLibraryPage, IdeasCard, RoomsMap } from "../src/client/pages/LearningClubPanel";
import { EXTERNAL_EMAIL_APPROVAL_PREFIX } from "../src/shared/email/execEmail";

let t: TestDb;
let env: Env;
const sentEmails: Array<{ to: string; subject: string; text: string }> = [];

beforeAll(async () => {
  t = await createTestDb();
  env = {
    ...makeTestEnv(t.db, { WP_OS_AI_EMAIL_PARTNERS: "enabled", WP_OS_DOCUMENTS: t.docs } as Partial<Env>),
    RESEND_API_KEY: "re_test_key",
    WP_OS_EMAIL_SEND: "enabled",
    WP_OS_EMAIL_FROM: "os@westpeek.ventures",
  } as Env;

  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).includes("api.resend.com")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as { to?: string | string[]; subject?: string; text?: string };
        const to = Array.isArray(body.to) ? body.to.join(", ") : (body.to ?? "");
        sentEmails.push({ to, subject: body.subject ?? "", text: body.text ?? "" });
        return new Response(JSON.stringify({ id: "msg_test_1" }), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    }),
  );
});

beforeEach(async () => {
  sentEmails.length = 0;
  await t.db.prepare("DELETE FROM tlc_drip_message").run();
  await t.db.prepare("DELETE FROM tlc_deal").run();
  await t.db.prepare("DELETE FROM tlc_address_check").run();
  await t.db.prepare("DELETE FROM approval_decision").run();
  await t.db.prepare("DELETE FROM external_effect_request").run();
  await t.db.prepare("DELETE FROM approval_card").run();
  await t.db.prepare("DELETE FROM tlc_event").run();
  await t.db.prepare("INSERT OR REPLACE INTO tlc_setting (key, value, set_by, set_at) VALUES ('brand_send', 'on', 'test', '2026-12-14T00:00:00Z')").run();
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await disposeTestDb(t);
});

describe("TLC PR 2: Drafts Queue NeverBounce gate, governed approval email, and preserved exports", () => {
  it("preserves LearningClubPage, LearningClubPanel, ResearchLibraryPage, IdeasCard, and RoomsMap exports", () => {
    expect(typeof LearningClubPage).toBe("function");
    expect(LearningClubPanel).toBe(LearningClubPage);
    expect(typeof ResearchLibraryPage).toBe("function");
    expect(typeof IdeasCard).toBe("function");
    expect(typeof RoomsMap).toBe("function");
  });

  it("disables Approve & Send External Email in Drafts Queue when NeverBounce marks recipient invalid", async () => {
    await t.db
      .prepare(
        `INSERT INTO tlc_event (id, month, event_date, topic, status, stage, pilot, firm_scope)
         VALUES ('tlc_2027-04', '2027-04', '2027-04-15', 'AI Agents', 'TOPIC_READY', 'SPONSOR_SEARCH', 0, 'west-peek')`,
      )
      .run();

    const { id: dealId } = await addNamedProspect(t.db, {
      eventId: "tlc_2027-04",
      brand: "Acme AI",
      contactName: "Maya Lin",
      contactEmail: "maya@acme.example",
      contactSourceUrl: "https://acme.example/team",
    });

    await queueDraft(env, {
      eventId: "tlc_2027-04",
      dealId,
      kind: "sponsor_pitch",
      subject: "The Learning Club — April 2027",
      body: "Hi Maya, we are hosting our April 2027 NYC room (dates flexible) and would love Acme AI as a sponsor.",
    });

    await t.db
      .prepare("INSERT INTO tlc_address_check (email, result, source, checked_at) VALUES ('maya@acme.example', 'invalid', 'neverbounce', '2026-12-14T00:00:00Z')")
      .run();

    const drafts = await listDraftsQueue(env, "west-peek");
    expect(drafts).toHaveLength(1);
    expect(drafts[0]!.neverbounce_result).toBe("invalid");
    expect(drafts[0]!.gate.can_approve).toBe(false);
    expect(drafts[0]!.gate.reasons.some((r) => /NeverBounce/i.test(r))).toBe(true);
  });

  it("notifyPendingDraftForApproval links to #/learning-club and enforces [ACTION: WILL SEND EXTERNAL EMAIL] + verbatim fields", async () => {
    await t.db
      .prepare(
        `INSERT INTO tlc_event (id, month, event_date, topic, status, stage, pilot, firm_scope)
         VALUES ('tlc_2027-05', '2027-05', '2027-05-15', 'Consumer AI', 'TOPIC_READY', 'SPONSOR_SEARCH', 0, 'west-peek')`,
      )
      .run();

    const { id: dealId } = await addNamedProspect(t.db, {
      eventId: "tlc_2027-05",
      brand: "Lumen Labs",
      contactName: "Sam Patel",
      contactEmail: "sam@lumen.example",
      contactSourceUrl: "https://lumen.example/about",
    });

    await queueDraft(env, {
      eventId: "tlc_2027-05",
      dealId,
      kind: "sponsor_pitch",
      subject: "The Learning Club — May 2027",
      body: "Hi Sam, we are curating our May 2027 room in NYC (dates flexible).",
    });

    const [draft] = await listDraftsQueue(env, "west-peek");
    expect(draft).toBeDefined();

    const outcome = await notifyPendingDraftForApproval(env, draft!);
    expect(outcome.sent).toBe(true);
    expect(sentEmails).toHaveLength(1);
    expect(sentEmails[0]!.subject.startsWith(EXTERNAL_EMAIL_APPROVAL_PREFIX)).toBe(true);
    expect(sentEmails[0]!.text).toContain(TLC_DRAFTS_QUEUE_URL);
    expect(sentEmails[0]!.text).toContain(draft!.from);
    expect(sentEmails[0]!.text).toContain(draft!.to);
    expect(sentEmails[0]!.text).toContain(draft!.subject);
    expect(sentEmails[0]!.text).toContain(draft!.body);
  });
});
