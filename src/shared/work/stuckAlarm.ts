/**
 * A STUCK CARD RINGS THE DEVELOPER, IN RED (owner, 14 Dec 2026: "if something is stuck we should get an email (well me
 * the developer should get an emaiL)" … "and it should have a subj line that its glaring and obvious and there should be
 * red" … "seq.taylor@gmail should get those emails and [her partner address]").
 *
 * And the root cause she asked for ("what is the common denominator and fix the root"). The 30 days to 14 Dec 2026 held
 * 68 failed tries on 16 cards; 58 were site changes. Nearly every one failed AFTER the build, at a check whose answer a
 * fresh build cannot change: the card names the wrong repo, the repo is not checked out, a private passage is in the
 * diff, `land` refused the PR, the deploy waits on the partner. The sweep then rebuilt from scratch, met the same refusal,
 * and spent all its tries (one card 14, two 11) before anyone was told. A refusal like that now blocks on the FIRST try
 * and rings the chiefs at once; a passing fault (a seat out of usage, a review file not written) keeps its retries.
 * The developer's email waits for Walker and Wren to have had their time (25 Dec 2026), except where no chief is rung
 * or the pull request waits on a hand landing only she can do.
 */
import { partnerByName } from "../registry/partners";

/** The work is finished and its pull request waits on a reviewer's PASS, which no retry of the landing can give. */
export const WAITS_ON_REVIEW = "the pull request waits on a review";

/** Refusals a rebuild with the same input cannot clear. Each was a real repeat in the 30-day read. */
export const FIXED_REFUSALS: readonly { name: string; re: RegExp }[] = [
  { name: "wrong target repo", re: /WRONG_TARGET_REPO|Wrong target repo on the card/i },
  { name: "repo not checked out", re: /is not checked out and the registry names no GitHub repo/i },
  { name: "waits on the partner before deploy", re: /NAMED STOP \[PRE_LAND_CHECK\]/i },
  // The landing's own fresh review read this commit and found something to fix; the same commit gets the same answer.
  { name: "the review found something to fix", re: /NAMED STOP \[LAND_REVIEW_FAILED\]/i },
  { name: WAITS_ON_REVIEW, re: /NAMED STOP \[LAND_NEEDS_REVIEWER\]/i },
  // `land`'s two conflict stops, read only on its "what happened" line: its "tried before" line quotes an older stop that
  // may be fixed by now, and "PR #7 is UNKNOWN/UNKNOWN, resolve conflicts BY HAND" is GitHub still working it out.
  { name: "the pull request conflicts with main", re: /what happened:\s*PR #\d+ (?:is CONFLICTING\/|conflicts with main\b)/ },
];

/** The fixed refusal this failure is, or null when another try may clear it. Pure. */
export function fixedRefusal(detail: string | null | undefined): string | null {
  const d = detail ?? "";
  return FIXED_REFUSALS.find((f) => f.re.test(d))?.name ?? null;
}

/*
 * A FAULT IN OUR CODE OR SETUP FAILS THE SAME WAY EVERY TIME (25 Dec 2026). A `git worktree add` failed three tries
 * running and a partner was then asked what to do differently. A git command error, a missing file or program, a
 * worktree that cannot be used and a schema that does not match are blocked on the first try and opened as one Porter
 * repair. A passing fault (a timeout, a 503, a rate limit, a dropped connection, a held lock) is read FIRST and keeps
 * its retries, and so does anything this does not recognise.
 */
const PASSING_FAULT =
  /\b(?:429|502|503|504|529)\b|rate.?limit|overloaded|timed? ?out|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|ENOTFOUND|could not resolve host|failed to connect|connection (?:reset|refused|closed|lost)|socket hang up|RPC failed|early EOF|fetch failed|network connection lost|network (?:is )?unreachable|unable to access|SSL_ERROR|SSL (?:connect|read|write|error)|could not read from remote repository|remote end hung up|SQLITE_BUSY|\.lock['"]?: File exists/i;

// Not commit, apply, am, merge, rebase, cherry-pick, pull or push: what those refuse depends on the files a try wrote, so
// a fresh try can clear it. The fatal:/error: line is required, so a command killed with no message is tried again.
const GIT_FAULT =
  /Command failed: git (?:-[Cc] \S+ )*(?!(?:commit|apply|am|merge|rebase|cherry-pick|pull|push)(?![\w-]))([a-z][a-z-]*)[\s\S]*?\b((?:fatal|error): [^\n]*)/;
const WORKTREE_FAULT = /\b(WORKTREE_[A-Z_]+):/;
const MISSING_FAULT = /(ENOENT: no such file or directory[^\n]*|spawn \S+ ENOENT)/;
const SCHEMA_FAULT = /((?:no such (?:table|column)|has no column named)[^\n]*)/i;

export interface DeterministicFault {
  /** What kind of fault, in plain words. */
  name: string;
  /** The same fault on any card gives the same text: paths, ids and numbers are taken out. */
  signature: string;
  /** The step it failed at. */
  step: string;
  /** Where the broken thing is: the Mac that runs the job, or the Worker's database. */
  side: "mac" | "worker";
}

function sameEveryTime(line: string): string {
  return line
    .toLowerCase()
    .replace(/'[^'\n]*'|"[^"\n]*"/g, "?")
    .replace(/\S*\/\S+/g, "?")
    .replace(/\bwc_[a-z0-9-]+|\b[0-9a-f]{7,}\b|\d+/g, "?")
    .trim()
    .slice(0, 200);
}

/** The fault a retry cannot clear, or null when another try may. Pure. */
export function deterministicFault(detail: string | null | undefined): DeterministicFault | null {
  const d = detail ?? "";
  if (PASSING_FAULT.test(d)) return null;
  const phase = /^([A-Z_]+) (?:failed|could not)/.exec(d)?.[1];
  const git = GIT_FAULT.exec(d);
  const made = (name: string, key: string, side: "mac" | "worker" = "mac"): DeterministicFault => ({ name, signature: `${name}: ${key}`, step: phase ?? git?.[1] ?? "sweep", side });
  const worktree = WORKTREE_FAULT.exec(d);
  if (worktree) return made("a worktree it could not use", worktree[1]!);
  if (git) return made("a git command that failed", `${git[1]!} ${sameEveryTime(git[2]!)}`);
  const missing = MISSING_FAULT.exec(d);
  if (missing) return made("a file or program that is not there", sameEveryTime(missing[1]!));
  const schema = SCHEMA_FAULT.exec(d);
  if (schema) return made("a database schema that does not match", sameEveryTime(schema[1]!), "worker");
  return null;
}

/** Who the stuck alarm goes to: the developer's two inboxes (her words, 14 Dec 2026). */
export const DEVELOPER_ALARM_TO: readonly string[] = ["seq.taylor@gmail.com", partnerByName("Sequoia")!.email];

export const STUCK_SUBJECT_PREFIX = "🔴 STUCK — NEEDS YOU:";

export interface StuckAlarmInput {
  employee: string;
  title: string;
  attempts: number;
  /** The plain sentence the card's block says. */
  why: string;
  /** What the last try reported, for the developer (not a partner): kept as it is. */
  lastFailure: string;
  /** The fixed refusal it stopped on, when it was one. */
  refusal: string | null;
  cardUrl: string;
  /** What Walker and Wren tried before this reached her; absent when it was sent at once. */
  tried?: string[];
  /** The pull request waiting on a hand landing, when the card records one. */
  prUrl?: string | null;
}

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** A title marked TEST or [TEST] at its front, behind a chief's own "Stuck:", "Watching:" or "Quiet:". */
export const TEST_MARK = /^((?:(?:Stuck|Watching|Quiet):\s*)*)(?:\[TEST\]|TEST\b)\s*[:\-]?\s*/;

/** The alarm, laid out: a glaring subject, a red banner, the cause, the link. Pure. */
export function stuckAlarmEmail(a: StuckAlarmInput): { subject: string; text: string; html: string } {
  // A marked test says TEST first, so nobody reads it as a real alarm (26 Dec 2026). The mark is the one a test is
  // already filed with, at the front of its title, behind a chief's own "Stuck:" where the turn is about one.
  const given = a.title.replace(/[\r\n]+/g, " ").trim();
  const mark = TEST_MARK.exec(given);
  const title = mark ? `${mark[1]}${given.slice(mark[0].length)}` : given;
  const prefix = `${mark ? "TEST " : ""}${STUCK_SUBJECT_PREFIX}`;
  const room = 100 - prefix.length - 1;
  const subject = `${prefix} ${title.length > room ? `${title.slice(0, room - 1)}…` : title}`;
  const tries = a.attempts === 1 ? "1 try" : `${a.attempts} tries`;
  // A PR waiting on its review is finished work: the alarm says that, and never repeats the card's "could not get this done".
  const review = a.refusal === WAITS_ON_REVIEW;
  const headline = review ? `The work on "${title}" is finished and its pull request waits on a review.` : `${a.employee} cannot finish "${title}".`;
  const why = review ? "Nothing clears this by itself. Read the diff and land the pull request by hand; the card finishes itself once it is merged, or release it if it stays blocked." : a.why;
  const prUrl = review ? (a.prUrl ?? null) : null;
  const tried = a.tried ?? [];
  const whyLabel = review ? "What it needs:" : "What the card says:";
  const stopLine = a.refusal
    ? `Stopped after ${tries}: "${a.refusal}" fails the same way on another try, so it was not retried.`
    : `Stopped after ${tries}.`;
  const last = a.lastFailure.trim().slice(0, 1500);
  const text = [
    `STUCK. ${headline} It is waiting on you, the developer.`,
    "",
    stopLine,
    `${whyLabel} ${why}`,
    ...(prUrl ? [`The pull request: ${prUrl}`] : []),
    ...(tried.length ? ["", "What was tried first:", ...tried.map((line) => `- ${line}`)] : []),
    "",
    "What the last try reported:",
    last || "(nothing was reported)",
    "",
    `Open the card: ${a.cardUrl}`,
  ].join("\n");
  const html = `<div style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;max-width:640px">
<div style="background:#c62828;color:#ffffff;padding:18px 20px;border-radius:6px 6px 0 0;font-size:22px;font-weight:800;letter-spacing:.5px">🔴 STUCK — NEEDS YOU</div>
<div style="border:3px solid #c62828;border-top:0;padding:16px 20px;border-radius:0 0 6px 6px">
<p style="font-size:17px;margin:0 0 12px;color:#b71c1c"><strong>${esc(headline)}</strong> It is waiting on you, the developer.</p>
<p style="margin:0 0 8px">${esc(stopLine)}</p>
<p style="margin:0 0 8px"><strong>${whyLabel}</strong> ${esc(why)}</p>
${prUrl ? `<p style="margin:0 0 8px">The pull request: <a href="${esc(prUrl)}">${esc(prUrl)}</a></p>\n` : ""}${tried.length ? `<p style="margin:12px 0 4px"><strong>What was tried first:</strong></p>\n<ul style="margin:0 0 8px;padding-left:20px">${tried.map((line) => `<li>${esc(line)}</li>`).join("")}</ul>\n` : ""}<p style="margin:12px 0 4px"><strong>What the last try reported:</strong></p>
<pre style="white-space:pre-wrap;background:#fff5f5;border-left:4px solid #c62828;padding:10px;font-size:13px;margin:0 0 14px">${esc(last || "(nothing was reported)")}</pre>
<a href="${esc(a.cardUrl)}" style="display:inline-block;background:#c62828;color:#ffffff;text-decoration:none;font-weight:700;padding:10px 18px;border-radius:4px">Open the card</a>
</div></div>`;
  return { subject, text, html };
}
