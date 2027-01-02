import { SEND_UNCONFIRMED } from "../../shared/email/sendUnconfirmed";
import { infoMailbox, sendAsInfo } from "../services/firmMailbox";
import type { Env } from "../env";
import { MailHeld, agentMailRefusal, mailStop, type Letter } from "../services/agentMailGate";
import { operatingStopped } from "../services/chiefControls";
import { appendEvent } from "../events";
import { EFFECT_TYPE_ACTION_KEYS } from "../../shared/registry/actionTypes";
import { authorize, HOME_FIRM_SCOPE, type Actor } from "../services/authorize";
import { consumeApprovalCard } from "../services/approvals";
import { fromAddressFor } from "../services/sendAs";
import { trySendAsPartner } from "../services/googleConnect";
import { emailSendBlockedReason, isEmailSendEnabled, sendViaResend } from "./resendClient";
import { aiOutboundSwitches, audienceOf, mayAiEmail } from "../../shared/policy/aiOutbound";
import { outsideEmailAllowed } from "../services/outsideEmail";
import { isPartnerEmail, PARTNERS, PARTNER_EMAILS } from "../../shared/registry/partners";
import { employeeSenderAddress } from "../../shared/registry/employeeMail";
import { DEVELOPER_ALARM_ENV_KEY, OUTBOUND_ATTACHMENTS_MAX_BYTES, assertPreviewLane, attachmentsBytes, isPreviewEnv, SendBlocked, type EmailAttachment, type EmailSendResult } from "./emailTransport";
import { ASSIGNING_PARTNERS } from "../../shared/intake/partnerAuthority";
import { INTAKE_MAILBOX } from "../../shared/intake/emailTriggers";
import { INFO_INBOX_JOB, TLC_BRAND_SALES_JOB } from "../../shared/policy/outsideEmail";
import { brandEmailHtml } from "../../shared/tlc/brandFooter";
import { footerAtSend } from "../services/outsideFooter";
import { aiMemberLine } from "../../shared/email/aiLine";
import { CHIEF_NAME, type Chief } from "../../shared/work/supervision";
import { DEVELOPER_ALARM_TO } from "../../shared/work/stuckAlarm";
import { TLC_OWNER } from "../../shared/tlc/learningClub";
import { GMAIL_COMPOSE_SCOPE, sendViaGmail, type GmailMessage } from "./googleClient";
import { chiefCalendarEventRequest, uploadToDrive, writeChiefWorkspace, type workspaceWriteRequest } from "./chiefGoogleWorkspace";
import type { Upload } from "./chiefDriveUpload";
import { NEEDS_BOTH, needsBothPartners } from "../services/bothPartners";
import { SPONSOR_LANE_ONLY, sponsorMailRefusal, type OutgoingMail } from "../services/sponsorMailGate";
import PostalMime from "postal-mime";
import { serviceAccountToken } from "./googleWorkspaceClient";
import { TLC_HANDS_OFF_POLICY } from "../../shared/tlc/handsOff";
import { unsubscribeHeaders } from "../../shared/email/unsubscribe";
import {
  cloudflareEmailBlockedReason,
  isCloudflareEmailEnabled,
  sendViaCloudflare,
} from "./cloudflareEmailClient";

/**
 * External-effect executor — the ONLY module in the system allowed to execute an
 * external effect (send, publish, external write). Enforced by the static scan in
 * scripts/validate/no-unauthorized-effects.mjs.
 *
 * Every execution:
 * 1. verifies the authorization receipt through authorize() (approved approval_card
 *    matching the effect action key AND this exact request object, decided by a
 *    human with the required role, not already consumed),
 * 2. performs the effect through a per-effect-type adapter — ALL adapters are LOCAL
 *    SIMULATIONS in the initial build (no real sends; simulated delivery detail is
 *    recorded),
 * 3. consumes the receipt (approved → executed) so it can never be replayed,
 * 4. appends an effect.executed event carrying the receipt id (D15).
 */

export interface ExternalEffectRequestRow {
  id: string;
  effect_type: string;
  destination: string;
  payload_json: string;
  authorization_receipt_id: string | null;
  state: string;
  requested_by_type: string;
  requested_by_id: string;
  approval_card_id: string | null;
  created_at: string;
  executed_at: string | null;
  /** The address the message went out AS, written at execution. Null on rows written before 0156. */
  sender_address?: string | null;
  gmail_message_id?: string | null;
  gmail_thread_id?: string | null;
  rfc_message_id?: string | null;
  /** 0265: the named job this email belongs to (OUTSIDE_EMAIL_JOBS), for her Outside email list. */
  outside_job?: string | null;
  /** 0265: the work card this email belongs to, for her Outside email list. */
  work_card_id?: string | null;
}

export class EffectError extends Error {
  /** True when the message may already have gone. Nothing may send it again on its own. */
  unknownOutcome = false;

  constructor(
    public status: number,
    public code: string,
    detail?: string,
  ) {
    super(detail ?? code);
  }
}

export interface SimulatedDelivery {
  /** false once a real transport carried it. Named `simulated` for compatibility with existing
      receipts and events, which already record this field. */
  simulated: boolean;
  channel: string;
  destination: string;
  summary: string;
  delivered_at: string;
  /** Provider message id when a real send happened. Null for a simulation. */
  provider_message_id?: string | null;
  gmail_message_id?: string | null;
  gmail_thread_id?: string | null;
  rfc_message_id?: string | null;
  /**
   * The address the message actually went out AS.
   *
   * ON THE RECORD RATHER THAN IN THE PROSE. The From has always been in the summary string — "as
   * preston@… via Resend" — which is unqueryable, so "did any employee ever send from the wrong
   * domain" needed a human to read every receipt. It took an operator noticing a signature to catch
   * it, which is not a control. It is the address USED, not the one that should have been.
   */
  sender_address?: string | null;
}

/**
 * Per-effect-type adapters. LOCAL SIMULATION ONLY — no network egress exists here;
 * the static scan rejects any outbound fetch outside localhost in worker code.
 */
const ADAPTERS: Readonly<Record<string, (request: ExternalEffectRequestRow) => SimulatedDelivery>> = {
  "email.send": (request) => ({
    simulated: true,
    channel: "email",
    destination: request.destination,
    summary: `Simulated email delivery to ${request.destination} (no message left the system)`,
    delivered_at: new Date().toISOString(),
  }),
  "message.send": (request) => ({
    simulated: true,
    channel: "message",
    destination: request.destination,
    summary: `Simulated message delivery to ${request.destination} (no message left the system)`,
    delivered_at: new Date().toISOString(),
  }),
  "webhook.post": (request) => ({
    simulated: true,
    channel: "webhook",
    destination: request.destination,
    summary: `Simulated webhook POST to ${request.destination} (no request left the system)`,
    delivered_at: new Date().toISOString(),
  }),
};

export function isKnownEffectType(effectType: string): boolean {
  return effectType in ADAPTERS && effectType in EFFECT_TYPE_ACTION_KEYS;
}

export interface EffectExecutionResult {
  request: ExternalEffectRequestRow;
  delivery: SimulatedDelivery;
  receipt_id: string;
}

/** Set when the send step starts (mailbox sign-in included): from then on the request's one attempt is used up. */
type Wire = { called: boolean };

/**
 * A LEARNING CLUB BRAND EMAIL GOES FROM HER OWN GMAIL (owner, 24 Oct 2026: she signs these, so they come from her
 * and sit in her Sent folder). They used to leave through the firm transport as the employee who drafted them,
 * with her name only in the signature: nothing in her Sent folder, and a reply threaded against nothing.
 *
 * THE ROUTE: the firm's service account, delegated on her domain, impersonates her mailbox under `gmail.compose`
 * (which covers `messages.send`; `gmail.send` was never delegated) and sends through Gmail itself. Replies go to
 * her and to the intake mailbox (Reply-To, unchanged), so the inbound door still sees a brand's answer by its
 * address; the intake mailbox also gets a blind copy of what went out, which the door files without a card.
 *
 * REFUSES RATHER THAN FALLING BACK. A brand email signed by her must not leave under anybody else's address, so a
 * refused token or send fails the effect (the drip marks it FAILED with the reason). The approval and the warm-up
 * cap are untouched: this runs only inside `executeExternalEffect`, after `authorize()` passed, and the outside
 * lane is asserted here exactly as the firm transports assert it.
 */
async function brandMailAsOwner(
  env: Env,
  requestId: string,
  receiptId: string | undefined,
  message: { to: string; cc?: readonly string[]; subject: string; text: string; replyTo?: readonly string[]; attachments?: readonly EmailAttachment[]; inReplyTo?: string; threadId?: string; references?: readonly string[] },
  wire: Wire,
): Promise<EmailSendResult> {
  // Her decision on this card (a follow-up's is the one her yes to email 1 gave it), or the hands-off policy's on an answer.
  const herApproval = receiptId ? await env.WP_OS_DB.prepare(
    `SELECT 1 FROM approval_card a JOIN firm_user u ON u.id = a.decided_by
      WHERE a.id = ?1 AND a.state = 'approved' AND a.action_key = 'effect.email.send'
        AND a.object_type = 'external_effect_request' AND a.object_id = ?2 AND lower(u.email) = ?3`,
  ).bind(receiptId, requestId, TLC_OWNER.email.toLowerCase()).first() : null;
  // Hands off until money or booking (owner, 15 Dec 2026; shared/tlc/handsOff.ts): a card the policy decided, for this
  // request, passes only while the policy still covers it, read now.
  const handsOff = !herApproval && receiptId ? await (async () => {
    const card = await env.WP_OS_DB.prepare(
      `SELECT 1 FROM approval_card WHERE id = ?1 AND state = 'approved' AND action_key = 'effect.email.send'
        AND object_type = 'external_effect_request' AND object_id = ?2 AND decided_by = ?3`,
    ).bind(receiptId, requestId, TLC_HANDS_OFF_POLICY).first();
    if (!card) return false;
    const { handsOffCovers } = await import("../services/tlcHandsOff");
    return (await handsOffCovers(env, requestId)).ok;
  })() : false;
  if (!herApproval && !handsOff) throw new Error("TLC_BRAND_OWNER_APPROVAL_REQUIRED: nothing sent; this email needs her approval");
  /*
   * WYNN NEVER DROPS THE THREAD (owner, 13 Nov 2026: "the pinecone latest email did not go in the thread it should
   * have … never drop the thread!!!"). Only a brand's very first email (the drip's step 1) starts a conversation.
   * Every other email to a brand (a follow-up, an answer, a proposal, a pricing resend) is a reply ON that brand's
   * conversation: it carries Gmail's conversation id AND the Message-ID it answers. One without both is refused here,
   * at the one door every brand email leaves by, and nothing goes out.
   */
  const firstEmail = await env.WP_OS_DB.prepare("SELECT 1 FROM tlc_drip_message WHERE effect_request_id = ?1 AND step = 0").bind(requestId).first();
  if (!firstEmail && !(message.threadId && message.inReplyTo)) {
    throw new Error("NAMED STOP [TLC_BRAND_THREAD_REQUIRED]: nothing sent; this email is not a reply on the brand's conversation thread");
  }
  return sendBrandGmail(env, message, [INTAKE_MAILBOX], wire, async (letter) => {
    const held = await agentMailRefusal(env, letter, { effectRequestId: requestId, receiptId });
    if (held) throw mailStop(held);
  });
}

/** The brand lane's transport: the footer's one-click headers are read from the words, here as on every brand send. */
async function sendBrandGmail(
  env: Env,
  message: Parameters<typeof brandMailAsOwner>[3],
  bcc: readonly string[],
  wire?: Wire,
  check?: (letter: Letter) => Promise<void>,
): Promise<EmailSendResult> {
  // Reply-all: a copied address is held to the outside-mail rule exactly like `to` (each one on her approval).
  assertPreviewLane(env, { to: message.to, ...(message.cc?.length ? { cc: message.cc } : {}), subject: message.subject, text: message.text });
  const raw = {
    to: message.to,
    ...(message.cc?.length ? { cc: message.cc } : {}),
    from: TLC_OWNER.email,
    fromName: TLC_OWNER.name,
    subject: message.subject,
    text: message.text,
    // The same words as HTML, so the mailing-address footer sits small and muted under the signature.
    html: brandEmailHtml(message.text),
    ...(message.replyTo?.length ? { replyTo: message.replyTo } : {}),
    ...(bcc.length ? { bcc } : {}),
    ...(message.attachments?.length ? { attachments: message.attachments } : {}),
    ...(message.inReplyTo ? { inReplyTo: message.inReplyTo } : {}),
    ...(message.threadId ? { threadId: message.threadId } : {}),
    ...(message.references?.length ? { references: message.references } : {}),
  };
  await check?.({ ...raw, to: [raw.to] });
  // Signing in to the mailbox is the first step of the send: a failure from here on uses the attempt up.
  if (wire) wire.called = true;
  const token = await serviceAccountToken(env, [GMAIL_COMPOSE_SCOPE], TLC_OWNER.email);
  const sent = await sendViaGmail(token, raw);
  return { sent: true, provider: "gmail", provider_message_id: sent.id, gmail_thread_id: sent.threadId, rfc_message_id: sent.messageId, detail: `Delivered to ${message.to} as ${TLC_OWNER.email} through her own Gmail${bcc.length ? ` (copy to ${bcc.join(", ")})` : ""}` };
}

/**
 * THE ONE-CLICK PROOF SEND (owner, 26 Dec 2026). One marked TEST email through the brand lane itself (the footer at the
 * send, TLC_OWNER's Gmail, the same headers), so the received message's DKIM signature can be read for real. The
 * recipient is fixed here, the developer's own outside inbox, and no caller can name another. It files no approval card
 * and touches no brand record; the send switch and the operating stop both apply.
 */
export async function executeOutsideEmailTest(env: Env): Promise<EmailSendResult> {
  if (isPreviewEnv(env) || await operatingStopped(env) || !isEmailSendEnabled(env)) {
    throw new Error("OUTSIDE_EMAIL_TEST_REFUSED: nothing sent; the send switch is off, West Peek is stopped, or this is a preview");
  }
  const to = DEVELOPER_ALARM_TO[0]!;
  const words = "TEST - West Peek one-click unsubscribe proof. Nothing is being sold and no reply is needed.\n\nThis is here to show the unsubscribe button your mail app offers on our outside email.\n\nTEST";
  const text = await footerAtSend(env, { words, to: [to], brand: true });
  const message = { to, subject: "TEST: West Peek one-click unsubscribe proof", text };
  // Without the developer marker the send lane refuses her own Gmail as outside the firm. It clears DEVELOPER_ALARM_TO only.
  const result = await sendBrandGmail({ ...env, [DEVELOPER_ALARM_ENV_KEY]: true } as Env, message, []);
  await appendEvent(env, {
    eventType: "email.outside_test_sent",
    actorType: "system",
    actorId: "developer_outside_email_test",
    objectType: "outside_email_test",
    objectId: result.provider_message_id ?? "unknown",
    firmScope: HOME_FIRM_SCOPE,
    payload: { test: true, provider: result.provider, rfc_message_id: result.rfc_message_id ?? null },
  });
  return result;
}

/**
 * Perform the effect itself, AFTER authorization has already passed.
 *
 * Only `email.send` has a real transport, and now there are two of them. CLOUDFLARE IS TRIED FIRST
 * because it is a binding: nothing about it calls fetch(), so it needs no egress exemption and no
 * third-party credential, and it cannot be reached by code that was not given the binding. Resend
 * stays as the fallback and still works exactly as before — this is a preference, not a removal.
 *
 * EITHER WAY BOTH SWITCHES APPLY. A transport being available has never been consent to start
 * emailing people. When neither is on, the effect still succeeds as a recorded simulation, because
 * the approval was genuinely granted and swallowing it would lose the receipt. The summary says
 * which of the three happened, so nobody has to guess whether a message actually went out.
 */
async function performEffect(env: Env, request: ExternalEffectRequestRow, receiptId: string | undefined, wire: Wire): Promise<SimulatedDelivery> {
  const cloudflareReady = isCloudflareEmailEnabled(env);
  if (request.effect_type === "email.send" && (cloudflareReady || isEmailSendEnabled(env))) {
    const payload = JSON.parse(request.payload_json || "{}") as { subject?: string; text?: string; body?: string; mailbox?: unknown; reply_to?: unknown; attachments?: unknown; in_reply_to?: unknown; gmail_thread_id?: unknown; references?: unknown };
    // WHOSE NAME IS ON IT. A partner who has turned on "send as me" has their approved messages go
    // out under their own address instead of the firm's; everyone else, and every unattributed
    // request, stays as the firm. Resolved from the person who REQUESTED the effect rather than
    // whoever executed it — the request is the authorship, and the approval is a separate act.
    const requestedBy = request.requested_by_type === "HUMAN" ? request.requested_by_id : null;
    /*
     * AN EMPLOYEE SIGNS THEIR OWN NAME, ON WEST PEEK'S OWN DOMAIN.
     *
     * Operator, 9 Sep 2026: "why dont any of the ai employees from os.joinwestpeek.com have emails
     * from @joinwestpeek.com". They did not because they had no sender identity at all — every
     * employee's mail went out as the firm's `WP_OS_EMAIL_FROM` — and when one was wired to a
     * notifier by hand it borrowed Boss OS's, so a West Peek employee signed three emails from
     * `preston@sequoiataylor.com`, the domain of a DIFFERENT BUSINESS.
     *
     * REFUSES RATHER THAN FALLING BACK. `employeeSenderAddress` throws for a name that is not on
     * the roster, and that throw is allowed to fail the effect: the mail is not sent, the receipt
     * is not consumed, and the request records FAILED. Quietly sending as the firm instead is what
     * kept the original defect invisible — the message went out, it looked fine, and nobody learned
     * that the sender had never been resolved. See `shared/registry/employeeMail.ts` for why
     * `westpeek.ventures` is refused to an employee: it is the LP-facing identity, and mail from
     * `preston@westpeek.ventures` reads to an outsider as a person at the fund.
     */
    let from: string | undefined;
    // FROM THE FIRM'S INFO MAILBOX (her words, 14 Dec 2026): sent through Gmail itself, so it is in the mailbox's Sent and
    // a reply comes back to the same conversation. Never another sender if Google refuses (services/firmMailbox.ts).
    const asInfo = payload.mailbox === "info" && request.requested_by_type === "AI" && request.outside_job === INFO_INBOX_JOB;
    // A brand email for the Learning Club is HERS: she signs it, so it comes from her (see brandMailAsOwner).
    const ownerSigned = request.outside_job === TLC_BRAND_SALES_JOB;
    if (ownerSigned) {
      from = TLC_OWNER.email;
    } else if (asInfo) {
      from = infoMailbox(env) ?? undefined;
    } else if (request.requested_by_type === "AI") {
      const employee = await env.WP_OS_DB.prepare("SELECT name FROM ai_employee WHERE id = ?1 OR name = ?1")
        .bind(request.requested_by_id)
        .first<{ name: string }>();
      from = employeeSenderAddress(employee?.name ?? request.requested_by_id);
    } else {
      from = (await fromAddressFor(env, requestedBy)) ?? undefined;
    }

    /*
     * REPLY-TO AND A PDF (22 Oct 2026, the Learning Club). An approved email may say where replies
     * go, but only to a partner or the firm's intake mailbox: never a stranger. It may carry PDFs
     * (the brand pitch after a yes), within the attachment cap. Anything else in either field is
     * dropped rather than sent.
     */
    const replyTo = (Array.isArray(payload.reply_to) ? payload.reply_to : [])
      .map((a) => String(a).trim().toLowerCase())
      .filter((a) => ASSIGNING_PARTNERS.includes(a) || a === INTAKE_MAILBOX);
    const attachments = (Array.isArray(payload.attachments) ? payload.attachments : [])
      .filter((a): a is EmailAttachment => !!a && typeof a === "object" && (a as EmailAttachment).contentType === "application/pdf" && typeof (a as EmailAttachment).content === "string" && typeof (a as EmailAttachment).filename === "string");
    const message = {
      to: request.destination,
      subject: payload.subject ?? "(no subject)",
      text: payload.text ?? payload.body ?? "",
      from,
      ...(replyTo.length ? { replyTo } : {}),
      ...(attachments.length && attachmentsBytes(attachments) <= OUTBOUND_ATTACHMENTS_MAX_BYTES ? { attachments } : {}),
      ...(typeof payload.gmail_thread_id === "string" && /^[a-zA-Z0-9_-]{1,200}$/.test(payload.gmail_thread_id) ? { threadId: payload.gmail_thread_id } : {}),
      ...(typeof payload.in_reply_to === "string" && /^[^\s<>]{3,300}$/.test(payload.in_reply_to) ? { inReplyTo: payload.in_reply_to } : {}),
      ...(Array.isArray(payload.references) ? { references: payload.references.filter((x): x is string => typeof x === "string" && /^[^\s<>]{3,300}$/.test(x)).slice(-30) } : {}),
    };
    // Reply-all to a brand (2 Nov 2026): the copied addresses go only on her own-mailbox lane, never another transport.
    const cc = (Array.isArray((payload as { cc?: unknown }).cc) ? (payload as { cc: unknown[] }).cc : [])
      .map((a) => String(a).trim().toLowerCase()).filter((a) => /^[^\s@<>,]+@[^\s@<>,]+\.[a-z]{2,}$/.test(a));
    // THE FOOTER GOES ON AT THE SEND (26 Dec 2026), so a draft filed before it existed, and a brand email that goes as
    // Wynn, still carry a working unsubscribe link. Mail a partner typed is theirs and is left as typed (the owner's ruling,
    // 26 Dec 2026); a request a machine login filed is recorded as HUMAN too, so the person is looked up.
    const typedBy = request.requested_by_type === "HUMAN"
      ? await env.WP_OS_DB.prepare("SELECT email FROM firm_user WHERE id = ?1").bind(request.requested_by_id).first<string>("email")
      : null;
    if (ownerSigned || !typedBy || !isPartnerEmail(typedBy)) {
      // A chief's draft filed before its AI line existed gets the line now (a failed read fails the send).
      const chief = ownerSigned ? null : await env.WP_OS_DB.prepare("SELECT chief_id FROM chief_correspondence WHERE effect_id = ?1")
        .bind(request.id).first<{ chief_id: string }>();
      message.text = await footerAtSend(env, {
        words: message.text, to: [request.destination, ...(ownerSigned ? cc : [])], brand: ownerSigned,
        ...(chief ? { said: aiMemberLine(CHIEF_NAME[chief.chief_id as Chief] ?? "an assistant") } : {}),
      });
    }
    const infoName = asInfo
      ? `${(await env.WP_OS_DB.prepare("SELECT name FROM ai_employee WHERE id = ?1").bind(request.requested_by_id).first<{ name: string }>())?.name ?? "West Peek"} at West Peek`
      : undefined;
    // THE LAST LOOK, on the words as they leave (services/agentMailGate.ts). Before any transport, and outside the
    // fall-through below, so a refusal is never retried by a second one. Mail a partner typed needs no line, and is still
    // held when it is signed as the other partner.
    if (!ownerSigned) {
      const held = await agentMailRefusal(env, { from: from ?? env.WP_OS_EMAIL_FROM, fromName: infoName, to: [message.to], text: message.text },
        { effectRequestId: request.id, receiptId, typedBy });
      if (held) throw mailStop(held);
    }
    // THROUGH THE PARTNER'S OWN GMAIL WHEN THEY HAVE GRANTED IT. Mail sent under a partner's address
    // via the firm transport is legitimate and arrives, but Gmail has never heard of it — so it is
    // absent from their Sent folder and a reply threads against nothing. Sent through Gmail it
    // simply IS their email.
    //
    // Only when they are sending as themselves AND granted gmail.send; anything else, including a
    // Gmail attempt that comes back refused, falls to the firm transport rather than not sending.
    let result: EmailSendResult | null = null;
    if (asInfo) {
      assertPreviewLane(env, { to: message.to, subject: message.subject, text: message.text });
      wire.called = true;
      const sent = await sendAsInfo(env, { to: message.to, subject: message.subject, text: message.text, fromName: infoName!,
        ...(message.inReplyTo ? { inReplyTo: message.inReplyTo } : {}), ...(message.threadId ? { threadId: message.threadId } : {}), ...(message.references ? { references: message.references } : {}) });
      result = { sent: true, provider: "gmail", provider_message_id: sent.id, gmail_thread_id: sent.threadId, rfc_message_id: sent.messageId, detail: `Delivered to ${message.to} from the info mailbox` };
    } else if (ownerSigned) {
      result = await brandMailAsOwner(env, request.id, receiptId, { ...message, ...(cc.length ? { cc } : {}) }, wire);
    } else if (requestedBy && from && from !== env.WP_OS_EMAIL_FROM) {
      try {
        wire.called = true;
        const gmail = await trySendAsPartner(env, requestedBy, { ...message, from });
        if (gmail) {
          result = {
            sent: true,
            provider: "gmail",
            provider_message_id: gmail.id,
            gmail_thread_id: gmail.threadId,
            rfc_message_id: gmail.messageId,
            detail: `Delivered to ${message.to} as ${from} through their own Gmail`,
          };
        }
      } catch (err) {
        // Google's answer was lost: it may have gone, so a second transport would send it twice.
        if ((err as { unknownOutcome?: boolean }).unknownOutcome === true) throw err;
        // Refused by Google — fall through to the firm transport rather than dropping the message.
        result = null;
      }
    }

    const headers = unsubscribeHeaders(message.text);
    const firm = headers ? { ...message, headers } : message;
    if (!result) wire.called = true;
    result ??= cloudflareReady
      ? await sendViaCloudflare(env, firm)
      : await sendViaResend(env, firm);
    return {
      simulated: !result.sent,
      channel: "email",
      destination: request.destination,
      summary: result.detail,
      delivered_at: new Date().toISOString(),
      provider_message_id: result.provider_message_id,
      gmail_message_id: result.provider === "gmail" ? result.provider_message_id : null,
      gmail_thread_id: result.gmail_thread_id ?? null,
      rfc_message_id: result.rfc_message_id ?? null,
      sender_address: from ?? env.WP_OS_EMAIL_FROM ?? null,
    };
  }

  if (request.effect_type === "email.send") {
    // Report the Cloudflare reason when a binding is present — that is the path the operator is
    // most likely mid-setup on. Otherwise the Resend reason, which is the older configured route.
    const why =
      (env.EMAIL ? cloudflareEmailBlockedReason(env) : null) ??
      emailSendBlockedReason(env) ??
      "email sending is not enabled";
    return {
      simulated: true,
      channel: "email",
      destination: request.destination,
      summary: `Approved and recorded, NOT sent — ${why}`,
      delivered_at: new Date().toISOString(),
      provider_message_id: null,
    };
  }

  return ADAPTERS[request.effect_type]!(request);
}

/**
 * Execute an external effect. Refuses (throws EffectError) unless authorize()
 * returns ALLOW backed by a valid, unconsumed, object-matching approved receipt.
 */
export async function executeExternalEffect(
  env: Env,
  actor: Actor,
  requestId: string,
  receiptId: string | undefined,
): Promise<EffectExecutionResult> {
  if (actor.type !== "HUMAN" && await operatingStopped(env)) throw new EffectError(409, "operations_paused", "The owner paused West Peek OS agents.");
  /*
   * A PREVIEW NEVER EXECUTES AN EXTERNAL EFFECT — the second of the two stops that make
   * "no external effects, ever" structural rather than remembered (17 Sep 2026).
   *
   * The first is at the transports, where a preview's recipient list is REPLACED with Sequoia's
   * address alone (see `applyPreviewBoundary`). This one is here because THIS is the path that can
   * reach somebody outside the firm at all: a founder, an LP, a journalist, through an approval
   * receipt a human decided. Redirecting that would still be wrong — a preview must not spend a
   * partner's one-time approval, and an approval consumed by a rehearsal is an approval that no
   * longer exists when the real send is made.
   *
   * REFUSED BEFORE THE REQUEST ROW IS EVEN READ, which is stronger than refusing before
   * `authorize()`: there is no branch, no state and no id for which this function does anything
   * else in a preview. The receipt is left unconsumed and unconsumable, and nothing about the
   * refusal is recoverable by retrying inside the preview — which is the point.
   */
  if (isPreviewEnv(env)) {
    await appendEvent(env, {
      eventType: "effect.refused_in_preview",
      actorType: actor.type === "HUMAN" ? "firm_user" : actor.type === "AI" ? "ai_employee" : "system",
      actorId: actor.firmUserId ?? actor.aiEmployeeId ?? "system",
      objectType: "external_effect_request",
      objectId: requestId,
      payload: { external_effect_request_id: requestId, receipt_id: receiptId ?? null },
    });
    throw new EffectError(
      403,
      "preview_cannot_send",
      "this is a preview: nothing reaches anybody outside the firm, and no approval is consumed",
    );
  }

  const request = await env.WP_OS_DB.prepare("SELECT * FROM external_effect_request WHERE id = ?1")
    .bind(requestId)
    .first<ExternalEffectRequestRow>();
  if (!request) throw new EffectError(404, "not_found");
  if (request.state === "EXECUTED") {
    throw new EffectError(409, "already_executed", "external effect request is already EXECUTED");
  }
  if (request.state === "DENIED") {
    throw new EffectError(409, "denied", "external effect request is DENIED");
  }
  // ONE ATTEMPT PER REQUEST (28 Dec 2026). A tried request is FAILED, or was never heard from again: either way it
  // is not tried twice. A caller that knows the service refused files a new request.
  const triedBefore = () => {
    const err = new EffectError(409, "effect_failed", `${SEND_UNCONFIRMED}: this request was already tried once`);
    err.unknownOutcome = true;
    return err;
  };
  if (request.state === "FAILED") throw triedBefore();
  if (!isKnownEffectType(request.effect_type)) {
    throw new EffectError(409, "unknown_effect_type", request.effect_type);
  }

  /*
   * AN AI EMPLOYEE MAY NOT EMAIL ANYBODY, and the two switches that will one day change that are
   * separate.
   *
   * Operator, 21 Aug 2026: "no ai employee should be able to email anything to anyone right now, but
   * the plumbing and structure and scaffolding should be there for them to a) email the MPs and
   * b) one day later email the outside world with a separate flip switch for each."
   *
   * Checked HERE rather than in a transport because this is the one place every external effect
   * passes through. A transport-level check would have to be repeated in each of the two senders and
   * would be missed by the third one somebody adds.
   *
   * Refused BEFORE the authorize call on purpose: the reason a partner sees should be "employees
   * cannot email people", which is a policy they set, rather than "forbidden", which reads as a
   * permissions bug.
   */
  if (request.effect_type === "email.send" && actor.type !== "HUMAN") {
    /*
     * OUTSIDE THE FIRM, HER LIST DECIDES (owner, 23 Oct 2026): "a universal narrow switch and i can
     * easily go in the ui and tell it which jobs or work cards to allow". The one function,
     * `outsideEmailAllowed`, is asked with the job and card the request belongs to; a request tied
     * to neither is refused. A partner address still answers to WP_OS_AI_EMAIL_PARTNERS.
     */
    const partners = managingPartnerEmails(env);
    const outside =
      audienceOf(request.destination, partners) === "EXTERNAL"
        ? await outsideEmailAllowed(env, { job: request.outside_job ?? null, cardId: request.work_card_id ?? null })
        : { allowed: false, reason: "not asked: a partner address" };
    const decision = mayAiEmail(aiOutboundSwitches(env), request.destination, partners, outside);
    if (!decision.allowed) {
      await appendEvent(env, {
        eventType: "email.refused_ai_sender",
        actorType: actor.type === "AI" ? "ai_employee" : "system",
        actorId: actor.aiEmployeeId ?? "system",
        objectType: "external_effect_request",
        objectId: request.id,
        payload: { audience: decision.audience, to: request.destination, reason: decision.reason },
      });
      throw new EffectError(403, "ai_email_disabled", decision.reason);
    }
  }

  // Brand mail is checked again where it leaves, whichever route asked (services/tlcSendGuard.ts). Any other label is
  // checked by who it goes to and what thread it is on: a sponsor's is the brand lane's alone (services/sponsorMailGate.ts).
  if (request.effect_type === "email.send") {
    const mail = mailOf(request);
    if (request.outside_job !== TLC_BRAND_SALES_JOB) {
      const why = await sponsorMailRefusal(env, mail);
      if (why) throw new EffectError(409, "tlc_sponsor_lane", why);
    } else if (mail.recipients.some((to) => audienceOf(to, managingPartnerEmails(env)) === "EXTERNAL")) {
      const { brandMailRefusal } = await import("../services/tlcSendGuard");
      const refused = await brandMailRefusal(env, request);
      if (refused) throw new EffectError(409, refused.code, refused.reason);
    }
  }

  const actionKey = EFFECT_TYPE_ACTION_KEYS[request.effect_type]!;
  const authz = await authorize(
    env,
    actor,
    actionKey,
    { objectType: "external_effect_request", objectId: request.id },
    { receiptId },
  );
  if (authz.decision !== "ALLOW") {
    throw new EffectError(
      409,
      "authorization_required",
      `external effect execution refused: ${authz.decision} (${authz.reason})`,
    );
  }

  // Claimed BEFORE the transport is called, so a pass killed mid-send leaves a request nothing will send again.
  const claimed = await env.WP_OS_DB.prepare(
    "UPDATE external_effect_request SET state = 'FAILED' WHERE id = ?1 AND state IN ('REQUESTED','APPROVED')",
  ).bind(request.id).run();
  if ((claimed.meta?.changes ?? 0) === 0) throw triedBefore();

  let delivery: SimulatedDelivery;
  const wire: Wire = { called: false };
  try {
    delivery = await performEffect(env, request, receiptId, wire);
  } catch (err) {
    // The claim is handed back only for one of our own refusals, before the send step started, the transport's
    // included (SendBlocked). Once a service was asked, refused or not answering, this request is never sent again.
    const unknown = (err as { unknownOutcome?: boolean }).unknownOutcome === true;
    const reached = wire.called && !(err instanceof SendBlocked);
    await env.WP_OS_DB.prepare("UPDATE external_effect_request SET state = ?2 WHERE id = ?1")
      .bind(request.id, reached ? "FAILED" : request.state).run();
    await appendEvent(env, {
      eventType: "effect.failed",
      actorType: actor.type === "HUMAN" ? "firm_user" : actor.type === "AI" ? "ai_employee" : "system",
      actorId: actor.firmUserId ?? actor.aiEmployeeId ?? "system",
      objectType: "external_effect_request",
      objectId: request.id,
      payload: { effect_type: request.effect_type, error: err instanceof Error ? err.message : String(err) },
    });
    // Held at our own gate, before any transport: it did not go, and the same request can go once the yes is there.
    if (err instanceof MailHeld && !reached) throw new EffectError(409, "agent_mail_held", err.message);
    const failed = new EffectError(500, "effect_failed", err instanceof Error ? err.message : String(err));
    failed.unknownOutcome = unknown;
    throw failed;
  }

  const executedAt = new Date().toISOString();
  await env.WP_OS_DB.prepare(
    `UPDATE external_effect_request
        SET state = 'EXECUTED', authorization_receipt_id = ?2, approval_card_id = ?2, executed_at = ?3,
            sender_address = ?4, gmail_message_id = ?5, gmail_thread_id = ?6, rfc_message_id = ?7
      WHERE id = ?1`,
  )
    .bind(request.id, receiptId!, executedAt, delivery.sender_address ?? null, delivery.gmail_message_id ?? null, delivery.gmail_thread_id ?? null, delivery.rfc_message_id ?? null)
    .run();

  // Consume the receipt: approved → executed. Replay is then impossible.
  await consumeApprovalCard(env, receiptId!, { actorId: actor.firmUserId ?? actor.aiEmployeeId ?? "system" });

  await appendEvent(env, {
    eventType: "effect.executed",
    actorType: actor.type === "HUMAN" ? "firm_user" : actor.type === "AI" ? "ai_employee" : "system",
    actorId: actor.firmUserId ?? actor.aiEmployeeId ?? "system",
    objectType: "external_effect_request",
    objectId: request.id,
    payload: { effect_type: request.effect_type, destination: request.destination, receipt_id: receiptId, delivery },
  });

  const updated = await env.WP_OS_DB.prepare("SELECT * FROM external_effect_request WHERE id = ?1")
    .bind(request.id)
    .first<ExternalEffectRequestRow>();
  return { request: updated!, delivery, receipt_id: receiptId! };
}


/** Every address and conversation an email effect would reach. A payload that cannot be parsed throws: nothing goes. */
function mailOf(request: ExternalEffectRequestRow): OutgoingMail & { recipients: string[] } {
  const p = JSON.parse(request.payload_json || "{}") as { cc?: unknown; bcc?: unknown; gmail_thread_id?: unknown; in_reply_to?: unknown; references?: unknown };
  const strings = (value: unknown) => (Array.isArray(value) ? value : [value]).filter((v): v is string => typeof v === "string");
  return {
    recipients: [request.destination, ...strings(p.cc), ...strings(p.bcc)],
    threadId: typeof p.gmail_thread_id === "string" ? p.gmail_thread_id : null,
    messageIds: [...strings(p.in_reply_to), ...strings(p.references)],
  };
}

/**
 * The addresses that count as "the partners" for the outbound switch.
 *
 * Derived from the roster rather than typed, so adding a partner does not require remembering this
 * list — and configurable, because a firm's mail domain is not something to hard-code. Anything not
 * on it is EXTERNAL, which is the safe direction to be wrong in.
 */
function managingPartnerEmails(env: Env): string[] {
  /*
   * THE REGISTRY'S OWN ADDRESSES WHEN THE DOMAIN IS THE FIRM'S, rebuilt from first names only when
   * an environment has overridden the domain (a preview stack, a rehearsal domain). Before 17 Sep
   * 2026 this ALWAYS rebuilt the address from a first name and a domain, which is a third way of
   * spelling a partner's address and could disagree with the two that already existed. Asking
   * `shared/registry/partners.ts` is the default; the override is kept because a firm's mail domain
   * is not something to hard-code, and anything not on the list is EXTERNAL either way — the safe
   * direction to be wrong in.
   */
  const domain = env.WP_OS_PARTNER_EMAIL_DOMAIN;
  if (!domain) return [...PARTNER_EMAILS];
  return PARTNERS.map((p) => `${p.firstName.toLowerCase()}@${domain}`);
}

/** Owner-mail replies and Calendar responses use the same authority choke point as other effects. */
export async function executeChiefReply(env: Env, chief: string, id: string, token: string, message: GmailMessage) {
  const actor: Actor = { type: "AI", aiEmployeeId: chief, roles: [], firmScopes: [HOME_FIRM_SCOPE] };
  const decision = await authorize(env, actor, "effect.email.send", { objectType: "chief_reply", objectId: id, firmScope: HOME_FIRM_SCOPE });
  if (decision.decision !== "ALLOW" || await operatingStopped(env) || isPreviewEnv(env)) return null;
  if (await sponsorMailRefusal(env, { recipients: [message.to, ...(message.cc ?? []), ...(message.bcc ?? [])], threadId: message.threadId,
    messageIds: [message.inReplyTo, ...(message.references ?? [])] })) return SPONSOR_LANE_ONLY;
  const held = await agentMailRefusal(env, { from: message.from, fromName: message.fromName, to: message.to.split(","), cc: message.cc, bcc: message.bcc,
    text: message.text, html: message.html }, { chiefReplyId: id });
  if (held) return held;
  const result = await sendViaGmail(token, { ...message, preserveThreadSubject: true });
  return result.id && result.threadId === message.threadId ? result : undefined;
}

/**
 * THE ONE BOTH-PARTNERS GUARD on a chief's outward Google effects (owner, 25 Dec 2026): a calendar answer and every
 * Workspace write and upload go through here; a reply is read by the same check before it reaches its effect
 * (chiefReplies.ts). No model answer counts as needing both, and words that cannot be read do too.
 */
async function bothPartnersFirst<T>(env: Env, words: string | null, effect: () => T): Promise<Awaited<T> | typeof NEEDS_BOTH> {
  if (words === null || await needsBothPartners(env, words)) return NEEDS_BOTH;
  return await effect();
}

type WorkspaceRequest = NonNullable<ReturnType<typeof workspaceWriteRequest>>;

/** What a Workspace write puts in front of people: a mail draft travels encoded, so it is decoded for the reader. */
async function writeWords({ url, method, body }: WorkspaceRequest): Promise<string | null> {
  let shown = body ?? "";
  try {
    const payload = JSON.parse(shown || "{}") as { message?: { raw?: unknown } };
    const raw = payload.message?.raw;
    if (typeof raw === "string") {
      const bytes = Uint8Array.from(atob(raw.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
      const mail = await PostalMime.parse(bytes);
      payload.message!.raw = [`To: ${(mail.to ?? []).map((t) => t.address).join(", ")}`, `Subject: ${mail.subject ?? ""}`, "",
        mail.text ?? mail.html ?? ""].join("\n");
      shown = JSON.stringify(payload);
    }
  } catch { return null; }
  return `${method} ${url.hostname}${url.pathname}${url.search}\n${shown}`;
}

/**
 * Everyone a calendar write reaches: the guests it names, and for an edit or cancel that writes to them
 * (sendUpdates=all) the ones already on the event. Null when the event cannot be read.
 */
async function calendarGuests({ url, method, body }: WorkspaceRequest, access: string): Promise<string[] | null> {
  if (!url.pathname.startsWith("/calendar/")) return [];
  try {
    const guests = (JSON.parse(body || "{}") as { attendees?: { email?: string }[] }).attendees ?? [];
    if (method !== "POST" && url.searchParams.get("sendUpdates") === "all") {
      const event = await chiefCalendarEventRequest(access, decodeURIComponent(url.pathname.split("/").pop()!));
      if (!event.ok) return null;
      guests.push(...((await event.json()) as { attendees?: { email?: string }[] }).attendees ?? []);
    }
    return guests.flatMap((g) => (typeof g.email === "string" ? [g.email] : []));
  } catch {
    return null;
  }
}

export async function executeChiefWorkspaceWrite(env: Env, write: WorkspaceRequest, access: string) {
  // The partners' rule reads only the request, so a write it refuses never reaches Google, not even to read the event.
  return bothPartnersFirst(env, await writeWords(write), async () => {
    const guests = await calendarGuests(write, access);
    if (guests === null || await sponsorMailRefusal(env, { recipients: guests })) return SPONSOR_LANE_ONLY;
    return writeChiefWorkspace(write, access);
  });
}

/** The file's own contents are not read (PDF and images only): its name and kind are what the reader judges. */
export async function executeChiefUpload(env: Env, upload: Upload, access: string) {
  return bothPartnersFirst(env, `Upload a file to Drive: ${upload.name} (${upload.mimeType})`, () => uploadToDrive(upload, access));
}

export async function executeChiefRsvp(env: Env, chief: string, approvalId: string, token: string, eventId: string,
    attendee: { email: string; responseStatus: string; comment?: string }, etag: string, event: string, others: readonly string[]) {
  const actor: Actor = { type: "AI", aiEmployeeId: chief, roles: [], firmScopes: [HOME_FIRM_SCOPE] };
  const decision = await authorize(env, actor, "effect.message.send", { objectType: "chief_calendar_rsvp", objectId: approvalId, firmScope: HOME_FIRM_SCOPE });
  if (decision.decision !== "ALLOW" || await operatingStopped(env) || isPreviewEnv(env)) return null;
  // The organiser and the other guests see the answer and its comment.
  if (await sponsorMailRefusal(env, { recipients: others })) return SPONSOR_LANE_ONLY;
  const words = `Calendar answer: ${attendee.responseStatus} to "${event}"\n${attendee.comment ?? ""}`;
  return bothPartnersFirst(env, words, () => chiefCalendarEventRequest(token, eventId, { method: "PATCH", headers: { "if-match": etag },
    body: JSON.stringify({ attendeesOmitted: true, attendees: [attendee] }) }));
}
