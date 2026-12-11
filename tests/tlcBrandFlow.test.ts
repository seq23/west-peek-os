import { softMax } from "../scripts/validate/lib/soft-limit.mjs";
import { describe, expect, it } from "vitest";
import { BRAND_FLOW, FLOW_TEMPLATES, FOLLOW_UPS, fillTemplate, levelPicked, proposalLevelLines } from "../src/shared/tlc/brandFlow";
import { brandLevels, sponsorOf } from "../src/shared/tlc/pitch";
import { TLC_DRIP_DAYS, TLC_PLAYBOOK, TLC_PS_BY_STEP, TLC_SIGNATURE, dripEmail } from "../src/shared/tlc/learningClub";
import { samplesCoverEmail } from "../src/shared/tlc/samples";
import { BRAND_MAILING_ADDRESS } from "../src/shared/tlc/brandFooter";
import { BRAND_MUST_STAFF, CALL_ASK, MONEY_WORDS } from "../src/shared/tlc/brandReply";

/**
 * HER BRAND FLOW IS DATA THE CODE READS (owner, 26 Oct 2026; shared/tlc/brandFlow.ts, from her spec artifact v8).
 * A fake brand only: the real instance lives in production data.
 */
const SPONSOR = sponsorOf({ brand: "Vector Co", category: "Vector database" });
const FAKE = { hi: "Hi Sam,", brand: "Vector Co", topic: "Build Your Own AI Agent", segment: "Giving your agent a memory", arc: "a run that follows the arc of building an agent", level: "Presenting partner", times: "• Tuesday 10 Nov, 2:00pm", time: "Tuesday 10 Nov, 2:00pm", levels: proposalLevelLines(brandLevels(SPONSOR, "Build Your Own AI Agent")), series: "A series of six: the same per-event price for each club, as a founding partner. ", howMany: "", when: "March 2027 (dates flexible)", desk: "info@vector.example", part: "evening" };

describe("the five steps and the call branch, as the code reads them", () => {
  it("five steps; money first at step 4; three follow-ups, the first carrying the samples PDF, each short and saying something new", () => {
    expect(BRAND_FLOW.map((s) => [s.n, s.money])).toEqual([[1, "No"], [2, "No"], [3, "No"], [4, "First time"], [5, "Yes"]]);
    expect(BRAND_FLOW[1]!.attaches).toEqual(["the 3-page samples PDF"]);
    expect(fillTemplate("followUp", FAKE)).toMatch(/I've attached a short 3-page PDF built around Vector Co/);
    expect(fillTemplate("followUp", FAKE).split("\n").slice(2).join(" ").trim()).not.toBe("");
    expect(FOLLOW_UPS).toBe(3);
    expect(TLC_DRIP_DAYS.length).toBe(1 + FOLLOW_UPS);
    // Each follow-up is short (her word; the line and character counts are ours, so they only warn: no-petty-tests), shares no line with another, and never guilt-trips.
    const ups = (["followUp", "followUp2", "followUp3"] as const).map((n) => fillTemplate(n, FAKE));
    for (const t of ups) {
      softMax(t.split("\n").slice(2).length, 4, "follow-up lines after the greeting");
      softMax(t.split("\n").slice(2).join(" ").length, 360, "follow-up characters after the greeting");
      expect(t).not.toMatch(/just (?:checking|following|bumping|circling)|bump(?:ing)? this|did you (?:see|get|have a chance)|haven'?t heard|not heard back|still waiting|any update|as I mentioned|sorry to bother|resurface|top of your inbox|last chance/i);
    }
    const lines = ups.map((t) => t.split("\n").slice(2).filter(Boolean));
    for (let i = 0; i < lines.length; i++) for (let j = i + 1; j < lines.length; j++) expect(lines[i]!.filter((l) => lines[j]!.includes(l)), `${i} vs ${j}`).toEqual([]);
  });

  it("every template fills with a brand's words, and keeps her rules: no call ask, we host, no money before step 4", () => {
    for (const name of Object.keys(FLOW_TEMPLATES) as Array<keyof typeof FLOW_TEMPLATES>) {
      const text = fillTemplate(name, FAKE);
      expect(text, name).not.toMatch(/\{\w+\}/);
      expect(text, name).not.toMatch(BRAND_MUST_STAFF);
      if (name === "followUp" || name === "followUp2" || name === "followUp3" || name === "cover" || name === "sampleEvent") {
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

  it("the drip's follow-ups and the cover email ARE the templates; there is no fifth email", () => {
    const at = (step: number) => dripEmail({ step, brand: "Vector Co", contactName: "Sam Lee", topic: FAKE.topic, month: "2027-03", eventDate: "2027-03-18", why: null }).text;
    expect(at(1)).toBe([fillTemplate("followUp", FAKE), "", ...TLC_SIGNATURE, "", BRAND_MAILING_ADDRESS].join("\n"));
    expect(at(2)).toBe([fillTemplate("followUp2", FAKE), "", ...TLC_SIGNATURE, "", TLC_PS_BY_STEP[2], "", BRAND_MAILING_ADDRESS].join("\n"));
    expect(at(3)).toBe([fillTemplate("followUp3", FAKE), "", ...TLC_SIGNATURE, "", TLC_PS_BY_STEP[3], "", BRAND_MAILING_ADDRESS].join("\n"));
    expect(() => at(4)).toThrow(/DRIP_PAST_LAST_EMAIL/);
    // Emails 3 and 4 are in the playbook word for word, so changing them pauses sending until she approves.
    for (const n of ["followUp2", "followUp3"] as const) for (const line of fillTemplate(n, { hi: "", brand: "<brand>", topic: "<club topic>" }).split("\n").filter(Boolean)) {
      expect(TLC_PLAYBOOK.join("\n"), n).toContain(`"${line}"`);
    }
    // Each playbook line short enough for the paused-emails email to show whole (it cuts a line past 220).
    for (const l of TLC_PLAYBOOK.filter((x) => /^(Cadence|Emails 2|Each follow-up|A spam|Email [34])/.test(x))) expect(l.length, l).toBeLessThanOrEqual(220);
    expect(samplesCoverEmail({ brand: "Vector Co", contactName: "Sam Lee", topic: FAKE.topic, segmentTitle: FAKE.segment })).toBe(fillTemplate("cover", FAKE));
  });

  it("reads which level they picked, and only when they say they want it", () => {
    expect(levelPicked("Let's go with Presenting partner")).toBe("PRESENTING");
    expect(levelPicked("We'd like the Title partner level")).toBe("TITLE");
    expect(levelPicked("Partner works for us")).toBe("PARTNER");
    expect(levelPicked("We'd love to supply product in kind instead")).toBe("PRODUCT");
    expect(levelPicked("What does the Presenting partner include?")).toBeNull();
  });
});
