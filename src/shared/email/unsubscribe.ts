/**
 * THE UNSUBSCRIBE LINK ON OUTSIDE MAIL (26 Dec 2026). The footer carries one link; the same link goes into the
 * RFC 8058 headers, so a mail app's own "unsubscribe" button reaches the same place. The path sits under
 * /api/tlc-pitch/, the one path Cloudflare Access lets a stranger open without signing in.
 */
import { REPLY_PAGE_ORIGIN } from "../tlc/replyDoc";

export const UNSUBSCRIBE_PATH = "/api/tlc-pitch/leave";

export const unsubscribeLine = (token: string): string => `Unsubscribe: ${REPLY_PAGE_ORIGIN}${UNSUBSCRIBE_PATH}/${token}`;

const OWN_LINE = new RegExp(`^Unsubscribe: (${REPLY_PAGE_ORIGIN.replaceAll(".", "\\.")}${UNSUBSCRIBE_PATH}/[0-9a-f]{32})[ \\t\\r]*$`, "gm");

/** Our link lines, quoted or not, taken out: their words must not be read as asking to stop, and a draft carries one. */
export const stripUnsubscribeLines = (text: string): string =>
  text.replace(/^[> \t]*Unsubscribe: <?https:\/\/\S+\/api\/tlc-pitch\/leave\/\S*[ \t\r]*(\n|$)/gm, "");

/** Our own link, when the text carries it on its own line. */
export const ownUnsubscribeUrl = (text: string): string | undefined => [...text.matchAll(OWN_LINE)].at(-1)?.[1];

/** The two headers for a message whose text carries our own link; nothing for any other message. */
export function unsubscribeHeaders(text: string): Record<string, string> | undefined {
  const url = ownUnsubscribeUrl(text);
  return url ? { "List-Unsubscribe": `<${url}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } : undefined;
}
