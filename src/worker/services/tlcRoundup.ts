import type { Env } from "../env";
import { appendEvent } from "../events";
import { backupOf, emailOwner, sponsorCommitted, type TlcEventRow } from "./learningClub";
import { committedCashUsd } from "./tlcVolume";
import { clubDateWords, TLC_MAX_SPONSORS_PER_EVENING } from "../../shared/tlc/sponsorPlan";
import { COMMITTED_STAGES, dayWords, goNoGoOf } from "../../shared/tlc/goNoGo";
import { brandDisplayName, monthWords } from "../../shared/tlc/learningClub";
import { isPilot, PILOT_GUESTS, PILOT_TAKES_SPONSORS, PILOT_WORDS } from "../../shared/tlc/pilot";
import { needsNameCount } from "./tlcNamedPerson";
import { isoWeekOf } from "./jobs";
import { wallClockIn } from "../../shared/time/zonedClock";
import { planLoaded } from "./tlcWords";

/**
 * WYNN'S MONDAY ROUNDUP (owner's ask, 31 Oct 2026). One email a week, Monday from ROUNDUP_LOCAL (08:30 Central), to Sequoia only
 * (`emailOwner` sends to TLC_RECIPIENTS and nobody else — never Scooter). Calm and in plain words, what needs her first:
 *   1 · what is waiting on her: a pause (since when, the one action), and the count of drafts to approve;
 *   2 · anything stuck, and any club dropped at its go/no-go date or close to it;
 *   3 · each club: date, topic, backup, topic-switch deadline, go/no-go date; brands by stage; emailed against the
 *       ~35 target and the 5-a-week pace; replies; cash and in-kind committed against the goal.
 * A brand that asked for the teaser PDF is said as exactly that, never "said yes" (owner, 31 Oct 2026, Pinecone).
 * Nothing in it is a decision; drafts are approved on the Learning Club page.
 */
/**
 * When the roundup may go: Monday from 08:30 on her clock (schedule rebalance approved 1 Nov 2026 — half an
 * hour after Wynn's 08:00 brand batch, which shared its minute before). On the Chicago wall clock, so the
 * clocks changing never moves it; the bare 14:00 UTC it replaced was 09:00 in summer and 08:00 in winter.
 */
export const ROUNDUP_LOCAL = { tz: "America/Chicago", weekday: 1, hour: 8, minute: 30 } as const;

/** Whether `now` is Monday at or after 08:30 in Chicago. Pure. */
export function roundupDue(now: Date): boolean {
  const w = wallClockIn(ROUNDUP_LOCAL.tz, now);
  const weekday = new Date(Date.UTC(w.year, w.month - 1, w.day)).getUTCDay();
  return weekday === ROUNDUP_LOCAL.weekday && w.hour * 60 + w.minute >= ROUNDUP_LOCAL.hour * 60 + ROUNDUP_LOCAL.minute;
}
/** The brief's target: about 35 brands emailed per club over its selling window. */
export const TLC_EMAILED_TARGET = 35;
/** The roundup's catch-up yardstick: five emailed brands per club per week (24 Oct 2026). Wynn may start more. */
export const TLC_WEEKLY_PACE = 5;

interface DealRow {
  id: string; brand: string; stage: string; first_sent_at: string | null; replied_at: string | null; stop_reason: string | null;
  yes_at: string | null; tier: string | null; cash_offer_usd: number | null; in_kind_value_usd: number | null; drip_step: number;
  samples_sent_at: string | null; pending_step: number | null; pending_since: string | null; hold_reason?: string | null;
}

const usd = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const names = (rows: DealRow[], max = 6) => {
  const n = [...new Set(rows.map((r) => brandDisplayName(r.brand)))];
  return n.length > max ? `${n.slice(0, max).join(", ")} and ${n.length - max} more` : n.join(", ");
};

/** Where one brand stands, in her words. */
export function brandStageWords(d: Pick<DealRow, "stage" | "first_sent_at" | "stop_reason" | "yes_at" | "samples_sent_at" | "pending_step" | "hold_reason">): string {
  if ((COMMITTED_STAGES as readonly string[]).includes(d.stage)) return "signed on";
  if (d.stage === "DECLINED") return "said no";
  if (d.stage === "STOPPED") return "stopped";
  if (d.stage === "CALL" || d.stage === "WAITING_ON_OWNERS") return "a call is set";
  if (d.yes_at) return d.samples_sent_at ? `asked for the teaser, PDF sent ${day(d.samples_sent_at)}` : "asked for the teaser";
  if (d.stop_reason === "REPLIED") return "replied";
  if (d.hold_reason) return d.first_sent_at ? "emailed, the rest held until someone is named" : "held until someone is named";
  if (d.first_sent_at) return d.pending_step !== null ? "emailed, follow-up waiting for you" : "emailed, no reply yet";
  return d.pending_step !== null ? "first email waiting for you" : "queued";
}

/*
 * NO INBOUND EMAIL CLOSES SILENTLY (owner, 17 Nov 2026). Every brand email the OS closed with no reply from us in the
 * last week (a "no reply needed", an auto-reply, a no, a stop, a bounce, a named stop) is one line here, with the reason
 * and who read it (a model, or the word lists when none answered), so a misread is seen within the week. A redirect is
 * not listed: it became email 1 to the new address, which she approves.
 */
export const CLOSED_LABEL = "Closed without a reply this week";
export const CLOSED_LIST_MAX = 40;
export async function closedWithoutReply(env: Env, now: Date, firmScope = "west-peek"): Promise<string[]> {
  const since = new Date(now.getTime() - 7 * 86_400_000).toISOString();
  const rows = (await env.WP_OS_DB.prepare(
    `SELECT d.brand, r.received_at, r.held_reason FROM tlc_brand_reply r JOIN tlc_deal d ON d.id = r.deal_id
      WHERE d.firm_scope = ?1 AND r.state = 'CLOSED' AND r.received_at >= ?2 AND COALESCE(r.held_reason, '') NOT LIKE 'redirect:%' ORDER BY r.received_at`,
  ).bind(firmScope, since).all<{ brand: string; received_at: string; held_reason: string | null }>()).results ?? [];
  const lines = rows.map((r) => `${brandDisplayName(r.brand)} (${day(r.received_at)}): ${r.held_reason ?? "closed, no reason recorded"}`);
  return lines.length > CLOSED_LIST_MAX ? [...lines.slice(0, CLOSED_LIST_MAX), `and ${lines.length - CLOSED_LIST_MAX} more, on the TLC page`] : lines;
}

export async function buildRoundup(env: Env, now: Date, firmScope = "west-peek"): Promise<{ tldr: string; sections: Array<{ label: string; bullets: string[] }>; waiting: number; noticeRef: string | null }> {
  const db = env.WP_OS_DB;
  const clubs = ((await db.prepare("SELECT * FROM tlc_event WHERE firm_scope = ?1 AND (status IN ('TOPIC_READY','GO','ESCALATED') OR dropped_at >= ?2) ORDER BY month").bind(firmScope, new Date(now.getTime() - 8 * 86_400_000).toISOString()).all<TlcEventRow>()).results ?? [])
    .filter((e) => e.dropped_at || Date.parse(e.event_date) > now.getTime());
  const pending = (await db.prepare(
    `SELECT COUNT(*) AS n FROM tlc_drip_message m JOIN tlc_deal d ON d.id = m.deal_id JOIN approval_card a ON a.id = m.approval_card_id
      WHERE d.firm_scope = ?1 AND m.state = 'AWAITING_APPROVAL' AND a.state = 'pending_review'`,
  ).bind(firmScope).first<{ n: number }>())?.n ?? 0;
  const { sendPauseLine } = await import("./tlcSendPause");
  // A read that fails is said, never read as "not paused".
  const paused = await sendPauseLine(env, now).catch(() => "COULD NOT CHECK whether brand emails are paused for approval.");
  const notice = await db.prepare("SELECT ref, created_at FROM tlc_draft_notice WHERE firm_scope = ?1 ORDER BY created_at DESC LIMIT 1").bind(firmScope).first<{ ref: string; created_at: string }>();
  const firstSent = (await db.prepare("SELECT MIN(sent_at) AS at FROM tlc_drip_message WHERE state = 'SENT'").first<{ at: string | null }>())?.at ?? null;
  const weeks = firstSent ? Math.floor((now.getTime() - Date.parse(firstSent)) / (7 * 86_400_000)) + 1 : 0;
  const paceDue = Math.min(TLC_EMAILED_TARGET, weeks * TLC_WEEKLY_PACE);
  // Under the 2027 plan the old per-club target, pace and free pilot are not said.
  const plan = await planLoaded(env);

  const yours: string[] = [];
  if (pending > 0) {
    yours.push(`${pending} brand email${pending === 1 ? " is" : "s are"} waiting for your approval, in the Drafts Queue on the Learning Club page.`);
  }
  if (paused) yours.unshift(paused);
  const stuck: string[] = [];
  const failed = (await db.prepare("SELECT d.brand FROM tlc_drip_message m JOIN tlc_deal d ON d.id = m.deal_id WHERE d.firm_scope = ?1 AND m.state = 'FAILED'").bind(firmScope).all<{ brand: string }>()).results ?? [];
  if (failed.length) stuck.push(`${failed.length} approved email${failed.length === 1 ? "" : "s"} did not send: ${[...new Set(failed.map((f) => brandDisplayName(f.brand)))].join(", ")}. Wynn drafts them again for your approval.`);
  const unsure = (await db.prepare(
    `SELECT d.brand FROM tlc_drip_message m JOIN tlc_deal d ON d.id = m.deal_id WHERE d.firm_scope = ?1 AND m.state = 'HELD' AND m.held_reason LIKE ?2
     UNION ALL SELECT d.brand FROM tlc_pitch_followup f JOIN tlc_deal d ON d.id = f.deal_id WHERE d.firm_scope = ?1 AND f.state = 'FAILED' AND f.held_reason LIKE ?2`,
  ).bind(firmScope, "Send unconfirmed%").all<{ brand: string }>()).results ?? [];
  if (unsure.length) stuck.push(`${unsure.length} approved email${unsure.length === 1 ? "" : "s"} may or may not have gone: ${[...new Set(unsure.map((f) => brandDisplayName(f.brand)))].join(", ")}. Check the Sent mail. Nothing is sent again on its own.`);
  const ways = (await db.prepare("SELECT brand FROM tlc_way_in WHERE firm_scope = ?1 AND state = 'OPEN'").bind(firmScope).all<{ brand: string }>()).results ?? [];
  if (ways.length) stuck.push(`Must-pitch brands with no named person yet: ${ways.map((w) => w.brand).join(", ")}. Wynn looks for a named person each week; add a contact on the TLC page if you have one.`);

  let needName = 0;
  let heldForName = 0;
  const clubSections: Array<{ label: string; bullets: string[] }> = [];
  // THE DROP NEVER SURPRISES A PARTNER (owner, 25 Dec 2026). The warning covers every club the drop itself can reach
  // (services/learningClub `applyGoNoGo`): any topic status, room booked or not, on the planned date's go/no-go.
  const droppable = (await db.prepare("SELECT * FROM tlc_event WHERE firm_scope = ?1 AND status NOT IN ('DONE','CANCELLED') ORDER BY month").bind(firmScope).all<TlcEventRow>()).results ?? [];
  for (const ev of droppable) {
    if (isPilot(ev) || Date.parse(ev.event_date) <= now.getTime()) continue;
    const gng = goNoGoOf(ev);
    const days = Math.ceil((Date.parse(`${gng}T00:00:00Z`) - now.getTime()) / 86_400_000);
    if (days < 0 || days > 21 || (await sponsorCommitted(env, ev.id))) continue;
    stuck.push(`${monthWords(ev.month)}: no sponsor has committed yet, and its go/no-go date is ${dayWords(gng)} (${days} day${days === 1 ? "" : "s"}). With none by then, the club is dropped.`);
  }
  for (const ev of clubs) {
    const label = `${monthWords(ev.month)}: ${ev.topic ?? "no topic yet"}`;
    if (ev.dropped_at) {
      stuck.push(`${monthWords(ev.month)} was dropped on ${dayWords(ev.dropped_at)}: no sponsor had committed in writing by its go/no-go date. Its topic is back on the ideas list.`);
      continue;
    }
    const deals = (await db.prepare(
      `SELECT d.id, d.brand, d.stage, d.first_sent_at, d.replied_at, d.stop_reason, d.yes_at, d.tier, d.cash_offer_usd, d.in_kind_value_usd, d.drip_step, d.hold_reason,
              (SELECT sent_at FROM tlc_samples s WHERE s.deal_id = d.id AND s.state = 'SENT') AS samples_sent_at,
              (SELECT m.step FROM tlc_drip_message m JOIN approval_card a ON a.id = m.approval_card_id WHERE m.deal_id = d.id AND m.state = 'AWAITING_APPROVAL' AND a.state = 'pending_review' LIMIT 1) AS pending_step,
              (SELECT m.created_at FROM tlc_drip_message m JOIN approval_card a ON a.id = m.approval_card_id WHERE m.deal_id = d.id AND m.state = 'AWAITING_APPROVAL' AND a.state = 'pending_review' LIMIT 1) AS pending_since
         FROM tlc_deal d WHERE d.event_id = ?1`,
    ).bind(ev.id).all<DealRow>()).results ?? [];
    const brandsEmailed = new Set(deals.filter((d) => d.first_sent_at).map((d) => d.brand.toLowerCase())).size;
    const byWords = new Map<string, DealRow[]>();
    for (const d of deals) {
      const w = brandStageWords(d);
      byWords.set(w, [...(byWords.get(w) ?? []), d]);
    }
    const order = ["signed on", "a call is set", "asked for the teaser", "replied", "emailed, follow-up waiting for you", "emailed, no reply yet", "emailed, the rest held", "first email waiting for you", "queued", "held until", "said no", "stopped"];
    const stageLines = [...byWords.entries()]
      .sort((a, b) => order.findIndex((o) => a[0].startsWith(o)) - order.findIndex((o) => b[0].startsWith(o)))
      .map(([w, rows]) => (rows.length <= 3 || w.startsWith("asked") || w === "signed on" || w === "a call is set" ? `${names(rows)}: ${w}` : `${rows.length} brands ${w}`));
    const replies = deals.filter((d) => d.replied_at || d.stop_reason === "REPLIED").length;
    const cash = await committedCashUsd(env, ev.id);
    const inKind = deals.filter((d) => (COMMITTED_STAGES as readonly string[]).includes(d.stage)).reduce((s, d) => s + (d.in_kind_value_usd ?? 0), 0);
    const people = await needsNameCount(env, ev.id);
    needName += isPilot(ev) && !PILOT_TAKES_SPONSORS ? 0 : people.listed;
    heldForName += people.held;
    if (isPilot(ev) && !plan) {
      // A free pilot has no sponsor target, so no goal, pace, switch or go/no-go line is said about it.
      clubSections.push({ label, bullets: [PILOT_TAKES_SPONSORS ? `${clubDateWords(ev)}. A free pilot: ${PILOT_WORDS}, for about ${PILOT_GUESTS} guests. Wynn pitches brands for it like any club.` : `${clubDateWords(ev)}. A free pilot: ${PILOT_WORDS}, for about ${PILOT_GUESTS} guests. It goes ahead without a sponsor, and Wynn is not pitching brands for it.`, ev.booking_pack_at ? "Parker has sent you the free rooms he found. Nothing is booked." : "Parker looks for a free room once a sponsor has agreed in writing; until then it has no room. Nothing is booked.", ...stageLines] });
      continue;
    }
    const backup = backupOf(ev);
    const gng = goNoGoOf(ev);
    const overdue = deals.filter((d) => d.pending_step !== null && d.pending_step > 0 && d.pending_since && now.getTime() - Date.parse(d.pending_since) > 2 * 86_400_000);
    if (overdue.length) stuck.push(`${monthWords(ev.month)}: ${overdue.length} follow-up${overdue.length === 1 ? " is" : "s are"} overdue, waiting for your approval (${names(overdue)}).`);
    clubSections.push({
      label,
      bullets: [
        plan ? `${clubDateWords(ev)}.` : `${clubDateWords(ev)}. Backup topic: ${backup?.topic ?? "none"}.`,
        ...(plan ? [`Go/no-go ${dayWords(gng)}.`] : [`Topic switch by ${ev.switch_deadline ? dayWords(ev.switch_deadline) : "no date set"}. Go/no-go ${dayWords(gng)}.`]),
        plan ? `Emailed ${brandsEmailed} brand${brandsEmailed === 1 ? "" : "s"}. ${replies} repl${replies === 1 ? "y" : "ies"}.` : `Emailed ${brandsEmailed} of about ${TLC_EMAILED_TARGET} brands; the pace of ${TLC_WEEKLY_PACE} a week puts it at ${paceDue} by now. ${replies} repl${replies === 1 ? "y" : "ies"}.`,
        `Committed: ${usd(cash)} cash and ${usd(inKind)} in kind. One signed sponsor is enough; at most ${TLC_MAX_SPONSORS_PER_EVENING}.`,
        ...stageLines,
      ],
    });
  }
  if (needName || heldForName) stuck.push(`${needName} listed brand${needName === 1 ? " waits" : "s wait"} for a named person, and the emails to ${heldForName} more are held because nobody there is named. Wynn writes only to a named person and keeps looking; nothing needed from you.`);
  const closed = await closedWithoutReply(env, now, firmScope);
  const sections = [
    { label: "Waiting on you", bullets: yours.length ? yours : ["Nothing. All clear."] },
    ...(stuck.length ? [{ label: "Stuck or coming up", bullets: stuck }] : []),
    ...(closed.length ? [{ label: CLOSED_LABEL, bullets: closed }] : []),
    ...clubSections,
  ];
  const tldr = paused
    ? "Brand emails are paused; the first line below says why and what to do."
    : pending > 0
    ? `${pending} brand email${pending === 1 ? "" : "s"} waiting for your approval; everything else is below, club by club.`
    : "Nothing is waiting on you this week. Where each club stands is below.";
  // DRIFT PREVENTION (13 Nov 2026): one row per deliverable against its best past run. (The monthly read is added
  // by `sendWeeklyRoundup`, because it asks a seat and a preview of this roundup must not.)
  const { driftSection } = await import("./floorLog");
  const drift = await driftSection(env, now, firmScope);
  sections.push({ label: drift.label, bullets: drift.bullets });
  return { tldr, sections, waiting: pending, noticeRef: notice?.ref ?? null };
}

/** Monday's roundup, once per ISO week, from the drip pass. Returns what it did. */
export async function sendWeeklyRoundup(env: Env, now: Date, firmScope = "west-peek", opts: { force?: boolean } = {}): Promise<string> {
  if (!opts.force && !roundupDue(now)) return "not Monday morning yet";
  const week = isoWeekOf(now);
  const claim = await env.WP_OS_DB.prepare("INSERT OR IGNORE INTO tlc_roundup (week, firm_scope, sent_at) VALUES (?1, ?2, ?3)").bind(week, firmScope, now.toISOString()).run();
  if ((claim.meta?.changes ?? 0) === 0) return `this week's roundup (${week}) already went`;
  const r = await buildRoundup(env, now, firmScope);
  const { monthlyRead, markMonthlyRead } = await import("./floorLog");
  const read = await monthlyRead(env, now, firmScope).catch((err) => ({ label: "The monthly read", bullets: [`Not read this week: ${err instanceof Error ? err.message : String(err)}. It is tried again next Monday.`], done: false }));
  if (read) r.sections.push({ label: read.label, bullets: read.bullets });
  const sent = await emailOwner(env, {
    kind: "standing_request",
    employee: "Wynn",
    email: { what: `TLC roundup, week of ${dayWords(now.toISOString())}`, tldr: r.tldr, sections: r.sections },
    objectType: "tlc_roundup",
    objectId: week,
    cardId: null,
    cardKind: null,
    firmScope,
  }).catch(() => [] as string[]);
  if (sent.length === 0) {
    await env.WP_OS_DB.prepare("DELETE FROM tlc_roundup WHERE week = ?1 AND firm_scope = ?2").bind(week, firmScope).run();
    return "the roundup could not be sent; the next pass tries again";
  }
  await env.WP_OS_DB.prepare("UPDATE tlc_roundup SET summary = ?3 WHERE week = ?1 AND firm_scope = ?2").bind(week, firmScope, r.tldr).run();
  // Marked only once she has it: a roundup that did not send leaves the month's read owed.
  if (read?.done) await markMonthlyRead(env, now, firmScope, read.bullets);
  await appendEvent(env, { eventType: "tlc.roundup_sent", actorType: "ai_employee", actorId: "aie_wynn", objectType: "tlc_roundup", objectId: week, firmScope, payload: { waiting: r.waiting, notice: r.noticeRef, to: sent } });
  return `roundup ${week} sent to ${sent.join(", ")}`;
}
