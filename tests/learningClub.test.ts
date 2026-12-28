import { DRIP_DEPS } from "./helpers/tlcSamplesPdf";
import { contactsAreChecked } from "./helpers/namedContacts";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { createTestDb, disposeTestDb, makeTestEnv, type TestDb } from "./helpers/db";
import { addressesPassed } from "./helpers/addressCheck";
import type { Env } from "../src/worker/env";
import {
  TLC_DRIP_DAYS,
  dripWindowClosed,
  TLC_SEATS,
  bookingPackProblems,
  bookingPackTotals,
  brandSendGate,
  classifyBrandMail,
  replyLooksLikeNo,
  decisionEmail,
  dripEmail,
  carriesInternalNote,
  eventEconomics,
  goAheadCheck,
  needsSwap,
  nextDripAt,
  parseDecisionReply,
  rollingTopicMonths,
  runOfShowMinutes,
  sponsorshipAgreement,
  stageMoveProblem,
  ticketVerdict,
  vetoedMonths,
  warmupDailyCap,
  type BookingPack,
} from "../src/shared/tlc/learningClub";
import { spendBudgetUsd } from "../src/shared/tlc/sponsorPlan";
import {
  openBrandBatchCard,
  sellableEvents,
  openDecisionCard,
  openTopicsCard,
  recordBrandMail,
  runDrip,
  runDripPass,
  recordBrandReplyText,
  runTlcCard,
  runTlcDaily,
  contentHashes,
  type TlcDealRow,
} from "../src/worker/services/learningClub";
import { sweepOnce } from "../src/worker/services/workSweep";
import { brandPitchProblems, clubWhen, renderBrandPitch, renderInternalOnePager, type TlcClubView, type TlcInternalView } from "../src/shared/tlc/pitch";

// The 5 January floor on brand email has its own tests (tests/tlcSendFloor.test.ts); it is stood in the past here.
vi.mock("../src/shared/tlc/sendFloor", () => ({ BRAND_SEND_FLOOR: "2020-01-01T00:00:00.000Z" }));

/**
 * THE LEARNING CLUB (owner-approved 22 Oct 2026), proven offline. What has to be true: the owner's
 * numbers decide go or escalate; Parker's picks proceed after 3 days unless a partner says no;
 * nothing reaches a brand while the switch is off; a reply stops the sequence; the partners' reply
 * decides a deal; nobody here books or pays for anything.
 */

const econ = (signedSponsors: number, costs: number, budgetUsd: number | null = 500) =>
  eventEconomics({ sponsorCashUsd: signedSponsors * 1_000, signedSponsors, committedCostsUsd: costs, budgetUsd });

const VIEW = (topic: string, month: string, over: Partial<TlcClubView> = {}): TlcClubView => ({
  topic, angle: `${topic}, taught properly. A second line.`, month, eventDate: `${month}-11`, slot: "EVENING", whyNow: "Brands in this category are paying for rooms like this now.",
  sources: [{ title: "A real source", url: "https://news.example/a" }], categories: [{ category: "Tea brands (lead)", why: "fits", example_brands: ["Leaf Co"] }],
  handsOn: null, takeHome: null, recap: null, ...over,
});

const IVIEW = (topic: string, month: string, over: Partial<TlcInternalView> = {}): TlcInternalView => ({
  ...VIEW(topic, month), origin: "TREND", status: "TOPIC_PROPOSED", vetoUntil: "2026-10-25T23:28:12.271Z", committedUsd: 0, committedPartners: 0, pitchUrl: null, ...over,
});

describe("the rules, pure", () => {
  it("holds three months ahead, never before January 2027", () => {
    expect(rollingTopicMonths(new Date("2026-10-22T12:00:00Z"))).toEqual(["2027-01", "2027-02", "2027-03"]);
    expect(rollingTopicMonths(new Date("2026-11-01T14:00:00Z"))).toEqual(["2027-01", "2027-02", "2027-03"]);
    expect(rollingTopicMonths(new Date("2026-12-01T14:00:00Z"))).toEqual(["2027-02", "2027-03", "2027-04"]);
  });

  it("runs 3–4 hours in the owner's shape", () => {
    const m = runOfShowMinutes();
    expect(m.min).toBeGreaterThanOrEqual(180);
    expect(m.max).toBeLessThanOrEqual(240);
  });

  it("spends only the signed money less what is kept back, and with no plan row approves no cost", () => {
    expect(spendBudgetUsd(1_000, { priceUsd: 1_000, keepUsd: 500 })).toBe(500);
    expect(spendBudgetUsd(300, { priceUsd: 1_000, keepUsd: 500 })).toBe(0);
    expect(spendBudgetUsd(1_000, { priceUsd: 1_000, keepUsd: null })).toBeNull();
    expect(econ(1, 500).overCostCap).toBe(false);
    expect(econ(1, 501).overCostCap).toBe(true);
    expect(econ(1, 1, null).overCostCap).toBe(true);
    expect(econ(1, 0, null).overCostCap).toBe(false);
  });

  it("one signed sponsor is a go at 21 and 14 days; none, or costs over the budget, asks her; guests are never counted", () => {
    expect(goAheadCheck({ daysOut: 20, economics: econ(0, 0) }).verdict).toBe("NOT_YET");
    expect(goAheadCheck({ daysOut: 21, economics: econ(1, 400) }).verdict).toBe("GO");
    expect(goAheadCheck({ daysOut: 14, economics: econ(1, 0) }).verdict).toBe("GO");
    const none = goAheadCheck({ daysOut: 14, economics: econ(0, 0) });
    expect(none.verdict).toBe("ESCALATE");
    expect(none.reasons).toEqual(["No sponsor has signed."]);
    expect(none.options).toHaveLength(3);
    expect(goAheadCheck({ daysOut: 21, economics: econ(1, 501) }).reasons).toEqual(["Committed costs are over the $500 budget."]);
    expect(goAheadCheck({ daysOut: 21, economics: econ(1, 1, null) }).reasons.join(" ")).toMatch(/none of them is approved/);
    expect(ticketVerdict(74, { min: 60, max: 75 }).verdict).toBe("OPEN");
    expect(ticketVerdict(75, { min: 60, max: 75 }).verdict).toBe("FULL");
  });

  it("sends the first pitch and up to THREE follow-ups at day 3, 7 and 14 from the first send, then never again (owner, 6 Nov 2026), and stops on any stop", () => {
    const first = "2027-01-04T14:00:00.000Z";
    const now = new Date(first);
    expect(TLC_DRIP_DAYS).toEqual([0, 3, 7, 14]);
    expect(nextDripAt(1, first, now, null)).toBe("2027-01-07T14:00:00.000Z");
    expect(nextDripAt(2, first, now, null)).toBe("2027-01-11T14:00:00.000Z");
    expect(nextDripAt(3, first, now, null)).toBe("2027-01-18T14:00:00.000Z");
    expect(nextDripAt(4, first, now, null), "after the third follow-up, never again").toBeNull();
    expect(nextDripAt(5, first, now, null)).toBeNull();
    for (const stop of ["REPLIED", "BOUNCED", "UNSUBSCRIBED", "DECLINED", "COMPLAINED"] as const) for (const step of [1, 2, 3]) expect(nextDripAt(step, first, now, stop), `${stop} at step ${step}`).toBeNull();
    // Counted from the FIRST send: a late email 2 does not push email 3 past its own day, unless it would land within two days.
    expect(nextDripAt(2, first, now, null, "2027-01-08T14:00:00.000Z"), "two days after a late email 2 at the soonest").toBe("2027-01-11T14:00:00.000Z");
    expect(nextDripAt(2, first, now, null, "2027-01-10T14:00:00.000Z")).toBe("2027-01-12T14:00:00.000Z");
    // Nothing after day 14 (plus one grace day for a warm-up hold): a step that no longer fits is dropped, not sent late.
    expect(nextDripAt(3, first, now, null, "2027-01-17T14:00:00.000Z")).toBe("2027-01-19T14:00:00.000Z");
    expect(nextDripAt(3, first, now, null, "2027-01-18T14:00:00.000Z")).toBeNull();
    expect(dripWindowClosed(3, first, new Date("2027-01-19T14:00:00.000Z"))).toBe(false);
    expect(dripWindowClosed(3, first, new Date("2027-01-19T14:00:01.000Z"))).toBe(true);
    expect(dripWindowClosed(0, first, new Date("2027-03-01T00:00:00.000Z")), "the first email is never 'past day 14'").toBe(false);
    expect(classifyBrandMail({ from: "abuse@mail.example", subject: "Abuse report" })).toBe("COMPLAINED");
    expect(classifyBrandMail({ from: "pat@brand.example", subject: "Re: this is spam" })).toBe("COMPLAINED");
    expect(classifyBrandMail({ from: "pat@brand.example", subject: "Re: Vector Co + a small room in New York" })).toBe("REPLIED");
    expect(warmupDailyCap(null, now)).toBe(5);
    expect(warmupDailyCap("2026-12-20T00:00:00Z", now)).toBe(20);
    expect(classifyBrandMail({ from: "MAILER-DAEMON@x.com", subject: "Undeliverable: hi" })).toBe("BOUNCED");
    expect(classifyBrandMail({ from: "a@brand.com", subject: "Re: unsubscribe" })).toBe("UNSUBSCRIBED");
    // Answers to the soft P.S. are a no (owner, 24 Oct 2026); an ordinary reply is not.
    for (const no of ["Thanks, but this isn't a fit", "Not a fit for us right now", "No thanks", "We'll pass", "Please don't follow up", "not interested", "This isn’t a good fit"]) expect(replyLooksLikeNo(no)).toBe(true);
    for (const yes of ["Sounds lovely, tell me more", "I'll pass this to our events lead", "Happy to chat next week"]) expect(replyLooksLikeNo(yes)).toBe(false);
    expect(classifyBrandMail({ from: "a@brand.com", subject: "Re: sounds good" })).toBe("REPLIED");
  });

  it("never puts the research note in the brand email: the lead is the plain one, and a note pasted into an email is caught (TLC-ZF84KK)", () => {
    const leaked = [
      "Garmin makes health wearables and launched a band in July 2026, which suits a Title partner for a room about sleep. Limits: the address is the shared PR team inbox. Whoop is on the never-approach list, so check that Garmin does not compete before this goes out.",
      "Hyperice makes recovery devices that guests can try in the hands-on hour. Fits the in-kind recovery Product partner seat. Caveat: McClaran works at Hyperice's PR agency, not in-house partnerships.",
      "Pinecone is a vector database, the memory layer agents need. It fits the Partner tier and doesn't compete with a hosting brand. He is the press contact listed on the newsroom.",
      "InsideTracker sells blood-biomarker analysis. Fits the Lead partner tier. Caveat: the address is a shared PR inbox.",
    ];
    const brands = ["Garmin", "Hyperice", "Pinecone", "InsideTracker"];
    leaked.forEach((why, i) => {
      const { text } = dripEmail({ step: 0, brand: brands[i]!, contactName: "Jo Doe", topic: "Sleep", month: "2027-01", eventDate: "2027-01-14" });
      expect(text).not.toMatch(/Limits|Caveat|never-approach|compete|tier|inbox|press contact|PR agency|before this goes out/i);
      expect(text).toContain(`I am writing because ${brands[i]} feels like a natural fit for a room we are building.`);
      expect(carriesInternalNote(text, why, text), `${brands[i]}: the clean email passes`).toBe(false);
      // Even the note's first, brand-facing-looking sentence is ours: pasted after "because", it is caught.
      expect(carriesInternalNote(text.replace(`${brands[i]} feels like a natural fit for a room we are building`, why.split(". ")[0]!), why, text), `${brands[i]}: a pasted note is caught`).toBe(true);
    });
    expect(carriesInternalNote("I am writing because Oura feels like a natural fit for a room we are building.", null)).toBe(false);
  });

  it("reads the partners' reply as yes, no or counter", () => {
    expect(parseDecisionReply("Yes, do it")).toEqual({ kind: "YES" });
    expect(parseDecisionReply("no thanks")).toEqual({ kind: "NO" });
    expect(parseDecisionReply("counter $6,500")).toEqual({ kind: "COUNTER", amountUsd: 6500 });
    expect(parseDecisionReply("let's counter at 7k")).toEqual({ kind: "COUNTER", amountUsd: 7000 });
    expect(parseDecisionReply("hmm")).toEqual({ kind: "UNCLEAR" });
  });

  it("reads a veto: a named month or topic, or every month on a bare no", () => {
    const p = [{ month: "2027-01", topic: "Matcha & Tea" }, { month: "2027-02", topic: "Fragrance Lab" }];
    expect(vetoedMonths("Looks great!", p)).toEqual([]);
    expect(vetoedMonths("no to February please", p)).toEqual(["2027-02"]);
    expect(vetoedMonths("not matcha", p)).toEqual(["2027-01"]);
    expect(vetoedMonths("no", p)).toEqual(["2027-01", "2027-02"]);
  });

  it("moves a deal forward only, except a counter back to CALL", () => {
    expect(stageMoveProblem("PITCHED", "AGREED")).toBeNull();
    expect(stageMoveProblem("AGREED", "PITCHED")).toMatch(/forward/);
    expect(stageMoveProblem("WAITING_ON_OWNERS", "CALL", { counter: true })).toBeNull();
    expect(stageMoveProblem("DECLINED", "AGREED")).toMatch(/DECLINED/);
  });

  it("swaps a topic six weeks out when no brand is interested", () => {
    expect(needsSwap(42, [{ stage: "PITCHED" }])).toBe(true);
    expect(needsSwap(42, [{ stage: "PITCHED", replied_at: "2027-01-01" }])).toBe(false);
    expect(needsSwap(43, [])).toBe(false);
  });

  it("prices the booking pack against the cap and the sponsor cash, and says what is short", () => {
    const o = (name: string, priceUsd: number) => ({ name, priceUsd, bookBy: "2027-01-05", url: `https://x.example/${name}` });
    const pack: BookingPack = {
      hosts: [o("h1", 400), o("h2", 500), o("h3", 600)],
      donatedVenueLeads: [o("law firm", 0)],
      paidVenues: [o("v1", 1200), o("v2", 1500)],
      teachers: [o("t1", 800), o("t2", 1000)],
      food: [o("f1", 1100), o("f2", 1300)],
      materials: [{ item: "whisks", url: "https://x.example/w", qty: 40, unitUsd: 8 }],
      photographers: [o("p1", 450), o("p2", 500)],
    };
    expect(bookingPackProblems(pack)).toEqual([]);
    const t = bookingPackTotals(pack, 15_000, 9_000);
    expect(t.costUsd).toBe(400 + 1200 + 800 + 1100 + 450 + 320);
    expect(t.underCap).toBe(true);
    expect(t.bestCaseCostUsd).toBe(t.costUsd - 1200);
    expect(t.netUsd).toBe(15_000 - t.costUsd);
    expect(bookingPackProblems({ ...pack, hosts: [o("h1", 400)] }).join(" ")).toMatch(/1 NYC paid host/);
  });

  it("keeps the send gate shut until both approvals OF THE CURRENT CONTENT, the switch and her Outside email list", () => {
    const h = { pitch: "a".repeat(64), playbook: "b".repeat(64) };
    const approved = { pitch_approved_hash: h.pitch, playbook_approved_hash: h.playbook, brand_send_resume_at: "2026-01-01T00:00:00Z" };
    const notOnList = { allowed: false, code: "NOT_ON_LIST", reason: "TLC brand sales is not on your Outside email list." };
    const onList = { allowed: true, code: "ALLOWED", reason: "TLC brand sales is on your Outside email list." };
    expect(brandSendGate({}, notOnList, h).open).toBe(false);
    // The one line the panel turns into "tap to allow", word for word.
    expect(brandSendGate({ brand_send: "on", ...approved }, notOnList, h).reasons).toEqual(["TLC brand sales is not on your Outside email list — tap to allow."]);
    expect(brandSendGate({ brand_send: "on", ...approved }, notOnList, h).outside_email_allowed).toBe(false);
    // Off and break-glass say so in their own words, and still shut the gate.
    expect(brandSendGate({ brand_send: "on", ...approved }, { allowed: false, code: "BREAK_GLASS", reason: "Stopped by the break-glass switch." }, h).reasons).toEqual(["Stopped by the break-glass switch. — tap to open your Outside email list."]);
    expect(brandSendGate({ brand_send: "on", ...approved }, { allowed: false, code: "MODE_OFF", reason: "Outside email is off." }, h).open).toBe(false);
    // Allowing the job opens nothing by itself: the TLC switch and both approvals still stand.
    expect(brandSendGate({ brand_send: "ON", ...approved }, onList, h).open).toBe(false);
    expect(brandSendGate({ ...approved }, onList, h).reasons).toEqual(["the TLC brand-send switch is off"]);
    expect(brandSendGate({ brand_send: "on", ...approved }, onList, h)).toEqual({ open: true, reasons: [], outside_email_allowed: true });
    // The old time-stamped approvals predate the content: they are not approvals.
    expect(brandSendGate({ brand_send: "on", brand_send_resume_at: "2026-01-01T00:00:00Z", onepager_mock_approved_at: "2026-10-22T19:34:00Z", playbook_approved_at: "x" }, onList, h).reasons).toEqual([
      "the owner has not approved the brand pitch",
      "the owner has not approved the sales playbook",
    ]);
    // Any change to the content clears its approval, and the gate says so.
    const changed = brandSendGate({ brand_send: "on", ...approved }, onList, { pitch: "c".repeat(64), playbook: h.playbook });
    expect(changed.open).toBe(false);
    expect(changed.reasons).toEqual(["the brand pitch changed after it was approved; approve it again"]);
  });

  it("has one level, Title sponsor, no price in the code, one signed sponsor enough, and no exclusivity promised", async () => {
    const m = await import("../src/shared/tlc/learningClub");
    expect(m.TLC_TIER_KEYS).toEqual(["TITLE"]);
    expect(m.TLC_TIERS.TITLE.priceUsd).toBeNull();
    // The ONE place "exclusivity" may appear is the sentence that refuses it, exactly once.
    const NO_EXCLUSIVITY = "we never offer or claim category exclusivity.";
    expect(m.TLC_PLAYBOOK.join(" ").split(NO_EXCLUSIVITY).length - 1).toBe(1);
    expect(m.TLC_PLAYBOOK.find((l) => l.includes(NO_EXCLUSIVITY))).toMatch(/^Sponsors in a club are complementary, never competitors/);
    for (const text of [m.TLC_PLAYBOOK.join(" ").replace(NO_EXCLUSIVITY, ""), sponsorshipAgreement({ brand: "Acme", topic: "T", eventDate: "2027-02-11", cashUsd: 5000, inKind: null, deliverables: null })]) {
      expect(text).not.toMatch(/exclusiv|one (sponsor )?per category|to itself/i);
    }
    // No old level, price, goal or ticket is left for a prompt to read.
    expect(m.TLC_PLAYBOOK.join(" ")).not.toMatch(/\$\d|Partner \$|Presenting partner|Lead partner|Product partner|ticket|goal of/i);
    const price = m.TLC_PLAYBOOK.find((l) => l.startsWith("Price"))!;
    expect(price).toContain("one level, Title sponsor");
    expect(price).toContain("One signed sponsor is enough");
    expect(price).toContain("At most three sponsors an evening");
    expect(price).toContain("At most two evenings are sold before the first has happened");
    // The room is sized per club, never a fixed 25 to 40; a guest is there by choice, never "paid to be there".
    const what = m.TLC_PLAYBOOK.find((l) => l.startsWith("What we sell:"))!;
    expect(what).toContain("a room sized to the partners' goals (an email to a brand says rooms of 25+ guests; set per club), each guest there by choice");
    expect(m.TLC_PLAYBOOK.join(" ")).not.toMatch(/paid to be there|paid ticket|seats sold/);
    expect(m.TLC_PLAYBOOK.join(" ")).not.toMatch(/25 to 40|25–40/);
    expect(m.TLC_PLAYBOOK.join(" ")).not.toMatch(/\$25,000|\$15,000|net\b/);
  });

  it("the brand pitch sells real hands-on time, never mentions charging guests, and carries no script", () => {
    expect(brandPitchProblems(renderBrandPitch(VIEW("Matcha & Tea", "2027-02")))).toContain("no price");
    const html = renderBrandPitch(VIEW("Matcha & Tea", "2027-02", { priceUsd: 4321 }));
    expect(html).toContain("$4,321 per event");
    expect(html).not.toMatch(/\$10\b(?!,)|paid ticket|paid for|seats sold/);
    expect(html).toMatch(/who will choose this topic/);
    expect(html).toMatch(/hands-on hour/);
    expect(html).not.toMatch(/<script/);
    expect(html).toMatch(/prefers-color-scheme:dark/);
    expect(brandPitchProblems(html)).toEqual([]);
  });

  it("the agreement carries clauses 10-13 word for word, never names the fund as a party, and is signed by name and title (R-EVT-01)", async () => {
    const m = await import("../src/shared/tlc/learningClub");
    const a = sponsorshipAgreement({ brand: "Acme", topic: "T", eventDate: "2027-02-18", cashUsd: 5000, inKind: null, deliverables: null });
    expect(a).toContain("10. Limit of liability. Each party's total liability under this agreement is capped at the cash Sponsor paid. Neither party is liable for lost profits or indirect damages.");
    expect(a).toContain("11. Disclosure. Any post by Sponsor or West Peek about this sponsorship starts with \"#ad\" or carries the platform's Paid partnership label.");
    expect(a).toContain("12. Photos. Sponsor may use only the photos West Peek supplies, and they leave out anyone who asked not to be photographed.");
    expect(a).toContain("13. Governing law. New York law; the courts of New York County.");
    // The fund is named only to say it is not bound; the party and the signature are the community entity (a blank until its legal name is on file).
    expect(a.match(/West Peek Ventures/g)).toHaveLength(1);
    expect(a).toContain("This agreement does not bind West Peek Ventures, any fund, or any person individually.");
    expect(a).toContain(`1. Parties. ${m.COMMUNITY_ENTITY_BLANK} ("West Peek")`);
    expect(a).toMatch(/Name: _+ {3}Title: _+/);
    const named = sponsorshipAgreement({ brand: "Acme", topic: "T", eventDate: "2027-02-18", cashUsd: 5000, inKind: null, deliverables: null, operatorEntity: "Example Community LLC" });
    expect(named).toContain('1. Parties. Example Community LLC ("West Peek")');
    expect(named).toContain("For Example Community LLC:");
  });

  it("the check-in sign tells guests about photos and how to be left out (R-EVT-02)", async () => {
    const m = await import("../src/shared/tlc/learningClub");
    expect(m.EVENT_PHOTO_NOTICE).toBe("We take photos and video at this event, and they may appear on West Peek's and our sponsors' channels. If you'd rather not be in them, tell us at check-in and we'll leave you out.");
  });

  it("marks the agreement as not legal advice and the decision email carries the net if we say yes", () => {
    expect(sponsorshipAgreement({ brand: "Acme", topic: "T", eventDate: "2027-02-18", cashUsd: 5000, inKind: null, deliverables: null })).toMatch(/^TEMPLATE ONLY\. NOT LEGAL ADVICE/);
    const mail = decisionEmail({ brand: "Acme", topic: "T", month: "2027-02", cashUsd: 5000, inKind: "product for 40", inKindValueUsd: 800, wants: "a demo table" }, econ(1, 100));
    expect(mail.tldr).toContain("the evening holds $5,900 after booked costs");
    expect(mail.sections.map((s) => s.label)).toEqual(["The offer", "If we say yes", "Recommendation"]);
    expect(`Wynn: ${mail.what}`.length).toBeLessThanOrEqual(70);
  });
});

// ── Through the database ──────────────────────────────────────────────────────────────────────

let t: TestDb;
let env: Env;
const NOV1 = new Date("2026-11-01T14:00:00.000Z");
// Every brand a search offers carries the public evidence that it can afford the sponsorship (owner, 25 Dec 2026).
const AFFORDS = { size: "MID", afford_evidence: "Paid sponsor of a 2026 community run series", afford_evidence_url: "https://proof.example/sponsor" };
const live = async (url: string): Promise<boolean> => !url.includes("dead.example");

const picksJson = (months: string[], topics: string[]) => JSON.stringify({
  picks: months.map((m, i) => ({
    month: m, topic: topics[i], origin: "TREND", angle: "an angle", why_now: "why", criteria: {}, hands_on: "make it", take_home: "a thing", teacher_profile: "an expert", ai_segment: "Guests use an AI assistant on their own notes.",
    sponsor_categories: ["A", "B", "C", "D", "E", "F"].map((c) => ({ category: `${c} category`, why: "fits", example_brands: [] })),
    sources: [{ title: "Real page", url: `https://news.example/${i}` }, { title: "Dead", url: "https://dead.example/x" }],
  })),
  // Parker's email carries nine alternatives with every set of picks (owner, 22 Oct 2026).
  alternatives: ["Knit", "Bake", "Brew", "Paint", "Pot", "Climb", "Run", "Sing", "Code"].map((t) => ({ topic: `${t} club`, origin: "TREND", reason: "people pay for it", brands: ["Brand One"] })),
});

beforeAll(async () => {
  t = await createTestDb();
  env = makeTestEnv(t.db, { WP_OS_AI_EMAIL_PARTNERS: "enabled", WP_OS_DOCUMENTS: t.docs } as Partial<Env>);
  await contactsAreChecked(t.db);
  await env.WP_OS_DB.prepare("UPDATE ai_employee SET status = 'ACTIVE' WHERE id IN ('aie_parker','aie_wynn')").run();
});
afterAll(async () => { await disposeTestDb(t); });

describe("the Learning Club in the database", () => {
  it("brings Wynn back as the sales seat through the lifecycle, and seeds the switch OFF", async () => {
    const wynn = await env.WP_OS_DB.prepare("SELECT role, primary_machines_json FROM ai_employee WHERE id = 'aie_wynn'").first<{ role: string; primary_machines_json: string }>();
    expect(wynn!.role).toBe("TLC Sales & Partnerships");
    const history = (await env.WP_OS_DB.prepare("SELECT from_status, to_status FROM ai_employee_status_history WHERE id LIKE 'aesh_wynn_%_0259' ORDER BY id").all<{ from_status: string; to_status: string }>()).results;
    expect(history).toEqual([{ from_status: "INACTIVE", to_status: "ACTIVE" }, { from_status: "RETIRED", to_status: "INACTIVE" }]);
    const sw = await env.WP_OS_DB.prepare("SELECT value FROM tlc_setting WHERE key = 'brand_send'").first<{ value: string }>();
    expect(sw!.value).toBe("off");
    for (const key of ["tlc_topics", "tlc_daily", "tlc_drip", "tlc_brand_batch", "tlc_trend_story"]) {
      expect(await env.WP_OS_DB.prepare("SELECT 1 FROM scheduled_job WHERE job_key = ?1").bind(key).first()).toBeTruthy();
    }
  });

  it("Parker picks three topics, emails both partners, and holds them for the 3-day veto window", async () => {
    const opened = await openTopicsCard(env, NOV1);
    expect(opened.opened).toBe(true);
    const out = await sweepOnce(env, NOV1, {
      tlc: (e, card) => runTlcCard(e, card, { search: async () => ({ ok: true, text: picksJson(["2027-01", "2027-02", "2027-03"], ["Matcha & Tea", "Fragrance Lab", "Film Photography"]), detail: "ok" }), urlCheck: live, now: NOV1 }),
    });
    expect(out.outcome).toBe("PROGRESSED");
    const evs = (await env.WP_OS_DB.prepare("SELECT month, topic, status, veto_until FROM tlc_event ORDER BY month").all<{ month: string; topic: string; status: string; veto_until: string }>()).results!;
    expect(evs.map((e) => e.status)).toEqual(["TOPIC_PROPOSED", "TOPIC_PROPOSED", "TOPIC_PROPOSED"]);
    expect(evs[0]!.veto_until).toBe("2026-11-04T14:00:00.000Z");
    const card = await env.WP_OS_DB.prepare("SELECT lease_until FROM work_card WHERE id = ?1").bind(opened.cardId).first<{ lease_until: string }>();
    expect(card!.lease_until).toBe("2026-11-04T14:00:00.000Z");
    // Nothing sells while a pick can still be vetoed. (25 Dec 2026: Wynn may already research a proposed club; its brands only
    // reach Parker's list, proven in "a club not open for selling yet is searched" below.)
    expect(await sellableEvents(env, NOV1, "west-peek")).toEqual([]);
  });

  it("Sequoia's no swaps that month (only her reply counts); silence lets the rest proceed", async () => {
    const card = await env.WP_OS_DB.prepare("SELECT id FROM work_card WHERE kind = 'TLC_TOPICS'").first<{ id: string }>();
    // Owner, 22 Oct 2026: only her reply is a veto. Scooter's note is read and acknowledged, never obeyed.
    await env.WP_OS_DB.prepare("INSERT INTO work_card_note (id, work_card_id, author_id, body, firm_scope) VALUES ('wcn_t0', ?1, 'fu_scooter_taylor', 'no to January', 'west-peek')").bind(card!.id).run();
    await env.WP_OS_DB.prepare("INSERT INTO work_card_note (id, work_card_id, author_id, body, firm_scope) VALUES ('wcn_t1', ?1, 'fu_sequoia_taylor', 'no to February', 'west-peek')").bind(card!.id).run();
    const later = new Date("2026-11-05T14:00:00.000Z");
    // First tick reads the no and re-picks February, holding it for its own window.
    await sweepOnce(env, later, {
      tlc: (e, c) => runTlcCard(e, c, { search: async () => ({ ok: true, text: picksJson(["2027-02"], ["Zero-Proof Home Bar"]), detail: "ok" }), urlCheck: live, now: later }),
    });
    await env.WP_OS_DB.prepare("UPDATE work_card SET lease_until = NULL WHERE id = ?1").bind(card!.id).run();
    const afterWindow = new Date("2026-11-09T14:00:00.000Z");
    await sweepOnce(env, afterWindow, { tlc: (e, c) => runTlcCard(e, c, { now: afterWindow, urlCheck: live }) });
    const evs = (await env.WP_OS_DB.prepare("SELECT month, topic, status, vetoed_topics_json FROM tlc_event ORDER BY month").all<{ month: string; topic: string; status: string; vetoed_topics_json: string | null }>()).results!;
    expect(evs.map((e) => [e.month, e.topic, e.status])).toEqual([
      ["2027-01", "Matcha & Tea", "TOPIC_READY"],
      ["2027-02", "Zero-Proof Home Bar", "TOPIC_READY"],
      ["2027-03", "Film Photography", "TOPIC_READY"],
    ]);
    expect(evs[1]!.vetoed_topics_json).toContain("Fragrance Lab");
    expect(evs[0]!.vetoed_topics_json ?? "").not.toContain("Matcha");
    const done = await env.WP_OS_DB.prepare("SELECT state FROM work_card WHERE id = ?1").bind(card!.id).first<{ state: string }>();
    expect(done!.state).toBe("DONE");
  });

  it("a club open for selling with no brand gets its first batch from the half-hour pass, not next Monday", async () => {
    // Owner, 24 Oct 2026: "get them going now today". The batch opens on the pass, once.
    const now = new Date("2026-11-09T13:00:00.000Z");
    const first = await runDripPass(env, now);
    expect(first.batch).toMatch(/^opened "Wynn: TLC brand batch /);
    expect((await runDripPass(env, new Date("2026-11-09T13:30:00.000Z"))).batch).toBeNull();
    expect((await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM work_card WHERE kind = 'TLC_BRAND_BATCH'").first<{ n: number }>())!.n).toBe(1);
  });

  it("Wynn queues only brands whose address is really on the page", async () => {
    const monday = new Date("2026-11-09T14:00:00.000Z");
    // The half-hour pass already opened this week's card; the Monday opener finds it, never a second.
    const opened = await openBrandBatchCard(env, monday);
    expect(opened.opened).toBe(false);
    expect(opened.cardId).toBe((await env.WP_OS_DB.prepare("SELECT id FROM work_card WHERE kind = 'TLC_BRAND_BATCH'").first<{ id: string }>())!.id);
    const brands = JSON.stringify({ brands: [
      { ...AFFORDS, month: "2027-01", brand: "Leaf Co", category: "Tea brands", contact_name: "Ana Lee", contact_email: "ana@leaf.example", contact_source_url: "https://leaf.example/team", why_fit: "they run tastings" },
      { ...AFFORDS, month: "2027-01", brand: "Guess Co", contact_email: "guess@guess.example", contact_source_url: "https://guess.example/about" },
      { ...AFFORDS, month: "2027-01", brand: "Nameless Co", contact_name: "", contact_email: "hello@leafless.example", contact_source_url: "https://leafless.example/contact" },
      { ...AFFORDS, month: "2027-01", brand: "Dead Co", contact_email: "a@dead.example", contact_source_url: "https://dead.example/x" },
    ] });
    // ONE CLUB PER TICK (24 Oct 2026): nearest month first, and each
    // search names only its own club. The card is done only after the last club's last search.
    const prompts: string[] = [];
    const tick = async (at: Date) => {
      await env.WP_OS_DB.prepare("UPDATE work_card SET lease_until = NULL WHERE id = ?1").bind(opened.cardId).run();
      return sweepOnce(env, at, {
        tlc: (e, c) => runTlcCard(e, c, { search: async (_e, _a, prompt) => { prompts.push(prompt); return { ok: true, text: brands, detail: "ok" }; }, urlCheck: live, pageText: async (u) => (u.includes("leafless") ? "Write to hello@leafless.example" : u.includes("leaf") ? "Partnerships: Ana Lee, ana@leaf.example" : "no address here"), now: at }),
      });
    };
    // SEVERAL SMALL SEARCHES PER CLUB (24 Oct 2026, more of them 25 Dec 2026): must-pitch brands alone, then 3+3+3+1 of Wynn's own.
    expect((await tick(monday)).outcome).toBe("PROGRESSED");
    expect((await env.WP_OS_DB.prepare("SELECT state FROM work_card WHERE id = ?1").bind(opened.cardId).first<{ state: string }>())!.state).not.toBe("DONE");
    for (let i = 1; i < 20; i += 1) {
      if ((await env.WP_OS_DB.prepare("SELECT state FROM work_card WHERE id = ?1").bind(opened.cardId).first<{ state: string }>())!.state === "DONE") break;
      await tick(new Date(monday.getTime() + i * 5 * 60_000));
    }
    // Owner, 25 Dec 2026: ten new brands per club per week, in small searches (3, 3, 3, 1).
    // Jan: must + four picks; Feb: the same; Mar: Google must + four (Anthropic's March goes with its January).
    expect(prompts).toHaveLength(15);
    expect(prompts[2]).toContain("Up to 3 brands per club");
    expect(prompts[4]).toContain("Up to 1 brand per club");
    expect(prompts[2]).toContain('- January 2027: "');
    expect(prompts[5]).toContain("February 2027");
    expect(prompts[0]).toContain("MUST be pitched");
    expect(prompts[0]).toContain("Anthropic, for January 2027 and March 2027");
    expect(prompts[0]).not.toContain("Find brands to sponsor");
    expect(prompts[1]).toContain('- January 2027: "');
    expect(prompts[1]).toContain("Up to 3 brands per club");
    expect(prompts[1]).not.toContain("February 2027");
    expect((await env.WP_OS_DB.prepare("SELECT state FROM work_card WHERE id = ?1").bind(opened.cardId).first<{ state: string }>())!.state).toBe("DONE");
    const deals = (await env.WP_OS_DB.prepare("SELECT brand, stage FROM tlc_deal").all<{ brand: string; stage: string }>()).results!;
    expect(deals).toEqual([{ brand: "Leaf Co", stage: "PROSPECT" }]);
    // 23 Oct 2026: the owner's must-pitch brands (migration 0266) came back with no address, so each is a
    // "Needs a way in" item naming its months, never a silent drop.
    const ways = (await env.WP_OS_DB.prepare("SELECT brand, state, months_json FROM tlc_way_in ORDER BY brand").all<{ brand: string; state: string; months_json: string }>()).results!;
    expect(ways).toEqual([
      { brand: "Anthropic", state: "OPEN", months_json: '["2027-01","2027-03"]' },
      { brand: "Brown Girl Jane", state: "OPEN", months_json: '["2027-02"]' },
      { brand: "Dedcool", state: "OPEN", months_json: '["2027-02"]' },
      { brand: "FORVR Mood", state: "OPEN", months_json: '["2027-02"]' },
      { brand: "Google", state: "OPEN", months_json: '["2027-03"]' },
      { brand: "Harlem Perfume Co.", state: "OPEN", months_json: '["2027-02"]' },
      { brand: "Phlur", state: "OPEN", months_json: '["2027-02"]' },
    ]);
  });

  it("HOLDS every brand email while the switch is off: composed, stored, nothing filed or sent", async () => {
    const out = await runDrip(env, new Date("2026-11-09T15:00:00.000Z"), "west-peek", DRIP_DEPS);
    expect(out.gate.open).toBe(false);
    expect(out.held).toBe(1);
    expect(out.awaitingApproval + out.sent).toBe(0);
    expect((await env.WP_OS_DB.prepare("SELECT COUNT(*) AS n FROM external_effect_request").first<{ n: number }>())!.n).toBe(0);
    const m = await env.WP_OS_DB.prepare("SELECT state, held_reason FROM tlc_drip_message").first<{ state: string; held_reason: string }>();
    expect(m!.state).toBe("HELD");
    expect(m!.held_reason).toMatch(/brand pitch.*playbook.*switch is off.*TLC brand sales is not on your Outside email list/);
  });

  it("with everything approved and on, each email waits for a partner's approval card", async () => {
    // The old time-stamped approvals alone open nothing.
    await env.WP_OS_DB.prepare("INSERT INTO tlc_setting (key, value) VALUES ('onepager_mock_approved_at','x'),('playbook_approved_at','x') ON CONFLICT(key) DO UPDATE SET value = excluded.value").run();
    await env.WP_OS_DB.prepare("UPDATE tlc_setting SET value = 'on' WHERE key = 'brand_send'").run();
    const onEnv = makeTestEnv(t.db, { WP_OS_AI_EMAIL_PARTNERS: "enabled", WP_OS_DOCUMENTS: t.docs } as Partial<Env>);
    // Default deny: nothing is on her Outside email list until she allows it.
    expect((await runDrip(onEnv, new Date("2026-11-09T15:03:00.000Z"), "west-peek", DRIP_DEPS)).gate.reasons).toContain("TLC brand sales is not on your Outside email list — tap to allow.");
    await env.WP_OS_DB.prepare("INSERT INTO outside_email_allow (item_type, item_id, allowed, changed_by) VALUES ('JOB','tlc_brand_sales',1,'test')").run();
    expect((await runDrip(onEnv, new Date("2026-11-09T15:04:00.000Z"), "west-peek", DRIP_DEPS)).gate.reasons).toEqual(["the owner has not approved the brand pitch", "the owner has not approved the sales playbook"]);
    const h = await contentHashes(env);
    await env.WP_OS_DB.prepare("INSERT INTO tlc_setting (key, value) VALUES ('pitch_approved_hash', ?1), ('playbook_approved_hash', ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(h.pitch, h.playbook).run();
    await env.WP_OS_DB.prepare("UPDATE tlc_setting SET value = 'on' WHERE key = 'brand_send'").run();
    const on = makeTestEnv(t.db, { WP_OS_AI_EMAIL_PARTNERS: "enabled", WP_OS_DOCUMENTS: t.docs } as Partial<Env>);
    // Each queued address passed NeverBounce, as the first email requires (26 Oct 2026).
    await addressesPassed(env);
    const out = await runDrip(on, new Date("2026-11-09T15:05:00.000Z"), "west-peek", DRIP_DEPS);
    expect(out.awaitingApproval).toBe(1);
    expect(out.sent).toBe(0);
    // She is told, by name and club, what waits on Approvals.
    expect(out.newDrafts).toEqual([expect.objectContaining({ brand: "Leaf Co", month: "2027-01", step: 0 })]);
    // A club with brands already queued never gets a surprise extra batch from the half-hour pass.
    expect((await runDripPass(on, new Date("2026-11-09T15:06:00.000Z"))).batch).toBeNull();
    // The request names its job, so the executor asks her list about exactly this job.
    expect((await env.WP_OS_DB.prepare("SELECT outside_job FROM external_effect_request").all<{ outside_job: string }>()).results!.map((r) => r.outside_job)).toEqual(["tlc_brand_sales"]);
    const m = await env.WP_OS_DB.prepare("SELECT m.state, a.action_key FROM tlc_drip_message m JOIN approval_card a ON a.id = m.approval_card_id").first<{ state: string; action_key: string }>();
    expect(m).toEqual({ state: "AWAITING_APPROVAL", action_key: "effect.email.send" });
    await env.WP_OS_DB.prepare("UPDATE tlc_setting SET value = 'off' WHERE key = 'brand_send'").run();
  });

  it("a reply from the brand stops its sequence and lands on the sales card", async () => {
    const r = await recordBrandMail(env, { from: "Ana Lee <ana@leaf.example>", subject: "Re: Leaf Co x a Matcha & Tea learning club", text: "Sounds lovely, tell me more.", now: new Date("2026-11-10T10:00:00Z") });
    expect(r).toEqual({ matched: 1, stop: "REPLIED" });
    const d = await env.WP_OS_DB.prepare("SELECT stop_reason, next_send_at, replied_at FROM tlc_deal").first<TlcDealRow>();
    expect(d!.stop_reason).toBe("REPLIED");
    expect(d!.next_send_at).toBeNull();
    const card = await env.WP_OS_DB.prepare("SELECT description FROM work_card WHERE kind = 'TLC_BRAND_BATCH'").first<{ description: string }>();
    expect(card!.description).toMatch(/Leaf Co .*replied/);
    // A reply that is not a no is NOT a yes (26 Oct 2026): no pitch email, no PDF. Wynn drafts her answer, signed by her,
    // and it waits for her approval email.
    expect(await env.WP_OS_DB.prepare("SELECT 1 FROM tlc_pitch_followup").first()).toBeNull();
    const br = await env.WP_OS_DB.prepare("SELECT state, intent, their_text, draft_subject, draft_body FROM tlc_brand_reply").first<{ state: string; intent: string; their_text: string; draft_subject: string; draft_body: string }>();
    expect(br).toMatchObject({ state: "DRAFTED", intent: "QUESTION", their_text: "Sounds lovely, tell me more.", draft_subject: "Re: Leaf Co x a Matcha & Tea learning club" });
    expect(br!.draft_body).toMatch(/Sequoia Taylor\nWest Peek Ventures\nsequoia@westpeek\.ventures\n\n2055 Lombard St #471024, San Francisco, CA 94147$/);
    expect(br!.draft_body).not.toMatch(/\bP\.S\.|attached|PDF/);
  });

  it("a 'not a fit' answer to the P.S. stops the brand for good, with no pitch email and no email to her", async () => {
    await env.WP_OS_DB.prepare("INSERT INTO tlc_deal (id, event_id, brand, contact_email, contact_source_url, next_send_at, firm_scope) VALUES ('tld_noco', 'tlc_2027-01', 'No Co', 'kim@noco.example', 'https://noco.example/team', '2026-11-10T09:00:00Z', 'west-peek')").run();
    const at = new Date("2026-11-10T11:00:00Z");
    // The door's header-only call stops the sequence and waits for the words before calling it a yes.
    expect(await recordBrandMail(env, { from: "Kim <kim@noco.example>", subject: "Re: No Co + a small room in New York", now: at })).toEqual({ matched: 1, stop: "REPLIED" });
    expect(await env.WP_OS_DB.prepare("SELECT 1 FROM tlc_pitch_followup WHERE deal_id = 'tld_noco'").first()).toBeNull();
    expect(await recordBrandReplyText(env, { from: "Kim <kim@noco.example>", subject: "Re: No Co + a small room in New York", text: "Thanks Sequoia, but this isn't a fit for us.", now: at })).toEqual({ matched: 1, stop: "DECLINED" });
    expect(await env.WP_OS_DB.prepare("SELECT stop_reason, stage, decision, next_send_at FROM tlc_deal WHERE id = 'tld_noco'").first()).toEqual({ stop_reason: "DECLINED", stage: "DECLINED", decision: "NO", next_send_at: null });
    expect(await env.WP_OS_DB.prepare("SELECT 1 FROM tlc_brand_reply WHERE deal_id = 'tld_noco' AND state != 'CLOSED'").first()).toBeNull();
    expect(await env.WP_OS_DB.prepare("SELECT 1 FROM tlc_pitch_followup WHERE deal_id = 'tld_noco'").first()).toBeNull();
    // Nor does the drip's 15-minute fallback ever turn it into a yes.
    await runDrip(env, new Date("2026-11-10T12:00:00Z"), "west-peek", DRIP_DEPS);
    expect(await env.WP_OS_DB.prepare("SELECT 1 FROM tlc_pitch_followup WHERE deal_id = 'tld_noco'").first()).toBeNull();
  });

  it("Sequoia decides; a counter sends the deal back to a call", async () => {
    await env.WP_OS_DB.prepare("UPDATE tlc_deal SET stage = 'WAITING_ON_OWNERS', cash_offer_usd = 5000, in_kind_offer = 'tea for 40', in_kind_value_usd = 600").run();
    const deal = (await env.WP_OS_DB.prepare("SELECT * FROM tlc_deal").first<TlcDealRow>())!;
    const cardId = await openDecisionCard(env, deal, new Date("2026-11-11T10:00:00Z"));
    const first = await sweepOnce(env, new Date("2026-11-11T10:05:00Z"), { tlc: (e, c) => runTlcCard(e, c, { now: new Date("2026-11-11T10:05:00Z") }) });
    expect(first.outcome).toBe("BLOCKED");
    await env.WP_OS_DB.prepare("UPDATE work_card SET state = 'OPEN', block_answer = 'counter $6,500', block_answered_by = 'fu_sequoia_taylor', lease_until = NULL, work_attempts = 0 WHERE id = ?1").bind(cardId).run();
    await sweepOnce(env, new Date("2026-11-11T11:00:00Z"), { tlc: (e, c) => runTlcCard(e, c, { now: new Date("2026-11-11T11:00:00Z") }) });
    const after = await env.WP_OS_DB.prepare("SELECT stage, decision, counter_usd FROM tlc_deal").first<TlcDealRow>();
    expect(after).toMatchObject({ stage: "CALL", decision: "COUNTER", counter_usd: 6500 });
  });

  it("checks only a confirmed date two weeks out: costs with no budget loaded ask her once, an unconfirmed date gets no two-week check but still drops at its go/no-go", async () => {
    // January has a confirmed room and one signed sponsor, and costs booked that no loaded plan row approves.
    await env.WP_OS_DB.prepare("INSERT INTO tlc_deal (id, event_id, brand, contact_email, contact_source_url, stage, tier, cash_offer_usd, firm_scope) VALUES ('tld_small', 'tlc_2027-01', 'Small Co', 'pat@small.example', 'https://small.example/team', 'AGREED', 'TITLE', 1000, 'west-peek')").run();
    await env.WP_OS_DB.prepare("UPDATE tlc_event SET confirmed_date = event_date, committed_costs_usd = 500 WHERE month = '2027-01'").run();
    const out = await runTlcDaily(env, new Date("2027-01-07T13:30:00.000Z")); // 14 days before 21 Jan.
    expect(out.failures).toEqual([]);
    expect(out.goChecks).toEqual([{ month: "2027-01", checkpoint: 14, verdict: "ESCALATE" }]);
    expect((await runTlcDaily(env, new Date("2027-01-07T13:30:00.000Z"))).goChecks).toEqual([]);
    const jan = await env.WP_OS_DB.prepare("SELECT status FROM tlc_event WHERE month = '2027-01'").first<{ status: string }>();
    expect(jan!.status).toBe("ESCALATED");
    // February and March have no confirmed room and no sponsor. February went at its go/no-go in the 7 January run,
    // so it gets no two-week check; March is past its 28 January go/no-go and goes in this run, on the planned
    // date (owner, 25 Dec 2026: "if they a certain date no brands have replied yes ... that potential month is dropped").
    const later = await runTlcDaily(env, new Date("2027-02-04T13:30:00.000Z"));
    expect(later.goChecks.filter((c) => c.month === "2027-02")).toEqual([]);
    expect(later.dropped ?? []).toEqual(["2027-03"]);
    const feb = await env.WP_OS_DB.prepare("SELECT status, dropped_at FROM tlc_event WHERE month = '2027-02'").first<{ status: string; dropped_at: string | null }>();
    expect(feb!.status).toBe("CANCELLED");
    expect(feb!.dropped_at).toBe("2027-01-07T13:30:00.000Z");
  });
});

// 22 Oct 2026: a review flagged "more than 5,000 founders…" as unsourced and #258 swapped it for a
// QuarantineCon line. Sequoia confirmed the same day the 5,000 community figure is real, so the
// original line is restored. Sponsor copy states the community size only in this exact, confirmed form.
// 2 Nov 2026: the confirmed form is "about 5,000" (west-peek brain; the measured count is 4,712).
const TLC_CONFIRMED_COMMUNITY_LINE =
  "The West Peek community: about 5,000 founders, operators, investors, creatives and builders.";
describe("TLC pre-launch proof states the confirmed community size", () => {
  it("carries the owner-confirmed 5,000 line, and no other head-count", async () => {
    const { TLC_PRE_LAUNCH_PROOF } = await import("../src/shared/tlc/learningClub");
    expect(TLC_PRE_LAUNCH_PROOF).toContain(TLC_CONFIRMED_COMMUNITY_LINE);
    const counted = TLC_PRE_LAUNCH_PROOF.filter((l) => /\d{1,3},\d{3}/.test(l));
    expect(counted).toEqual([TLC_CONFIRMED_COMMUNITY_LINE]);
  });
});

// The owner's About block, word for word, on every one-pager (22 Oct 2026).
const TLC_ABOUT_EXACT =
  "West Peek Ventures is a venture firm and community. We have facilitated more than $100M in secondary transactions, with late-stage positions including Higgsfield, Databricks and Stripe, among others. Our community of about 5,000 founders, operators, investors, creatives and builders meets in person through West Peek Rooms, our event series. The Learning Club is a series within Rooms: small, hands-on deep dives in New York.";
describe("TLC About blocks: the full one only inside, the community-first one for brands", () => {
  it("a one-search record from before the split that found none of Wynn's own picks still gets its picks search", async () => {
    const now = new Date("2026-11-30T14:00:00.000Z");
    const opened = await openBrandBatchCard(env, now);
    expect(opened.opened).toBe(true);
    const card = { id: opened.cardId! };
    await env.WP_OS_DB.prepare("INSERT INTO event_record (id, event_type, actor_type, actor_id, object_type, object_id, firm_scope, payload_json) VALUES ('evr_legacy_jan', 'tlc.batch_club_done', 'ai_employee', 'aie_wynn', 'work_card', ?1, 'west-peek', ?2)")
      .bind(card.id, JSON.stringify({ event_id: "tlc_2027-01", month: "2027-01", added: [], dropped: [], queued: [], wayIn: ["Anthropic (Jan, Mar): none"], changed: 1 })).run();
    const prompts: string[] = [];
    // Worked directly: other clubs' cards are open in this database and the sweep would take one of them first.
    const row = (await env.WP_OS_DB.prepare("SELECT * FROM work_card WHERE id = ?1").bind(card.id).first())! as never;
    await runTlcCard(env, row, { search: async (_e, _a, p) => { prompts.push(p); return { ok: true, text: '{"brands":[]}', detail: "ok" }; }, urlCheck: live, now });
    // The next search is January's own picks, not February: the legacy record counted as its must-pitch search.
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("Up to 3 brands per club");
    expect(prompts[0]).toContain('- January 2027: "');
  });

});

// 22 Oct 2026: the topics email attached each one-sheet as its raw HTML source, and the owner opened
// files full of code. A one-sheet leaves only as a rendered PDF that names its topic.
describe("TLC one-sheet attachments are rendered PDFs, never HTML source", () => {
  const fixture = () => new Uint8Array(readFileSync(new URL("./fixtures/tlc-onepager-rendered.pdf", import.meta.url)));
  const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64");
  const htmlAsPdf = (html: string) => new TextEncoder().encode(`%PDF-1.4\n1 0 obj << /Title (Zero-Proof Home Bar) >> endobj\n2 0 obj << /Length ${html.length} >>\nstream\nBT (${html}) Tj ET\nendstream\nendobj\n%%EOF`);

  it("the check passes a browser-rendered one-sheet and refuses HTML written into a PDF, raw or compressed", async () => {
    const { renderedPdfProblem } = await import("../src/shared/pdf/renderedPdf");
    expect(await renderedPdfProblem(fixture(), "Zero-Proof Home Bar")).toBeNull();
    expect(await renderedPdfProblem(fixture(), "Fragrance Lab")).toMatch(/does not name "Fragrance Lab"/);
    const html = renderBrandPitch(VIEW("Zero-Proof Home Bar", "2027-01"));
    expect(await renderedPdfProblem(new TextEncoder().encode(html), "Zero-Proof Home Bar")).toBe("the file is not a PDF");
    expect(await renderedPdfProblem(htmlAsPdf(html), "Zero-Proof Home Bar")).toMatch(/HTML source code \(<!doctype\)/);
    for (const tag of ['<div class="fact">', "<html lang=\"en\">", 'style="color:red"']) {
      expect(await renderedPdfProblem(htmlAsPdf(`Zero-Proof Home Bar ${tag}`), "Zero-Proof Home Bar")).toMatch(/HTML source code/);
    }
    const deflated = new Uint8Array(deflateSync(Buffer.from(`BT (${html}) Tj ET`)));
    const head = new TextEncoder().encode(`%PDF-1.4\n1 0 obj << /Title (Zero-Proof Home Bar) >> endobj\n2 0 obj << /Length ${deflated.length} /Filter /FlateDecode >>\nstream\n`);
    const tail = new TextEncoder().encode("\nendstream\nendobj\n%%EOF");
    expect(await renderedPdfProblem(new Uint8Array([...head, ...deflated, ...tail]), "Zero-Proof Home Bar")).toMatch(/HTML source code/);
  });

  it("the topics email attaches each one-sheet as application/pdf, and a render that is HTML source is never attached", async () => {
    const { onePagerAttachments } = await import("../src/worker/services/learningClub");
    await env.WP_OS_DB.prepare("INSERT INTO tlc_event (id, month, event_date, topic) VALUES ('tlce_pdf_guard', '2031-07', '2031-07-15', 'Zero-Proof Home Bar')").run();
    const seen: string[] = [];
    const good = await onePagerAttachments(env, ["tlce_pdf_guard"], async (html) => { seen.push(html); return { pdfBase64: b64(fixture()), pageCount: 1 }; });
    expect(seen[0]).toContain("<title>The Learning Club: Zero-Proof Home Bar</title>");
    expect(seen[1]).toContain("<title>Internal: Zero-Proof Home Bar</title>");
    expect(good.problems).toEqual([]);
    expect(good.attachments.map((a) => [a.filename, a.contentType])).toEqual([
      ["TLC July 2031 - Zero-Proof Home Bar - brand pitch.pdf", "application/pdf"],
      ["TLC July 2031 - Zero-Proof Home Bar - internal one-pager.pdf", "application/pdf"],
    ]);
    for (const a of good.attachments) expect(Buffer.from(a.content, "base64").subarray(0, 5).toString("latin1")).toBe("%PDF-");

    const bad = await onePagerAttachments(env, ["tlce_pdf_guard"], async (html) => ({ pdfBase64: b64(htmlAsPdf(html)), pageCount: 1 }));
    expect(bad.attachments).toEqual([]);
    expect(bad.problems[0]).toMatch(/^TLC July 2031 - Zero-Proof Home Bar - brand pitch\.pdf: the PDF carries HTML source code/);
    const long = await onePagerAttachments(env, ["tlce_pdf_guard"], async () => ({ pdfBase64: b64(fixture()), pageCount: 2 }));
    expect(long.attachments).toEqual([]);
    expect(long.problems).toEqual(["TLC July 2031 - Zero-Proof Home Bar - brand pitch.pdf: it ran to 2 pages", "TLC July 2031 - Zero-Proof Home Bar - internal one-pager.pdf: it ran to 2 pages"]);
    const none = await onePagerAttachments(env, ["tlce_pdf_guard"], async () => ({ pdfBase64: null, reason: "no browser" }));
    expect(none).toEqual({ attachments: [], problems: ["TLC July 2031 - Zero-Proof Home Bar - brand pitch.pdf: no browser", "TLC July 2031 - Zero-Proof Home Bar - internal one-pager.pdf: no browser"] });
    await env.WP_OS_DB.prepare("DELETE FROM tlc_event WHERE id = 'tlce_pdf_guard'").run();
  });
});
