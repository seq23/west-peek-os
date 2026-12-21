import { describe, expect, it } from "vitest";
import {
  buildResearchTask, buildWriterPrompt, buildEmail, buildGraderPrompt, parseGrade, parseResearch, nextStep, wordFallback, windowFor,
  GRADER_QUESTIONS, EMAIL_WORDS_MAX, wordCount, MAX_REPAIRS, safeTopic,
} from "../src/shared/briefings/briefingRules.mjs";

const passAll = () => ({
  answers: GRADER_QUESTIONS.map((_, i) => ({ q: i + 1, pass: true, fault: "" })),
  barred: { hit: false, why: "" }, offer: { hit: false, why: "" },
});

describe("research task is built by code with no private text", () => {
  const window = windowFor("weekly", new Date("2026-12-21T15:00:00Z"));
  it("builds from topic, window and sources only", () => {
    const task = buildResearchTask({ kind: "topic", lens: "wren", topic: "how emerging managers are raising first funds right now", window })!;
    expect(task).toContain("emerging managers");
    expect(task).toContain(window.start);
  });
  it("refuses a topic that carries a committed LP marker or fund figure", () => {
    expect(buildResearchTask({ kind: "topic", lens: "wren", topic: "our $50 million Fund I LP commitments", window })).toBeNull();
  });
  it("refuses an empty topic", () => {
    expect(safeTopic("")).toBeNull();
  });
});

describe("grader fails closed", () => {
  it("malformed answers are not a grade", () => {
    expect(parseGrade("not json")).toBeNull();
    expect(parseGrade(JSON.stringify({ answers: [] }))).toBeNull();
  });
  it("a draft with a failed question repairs, then ships with faults after the last repair", () => {
    const g = passAll(); g.answers[2] = { q: 3, pass: false, fault: "undated figure" };
    expect(nextStep(g, "clean text", 0)).toBe("repair");
    expect(nextStep(g, "clean text", MAX_REPAIRS)).toBe("ship_with_faults");
  });
  it("barred topic is cut, never shipped, even at the last repair", () => {
    const g = passAll(); g.barred = { hit: true, why: "astrology" };
    expect(nextStep(g, "clean text", MAX_REPAIRS)).toBe("cut");
  });
  it("offer language is cut, never shipped", () => {
    const g = passAll(); g.offer = { hit: true, why: "offer" };
    expect(nextStep(g, "clean text", MAX_REPAIRS)).toBe("cut");
  });
  it("the word fallback catches what a lying grader passed", () => {
    expect(wordFallback("Mercury retrograde will shape the quarter").barred.length).toBeGreaterThan(0);
    expect(nextStep(passAll(), "Mercury retrograde will shape the quarter", MAX_REPAIRS)).not.toBe("ship");
  });
  it("a clean, fully passed draft ships", () => {
    expect(nextStep(passAll(), "Plain text about fund markets.", 0)).toBe("ship");
  });
});

describe("research parse drops claims without a date or an opened source", () => {
  it("drops undated and unopened claims", () => {
    const good = { rank: 1, claim: "x", figure: "5", figure_kind: "actual", figure_date: "2026-12-01", published: "2026-12-02", source_title: "t", source_url: "https://example.com/a", opened: true };
    const out = parseResearch(JSON.stringify({ claims: [good, { ...good, rank: 2, opened: false }, { ...good, rank: 3, published: "" }, { ...good, rank: 4, source_url: "http://x" }], could_not_verify: [], searched_to: "2026-12-20" }))!;
    expect(out.claims.map((c) => c.rank)).toEqual([1]);
    expect(out.dropped).toBe(3);
  });
});

describe("the grader prompt", () => {
  it("never asks the grader about something it is not given (the announcing email is checked in code, not by the grader)", () => {
    for (const q of GRADER_QUESTIONS) expect(q).not.toMatch(/announc|button|email/i);
  });
  it("tells the writer to keep every West Peek point tied to a finding, and out of fund status and internal records", () => {
    const w = buildWriterPrompt({ kind: "weekly", lens: "wren", window: { start: "2026-12-01", end: "2026-12-08", cutoff: "c" }, claims: [{ rank: 1, claim: "c", figure: "1%", figure_kind: "actual", figure_date: "2026-11", published: "2026-12-01", source_title: "t", source_url: "https://x.example/a" }], verdicts: [], couldNotVerify: [], context: "facts" })!;
    expect(w).toMatch(/follow from a finding/);
    expect(w).toMatch(/never describe how the fund is or is not offered/);
    expect(w).toMatch(/never mention a memory record, slug, field/);
  });
  it("carries all 11 questions and the draft", () => {
    expect(GRADER_QUESTIONS).toHaveLength(11);
    const p = buildGraderPrompt({ kind: "weekly", lens: "walker", draft: "DRAFT-BODY" });
    expect(p).toContain("DRAFT-BODY");
  });
});

describe("window and email", () => {
  it("weekly window ends yesterday and spans 7 days", () => {
    const w = windowFor("weekly", new Date("2026-12-21T15:00:00Z"));
    expect(w.end).toBe("2026-12-20");
    expect(w.start).toBe("2026-12-14");
  });
  it("email greets by name with a lower-case sentence, and without a name starts a capital one", () => {
    const base = { chief: "wren", kind: "weekly" as const, headline: "h", oneThing: "o", url: "https://os.joinwestpeek.com/#/briefing/abc" };
    expect(buildEmail({ ...base, partnerFirstName: "Sam" })!.text.startsWith("Sam, your weekly briefing is written.")).toBe(true);
    expect(buildEmail({ ...base, kind: "topic", partnerFirstName: "Sam" })!.text.startsWith("Sam, your briefing is written.")).toBe(true);
    expect(buildEmail(base as never)!.text.startsWith("Your weekly briefing is written.")).toBe(true);
  });
  it("email is short, one button, and refuses a missing url", () => {
    const e = buildEmail({ chief: "wren", kind: "weekly", headline: "Fund raising slows", oneThing: "Ask one sponsor.", url: "https://os.joinwestpeek.com/#/briefing/abc", partnerFirstName: "Sam" })!;
    expect(wordCount(e.text)).toBeLessThanOrEqual(EMAIL_WORDS_MAX);
    expect((e.html.match(/<a /g) ?? []).length).toBe(1);
    expect(buildEmail({ chief: "wren", kind: "weekly", headline: "x", url: "" })).toBeNull();
  });
});
