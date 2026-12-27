import type { Env } from "../env";
import { PARTNERS } from "../../shared/registry/partners";
import { replyAsksToStop, theirNewText } from "../../shared/tlc/brandReply";
import { stripUnsubscribeLines } from "../../shared/email/unsubscribe";
import { HOME_FIRM_SCOPE } from "./authorize";
import { alarmGateUnreadable } from "./gateAlarm";
import { notifyQuietly } from "./notifications";
import type { RouteContext } from "../router";

/**
 * "STOP" FROM AN OUTSIDE PERSON IS KEPT (14 Dec 2026). Every outside email an employee sends says how to stop
 * (outsideFooter.ts); a person who asks, by replying or by the link, is put on one list, and no employee email is
 * drafted or sent to them after that, approved or not. Brand pitches keep their own stop (shared/tlc/brandReply.ts).
 */
export const STOP_LINE = `If you would rather not hear from us, just reply "stop" and we will not write again.`;

/** Their own new words only: our stop line or link quoted back under their answer is not a request. Pure. */
export function asksUsToStop(text: string): boolean {
  const words = stripUnsubscribeLines(theirNewText(text)).replaceAll(STOP_LINE, "").trim();
  return /^(?:please\s+)?stop(?:\s+please)?\s*[.!]*\s*(?:\n|$)/i.test(words) || replyAsksToStop(words);
}

export async function hasAskedToStop(env: Env, address: string): Promise<boolean> {
  try {
    return Boolean(await env.WP_OS_DB.prepare("SELECT 1 FROM outside_email_stop WHERE address = ?1").bind(address.trim().toLowerCase()).first());
  } catch (e) {
    await alarmGateUnreadable(env, "stop_list", e);
    throw e;
  }
}

/** Puts an outside sender who asks us to stop on the list, and tells the owner once. True when they asked. */
export async function recordStop(env: Env, mail: { from: string; text: string; messageId: string }): Promise<boolean> {
  const address = mail.from.trim().toLowerCase();
  if (PARTNERS.some((p) => p.email.toLowerCase() === address) || !asksUsToStop(mail.text)) return false;
  await stopAddress(env, address, mail.messageId);
  return true;
}

async function stopAddress(env: Env, address: string, messageId: string): Promise<void> {
  await env.WP_OS_DB.prepare("INSERT OR IGNORE INTO outside_email_stop (address, message_id) VALUES (?1, ?2)").bind(address, messageId).run();
  const owner = PARTNERS.find((p) => p.firstName === "Sequoia")!;
  await notifyQuietly(env, { firmUserId: owner.firmUserId, kind: "EMPLOYEE_EXCEPTION", severity: "INFO",
    title: `${address} asked us to stop emailing`, body: "No employee will write to them again. Anything already drafted to them will not go, even if it is approved.",
    objectType: "outside_email_stop", objectId: address, dedupeKey: `outside_email_stop:${address}`, firmScope: HOME_FIRM_SCOPE });
}

const LEAVE_HEADERS = { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex, nofollow", "referrer-policy": "no-referrer" };
const leavePage = (status: number, body: string): Response => new Response(
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark">`
  + `<title>Unsubscribe - West Peek</title><style>body{font:17px/1.5 system-ui,sans-serif;margin:0;padding:40px 20px;text-align:center}button{font:inherit;padding:12px 24px;cursor:pointer}</style></head>`
  + `<body><main>${body}</main></body></html>`, { status, headers: LEAVE_HEADERS });

/**
 * THE UNSUBSCRIBE LINK (shared/email/unsubscribe.ts). Opening it changes nothing, because mail scanners open links; the
 * button, or a mail app's one-click POST (RFC 8058), puts every outside address on that email on the stop list.
 */
export async function handleOutsideLeave(ctx: RouteContext): Promise<Response> {
  const token = String(ctx.params.token ?? "");
  try {
    const addresses = /^[0-9a-f]{32}$/.test(token)
      ? await ctx.env.WP_OS_DB.prepare("SELECT addresses FROM outside_email_unsubscribe WHERE token = ?1").bind(token).first<string>("addresses") : null;
    if (!addresses) return leavePage(404, "<p>This unsubscribe link is not one of ours. Reply \"stop\" to the email instead.</p>");
    if (ctx.request.method !== "POST") {
      return leavePage(200, `<p>Stop getting these emails from West Peek?</p><form method="post"><button type="submit">Unsubscribe</button></form>`);
    }
    for (const address of JSON.parse(addresses) as string[]) await stopAddress(ctx.env, address, "unsubscribe-link");
    return leavePage(200, "<p>Done. You are off this list and will get no more of these emails.</p>");
  } catch {
    return leavePage(503, "<p>That did not save. Please try again, or reply \"stop\" to the email.</p>");
  }
}
