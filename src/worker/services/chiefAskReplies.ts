/**
 * What a partner has written since an ask was opened, so the chief can tell whether it is answered (25 Dec 2026).
 *
 * A reply does not have to be on the ask's thread. An ask seeded onto the list has no thread at all, and a partner who
 * writes "done, signed" often writes it on a new subject, or to the lawyer from their own inbox. So nothing here matches
 * words or thread ids: it gathers the partner's own writing and the chief's model reads it against the ask
 * (chiefAskReminders.ts). A thread match still stops an ask the moment the mail arrives (chiefCc.ts); this is the rest.
 *
 * Three places, each the partner's own: authenticated mail that reached the firm, requests they made, and their Sent
 * folder. Anything that could not be read is named in `unchecked`, so the reminder is never stopped or claimed complete
 * on a source nobody looked at.
 */
import type { Env } from "../env";
import { partnersOwnWords } from "../../shared/intake/replyBody";
import { readMail } from "../effects/mail";
import { partnerSentSince } from "./chiefDailyMail";
import { seatId } from "../../shared/intake/emailTriggers";

const MAIL_MAX = 40;

export async function sinceTheAsk(
  env: Env,
  ask: { chief: string; partner: string; created_at: string; work_card_id: string },
): Promise<{ lines: string; unchecked: string[] }> {
  const email = ask.partner.toLowerCase();
  const unchecked: string[] = [];

  // Only mail whose sender was authenticated as this partner: a forged From can never stop a reminder.
  const mail = await env.WP_OS_DB.prepare(
    `SELECT m.subject, m.received_at, m.r2_key,
            (SELECT s.body FROM work_steer s WHERE s.message_id = m.message_id ORDER BY s.created_at DESC LIMIT 1) AS heard
       FROM inbound_message m
      WHERE lower(json_extract(m.mail_authority_json, '$.partner')) = ?1 AND m.received_at > ?2
      ORDER BY m.received_at DESC LIMIT ?3`,
  )
    .bind(email, ask.created_at, MAIL_MAX + 1)
    .all<{ subject: string | null; received_at: string; r2_key: string | null; heard: string | null }>();
  const found = mail.results ?? [];
  if (found.length > MAIL_MAX) unchecked.push("only their newest mail to the firm was read");
  const mailLines: string[] = [];
  let unread = 0;
  for (const m of found.slice(0, MAIL_MAX)) {
    // What the mail door heard (typed words, voice notes, recordings) where it kept it; else their words off the mail.
    let words = m.heard?.trim() ?? "";
    if (!words) {
      try {
        const raw = m.r2_key ? await (await env.WP_OS_DOCUMENTS?.get(m.r2_key))?.text() : undefined;
        if (raw) words = partnersOwnWords((await readMail(raw)).text).trim();
        else unread += 1;
      } catch {
        unread += 1;
      }
    }
    mailLines.push(`- ${m.received_at.slice(0, 10)} they emailed: ${m.subject ?? "(no subject)"}. ${words.slice(0, 600)}`);
  }
  if (unread) unchecked.push(`${unread} of their emails to the firm could not be opened`);

  const cards = await env.WP_OS_DB.prepare(
    "SELECT title, description, created_at FROM work_card WHERE lower(requested_by_email) = ?1 AND created_at > ?2 AND id <> ?3 ORDER BY created_at DESC LIMIT 15",
  )
    .bind(email, ask.created_at, ask.work_card_id)
    .all<{ title: string; description: string | null; created_at: string }>();

  const sent = await partnerSentSince(env, seatId(ask.chief), ask.partner, ask.created_at);
  if (!sent.ok) unchecked.push(`their Sent mail was not read: ${sent.why}`);
  else if (sent.more) unchecked.push("only their newest Sent mail was read");

  const lines = [
    ...mailLines,
    ...(cards.results ?? []).map((c) => `- ${c.created_at.slice(0, 10)} they asked: ${c.title}. ${(c.description ?? "").slice(0, 300)}`),
    ...(sent.ok ? sent.lines : []),
  ];
  return { lines: lines.length ? lines.join("\n") : "- nothing from them since", unchecked };
}
