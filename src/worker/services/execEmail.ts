import type { Env } from "../env";
import { appendEvent } from "../events";
import { sendViaResend } from "../effects/resendClient";
import { isCloudflareEmailEnabled, sendViaCloudflare } from "../effects/cloudflareEmailClient";
import { DEVELOPER_ALARM_ENV_KEY, GRADER_RING_ENV_KEY, GRADER_RING_TO, type EmailAttachment, type EmailSendResult } from "../effects/emailTransport";
import { aiOutboundSwitches } from "../../shared/policy/aiOutbound";
import { ASSIGNING_PARTNERS } from "../../shared/intake/partnerAuthority";
import { INTAKE_MAILBOX } from "../../shared/intake/emailTriggers";
import {
  EXTERNAL_EMAIL_APPROVAL_PREFIX,
  ExternalEmailApprovalError,
  assertExternalEmailApprovalValid,
  formatChiefSpendSummary,
  formatExternalEmailApproval,
  laidOutProblems,
  lintExecEmail,
  renderExecEmail,
  type ChiefDailySpendEntry,
  type ExecEmailInput,
  type ExternalEmailApprovalSpec,
} from "../../shared/email/execEmail";

export {
  EXTERNAL_EMAIL_APPROVAL_PREFIX,
  ExternalEmailApprovalError,
  assertExternalEmailApprovalValid,
  formatExternalEmailApproval,
  type ExternalEmailApprovalSpec,
};
import { COMMITTED_RUN_STATUSES } from "../ai/spend";
import { recordThreadDelivery, startThread, tokenForKey } from "./emailThread";
import { answerHeaders, messageReference, threadReference } from "../../shared/email/thread";
import { EmployeeSenderError, employeeSenderHeader } from "../../shared/registry/employeeMail";
import { TLC_BRAND_REPLY_NOTICE_CC_IDS, TLC_PRICING_NOTICE_OBJECT, TLC_RECIPIENTS, isTlcKind, isTlcMail } from "../../shared/tlc/learningClub";
import { partnerByEmail } from "../../shared/registry/partners";
import { activeCorrection, correctPartnerMail } from "./mailCorrection";
import { isOwnerAddress, type OwnerMailKind } from "../../shared/email/ownerMail";
import { gateOwnerMail, HELD_DETAIL } from "./ownerMailGate";

/**
 * TLC MAIL GOES TO SEQUOIA ONLY (owner, 22 Oct 2026: "this is my project"; she tells Scooter
 * herself). Applied HERE, at the one door every employee-to-partner email passes, so no TLC path,
 * present or future, can address anyone else: a TLC message (a TLC card kind, a `tlc_*` object, or
 * a work card whose kind is TLC) is re-addressed to `TLC_RECIPIENTS`, and its cc is cut to it.
 */
export async function isTlcPartnerMail(env: Env, input: { cardKind?: string | null; objectType: string; objectId: string }): Promise<boolean> {
  if (isTlcMail(input)) return true;
  if (input.objectType !== "work_card") return false;
  const row = await env.WP_OS_DB.prepare("SELECT kind FROM work_card WHERE id = ?1").bind(input.objectId).first<{ kind: string | null }>().catch(() => null);
  return isTlcKind(row?.kind ?? null);
}
/**
 * A cc a TLC email may keep: Sequoia, or the partners she named, ON A PRICING EMAIL ONLY (owner, 7 Nov 2026: "Scooter is
 * copied ONLY on pricing emails, never on anything else from Wynn"). The pricing round's object is the one door for him;
 * every other Wynn email, the round-1 approval email included, loses his copy here whatever its caller passed.
 */
export function tlcCcKept(objectType: string, address: string): boolean {
  const a = address.trim().toLowerCase();
  if (TLC_RECIPIENTS.includes(a)) return true;
  const partner = partnerByEmail(a);
  return objectType === TLC_PRICING_NOTICE_OBJECT && partner !== null && TLC_BRAND_REPLY_NOTICE_CC_IDS.includes(partner.firmUserId);
}
export function tlcAddressed(to: readonly string[]): string[] {
  const kept = to.filter((a) => TLC_RECIPIENTS.includes(a));
  return kept.length ? [...new Set(kept)] : [...TLC_RECIPIENTS];
}

/**
 * THE ONE DOOR an email to a partner leaves through (16 Sep 2026).
 *
 * Every email an employee sends a partner — the reply to a request, a finished deliverable,
 * Walker's monthly note, Parker's Room packet, the blog help, and the copy a partner asks Home to
 * send them — is composed as an `ExecEmailInput` (TL;DR, labelled sections, details, footer) and
 * sent from here. Nothing else in `src/worker/services/` may call a transport;
 * `scripts/validate/partner-email-boundary.mjs` fails the build if something does.
 *
 * WHAT IS ENFORCED HERE, IN ORDER:
 *   1. THE DESTINATION. `sendPartnerEmail` sends only to the two partner addresses, whatever a
 *      caller passes. `sendFirmUserCopy` sends only to a firm_user's registered address, and only
 *      because a person pressed the button for their own copy. Neither can reach anyone outside
 *      the firm — founders, LPs, journalists go through the approved external-effect path.
 *   2. THE SWITCH. An employee's mail needs `WP_OS_AI_EMAIL_PARTNERS` on; a partner's own copy
 *      does not, because it is not an employee deciding to write.
 *   3. THE FORMAT. The message is rendered by `renderExecEmail` and then checked by
 *      `lintExecEmail`. A message that fails the lint is NOT sent; the refusal is recorded with
 *      the violations so it is a diagnosable failure, not a quietly ugly email.
 *   4. THE TRANSPORT DEFUSES TRIGGERS, so a quoted "#wpdealflow" cannot re-enter the mailbox.
 *   5. REPLIES GO TO THE INTAKE MAILBOX. Reply-To is os@joinwestpeek.com, so a reply becomes a
 *      routed request like any other, whatever employee address shows as "From" — which is also
 *      why the footer names os@joinwestpeek.com by address rather than inviting a reply to
 *      whichever employee sent it: employee mailboxes carry no inbound MX and would hard-bounce
 *      a reply typed to them directly (22 Sep 2026).
 *   6. IT IS ON THE RECORD either way: one event per attempt, sent or not.
 */

export interface PartnerEmailInput {
  /** The send-once key of a note that may be tried again (`EmailPayload.idempotencyKey`). */
  idempotencyKey?: string;
  /** What this is, for the gate on the owner's inbox (shared/email/ownerMail.ts). */
  kind: OwnerMailKind;
  to: string;
  /** 0253: files the job produced for the partner, already read and base64'd; ≤ 10 MB in total or the composer links them. */
  attachments?: readonly EmailAttachment[];
  /** 0239: partners copied on a finished email. Refused whole if any address is not a partner. */
  cc?: readonly string[];
  email: ExecEmailInput;
  /** What the email is about, for the event spine. */
  objectType: string;
  objectId: string;
  firmScope: string;
  /** The employee (aie_*) or system actor sending it; defaults to the sweep. */
  actorId?: string;
  /** Event names, so a caller's existing tests and readers keep their vocabulary. */
  events?: { sent: string; notSent: string };
  /**
   * The `work_card.kind` this note is about, when it is about one.
   *
   * WHY THE KIND AND NOT ONLY THE CARD. A weekly duty opens a NEW card every week and closes it the
   * same day, so a reply that arrives on Thursday is answering a card that is already DONE. Carrying
   * the kind is what lets the reply steer the WORK — next Monday's run and the one after — rather
   * than a row nothing will read again. See migration 0180.
   */
  cardKind?: string | null;
  /**
   * 21 Sep 2026: an earlier note's thread token. The new message carries it in `References` beside
   * its own, and `In-Reply-To` names it, so a mail client shows one conversation — the RECEIVED
   * that retires a mistaken "blocked" note lands under that note, not beside it.
   */
  replyOnThread?: string | null;
  /**
   * 9 Dec 2026: the partner's own email this answers (its Message-ID, as `inbound_message.message_id` keeps it), so the
   * note sits under it in his inbox. Wins over `replyOnThread`. The caller checks the Message-ID first
   * (`messageReference`); one that is missing or malformed here falls back to `replyOnThread`, as `sendPartnersLetter` does.
   */
  answering?: { messageId: string | null; references?: string | null } | null;
  /**
   * When true, appends the 24h Wren & Walker spend/activity visibility line to the executive email
   * (reads existing spend logs only; NO hard daily dollar budget cap).
   */
  includeChiefSpend?: boolean;
  /**
   * Mandatory hard gate for external-email approval notices: when provided, the rendered subject MUST
   * start with `[ACTION: WILL SEND EXTERNAL EMAIL]` and the rendered body MUST contain the exact
   * verbatim From, To, Cc, Subject, and complete word-for-word body. Throws `ExternalEmailApprovalError`
   * if violated. Internal non-external emails omit this and are unaffected.
   */
  externalEmailApproval?: ExternalEmailApprovalSpec | null;
}

export interface ChiefDailySpendSummary {
  entries: ChiefDailySpendEntry[];
  line: string;
}

const CHIEF_COMMITTED_STATUS_SQL = COMMITTED_RUN_STATUSES.map((s) => `'${s}'`).join(",");
const CHIEF_COMMITTED_COST_SQL = `CASE
  WHEN actual_usage_json IS NOT NULL
    THEN COALESCE(CAST(json_extract(actual_usage_json, '$.cost_usd') AS REAL), 0)
  ELSE COALESCE(CAST(json_extract(cost_estimate_json, '$.estimated_cost_usd') AS REAL), 0)
END`;

/**
 * Plain-English 24h spend & activity summary for Wren and Walker, reading existing `ai_run` and
 * `subscription_seat_run` logs. Visibility only — NO hard daily dollar budget cap (owner ruling 7 Dec 2026).
 */
export async function chiefDailySpendSummary(
  env: Env,
  firmScope = "west-peek",
  now: Date = new Date(),
): Promise<ChiefDailySpendSummary> {
  const since = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
  const [aiRows, seatRows] = await Promise.all([
    env.WP_OS_DB.prepare(
      `SELECT ai_employee_id,
              COUNT(*) AS runs,
              COALESCE(SUM(${CHIEF_COMMITTED_COST_SQL}), 0) AS spend_usd
         FROM ai_run
        WHERE firm_scope = ?1
          AND ai_employee_id IN ('aie_wren', 'aie_walker')
          AND status IN (${CHIEF_COMMITTED_STATUS_SQL})
          AND created_at >= ?2
        GROUP BY ai_employee_id`,
    )
      .bind(firmScope, since)
      .all<{ ai_employee_id: string; runs: number; spend_usd: number }>()
      .catch(() => ({ results: [] as { ai_employee_id: string; runs: number; spend_usd: number }[] })),
    env.WP_OS_DB.prepare(
      `SELECT ai_employee_id,
              COUNT(*) AS seat_runs
         FROM subscription_seat_run
        WHERE firm_scope = ?1
          AND ai_employee_id IN ('aie_wren', 'aie_walker')
          AND status IN ('CLAIMED', 'REPORTED')
          AND created_at >= ?2
        GROUP BY ai_employee_id`,
    )
      .bind(firmScope, since)
      .all<{ ai_employee_id: string; seat_runs: number }>()
      .catch(() => ({ results: [] as { ai_employee_id: string; seat_runs: number }[] })),
  ]);

  const aiMap = new Map((aiRows.results ?? []).map((r) => [r.ai_employee_id, r]));
  const seatMap = new Map((seatRows.results ?? []).map((r) => [r.ai_employee_id, Number(r.seat_runs ?? 0)]));
  const entries: ChiefDailySpendEntry[] = (
    [
      { id: "aie_wren", chief: "Wren" },
      { id: "aie_walker", chief: "Walker" },
    ] as const
  ).map(({ id, chief }) => {
    const ai = aiMap.get(id);
    return {
      chief,
      runs: Number(ai?.runs ?? 0),
      spendUsd: Math.round(Number(ai?.spend_usd ?? 0) * 1_000_000) / 1_000_000,
      seatRuns: seatMap.get(id) ?? 0,
    };
  });
  return { entries, line: formatChiefSpendSummary(entries) };
}

export interface PartnerEmailOutcome {
  sent: boolean;
  to: string;
  reason: string;
  subject: string;
  /** The conversation a reply to this message will be matched to. Null on the copy-to-self path. */
  threadToken?: string | null;
  /** The door turned down the words themselves, so whoever asked can say it differently. Unset on every other failure. */
  wordsRefused?: true;
  /** Nothing was emailed: the note is on the Notifications page and counts as delivered. */
  held?: true;
  /** `sent` is false and the provider may still have it: the request broke off, or it answered 408, 409 or 5xx. */
  unknown?: true;
}

/**
 * WHOSE NAME IS ON IT — the one place any employee's outbound mail resolves its `From` (22 Sep 2026).
 *
 * THE DEFECT THIS CLOSES, seen in production the same day. One card, one employee, TWO sender
 * addresses on TWO domains. Porter's intake notice left as `os@westpeek.ventures` and his
 * finished-work email left as `Porter · West Peek <porter@joinwestpeek.com>` — the same
 * conversation, split across the firm's LP-facing identity and the employee's own, which fragments
 * the thread in the partner's mail client and reads as two correspondents.
 *
 * THE CAUSE WAS AN OMISSION, NOT A WRONG VALUE, which is why `validate:employee-sender` was green
 * throughout: that scan catches a HARDCODED employee address, and there was none. `transport()`
 * simply never set `from` at all, so every message through this door fell through to
 * `sendViaResend`'s `env.WP_OS_EMAIL_FROM` fallback — the FIRM's address. Only
 * `previewApproval.sendApproved` named a sender, so the one lane that went through her preview was
 * the one lane that signed correctly. "Runs but inert" with a plausible-looking result.
 *
 * SO THE SENDER IS RESOLVED HERE AND NOWHERE ELSE, from the roster, through
 * `employeeSenderHeader` — the same function `sendApproved` and `effects/executor.ts` already ask.
 * It THROWS for a name that is not on the roster and that throw is kept: a caller that cannot name
 * an employee has a bug, and a silent fall-back to the firm's address is precisely how this one
 * stayed invisible for a week.
 */
function senderFor(employee: string): { from: string } | { refusal: string } {
  try {
    return { from: employeeSenderHeader(employee) };
  } catch (err) {
    const why = err instanceof EmployeeSenderError ? err.message : err instanceof Error ? err.message : String(err);
    return { refusal: `not sent — no sender could be resolved for "${employee}": ${why}` };
  }
}

async function transport(
  env: Env,
  message: { to: string | readonly string[]; cc?: readonly string[]; subject: string; text: string; html: string; from: string; headers?: Record<string, string>; attachments?: readonly EmailAttachment[] },
  idempotencyKey?: string,
): Promise<EmailSendResult> {
  // A re-read that corrects a wrong-thread answer: under the partner's email, to both, with an apology (mailCorrection.ts).
  const payload = { ...correctPartnerMail(activeCorrection(), message), replyTo: INTAKE_MAILBOX, ...(idempotencyKey ? { idempotencyKey } : {}) };
  return isCloudflareEmailEnabled(env) ? await sendViaCloudflare(env, payload) : await sendViaResend(env, payload);
}

async function record(
  env: Env,
  input: { objectType: string; objectId: string; firmScope: string; actorId: string; actorType: "system" | "ai_employee" | "firm_user" },
  eventType: string,
  payload: Record<string, unknown>,
): Promise<void> {
  await appendEvent(env, {
    eventType,
    actorType: input.actorType,
    actorId: input.actorId,
    objectType: input.objectType,
    objectId: input.objectId,
    firmScope: input.firmScope,
    payload,
  });
}

/**
 * THE DEVELOPER'S STUCK ALARM (owner, 14 Dec 2026: "if something is stuck we should get an email (well me the
 * developer should get an emaiL)" … "seq.taylor@gmail should get those emails and sequoia@westpeek.ventures").
 * The one send that leaves the partner-only rule: it goes to her two developer addresses only
 * (`DEVELOPER_ALARM_TO`, fixed in code), never to anyone else, and only while the email switch is on.
 * Sent once per block: the caller records `work_card.stuck_developer_emailed` and checks it first.
 */
export async function sendDeveloperAlarm(
  env: Env,
  input: { kind: OwnerMailKind; to: readonly string[]; employee: string; rendered: { subject: string; text: string; html: string }; objectId: string; firmScope: string },
): Promise<{ sent: boolean; reason?: string; held?: true }> {
  const actor = { objectType: "work_card", objectId: input.objectId, firmScope: input.firmScope, actorId: "work_sweep", actorType: "system" as const };
  const refuse = async (reason: string) => {
    await record(env, actor, "work_card.stuck_developer_email_failed", { to: [...input.to], subject: input.rendered.subject, reason });
    return { sent: false, reason };
  };
  if (!aiOutboundSwitches(env).toPartners) return refuse("WP_OS_AI_EMAIL_PARTNERS is off");
  const sender = senderFor(input.employee);
  if ("refusal" in sender) return refuse(sender.refusal);
  const gate = await gateOwnerMail(env, { kind: input.kind, to: input.to, subject: input.rendered.subject, text: input.rendered.text, from: input.employee, objectType: actor.objectType, objectId: input.objectId, firmScope: input.firmScope });
  if (gate.held) {
    await record(env, actor, "work_card.stuck_developer_emailed", { to: [...input.to], subject: input.rendered.subject, held: "page" });
    return { sent: true, held: true };
  }
  // Straight to the transport, never through `transport()`: its wrong-thread correction adds the partners.
  const payload = { to: gate.to, subject: input.rendered.subject, text: input.rendered.text, html: input.rendered.html, from: sender.from, headers: { "X-Priority": "1", Importance: "high" }, replyTo: INTAKE_MAILBOX };
  // Without this the send lane refuses her Gmail as "outside the firm" and no alarm ever arrives.
  const alarmEnv = { ...env, [DEVELOPER_ALARM_ENV_KEY]: true } as Env;
  try {
    const result = isCloudflareEmailEnabled(env) ? await sendViaCloudflare(alarmEnv, payload) : await sendViaResend(alarmEnv, payload);
    if (!result.sent) return await refuse(result.detail ?? "the transport refused it");
  } catch (err) {
    return await refuse(err instanceof Error ? err.message.slice(0, 200) : "the send failed");
  }
  await record(env, actor, "work_card.stuck_developer_emailed", { to: [...input.to], subject: input.rendered.subject });
  return { sent: true };
}

/**
 * A notice to the developer alone, by the same fixed lane as the alarm (`DEVELOPER_ALARM_TO`), at normal priority:
 * the emergency Claude key switch going on and going off (her ask, 26 Dec 2026).
 */
export async function sendDeveloperNotice(
  env: Env,
  input: { kind: OwnerMailKind; to: readonly string[]; employee: string; rendered: { subject: string; text: string; html: string }; objectId: string; firmScope: string; record?: { objectType: string; sent: string; failed: string } },
): Promise<{ sent: boolean; reason?: string; held?: true }> {
  const kept = input.record ?? { objectType: "emergency_key", sent: "emergency_key.emailed", failed: "emergency_key.email_failed" };
  const actor = { objectType: kept.objectType, objectId: input.objectId, firmScope: input.firmScope, actorId: "work_sweep", actorType: "system" as const };
  const refuse = async (reason: string) => {
    await record(env, actor, kept.failed, { subject: input.rendered.subject, reason });
    return { sent: false, reason };
  };
  if (!aiOutboundSwitches(env).toPartners) return refuse("WP_OS_AI_EMAIL_PARTNERS is off");
  const sender = senderFor(input.employee);
  if ("refusal" in sender) return refuse(sender.refusal);
  const gate = await gateOwnerMail(env, { kind: input.kind, to: input.to, subject: input.rendered.subject, text: input.rendered.text, from: input.employee, objectType: actor.objectType, objectId: input.objectId, firmScope: input.firmScope });
  if (gate.held) {
    await record(env, actor, kept.sent, { subject: input.rendered.subject, held: "page" });
    return { sent: true, held: true };
  }
  const payload = { to: gate.to, subject: input.rendered.subject, text: input.rendered.text, html: input.rendered.html, from: sender.from, replyTo: INTAKE_MAILBOX };
  const devEnv = { ...env, [DEVELOPER_ALARM_ENV_KEY]: true } as Env;
  try {
    const result = isCloudflareEmailEnabled(env) ? await sendViaCloudflare(devEnv, payload) : await sendViaResend(devEnv, payload);
    if (!result.sent) return await refuse(result.detail ?? "the transport refused it");
  } catch (err) {
    return await refuse(err instanceof Error ? err.message.slice(0, 200) : "the send failed");
  }
  await record(env, actor, kept.sent, { subject: input.rendered.subject });
  return { sent: true };
}

/**
 * An employee emails a partner. The only way one does.
 */
export async function sendPartnerEmail(env: Env, input: PartnerEmailInput): Promise<PartnerEmailOutcome> {
  const tlc = await isTlcPartnerMail(env, input);
  // A TLC email goes to Sequoia, except that a partner who may be copied on it (Scooter, on a pricing email only) may be
  // its only addressee: a reminder goes only to whoever still has to answer (owner, 9 Nov 2026).
  const to = tlc && !tlcCcKept(input.objectType, input.to) ? tlcAddressed([input.to.trim().toLowerCase()])[0]! : input.to.trim().toLowerCase();
  if (tlc) input = { ...input, cc: (input.cc ?? []).filter((a) => tlcCcKept(input.objectType, a)) };
  const emailInput: ExecEmailInput =
    input.includeChiefSpend && !input.email.chiefSpendSummary && !input.email.laidOut
      ? { ...input.email, chiefSpendSummary: (await chiefDailySpendSummary(env, input.firmScope)).line }
      : input.email;
  const rendered = renderExecEmail(emailInput);
  if (input.externalEmailApproval) {
    assertExternalEmailApprovalValid(rendered.subject, rendered.text, input.externalEmailApproval);
  }
  const events = input.events ?? { sent: "deliverable.emailed_to_partner", notSent: "deliverable.email_not_sent" };
  const actor = { objectType: input.objectType, objectId: input.objectId, firmScope: input.firmScope, actorId: input.actorId ?? "work_sweep", actorType: "system" as const };

  if (!ASSIGNING_PARTNERS.includes(to)) {
    return { sent: false, to, reason: `${to} is not one of the two partner addresses; an employee's email goes nowhere else`, subject: rendered.subject };
  }
  // A CC IS HELD TO THE SAME RULE AS THE TO (0239): partners only, or nothing is sent.
  const cc = [...new Set((input.cc ?? []).map((a) => a.trim().toLowerCase()).filter((a) => a && a !== to))];
  const strangerCc = cc.find((a) => !ASSIGNING_PARTNERS.includes(a));
  if (strangerCc) {
    return { sent: false, to, reason: `not sent — cc ${strangerCc} is not one of the two partner addresses; a cc goes nowhere a To could not`, subject: rendered.subject };
  }
  if (!aiOutboundSwitches(env).toPartners) {
    return { sent: false, to, reason: "employees cannot email the partners: WP_OS_AI_EMAIL_PARTNERS is off", subject: rendered.subject };
  }
  const checked = input.objectType === "chief_action_approval" && input.externalEmailApproval
    ? { ...rendered, text: rendered.text.replace(formatExternalEmailApproval(input.externalEmailApproval).block, "[Verified verbatim reply]")
      .replace(/https:\/\/os\.joinwestpeek\.com\/api\/chief-approve\/cap_[a-f0-9-]{36}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "[Approval link]") }
    : rendered;
  const violations = input.email.laidOut ? laidOutProblems(checked) : lintExecEmail(rendered.subject, rendered.text, input.email.employee);
  if (violations.length > 0) {
    const reason = `not sent — the email does not meet the format: ${violations.join("; ")}`;
    await record(env, actor, events.notSent, { to, subject: rendered.subject, detail: reason, provider_message_id: null, violations });
    return { sent: false, to, reason, subject: rendered.subject, wordsRefused: true };
  }
  // BEFORE THE THREAD IS MINTED. An unresolvable sender must not leave an `email_thread` row behind
  // pointing at a conversation that never happened — a reply matched to it would steer real work.
  const sender = senderFor(input.email.employee);
  if ("refusal" in sender) {
    await record(env, actor, events.notSent, { to, subject: rendered.subject, detail: sender.refusal, provider_message_id: null });
    return { sent: false, to, reason: sender.refusal, subject: rendered.subject };
  }

  // THE OWNER'S INBOX (26 Dec 2026): after every refusal, before any thread. An approval to send outside always goes.
  const gate = await gateOwnerMail(env, {
    kind: input.externalEmailApproval ? "approval_request" : input.kind,
    to: [to], cc, subject: rendered.subject, text: rendered.text, from: input.email.employee,
    objectType: input.objectType, objectId: input.objectId, firmScope: input.firmScope,
  });
  /*
   * A NOTE KEPT OFF THE OWNER'S INBOX IS STILL PART OF THEIR CONVERSATION. A follow-up they write about the same work is
   * joined to it by this row (emailRouting.threadFor); without it their second email opens a second job. Written before
   * the sent note's own row, so that one stays the newest.
   */
  const taken = [to, ...cc].find((a) => isOwnerAddress(a) && ![...gate.to, ...gate.cc].includes(a));
  if (taken) {
    try {
      await startThread(env, { objectType: input.objectType, objectId: input.objectId, cardKind: input.cardKind ?? null, employee: input.email.employee, to: taken, subject: rendered.subject, firmScope: input.firmScope });
    } catch (err) {
      console.error("owner mail: the held conversation could not be recorded", err);
    }
  }
  if (gate.held) {
    await record(env, actor, events.sent, { to, ...(cc.length ? { cc } : {}), subject: rendered.subject, detail: HELD_DETAIL, held: "page", provider_message_id: null, thread_token: null });
    return { sent: true, held: true, to, reason: HELD_DETAIL, subject: rendered.subject };
  }
  const sendTo = gate.to[0]!;
  const sendCc = [...gate.to.slice(1), ...gate.cc];

  /*
   * THE THREAD THIS NOTE STARTS — 7 · REPLIES.
   *
   * Every employee-to-partner note now carries a token in its `References` header, and a partner's
   * reply carries it back. That is what lets "not this one" be matched to the search it is about
   * without a code in the subject (which RFC 2047 eats) and without `provider_message_id` (which is
   * not the Message-ID a reply points at — see shared/email/thread.ts, confirmed against both
   * transports' documentation).
   *
   * MINTED BEFORE THE SEND, because a reply can arrive within seconds of one.
   */
  const thread = await startThread(env, {
    objectType: input.objectType,
    objectId: input.objectId,
    cardKind: input.cardKind ?? null,
    employee: input.email.employee,
    to: sendTo,
    subject: rendered.subject,
    firmScope: input.firmScope,
    ...(input.idempotencyKey ? { token: await tokenForKey(input.idempotencyKey) } : {}),
  });

  let result: EmailSendResult;
  let unknown = false;
  try {
    const headers = (input.answering ? answerHeaders(thread.token, input.answering) : null)
      ?? (input.replyOnThread
        ? { References: `${threadReference(input.replyOnThread)} ${thread.headers.References}`, "In-Reply-To": threadReference(input.replyOnThread) }
        : thread.headers);
    result = await transport(env, { to: sendTo, cc: sendCc, subject: rendered.subject, text: rendered.text, html: rendered.html, from: sender.from, headers, ...(input.attachments?.length ? { attachments: input.attachments } : {}) }, input.idempotencyKey);
  } catch (err) {
    // Cloudflare's binding says nothing about what it did before it threw.
    unknown = isCloudflareEmailEnabled(env) || (err as { unknownOutcome?: boolean }).unknownOutcome === true;
    result = { sent: false, provider: "resend", detail: err instanceof Error ? err.message : String(err), provider_message_id: null };
  }
  if (result.sent) await recordThreadDelivery(env, thread.token, result);
  await record(env, actor, result.sent ? events.sent : events.notSent, {
    to: sendTo, ...(sendCc.length ? { cc: sendCc } : {}), subject: rendered.subject, detail: result.detail, provider_message_id: result.provider_message_id,
    thread_token: thread.token,
  });
  return { sent: result.sent, to: sendTo, reason: result.detail, subject: rendered.subject, threadToken: thread.token, ...(unknown ? { unknown: true as const } : {}) };
}

/**
 * ONE MESSAGE, ADDRESSED TO BOTH PARTNERS — the door for something they decide together.
 *
 * Operator, 17 Sep 2026: "One for Rooms, one for Workshops, each addressed to Sequoia and Scooter
 * together. Not one per angle, not one per person."
 *
 * WHY THIS IS NOT `sendPartnerEmail` TWICE, which is what it used to be. Two messages are two
 * conversations about one decision: a reply lands on one of them, and the other partner's copy
 * shows no sign that anything was answered. With a per-packet reply token in the mail (item 7),
 * that is worse than untidy — the second copy carries a code that has already been spent and
 * nothing in front of the reader says so.
 *
 * EVERY GATE IS THE SAME ONE. Destination-restricted to the two assigning partner addresses, the
 * employee switch, the format lint before any transport sees it, Reply-To, and one event per
 * attempt. This adds a recipient list; it does not add a way to reach anybody new.
 */
export async function sendPartnersEmail(
  env: Env,
  input: Omit<PartnerEmailInput, "to"> & { to: readonly string[] },
): Promise<PartnerEmailOutcome & { recipients: string[] }> {
  const asked = input.to.map((a) => a.trim().toLowerCase());
  const to = (await isTlcPartnerMail(env, input)) ? tlcAddressed(asked) : asked;
  const rendered = renderExecEmail(input.email);
  if (input.externalEmailApproval) {
    assertExternalEmailApprovalValid(rendered.subject, rendered.text, input.externalEmailApproval);
  }
  const events = input.events ?? { sent: "deliverable.emailed_to_partner", notSent: "deliverable.email_not_sent" };
  const actor = { objectType: input.objectType, objectId: input.objectId, firmScope: input.firmScope, actorId: input.actorId ?? "work_sweep", actorType: "system" as const };
  const joined = to.join(", ");

  const stranger = to.find((a) => !ASSIGNING_PARTNERS.includes(a));
  if (to.length === 0 || stranger) {
    return { sent: false, to: joined, recipients: to, reason: `${stranger ?? "nobody"} is not one of the two partner addresses; an employee's email goes nowhere else`, subject: rendered.subject };
  }
  if (!aiOutboundSwitches(env).toPartners) {
    return { sent: false, to: joined, recipients: to, reason: "employees cannot email the partners: WP_OS_AI_EMAIL_PARTNERS is off", subject: rendered.subject };
  }
  const violations = input.email.laidOut ? laidOutProblems(rendered) : lintExecEmail(rendered.subject, rendered.text, input.email.employee);
  if (violations.length > 0) {
    const reason = `not sent — the email does not meet the format: ${violations.join("; ")}`;
    await record(env, actor, events.notSent, { to, subject: rendered.subject, detail: reason, provider_message_id: null, violations });
    return { sent: false, to: joined, recipients: to, reason, subject: rendered.subject };
  }
  const sender = senderFor(input.email.employee);
  if ("refusal" in sender) {
    await record(env, actor, events.notSent, { to, subject: rendered.subject, detail: sender.refusal, provider_message_id: null });
    return { sent: false, to: joined, recipients: to, reason: sender.refusal, subject: rendered.subject };
  }

  const gate = await gateOwnerMail(env, {
    kind: input.externalEmailApproval ? "approval_request" : input.kind,
    to, subject: rendered.subject, text: rendered.text, from: input.email.employee,
    objectType: input.objectType, objectId: input.objectId, firmScope: input.firmScope,
  });
  if (gate.held) {
    await record(env, actor, events.sent, { to, subject: rendered.subject, detail: HELD_DETAIL, held: "page", provider_message_id: null });
    return { sent: true, held: true, to: joined, recipients: to, reason: HELD_DETAIL, subject: rendered.subject };
  }
  let result: EmailSendResult;
  try {
    result = await transport(env, { to: gate.to, subject: rendered.subject, text: rendered.text, html: rendered.html, from: sender.from });
  } catch (err) {
    result = { sent: false, provider: "resend", detail: err instanceof Error ? err.message : String(err), provider_message_id: null };
  }
  await record(env, actor, result.sent ? events.sent : events.notSent, {
    to: gate.to, subject: rendered.subject, detail: result.detail, provider_message_id: result.provider_message_id,
  });
  return { sent: result.sent, to: gate.to.join(", "), recipients: gate.to, reason: result.detail, subject: rendered.subject };
}

/**
 * A PLAIN LETTER TO BOTH PARTNERS, ON ONE THREAD (26 Oct 2026) — for a conversation the partners
 * have with an employee in their own words, where the exec layout (TL;DR, labelled sections) would
 * get in the way. First user: the LP deck preview, whose first email the owner wrote word for word
 * ("Hi Scooter and Sequoia, …") and whose replies are "page 4 should say…".
 *
 * EVERY GATE BUT THE LAYOUT IS THE SAME: partner addresses only (To and nothing else), the employee
 * switch, a resolvable employee sender, Reply-To the intake mailbox, one event per attempt. The
 * layout lint is replaced by the plain one below, not dropped: a subject a partner can read, a body
 * that says something, signed by the employee.
 *
 * ONE MESSAGE, ONE THREAD TOKEN in its headers — and a thread row for EACH partner, so a reply from
 * either one, even from a phone that drops the References header, matches this conversation by its
 * subject (emailThread.steerFromReply's fallback reads rows by the replying partner's address).
 */
export function lintPlainLetter(subject: string, text: string, employee: string, opts: { theirSubject?: boolean } = {}): string[] {
  const v: string[] = [];
  if (!subject.trim()) v.push("the subject is empty");
  const maxLen = subject.startsWith(EXTERNAL_EMAIL_APPROVAL_PREFIX) ? 140 : SUBJECT_MAX_PLAIN;
  if (!opts.theirSubject && subject.length > maxLen) v.push(`subject is ${subject.length} characters; the limit is ${maxLen}`);
  if (text.trim().length < 40) v.push("the letter says almost nothing");
  const last = text.trim().split("\n").slice(-2).join(" ");
  if (!last.includes(employee)) v.push(`the letter is not signed by ${employee}`);
  return v;
}
const SUBJECT_MAX_PLAIN = 90;

function plainHtml(text: string): string {
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
  const linked = (s: string) => esc(s).replace(/https:\/\/[^\s<]+/g, (u) => `<a href="${u}">${u}</a>`);
  return `<div style="font:16px/1.55 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#141311;max-width:620px">${text
    .trim()
    .split(/\n{2,}/)
    .map((para) => `<p style="margin:0 0 14px">${para.split("\n").map(linked).join("<br>")}</p>`)
    .join("")}</div>`;
}

export async function sendPartnersLetter(
  env: Env,
  input: {
    /** What this is, for the gate on the owner's inbox (shared/email/ownerMail.ts). */
    kind: OwnerMailKind;
    to: readonly string[];
    employee: string;
    subject: string;
    text: string;
    objectType: string;
    objectId: string;
    firmScope: string;
    actorId?: string;
    replyOnThread?: string | null;
    /**
     * 24 Nov 2026: the partner's own email this answers (its Message-ID and References), so the note
     * sits under it in both inboxes. Wins over `replyOnThread`; a missing or malformed Message-ID
     * falls back to `replyOnThread`, then to a new thread. The subject is then theirs ("Re: …"), so
     * its length is not ours to cap.
     */
    answering?: { messageId: string | null; references?: string | null } | null;
    events?: { sent: string; notSent: string };
    /** 11 Nov 2026: the approved final deck PDF, to the two partners only (services/deckPreview.ts finishDeck). */
    attachments?: readonly EmailAttachment[];
    /** Mandatory hard gate when this partner letter asks to approve an external outbound email. */
    externalEmailApproval?: ExternalEmailApprovalSpec | null;
    /** Called just before the mail is handed to the mail service: a throw before this means nothing left. */
    leaving?: () => void;
  },
): Promise<PartnerEmailOutcome & { recipients: string[] }> {
  if (input.externalEmailApproval) {
    assertExternalEmailApprovalValid(input.subject, input.text, input.externalEmailApproval);
  }
  const to = [...new Set(input.to.map((a) => a.trim().toLowerCase()))];
  const events = input.events ?? { sent: "deliverable.emailed_to_partner", notSent: "deliverable.email_not_sent" };
  const actor = { objectType: input.objectType, objectId: input.objectId, firmScope: input.firmScope, actorId: input.actorId ?? "work_sweep", actorType: "system" as const };
  const joined = to.join(", ");
  const stranger = to.find((a) => !ASSIGNING_PARTNERS.includes(a));
  if (to.length === 0 || stranger) {
    return { sent: false, to: joined, recipients: to, reason: `${stranger ?? "nobody"} is not one of the two partner addresses; an employee's email goes nowhere else`, subject: input.subject };
  }
  if (!aiOutboundSwitches(env).toPartners) {
    return { sent: false, to: joined, recipients: to, reason: "employees cannot email the partners: WP_OS_AI_EMAIL_PARTNERS is off", subject: input.subject };
  }
  const answers = messageReference(input.answering?.messageId) !== null;
  const violations = lintPlainLetter(input.subject, input.text, input.employee, { theirSubject: answers });
  if (violations.length > 0) {
    const reason = `not sent — the letter does not meet the format: ${violations.join("; ")}`;
    await record(env, actor, events.notSent, { to, subject: input.subject, detail: reason, provider_message_id: null, violations });
    return { sent: false, to: joined, recipients: to, reason, subject: input.subject };
  }
  const sender = senderFor(input.employee);
  if ("refusal" in sender) {
    await record(env, actor, events.notSent, { to, subject: input.subject, detail: sender.refusal, provider_message_id: null });
    return { sent: false, to: joined, recipients: to, reason: sender.refusal, subject: input.subject };
  }
  const gate = await gateOwnerMail(env, {
    kind: input.externalEmailApproval ? "approval_request" : input.kind,
    to, subject: input.subject, text: input.text, from: input.employee,
    objectType: input.objectType, objectId: input.objectId, firmScope: input.firmScope,
  });
  if (gate.held) {
    await record(env, actor, events.sent, { to, subject: input.subject, detail: HELD_DETAIL, held: "page", provider_message_id: null, thread_token: null });
    return { sent: true, held: true, to: joined, recipients: to, reason: HELD_DETAIL, subject: input.subject };
  }
  const threads = [];
  for (const address of gate.to) {
    threads.push(await startThread(env, { objectType: input.objectType, objectId: input.objectId, cardKind: null, employee: input.employee, to: address, subject: input.subject, firmScope: input.firmScope }));
  }
  const thread = threads[0]!;
  let result: EmailSendResult;
  let unknown = false;
  try {
    const headers = (input.answering ? answerHeaders(thread.token, input.answering) : null)
      ?? (input.replyOnThread
        ? { References: `${threadReference(input.replyOnThread)} ${thread.headers.References}`, "In-Reply-To": threadReference(input.replyOnThread) }
        : thread.headers);
    input.leaving?.();
    result = await transport(env, { to: gate.to, subject: input.subject, text: input.text.trim(), html: plainHtml(input.text), from: sender.from, headers, ...(input.attachments?.length ? { attachments: input.attachments } : {}) });
  } catch (err) {
    // As in sendPartnerEmail: a send that broke part way may have arrived, so the caller must not send it again.
    unknown = isCloudflareEmailEnabled(env) || (err as { unknownOutcome?: boolean }).unknownOutcome === true;
    result = { sent: false, provider: "resend", detail: err instanceof Error ? err.message : String(err), provider_message_id: null };
  }
  if (result.sent) for (const t of threads) await recordThreadDelivery(env, t.token, result);
  await record(env, actor, result.sent ? events.sent : events.notSent, {
    to: gate.to, subject: input.subject, detail: result.detail, provider_message_id: result.provider_message_id, thread_token: thread.token,
  });
  return { sent: result.sent, to: gate.to.join(", "), recipients: gate.to, reason: result.detail, subject: input.subject, threadToken: thread.token, ...(unknown ? { unknown: true as const } : {}) };
}

/**
 * A partner asks Home to email them a copy of something already prepared for them. Same layout,
 * same transport, no employee switch — a person pressed the button for their own inbox. The
 * recipient is a `firm_user` row the caller resolved; a typed address cannot reach this.
 */
export async function sendFirmUserCopy(
  env: Env,
  input: { recipient: { id: string; email: string }; email: ExecEmailInput; objectType: string; objectId: string; firmScope: string; byFirmUserId: string },
): Promise<PartnerEmailOutcome> {
  const rendered = renderExecEmail(input.email);
  const to = input.recipient.email.trim().toLowerCase();
  const actor = { objectType: input.objectType, objectId: input.objectId, firmScope: input.firmScope, actorId: input.byFirmUserId, actorType: "firm_user" as const };
  const violations = input.email.laidOut ? laidOutProblems(rendered) : lintExecEmail(rendered.subject, rendered.text, input.email.employee);
  if (violations.length > 0) {
    const reason = `not sent — the email does not meet the format: ${violations.join("; ")}`;
    await record(env, actor, "deliverable.emailed", { to: input.recipient.id, sent: false, provider: null, detail: reason, violations });
    return { sent: false, to, reason, subject: rendered.subject };
  }
  /*
   * THE EMPLOYEE SIGNS THIS ONE TOO. A partner pressing "email me a copy" is asking for the copy
   * of an employee's work; the message is that employee's words, so it carries that employee's
   * name — not the firm's generic address, which is what the missing `from` used to make it.
   */
  const sender = senderFor(input.email.employee);
  if ("refusal" in sender) {
    await record(env, actor, "deliverable.emailed", { to: input.recipient.id, sent: false, provider: null, detail: sender.refusal });
    return { sent: false, to, reason: sender.refusal, subject: rendered.subject };
  }
  let result: EmailSendResult;
  try {
    result = await transport(env, { to, subject: rendered.subject, text: rendered.text, html: rendered.html, from: sender.from });
  } catch (err) {
    result = { sent: false, provider: "resend", detail: err instanceof Error ? err.message : String(err), provider_message_id: null };
  }
  await record(env, actor, "deliverable.emailed", { to: input.recipient.id, sent: result.sent, provider: result.provider, detail: result.detail });
  return { sent: result.sent, to, reason: result.detail, subject: rendered.subject };
}

/**
 * The outside grader's "can this chief send mail" test (agents plan p0-grader). One fixed address, TEST in capitals,
 * nothing in it but the check's own two codes. Straight to the transport, as the developer alarm goes, and no owner
 * gate: nobody reads the grader's address.
 */
export async function sendGraderRing(env: Env, input: { employee: string; nonce: string; word: string }): Promise<{ sent: boolean }> {
  if (!aiOutboundSwitches(env).toPartners) return { sent: false };
  const sender = senderFor(input.employee);
  if ("refusal" in sender) return { sent: false };
  const subject = `TEST grader ring ${input.nonce}: ${input.word}`;
  const text = `TEST. The outside grader's morning check that ${input.employee} can send mail. Nothing to do.`;
  const payload = { to: GRADER_RING_TO, subject, text, html: `<p>${text}</p>`, from: sender.from, replyTo: INTAKE_MAILBOX, idempotencyKey: `grader-ring-${input.nonce}-${input.word}` };
  const ringEnv = { ...env, [GRADER_RING_ENV_KEY]: true } as Env;
  const result = isCloudflareEmailEnabled(env) ? await sendViaCloudflare(ringEnv, payload) : await sendViaResend(ringEnv, payload);
  return { sent: result.sent };
}
