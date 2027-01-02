import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import type { Env } from "../src/worker/env";
import {
  assertStageAllowsOutbound,
  cancelEvent,
  findCalendarDateViolation,
  lockEvent,
  TlcStateError,
  unlockEvent,
} from "../src/worker/services/tlcState";
import {
  addNamedProspect,
  assertNamedContactAllowed,
  isRoleInbox,
  killDraft,
  listDraftsQueue,
  MAX_ACTIVE_PROSPECTS,
  queueDraft,
  ROLE_INBOX_LOCAL_PARTS,
  TlcOutreachError,
} from "../src/worker/services/tlcOutreach";
import { verifyAuthorizationReceipt } from "../src/worker/services/authorize";
import { DRIP_STEP_2_POLICY } from "../src/shared/tlc/dripPolicy";
import { BRAND_MAILING_ADDRESS } from "../src/shared/tlc/brandFooter";
import { PILOT_WORDS } from "../src/shared/tlc/pilot";
import { handleRequest } from "../src/worker/index";

let t: TestDb;
let env: Env;

const SEQUOIA_EMAIL = "sequoia@westpeek.ventures";

beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db, { WP_OS_DOCUMENTS: t.docs });
  await env.WP_OS_DB.prepare(
    "INSERT OR IGNORE INTO firm_user (id, email, full_name, status) VALUES ('fu_sequoia_taylor', ?1, 'Sequoia Taylor', 'ACTIVE')",
  )
    .bind(SEQUOIA_EMAIL)
    .run();
});

afterAll(async () => {
  await disposeTestDb(t);
});

async function seedEvent(input: {
  id: string;
  month: string;
  stage?: string | null;
  status?: string;
  pilot?: 0 | 1;
  topic?: string | null;
}): Promise<void> {
  await env.WP_OS_DB.prepare(
    `INSERT OR REPLACE INTO tlc_event
       (id, month, event_date, slot, topic, status, stage, pilot, confirmed_date, venue_name, venue_address, rsvp_url, locked_at, firm_scope)
     VALUES (?1, ?2, ?3, 'EVENING', ?4, ?5, ?6, ?7, NULL, NULL, NULL, NULL, NULL, 'west-peek')`,
  )
    .bind(
      input.id,
      input.month,
      `${input.month}-15`,
      input.topic ?? "AI Agents in Practice",
      input.status ?? "TOPIC_READY",
      input.stage ?? "IDEA",
      input.pilot ?? 0,
    )
    .run();
}

describe("TLC 5-stage state machine", () => {
  it("blocks all outbound in IDEA, DONE, and CANCELLED", () => {
    for (const stage of ["IDEA", "DONE", "CANCELLED"] as const) {
      const ev = {
        id: `tlc_${stage}`,
        stage,
        status: stage === "DONE" || stage === "CANCELLED" ? stage : "PLANNING",
        pilot: 0,
        venue_name: null,
        venue_address: null,
        confirmed_date: null,
        rsvp_url: null,
        locked_at: null,
      };
      expect(() => assertStageAllowsOutbound(ev, "sponsor_pitch", "March 2027, dates flexible")).toThrow(TlcStateError);
      expect(() => assertStageAllowsOutbound(ev, "guest_invite", "You are invited")).toThrow(TlcStateError);
    }
  });

  it("in SPONSOR_SEARCH: allows month-only sponsor pitch, blocks guest invites, and blocks calendar days/weekdays", () => {
    const ev = {
      id: "tlc_2027-04",
      stage: "SPONSOR_SEARCH",
      status: "TOPIC_READY",
      pilot: 0,
      venue_name: null,
      venue_address: null,
      confirmed_date: null,
      rsvp_url: null,
      locked_at: null,
    };

    // Month + year only passes
    expect(() =>
      assertStageAllowsOutbound(ev, "sponsor_pitch", "We are hosting The Learning Club in March 2027, dates flexible."),
    ).not.toThrow();

    // Guest invite is blocked
    expect(() => assertStageAllowsOutbound(ev, "guest_invite", "Join us in March 2027")).toThrow(TlcStateError);

    // Calendar day / weekday strings are blocked
    for (const badText of [
      "Join us on Feb 11 in NYC",
      "We are hosting on February 11 in SoHo",
      "Save the date for Thursday evening",
      "Happening 2/11 in Manhattan",
      "See you on the 11th!",
      "Confirmed for 2027-02-11",
    ]) {
      expect(findCalendarDateViolation(badText), `expected violation for: ${badText}`).not.toBeNull();
      expect(() => assertStageAllowsOutbound(ev, "sponsor_pitch", badText)).toThrow(TlcStateError);
    }

    // A range, a share or a count is not a date (TLC fix 5)
    for (const fine of ["About 10-15 people in the room", "A 3-4 hour evening", "Half the room, 1/2 day of building", "Our 3rd club this year", "The 1st time we run this"]) {
      expect(findCalendarDateViolation(fine), `no violation expected for: ${fine}`).toBeNull();
    }
    expect(findCalendarDateViolation("Confirmed for 2-11-2027")).not.toBeNull();
  });

  it("in LOCKED / INVITING: allows guest_invite only when all 5 lock fields are present", () => {
    const full = {
      id: "tlc_2027-05",
      stage: "LOCKED",
      status: "GO",
      pilot: 1,
      venue_name: "Mercer Loft",
      venue_address: "123 Mercer St, New York, NY 10012",
      confirmed_date: "2027-05-13T18:00:00-04:00",
      rsvp_url: "https://lu.ma/tlc-may-2027",
      locked_at: "2027-04-01T12:00:00.000Z",
    };
    expect(() => assertStageAllowsOutbound(full, "guest_invite", "Join us May 13 at Mercer Loft")).not.toThrow();
    expect(() =>
      assertStageAllowsOutbound({ ...full, stage: "INVITING" }, "guest_invite", "Join us May 13 at Mercer Loft"),
    ).not.toThrow();

    // Missing any single lock field throws
    for (const key of ["venue_name", "venue_address", "confirmed_date", "rsvp_url", "locked_at"] as const) {
      expect(() => assertStageAllowsOutbound({ ...full, [key]: null }, "guest_invite", "Invite")).toThrow(TlcStateError);
    }
  });

  it("locks both pilot (IDEA -> LOCKED) and sponsored (SPONSOR_SEARCH -> LOCKED) events and validates inputs", async () => {
    await seedEvent({ id: "tlc_2027-06", month: "2027-06", stage: "IDEA", pilot: 1 });
    await seedEvent({ id: "tlc_2027-07", month: "2027-07", stage: "SPONSOR_SEARCH", pilot: 0 });

    // Validation rejects missing/bad fields
    await expect(
      lockEvent(env.WP_OS_DB, "tlc_2027-06", {
        venue_name: "",
        venue_address: "100 Crosby St, NYC",
        confirmed_date: "2027-06-10T18:00:00-04:00",
        rsvp_url: "https://lu.ma/tlc-june",
      }),
    ).rejects.toThrow(TlcStateError);

    await expect(
      lockEvent(env.WP_OS_DB, "tlc_2027-06", {
        venue_name: "Crosby Room",
        venue_address: "100 Crosby St, NYC",
        confirmed_date: "2027-06-10", // missing time
        rsvp_url: "https://lu.ma/tlc-june",
      }),
    ).rejects.toThrow(TlcStateError);

    await expect(
      lockEvent(env.WP_OS_DB, "tlc_2027-06", {
        venue_name: "Crosby Room",
        venue_address: "100 Crosby St, NYC",
        confirmed_date: "2027-06-10T18:00:00-04:00",
        rsvp_url: "http://lu.ma/tlc-june", // not https
      }),
    ).rejects.toThrow(TlcStateError);

    // Pilot IDEA -> LOCKED
    const lockedPilot = await lockEvent(env.WP_OS_DB, "tlc_2027-06", {
      venue_name: "Crosby Room",
      venue_address: "100 Crosby St, New York, NY",
      confirmed_date: "2027-06-10T18:00:00-04:00",
      rsvp_url: "https://lu.ma/tlc-june",
    });
    expect(lockedPilot.stage).toBe("LOCKED");
    expect(lockedPilot.status).toBe("GO");
    expect(lockedPilot.locked_at).toBeTruthy();
    expect(lockedPilot.event_date, "the confirmed day becomes the club's date").toBe("2027-06-10");

    // Sponsored SPONSOR_SEARCH -> LOCKED
    const lockedSponsored = await lockEvent(env.WP_OS_DB, "tlc_2027-07", {
      venue_name: "SoHo Studio",
      venue_address: "200 Greene St, New York, NY",
      confirmed_date: "2027-07-15T18:00:00-04:00",
      rsvp_url: "https://lu.ma/tlc-july",
    });
    expect(lockedSponsored.stage).toBe("LOCKED");
    expect(lockedSponsored.locked_at).toBeTruthy();
  });

  it("unlockEvent reverts stage, clears locked_at, and atomically voids pending invites", async () => {
    await seedEvent({ id: "tlc_2027-08", month: "2027-08", stage: "IDEA", pilot: 1 });
    await lockEvent(env.WP_OS_DB, "tlc_2027-08", {
      venue_name: "Greene Loft",
      venue_address: "50 Greene St, NYC",
      confirmed_date: "2027-08-12T18:00:00-04:00",
      rsvp_url: "https://lu.ma/tlc-aug",
    });

    const { id: dealId } = await addNamedProspect(env.WP_OS_DB, {
      eventId: "tlc_2027-08",
      brand: "Acme AI",
      contactName: "Maya Lin",
      contactEmail: "maya@acme-ai.example",
      contactSourceUrl: "https://acme-ai.example/team",
    });

    const queued = await queueDraft(env, {
      eventId: "tlc_2027-08",
      dealId,
      kind: "guest_invite",
      subject: "You are invited to The Learning Club",
      body: "Hi Maya, join us on August 12 at Greene Loft. RSVP: https://lu.ma/tlc-aug",
    });
    expect(queued.body).toContain(BRAND_MAILING_ADDRESS);
    expect(queued.body).toContain(PILOT_WORDS);

    const unlocked = await unlockEvent(env.WP_OS_DB, "tlc_2027-08", "Venue double-booked");
    // Since 16 Dec 2026 a pilot is pitched like any club, so an unlocked pilot goes back to finding sponsors.
    expect(unlocked.event.stage).toBe("SPONSOR_SEARCH");
    expect(unlocked.event.locked_at).toBeNull();
    expect(unlocked.voidedCards).toBe(1);
    expect(unlocked.voidedMessages).toBe(1);

    const card = await env.WP_OS_DB.prepare("SELECT state, decision_note FROM approval_card WHERE id = ?1")
      .bind(queued.approvalCardId)
      .first<{ state: string; decision_note: string }>();
    expect(card?.state).toBe("rejected");
    expect(card?.decision_note).toContain("EVENT_UNLOCKED");

    const msg = await env.WP_OS_DB.prepare("SELECT state, held_reason FROM tlc_drip_message WHERE id = ?1")
      .bind(queued.draftId)
      .first<{ state: string; held_reason: string }>();
    expect(msg?.state).toBe("HELD");
    expect(msg?.held_reason).toContain("EVENT_UNLOCKED");
  });

  it("cancelEvent atomically cancels event and voids all pending drafts and cards", async () => {
    await seedEvent({ id: "tlc_2027-09", month: "2027-09", stage: "SPONSOR_SEARCH", pilot: 0 });
    const { id: dealId } = await addNamedProspect(env.WP_OS_DB, {
      eventId: "tlc_2027-09",
      brand: "Beta Labs",
      contactName: "Alex Rivera",
      contactEmail: "alex@betalabs.example",
      contactSourceUrl: "https://betalabs.example/about",
    });
    const queued = await queueDraft(env, {
      eventId: "tlc_2027-09",
      dealId,
      kind: "sponsor_pitch",
      subject: "The Learning Club — September 2027",
      body: "Hi Alex, we are planning a September 2027 Learning Club in New York (dates flexible).",
    });

    const cancelled = await cancelEvent(env.WP_OS_DB, "tlc_2027-09", "Topic postponed");
    expect(cancelled.event.stage).toBe("CANCELLED");
    expect(cancelled.event.status).toBe("CANCELLED");
    expect(cancelled.voidedCards).toBe(1);
    expect(cancelled.voidedMessages).toBe(1);

    const card = await env.WP_OS_DB.prepare("SELECT state FROM approval_card WHERE id = ?1")
      .bind(queued.approvalCardId)
      .first<{ state: string }>();
    expect(card?.state).toBe("rejected");

    const req = await env.WP_OS_DB.prepare("SELECT state FROM external_effect_request WHERE id = ?1")
      .bind(queued.effectRequestId)
      .first<{ state: string }>();
    expect(req?.state).toBe("DENIED");
  });
});

describe("Named-person, role-inbox, max-10 prospect cap, opt-out, and DRIP_STEP_2_POLICY disabled", () => {
  it("blocks all 10 hard role-inbox local parts unless source is owner-supplied/owner-contacted/brand-reply:", () => {
    for (const local of ROLE_INBOX_LOCAL_PARTS) {
      const email = `${local}@brand.example`;
      expect(isRoleInbox(email)).toBe(true);
      expect(() =>
        assertNamedContactAllowed({
          contact_name: "Jordan Smith",
          contact_email: email,
          contact_source_url: "https://brand.example/contact",
        }),
      ).toThrow(TlcOutreachError);

      // Exempt sources pass
      for (const src of ["owner-supplied", "owner-contacted", "brand-reply:msg_123"]) {
        expect(() =>
          assertNamedContactAllowed({
            contact_name: null,
            contact_email: email,
            contact_source_url: src,
          }),
        ).not.toThrow();
      }
    }

    // Named person with direct email passes
    expect(() =>
      assertNamedContactAllowed({
        contact_name: "Jordan Smith",
        contact_email: "jordan@brand.example",
        contact_source_url: "https://brand.example/team",
      }),
    ).not.toThrow();
  });

  it("enforces MAX_ACTIVE_PROSPECTS = 10 per event", async () => {
    expect(MAX_ACTIVE_PROSPECTS).toBe(10);
    await seedEvent({ id: "tlc_2027-10", month: "2027-10", stage: "SPONSOR_SEARCH", pilot: 0 });

    for (let i = 1; i <= 10; i++) {
      await addNamedProspect(env.WP_OS_DB, {
        eventId: "tlc_2027-10",
        brand: `Sponsor ${i}`,
        contactName: `Person ${i} Name`,
        contactEmail: `person${i}@sponsor${i}.example`,
        contactSourceUrl: `https://sponsor${i}.example/team`,
      });
    }

    await expect(
      addNamedProspect(env.WP_OS_DB, {
        eventId: "tlc_2027-10",
        brand: "Sponsor 11",
        contactName: "Person 11 Name",
        contactEmail: "person11@sponsor11.example",
        contactSourceUrl: "https://sponsor11.example/team",
      }),
    ).rejects.toMatchObject({ code: "PROSPECT_CAP_REACHED" });
  });

  it("blocks queueing any draft for a globally opted-out email or brand across events", async () => {
    await seedEvent({ id: "tlc_2027-11", month: "2027-11", stage: "SPONSOR_SEARCH", pilot: 0 });
    await seedEvent({ id: "tlc_2027-12", month: "2027-12", stage: "SPONSOR_SEARCH", pilot: 0 });

    await env.WP_OS_DB.prepare(
      `INSERT INTO tlc_deal (id, event_id, brand, contact_name, contact_email, contact_source_url, stage, stop_reason, firm_scope)
       VALUES ('tld_optout_prev', 'tlc_2027-11', 'OptOut Corp', 'Sam Lee', 'sam@optout.example', 'https://optout.example/team', 'STOPPED', 'UNSUBSCRIBED', 'west-peek')`,
    ).run();

    await expect(
      addNamedProspect(env.WP_OS_DB, {
        eventId: "tlc_2027-12",
        brand: "OptOut Corp",
        contactName: "Other Person",
        contactEmail: "other@optout.example",
        contactSourceUrl: "https://optout.example/team",
      }),
    ).rejects.toMatchObject({ code: "GLOBAL_OPT_OUT" });
  });

  it("refuses DRIP_STEP_2_POLICY receipts in authorize.ts so follow-ups require human approval", async () => {
    await seedEvent({ id: "tlc_2028-01", month: "2028-01", stage: "SPONSOR_SEARCH", pilot: 0 });
    const { id: dealId } = await addNamedProspect(env.WP_OS_DB, {
      eventId: "tlc_2028-01",
      brand: "PolicyCheck Co",
      contactName: "Taylor Morgan",
      contactEmail: "taylor@policycheck.example",
      contactSourceUrl: "https://policycheck.example/team",
    });
    const queued = await queueDraft(env, {
      eventId: "tlc_2028-01",
      dealId,
      kind: "sponsor_pitch",
      step: 1,
      subject: "Following up — January 2028",
      body: "Hi Taylor, following up on our January 2028 NYC evening (dates flexible).",
    });

    // Simulate a legacy policy auto-approval on the card
    await env.WP_OS_DB.prepare("UPDATE approval_card SET state = 'approved', decided_by = ?2 WHERE id = ?1")
      .bind(queued.approvalCardId, DRIP_STEP_2_POLICY)
      .run();

    const receipt = await verifyAuthorizationReceipt(env, queued.approvalCardId, "effect.email.send", {
      objectType: "external_effect_request",
      objectId: queued.effectRequestId,
    });
    expect(receipt.ok).toBe(false);
    expect(receipt.reason).toBe("receipt_policy_not_applicable");
  });

  it("listDraftsQueue and killDraft work end-to-end, and v2 HTTP routes respond cleanly", async () => {
    await seedEvent({ id: "tlc_2028-02", month: "2028-02", stage: "SPONSOR_SEARCH", pilot: 0 });
    const { id: dealId } = await addNamedProspect(env.WP_OS_DB, {
      eventId: "tlc_2028-02",
      brand: "QueueCo",
      contactName: "Dana Park",
      contactEmail: "dana@queueco.example",
      contactSourceUrl: "https://queueco.example/team",
    });
    const queued = await queueDraft(env, {
      eventId: "tlc_2028-02",
      dealId,
      kind: "sponsor_pitch",
      subject: "The Learning Club — February 2028",
      body: "Hi Dana, exploring sponsors for February 2028 in New York (dates flexible).",
    });

    const queue = await listDraftsQueue(env);
    const item = queue.find((d) => d.id === queued.draftId);
    expect(item).toBeDefined();
    expect(item!.body).toContain(BRAND_MAILING_ADDRESS);
    // Global sending switch defaults to OFF
    expect(item!.gate.can_approve).toBe(false);
    expect(item!.gate.reasons.join(" ")).toContain("Global Sending switch is OFF");

    // Kill via HTTP route
    const headers = {
      "x-wpos-dev-user": SEQUOIA_EMAIL,
      "content-type": "application/json",
      "sec-fetch-site": "same-origin",
    };
    const overviewRes = await handleRequest(new Request("https://test.local/api/tlc/v2/overview", { headers }), env);
    expect(overviewRes.status).toBe(200);
    const overview = (await overviewRes.json()) as {
      global_sending_on: boolean;
      events: Array<{ id: string; stage: string; readiness: Record<string, boolean> }>;
      drafts: Array<{ id: string }>;
    };
    expect(overview.global_sending_on).toBe(false);
    expect(overview.events.some((e) => e.id === "tlc_2028-02")).toBe(true);
    expect(overview.drafts.some((d) => d.id === queued.draftId)).toBe(true);

    const killRes = await handleRequest(
      new Request(`https://test.local/api/tlc/v2/drafts/${queued.draftId}/kill`, {
        method: "POST",
        headers,
        body: JSON.stringify({ reason: "Not a fit" }),
      }),
      env,
    );
    expect(killRes.status).toBe(200);

    const afterKill = await env.WP_OS_DB.prepare("SELECT state, decision_note FROM approval_card WHERE id = ?1")
      .bind(queued.approvalCardId)
      .first<{ state: string; decision_note: string }>();
    expect(afterKill?.state).toBe("rejected");
    expect(afterKill?.decision_note).toContain("KILLED: Not a fit");

    // Lock, unlock, and cancel via v2 HTTP routes
    const saved = (): Promise<{ updated_at: string; venue_name: string | null } | null> =>
      env.WP_OS_DB.prepare("SELECT updated_at, venue_name FROM tlc_event WHERE id = 'tlc_2028-02'").first();
    const lock = (seen: Record<string, string>): Promise<Response> =>
      handleRequest(
        new Request("https://test.local/api/tlc/v2/events/tlc_2028-02/lock", {
          method: "POST",
          headers,
          body: JSON.stringify({
            venue_name: "Spring Loft",
            venue_address: "42 Spring St, New York, NY",
            confirmed_date: "2028-02-17T18:00:00-05:00",
            rsvp_url: "https://lu.ma/tlc-feb-2028",
            ...seen,
          }),
        }),
        env,
      );
    // A screen showing an older version, or sending none, writes nothing.
    const before = await saved();
    for (const seen of [{ seen_updated_at: "2020-01-01T00:00:00.000Z" }, {}] as Array<Record<string, string>>) {
      const refused = await lock(seen);
      expect(refused.status).toBe(409);
      expect((await refused.json()) as { error: string; detail: string }).toMatchObject({ error: "EVENT_CHANGED", detail: expect.stringContaining("Nothing was saved") });
      expect(await saved()).toEqual(before);
    }
    const lockRes = await lock({ seen_updated_at: before!.updated_at });
    expect(lockRes.status).toBe(200);
    expect((await saved())?.venue_name).toBe("Spring Loft");

    const unlockRes = await handleRequest(
      new Request("https://test.local/api/tlc/v2/events/tlc_2028-02/unlock", {
        method: "POST",
        headers,
        body: JSON.stringify({ reason: "Moving date" }),
      }),
      env,
    );
    expect(unlockRes.status).toBe(200);

    const cancelRes = await handleRequest(
      new Request("https://test.local/api/tlc/v2/events/tlc_2028-02/cancel", {
        method: "POST",
        headers,
        body: JSON.stringify({ reason: "Cancelled in test" }),
      }),
      env,
    );
    expect(cancelRes.status).toBe(200);
  });
});
