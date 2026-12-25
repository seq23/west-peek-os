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
  { name: WAITS_ON_REVIEW, re: /NAMED STOP \[LAND_NEEDS_REVIEWER\]/i },
];

/** The fixed refusal this failure is, or null when another try may clear it. Pure. */
export function fixedRefusal(detail: string | null | undefined): string | null {
  const d = detail ?? "";
  return FIXED_REFUSALS.find((f) => f.re.test(d))?.name ?? null;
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

/** The alarm, laid out: a glaring subject, a red banner, the cause, the link. Pure. */
export function stuckAlarmEmail(a: StuckAlarmInput): { subject: string; text: string; html: string } {
  const title = a.title.replace(/[\r\n]+/g, " ").trim();
  const room = 100 - STUCK_SUBJECT_PREFIX.length - 1;
  const subject = `${STUCK_SUBJECT_PREFIX} ${title.length > room ? `${title.slice(0, room - 1)}…` : title}`;
  const tries = a.attempts === 1 ? "1 try" : `${a.attempts} tries`;
  // A PR waiting on its review is finished work: the alarm says that, and never repeats the card's "could not get this done".
  const review = a.refusal === WAITS_ON_REVIEW;
  const headline = review ? `The work on "${title}" is finished and its pull request waits on a review.` : `${a.employee} cannot finish "${title}".`;
  const why = review ? "Nothing clears this by itself. Read the diff and land the pull request by hand; the card finishes itself once it is merged, or release it if it stays blocked." : a.why;
  const prUrl = review ? (a.prUrl ?? null) : null;
  const tried = a.tried ?? [];
  const whyLabel = review ? "What it needs:" : "What the card says:";
  const stopLine = a.refusal
    ? `Stopped after ${tries}: "${a.refusal}" is a refusal another try cannot clear, so it was not retried.`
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
