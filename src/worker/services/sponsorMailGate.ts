/**
 * MAIL TO A SPONSOR LEAVES BY ONE ROAD (25 Dec 2026).
 *
 * The brand lane's rules (the restart date, the six-brand stamp, the sponsor yes; services/tlcSendGuard.ts) used to be
 * keyed on the label a request carried, so a chief's reply or an inbox answer to the same brand passed them by. This
 * asks the other question, WHO the mail goes to and what conversation it is on, and every road that is not the brand
 * lane asks it at the moment of sending. A sponsor address or thread is refused there, whatever tool made the email.
 * Records that cannot be read refuse too.
 */
import { emailDomain, FREE_MAIL_DOMAINS } from "../../shared/tlc/freeMail";
import { PARTNER_EMAILS } from "../../shared/registry/partners";
import { INTAKE_MAILBOX } from "../../shared/intake/emailTriggers";
import { TLC_BRAND_SALES_JOB } from "../../shared/policy/outsideEmail";
import type { Env } from "../env";

export const SPONSOR_LANE_ONLY = "SPONSOR_LANE_ONLY";
export const WHY_SPONSOR_ONLY = "this address or conversation belongs to a sponsor, so it goes only through sponsor replies, after the restart date, the six-brand test and a sponsor yes";
export const WHY_SPONSOR_UNREADABLE = "the sponsor records cannot be read, so nothing goes to anyone outside West Peek";

export interface OutgoingMail {
  /** Every To, Cc and Bcc, as written: bare addresses, "Name <address>", or comma-separated. */
  recipients: readonly string[];
  threadId?: string | null;
  /** In-Reply-To and References. */
  messageIds?: readonly (string | null | undefined)[];
}

const addressesIn = (value: string): string[] => value.toLowerCase().match(/[^\s<>,;:"'()]+@[^\s<>,;:"'()]+/g) ?? [];

/** SQL: a written-down address is one being sent to, or is at a company domain being sent to. */
const theirs = (column: string): string =>
  `(lower(trim(${column})) IN (SELECT value FROM json_each(?1))
    OR substr(lower(trim(${column})), instr(trim(${column}), '@') + 1) IN (SELECT value FROM json_each(?2)))`;

/** Null when nothing here belongs to a sponsor. Partners and the firm's own mailboxes never do. */
export async function sponsorMailRefusal(env: Env, mail: OutgoingMail): Promise<string | null> {
  const ours = new Set([...PARTNER_EMAILS, INTAKE_MAILBOX, env.WP_OS_INFO_MAILBOX ?? ""].map((a) => a.toLowerCase()).filter(Boolean));
  const ourDomains = new Set([...ours].map(emailDomain).concat((env.WP_OS_PARTNER_EMAIL_DOMAIN ?? "").toLowerCase()));
  const outside = [...new Set(mail.recipients.flatMap(addressesIn))].filter((a) => !ours.has(a));
  if (outside.length === 0) return null;
  const domains = [...new Set(outside.map(emailDomain))].filter((d) => d && !FREE_MAIL_DOMAINS.has(d) && !ourDomains.has(d));
  const ids = (mail.messageIds ?? []).flatMap((m) => (m ? [m.trim().replace(/^<|>$/g, "")] : [])).filter(Boolean);
  try {
    // One EXISTS per place a sponsor is written down. Never a UNION: D1 takes at most five terms in a compound
    // SELECT, and past that every outside email is refused as unreadable.
    const hit = await env.WP_OS_DB.prepare(
      `SELECT 1 AS x
        WHERE EXISTS (SELECT 1 FROM tlc_deal WHERE ${theirs("contact_email")})
           OR EXISTS (SELECT 1 FROM tlc_deal d, json_each(d.people_json) j WHERE ${theirs("j.key")})
           OR EXISTS (SELECT 1 FROM tlc_prospect WHERE ${theirs("contact_email")})
           OR EXISTS (SELECT 1 FROM tlc_way_in WHERE ${theirs("contact_email")} OR ${theirs("found_email")})
           OR EXISTS (SELECT 1 FROM tlc_owner_instruction WHERE ${theirs("contact_email")})
           OR EXISTS (SELECT 1 FROM tlc_brand_reply WHERE ${theirs("send_to")})
           OR EXISTS (SELECT 1 FROM tlc_brand_reply r, json_each(r.send_cc_json) j WHERE ${theirs("j.value")})
           OR EXISTS (SELECT 1 FROM external_effect_request e
                       WHERE e.outside_job = ?3 AND (e.gmail_thread_id = ?4 OR trim(e.rfc_message_id, '<>') IN (SELECT value FROM json_each(?5))))
           OR EXISTS (SELECT 1 FROM tlc_brand_reply WHERE trim(brand_message_id, '<>') IN (SELECT value FROM json_each(?5)))`,
    ).bind(JSON.stringify(outside), JSON.stringify(domains), TLC_BRAND_SALES_JOB, mail.threadId ?? null, JSON.stringify(ids)).first<{ x: number }>();
    return hit ? WHY_SPONSOR_ONLY : null;
  } catch {
    return WHY_SPONSOR_UNREADABLE;
  }
}
