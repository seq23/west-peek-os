/**
 * THE ON-DEMAND BRIEFING PIPELINE, run on the Mac inside the SAME claimer job as the chief's turn (21 Dec 2026).
 * The chief's `briefing` tool only starts a row and returns; this code, not a model, then does the whole slow part:
 *   params (the Worker builds the research task from topic, window and sources only)
 *   -> research -> parse -> every claim checked against its own page -> write (no-tools seat, West Peek's facts)
 *   -> separate grader -> at most three repairs from the draft -> deliver (the Worker emails one short note and one button)
 *   or fail (the Worker emails the named reason). Every exit is one of those two; none is silence.
 * partner-session.mjs drains the started ids before the session's tool server closes, so the job's lease stays live for
 * the minutes this takes (the end of the chief's turn does not end it). Nothing here is ever scheduled.
 */
import { buildGraderPrompt, buildVerifyTasks, buildWriterPrompt, claimsForWriter, faultsOf, nextStep, parseDraft, wordFallback, parseGrade, parseResearch, parseVerify, HEADLINE_MAX, MAX_REPAIRS } from "../../src/shared/briefings/briefingRules.mjs";

const MIN_CLAIMS = 3;

/** Run one helper task to its end: start, then ask again (the helper waits 30 s a time) until done, failed or the signal. */
export async function runWebTask(worker, task, signal) {
  const started = await worker.start({ task });
  if (started?.ok !== true) return { ok: false, reason: `the research helper would not start (${String(started?.code ?? "no answer").slice(0, 60)})` };
  for (;;) {
    if (signal?.aborted) return { ok: false, reason: "the session ended before the research finished" };
    const r = await worker.result({ id: started.id });
    if (r?.status === "done") return { ok: true, answer: String(r.answer ?? "") };
    if (r?.status === "failed") return { ok: false, reason: String(r.reason ?? "the helper stopped").slice(0, 200) };
    if (r?.ok === false) return { ok: false, reason: `the research helper was refused (${String(r.code ?? "").slice(0, 60)})` };
  }
}

/**
 * deps: { step(op, extra) -> Worker answer, newWorker() -> { start, result, close }, write(prompt) -> text|null,
 *         grade(prompt) -> text|null, context() -> string|null, signal, log(line)? }
 * Returns { outcome: "delivered" | "failed" | "closed", reason? }. Never throws.
 */
export async function runBriefing(id, deps) {
  const { step, signal, log = () => {} } = deps;
  const stop = async (reason) => { try { await step("fail", { reason }); } catch { /* the Worker's sweep closes it at the deadline */ } return { outcome: "failed", reason }; };
  let worker = null;
  try {
    const p = await step("params");
    if (p?.ok !== true) return p?.code === "BRIEFING_CLOSED" || p?.code === "UNKNOWN_BRIEFING" ? { outcome: "closed", reason: p.code } : await stop("it could not be set up");
    // Read first, so a machine that cannot read them stops in a second, not after the research. The research never sees them.
    const context = await deps.context();
    if (!context) return await stop("West Peek's own facts could not be read, so the briefing could not say what it means for West Peek");
    worker = deps.newWorker();
    const web = await runWebTask(worker, p.task, signal);
    if (!web.ok) return await stop(`the web research did not finish: ${web.reason}`);
    const research = parseResearch(web.answer);
    if (!research || research.claims.length < MIN_CLAIMS) return await stop("the research came back without enough sources I could open and read");
    await step("progress", { note: "Checking each finding against its own page" });
    const verdicts = []; const gaps = [];
    for (const [i, task] of buildVerifyTasks(research.claims, research.could_not_verify).entries()) {
      let read = null;
      // A check that did not run or came back unreadable is asked once more, on a fresh helper (each allows three tasks).
      for (let attempt = 1; attempt <= 2 && !read && !signal?.aborted; attempt += 1) {
        if (attempt === 2) { await Promise.resolve(worker.close?.()).catch(() => undefined); worker = deps.newWorker(); }
        const v = await runWebTask(worker, task, signal);
        read = v.ok ? parseVerify(v.answer) : null;
        if (!read) log(`briefing check ${i + 1}, try ${attempt}: ${v.ok ? `the answer was not in the agreed shape (${v.answer.length} characters)` : v.reason}`);
      }
      if (read) { verdicts.push(...read.checks); gaps.push(...read.gaps); } // still unread: named "the check did not run", never used as fact
    }
    const { used } = claimsForWriter(research.claims, verdicts);
    const count = (verdict) => verdicts.filter((v) => v.verdict === verdict).length;
    const tally = `${used.length} of ${research.claims.length} could be used: ${count("confirmed")} confirmed, ${count("different")} corrected from the page, ${count("not_found")} not on the page, ${count("unopenable")} would not open, ${Math.max(0, research.claims.length - verdicts.length)} not checked`;
    log(`briefing findings: ${tally}`);
    if (used.length < MIN_CLAIMS) return await stop(`too few of the findings could be checked against their own pages, so nothing was written from them (${tally})`);
    await step("progress", { note: "Writing, then checking it" });
    const base = { kind: p.kind, lens: p.lens, topic: p.topic, window: p.window, claims: research.claims, verdicts, gaps, couldNotVerify: research.could_not_verify, context, lastIssue: p.last_issue };
    let prompt = buildWriterPrompt(base);
    if (!prompt) return await stop("the writing instructions could not be built");
    let draft = null;
    let repairs = 0;
    for (;;) {
      if (signal?.aborted) return await stop("the session ended before it was written");
      const written = parseDraft(await deps.write(prompt));
      if (!written) return await stop(draft ? "the repair came back unreadable" : "the writer did not return a briefing in the agreed shape");
      draft = written;
      const gradePrompt = buildGraderPrompt({ kind: p.kind, lens: p.lens, draft: draft.body, headline: draft.headline, oneThing: draft.one_thing, context,
        findings: [...used, ...gaps.map((g) => `- ${g.answer} | ${g.source_title}, published ${g.published}, ${g.source_url}`)].join("\n"), lastIssue: p.last_issue });
      const grade = parseGrade(await deps.grade(gradePrompt)) ?? parseGrade(await deps.grade(gradePrompt));
      if (!grade) return await stop("the checker could not read the draft, so it was not sent unchecked");
      // A phone shows about two lines of a headline: measured here, never left to a model.
      if (draft.headline.length > HEADLINE_MAX) grade.answers[0] = { q: 1, pass: false, fault: `The headline is ${draft.headline.length} characters; cut it to 12 words.` };
      const next = nextStep(grade, draft.body, repairs);
      if (next === "cut") return await stop("the draft kept touching something West Peek does not cover or an offer, so it was cut and not sent");
      if (next === "ship" || next === "ship_with_faults") {
        const sent = await step("deliver", { headline: draft.headline, one_thing: draft.one_thing, body_md: draft.body, faults: next === "ship" ? [] : faultsOf(grade), repairs });
        if (sent?.ok !== true) return await stop(`it was written but could not be saved (${String(sent?.code ?? "no answer").slice(0, 60)})`);
        return { outcome: "delivered", repairs, faults: next === "ship" ? 0 : faultsOf(grade).length };
      }
      repairs += 1;
      // The word stop names what it saw, or the writer repairs blind and the briefing is cut for words nobody told it about.
      const stopped = wordFallback(draft.body); const cutWords = [...stopped.barred, ...stopped.offer];
      if (repairs > MAX_REPAIRS) return await stop("the repair loop did not end");
      prompt = buildWriterPrompt({ ...base, repair: { draft: draft.body, headline: draft.headline, oneThing: draft.one_thing, faults: faultsOf(grade), barredWhy: [...cutWords.map((w) => `the words "${w}"`), grade.barred.hit ? grade.barred.why : "", grade.offer.hit ? grade.offer.why : ""].filter(Boolean).join("; ") } });
    }
  } catch (error) {
    return await stop(`it stopped unexpectedly (${String(error?.message ?? error).slice(0, 80)})`);
  } finally {
    await Promise.resolve(worker?.close?.()).catch(() => undefined);
  }
}

/** Run each started briefing one after another. Called by the session after the chief's turn, before its tool server closes. */
export async function drainBriefings(ids, makeDeps, log = () => {}) {
  const results = [];
  for (const id of ids) {
    const r = await runBriefing(id, { log, ...makeDeps(id) });
    log(`briefing ${r.outcome}${r.reason ? `: ${r.reason}` : ""}`);
    results.push({ ...r, id });
  }
  return results;
}

/**
 * The chief ends its turn saying "started"; the briefing then finishes or fails before that reply is sent. This puts the
 * real ending into the result, so a failed briefing is never reported as done and a finished one is never "on its way".
 * The ask is the one the chief marked `briefing: true`; else the only ask; else the ones that speak of a briefing.
 * A failed one also carries its request's id (`failed_briefing`), so the Worker can see its failure email already went.
 */
export function settleBriefings(result, outcomes) {
  if (result?.status !== "ok" || !outcomes?.length) return result;
  const failed = outcomes.filter((o) => o.outcome !== "delivered");
  const line = failed.length
    ? `The briefing is not done: ${failed.map((o) => (o.outcome === "closed" ? "it was closed before it finished" : o.reason ?? "it stopped")).join("; ")}. Ask me again and I will start a new one.`
    : "The briefing is written. The link is in its own email to you.";
  const failedId = failed.find((o) => o.id)?.id;
  const asks = result.asks;
  const marked = asks.filter((a) => a?.briefing === true);
  const mine = marked.length ? marked : asks.length === 1 ? asks : asks.filter((a) => /brief/i.test(`${a?.words ?? ""} ${a?.why ?? ""}`));
  return { ...result,
    asks: asks.map((a) => (mine.includes(a) ? { ...a, status: failed.length ? "NOT_DONE" : "DONE", why: line, ...(failedId ? { failed_briefing: failedId } : {}) } : a)),
    reply: mine.length === asks.length ? line : [result.reply, line].filter(Boolean).join("\n\n") };
}
