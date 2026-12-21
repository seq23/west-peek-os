// The Mac side of on-demand briefings (scripts/chiefs/briefing.mjs, briefing-context.mjs) and its wiring into the chief session.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { runBriefing, settleBriefings } from "../scripts/chiefs/briefing.mjs";
import { readWorkerAnswer } from "../scripts/chiefs/worker.mjs";
import { briefingContextFrom, scrubLine } from "../scripts/chiefs/briefing-context.mjs";
import { run } from "../scripts/duties/partner-session.mjs";
import { GRADER_QUESTIONS, buildResearchTask, windowFor } from "../src/shared/briefings/briefingRules.mjs";

const SENTINEL = "ZEBRA-SENTINEL-CONTEXT";
const window = windowFor("topic", new Date("2026-12-21T15:00:00Z"));
const task = buildResearchTask({ kind: "topic", lens: "wren", topic: "how emerging managers are raising first funds", window })!;
const claim = (n: number) => ({ rank: n, claim: `Claim ${n} about first-time fund raising`, figure: `${n}0%`, figure_kind: "actual", figure_date: "2026-11", published: "2026-12-01", source_title: `Source ${n}`, source_url: `https://example.org/${n}`, opened: true });
const research = JSON.stringify({ claims: [1, 2, 3, 4, 5, 6].map(claim), could_not_verify: ["one thing"], searched_to: "2026-12-20" });
const verify = JSON.stringify({ checks: [1, 2, 3, 4, 5, 6].map((n) => ({ n, verdict: "confirmed", page_says: "yes" })) });
const body = `## What this means for West Peek\n${"A line true only of West Peek. ".repeat(12)}\n## What changed\nx\n## What could not be verified\nnothing`;
const draft = `HEADLINE: First-time managers are raising slower\nONE_THING: Say the median close is longer\n===\n${body}`;
const pass = JSON.stringify({ answers: GRADER_QUESTIONS.map((_, i) => ({ q: i + 1, pass: true, fault: "" })), barred: { hit: false, why: "" }, offer: { hit: false, why: "" } });
const failing = (q: number[], barred = false) => JSON.stringify({ answers: GRADER_QUESTIONS.map((_, i) => ({ q: i + 1, pass: !q.includes(i + 1), fault: q.includes(i + 1) ? "fault here" : "" })), barred: { hit: barred, why: barred ? "touches a barred subject" : "" }, offer: { hit: false, why: "" } });

function rig(over: { answers?: string[]; write?: (p: string) => Promise<string | null>; grade?: (p: string) => Promise<string | null>; context?: () => string | null } = {}) {
  const steps: { op: string; extra: Record<string, unknown> }[] = [];
  const started: string[] = [];
  const answers = [...(over.answers ?? [research, verify])];
  const writerPrompts: string[] = [];
  const deps = {
    signal: new AbortController().signal,
    step: vi.fn(async (op: string, extra: Record<string, unknown> = {}) => { steps.push({ op, extra }); return op === "params" ? { ok: true, kind: "topic", lens: "wren", topic: "how emerging managers are raising first funds", window, task, last_issue: null } : { ok: true }; }),
    newWorker: () => ({
      start: async (a: { task: string }) => { started.push(a.task); return { ok: true, id: `w${started.length}` }; },
      result: async () => { const a = answers.shift(); return a === undefined ? { status: "failed", reason: "the helper wrote no answer" } : { status: "done", answer: a }; },
      close: async () => undefined,
    }),
    write: over.write ?? (async (p: string) => { writerPrompts.push(p); return draft; }),
    grade: over.grade ?? (async () => pass),
    context: over.context ?? (() => `${SENTINEL} West Peek hosts Rooms for founders.`),
  };
  return { deps, steps, started, writerPrompts };
}
const ops = (r: { steps: { op: string }[] }) => r.steps.map((s) => s.op);

describe("briefing pipeline (the Mac side)", () => {
  it("delivers once, and the web research task is exactly the Worker-built task with no West Peek fact in it", async () => {
    const r = rig();
    const out = await runBriefing("brf_x", r.deps);
    expect(out.outcome).toBe("delivered");
    expect(r.started[0]).toBe(task);
    expect(r.started.join("\n")).not.toContain(SENTINEL);
    expect(r.writerPrompts[0]).toContain(SENTINEL);
    expect(ops(r).filter((o) => o === "deliver")).toHaveLength(1);
    expect(r.steps.find((s) => s.op === "deliver")!.extra).toMatchObject({ repairs: 0, faults: [] });
  });

  it("a research outage ends in a named failure, never a delivery", async () => {
    const r = rig({ answers: [] });
    const out = await runBriefing("brf_x", r.deps);
    expect(out.outcome).toBe("failed");
    expect(ops(r)).toContain("fail");
    expect(ops(r)).not.toContain("deliver");
    expect(String(r.steps.find((s) => s.op === "fail")!.extra.reason)).toMatch(/web research did not finish/);
  });

  it("too few readable sources is a named failure", async () => {
    const r = rig({ answers: [JSON.stringify({ claims: [claim(1)], could_not_verify: [] })] });
    expect((await runBriefing("brf_x", r.deps)).outcome).toBe("failed");
    expect(ops(r)).not.toContain("deliver");
  });

  it("a verification outage is a named failure: nothing is written from findings nobody checked", async () => {
    const r = rig({ answers: [research] });
    expect((await runBriefing("brf_x", r.deps)).outcome).toBe("failed");
    expect(ops(r)).not.toContain("deliver");
    expect(String(r.steps.find((s) => s.op === "fail")!.extra.reason)).toMatch(/checked against their own pages/);
  });

  it("when half the checks are lost it still writes, and the unchecked claims go to the writer as not verified", async () => {
    const eight = JSON.stringify({ claims: [1, 2, 3, 4, 5, 6, 7, 8].map(claim), could_not_verify: [] });
    const r = rig({ answers: [eight, verify] });
    expect((await runBriefing("brf_x", r.deps)).outcome).toBe("delivered");
    const unverified = r.writerPrompts[0]!.split("<<<NOT_VERIFIED")[1]!;
    expect(unverified).toContain("the check did not run");
    expect(r.writerPrompts[0]!.split("<<<FINDINGS")[1]!.split("FINDINGS>>>")[0]).not.toContain("Claim 7 about");
  });

  it("the grader reads the same facts the writer had, so an untrue line about West Peek can be caught", async () => {
    const seen: string[] = [];
    const r = rig({ grade: async (p) => { seen.push(p); return pass; } });
    await runBriefing("brf_x", r.deps);
    expect(seen[0]).toContain(SENTINEL);
    expect(seen[0]).toContain("Claim 1 about");
    expect(seen[0]).toContain("Say the median close is longer");
  });

  it("a headline too long for a phone goes back to the writer even when the grader passes it", async () => {
    const prompts: string[] = [];
    const long = draft.replace("First-time managers are raising slower", "First-time managers are raising slower ".repeat(5).trim());
    const r = rig({ write: async (p) => { prompts.push(p); return prompts.length === 1 ? long : draft; } });
    expect(await runBriefing("brf_x", r.deps)).toMatchObject({ outcome: "delivered", repairs: 1, faults: 0 });
    expect(prompts[1]).toContain("cut it to 12 words");
  });

  it("an unreadable brain fails by name instead of writing a generic note", async () => {
    const r = rig({ context: () => null });
    const out = await runBriefing("brf_x", r.deps);
    expect(out.outcome).toBe("failed");
    expect(String(out.reason)).toMatch(/West Peek's own facts/);
    expect(r.started).toEqual([]); // stopped before any research was paid for
    expect(ops(r)).not.toContain("deliver");
  });

  it("an unreadable grade is never treated as a pass", async () => {
    const r = rig({ grade: async () => "looks fine to me" });
    expect((await runBriefing("brf_x", r.deps)).outcome).toBe("failed");
    expect(ops(r)).not.toContain("deliver");
  });

  it("a writer that gives nothing ends in a named failure", async () => {
    const a = rig({ write: async () => null });
    expect((await runBriefing("brf_x", a.deps)).outcome).toBe("failed");
    expect(ops(a)).not.toContain("deliver");
  });

  it("repairs start from the draft, run at most three times, then ship with the faults named", async () => {
    const prompts: string[] = [];
    const r = rig({ write: async (p) => { prompts.push(p); return draft; }, grade: async () => failing([3]) });
    const out = await runBriefing("brf_x", r.deps);
    expect(out).toMatchObject({ outcome: "delivered", repairs: 3, faults: 1 });
    expect(prompts).toHaveLength(4);
    expect(prompts[1]).toContain("REPAIR");
    expect(prompts[1]).toContain(body.slice(0, 60));
    expect(r.steps.find((s) => s.op === "deliver")!.extra.faults).toEqual([{ q: 3, fault: "fault here" }]);
  });

  it("a draft the grader says is barred is repaired, then cut after three tries: never delivered", async () => {
    const r = rig({ grade: async () => failing([], true) });
    const out = await runBriefing("brf_x", r.deps);
    expect(out.outcome).toBe("failed");
    expect(ops(r)).not.toContain("deliver");
    expect(String(r.steps.find((s) => s.op === "fail")!.extra.reason)).toMatch(/cut/);
  });

  it("a draft with barred words is cut even when the grader passes it", async () => {
    const r = rig({ write: async () => draft.replace("A line", "Mercury retrograde means a line") });
    expect((await runBriefing("brf_x", r.deps)).outcome).toBe("failed");
    expect(ops(r)).not.toContain("deliver");
  });

  it("the word stop tells the writer which words it saw, so the repair is not blind", async () => {
    const prompts: string[] = [];
    const r = rig({ write: async (p) => { prompts.push(p); return prompts.length === 1 ? draft.replace("A line", "Mercury retrograde means a line") : draft; } });
    expect(await runBriefing("brf_x", r.deps)).toMatchObject({ outcome: "delivered", repairs: 1 });
    expect(prompts[1]).toContain('the words "retrograde"');
  });

  it("a Worker that refuses the delivery turns into a named failure", async () => {
    const r = rig();
    const step = r.deps.step;
    r.deps.step = vi.fn(async (op: string, extra: Record<string, unknown> = {}) => op === "deliver" ? { ok: false, code: "OFFER_LANGUAGE" } : step(op, extra));
    expect((await runBriefing("brf_x", r.deps)).outcome).toBe("failed");
    expect(ops(r)).toContain("fail");
  });

  it("a closed request stops without a second email", async () => {
    const r = rig();
    r.deps.step = vi.fn(async () => ({ ok: false, code: "BRIEFING_CLOSED" }));
    expect((await runBriefing("brf_x", r.deps)).outcome).toBe("closed");
  });
});

describe("what the writer may know about West Peek", () => {
  const section = (title: string, lines: string[]) => `## ${title}\n${lines.join("\n")}\n`;
  const brain = (extra: string[] = []) => [section("Company", ["- **What:** A community and a venture fund tooling team that hosts Rooms for founders and operators in New York every month, with warm hosts."]),
    section("Priorities", ["- Sponsors for the next three Rooms, and a calmer onboarding for new members who join through the site.", ...extra]),
    section("Voice", ["- **Tone:** warm, plain, confident. We bring people into the room and say what we know."])].join("\n");

  it("keeps the facts and drops confidential spans, money, fund terms and brokerage lines", () => {
    const c = briefingContextFrom([["A", brain(["- <!-- confidential -->SECRET-PRIVATE-FACT<!-- /confidential -->", "- The goal is a $30M Fund I with 2% fee", "- Brokerage comes first when time is short", "- Fund I is the main thing we talk about", "- Say about 5,000 members"])], ["B", brain()]])!;
    expect(c).toContain("warm, plain, confident");
    expect(c).toContain("about 5,000 members");
    expect(c).toContain("the fund is the main thing we talk about");
    for (const bad of ["SECRET-PRIVATE-FACT", "$30M", "Fund I", "Brokerage", "2%"]) expect(c).not.toContain(bad);
  });

  it("keeps a true fact about the fund and cuts only the money, close, terms and private part of the line", () => {
    expect(scrubLine("- **What we sell:** an earliest-stage venture fund, Fund I, being raised.")).toBe("**What we sell:** an earliest-stage venture fund, the fund, being raised.");
    expect(scrubLine("- **Started:** the fund not launched yet (first close targeted mid-2027).")).toBe("**Started:** the fund not launched yet.");
    expect(scrubLine("1. **Fund I**: deck review, strategy redesign, first close date recorded.")).toBe("1. **the fund**: deck review, strategy redesign");
    expect(scrubLine("- A drip to family offices and foundations, target $30M, then more")).toBe("A drip to family offices and foundations");
    for (const gone of ["- $30M is the goal", "- Fund I terms and timeline absent", "- Our projected IRR is strong", "- Boss OS runs the outreach"]) expect(scrubLine(gone)).toBe("");
  });

  it("is null when a section is missing or the file is empty", () => {
    expect(briefingContextFrom([["A", "## Company\nx"], ["B", brain()]])).toBeNull();
    expect(briefingContextFrom([["A", ""], ["B", brain()]])).toBeNull();
  });
});

describe("on a machine with no brains (the GitHub runner, where Wren failed on 21 Dec 2026)", () => {
  const session = async (context: Record<string, unknown>) => {
    const jobDir = await mkdtemp(join(tmpdir(), "chief-briefing-facts-"));
    const prompts: string[] = [];
    const r = rig({ write: async (p) => { prompts.push(p); return draft; } });
    const workspace = vi.fn(async (tool: string, rawArgs: unknown) => {
      const args = rawArgs as Record<string, unknown>;
      if (tool === "briefing") return { ok: true, status: "started", id: "brf_11111111-1111-1111-1111-111111111111", minutes: 20 };
      if (tool === "briefing_pipeline") return args.op === "context" ? context : r.deps.step(String(args.op), args);
      return { ok: true, sites: [] };
    });
    try {
      await run({ phase: "SESSION", employee: { name: "Wren" }, card: { id: "wc_fixture" } }, { jobDir, workspace }, {
        worker: { localFacts: () => null, briefing: { newWorker: r.deps.newWorker, write: r.deps.write, grade: r.deps.grade } },
        runClaude: async ({ socket, resultPath }: { socket?: string; resultPath: string }) => {
          const client = new Client({ name: "chief-test", version: "1.0.0" });
          await client.connect(new StdioClientTransport({ command: process.execPath, args: [fileURLToPath(new URL("../scripts/chiefs/workspace-mcp.mjs", import.meta.url)), String(socket)], stderr: "pipe" }));
          await client.callTool({ name: "briefing", arguments: { kind: "topic", topic: "how emerging managers are raising first funds" } });
          await client.close();
          await writeFile(resultPath, JSON.stringify({ status: "ok", reply: "Started.", asks: [{ words: "Briefing", status: "DONE" }] }));
          return { code: 0, out: "", err: "" };
        },
      });
    } finally { await rm(jobDir, { recursive: true, force: true }); }
    return { r, prompts };
  };
  it("the writer gets the live site's facts, and the research never does", async () => {
    const { r, prompts } = await session({ ok: true, context: "LIVE-FACTS West Peek hosts Rooms." });
    expect(prompts[0]).toContain("LIVE-FACTS");
    expect(r.started.join("\n")).not.toContain("LIVE-FACTS");
    expect(ops(r)).toContain("deliver");
  });
  it("no facts anywhere is a named failure, never a briefing without them", async () => {
    const { r } = await session({ ok: false, code: "FACTS_UNREADABLE" });
    expect(ops(r)).toContain("fail");
    expect(ops(r)).not.toContain("deliver");
  });
});

describe("the briefing survives the end of the chief's turn", () => {
  it("run() starts it from the chief's tool call, lets the turn end, then finishes the pipeline before closing", async () => {
    const jobDir = await mkdtemp(join(tmpdir(), "chief-briefing-"));
    const job = { phase: "SESSION", employee: { name: "Wren" }, card: { id: "wc_fixture" } };
    const r = rig();
    const order: string[] = [];
    const workspace = vi.fn(async (tool: string, rawArgs: unknown) => {
      const args = rawArgs as Record<string, unknown>;
      if (tool === "briefing") return { ok: true, status: "started", id: "brf_11111111-1111-1111-1111-111111111111", minutes: 20 };
      if (tool === "briefing_pipeline") { order.push(`pipeline:${String(args.op)}`); return r.deps.step(String(args.op), args); }
      return { ok: true, sites: [] };
    });
    try {
      const result = await run(job, { jobDir, workspace }, {
        worker: { briefing: { newWorker: r.deps.newWorker, write: r.deps.write, grade: r.deps.grade, context: r.deps.context } },
        runClaude: async ({ socket, resultPath }: { socket?: string; resultPath: string }) => {
          const client = new Client({ name: "chief-test", version: "1.0.0" });
          await client.connect(new StdioClientTransport({ command: process.execPath, args: [fileURLToPath(new URL("../scripts/chiefs/workspace-mcp.mjs", import.meta.url)), String(socket)], stderr: "pipe" }));
          const started = await client.callTool({ name: "briefing", arguments: { kind: "topic", topic: "how emerging managers are raising first funds" } });
          expect(JSON.stringify(started)).toContain("started");
          await client.close();
          await writeFile(resultPath, JSON.stringify({ status: "ok", reply: "Started; about 20 minutes.", asks: [{ words: "Briefing", status: "DONE" }] }));
          order.push("chief turn ended");
          return { code: 0, out: "", err: "" };
        },
      });
      expect(result.status).toBe("ok");
      expect(order[0]).toBe("chief turn ended");
      expect(order).toContain("pipeline:deliver");
      expect(r.started[0]).toBe(task);
      expect((result as { reply?: string }).reply).toMatch(/is written/);
    } finally {
      await rm(jobDir, { recursive: true, force: true });
    }
  });

  it("the chief's own model cannot call the pipeline's door", () => {
    const mcp = readFileSync(fileURLToPath(new URL("../scripts/chiefs/workspace-mcp.mjs", import.meta.url)), "utf8");
    expect(mcp).not.toMatch(/briefing_pipeline/);
    expect(mcp).toMatch(/"briefing"/);
  });
});

describe("a check that did not run is asked again, and the chief's reply says how the briefing really ended", () => {
  it("reads a helper answer written as an object, not text (it used to be thrown away as empty)", () => {
    const answer = readWorkerAnswer(JSON.stringify({ status: "ok", answer: JSON.parse(verify) }));
    expect(answer.status).toBe("done");
    expect(JSON.parse((answer as { answer: string }).answer).checks).toHaveLength(6);
    expect(readWorkerAnswer(JSON.stringify({ status: "ok", answer: {} })).status).toBe("failed");
  });

  it("asks once more when a check comes back unreadable, says why in the log, and then delivers", async () => {
    const r = rig({ answers: [research, "I could not do that", verify] });
    const lines: string[] = [];
    expect((await runBriefing("brf_x", { ...r.deps, log: (l: string) => lines.push(l) })).outcome).toBe("delivered");
    expect(lines.join("\n")).toMatch(/check 1, try 1: .*not in the agreed shape/);
    expect(lines.join("\n")).toMatch(/6 confirmed/);
  });

  it("names the count of each verdict when too few findings stand", async () => {
    const none = JSON.stringify({ checks: [1, 2, 3, 4, 5, 6].map((n) => ({ n, verdict: "unopenable", page_says: "" })) });
    const r = rig({ answers: [research, none] });
    expect((await runBriefing("brf_x", r.deps)).reason).toMatch(/0 of 6 could be used.*6 would not open/);
  });

  const started = { status: "ok", reply: "Started; about 20 minutes.", asks: [{ words: "Brief me on tenders", status: "DONE" }] };
  it("a failed briefing is not done, and the reply says so with the reason", () => {
    const s = settleBriefings(started, [{ outcome: "failed", reason: "the web research did not finish" }]);
    expect(s.asks[0]!.status).toBe("NOT_DONE");
    expect(s.reply).toMatch(/not done: the web research did not finish/);
    expect(s.reply).not.toMatch(/Started/);
  });

  it("another ask in the same email keeps its own status and its own words", () => {
    const s = settleBriefings({ status: "ok", reply: "Sent the note.", asks: [{ words: "Send the note", status: "DONE" }, { words: "The tender one", status: "DONE", briefing: true }] }, [{ outcome: "failed", reason: "x" }]);
    expect(s.asks.map((a) => a.status)).toEqual(["DONE", "NOT_DONE"]);
    expect(s.reply).toMatch(/^Sent the note\./);
  });

  it("a session with no briefing is untouched", () => {
    expect(settleBriefings(started, [])).toBe(started);
  });
});
