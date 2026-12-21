import { describe, expect, it } from "vitest";
import {
  buildResearchTask, buildWriterPrompt, buildEmail, buildGraderPrompt, parseGrade, parseResearch, nextStep, wordFallback, windowFor,
  GRADER_QUESTIONS, EMAIL_WORDS_MAX, wordCount, MAX_REPAIRS, safeTopic, buildVerifyTasks, parseVerify, claimsForWriter, faultsHeader, TRUST_QUESTIONS,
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
  it("the market's own \"Fund I to III\" is not our fund; our Fund I beside money words still is", () => {
    expect(wordFallback("LPs back Fund I to III managers with less than $1bn in fund size.").offer).toEqual([]);
    expect(wordFallback("Emerging means a Fund I or II under a $250M close.").offer).toEqual([]);
    for (const ours of ["Fund I has a target close next year", "Our Fund I size is set", "Fund I and its fee"]) expect(wordFallback(ours).offer.length, ours).toBeGreaterThan(0);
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
  it("asks every question, and is given the facts, the findings, today, the headline and the line to say", () => {
    const p = buildGraderPrompt({ kind: "weekly", lens: "walker", draft: "DRAFT-BODY", headline: "HEAD-LINE", oneThing: "SAY-THIS", context: "FACT-BLOCK", findings: "FINDING-ROWS", today: "2026-12-21" });
    for (const q of GRADER_QUESTIONS) expect(p).toContain(q);
    for (const given of ["DRAFT-BODY", "HEAD-LINE", "SAY-THIS", "FACT-BLOCK", "FINDING-ROWS", "2026-12-21", `${GRADER_QUESTIONS.length} items`]) expect(p).toContain(given);
  });
});

describe("nothing the partner reads rests on an unchecked item (expert read, 21 Dec 2026)", () => {
  const claim = (n: number) => ({ rank: n, claim: `Claim ${n}`, figure: `${n}%`, figure_kind: "actual", figure_date: "2026-11", covers: "US venture, growth and buyout funds", published: "2026-12-01", source_title: `S${n}`, source_url: `https://x.example/${n}` });
  const claims = Array.from({ length: 12 }, (_, i) => claim(i + 1));
  it("checks all twelve claims in two tasks, keeps their own numbers, and looks again for every gap once", () => {
    const tasks = buildVerifyTasks(claims, ["gap one", "gap two", "gap three"], "2026-12-21");
    expect(tasks).toHaveLength(2);
    for (const c of claims) expect(tasks.filter((t) => t.includes(`PAGE: ${c.source_url}\n`))).toHaveLength(1);
    expect(tasks[1]).toContain("7. CLAIM: Claim 7");
    for (const g of ["G1. gap one", "G2. gap two", "G3. gap three"]) expect(tasks.filter((t) => t.includes(g))).toHaveLength(1);
    for (const t of tasks) { expect(t).toContain("Today is 2026-12-21"); expect(t.length).toBeLessThanOrEqual(8000); }
  });
  it("public fund news in ordinary market words is still checked, never silently skipped", () => {
    const market = [{ ...claim(1), claim: "The median US venture fund size fell to $10M" }, { ...claim(2), claim: "Seed pre-money values rose" }];
    expect(buildVerifyTasks(market, ["Carta's pre-money story would not open"])).toHaveLength(1);
  });
  it("keeps an answer only when it names an opened page, and carries where a date stands today", () => {
    const out = parseVerify(JSON.stringify({ checks: [{ n: 7, verdict: "confirmed", page_says: "yes", now: "Comments closed 7 Dec 2026" }], gaps: [{ g: 1, found: true, answer: "Published 6 Oct 2026", published: "2026-10-06", source_title: "T", source_url: "https://x.example/r" }, { g: 2, found: true, answer: "no page", published: "2026-10-06", source_url: "" }] }))!;
    expect(out.gaps.map((g) => g.g)).toEqual([1]);
    const { used, unverified } = claimsForWriter(claims, out.checks);
    expect(used).toHaveLength(1);
    expect(used[0]).toContain("WHERE IT STANDS TODAY: Comments closed 7 Dec 2026");
    expect(used[0]).toContain("covers US venture, growth and buyout funds");
    expect(unverified).toHaveLength(11);
  });
  it("a gap the second look settled becomes a finding and leaves the not-verified list", () => {
    const w = buildWriterPrompt({ kind: "weekly", lens: "wren", window: windowFor("weekly"), claims, verdicts: [{ n: 1, verdict: "confirmed" }], couldNotVerify: ["gap one", "gap two"], gaps: [{ g: 1, answer: "SETTLED-ANSWER", published: "2026-10-06", source_title: "T", source_url: "https://x.example/r" }], context: "facts", today: "2026-12-21" })!;
    const findings = w.split("<<<FINDINGS")[1]!.split("FINDINGS>>>")[0]!; const open = w.split("<<<NOT_VERIFIED")[1]!.split("NOT_VERIFIED>>>")[0]!;
    expect(findings).toContain("SETTLED-ANSWER");
    expect(findings).not.toContain("Claim 2");
    expect(open).toContain("gap two");
    expect(open).not.toContain("gap one");
    expect(w).toContain("Today is 2026-12-21");
  });
  it("shows a partner only a fault that could mislead, in the grader's own words and never the question", () => {
    expect(faultsHeader([{ q: 8, fault: "Item 3 repeats item 1." }])).toBe("");
    const top = faultsHeader([{ q: 8, fault: "Item 3 repeats item 1." }, { q: 3, fault: "The 9.8% figure has no date" }]);
    expect(top).toContain("The 9.8% figure has no date.");
    expect(top).not.toContain("repeats");
    for (const q of TRUST_QUESTIONS) expect(top).not.toContain(GRADER_QUESTIONS[q - 1]!.slice(0, 30));
  });
});

describe("window and email", () => {
  it("weekly window ends yesterday and spans 7 days", () => {
    const w = windowFor("weekly", new Date("2026-12-21T15:00:00Z"));
    expect(w.end).toBe("2026-12-20");
    expect(w.start).toBe("2026-12-14");
  });
  it("a topic is researched through the partner's lens, not every market (TEST 3 on 21 Dec came back as bond buybacks)", () => {
    const w = windowFor("topic", new Date("2026-12-21T20:00:00Z"), "tender offers this week");
    const wren = buildResearchTask({ kind: "topic", lens: "wren", topic: "tender offers this week", window: w })!;
    expect(wren).toMatch(/startup employee tenders/);
    expect(wren).toMatch(/never fills the list/);
    expect(buildResearchTask({ kind: "topic", lens: "walker", topic: "sponsorship deals", window: w })!).toMatch(/sponsorship/);
    expect(buildResearchTask({ kind: "weekly", lens: "wren", window: windowFor("weekly") })!).not.toMatch(/never fills the list/);
  });
  it("a topic that names its time is searched over that time, today included (Wren's 21 Dec test asked for \"this week\")", () => {
    const now = new Date("2026-12-21T20:21:00Z");
    expect(windowFor("topic", now, "tender offers this week")).toMatchObject({ start: "2026-12-15", end: "2026-12-21" });
    expect(windowFor("topic", now, "secondaries news today")).toMatchObject({ start: "2026-12-21", end: "2026-12-21" });
    expect(windowFor("topic", now, "venture debt this month")).toMatchObject({ start: "2026-11-22", end: "2026-12-21" });
    expect(windowFor("topic", now, "tender offers")).toMatchObject({ start: "2026-09-22", end: "2026-12-20" });
    expect(windowFor("weekly", now, "this week")).toMatchObject({ start: "2026-12-14", end: "2026-12-20" });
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

describe("what the first rehearsal got wrong (21 Dec 2026)", () => {
  const ask = (context: string, kind: "topic" | "weekly" = "topic") => String(buildWriterPrompt({ kind, lens: "wren", topic: "tender offers this week", window: windowFor(kind), context,
    claims: [{ rank: 1, claim: "c", figure: "1%", figure_kind: "actual", source_title: "s", source_url: "https://example.com/a", published: "2026-12-16" }] as never, verdicts: [{ n: 1, verdict: "confirmed" }], couldNotVerify: [] } as never));
  it("with no fund facts the writer is told never to imply a raise; with them it writes about the fund", () => {
    expect(ask("THE COMMUNITY\nCompany: Rooms")).toMatch(/Never say or imply a raise is under way/);
    expect(ask("THE COMMUNITY\nx\n\nTHE FUND (internal)\ny")).not.toMatch(/Never say or imply a raise/);
  });
  it("a topic that names a time leads with that time", () => {
    expect(ask("THE COMMUNITY\nx")).toMatch(/names a time/);
    expect(ask("THE COMMUNITY\nx", "weekly")).not.toMatch(/names a time/);
  });
  it("the writer and the grader both hold the lead to the partner's focus (TEST 4 on 21 Dec led with a credit fund's buyback)", () => {
    expect(ask("THE COMMUNITY\nx")).toMatch(/startup employee tenders[\s\S]*never leads/);
    const g = buildGraderPrompt({ kind: "topic", lens: "wren", draft: "d", headline: "h", oneThing: "o", context: "c", findings: "f", today: "2026-12-21" });
    expect(g).toMatch(/FOCUS: venture-backed private companies/);
    expect(GRADER_QUESTIONS.some((q) => /never leading/.test(q))).toBe(true);
  });
});
