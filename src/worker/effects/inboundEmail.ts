import type { Env } from "../env";
import { workSweepDueNow } from "../services/sweepNow";
import { tellPartnerCopiedNotWorked } from "../services/infoYesNotice";
import { infoMailbox } from "../services/firmMailbox";
import { applyChiefControlEmail, holdMailForResume, operatingStopped } from "../services/chiefControls";
import { firmMachineMailNeedsNoCard, isFirmOwnSender, isFirmSelfTest } from "../../shared/intake/firmSelfTest";
import { readInbound } from "../services/inboundRead";
import type { Reader } from "../services/partnerUnderstood";
import { isAdminOrWebsiteSubject } from "../../shared/intake/dealOrigin";
import { appendEvent } from "../events";
import { proposePerson } from "./networkOsClient";
import { dealFromMessage, intakeDealFromEmail, matchFunnelCompany, openAssignmentCard, openRoutingCard, readableMessage } from "../services/dealIntake";
import { notifyQuietly } from "../services/notifications";
import { PREVIEW_PARTNER } from "../../shared/registry/partners";
import { ASSIGNING_PARTNERS, EMAILED_TASK_LIMITS, addressIn, mailAuthority } from "../../shared/intake/partnerAuthority";
import { decodeHeader, mailOf, oneBigMailAtATime, pdfAttachments, readMail, requestAttachments, type Mail } from "./mail";
import { addressesIn, chiefFor, chiefsAsked, isChiefAddress } from "../../shared/intake/chiefCc";
import { chiefThreadFollowUp, noteReplyOnCard, openChiefCcAsk } from "../services/chiefCcAsks";
import { askWhichCard, withoutSignatures, type RouteAs } from "../services/emailRouting";
import { profileNotesIn, recordProfileNotes, refreshWorkingOn } from "../services/partnerProfile";
import { threadTokensIn } from "../../shared/email/thread";
import { driveShareNotice } from "../../shared/intake/driveShare";
import { handleDriveShare, joinSharesNamedIn } from "../services/driveShares";
import { openPortfolioUpdateCard } from "../services/portfolioReporting";
import { EMAIL_TRIGGERS, INTAKE_MAILBOX, isSystemAddress, NO_TRIGGER_ROUTE, ROUTING_EMPLOYEE, seatId, strippedSubject, triggersIn, type EmailTrigger } from "../../shared/intake/emailTriggers";
import { applyReplyDecision } from "../services/packetReplyDecision";
import { markWords } from "../services/alertMarks";
import { partnerTyped, partnersOwnWords, writtenAndQuoted } from "../../shared/intake/replyBody";
import { oneReadOf, type OneRead } from "../services/replyIntent";
import { isCopiedNotice, joinCopiedReply, replyThreadFromHeaders, steerFromReply } from "../services/emailThread";
import { fundDeckStart } from "../../shared/deck/start";

/**
 * Mail arriving at the firm's machine inbox.
 *
 * Operator direction, 21 Aug 2026: "we should be able to email os@joinwestpeek.com with #wpnetwork
 * #wpdealflow and get companies added to the funnel and sync to the network OS database", and "i
 * want the employee monitoring the inbox to know immediately what to do when emails enter the inbox
 * with those triggers."
 *
 * WHAT THIS DOES AND DELIBERATELY DOES NOT DO.
 *
 * It reads the message, works out which triggers it carries, and files each one through the door
 * the firm already has: a CAPTURE. Nothing here creates a company, an opportunity or a contact.
 *
 * That is the constraint the whole design turns on. A hashtag is a public word — anyone who learns
 * it can type it — so it may route but must never authorise. A handler that opened opportunities
 * directly would mean anyone who guessed `#wpdealflow` could put a company in the firm's pipeline.
 * A capture is exactly the right shape for that: it records what arrived, carries the sender, and
 * waits for a person or a routed machine to decide what it becomes.
 *
 * REUSING CAPTURE RATHER THAN BUILDING A SECOND DOOR is the other half of it. Capture already has
 * routing, privacy labels, person and company resolution and an audit trail, and it is already
 * Porter's machine (`global_capture_routing`). A parallel email-only pipeline would have duplicated
 * all of that and then drifted from it.
 *
 * `#wpnetwork` is the exception that proves the rule: people are Network OS's record, so that one
 * is ALSO relayed to Network OS's intake queue. Still a proposal — the far end decides — and the
 * capture stays here as this side's trail of having sent it.
 *
 * FAILING CLOSED ON SIZE AND SENDER. A message larger than the cap is recorded and dropped rather
 * than parsed — an inbox is the one surface the firm does not control the input of, and "we will
 * handle whatever arrives" is how a mail handler becomes the way in. The sender is recorded on every
 * event because provenance is the only thing that makes an unauthenticated proposal reviewable.
 */

/** Beyond this the body is not parsed. Real submissions are prose and a link, not megabytes. */
/**
 * WHAT IS PARSED INLINE for mail from OUTSIDE the firm (founders' decks): past this the message is
 * stored and read later. NOT a bound on whether a PARTNER'S request is read (owner, 21 Sep 2026):
 * an authenticated partner's message of any size Cloudflare delivers (its ceiling is 25 MB) is
 * tee'd, its text read, its attachments recorded by name, and the request opened — see the
 * oversize branch below. "The photo is attached" is a request, not a deck.
 */
export const MAX_BODY_BYTES = 256 * 1024;

/** A dedupe claim still unfinished after this long belongs to a door that was killed; a redelivery takes it over. */
export const STALE_CLAIM_MINUTES = 4;
/** Inline reads a message gets (the first delivery and one redelivery) before it is handed on instead. */
export const INLINE_READ_ATTEMPTS = 2;

/**
 * A MESSAGE TWO INLINE READS COULD NOT FINISH (15 Nov 2026). Retrying the same read hits the same wall, so it is not
 * read here a third time. It goes to the Mac as a PARTNER_SESSION card (the existing lane, no CPU ceiling) carrying the
 * stored key and the card it answers, with the same rule as the door: read everything first, then one "Got it" naming
 * what could not be opened, then steer the original card, never a new one. Sequoia's desk is told a Mac session has
 * it, so nobody acts unless the Mac is asleep (the sweep's five-minute alarm still covers that).
 */
export async function handOffUnreadableMail(env: Env, input: { messageId: string; sender: string; subject: string; headers: Headers }): Promise<string | null> {
  const stored = await env.WP_OS_DB.prepare("SELECT id, r2_key, json_extract(mail_authority_json, '$.partner') AS partner FROM inbound_message WHERE message_id = ?1")
    .bind(input.messageId)
    .first<{ id: string; r2_key: string; partner: string | null }>();
  const { replyThreadFromHeaders } = await import("../services/emailThread");
  const thread = await replyThreadFromHeaders(env, { fromHeader: input.headers.get("from"), subject: input.subject, inReplyTo: input.headers.get("in-reply-to"), references: input.headers.get("references") });
  const originalCard = thread?.object_type === "work_card" ? thread.object_id : null;
  let cardId: string | null = null;
  /*
   * OUT OF USAGE NEVER HIDES AN EMAIL (15 Nov 2026, her ruling). The session parks on the Claude Code seat; when that
   * seat is awake but its plan's usage is spent, no session can start, so it goes straight to Sequoia's desk with the
   * reason instead of a card nobody will pick up.
   */
  const { allSeatAvailability } = await import("../ai/subscriptionSeats");
  const claude = (await allSeatAvailability(env)).find((s) => s.seat === "claude_code");
  if (stored?.partner && claude?.exhausted) {
    await appendEvent(env, {
      eventType: "inbound_email.hand_off_refused", actorType: "system", actorId: "inbound_email", objectType: "inbound_email",
      objectId: input.messageId.slice(0, 200), firmScope: "west-peek",
      payload: { stored: stored.r2_key, inbound_message: stored.id, original_card: originalCard, why: "the Claude Code seat is out of usage", seat: claude.reason.slice(0, 300) },
    });
    await raiseUnreadMail(env, {
      dedupeKey: `inbound_email_hand_off_usage_out:${input.messageId}`,
      title: "An email the Worker could not read is waiting: the Mac is out of usage",
      body: `From ${input.sender.slice(0, 120)}, subject "${input.subject.slice(0, 120)}". Two reads in the Worker were stopped before they finished, and the Mac session that would read it instead cannot start: ${claude.reason.slice(0, 300)} It is stored at ${stored.r2_key} (${stored.id})${originalCard ? ` and answers card ${originalCard}` : ""}. No "Got it" has gone.`,
      objectId: input.messageId,
    });
    return null;
  }
  if (stored?.partner) {
    const { createWorkCardInternal } = await import("../services/workCards");
    const { systemIdentity } = await import("../services/dealIntake");
    const { openPartnerSession } = await import("../services/partnerSession");
    const brief = [
      `Read the stored email ${stored.r2_key} (inbound message ${stored.id}) from ${stored.partner}, subject "${input.subject.slice(0, 200)}".`,
      "The Worker could not finish reading it twice (it ran out of CPU), so this session reads it instead. In this order:",
      "1. Read EVERYTHING first: his own words above the quote, every attachment, every voice note (transcribe it), every Drive link (read it as him).",
      `2. Then send ONE "Got it" on his thread listing his asks in his words and naming each file you could not open.`,
      originalCard
        ? `3. Then steer the ORIGINAL card ${originalCard} with his words and file the attachments on it. Never open a new card.`
        : "3. It answers no card of ours: work it as a new request on this card.",
    ].join("\n");
    const card = await createWorkCardInternal(env, systemIdentity(), {
      title: `Read ${stored.partner}'s email: ${input.subject.slice(0, 120)}`,
      description: brief,
      owner_type: "AI",
      owner_id: seatId(ROUTING_EMPLOYEE),
      priority: "HIGH",
      firm_scope: "west-peek",
      next_action: "Read the stored email on the Mac, then Got it, then steer the original card.",
    });
    cardId = card.id;
    await env.WP_OS_DB.prepare("UPDATE work_card SET requested_by_email = ?2 WHERE id = ?1").bind(card.id, stored.partner.toLowerCase()).run();
    await openPartnerSession(env, { cardId: card.id, request: brief, requestedBy: stored.partner, firmScope: "west-peek" });
  }
  await appendEvent(env, {
    eventType: "inbound_email.handed_off", actorType: "system", actorId: "inbound_email", objectType: "inbound_email",
    objectId: input.messageId.slice(0, 200), firmScope: "west-peek",
    payload: { attempts: INLINE_READ_ATTEMPTS, stored: stored?.r2_key ?? null, inbound_message: stored?.id ?? null, original_card: originalCard, session_card: cardId, why: "two inline reads were stopped before they finished" },
  });
  await raiseUnreadMail(env, {
    dedupeKey: `inbound_email_handed_off:${input.messageId}`,
    title: cardId ? "A Mac session has taken over an email the Worker could not read" : "An email could not be read twice, so it was not read a third time",
    body: cardId
      ? `From ${input.sender.slice(0, 120)}, subject "${input.subject.slice(0, 120)}". Two reads in the Worker were stopped before they finished, so session card ${cardId} reads it on the Mac, sends the Got it and steers ${originalCard ?? "a new card"}. Nobody needs to act unless the Mac is asleep.`
      : `From ${input.sender.slice(0, 120)}, subject "${input.subject.slice(0, 120)}". Two reads of it were stopped before they finished. ${stored ? `It is stored at ${stored.r2_key} (${stored.id}).` : "It was not stored; it is still in the mailbox."} No "Got it" was sent.`,
    objectId: input.messageId,
  });
  return cardId;
}

/** An email the OS could not read, on Sequoia's desk (the operator notice path voice notes already use). Never throws. */
export async function raiseUnreadMail(env: Env, input: { dedupeKey: string; title: string; body: string; objectId: string }): Promise<void> {
  await notifyQuietly(env, {
    firmUserId: PREVIEW_PARTNER.firmUserId,
    kind: "EMPLOYEE_EXCEPTION",
    severity: "WARNING",
    title: input.title,
    body: input.body.slice(0, 900),
    objectType: "inbound_email",
    objectId: input.objectId.slice(0, 200),
    dedupeKey: input.dedupeKey.slice(0, 300),
    firmScope: "west-peek",
  });
}


export interface InboundSummary {
  to: string;
  from: string;
  subject: string;
  triggers: string[];
  routed: Array<{ tag: string; owner: string; lands: string }>;
  unrouted: boolean;
  /**
   * Tags that appear ONLY in the quoted original of a reply, and therefore did not fire.
   *
   * On the event so the behaviour is diagnosable. Without it, "why did my reply not open a second
   * company" and "why is the inbox ignoring my tag" look identical from the outside.
   */
  quotedOnly?: string[];
  reason?: string;
}

/**
 * Decide what an arriving message means. Pure, so the routing table can be tested without a
 * mail runtime and the handler below stays a thin shell around it.
 */
export function classifyInbound(input: {
  to: string;
  from: string;
  subject: string;
  body: string;
  /**
   * The threading headers, so a REPLY can be told from a fresh message or a forward. Optional, so
   * every existing caller and test keeps its behaviour: without them nothing is a reply and the
   * whole body is scanned, exactly as before.
   */
  inReplyTo?: string | null;
  references?: string | null;
}): InboundSummary {
  // Decoded before matching AND before recording: the subject is the natural place to put a trigger,
  // and it is the header most likely to be encoded.
  const subject = decodeHeader(input.subject);

  /*
   * ── A TAG IN A QUOTE IS NOT A TAG THE PERSON TYPED (17 Sep 2026) ────────────────────────────
   *
   * THE BUG. This used to scan `subject + the whole body`. Every mail client quotes the message
   * being replied to underneath the answer, so:
   *
   *   Scooter sends "#wpdealflow Northwind Robotics"      → a funnel entry opens.
   *   Scooter replies into that thread, "skip this one"   → his client quotes the original, the
   *   quote still says `#wpdealflow`, this scan sees it AGAIN, and a SECOND funnel entry opens for
   *   a company he has just asked to drop.
   *
   * The same shape re-files a `#wpupdate` and re-proposes a `#wpnetwork` person every time somebody
   * answers one in prose. `defuseTriggers` does not close it and it is worth saying why: that guard
   * rewrites tags in mail the SYSTEM sends, and has nothing to say about a tag the PARTNER typed in
   * the message he is now replying to.
   *
   * THE FIX IS NARROW. A REPLY is scanned for triggers in its written part only. A FORWARD is not
   * touched, because a forward's quoted text IS the payload — this mailbox's most common shape, and
   * scanning only the new words would break deal intake for the case it was built for. See
   * `shared/intake/replyBody.ts` for how the two are told apart.
   *
   * WHAT IS QUOTED IS STILL READ, just not by the trigger scan: the raw message goes on to the
   * routing card and to Porter exactly as before, which is what gives a bare "not this one"
   * something to refer to.
   */
  const split = writtenAndQuoted(input.body, {
    inReplyTo: input.inReplyTo,
    references: input.references,
    subject,
  });
  const found: EmailTrigger[] = triggersIn(`${subject}\n${split.written}`);
  // Reported, not routed. "A tag was in the quote and did not fire" is the one fact that makes this
  // behaviour diagnosable instead of mysterious the first time somebody expects a re-trigger.
  const quotedOnly = split.applied
    ? triggersIn(split.quoted).map((t) => t.tag).filter((tag) => !found.some((f) => f.tag === tag))
    : [];

  return {
    to: input.to,
    from: input.from,
    subject,
    triggers: found.map((t) => t.tag),
    routed: found.map((t) => ({ tag: t.tag, owner: t.owner, lands: t.lands })),
    unrouted: found.length === 0,
    quotedOnly,
    ...(found.length === 0 ? { reason: NO_TRIGGER_ROUTE.does } : {}),
  };
}

/**
 * The Email Worker entry point.
 *
 * Every message produces an event whether it routed or not. A mail the system could not place is
 * the case that most needs a person, and the failure this repo has already had once is work sitting
 * in a queue nobody opens — so an unrouted message is recorded loudly rather than discarded.
 */
/**
 * The company a subject is about — an EXACT match on the register, and nothing cleverer.
 *
 * THIS USED TO GUESS, and the guess was the wrong mechanism. It stripped words like "deck", "pitch"
 * and "v2" out of a subject before matching, so "Sensori Deck" would find Sensori. That worked for
 * the shapes I thought of and would have missed the next one, because a subject is whatever somebody
 * typed while forwarding.
 *
 * Operator, 23 Aug 2026: "shouldnt the deck itself be the deciding factor on what the name is?" It
 * should. `deckQueue` now READS the deck before deciding who it is for and matches on the company's
 * own name for itself, which settles the same case with evidence instead of a word list — and settles
 * every other subject shape at the same time. What is left here is the honest job of a subject line:
 * if it happens to name a company the register already holds, say so.
 */
export async function companyFromSubject(
  env: Env,
  subject: string,
): Promise<{ id: string; canonical_name: string } | null> {
  const whole = strippedSubject(subject);
  if (whole.length < 2) return null;
  return await matchFunnelCompany(env, whole);
}

/**
 * A MESSAGE IS HANDLED ONCE, however many times it is delivered.
 *
 * Cloudflare Email Routing re-delivers when the handler does not answer cleanly, and the local dev
 * harness drops the RPC stream under load ("Network connection lost") AFTER the handler has already
 * finished — p54 on 19 Sep 2026. Either way the second delivery used to open a second capture, a
 * second card, a second deck. The Message-ID header (RFC 5322 §3.6.4) is the sender's own identity
 * for the message: it is recorded when the handler COMPLETES and checked on entry, so a delivery
 * that crashed halfway is still retried, and one that finished is a named no-op the log can see.
 * A message with no Message-ID cannot be recognised and is handled every time — that is honest.
 */
export function inboundMessageKey(headers: Headers): string | null {
  const raw = (headers.get("message-id") ?? "").trim();
  if (!raw) return null;
  return raw.replace(/^<|>$/g, "").trim().slice(0, 998) || null;
}

export interface InboundOptions {
  /**
   * A message held in the owner's pause and worked after the resume (chiefControls.ts replayHeldMail). Its control, if
   * it carried one, was applied when it arrived, so it is never read as a control again (recheck of #618, R1).
   */
  replayedFromHold?: boolean;
  /** The RECEIVED email's first line, verbatim, when a person re-reads a stored message and has something to say first. */
  receivedTldr?: string | null;
  /** An earlier note's thread token, so the RECEIVED threads under it in the partner's inbox. */
  replyOnThread?: string | null;
  /** 9 Oct 2026 (rule 1d): where the partner said this stored email goes — re-read once his answer arrives. */
  routeAs?: RouteAs | null;
  /**
   * D6 (24 Dec 2026): the info inbox sweep fetched this message itself, so Google's verdict is the receiving
   * resolver's. Set by code only, and kept on the stored copy so a re-read judges it the same way. It widens who
   * may ASSIGN work and nothing else: the approval readers keep asking for Cloudflare's verdict.
   */
  fromFirmMailbox?: boolean;
  /**
   * 24 Oct 2026: told when the door handled the message WITHOUT opening or steering a card (a TLC drafts-notice
   * reply, a packet decision, a "which job?" question). The re-read route reads this, so a replay that approved
   * and sent emails is reported as done, never as "no card".
   */
  onHandled?: (handled: DoorHandled) => void;
  /** Tests only: the model readers for the firm's own machine mail read (services/inboundRead.ts). */
  readers?: readonly Reader[];
}

/** What a non-card handler in the door did with a message. */
export interface DoorHandled {
  by: "operating_control" | "chief_reminders" | "operations_paused" | "tlc_draft_reply" | "tlc_brand_reply" | "tlc_brand_reply_approval" | "tlc_send_pause" | "packet_decision" | "clarification" | "firm_self_test" | "firm_machine_mail" | "deck_start" | "unparseable" | "chief_sender" | "chief_thread" | "copied_reply" | "copied_note";
  ref: string | null;
  detail: string;
}

export async function handleInboundEmail(
  message: { from: string; to: string; headers: Headers; raw: ReadableStream; rawSize: number },
  env: Env,
  options: InboundOptions = {},
): Promise<void> {
  const key = inboundMessageKey(message.headers);
  const firmScope = "west-peek";
  /*
   * CLAIMED BEFORE IT IS HANDLED, NOT RECORDED AFTER (9 Oct 2026). Checking "seen?" and writing "seen"
   * only after the whole door ran left a window the length of the door: two deliveries (or two
   * re-reads) of one message seconds apart both passed the check, and Scooter got two cards and two
   * "Got it" emails. The claim is one atomic INSERT; the loser stops here. A door that throws gives the
   * claim back, so a genuine re-delivery after a failure is still read.
   */
  /*
   * A CLAIM A KILLED DOOR LEFT BEHIND IS NOT "HANDLED" (15 Nov 2026, 0308). Two partner replies were killed by the CPU
   * limit mid-read; a killed invocation runs no catch, so the claim stayed and Email Routing's redelivery five minutes
   * later was dropped as already handled. A claim is written `handled = 0` and set to 1 only when the door finished; one
   * still at 0 after STALE_CLAIM_MINUTES belongs to a door that died, and this delivery takes it over.
   */
  if (key) {
    const claim = await env.WP_OS_DB.prepare("INSERT OR IGNORE INTO inbound_email_seen (message_id, firm_scope, handled) VALUES (?1, ?2, 0)")
      .bind(key, firmScope)
      .run();
    if ((claim.meta?.changes ?? 0) === 0) {
      const stale = new Date(Date.now() - STALE_CLAIM_MINUTES * 60_000).toISOString();
      const retaken = await env.WP_OS_DB.prepare(
        `UPDATE inbound_email_seen SET seen_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), attempts = attempts + 1
          WHERE message_id = ?1 AND handled = 0 AND seen_at < ?2 AND attempts < ?3`,
      )
        .bind(key, stale, INLINE_READ_ATTEMPTS)
        .run();
      if ((retaken.meta?.changes ?? 0) === 0) {
        // TWO INLINE READS DIED: a third would hit the same wall. Handed on once (handled = 2), never read here again.
        const handed = await env.WP_OS_DB.prepare("UPDATE inbound_email_seen SET handled = 2 WHERE message_id = ?1 AND handled = 0 AND seen_at < ?2 AND attempts >= ?3")
          .bind(key, stale, INLINE_READ_ATTEMPTS)
          .run();
        if ((handed.meta?.changes ?? 0) === 1) {
          await handOffUnreadableMail(env, { messageId: key, sender: message.headers.get("from") ?? message.from, subject: decodeHeader(message.headers.get("subject") ?? ""), headers: message.headers });
          return;
        }
        const seen = await env.WP_OS_DB.prepare("SELECT seen_at FROM inbound_email_seen WHERE message_id = ?1").bind(key).first<{ seen_at: string }>();
        console.warn(`inbound email already handled at ${seen?.seen_at ?? "?"}; re-delivery ignored`, { message_id: key });
        return;
      }
      await appendEvent(env, {
        eventType: "inbound_email.claim_retaken", actorType: "system", actorId: "inbound_email", objectType: "inbound_email",
        objectId: key.slice(0, 200), firmScope, payload: { why: "the earlier delivery's door never finished (killed), so this delivery reads it" },
      });
    }
  }
  const finished = async (): Promise<void> => {
    if (key) await env.WP_OS_DB.prepare("UPDATE inbound_email_seen SET handled = 1 WHERE message_id = ?1").bind(key).run();
  };
  /*
   * THE LEARNING CLUB (0259): a reply, bounce or "unsubscribe" from a brand we wrote to stops that
   * brand's sequence before anything else reads the message, and lands on the sales card. Headers
   * only — the message still goes through the ordinary door below and is kept like any other.
   */
  const sender = message.headers.get("from") ?? message.from;
  // NOT GATED BY THE OWNER'S PAUSE (review of #618, F2): an opt-out, bounce or reply is a record, never agent work,
  // and a pause that skipped it would let a sequence mail someone who opted out after the resume.
  if (!ASSIGNING_PARTNERS.includes((addressIn(sender) ?? "").toLowerCase())) {
    const { recordBrandMail } = await import("../services/learningClub");
    await recordBrandMail(env, { from: sender, subject: decodeHeader(message.headers.get("subject") ?? ""), authenticationResults: message.headers.get("authentication-results") }).catch((err) => {
      console.warn("tlc brand mail not recorded", err instanceof Error ? err.message : String(err));
    });
  }
  /*
   * HER OWN BRAND EMAIL, COPIED BACK (24 Oct 2026). A Learning Club brand email now leaves from her Gmail with a
   * blind copy to this mailbox. That copy is from a partner, so the ordinary door would open a card for it; it is
   * filed here instead, as a record, and nothing else reads it. The brand's REPLY still arrives from the brand's
   * address (Reply-To names this mailbox) and is read above and below exactly as before.
   */
  {
    const { isOwnBrandMailCopy } = await import("../services/learningClub");
    const copy = await isOwnBrandMailCopy(env, { from: sender, to: message.headers.get("to") ?? "", cc: message.headers.get("cc") ?? "" }).catch(() => null);
    if (copy) {
      await appendEvent(env, {
        eventType: "tlc.brand_mail_copy", actorType: "system", actorId: "inbound_email", objectType: "tlc_deal", objectId: copy,
        firmScope, payload: { subject: decodeHeader(message.headers.get("subject") ?? "").slice(0, 200) },
      });
      await finished();
      return;
    }
  }
  try {
    await oneBigMailAtATime(message.rawSize, () => handleInboundEmailOnce(message, env, options));
  } catch (err) {
    if (key) await env.WP_OS_DB.prepare("DELETE FROM inbound_email_seen WHERE message_id = ?1").bind(key).run().catch(() => undefined);
    // NEVER SILENT: a door that threw is on Sequoia's desk now, not only in a log. A partner hears nothing from it.
    await raiseUnreadMail(env, {
      dedupeKey: `inbound_email_failed:${key ?? crypto.randomUUID()}`,
      title: "An email to the OS could not be read",
      body: `From ${sender.slice(0, 120)}, subject "${decodeHeader(message.headers.get("subject") ?? "").slice(0, 120)}": ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}. No "Got it" was sent. The message is still in the mailbox.`,
      objectId: key ?? "unknown",
    });
    throw err;
  }
  await finished();
  // RULE 4 (0255): every email from a partner refreshes the "working on now" lines of his profile.
  const partner = addressIn(message.headers.get("from"));
  if (partner && ASSIGNING_PARTNERS.includes(partner.toLowerCase()) && !await operatingStopped(env)) await refreshWorkingOn(env, partner).catch(() => 0);
}

/** D6: how a stored copy says the sweep fetched it. Code writes it; nothing inside the message can. */
const FIRM_MAILBOX_MARK = "firm_mailbox";
export function firmMailboxMark(stored: { customMetadata?: Record<string, string> } | null | undefined): { fromFirmMailbox?: boolean } {
  return stored?.customMetadata?.[FIRM_MAILBOX_MARK] === "1" ? { fromFirmMailbox: true } : {};
}

/**
 * RE-READ A STORED MESSAGE WITH ITS ROUTE DECIDED (9 Oct 2026, rule 1d). The partner answered "which
 * job is this for?" (or 24 hours passed): the same bytes go through the same door once more, with the
 * answer in hand, so the follow-up lands on the card he named or opens the new card — exactly as if
 * the door had known at the time. The message's dedupe claim is not consulted: this is that message's
 * one decided read, and the clarification row (resolved atomically) is what makes it once.
 */
export async function rerouteStoredMessage(env: Env, input: { emlKey: string | null; rawText: string | null; routeAs: RouteAs }): Promise<boolean> {
  const stored = input.emlKey && env.WP_OS_DOCUMENTS ? await env.WP_OS_DOCUMENTS.get(input.emlKey) : null;
  const raw = input.rawText ?? (await stored?.text()) ?? null;
  if (!raw) return false;
  const headers = headersOfRaw(raw);
  const from = (addressIn(headers.get("from")) ?? headers.get("from") ?? "").trim().toLowerCase();
  const bytes = new TextEncoder().encode(raw);
  // Not through `oneBigMailAtATime`: the caller holds the turn. A reply that settles a clarification is inside its door,
  // which holds it (taking it again would wait for itself); the clarification sweep takes it before it settles.
  await handleInboundEmailOnce({ from, to: headers.get("to") ?? INTAKE_MAILBOX, headers, raw: new Blob([bytes as BlobPart]).stream(), rawSize: bytes.byteLength }, env, { routeAs: input.routeAs, ...firmMailboxMark(stored) });
  return true;
}

/**
 * WORK A MESSAGE HELD IN THE OWNER'S PAUSE (review of #618, F2), from its stored .eml, through the same door, once
 * (`operating_held_mail` is the claim). Its route, when it had one, rides along.
 */
export async function replayStoredMessage(env: Env, emlKey: string, routeAs: RouteAs | null): Promise<boolean> {
  const stored = env.WP_OS_DOCUMENTS ? await env.WP_OS_DOCUMENTS.get(emlKey) : null;
  const raw = (await stored?.text()) ?? null;
  if (!raw) return false;
  const headers = headersOfRaw(raw);
  const from = (addressIn(headers.get("from")) ?? headers.get("from") ?? "").trim().toLowerCase();
  const bytes = new TextEncoder().encode(raw);
  const message = { from, to: headers.get("to") ?? INTAKE_MAILBOX, headers, raw: new Blob([bytes as BlobPart]).stream(), rawSize: bytes.byteLength };
  await oneBigMailAtATime(message.rawSize, () => handleInboundEmailOnce(message, env, { replayedFromHold: true, ...(routeAs ? { routeAs } : {}), ...firmMailboxMark(stored) }));
  return true;
}

/** The top-level headers of a stored message, folded lines joined. Pure. */
export function headersOfRaw(raw: string): Headers {
  const headerEnd = raw.search(/\r?\n\r?\n/);
  const headText = (headerEnd === -1 ? raw : raw.slice(0, headerEnd)).replace(/\r?\n[ \t]+/g, " ");
  const headers = new Headers();
  for (const line of headText.split(/\r?\n/)) {
    const m = /^([A-Za-z-]+):\s*(.*)$/.exec(line);
    if (m) {
      try {
        headers.append(m[1]!, m[2]!);
      } catch {
        /* an unrepresentable header is skipped */
      }
    }
  }
  return headers;
}

/**
 * WHAT THE STORE DID, for the door that is about to decide what the message is.
 *
 * `text` is null only when the message was too big to read here — the one case where the bytes go
 * to R2 without ever being decoded, because parsing seven megabytes would exhaust a Worker's 10ms
 * CPU budget while streaming them costs almost nothing.
 */
export interface KeptMessage {
  /** The R2 key the whole message lives at. Null when it was not stored, for whatever reason. */
  key: string | null;
  /** The `inbound_message` row, when one was written. */
  rowId: string | null;
  /** Why it was not stored, in words a card can carry. Empty when it was, or when it was refused. */
  failure: string;
  /** The whole message as text, when it was small enough to read at the door. */
  text: string | null;
  /**
   * `text`, parsed ONCE for this request (null with no text). Set by the door straight after the store and replaced
   * with `text` whenever a secret is scrubbed out of it; every reader in this request reads this, never a new parse.
   */
  mail?: Mail | null;
  /** The chief's one read of this email, kept for the sweep when it goes on a card (`linkStoredMessage`). */
  chiefRead?: OneRead;
  /** Set by the door for a verified partner's mail only; absent means every word in it is from outside. */
  partnerMail?: { subject: string };
  /** True when a message claiming a partner's address failed authentication and was NOT kept. */
  refusedAsSpoof: boolean;
}

/**
 * -- EVERY INBOUND MESSAGE IS KEPT, ONCE, BEFORE ANY DOOR DECIDES WHAT IT IS --------------------
 *
 * Owner, 22 Sep 2026: "the original emails received for the work card or replied should be kept ...
 * we need to overhaul this."
 *
 * WHAT WENT WRONG AND WHERE. Since PR #150 exactly one door kept a copy — `openAssignmentCard` —
 * and the oversize branch kept another. Every other arrival kept nothing: unrouted mail, a deal tag
 * with no readable company, a `#wpnetwork` relay that failed, a reply that could not be acted on,
 * `#wpupdate`, a small founder deck, and a STEERING REPLY. On 21 Sep Scooter's reply to a
 * hire-search email took the last of those, was read as a new request, and the door wrote the first
 * 4,000 characters of raw MIME into the card. His words are unrecoverable.
 *
 * A PER-DOOR STORE CANNOT BE COMPLETE, and that is the design error rather than any single missing
 * call. There are nine call sites across five doors and the set grows; "did you remember to keep
 * the message" is a question that has to be answered once, at the entry, for every message that
 * passes the dedupe — which is what this does. Every door is HANDED the key, and the validator
 * `validate:every-door-keeps-the-message` fails the build if one is reached without it.
 *
 * ONE PUT, ONE ROW, IN THE SAME PLACE. The `.eml` and its `inbound_message` row are written
 * together, so the index and the bucket cannot disagree about what was kept.
 *
 * -- A SPOOF IS NOT KEPT, DELIBERATELY ----------------------------------------------------------
 *
 * A message whose `From:` claims one of the two Managing Partners and which FAILED authentication
 * is the one shape this mailbox must not archive. `os@joinwestpeek.com` is publicly addressable, so
 * anyone in the world can forge that From line; keeping the result would give an attacker durable
 * storage inside the firm's own bucket, indexed under a partner's name, which is a worse outcome
 * than losing bytes nobody sent. NOTHING IS DROPPED BY THIS: the message still becomes a routing
 * card carrying its text and the verdict that refused it, exactly as before — see the
 * `claimsToBePartner` branch below. Ordinary mail from anyone who is not claiming to be a partner
 * is unaffected: a founder's email neither passes nor fails this test, because it never asserts
 * partner authority in the first place.
 */
async function keepTheMessage(
  env: Env,
  input: {
    message: { from: string; to: string; headers: Headers; raw: ReadableStream; rawSize: number };
    subject: string;
    sender: string;
    authority: ReturnType<typeof mailAuthority>;
    firmScope: string;
    fromFirmMailbox?: boolean;
  },
): Promise<KeptMessage> {
  const { message, subject, sender, authority, firmScope } = input;

  /*
   * READ HERE ONLY WHEN IT IS SAFE TO. An oversize message from anyone but a partner goes to R2 as
   * a stream and is never decoded — the asymmetry the oversize branch has always depended on. A
   * partner's oversize message IS read, because their words are the request (21 Sep 2026); it is
   * bounded by Email Routing's 25 MB and the isolate has 128.
   *
   * NOT A `tee()`, and this is a recorded deadlock rather than a preference: in workerd a tee'd
   * branch nobody is reading applies backpressure to the source once its buffer fills, so the R2
   * branch stalls waiting on a text branch that is only read after the put. The bytes are read ONCE
   * into memory and both the store and the text come from that buffer.
   */
  const readable = message.rawSize <= MAX_BODY_BYTES || authority.isAssignment;

  const claimsToBePartner = ASSIGNING_PARTNERS.includes(addressIn(message.headers.get("from")) ?? "");
  if (claimsToBePartner && !authority.verdict.passed) {
    const text = readable ? await new Response(message.raw).text() : null;
    await appendEvent(env, {
      eventType: "inbound_email.not_stored_spoof",
      actorType: "system",
      actorId: "inbound_email",
      objectType: "inbound_email",
      objectId: `${message.from}:${subject}`.slice(0, 200),
      firmScope,
      payload: { from: sender, to: message.to, subject, bytes: message.rawSize, refused_because: authority.verdict.reason },
    });
    return { key: null, rowId: null, failure: "", text, refusedAsSpoof: true };
  }

  /*
   * KEPT AS BYTES, NEVER RE-WRAPPED INTO A STREAM. `buffered` used to be `new Blob([bytes]).stream()`
   * — a stream R2 cannot see the length of, which is exactly the shape the comment below this one
   * warns against for the OTHER branch (`Provided readable stream must have a known length`). The
   * bytes are already in memory; handing R2 the `Uint8Array` itself is both the fix and the simpler
   * code, because an `ArrayBufferView`'s length is never in question.
   */
  let text: string | null = null;
  let buffered: Uint8Array | null = null;
  if (readable) {
    buffered = new Uint8Array(await new Response(message.raw).arrayBuffer());
    text = new TextDecoder().decode(buffered);
  }

  /*
   * IDEMPOTENT BY THE INDEX. `POST /api/inbound-email/reingest` deliberately clears the dedupe row
   * so a stored message can be read through the door AGAIN; without this, "again" would also mean a
   * second identical copy of the same bytes in the bucket every time. The index answers "do we
   * already have this message" in one read, and the existing key is handed straight to the doors.
   */
  const messageId = inboundMessageKey(message.headers);
  if (messageId) {
    const already = await env.WP_OS_DB.prepare("SELECT id, r2_key FROM inbound_message WHERE message_id = ?1")
      .bind(messageId)
      .first<{ id: string; r2_key: string }>();
    if (already) return { key: already.r2_key, rowId: already.id, failure: "", text, refusedAsSpoof: false };
  }

  if (!env.WP_OS_DOCUMENTS) {
    return { key: null, rowId: null, failure: "the document store is not bound", text, refusedAsSpoof: false };
  }

  const key = `inbound-email/${new Date().toISOString().slice(0, 10)}/${crypto.randomUUID()}.eml`;
  try {
    if (buffered) {
      await env.WP_OS_DOCUMENTS.put(key, buffered, {
        httpMetadata: { contentType: "message/rfc822" },
        customMetadata: { from: sender.slice(0, 200), subject: subject.slice(0, 200), ...(input.fromFirmMailbox ? { [FIRM_MAILBOX_MARK]: "1" } : {}) },
      });
    } else {
      /*
       * THROUGH A `FixedLengthStream`, AND WITHOUT IT NOTHING WAS EVER STORED. R2 refuses a body
       * whose length it does not know — `Provided readable stream must have a known length` — and
       * the swallowed catch that used to sit here turned that into "this system did not keep a
       * copy" on a card, every single time, for a month. `rawSize` is the length the runtime
       * already knows. `pipeTo` is deliberately not awaited before the `put`: awaiting it would
       * block on a writable nobody is draining yet.
       */
      const sized = new FixedLengthStream(message.rawSize);
      const pumped = message.raw.pipeTo(sized.writable);
      await env.WP_OS_DOCUMENTS.put(key, sized.readable, {
        httpMetadata: { contentType: "message/rfc822" },
        customMetadata: { from: sender.slice(0, 200), subject: subject.slice(0, 200), ...(input.fromFirmMailbox ? { [FIRM_MAILBOX_MARK]: "1" } : {}) },
      });
      await pumped;
    }
  } catch (err) {
    /*
     * A FAILED STORE IS NEVER SILENT, AND NEVER LOSES THE MESSAGE. Both halves matter. The old
     * `catch { storedKey = null }` here and in `openAssignmentCard` meant a store that had been
     * broken since the day it shipped reported nothing at all; and the card must still open with
     * the text, because storage failing is not a reason for a partner's request to disappear.
     */
    const reason = String(err).slice(0, 300);
    await appendEvent(env, {
      eventType: "inbound_email.store_failed",
      actorType: "system",
      actorId: "inbound_email",
      objectType: "inbound_email",
      objectId: `${message.from}:${subject}`.slice(0, 200),
      firmScope,
      payload: { from: sender, to: message.to, subject, bytes: message.rawSize, intended_key: key, reason },
    });
    return { key: null, rowId: null, failure: reason, text, refusedAsSpoof: false };
  }

  const rowId = `inm_${crypto.randomUUID()}`;
  await env.WP_OS_DB.prepare(
    `INSERT OR IGNORE INTO inbound_message
       (id, message_id, r2_key, from_address, to_address, subject, received_at, bytes, mail_authority_json, firm_scope)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)`,
  )
    .bind(
      rowId,
      // A message with no Message-ID is honestly unique rather than dishonestly merged with the
      // next one: the dedupe table already treats it as unrecognisable, and so does this.
      messageId ?? `no-message-id:${rowId}`,
      key,
      sender.slice(0, 320),
      message.to.slice(0, 320),
      subject.slice(0, 500),
      new Date().toISOString(),
      message.rawSize,
      JSON.stringify({
        spf: authority.verdict.spf,
        dkim: authority.verdict.dkim,
        dmarc: authority.verdict.dmarc,
        signing_domain: authority.verdict.signing_domain,
        passed: authority.verdict.passed,
        partner: authority.partnerAddress,
      }),
      firmScope,
    )
    .run();

  return { key, rowId, failure: "", text, refusedAsSpoof: false };
}

/**
 * The card this message produced, recorded on the index row.
 *
 * WRITTEN FROM THE CALLER, once each door has returned, rather than inside the doors. The doors
 * differ in what they open (a funnel entry, an assignment, a routing card, a steer on a card that
 * already existed); what they have in common is that the handler holds both the stored key and the
 * resulting card id at exactly one moment, which is here. `GET /api/work-cards/:id/request-message`
 * is a join on this column and nothing else.
 */
function notKept(kept: KeptMessage): string {
  if (kept.refusedAsSpoof) {
    return (
      "The message was NOT kept: its From line claims a Managing Partner and it did not authenticate, " +
      "so it is not archived under their name. Its words are above and it is still in the mailbox."
    );
  }
  return (
    `The message could NOT be kept${kept.failure ? ` (${kept.failure})` : ""} — its words are above, ` +
    "and the original is still in the mailbox. This is a fault: see the inbound_email.store_failed event."
  );
}

async function linkStoredMessage(env: Env, kept: KeptMessage, cardId: string | null | undefined): Promise<void> {
  if (!cardId) return;
  // Whose words just landed on this card (p0-split): it decides what a turn on it may do. A spoof has no row, still marked.
  const theirs = !!kept.partnerMail && !!kept.mail && partnerTyped(kept.mail.text, kept.partnerMail.subject);
  await markWords(env, cardId, !theirs).run();
  if (!kept.rowId) return;
  const read = (await kept.chiefRead?.answer()?.catch(() => null))?.firstRead;
  if (read) {
    const { keepDoorRead } = await import("../services/partnerUnderstood");
    await keepDoorRead(env, { inboundId: kept.rowId, cardId, read }).catch((err) => console.error("keeping the chief's read failed; the sweep reads this email itself", err));
  }
  await env.WP_OS_DB.prepare("UPDATE inbound_message SET work_card_id = ?2 WHERE id = ?1 AND work_card_id IS NULL")
    .bind(kept.rowId, cardId)
    .run();
  // The partner who owns an open ask on this card has written back: its reminders stop.
  const who = await env.WP_OS_DB.prepare("SELECT json_extract(mail_authority_json, '$.partner') AS partner FROM inbound_message WHERE id = ?1")
    .bind(kept.rowId)
    .first<{ partner: string | null }>();
  if (who?.partner) await noteReplyOnCard(env, cardId, who.partner);
  // His email is read (and answered "Got it") on the next minute's tick, not up to five minutes later.
  await workSweepDueNow(env, new Date());
  /*
   * #354: THE EMAIL THAT EXPLAINS A SHARE. This is the one place every path puts a message on a card,
   * so it is where a partner's email that links a file he shared meets the "Shared by" question that
   * share opened: joined to this card's job, nothing asked. The partner is the AUTHENTICATED one
   * recorded on the stored message, never a name read out of it. Never throws into the door.
   */
  try {
    if (!kept.text) return;
    const who = await env.WP_OS_DB.prepare("SELECT json_extract(mail_authority_json, '$.partner') AS partner FROM inbound_message WHERE id = ?1").bind(kept.rowId).first<{ partner: string | null }>();
    if (who?.partner) await joinSharesNamedIn(env, { cardId, partnerEmail: who.partner, text: (await mailOf(kept.text, kept.mail)).text });
  } catch (err) {
    console.error("joining a named share failed", err);
  }
}

/**
 * A REPLY IS READ THE SAME WAY WHATEVER ITS SIZE (27 Sep 2026).
 *
 * THE DEFECT THIS CLOSES, twice in one day. Scooter answered Porter's hand-off email ("Re: Porter:
 * Community site redesign — now yours") with two attachments — 3 MB — and, hours later, answered the
 * PLAN email with the new Carlos photo attached — 472 KB. Both were over `MAX_BODY_BYTES`, and the
 * oversize branch opened a partner's message straight through `openAssignmentCard` without ever
 * asking whether it was a reply: two new Walker cards, two new hand-ons (one to Porter, one to
 * Percy), and the card the replies were actually about sat BLOCKED waiting for exactly those words.
 * The small path had the reply check; the big path had a copy of everything except it — "two
 * components each keeping their own list".
 *
 * So there is ONE check now and both sizes go through it, with the threading headers read the same
 * way and the attachments kept against the card the reply steers: the packet decision (which
 * carries its own capability token) first, then the steer matcher — by our `wpt_` token in
 * `In-Reply-To`/`References`, else by "Re: <a subject we sent this partner>". Decided or steered →
 * indexed against the card, and done. Attempted but refused → the same routing card the small path
 * has always opened, with the reason on it. Not a reply at all → false, and the caller's ladder runs.
 */
/** The chief's one read of this email, whoever asks first (replyIntent.ts): his own words, or the subject when he wrote none. */
function chiefReadOf(subject: string, mail: Mail | null): OneRead {
  const about = strippedSubject(subject) || subject;
  return oneReadOf({ subject: about, words: partnersOwnWords(mail?.text ?? "").trim() || about, files: mail ? requestAttachments(mail).attachments.map((f) => f.filename) : [] });
}

async function handleIfReply(
  env: Env,
  input: {
    message: { from: string; to: string; headers: Headers };
    subject: string;
    sender: string;
    raw: string;
    kept: KeptMessage;
    inReplyTo: string | null;
    references: string | null;
    firmScope: string;
    /** Triggers that appeared only in the quoted original — recorded on the event so the split is visible. */
    quotedOnly: readonly string[];
    /** 9 Oct 2026 (rule 1d): the partner's answer to "which job is this for?", when there is one. */
    routeAs?: RouteAs | null;
    fromFirmMailbox?: boolean;
    onHandled?: (handled: DoorHandled) => void;
  },
): Promise<boolean> {
  const { message, subject, sender, raw, kept, inReplyTo, references, firmScope } = input;
  const mail = await mailOf(raw, kept.mail);
  /*
   * RULE 1e (9 Oct 2026): AN EMPTY EMAIL STEERS NOTHING AND OPENS NOTHING. "Sent from my iPhone" and
   * nothing else — no words above the quote, no file — on a reply (or with no subject at all) is a
   * pocket send. It used to reach the steer matcher, which opened "a reply I could not act on" card.
   * A forward is never empty here: its content is the forwarded message.
   */
  const written = withoutSignatures(writtenAndQuoted(`\r\n\r\n${mail.text}`, { inReplyTo, references, subject }).written);
  const isReply = threadTokensIn({ inReplyTo, references }).length > 0 || /^\s*(?:re|aw|sv)\s*:/i.test(subject);
  const isForward = /^\s*(?:fwd?|fw)\s*:/i.test(subject);
  const files = requestAttachments(mail);
  if (!written && !isForward && files.attachments.length === 0 && files.unread.length === 0 && (isReply || !strippedSubject(subject).trim())) {
    await appendEvent(env, {
      eventType: "inbound_email.empty",
      actorType: "system",
      actorId: "inbound_email",
      objectType: "inbound_email",
      objectId: `${message.from}:${subject}`.slice(0, 200),
      firmScope,
      payload: { from: sender, to: message.to, subject, mailbox: INTAKE_MAILBOX, stored: kept.key, reply: isReply },
    });
    return true;
  }
  /*
   * RULE 4 (0255): "PORTER, NOTE: …" from an authenticated partner is kept verbatim in his profile.
   * An email that says nothing else opens nothing; anything else in it is routed as usual.
   */
  const authority = mailAuthority({ fromHeader: message.headers.get("from"), authenticationResults: message.headers.get("authentication-results"), fromFirmMailbox: input.fromFirmMailbox });
  if (authority.isAssignment && authority.partnerAddress) {
    const { notes, rest } = profileNotesIn(written);
    if (notes.length) {
      const keptNotes = await recordProfileNotes(env, authority.partnerAddress, notes);
      await appendEvent(env, {
        eventType: "partner_profile.noted",
        actorType: "system",
        actorId: "inbound_email",
        objectType: "partner_profile",
        objectId: authority.partnerAddress.toLowerCase(),
        firmScope,
        payload: { notes: notes.length, kept: keptNotes, stored: kept.key },
      });
      if (!withoutSignatures(rest) && files.attachments.length === 0) return true;
    }
  }
  /*
   * ── A REPLY THAT DECIDES A PACKET, READ BEFORE ANYTHING ELSE ─────────────────────────────────
   *
   * Operator, 17 Sep 2026: "you can have Parker give us a special #hashtag to use and anything
   * after that is the reason?"
   *
   * FIRST, because a decision reply is the one shape here that is ALREADY addressed: the partner is
   * answering a specific packet, and there is nothing for the ladder below to work out. Running it
   * after the triggers would let a reply whose quoted original mentions a company open a funnel
   * entry for it.
   *
   * THE OUTER `From:` AND THE OUTER HEADERS, not `trueSender` — the same distinction the assignment
   * check makes eighty lines below, and for the same reason. `trueSender` is the FORWARDED origin,
   * which is right for filing a founder and catastrophic for authority: reading it here would mean
   * anyone whose email a partner forwards inherits the ability to cancel a month's plan.
   *
   * IT DOES NOT SWALLOW THE MESSAGE. A reply that decided something returns and nothing else runs,
   * because there is nothing else to do with it. A reply that carried a tag but could NOT be read —
   * a wrong code, an expired one, two answers, an unauthenticated sender — falls through to the
   * routing card with the reason on it, which is the "unsure means Porter, never a guess" rule
   * landing on the door Porter already owns. An ordinary email is untouched: `attempted` is false
   * and nothing above has happened.
   */
  /*
   * HER REPLY TO A TLC DRAFTS NOTICE (owner, 24 Oct 2026): "approve all", "approve 1, 3", "skip 2",
   * "change 2: …". Bound to the drafts of the notice its reference names, and only from her authenticated
   * address (services/tlcDraftNotice.ts). A reply it cannot act on falls through to the ordinary door.
   * Both readers below get the DECODED text body, never the raw MIME: `newTextOf` cuts at the first "From:" line,
   * which in raw MIME is the header block, so her first real "Approve all" (TLC-ZF84KK, 24 Oct 2026) read as empty.
   */
  // A BRAND'S REPLY, NOW WITH ITS WORDS: "not a fit / no thanks" stops it for good; anything else drafts the pitch.
  if (!ASSIGNING_PARTNERS.includes((addressIn(sender) ?? "").toLowerCase())) {
    const { recordBrandReplyText } = await import("../services/learningClub");
    const { newTextOf } = await import("../../shared/events/packetDecisionToken");
    // Preserve thread and reply-all headers; Wynn decodes the body and removes the quoted original.
    const brand = await recordBrandReplyText(env, { from: sender, subject, text: raw, mail, messageId: message.headers.get("message-id") }).catch(() => ({ matched: 0, stop: null }));
    void newTextOf;
    if (brand.matched > 0) {
      // A brand's answer is Wynn's (tlcBrandReply), never an "Unclear email" card for Porter.
      await appendEvent(env, {
        eventType: "inbound_email.received", actorType: "system", actorId: "inbound_email", objectType: "inbound_email",
        objectId: `${message.from}:${subject}`.slice(0, 200), firmScope,
        payload: { from: sender, to: message.to, subject, triggers: [], routed: [], mailbox: INTAKE_MAILBOX, tlc_brand_reply: brand.stop },
      });
      input.onHandled?.({ by: "tlc_brand_reply", ref: null, detail: `brand reply: ${brand.stop}` });
      return true;
    }
  }
  {
    // HER ANSWER TO WYNN'S BRAND-REPLY APPROVAL EMAIL ("approved" / her notes / "skip"), from her authenticated address.
    // Restored 15 Dec 2026: Wynn still sends these emails (sendReplyApprovals), and with this door retired every answer
    // to a brand, the priced one-pager and the agreement included, sat in NOTIFIED with nothing able to move it. The
    // same drafts can also be decided in the #/learning-club Drafts Queue; both paths take the same one-time claim.
    const { applyBrandReplyApproval } = await import("../services/tlcBrandReply");
    const out = await applyBrandReplyApproval(env, { fromHeader: message.headers.get("from"), authenticationResults: message.headers.get("authentication-results"), subject, body: raw, mail })
      .catch((err) => ({ handled: false, ref: null, detail: err instanceof Error ? err.message : String(err) }));
    if (out.handled) {
      await appendEvent(env, {
        eventType: "inbound_email.received", actorType: "system", actorId: "inbound_email", objectType: "inbound_email",
        objectId: `${message.from}:${subject}`.slice(0, 200), firmScope,
        payload: { from: sender, to: message.to, subject, triggers: [], routed: [], mailbox: INTAKE_MAILBOX, tlc_brand_reply_approval: out.ref, detail: out.detail },
      });
      input.onHandled?.({ by: "tlc_brand_reply_approval", ref: out.ref, detail: out.detail });
      return true;
    }
  }
  // The TLP-* send-pause and TLC-* draft-digest reply doors stay retired: the pitch, the playbook and every drip draft
  // are approved in the #/learning-club page. A reply to one is told so, then carries on below.
  {
    const { answerRetiredApproveReply } = await import("../services/tlcSendPause");
    await answerRetiredApproveReply(env, { fromHeader: message.headers.get("from"), authenticationResults: message.headers.get("authentication-results"), subject, body: raw, mail })
      .catch((err) => console.error("answerRetiredApproveReply", err));
  }
  const replyDecision = await applyReplyDecision(env, {
    fromHeader: message.headers.get("from"),
    authenticationResults: message.headers.get("authentication-results"),
    subject,
    // THE DECODED TEXT, not raw MIME (4 Dec 2026): on raw MIME `newTextOf` cut at the "From:" header line, so no
    // reply's words were ever read and no packet was ever decided by email (no decided_by_email event since 17 Sep).
    body: mail.text,
  });
  if (replyDecision.decided) {
    await appendEvent(env, {
      eventType: "inbound_email.received",
      actorType: "system",
      actorId: "inbound_email",
      objectType: "inbound_email",
      objectId: `${message.from}:${subject}`.slice(0, 200),
      firmScope,
      payload: {
        from: sender, to: message.to, subject, triggers: [], routed: [], mailbox: INTAKE_MAILBOX,
        packet_decision: replyDecision.decision, packet_id: replyDecision.packetId,
      },
    });
    input.onHandled?.({ by: "packet_decision", ref: replyDecision.packetId ?? null, detail: `packet ${replyDecision.packetId ?? "?"}: ${String(replyDecision.decision)}` });
    return true;
  }
  if (replyDecision.capture) {
    const unsureCard = await openRoutingCard(env, {
      headline: "A reply I could not act on",
      subject,
      from: sender,
      raw,
      mail,
      triggers: [],
      why:
        `This looks like an answer to one of Parker's packets, and I did not act on it: ${replyDecision.capture}. ` +
        "Nothing was kept and nothing was dismissed. Open the packet on Events & Rooms and decide it there, " +
        "or ask the sender to reply again using the code in the email exactly as it is written.",
      emlKey: kept.key,
      storeNote: notKept(kept),
    });
    await linkStoredMessage(env, kept, unsureCard);
    await appendEvent(env, {
      eventType: "inbound_email.unrouted",
      actorType: "system",
      actorId: "inbound_email",
      objectType: "inbound_email",
      objectId: `${message.from}:${subject}`.slice(0, 200),
      firmScope,
      payload: {
        from: sender, to: message.to, subject, triggers: [], routed: [], mailbox: INTAKE_MAILBOX,
        owner: NO_TRIGGER_ROUTE.owner, routing_card_id: unsureCard,
        packet_decision: "NOT_READ", packet_decision_detail: replyDecision.capture,
      },
    });
    return true;
  }

  /*
   * ── A REPLY THAT STEERS A PIECE OF WORK ──────────────────────────────────────────────────────
   *
   * Read after the packet decision (which is destructive and carries its own capability token) and
   * before the trigger ladder, for the same reason the packet decision is read before it: a reply is
   * ALREADY addressed. There is nothing for the ladder to work out, and running it first would let a
   * reply whose quoted original names a company open a funnel entry for it.
   *
   * THE OUTER HEADERS, not `trueSender` — the same distinction the assignment check makes, and for
   * the same reason: `trueSender` is the FORWARDED origin, so reading authority off it would let
   * anyone whose email a partner forwards steer the firm's work.
   *
   * IT DOES NOT SWALLOW THE MESSAGE when it fails. A reply carrying one of our tokens that could not
   * be acted on — an unknown token, an unauthenticated sender, nothing written above the quote —
   * falls through to the routing card with the reason on it, which is the "unsure means Porter,
   * never a guess" rule landing on the door Porter already owns.
   */
  const steer = await steerFromReply(env, {
    fromHeader: message.headers.get("from"),
    authenticationResults: message.headers.get("authentication-results"),
    subject,
    raw,
    mail,
    inReplyTo,
    references,
    emlKey: kept.key,
    routeAs: input.routeAs ?? null,
    messageId: inboundMessageKey(message.headers),
  }, { readWords: kept.chiefRead?.read });
  /*
   * RULE 1d (9 Oct 2026): THE ROUTER COULD NOT TELL WHICH OPEN JOB THIS IS. Porter asks the partner
   * once, in plain words, and opens nothing; his answer (or 24 hours) routes the stored message.
   */
  if (steer.clarify && authority.partnerAddress) {
    const messageId = inboundMessageKey(message.headers) ?? `no-message-id:${kept.rowId ?? crypto.randomUUID()}`;
    const asked = await askWhichCard(env, { messageId, partner: authority.partnerAddress.toLowerCase(), subject, written, emlKey: kept.key, raw, candidates: steer.clarify });
    await appendEvent(env, {
      eventType: "inbound_email.received",
      actorType: "system",
      actorId: "inbound_email",
      objectType: "inbound_email",
      objectId: `${message.from}:${subject}`.slice(0, 200),
      firmScope,
      payload: { from: sender, to: message.to, subject, triggers: [], routed: [], mailbox: INTAKE_MAILBOX, clarification: asked.id, asked_before: asked.already, candidates: steer.clarify.map((c) => c.cardId) },
    });
    input.onHandled?.({ by: "clarification", ref: asked.id, detail: `asked which open job this is for (${steer.clarify.length} candidates)` });
    return true;
  }
  if (steer.steered) {
    /*
     * THE REPLY IS INDEXED AGAINST THE CARD IT STEERED, which is the whole of Scooter's 21 Sep
     * failure closed. A steer keeps the written half only — correctly — and until now the quoted
     * half, and the message itself, went nowhere at all.
     */
    await linkStoredMessage(env, kept, steer.linkTo ?? (steer.thread!.object_type === "work_card" ? steer.thread!.object_id : null));
    await appendEvent(env, {
      eventType: "inbound_email.received",
      actorType: "system",
      actorId: "inbound_email",
      objectType: "inbound_email",
      objectId: `${message.from}:${subject}`.slice(0, 200),
      firmScope,
      payload: {
        from: sender, to: message.to, subject, triggers: [], routed: [], mailbox: INTAKE_MAILBOX,
        steered: { thread_token: steer.thread!.token, card_kind: steer.thread!.card_kind, employee: steer.thread!.employee },
        // What did NOT fire because it was only in the quoted original. The whole point of the fix.
        ...(input.quotedOnly.length ? { quoted_only_triggers: input.quotedOnly } : {}),
      },
    });
    return true;
  }
  if (steer.attempted && steer.reason) {
    const unsureCard = await openRoutingCard(env, {
      headline: "A reply I could not act on",
      subject,
      from: sender,
      raw,
      mail,
      triggers: [],
      why: `This replies to one of our own notes and I did not act on it: ${steer.reason}. Nothing was changed.`,
      emlKey: kept.key,
      storeNote: notKept(kept),
    });
    await linkStoredMessage(env, kept, unsureCard);
    await appendEvent(env, {
      eventType: "inbound_email.unrouted",
      actorType: "system",
      actorId: "inbound_email",
      objectType: "inbound_email",
      objectId: `${message.from}:${subject}`.slice(0, 200),
      firmScope,
      payload: {
        from: sender, to: message.to, subject, triggers: [], routed: [], mailbox: INTAKE_MAILBOX,
        owner: NO_TRIGGER_ROUTE.owner, routing_card_id: unsureCard, steer_refused: steer.reason,
      },
    });
    return true;
  }

  return false;
}

async function handleInboundEmailOnce(
  message: { from: string; to: string; headers: Headers; raw: ReadableStream; rawSize: number },
  env: Env,
  options: InboundOptions = {},
): Promise<void> {
  /*
   * DECODED HERE, at the one place the raw header is read.
   *
   * `classifyInbound` decodes its own input, so the ordinary path was fine and the OVERSIZE path —
   * which reads this variable directly — was not. Scooter's forwarded Vynlo deck opened a card
   * titled `Too big to read: =?utf-8?Q?Fwd:_Vynlo_=E2=80=94_pre-seed_|_live_social_music...?=`,
   * which is unreadable to a partner, and worse: the company match, the trigger scan and the
   * forwarding-prefix strip all ran against that encoded string, so a subject naming the company
   * could not match it. Any subject with an em dash or an accent arrives encoded, which is most
   * forwards from founders.
   */
  const subject = decodeHeader(message.headers.get("subject") ?? "");
  const firmScope = "west-peek";

  /*
   * The From HEADER, not the envelope sender.
   *
   * `message.from` is the SMTP envelope address, which for anything sent through a delivery service
   * is a bounce-tracking token like `010001a027045243-…@amazonses.com` rather than a person. The
   * capture would then record who relayed the message instead of who wrote it, and Capture's own
   * person resolution reads exactly that line. The envelope stays as the fallback, because a header
   * can be absent and an envelope never is.
   */
  const sender = extractAddress(message.headers.get("from")) ?? message.from;

  /*
   * -- THE AUTHORITY VERDICT, READ ONCE ---------------------------------------------------------
   *
   * Hoisted here because the store below needs it (a forged partner message is not archived) and
   * because two copies of it used to be computed in this function — one inside the oversize branch
   * and one two hundred lines further down — which is the "two components each keeping their own
   * list" shape this repo names. The OUTER `From:` and the OUTER headers, never `trueSender`: the
   * forwarded origin is right for filing a founder and catastrophic for authority.
   */
  const authority = mailAuthority({
    fromHeader: message.headers.get("from"),
    authenticationResults: message.headers.get("authentication-results"),
    fromFirmMailbox: options.fromFirmMailbox,
  });

  /*
   * THE MESSAGE IS KEPT BEFORE ANYTHING DECIDES WHAT IT IS. Unconditionally, once, for every
   * message that got past the dedupe — see `keepTheMessage` for why this cannot live in the doors.
   * It also CONSUMES the stream, so everything below reads `kept.text` rather than `message.raw`.
   */
  const kept = await keepTheMessage(env, { message, subject, sender, authority, firmScope, fromFirmMailbox: options.fromFirmMailbox });
  if (authority.isAssignment) kept.partnerMail = { subject };

  // THE FIRM'S OWN "(ignore)" TEST SEND (6 Nov 2026): kept above, recorded here, and no card. See shared/intake/firmSelfTest.ts.
  if (isFirmSelfTest({ from: sender, subject, verdict: authority.verdict, isPartner: authority.partnerAddress !== null })) {
    await appendEvent(env, {
      eventType: "inbound_email.self_test",
      actorType: "system",
      actorId: "inbound_email",
      objectType: "inbound_email",
      objectId: `${message.from}:${subject}`.slice(0, 200),
      firmScope,
      payload: { from: sender, to: message.to, subject, mailbox: INTAKE_MAILBOX, stored: kept.key },
    });
    options.onHandled?.({ by: "firm_self_test", ref: null, detail: "the firm's own test send, marked ignore" });
    return;
  }

  // A CHIEF NEVER ACTS ON A CHIEF'S MAIL (25 Dec 2026): kept above, recorded here, nothing else, so nothing can loop.
  if (isChiefAddress(sender)) {
    await appendEvent(env, {
      eventType: "inbound_email.chief_sender",
      actorType: "system",
      actorId: "inbound_email",
      objectType: "inbound_email",
      objectId: `${message.from}:${subject}`.slice(0, 200),
      firmScope,
      payload: { from: sender, to: message.to, subject, stored: kept.key },
    });
    options.onHandled?.({ by: "chief_sender", ref: null, detail: "sent by a chief of staff; nothing acted on" });
    return;
  }

  /*
   * THE THREADING HEADERS, READ ONCE FOR BOTH SIZES (27 Sep 2026). They used to be read below the
   * oversize branch, so an oversize reply never saw them — see `handleIfReply` for what that cost.
   */
  const inReplyTo = message.headers.get("in-reply-to");
  const references = message.headers.get("references");

  /*
   * THE ONE PARSE OF THIS MESSAGE (22 Nov 2026). Made here, once, and carried on `kept` to every reader in this request;
   * it is gone when the request is (nothing in effects/mail.ts keeps it).
   *
   * A MESSAGE THE PARSER REFUSES IS KEPT AND FLAGGED, NEVER LOST, AND NEVER READ AS AN EMPTY ONE (22 Nov 2026,
   * olp_m81kzk624ngsdh1v). The .eml is already in R2 (`kept.key`); the problem goes on Sequoia's desk with the stored
   * key so the message can be opened by hand, and the door STOPS: no reader below sees it, so no card, reply or steer
   * is made from a message nobody could read.
   */
  kept.mail = kept.text ? await readMail(kept.text) : null;
  if (kept.mail) {
    const parsed = kept.mail;
    if (parsed.problem) {
      await raiseUnreadMail(env, {
        dedupeKey: `unparseable:${kept.key ?? message.headers.get("message-id") ?? subject}`,
        title: `An email could not be read: ${subject || "(no subject)"}`.slice(0, 200),
        body: `From ${sender}. The mail parser refused it (${parsed.problem}). It is kept as ${kept.key ?? "(not stored)"}; nothing was acted on.`,
        objectId: kept.key ?? `${sender}:${subject}`,
      });
      await appendEvent(env, {
        actorType: "system",
        actorId: "inbound_email",
        eventType: "inbound_email.unparseable",
        objectType: "inbound_email",
        objectId: (kept.key ?? `${sender}:${subject}`).slice(0, 200),
        firmScope,
        payload: { from: sender, subject, stored: kept.key, problem: parsed.problem },
      });
      options.onHandled?.({ by: "unparseable", ref: kept.key, detail: `the mail parser refused it (${parsed.problem}); kept and put on the desk, nothing acted on` });
      return;
    }
  }

  const control = kept.mail ? await applyChiefControlEmail(env, {
    authority,
    words: kept.mail.text,
    direct: !options.replayedFromHold && !options.routeAs && !options.replyOnThread && !options.receivedTldr &&
      !inReplyTo && !references && !/^\s*(?:re|aw|sv|fwd?|fw):/i.test(subject) &&
      !message.headers.has("resent-from") && !/<blockquote\b/i.test(kept.mail.html) &&
      !forwardedOrigin(kept.text ?? "") && kept.mail.files.length === 0,
  }) : { applied: false as const };
  if (control.applied && !control.alsoAsks) {
    options.onHandled?.({ by: "operating_control", ref: null, detail: `Owner control applied: ${control.operation}.` });
    return;
  }
  if (kept.mail && authority.isAssignment && authority.partnerAddress && !options.replayedFromHold && !options.routeAs && !message.headers.has("resent-from")) {
    const { readChiefReminderReply } = await import("../services/chiefReminderRequests");
    const stopped = await readChiefReminderReply(env, {
      partnerAddress: authority.partnerAddress, fromHeader: message.headers.get("from"), subject, inReplyTo, references,
      messageId: message.headers.get("message-id"), words: kept.mail.text,
    }, options.readers);
    if (stopped && !stopped.also) {
      options.onHandled?.({ by: "chief_reminders", ref: null, detail: stopped.confirmed ? stopped.detail : `${stopped.detail} The confirmation email did not go.` });
      return;
    }
  }
  if (await operatingStopped(env)) {
    // HELD, NEVER ONLY A NOTICE (review of #618, F2): the stored copy is worked through this door after she resumes.
    if (kept.key) {
      await holdMailForResume(env, kept.key, options.routeAs ?? null);
      options.onHandled?.({ by: "operations_paused", ref: kept.key, detail: "Held while agents are paused; worked after the resume." });
      return;
    }
    await raiseUnreadMail(env, { dedupeKey: `operations_paused:${subject}:${sender}`.slice(0, 300),
      title: "Mail arrived while agents were paused and could not be stored",
      body: `From ${sender.slice(0, 120)}, subject "${subject.slice(0, 120)}". It could not be kept for after the resume (${kept.failure || "not stored"}); it is still in the mailbox.`,
      objectId: `${sender}:${subject}`.slice(0, 200) });
    options.onHandled?.({ by: "operations_paused", ref: null, detail: "Not stored, so it could not be held; on the desk instead." });
    return;
  }

  /*
   * SECRETS BY EMAIL (0253, 6 Oct 2026) — BEFORE ANY DOOR. An authenticated partner's
   * `SECRET NAME=value` lines are read here, ahead of the oversize branch, the follow-up join and
   * the assignment: the value is encrypted into `secret_handoff`, scrubbed from the stored .eml and
   * from the text every door below reads (`kept.text` is replaced), and the partner hears "Stored".
   * An email that was nothing but secrets opens no card and joins no card.
   */
  if (authority.isAssignment && kept.text) {
    const { secretDoor } = await import("../services/secretHandoff");
    const { loadRegistry } = await import("../services/webPropertyRegistry");
    const door = await secretDoor(env, { mail: kept.mail!, subject, kept, partnerAddress: authority.partnerAddress!, firmScope, registry: await loadRegistry(env), employee: ROUTING_EMPLOYEE, replyOnThread: options.replyOnThread ?? null });
    if (door.stored.length || door.refused.length) {
      // The scrubbed copy and its parse replace the original together, so no reader below sees the value.
      kept.text = door.mail.raw;
      kept.mail = door.mail;
      if (door.onlySecrets) {
        await appendEvent(env, {
          eventType: "inbound_email.received",
          actorType: "system",
          actorId: "inbound_email",
          objectType: "inbound_email",
          objectId: `${message.from}:${subject}`.slice(0, 200),
          firmScope,
          payload: { from: sender, to: message.to, subject, bytes: message.rawSize, mailbox: INTAKE_MAILBOX, secrets_stored: door.stored.map((x) => x.name), secrets_refused: door.refused.map((r) => r.name), stored: kept.key },
        });
        return;
      }
      if (door.line && !options.receivedTldr) options = { ...options, receivedTldr: door.line };
    }
  }

  const mail = kept.mail ?? null;

  /*
   * A CHIEF COPIED OR TAGGED IS ASSIGNED (25 Dec 2026): "maybe the solution is to always cc our repsective chiefs of
   * staff". Only an authenticated partner's mail is read this way. `threadCard` is set when the mail only copies a
   * chief on a thread that chief already owns: it is filed there, with no second card and no second acknowledgement.
   */
  const written = authority.isAssignment && mail
    ? withoutSignatures(writtenAndQuoted(`\r\n\r\n${mail.text}`, { inReplyTo, references, subject }).written)
    : "";
  const asked = authority.isAssignment
    ? chiefsAsked({ to: message.headers.get("to"), cc: message.headers.get("cc"), envelopeTo: message.to, written: `${subject}\n${written}` })
    : [];
  const chiefOfStaff = authority.isAssignment ? chiefFor(authority.chiefOfStaff!, asked) : null;
  const threadCard = async (): Promise<boolean> => {
    if (!authority.isAssignment) return false;
    const card = await chiefThreadFollowUp(env, {
      headers: message.headers,
      sender: authority.partnerAddress!,
      intake: INTAKE_MAILBOX,
      tagged: chiefsAsked({ written }).length > 0,
    });
    if (!card) return joinCopied();
    await linkStoredMessage(env, kept, card);
    options.onHandled?.({ by: "chief_thread", ref: card, detail: "filed on the open ask this thread already has" });
    return true;
  };
  // A PARTNER'S REPLY TO SOMEBODY ELSE, WITH US ONLY COPIED, JOINS ITS THREAD'S CARD: no second card. Written to us, or
  // tagging or copying a chief, it is an instruction and goes on down the normal path.
  const joinCopied = async (): Promise<boolean> => {
    if (!mail || asked.length > 0 || addressesIn(message.headers.get("to")).some(isSystemAddress)) return false;
    const card = await joinCopiedReply(env, { fromHeader: message.headers.get("from"), subject, inReplyTo, references, messageId: inboundMessageKey(message.headers), raw: kept.text ?? "", mail, emlKey: kept.key }, authority.partnerAddress!);
    if (!card) return false;
    // MARKED AS COPIED BEFORE IT IS LINKED: the sweep reads only linked mail, and reads this one as a note, never as his reply.
    if (kept.rowId) await env.WP_OS_DB.prepare("UPDATE inbound_message SET mail_authority_json = json_set(COALESCE(mail_authority_json, '{}'), '$.copied_to', ?2) WHERE id = ?1")
      .bind(kept.rowId, addressesIn(message.headers.get("to")).join(", ")).run();
    await linkStoredMessage(env, kept, card);
    await appendEvent(env, {
      eventType: "inbound_email.received", actorType: "system", actorId: "inbound_email", objectType: "inbound_email",
      objectId: `${message.from}:${subject}`.slice(0, 200), firmScope,
      payload: { from: sender, to: message.to, subject, triggers: [], routed: [], mailbox: INTAKE_MAILBOX, copied_reply_card: card },
    });
    options.onHandled?.({ by: "copied_reply", ref: card, detail: "filed on the card its thread is about; not an answer or an approval" });
    return true;
  };
  const ownAsk = async (cardId: string): Promise<void> => {
    const chief = asked.length > 0 ? chiefOfStaff : null;
    if (!chief) return;
    await openChiefCcAsk(env, { cardId, chief, askedBy: authority.partnerAddress!, headers: message.headers, subject: strippedSubject(subject), written });
  };

  /*
   * AN ALLOWLIST FOR COPIED MAIL (1 Jan 2027, #967). A partner's email written to somebody else, with this system only
   * copied, may land something for ONE reason: the sender is recorded as the person that job's preview was sent to. Not
   * a "filed as a note" notice, not a thread they own, not a quoted or forwarded token. Every other copy is filed as a
   * note and stops here, never on the ordinary door. Mail addressed TO os@ or a chief is untouched. A brand-new ask that
   * only copies a chief (os@ nowhere on it) still goes to that chief.
   */
  const toList = addressesIn(message.headers.get("to"));
  const ccList = addressesIn(message.headers.get("cc"));
  // The info mailbox is ours too (#990 review): a note To it was told "you only copied os@".
  const toUs = toList.some((a) => isSystemAddress(a) || a === infoMailbox(env));
  const chiefCc = ccList.some(isChiefAddress) || isChiefAddress(message.to);
  // os@ on the Cc line, or blind-copied: addressed to someone else and no chief to account for its arrival.
  const osCopied = !toUs && (ccList.some((a) => isSystemAddress(a) && !isChiefAddress(a)) || (!options.fromFirmMailbox && toList.length > 0 && !chiefCc));
  // A copy that may still go on (a new ask for a copied chief) never reaches a reply or approval reader.
  let copiedOnly = false;
  if (authority.isAssignment && authority.partnerAddress && (osCopied || (!toUs && chiefCc))) {
    const sender = authority.partnerAddress.toLowerCase();
    const reply = { fromHeader: message.headers.get("from"), subject, inReplyTo, references };
    const thread = await replyThreadFromHeaders(env, reply);
    const threadCardId = thread?.object_type === "work_card" ? thread.object_id : null;
    // A copy written on our "filed as a note" notice stays a note, even from that person: the notice asks for it to us.
    const sentThePreview = threadCardId && !(await isCopiedNotice(env, thread!.token))
      ? Boolean(await env.WP_OS_DB.prepare("SELECT 1 AS yes FROM work_card_notice WHERE work_card_id = ?1 AND kind = 'PREVIEW' AND sent = 1 AND lower(sent_to) = ?2 LIMIT 1")
        .bind(threadCardId, sender).first())
      : false;
    if (!sentThePreview) {
      const jobCard = mail
        ? await joinCopiedReply(env, { ...reply, messageId: inboundMessageKey(message.headers), raw: kept.text ?? "", mail, emlKey: kept.key }, sender, { threadCardId })
        : threadCardId;
      // A chief-only copy that is about no job yet is a new ask for that chief, which lands nothing.
      if (osCopied || jobCard) {
        // MARKED BEFORE IT IS LINKED: the sweep reads only linked mail, and reads this one as a note, never as a reply.
        if (kept.rowId) await env.WP_OS_DB.prepare("UPDATE inbound_message SET mail_authority_json = json_set(COALESCE(mail_authority_json, '{}'), '$.copied_to', ?2) WHERE id = ?1")
          .bind(kept.rowId, toList.join(", ")).run();
        if (jobCard) {
          await linkStoredMessage(env, kept, jobCard);
          await ownAsk(jobCard);
        } else {
          await raiseUnreadMail(env, { dedupeKey: `copied_no_job:${inboundMessageKey(message.headers) ?? `${sender}:${subject}`}`,
            title: "A copied email was filed as a note, with no job to put it on",
            body: `From ${sender}, subject "${subject.slice(0, 120)}". The system was only copied, so nothing was acted on. To make it a job, send it to ${INTAKE_MAILBOX} directly.`,
            objectId: `${sender}:${subject}` });
        }
        await appendEvent(env, {
          eventType: "inbound_email.received", actorType: "system", actorId: "inbound_email", objectType: "inbound_email",
          objectId: `${message.from}:${subject}`.slice(0, 200), firmScope,
          payload: { from: sender, to: message.to, subject, triggers: [], routed: [], mailbox: INTAKE_MAILBOX, stored: kept.key, copied_reply_card: jobCard },
        });
        options.onHandled?.({ by: jobCard ? "copied_reply" : "copied_note", ref: jobCard, detail: "the system was only copied: filed as a note, not an answer or an approval" });
        // Filed first: a line that cannot be read for or sent never stops the note being filed.
        if (!jobCard) await tellPartnerCopiedNotWorked(env, { headers: message.headers, partner: sender, subject, words: written, firmScope }).catch((e) => console.error("the copied-only line failed", e));
        return;
      }
      copiedOnly = true;
    }
  }

  /*
   * A BIG MESSAGE IS NOT A REJECTED ONE. This dropped a real deck on the floor.
   *
   * Operator, 22 Aug 2026: "we got an updated deck for sensori overnight to os@joinwestpeek.com."
   * It had arrived at 03:29, been logged `too_large` at 7,093,115 bytes, and been discarded —
   * silently. She found out by asking. Two things were wrong and both were mine:
   *
   * The CAP contradicted a feature the firm asked for. 256KB was chosen because "real submissions
   * are prose and a link", and then `#wpdeck` shipped, which exists precisely for decks, which are
   * megabytes. A limit written before the feature it now blocks.
   *
   * And the DROP was silent. Inbound deal flow disappearing without a word is the worst failure this
   * mailbox has: the firm cannot miss what it never learns about.
   *
   * So an oversized message is ROUTED FROM ITS HEADERS, which are already parsed and cost nothing.
   * The subject carries the trigger and the company — "#wpdealflow Sensori" is the whole routing
   * decision — so the arrival survives as a work card that says the body was not read and where to
   * go and get it. The body is still never parsed: reading seven megabytes would exhaust the 10ms
   * CPU budget a Worker invocation gets, which is the real constraint the cap was reaching for.
   */
  if (message.rawSize > MAX_BODY_BYTES) {
    const oversizeSummary = classifyInbound({ to: message.to, from: sender, subject, body: "" });

    /*
     * MATCHED FROM THE SUBJECT ALONE, which is all a header-only read has — and is usually enough,
     * because the subject is where the company name lives ("#wpdealflow Sensori"). Match-only: this
     * path never REGISTERS a company, because a name read out of a subject with no body to confirm
     * it is the weakest evidence the system takes, and a wrong new company is worse than none.
     */
    const oversizeMatch = await companyFromSubject(env, subject);
    let oversizeCompanyId = oversizeMatch?.id ?? null;
    await appendEvent(env, {
      eventType: "inbound_email.too_large_to_read",
      actorType: "system",
      actorId: "inbound_email",
      objectType: "inbound_email",
      objectId: `${message.from}:${subject}`.slice(0, 200),
      firmScope,
      payload: { from: message.from, to: message.to, subject, bytes: message.rawSize, routed: oversizeSummary.triggers },
    });

    /*
     * THE WHOLE MESSAGE IS KEPT, and this is the part that makes the arrival recoverable rather than
     * merely reported. Streaming bytes to R2 is I/O, not CPU — `put` takes the stream and never
     * decodes it — so a seven-megabyte deck costs a Worker almost nothing, while PARSING the same
     * bytes would exhaust the 10ms budget. That asymmetry is the whole design: store now, read later
     * with a fresh budget.
     *
     * Which is also why the answer to "should the sender zip it" is no. A rule that depends on
     * founders remembering to compress a deck fails the first time somebody forgets, and the firm
     * loses the deal rather than the attachment.
     */
    /*
     * ALREADY KEPT, at the top of this function, and the code that used to live here is why the
     * store moved. A PARTNER'S OVERSIZE MESSAGE IS STILL THEIR REQUEST (21 Sep 2026): "the photo is
     * attached" came in at 3.9 MB, took this path, became "Deck: Sensori ...", failed to read as a
     * deck, and never reached Porter. So a partner's oversize message is read as text as well as
     * stored; a founder's oversize deck is streamed to R2 and never decoded, exactly as before.
     */
    const storedKey = kept.key;
    const partnerText = kept.text;

    /*
     * QUEUED FOR READING, NOT ONLY STORED — the half that was missing.
     *
     * The bytes were being written to R2 and nothing ever pointed a reader at them, so the operator's
     * actual 7MB Sensori deck would have been kept and never read. The `.eml` key is what tells
     * `deckQueue` to extract the PDF before reading it, using a scheduled invocation's own CPU budget
     * rather than this handler's 10ms.
     *
     * Only when a company was matched from the headers: a deck for a company nobody can name has
     * nothing to fill in, and the routing card below is the right home for that.
     */
    /*
     * THE SAME DOOR AS A SMALL DECK. Operator, 14 Sep 2026: "i want to not have a problem with
     * oversized decks at all... all sizes should go thru". Until now a message over the cap opened a
     * card headed "Too big to read" for the routing seat — a human-shaped card about a machine
     * limit — while a small deck opened the analyst's "Deck: <Company>" card. Sensori and Vynlo sat
     * BLOCKED on that difference for three weeks. Now: when the subject names the company (it is
     * "#wpdealflow Sensori", so it usually does), the analyst's card is opened here exactly as the
     * small path opens it, the stored message is queued against that card, and the reader fills
     * the card in from its own CPU budget before the sweep lets the analyst start. Size is not a
     * fact the analyst is ever told about.
     */
    if (authority.isAssignment && partnerText !== null) {
      const rawText = partnerText;
      // THE SAME REPLY CHECK AS A SMALL MESSAGE, before any card is opened (27 Sep 2026): a
      // partner's oversize reply steers the card it answers and creates nothing new.
      kept.chiefRead = chiefReadOf(subject, mail);
      if (await threadCard()) return;
      if (!copiedOnly && await handleIfReply(env, { message, subject, sender, raw: rawText, kept, inReplyTo, references, firmScope, quotedOnly: [], routeAs: options.routeAs ?? null, fromFirmMailbox: options.fromFirmMailbox, onHandled: options.onHandled })) return;
      const cardId = await openAssignmentCard(env, {
        subject,
        partnerAddress: authority.partnerAddress!,
        chiefOfStaff: chiefOfStaff!,
        raw: rawText,
        mail,
        limits: EMAILED_TASK_LIMITS,
        emlKey: storedKey,
        readWords: kept.chiefRead.read,
        storeNote: notKept(kept),
        receivedTldr: options.receivedTldr ?? null,
        replyOnThread: options.replyOnThread ?? null,
      });
      await linkStoredMessage(env, kept, cardId);
      await ownAsk(cardId);
      await appendEvent(env, {
        eventType: "inbound_email.received",
        actorType: "system",
        actorId: "inbound_email",
        objectType: "inbound_email",
        objectId: `${message.from}:${subject}`.slice(0, 200),
        firmScope,
        payload: { from: sender, to: message.to, subject, bytes: message.rawSize, mailbox: INTAKE_MAILBOX, assignment_card_id: cardId, stored: storedKey, oversize_partner_request: true },
      });
      return;
    }

    // An admin or website email is never a deal, even when its subject names a company we know
    // ("Sensori photo swap on westpeek.ventures", 21 Sep 2026): it goes to the routing seat.
    const oversizeName = isAdminOrWebsiteSubject(subject) ? null : (oversizeMatch?.canonical_name ?? (await dealFromMessage(subject, "", sender, true))?.company ?? null);
    let oversizeCard: string;
    if (oversizeName) {
      const entry = await intakeDealFromEmail(env, {
        company: oversizeName,
        from: sender,
        isDeck: true,
        raw: `The message is ${(message.rawSize / 1024 / 1024).toFixed(1)}MB, so its body and attachments were not opened here — they are being read from the stored copy and the deck's reading is added to this card before you start.`,
        emlKey: storedKey,
        storeNote: notKept(kept),
      });
      oversizeCard = entry.work_card_id ?? "";
      oversizeCompanyId = entry.company_id ?? oversizeCompanyId;
      await linkStoredMessage(env, kept, entry.work_card_id);
    } else {
      oversizeCard = await openRoutingCard(env, {
        headline: "Deck arriving",
        subject,
        from: sender,
        raw: "",
        triggers: oversizeSummary.triggers,
        why: [
          `It is ${(message.rawSize / 1024 / 1024).toFixed(1)}MB and its subject does not name the company, so it is being read from the stored copy to find out whose it is.`,
          "When it has been read this card is closed and the analyst's own card is opened. If it cannot be read, the reason is written here.",
        ].join(" "),
        emlKey: storedKey,
        storeNote: notKept(kept),
      });
      await linkStoredMessage(env, kept, oversizeCard);
    }

    /*
     * QUEUED WHETHER OR NOT A COMPANY WAS MATCHED — and requiring one was throwing decks away.
     *
     * `0135` made `company_id` nullable and said why at length: "an emailed deck for a company
     * nobody has opened yet has no company to belong to… Requiring a company here meant the bytes
     * were discarded for exactly the case the operator described, while the card raised in the same
     * breath told the analyst to read a deck that had been thrown away." The schema was written to
     * fix this and the code kept the old rule — the migration's comment was stricter than the code
     * it shipped with.
     *
     * Scooter's two decks on 23 Aug proved it: both reached R2, neither reached `pending_deck`, and
     * both cards told Porter to go and read something nothing pointed at. Sensori is ON the board.
     *
     * The card id goes with it, so an analyst who opens the company later has the deck already
     * attached to the thing they are working, rather than having to find it.
     */
    if (storedKey) {
      await env.WP_OS_DB.prepare(
        `INSERT INTO pending_deck (id, company_id, work_card_id, filename, object_key, bytes, firm_scope)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
      )
        .bind(
          `pdk_${crypto.randomUUID()}`,
          oversizeCompanyId,
          oversizeCard || null,
          `${subject || "message"}.eml`.slice(0, 200),
          storedKey,
          message.rawSize,
          firmScope,
        )
        .run();
    }
    return;
  }

  /*
   * READ FROM THE BUFFER THE STORE ALREADY MADE. `message.raw` was consumed by `keepTheMessage`
   * above; a second `.text()` on a spent stream returns nothing, so this is the only correct read.
   */
  const raw = kept.text ?? "";

  /*
   * MOST OF THIS MAILBOX IS FORWARDS, so the envelope is the wrong answer to "who sent this".
   *
   * Operator, 22 Aug 2026: "most of the emails to this inbox will be forwards and the important info
   * will be in the original email below since its a fwd or an attachment" and "most will be forwards
   * from founders themselves."
   *
   * Without this, a forwarded deck is recorded as having come FROM A PARTNER — the register would
   * say Scooter introduced Sensori when Scooter forwarded it. Deal-flow provenance is the only
   * evidence a Fund I has about whether its sourcing is repeatable, and a register where every row
   * says "a partner sent it" answers nothing at LP diligence.
   *
   * BOTH ARE KEPT. Who forwarded it is real information — a partner vouching for something is worth
   * knowing — but it is not who it came from, and collapsing the two loses the half that matters.
   */
  const origin = forwardedOrigin(raw);
  const forwardedBy = origin?.from ? sender : null;
  const trueSender = origin?.from ?? sender;
  // The forwarded subject is usually the real one: a partner types "Fwd:" and the founder's own
  // subject carries the company name.
  const trueSubject = origin?.subject ?? subject;

  /*
   * THE THREADING HEADERS. Read once, here, and handed to everything that needs to know whether
   * this message is a reply: the trigger scan (so a quoted tag cannot fire), and the steer matcher
   * (so a reply reaches the work it is about).
   */
  /*
   * A DRIVE SHARE IS NEVER "UNCLEAR" (9 Oct 2026, 0256). Google's signed notice names the partner who
   * shared it; the file goes on his open job it is about, or a new card for him with one plain question.
   * Only a share no partner can be identified behind falls through to the ladder's can't-place question.
   */
  const share = driveShareNotice({ from: message.headers.get("from"), replyTo: message.headers.get("reply-to"), authenticationResults: message.headers.get("authentication-results"), subject, body: mail?.text ?? "" });
  if (share) {
    const receivedAt = kept.rowId ? ((await env.WP_OS_DB.prepare("SELECT received_at FROM inbound_message WHERE id = ?1").bind(kept.rowId).first<{ received_at: string }>())?.received_at ?? new Date().toISOString()) : new Date().toISOString();
    const out = await handleDriveShare(env, { notice: share, receivedAt, messageId: inboundMessageKey(message.headers) ?? `no-message-id:${kept.rowId ?? crypto.randomUUID()}`, emlKey: kept.key });
    if (out.handled) {
      await linkStoredMessage(env, kept, out.cardId);
      await appendEvent(env, {
        eventType: "inbound_email.received",
        actorType: "system",
        actorId: "inbound_email",
        objectType: "inbound_email",
        objectId: `${message.from}:${subject}`.slice(0, 200),
        firmScope,
        payload: { from: sender, to: message.to, subject, triggers: [], routed: [], mailbox: INTAKE_MAILBOX, drive_share: { file_id: share.fileId, sharer: share.sharer, attached_to: out.attachedTo ?? null, new_card: out.attachedTo ? null : out.cardId, asked: out.asked ?? false } },
      });
      return;
    }
  }
  const summary = classifyInbound({ to: message.to, from: trueSender, subject: trueSubject, body: raw, inReplyTo, references });

  /*
   * ONE REPLY CHECK, FOR EVERY SIZE. A reply that decided a packet, steered a card, or tried to and
   * was refused is finished here; an ordinary email falls through to the ladder below.
   */
  kept.chiefRead = chiefReadOf(subject, mail);
  if (await threadCard()) return;
  if (!copiedOnly && await handleIfReply(env, { message, subject, sender, raw, kept, inReplyTo, references, firmScope, quotedOnly: summary.quotedOnly ?? [], routeAs: options.routeAs ?? null, fromFirmMailbox: options.fromFirmMailbox, onHandled: options.onHandled })) return;

  /*
   * A COMPANY GOES TO THE FUNNEL. A message nobody could place goes to Capture.
   *
   * Operator correction: "capture page is for things we manually want to capture. the top of the
   * funnel is the deal flow tab." Filing every triggered email as a capture turned a partner's own
   * deliberate list into an inbox they then had to sort the firm's mail out of.
   */
  /*
   * THE LADDER. Wyatt owns the top of the funnel, so a readable company is his. Porter takes what
   * is ambiguous, and blocks it to a partner if he cannot resolve it either. Nothing ends in
   * "held quietly" — see dealIntake.ts.
   */
  let dealResult: { outcome: string; detail: string } | null = null;
  let routingCardId: string | null = null;
  let updateCardId: string | null = null;
  const wantsDeal = summary.triggers.includes("#wpdealflow") || summary.triggers.includes("#wpdeck");

  /*
   * ── AN AUTHENTICATED PARTNER'S EMAIL IS AN ASSIGNMENT ─────────────────────────────────────────
   *
   * Operator, 9 Sep 2026: "porter receives and hands to wren or walker and we just email
   * os@joinwestpeek.com", and on who may: "only scooter@ and sequoia@ can email them".
   *
   * THE OUTER `From:`, NOT `trueSender`, AND THIS DISTINCTION IS THE WHOLE SECURITY BOUNDARY.
   * `trueSender` is the FORWARDED origin — deliberately, because a partner forwarding a founder's
   * deck should file that founder, not herself. Authority is the opposite question: the only sender
   * the receiving resolver authenticated is the one on the envelope it actually accepted. Reading
   * authority off the forwarded origin would mean anyone whose email a partner forwards inherits her
   * ability to direct the firm's employees.
   *
   * ONLY THE UNTAGGED PATH. A `#wpdealflow` message from a partner is still deal flow: the tags are
   * a routing vocabulary that works and this is not a reason to change it. What changes is the case
   * `NO_TRIGGER_ROUTE` describes — mail nothing could route, which used to wait for a person to
   * triage. When Porter can PROVE it came from a partner, waiting for triage is the wrong answer:
   * she was asking for something.
   *
   * FAILING THE CHECK COSTS NOTHING AND DROPS NOTHING. `mailAuthority` returns a reason and the code
   * falls through to the capture card that has always handled untrusted mail — which is why the bar
   * can be this high. A forged message claiming to be a partner becomes an ordinary routing card
   * with the failure written on it, exactly like any other unroutable email.
   */
  let assignmentCardId: string | null = null;

  /*
   * "I'M READY TO WORK ON THE DECK" STARTS THE DECK ROUND, GUARANTEED (owner, 11 Nov 2026).
   *
   * Her workflow's first step: either partner emails the OS, or their chief of staff, and Preston
   * emails both partners the preview link. Left to the assignment below, that is Porter → the chief
   * of staff → maybe Preston: a model's judgement three times over. So the words are read here by
   * `fundDeckStart` (pure; no model), only for an authenticated partner's own untagged, unforwarded
   * message with nothing attached. Anything it is not sure of falls through to the assignment
   * exactly as before. Preston's answer goes now, as a reply to this email (the round's email when
   * the round is new, the link again when one is open); any edit is the sweep's work.
   */
  if (summary.unrouted && authority.isAssignment && !origin?.from) {
    const start = fundDeckStart({ subject, body: mail?.text ?? "", hasAttachment: (mail?.files ?? []).some((f) => f.sentAsFile || f.mediaType === "application/pdf") });
    if (start) {
      const { startDeckFromEmail } = await import("../services/deckPreview");
      // Preston answers THIS email, so his reply sits under it in both partners' inboxes (24 Nov 2026).
      const out = await startDeckFromEmail(env, {
        partnerAddress: authority.partnerAddress!, words: start.words,
        message: { messageId: message.headers.get("message-id"), references: message.headers.get("references"), subject },
      });
      await appendEvent(env, {
        eventType: "inbound_email.received", actorType: "system", actorId: "inbound_email", objectType: "inbound_email",
        objectId: `${message.from}:${subject}`.slice(0, 200), firmScope,
        payload: { from: sender, to: message.to, subject, triggers: [], routed: [], mailbox: INTAKE_MAILBOX, deck_start: out.outcome, deck_preview: out.previewId, detail: out.detail, stored: kept.key },
      });
      options.onHandled?.({ by: "deck_start", ref: out.previewId, detail: out.detail });
      return;
    }
  }

  if (authority.isAssignment && (summary.unrouted || asked.length > 0)) {
    assignmentCardId = await openAssignmentCard(env, {
      subject: summary.subject,
      partnerAddress: authority.partnerAddress!,
      chiefOfStaff: chiefOfStaff!,
      raw,
      mail,
      limits: EMAILED_TASK_LIMITS,
      emlKey: kept.key,
      readWords: kept.chiefRead.read,
      storeNote: notKept(kept),
      receivedTldr: options.receivedTldr ?? null,
      replyOnThread: options.replyOnThread ?? null,
    });
    await linkStoredMessage(env, kept, assignmentCardId);
    await ownAsk(assignmentCardId);

    /*
     * RECEIPT CONFIRMED IN THE OS, NOT BY EMAIL — a decision, not an omission.
     *
     * The brief asked for a reply saying where to watch it. An automatic reply would be an
     * `email.send` external effect, and that path requires an approval receipt a human decided
     * (`executeExternalEffect`). Building an auto-reply means building a bypass around the one gate
     * that stands between this system and anything reaching a person, on the very path that has just
     * started accepting instructions from outside. That trade is not worth a confirmation message.
     *
     * A NOTICE ANSWERS THE SAME QUESTION BETTER. It is addressed to the partner who actually sent
     * it, links the card, respects their quiet hours, and cannot be forwarded into a second copy of
     * something the OS is authoritative about — the rule already written at the top of `deck.ts`. So
     * "we got it, here is where to watch it" arrives where the work itself lives.
     */
    const partnerUser = await env.WP_OS_DB.prepare("SELECT id FROM firm_user WHERE lower(email) = ?1")
      .bind(authority.partnerAddress!)
      .first<{ id: string }>();
    if (partnerUser) {
      // Who read it and who has it, from what happened: never a hand-over that did not.
      const chief = chiefOfStaff!;
      const read = (await kept.chiefRead.answer()?.catch(() => null)) ?? null;
      const given = await env.WP_OS_DB.prepare("SELECT k.id, e.name FROM work_card k JOIN ai_employee e ON e.id = k.owner_id WHERE k.assigned_from_card_id = ?1 ORDER BY k.created_at DESC LIMIT 1")
        .bind(assignmentCardId)
        .first<{ id: string; name: string }>();
      const took =
        read?.source !== "MODEL" ? `Your email is in; ${chief} has not read it yet`
        : read.chief ? `${chief} read your email and ${given ? `gave it to ${given.name}` : "has it"}`
        : `Your email was read for ${chief}, ${given ? `and ${given.name} has it` : `who has it`}`;
      await notifyQuietly(env, {
        kind: "MEETING",
        severity: "INFO",
        title: took,
        body:
          `"${summary.subject || "(no subject)"}" arrived at ${INTAKE_MAILBOX}, authenticated as you. ` +
          `${read?.source !== "MODEL" ? `${chief} reads it as soon as a model is free; it is tried again every few minutes. ` : ""}Open it on Work to see what happens. ` +
          `It cannot approve anything or send anything outside the firm — those still come back to you.`,
        objectType: "work_card",
        objectId: given?.id ?? assignmentCardId,
        firmUserId: partnerUser.id,
        dedupeKey: `mail_assignment:${assignmentCardId}`,
        firmScope,
      });
    }
  }

  /*
   * A COMPANY WE ALREADY OWN GOES TO WINTER, and it goes as a job rather than as a figure.
   *
   * Handled before the deal ladder because it is a different question. The three older triggers all
   * ask "is this a new thing for the funnel"; this one is a holding reporting on itself, and running
   * it through deal intake would open an opportunity in a company the fund already bought.
   *
   * `dealFromMessage` is reused only to READ THE NAME out of the message — the same subject line and
   * `Company:` field convention, so a founder does not have to learn two ways to say who they are.
   */
  if (summary.triggers.includes("#wpupdate")) {
    const named = await dealFromMessage(summary.subject, raw, summary.from, false, mail);
    updateCardId = await openPortfolioUpdateCard(env, {
      subject: summary.subject,
      from: summary.from,
      raw,
      mail,
      company: named?.company ?? null,
      emlKey: kept.key,
      storeNote: notKept(kept),
    });
    await linkStoredMessage(env, kept, updateCardId);
  }

  let dealCompany: string | null = null;
  if (wantsDeal) {
    let deal = await dealFromMessage(summary.subject, raw, summary.from, summary.triggers.includes("#wpdeck"), mail);
    // An untagged subject names a company only when the register already knows it. "check this
    // out" with the tag in the body is a conversation, and a company by that name at the top of the
    // funnel is what the owner's placement matrix caught (16 Sep 2026). A real forward — "Fwd:
    // Northwind Robotics" — matches and goes through; the rest is Porter's ambiguity.
    if (deal?.subjectUntagged) {
      const known =
        (await matchFunnelCompany(env, deal.company)) ?? (deal.corroborated ? await matchFunnelCompany(env, deal.corroborated.name) : null);
      if (known) deal.company = known.canonical_name;
      // 7 Oct 2026: a forward whose own original confirms the company is a new deal, not an unclear
      // email. Refusing it sent Oyster Genomics to Porter, then Wyatt, then her inbox as a question.
      else if (deal.corroborated) {
        deal.company = deal.corroborated.name;
        deal.notes = [...(deal.notes ?? []), `Company read from the forwarded subject, confirmed by ${deal.corroborated.by}.`];
      } else deal = null;
    }
    if (deal) {
      /*
       * THE DECK ITSELF, HANDED OVER RATHER THAN MENTIONED.
       *
       * `#wpdeck` has always meant "the information is in the attachment", and the prompt written
       * for Wyatt says so in as many words — while nothing extracted an attachment, so he was told
       * to read something he was never given. `deckReader.ts` could read a PDF the whole time; the
       * two were simply never connected.
       *
       * Stored on the card as base64 rather than read here, because reading is a model call and
       * this handler has 10ms of CPU. The employee reads it on their own step, with their own
       * budget — the same store-now-read-later shape the oversize path uses.
       */
      const { attachments, unread } = pdfAttachments(await mailOf(raw, mail));

      /*
       * `#wpdeck` AND `#wpdealflow` DO THE SAME THING, and the difference is now decided by looking.
       *
       * Operator, 22 Aug 2026: "what is the difference in wpdeck and wpdealflow? i think they should
       * do the same but idk." She is right. The tags were defined as "the substance is in the
       * message" versus "the substance is in the attachment" — a distinction that existed only
       * because nothing could extract an attachment, so the sender had to say where to look.
       *
       * Now the system can look. Asking a busy partner to pick the correct word is the same mistake
       * as asking founders to zip a deck: a rule that depends on a human remembering, which fails
       * the first time one does not. She has already said she sends all three tags at once because
       * the firm is moving fast, which is the evidence.
       *
       * Both tags keep working — people have been told them and muscle memory is real — but they are
       * synonyms. A PDF present means read the deck, whichever word was typed.
       */
      /*
       * DECIDED BY LOOKING, NOT BY THE TAG — in both directions.
       *
       * Operator's own framing: "wpdeck is when we have a deck and wpdealflow doesnt have to incl a
       * deck necessarily just need to get the deal in the pipeline." Correct, and the useful
       * property is that the tag CANNOT be wrong: tag `#wpdealflow` and attach a deck and it is
       * still read; tag `#wpdeck` and forget the attachment and the company still enters the funnel.
       *
       * Set from the attachments alone rather than OR'd with the tag, because `isDeck` drives a
       * prompt that tells the analyst "the substance is in the attachment, not the message body".
       * Saying that about a message with no attachment sends him looking for something that does not
       * exist — and an attachment that arrived but could not be parsed is covered by `unread` below,
       * which says so explicitly rather than implying a deck is there to read.
       */
      deal.isDeck = attachments.length > 0;
      if (attachments.length > 0 || unread.length > 0) {
        deal.notes = [
          ...(deal.notes ?? []),
          ...attachments.map((a) => `Deck attached: ${a.filename} (${(a.bytes / 1024).toFixed(0)}KB). Read it before judging whether this is thin.`),
          // Said out loud. An attachment silently dropped is how the Sensori deck went missing.
          ...unread.map((u) => `Could NOT read an attachment: ${u}. Open the message itself for it.`),
        ];
        deal.attachments = attachments;
      }
      // Held for the network relay below: one email can carry both a company and its founder, and
      // the link between them is only free to record here.
      dealCompany = deal.company;
      // Handed the key the door already kept the message under, so the analyst's card points at the
      // founder's own email rather than at nothing.
      deal.emlKey = kept.key;
      deal.storeNote = notKept(kept);
      const entry = await intakeDealFromEmail(env, deal);
      await linkStoredMessage(env, kept, entry.work_card_id);
      dealResult = entry;
    } else {
      // A deal tag with no readable company is exactly the ambiguity Porter exists for. Guessing a
      // name out of prose would put a confidently wrong company at the top of the funnel.
      routingCardId = await openRoutingCard(env, {
        subject: summary.subject,
        from: summary.from,
        raw,
        mail,
        triggers: summary.triggers,
        why: "Tagged for deal flow, but no company name could be read out of it.",
        emlKey: kept.key,
        storeNote: notKept(kept),
      });
      await linkStoredMessage(env, kept, routingCardId);
      // Named from the shared routing table, not retyped: the seat is declared once and the mail
      // handler, Porter's method and the page a partner reads all say the same word.
      dealResult = { outcome: "AMBIGUOUS", detail: `No company name could be read, so ${ROUTING_EMPLOYEE} has it.` };
    }
  } else if (summary.unrouted && !assignmentCardId) {
    /*
     * THE UNCHANGED PATH, plus the one sentence that makes a refused assignment diagnosable.
     *
     * A message claiming to be a partner that did NOT authenticate lands here, exactly like any
     * other unroutable mail, and the card says why it was not treated as an instruction. That
     * sentence is what stops the only two failure modes that would matter: a partner whose mail
     * silently stops assigning work and nobody can say why, and a spoof attempt that leaves no
     * trace. Both now read the same way — the message is on the record with the verdict beside it.
     *
     * `claimsToBePartner` is the FROM HEADER, which is exactly the untrusted string this whole check
     * exists not to believe. It is used here only to decide whether to explain, never to grant
     * anything.
     */
    const claimsToBePartner = ASSIGNING_PARTNERS.includes(addressIn(message.headers.get("from")) ?? "");
    // THE FIRM'S OWN APP'S MACHINE MAIL (14 Dec 2026, a Top Barz voting code): the model read decides; see shared/intake/firmSelfTest.ts.
    const machineRead = isFirmOwnSender({ from: sender, verdict: authority.verdict, isPartner: authority.partnerAddress !== null })
      ? (await readInbound(env, { context: "an email one of the firm's own apps sent to the firm's inbox (nothing of ours was asked)", from: summary.from, subject: summary.subject, words: await readableMessage(raw, 4000, mail), firmScope, employeeId: null }, options.readers)).read
      : null;
    if (firmMachineMailNeedsNoCard(machineRead)) {
      await appendEvent(env, {
        eventType: "inbound_email.firm_machine_mail",
        actorType: "system",
        actorId: "inbound_email",
        objectType: "inbound_email",
        objectId: `${message.from}:${subject}`.slice(0, 200),
        firmScope,
        payload: { from: sender, to: message.to, subject, summary: machineRead?.summary ?? null, reader: machineRead?.reader ?? null, stored: kept.key },
      });
      options.onHandled?.({ by: "firm_machine_mail", ref: null, detail: `the firm's own app's notice, nothing asked: ${machineRead?.summary ?? subject}` });
    } else routingCardId = await openRoutingCard(env, {
      subject: summary.subject,
      from: summary.from,
      raw,
      mail,
      triggers: [],
      why: claimsToBePartner
        ? `No recognised tag. It says it is from a Managing Partner, and it was NOT treated as an assignment because ${authority.reason}. ` +
          `A From line is not proof of anything, so this is a message to read rather than an instruction to follow.`
        : "No recognised tag, so nothing could route it automatically.",
      emlKey: kept.key,
      storeNote: notKept(kept),
    });
    await linkStoredMessage(env, kept, routingCardId);
  }

  // People are Network OS's record. A #wpnetwork mail is relayed there as a proposal; the capture
  // above stays here as this side's evidence of having sent it.
  let relayed: { ok: boolean; detail: string } | null = null;
  if (summary.triggers.includes("#wpnetwork")) {
    const person = personFromMessage(summary.from, raw, summary.subject);

    /*
     * ONE EMAIL, TWO RECORDS, AND THE LINK BETWEEN THEM KEPT.
     *
     * Operator, 22 Aug 2026, on a message carrying all three triggers: the company goes to the
     * funnel and the person goes to Network OS. Both already happened — but as two unrelated
     * records, so the fact that THIS founder belongs to THAT company was thrown away at the one
     * moment the firm could see it for free.
     *
     * The email is the proof. Reconstructing it later means somebody remembering, and "who founded
     * Sensori" is exactly the question nobody can answer six months on. `ProposedPerson.company`
     * already existed and was only ever filled from a literal `company:` line in the body, which
     * almost no real message carries.
     *
     * The DEAL's company wins over anything parsed out of the prose: it is the name that was matched
     * against the register, so it is the one that will still match tomorrow.
     */
    const withCompany =
      person && dealCompany
        ? { ...person, company: person.company ?? dealCompany }
        : person;

    relayed = withCompany
      ? await proposePerson(env, withCompany)
      : { ok: false, detail: "no name could be read out of the message, so nothing was proposed" };

    /*
     * THE LAST SILENT PATH, CLOSED. Operator: "no inbound emails to os@joinwestpeek.com should
     * silently fail."
     *
     * A `#wpnetwork` message whose person could not be read, or whose relay to Network OS was
     * refused, recorded the failure on the spine and told nobody. Somebody deliberately tagged a
     * person for the firm's network and the firm quietly did not add them — which looks exactly like
     * it worked. Every other branch here already opens a card; this one did not.
     */
    if (!relayed.ok) {
      routingCardId = await openRoutingCard(env, {
        subject: summary.subject,
        from: summary.from,
        raw,
        mail,
        triggers: summary.triggers,
        why: `Tagged for the network, but the person was not added: ${relayed.detail}.`,
        emlKey: kept.key,
        storeNote: notKept(kept),
      });
      await linkStoredMessage(env, kept, routingCardId);
    }
  }

  await appendEvent(env, {
    eventType: summary.unrouted ? "inbound_email.unrouted" : "inbound_email.received",
    actorType: "system",
    actorId: "inbound_email",
    objectType: "inbound_email",
    objectId: `${message.from}:${subject}`.slice(0, 200),
    firmScope,
    payload: {
      from: summary.from,
      // Who FORWARDED it, when somebody did. Kept beside the true sender rather than instead of it:
      // a partner vouching for something is worth knowing, and it is not who it came from.
      ...(forwardedBy ? { forwarded_by: forwardedBy } : {}),
      to: summary.to,
      subject: summary.subject,
      triggers: summary.triggers,
      routed: summary.routed,
      // Named so a partner reading the event knows who to expect it from, without opening the code.
      owner: summary.unrouted ? NO_TRIGGER_ROUTE.owner : undefined,
      mailbox: INTAKE_MAILBOX,
      known_triggers: EMAIL_TRIGGERS.map((t) => t.tag),
      // Tags that were in the quoted original of a reply and therefore did NOT fire. Recorded so
      // the behaviour is diagnosable rather than mysterious.
      ...(summary.quotedOnly?.length ? { quoted_only_triggers: summary.quotedOnly } : {}),
      ...(routingCardId ? { routing_card_id: routingCardId } : {}),
      /*
       * THE VERDICT IS ON THE SPINE FOR EVERY MESSAGE, not only the ones that passed.
       *
       * Rule 0 applied to a security check: a scan that records nothing when it refuses is
       * indistinguishable from one that never ran. "Has anyone tried to assign work by forging a
       * partner's address" is a query over these fields, and it is only answerable because a
       * FAILED check writes as much as a passing one.
       */
      // WHAT WAS KEPT, on every message rather than only the ones a door remembered. A key here and
      // no `inbound_message` row, or a row and no key, is a fault a query can find.
      stored: kept.key,
      stored_row: kept.rowId,
      ...(kept.refusedAsSpoof ? { not_stored_because: "the From claims a partner and the message did not authenticate" } : {}),
      ...(kept.failure ? { store_failed: kept.failure } : {}),
      mail_authority: {
        assigned: Boolean(assignmentCardId),
        spf: authority.verdict.spf,
        dkim: authority.verdict.dkim,
        dmarc: authority.verdict.dmarc,
        signing_domain: authority.verdict.signing_domain,
        partner: authority.partnerAddress,
        chief_of_staff: chiefOfStaff,
        refused_because: authority.reason || undefined,
      },
      ...(assignmentCardId ? { assignment_card_id: assignmentCardId } : {}),
      ...(updateCardId ? { portfolio_update_card_id: updateCardId } : {}),
      ...(dealResult ? { dealflow: dealResult.outcome, dealflow_detail: dealResult.detail } : {}),
      ...(relayed ? { network_os_relay: relayed.ok ? "PROPOSED" : `REFUSED: ${relayed.detail}` } : {}),
    },
  });
}

/**
 * Read a person out of a message well enough to propose them.
 *
 * Network OS parses `key: value` lines itself, so this only has to find a NAME — without one there
 * is nothing to propose and saying so is better than sending a blank record for somebody to puzzle
 * over. The sender's own address is the fallback for email, because a `#wpnetwork` mail is usually
 * an introduction and the person introducing is not always the person being introduced.
 */
/** Pull the bare address out of a `From` header, which may be `Name <a@b.c>` or just `a@b.c`. */
export function extractAddress(header: string | null): string | null {
  if (!header) return null;
  const angled = /<([^>]+)>/.exec(header);
  const candidate = (angled ? angled[1]! : header).trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(candidate) ? candidate : null;
}

export function personFromMessage(from: string, body: string, subject = ""): { name: string; email?: string | null; company?: string | null } | null {
  const field = (key: string): string | null => {
    const m = new RegExp(`^\\s*${key}\\s*:\\s*(.+?)\\s*$`, "im").exec(body);
    return m ? m[1]! : null;
  };
  // "#wpnetwork Test Person" as the whole subject is the natural way to write it from a phone; the
  // stripped subject is the name when it reads like one (two or more words, no punctuation of a
  // sentence) and the tag was up there with it.
  const fromSubject = /#wpnetwork/i.test(subject) ? strippedSubject(subject) : "";
  const subjectName = /^[A-Za-z][A-Za-z'’.-]*(?:\s+[A-Za-z][A-Za-z'’.-]*){1,3}$/.test(fromSubject) ? fromSubject : null;
  const name = field("name") ?? field("full name") ?? subjectName;
  if (!name) return null;
  return { name, email: field("email") ?? from, company: field("company") };
}

/**
 * The original sender and subject inside a forwarded message.
 *
 * WHY THIS MATTERS MORE THAN IT LOOKS. Operator, 22 Aug 2026: "most of the emails to this inbox will
 * be forwards and the important info will be in the original email below since its a fwd or an
 * attachment." Without this, every forwarded deck is recorded as having come FROM A PARTNER — so the
 * firm's deal-flow provenance says Scooter introduced Sensori, when Scooter forwarded it.
 *
 * That is not a cosmetic error. Porter's own method is that provenance is recorded at arrival or
 * never, and the reason is that deal-flow provenance is the only evidence a Fund I has about whether
 * its sourcing is repeatable. A register where every row says "a partner sent it" answers nothing at
 * LP diligence.
 *
 * BOTH ARE KEPT. Who forwarded it is real information — a partner vouching for something is worth
 * knowing — but it is not who it came from, and collapsing the two loses the half that matters.
 *
 * Handles the three shapes that actually arrive: Gmail's "---------- Forwarded message ----------",
 * Apple Mail's "Begin forwarded message:", and Outlook's bare "From: … Sent: … Subject:" block.
 * Returns null when it cannot find one, and the caller falls back to the envelope — a guess about
 * who sent a deck is worse than admitting the header is all we have.
 */
export function forwardedOrigin(raw: string): { from: string | null; subject: string | null } | null {
  /*
   * SEARCHED IN THE BODY ONLY, and without that every ordinary message read as a forward.
   *
   * A forwarded block is quoted text; it lives after the blank line that ends the message's own
   * headers, and there is nowhere else it can be. Scanning the whole `raw` meant the markerless
   * Outlook fallback below matched the message's OWN top-level headers, because
   * `From:` immediately followed by `Date:` is the ordinary header order Gmail and most MTAs emit:
   *
   *   From: Ada <ada@sensori.example>
   *   Date: Fri, 22 Aug 2026 03:29:00 -0400
   *
   * So `origin.from` came back as the real sender, the caller set `forwardedBy = sender`, and the
   * register recorded a message as forwarded by the person who wrote it. Nothing was misattributed
   * — `from` was right either way — but the FORWARDING TRAIL was invented, and that trail is the
   * provenance evidence this function exists to preserve.
   */
  const bodyAt = raw.search(/\r?\n\r?\n/);
  if (bodyAt === -1) return null;
  const body = raw.slice(bodyAt);

  const marker = /(-{2,}\s*forwarded message\s*-{2,}|begin forwarded message:)/i.exec(body);
  // Outlook forwards carry no marker at all: the block begins at a bare "From:" line that is
  // followed by "Sent:" or "Date:". Looked for only when no marker was found, so a Gmail forward is
  // never parsed from the wrong place.
  const start = marker ? marker.index + marker[0].length : /^\s*from:\s*.+\r?\n\s*(sent|date):/im.exec(body)?.index;
  if (start === undefined) return null;

  // One screenful is enough for a header block, and bounding it keeps this cheap on a long thread.
  const block = body.slice(start, start + 1200);
  const fromLine = /^\s*from:\s*(.+)$/im.exec(block)?.[1]?.trim() ?? null;
  const subjectLine = /^\s*subject:\s*(.+)$/im.exec(block)?.[1]?.trim() ?? null;

  const email = fromLine ? (/<([^>]+)>/.exec(fromLine)?.[1] ?? fromLine) : null;
  return {
    from: email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null,
    subject: subjectLine,
  };
}


/**
 * A DRY READ OF A STORED MESSAGE (15 Nov 2026): the door's own readers — his words above the quote, every attachment
 * (a ZIP's files each listed), every voice note transcribed, every Drive link read as him — and the card a reply would
 * steer and the "Got it" it would send, built by the SAME `understand()` the live Got it uses, her seat included.
 * Returned, NOT applied: no steer, no file, no email, no dedupe row, no business row. The seat can only be reached
 * through its queue row, so the model read's own bookkeeping (the ai_run, its seat run, attribution, routing and
 * scoreboard rows) is written by that read and removed the moment it returns (`forgetDryRun`), so no sweep, alarm,
 * scoreboard or usage report ever counts it. The event spine is append-only by design and keeps its record.
 */
export async function dryReadMessage(env: Env, raw: string, deps: { read?: import("../services/partnerUnderstood").SeatRead } = {}) {
  const headers = headersOfRaw(raw);
  const subject = decodeHeader(headers.get("subject") ?? "");
  const authority = mailAuthority({ fromHeader: headers.get("from"), authenticationResults: headers.get("authentication-results") });
  const { replyThreadFromHeaders } = await import("../services/emailThread");
  const thread = await replyThreadFromHeaders(env, { fromHeader: headers.get("from"), subject, inReplyTo: headers.get("in-reply-to"), references: headers.get("references") });
  const { partnersOwnWords } = await import("../../shared/intake/replyBody");
  // One parse for the whole dry read, as at the door.
  const mail = await readMail(raw);
  const split = writtenAndQuoted(`\r\n\r\n${mail.text}`, { inReplyTo: headers.get("in-reply-to"), references: headers.get("references"), subject });
  const typed = (split.applied ? partnersOwnWords(split.written) : split.written).trim();
  const files = requestAttachments(mail);
  const { fileZipContents } = await import("../services/requestMaterials");
  const { isZip } = await import("./zipEntries");
  const filed: string[] = [];
  const unopened: Array<{ filename: string; reason: string }> = files.unread.map((u) => ({ filename: u.replace(/\s*\(.*$/, ""), reason: u }));
  for (const a of files.attachments) {
    filed.push(a.filename);
    if (isZip(a.filename, a.mediaType)) {
      const inner = await fileZipContents(env, { cardId: null, zipName: a.filename, dataBase64: a.dataBase64, firmScope: "west-peek", source: "REPLY", dryRun: true });
      filed.push(...inner.stored);
      unopened.push(...inner.unread.map((u) => ({ filename: u.replace(/:.*$/, ""), reason: u })));
    }
  }
  const { hearVoiceNotes, withVoiceNotes } = await import("../services/voiceNotes");
  const voice = await hearVoiceNotes(env, mail);
  const { readLinkedDriveFiles } = await import("../services/driveShares");
  const drive = await readLinkedDriveFiles(env, { cardId: null, partnerEmail: authority.partnerAddress, text: split.written, dryRun: true });
  filed.push(...drive.filed);
  unopened.push(...voice.failed, ...drive.failed);
  const words = withVoiceNotes(withVoiceNotes(typed, voice.heard), drive.heard);
  const { understand, gotItEmail, gotItNext, PARTNER_READERS, knownFor } = await import("../services/partnerUnderstood");
  const cardRow = thread?.object_type === "work_card" ? await env.WP_OS_DB.prepare("SELECT owner_id, held_reason FROM work_card WHERE id = ?1").bind(thread.object_id).first<{ owner_id: string | null; held_reason: string | null }>() : null;
  const ownerId = cardRow?.owner_id ?? null;
  const known = await knownFor(env, thread?.object_type === "work_card" ? thread.object_id : null, "west-peek", authority.partnerAddress, words);
  const understood = await understand(env, { subject, written: words, read: deps.read ?? PARTNER_READERS, employeeId: ownerId, firmScope: "west-peek", files: filed, known: known.text, standingHolds: known.standingHolds, from: authority.partnerAddress, dryRun: true });
  for (const runId of understood.runIds) await forgetDryRun(env, runId);
  const employee = ownerId ? ((await env.WP_OS_DB.prepare("SELECT name FROM ai_employee WHERE id = ?1").bind(ownerId).first<{ name: string }>())?.name ?? "West Peek") : "West Peek";
  return {
    authenticated_partner: authority.partnerAddress,
    would_steer: thread ? { object_type: thread.object_type, object_id: thread.object_id, card_kind: thread.card_kind } : null,
    typed_chars: typed.length,
    asks_read_by: understood.via,
    // The brief the first read would write onto the card (asks, holds, files and what each is for) and who read it.
    first_read: { reader: understood.brief.reader ?? "OS (no reader was free)", readers_tried: understood.readersTried, would_wait_for_a_reader: understood.readerFailed, brief: understood.brief },
    filed,
    voice_notes: voice.heard,
    drive_files: { filed: drive.filed, heard: drive.heard },
    unopened,
    // No Got it before a model has read it (10 Dec 2026): the sweep holds the email until one has.
    got_it: understood.none || !understood.brief.reader ? null : gotItEmail({ employee, subject, asks: understood.asks, next: gotItNext(cardRow?.held_reason, understood.next), unopened, noted: understood.noted, filed, holds: understood.brief.holds }),
  };
}

/** The bookkeeping a dry run's model read wrote, removed: nothing downstream may count a practice read as work. */
export async function forgetDryRun(env: Env, runId: string): Promise<void> {
  // One batch, all or nothing: a failure part-way never leaves child rows pointing at a removed run.
  await env.WP_OS_DB.batch(
    [
      "DELETE FROM model_job_outcome WHERE ai_run_id = ?1",
      "DELETE FROM ai_run_attribution WHERE ai_run_id = ?1",
      "DELETE FROM ai_run_routing WHERE ai_run_id = ?1",
      "DELETE FROM subscription_seat_run WHERE ai_run_id = ?1",
      "DELETE FROM ai_run WHERE id = ?1",
    ].map((sql) => env.WP_OS_DB.prepare(sql).bind(runId)),
  );
}
