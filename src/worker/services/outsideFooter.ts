import type { Env } from "../env";
import { isPartnerEmail } from "../../shared/registry/partners";
import { INTAKE_MAILBOX } from "../../shared/intake/emailTriggers";
import { withBrandFooter, withoutBrandFooter } from "../../shared/tlc/brandFooter";
import { stripUnsubscribeLines, unsubscribeLine } from "../../shared/email/unsubscribe";
import { aiLineLast, splitAiLine } from "../../shared/email/aiLine";
import { STOP_LINE } from "./outsideStop";
import { alarmGateUnreadable } from "./gateAlarm";

/**
 * WHAT EVERY OUTSIDE EMAIL FROM AN EMPLOYEE CARRIES (26 Dec 2026), new mail and replies both: one plain line saying an
 * AI wrote it, how to stop more (reply "stop", or one link), and the firm's postal address. It is built when the email
 * is drafted, so what a partner approves is exactly what goes; `footerAtSend` adds the link and address at the send for
 * a draft written before them, and for brand mail, which is signed by Wynn and carries no "reply stop" line.
 * A partner and the firm's intake box are not outside.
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
  let text = stripUnsubscribeLines(withoutBrandFooter(m.words)).trimEnd();
  if (m.said && !text.includes(m.said)) text += `\n\n${m.said}`;
  if (m.unapproved) text += `\n\n${m.unapproved}`;
  if (!outside.length) return aiLineLast(text);
  // One disclosure, and it is the last line: taken out here, put back under the footer.
  const { body, line } = splitAiLine(text);
  text = body;
  try {
    const link = unsubscribeLine(await tokenFor(env, JSON.stringify(outside)));
    if (!text.includes(STOP_LINE)) text += `\n\n${STOP_LINE}`;
    return withBrandFooter(`${text}\n${link}${line ? `\n\n${line}` : ""}`);
  } catch (e) {
    await alarmGateUnreadable(env, "unsubscribe_link", e);
    return null;
  }
}

/**
 * THE FOOTER AT THE SEND (26 Dec 2026). A draft written before the footer shipped, and brand mail signed by Wynn, get
 * the one-click link and the address here; on a draft that already has them the words come out unchanged. Brand mail
 * keeps her ruling (its soft P.S., no "reply unsubscribe" line), so it gets the link only. It throws when the link
 * cannot be made: the email is then not sent. `said` is an employee's AI line, added when the words have none.
 */
export async function footerAtSend(env: Env, m: { words: string; to: readonly string[]; brand: boolean; said?: string }): Promise<string> {
  const outside = outsideRecipients(m.to);
  if (!outside.length) return m.brand ? withBrandFooter(m.words) : aiLineLast(m.words);
  // The disclosure comes out first and goes back last, under the footer; `said` is only for words that carry none.
  const { body, line } = splitAiLine(m.words);
  let text = stripUnsubscribeLines(withoutBrandFooter(body)).trimEnd();
  const said = line ?? m.said ?? null;
  try {
    const link = unsubscribeLine(await tokenFor(env, JSON.stringify(outside)));
    if (!m.brand && !text.includes(STOP_LINE)) text += `\n\n${STOP_LINE}`;
    return withBrandFooter(`${text}${m.brand ? "\n\n" : "\n"}${link}${said ? `\n\n${said}` : ""}`);

  } catch (e) {
    await alarmGateUnreadable(env, "unsubscribe_link", e);
    throw new Error("UNSUBSCRIBE_LINK_UNAVAILABLE: the email was not sent without its opt-out link");
  }
}
