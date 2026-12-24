import { describe, expect, it } from "vitest";
import { BRAND_FLOW, FLOW_TEMPLATES, FOLLOW_UPS, fillTemplate, levelPicked, proposalLevelLines } from "../src/shared/tlc/brandFlow";
import { brandLevels, sponsorOf } from "../src/shared/tlc/pitch";
import { TLC_DRIP_DAYS, TLC_PLAYBOOK, TLC_SIGNATURE, dripEmail } from "../src/shared/tlc/learningClub";
import { samplesCoverEmail } from "../src/shared/tlc/samples";
import { BRAND_MAILING_ADDRESS } from "../src/shared/tlc/brandFooter";
import { BRAND_MUST_STAFF, CALL_ASK, MONEY_WORDS } from "../src/shared/tlc/brandReply";

/**
 * HER BRAND FLOW IS DATA THE CODE READS (owner, 26 Oct 2026; shared/tlc/brandFlow.ts, from her spec artifact v8).
 * A fake brand only: the real instance lives in production data.
 */
const SPONSOR = sponsorOf({ brand: "Vector Co", category: "Vector database" });
const FAKE = { hi: "Hi Sam,", brand: "Vector Co", topic: "Build Your Own AI Agent", segment: "Giving your agent a memory", arc: "a run that follows the arc of building an agent", level: "Presenting partner", times: "• Tuesday 10 Nov, 2:00pm", time: "Tuesday 10 Nov, 2:00pm", levels: proposalLevelLines(brandLevels(SPONSOR, 4321)), series: "A series of six: the same per-event price for each club, as a founding partner. ", howMany: "", when: "March 2027 (dates flexible)", desk: "info@vector.example", part: "evening" };

describe("the five steps and the call branch, as the code reads them", () => {
  it("five steps; money first at step 4; the silent follow-ups are retired, so no follow-up template exists", () => {
    expect(BRAND_FLOW.map((s) => [s.n, s.money])).toEqual([[1, "No"], [2, "No"], [3, "No"], [4, "First time"], [5, "Yes"]]);
    expect(BRAND_FLOW[1]!.attaches).toEqual([]);
    expect(Object.keys(FLOW_TEMPLATES).filter((n) => n.startsWith("followUp"))).toEqual([]);
    expect(TLC_DRIP_DAYS.length).toBe(1 + FOLLOW_UPS);
  });

  it("every template fills with a brand's words, and keeps her rules: no call ask, we host, no money before step 4", () => {
    for (const name of Object.keys(FLOW_TEMPLATES) as Array<keyof typeof FLOW_TEMPLATES>) {
      const text = fillTemplate(name, FAKE);
      expect(text, name).not.toMatch(/\{\w+\}/);
      expect(text, name).not.toMatch(BRAND_MUST_STAFF);
      if (name === "cover" || name === "sampleEvent") {
        expect(text, name).not.toMatch(MONEY_WORDS);
        expect(text, name).not.toMatch(CALL_ASK);
      }
    }
    // Step 4 is a short email that introduces the one-pager attached (owner, 16 Nov 2026): no amount in its words (the
    // prices are on the one-pager), no call ask, and it never assumes they remember our first email.
    const proposal = fillTemplate("proposal", FAKE);
    expect(proposal).toContain("Here is a one-pager that lays out a sample event we are planning, Build Your Own AI Agent: one hands-on evening in New York in March 2027 (dates flexible)");
    expect(proposal).toContain("It is part of The Learning Club, a series within West Peek Rooms");
    expect(proposal).not.toMatch(/\$\s?\d|benefit most|Title partner|in kind|Product partner|most brands choose/i);
    expect(proposal).not.toMatch(CALL_ASK);
    expect(fillTemplate("confirm", FAKE)).toContain("Attached are a one-page agreement and the invoice.");
    expect(() => fillTemplate("confirm", { hi: "Hi," })).toThrow(/needs \{brand\}/);
  });

  it("the drip writes email 1 only: every later step is refused, and the cover email IS the template", () => {
    const at = (step: number) => dripEmail({ step, brand: "Vector Co", contactName: "Sam Lee", topic: FAKE.topic, month: "2027-03", eventDate: "2027-03-18" }).text;
    expect(at(0)).toContain(TLC_SIGNATURE[0]!);
    expect(at(0)).toContain(BRAND_MAILING_ADDRESS);
    for (const step of [1, 2, 3, 4]) expect(() => at(step), `step ${step}`).toThrow(/DRIP_PAST_LAST_EMAIL/);
    // Each playbook line short enough for the paused-emails email to show whole (it cuts a line past 220).
    for (const l of TLC_PLAYBOOK.filter((x) => /^(Cadence|Emails 2|Each follow-up|A spam|Email [34])/.test(x))) expect(l.length, l).toBeLessThanOrEqual(220);
    expect(samplesCoverEmail({ brand: "Vector Co", contactName: "Sam Lee", topic: FAKE.topic, segmentTitle: FAKE.segment })).toBe(fillTemplate("cover", FAKE));
  });

  it("reads the one level, Title sponsor, and only when they say they want it", () => {
    expect(levelPicked("Let's go with the Title sponsor")).toBe("TITLE");
    expect(levelPicked("We'd like the Title sponsor")).toBe("TITLE");
    // The old levels are gone (owner, 24 Dec 2026): naming one is a question for a person, never an agreement.
    expect(levelPicked("Let's go with Presenting partner")).toBeNull();
    expect(levelPicked("Partner works for us")).toBeNull();
    expect(levelPicked("We'd love to supply product in kind instead")).toBeNull();
    expect(levelPicked("What does the Title sponsor include?")).toBeNull();
  });
});
