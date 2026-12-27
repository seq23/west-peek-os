/**
 * THE CHIEFS' DAILY WATCH, the judging half (24 Dec 2026). Sponsor emails were held from 14 Dec, the job said SUCCEEDED
 * every day, and nobody was told the cause. So code reads the facts each morning and says: is it stopped, why, who
 * paused what, and did Walker run. PURE: services/chiefWatch.ts reads the database.
 */
import { centralDay as centralDayOf } from "../centralDay";
import { addWorkingDays } from "./owed";

const DAY = 24 * 3_600_000;

/** The calendar day in Central, daylight time included. */
export const centralDay = (ms: number): string => centralDayOf(new Date(ms));

export const dayName = (ms: number): string =>
  new Date(ms).toLocaleDateString("en-US", { timeZone: "America/Chicago", day: "numeric", month: "long" });

export interface SponsorFacts {
  /** Brand emails due now and not sent. */
  owed: number;
  /** When the longest-waiting of them came due. */
  oldestDueAt: number | null;
  /** Drafts waiting for a partner's approval. */
  waitingApproval: number;
  gate: { open: boolean; reasons: string[] };
  /** The sentence saying the approved words changed, when they did. */
  contentPause: string | null;
  switchOn: boolean;
  /** Who last set the switch. Null: nobody is on record. */
  switchBy: string | null;
  switchAt: number | null;
  spamPause: boolean;
  /** The gate's own words for a dated restart, when one is holding. */
  restartHold: string | null;
  lastSentAt: number | null;
}

export interface SponsorVerdict {
  stopped: boolean;
  cause: string;
  recommendation: string;
  line: string;
}

export const SPONSOR_PAGE = "https://os.joinwestpeek.com/#/learning-club";

const emails = (n: number): string => `${n} brand email${n === 1 ? "" : "s"}`;

export function judgeSponsor(f: SponsorFacts, now: number): SponsorVerdict {
  const fine = (line: string): SponsorVerdict => ({ stopped: false, cause: "", recommendation: "", line });
  const sent = f.lastSentAt === null ? "none on record" : dayName(f.lastSentAt);
  if (f.owed === 0) return fine(`Sponsor emails: none due and unsent. Last brand email: ${sent}.`);

  const due = `${emails(f.owed)} due and not going`;
  // A partner's own switch is a decision, not a fault: it is stated every day, with who and since, and never alarmed.
  if (!f.switchOn && f.switchBy && !f.spamPause) {
    const since = f.switchAt === null ? "an unrecorded date" : dayName(f.switchAt);
    return fine(`Sponsor emails are OFF: switched off by "${f.switchBy}" on ${since}. ${due}. Leave it off unless a partner says on. Last brand email: ${sent}.`);
  }
  if (f.restartHold && f.gate.reasons.every((r) => r === f.restartHold)) {
    return fine(`Sponsor emails are held on purpose: ${f.restartHold}. ${due} until then.`);
  }

  let cause: string;
  let recommendation: string;
  if (!f.gate.open) {
    cause = f.contentPause ?? `The send gate is closed: ${f.gate.reasons.join("; ")}.`;
    if (f.contentPause) recommendation = `Approve the new words. Your yes is one click on the Learning Club page (${SPONSOR_PAGE}).`;
    else if (f.spamPause) recommendation = `Keep sending off until the complaint has been read, then turn brand sending on (${SPONSOR_PAGE}).`;
    else if (!f.switchOn) recommendation = `Sponsor emails are OFF. Nobody is on record as having switched them off. Brand emails are on by default (Sequoia, 25 Dec 2026): report this as a fault in one line, do not ask whether to turn them on. The switch is on the Learning Club page (${SPONSOR_PAGE}).`;
    else recommendation = `Clear what the gate names (${SPONSOR_PAGE}).`;
  } else {
    // Open gate: stopped only when nothing has gone for two working days AND something has sat due for one. An email
    // that came due this morning, after a quiet week, has not been missed yet.
    const quiet = f.lastSentAt === null || centralDay(addWorkingDays(f.lastSentAt, 2)) <= centralDay(now);
    const sat = f.oldestDueAt !== null && centralDay(addWorkingDays(f.oldestDueAt, 1)) <= centralDay(now);
    if (!quiet || !sat) return fine(`Sponsor emails: ${emails(f.owed)} due, sending is on, last brand email ${sent}.`);
    if (f.waitingApproval > 0) {
      cause = `${f.waitingApproval} draft${f.waitingApproval === 1 ? " is" : "s are"} waiting for a partner's yes, and no brand email has gone for two working days or more (last: ${sent}).`;
      recommendation = `Approve or stop the waiting drafts on the Learning Club page (${SPONSOR_PAGE}).`;
    } else {
      cause = `The switch and approvals are open, but no brand email has gone for two working days or more (last: ${sent}).`;
      recommendation = "Yes to Wren opening the sponsor email job today and reporting why it sends nothing.";
    }
  }
  return {
    stopped: true,
    cause,
    recommendation,
    line: `SPONSOR EMAILS ARE STOPPED. ${due}; ${f.waitingApproval} waiting for approval. Cause: ${cause} Last brand email: ${sent}. You own this result: fix what is free and can be undone, and tell your partner what you did.`,
  };
}

/** Send the day it starts; again after two working days unless a partner answered. */
export function alarmDue(lastAlarmAt: number | null, answered: boolean, now: number): boolean {
  if (lastAlarmAt === null) return true;
  return !answered && centralDay(addWorkingDays(lastAlarmAt, 2)) <= centralDay(now);
}

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export const ALARM_SUBJECT_STEM = "sponsor emails";

export function sponsorAlarmEmail(
  v: SponsorVerdict,
  facts: Pick<SponsorFacts, "owed" | "waitingApproval" | "lastSentAt">,
  stoppedSince: number,
  now: number,
): { subject: string; text: string; html: string } {
  const days = Math.round((Date.parse(centralDay(now)) - Date.parse(centralDay(stoppedSince))) / DAY);
  const subject = days < 1
    ? `ACTION REQUIRED: ${ALARM_SUBJECT_STEM} are stopped`
    : `ACTION REQUIRED: ${ALARM_SUBJECT_STEM} have been stopped for ${days} day${days === 1 ? "" : "s"}`;
  const rows: [string, string][] = [
    ["Owner", "Wren"],
    ["Cause", v.cause],
    ["Waiting", `${emails(facts.owed)} due and not sent; ${facts.waitingApproval} waiting for approval.`],
    ["Last brand email", facts.lastSentAt === null ? "none on record" : dayName(facts.lastSentAt)],
    ["Already fixed", "Nothing yet. This alarm approved nothing and sent nothing to any brand."],
    ["My recommendation", v.recommendation],
  ];
  const foot = "A reply reaches the team inbox and stops the repeat; a reply alone approves nothing. With no reply this repeats after two working days.";
  const text = [...rows.map(([k, val]) => `${k}: ${val}`), "", foot].join("\n");
  const html = `<div style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;max-width:640px">
<div style="background:#c62828;color:#ffffff;padding:16px 20px;border-radius:6px 6px 0 0;font-size:20px;font-weight:800">SPONSOR EMAILS ARE STOPPED</div>
<div style="border:3px solid #c62828;border-top:0;padding:14px 20px;border-radius:0 0 6px 6px;word-break:break-word">
${rows.map(([k, val]) => `<p style="margin:0 0 10px"><strong>${esc(k)}:</strong> ${esc(val)}</p>`).join("\n")}
<p style="margin:12px 0 0;color:#666666;font-size:13px">${esc(foot)}</p>
</div></div>`;
  return { subject, text, html };
}

export interface PausedJob {
  name: string;
  reason: string | null;
  who: string | null;
  since: number | null;
}

/** A paused job always says why, who and since when; one nobody chose is a fault to fix that day. */
export function pausedLines(jobs: PausedJob[]): string[] {
  return jobs.map((j) => {
    const since = j.since === null ? "since an unrecorded date" : `since ${dayName(j.since)}`;
    const reason = j.reason ? (j.reason.length > 160 ? `${j.reason.slice(0, 159)}…` : j.reason) : null;
    if (!reason && !j.who) {
      return `- ${j.name}: paused ${since}. NOBODY CHOSE IT on record: no reason, no name. A fault: fix it today, or say why it stays off and who decided.`;
    }
    return `- ${j.name}: paused ${since} by ${j.who ?? "nobody named"}. Why: ${reason ?? "no reason recorded (find it today)"}.`;
  });
}

export interface WalkerFacts {
  jobActive: boolean;
  /** When Walker's newest daily session was filed. */
  lastAt: number | null;
  lastState: string | null;
  findings: string | null;
}

/** The working day before this one, as a Central calendar day. */
export function previousWorkingDay(now: number): string {
  // Stepped from noon of the calendar day, so a 23 or 25 hour day never skips or repeats one.
  let at = Date.parse(`${centralDay(now)}T12:00:00Z`) - DAY;
  while ([0, 6].includes(new Date(at).getUTCDay())) at -= DAY;
  return new Date(at).toISOString().slice(0, 10);
}

export function walkerLine(w: WalkerFacts, now: number): string {
  if (w.lastAt === null || centralDay(w.lastAt) < previousWorkingDay(now)) {
    const last = w.lastAt === null ? "never" : dayName(w.lastAt);
    return `WALKER DID NOT RUN on the last working day (last daily session: ${last}; the job is ${w.jobActive ? "on" : "PAUSED"}). Find why today and fix it (NAMED STOP [WALKER_DID_NOT_RUN]).`;
  }
  const found = (w.findings ?? "").replace(/\s+/g, " ").trim();
  // A card filed is not a session run: only what Walker wrote shows that.
  if (!found) return `WALKER'S SESSION of ${dayName(w.lastAt)} was filed (card ${w.lastState ?? "state unknown"}) with nothing written yet, so it is not shown to have run: open the card and find out why.`;
  const said = found.length > 900 ? `${found.slice(0, 899)}…` : found;
  return `Walker ran on ${dayName(w.lastAt)} (card ${w.lastState ?? "state unknown"}). What Walker found: ${said}`;
}

export const PLAN_REVIEW_LINE =
  "MONTHLY PLAN REVIEW is due (first session of the month): hostile review every running plan you own, sponsors and Rooms first, as its owner. Name each hole, who fixes it and by when.";

export const WALKER_CHECK_LINE =
  "YOUR DAILY CHECK: Scooter's work and West Peek Productions, each thing owed, its owner and its date. Your findings go to Wren, not to Scooter: write them in your note. While his reminders are off, nothing from this session is emailed to him. His one unasked Monday update is written and sent by the server, never by this session.";

/** Her ask, 26 Dec 2026: "can walker and wren anticipate our needs?" Asked once a day of each chief. */
export const ANTICIPATE_LINE =
  "ASK ONCE TODAY: what would your partner want by now that they have not asked for? If one thing would earn their thanks, get it ready and offer that one in your note; if nothing would, leave it out. This session emails none of it. Money, legal, LPs and anyone outside the firm follow today's rules, and a partner who said \"less of this\" gets no more of that kind.";
