import type { Env } from "../env";
import { isPartnerEmail } from "../../shared/registry/partners";
import { INTAKE_MAILBOX } from "../../shared/intake/emailTriggers";
import { withBrandFooter } from "../../shared/tlc/brandFooter";
import { stripUnsubscribeLines, unsubscribeLine } from "../../shared/email/unsubscribe";
import { STOP_LINE } from "./outsideStop";
import { alarmGateUnreadable } from "./gateAlarm";

/**
 * WHAT EVERY OUTSIDE EMAIL FROM AN EMPLOYEE CARRIES (26 Dec 2026), new mail and replies both: one plain line saying an
 * AI wrote it, how to stop more (reply "stop", or one link), and the firm's postal address. It is built when the email
 * is drafted, so what a partner approves is exactly what goes. A partner and the firm's intake box are not outside.
 */
export function outsideRecipients(to: readonly string[]): string[] {
  const bare = to.map((a) => (/<([^<>]+)>/.exec(a)?.[1] ?? a).trim().toLowerCase());
  return [...new Set(bare)].filter((a) => a && a !== INTAKE_MAILBOX.toLowerCase() && !isPartnerEmail(a)).sort();
}

async function tokenFor(env: Env, addresses: string): Promise<string> {
  await env.WP_OS_DB.prepare("INSERT OR IGNORE INTO outside_email_unsubscribe (token, addresses) VALUES (?1, ?2)")
    .bind(crypto.randomUUID().replaceAll("-", ""), addresses).run();
  const token = await env.WP_OS_DB.prepare("SELECT token FROM outside_email_unsubscribe WHERE addresses = ?1").bind(addresses).first<string>("token");
  if (!token) throw new Error("no unsubscribe token");
  return token;
}

/**
 * The words as they will be sent, or null when an outside recipient's link cannot be made: the email is then refused,
 * never drafted without it. `said` is the employee's own AI line; `unapproved` is the line on mail no partner saw.
 */
export async function outsideBody(env: Env, m: { words: string; to: readonly string[]; said: string | null; unapproved: string | null }): Promise<string | null> {
  const outside = outsideRecipients(m.to);
  let text = stripUnsubscribeLines(m.words).trimEnd();
  if (m.said && !text.includes(m.said)) text += `\n\n${m.said}`;
  if (m.unapproved) text += `\n\n${m.unapproved}`;
  if (!outside.length) return text;
  try {
    const link = unsubscribeLine(await tokenFor(env, JSON.stringify(outside)));
    if (!text.includes(STOP_LINE)) text += `\n\n${STOP_LINE}`;
    return withBrandFooter(`${text}\n${link}`);
  } catch (e) {
    await alarmGateUnreadable(env, "unsubscribe_link", e);
    return null;
  }
}
