import type { Env } from "../env";
import { PARTNERS } from "../../shared/registry/partners";
import { replyAsksToStop, theirNewText } from "../../shared/tlc/brandReply";
import { withBrandFooter } from "../../shared/tlc/brandFooter";
import { HOME_FIRM_SCOPE } from "./authorize";
import { notifyQuietly } from "./notifications";

/**
 * "STOP" FROM AN OUTSIDE PERSON IS KEPT (14 Dec 2026). The first email an employee sends somebody new says how to stop
 * and carries the firm's mailing address; a person who asks is put on one list, and no employee email is drafted or
 * sent to them after that, approved or not. Brand pitches keep their own stop (shared/tlc/brandReply.ts).
 */
export const STOP_LINE = `If you would rather not hear from us, just reply "stop" and we will not write again.`;

/** A first email to somebody, ending with how to stop and where we are. A reply to their own email needs neither. */
export function asFirstEmail(text: string): string {
  return withBrandFooter(text.includes(STOP_LINE) ? text : `${text}\n\n${STOP_LINE}`);
}

/** Their own new words only: our stop line quoted back under their answer is not a request. Pure. */
export function asksUsToStop(text: string): boolean {
  const words = theirNewText(text).replaceAll(STOP_LINE, "").trim();
  return /^(?:please\s+)?stop(?:\s+please)?\s*[.!]*\s*(?:\n|$)/i.test(words) || replyAsksToStop(words);
}

export async function hasAskedToStop(env: Env, address: string): Promise<boolean> {
  return Boolean(await env.WP_OS_DB.prepare("SELECT 1 FROM outside_email_stop WHERE address = ?1").bind(address.trim().toLowerCase()).first());
}

/** Puts an outside sender who asks us to stop on the list, and tells the owner once. True when they asked. */
export async function recordStop(env: Env, mail: { from: string; text: string; messageId: string }): Promise<boolean> {
  const address = mail.from.trim().toLowerCase();
  if (PARTNERS.some((p) => p.email.toLowerCase() === address) || !asksUsToStop(mail.text)) return false;
  await env.WP_OS_DB.prepare("INSERT OR IGNORE INTO outside_email_stop (address, message_id) VALUES (?1, ?2)").bind(address, mail.messageId).run();
  const owner = PARTNERS.find((p) => p.firstName === "Sequoia")!;
  await notifyQuietly(env, { firmUserId: owner.firmUserId, kind: "EMPLOYEE_EXCEPTION", severity: "INFO",
    title: `${address} asked us to stop emailing`, body: "No employee will write to them again. Anything already drafted to them will not go, even if it is approved.",
    objectType: "outside_email_stop", objectId: address, dedupeKey: `outside_email_stop:${address}`, firmScope: HOME_FIRM_SCOPE });
  return true;
}
