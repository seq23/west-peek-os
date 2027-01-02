/**
 * EVERY BRAND EMAIL ENDS WITH OUR MAILING ADDRESS (owner, 1 Nov 2026; west-peek brain, Settled decisions). Wynn's
 * pitches, her follow-up and every answer to a brand close with a small, muted line under the signature (and under
 * the email-1 P.S.): the public mailbox below. It replaces the earlier "no postal address in brand emails" rule. The
 * soft human P.S. stays; there is still no "reply unsubscribe" line.
 *
 * ONE CONSTANT, ONE FUNCTION. Every builder (shared/tlc/learningClub.ts, ownerInstruction.ts, the reply drafts in
 * worker/services/tlcBrandReply.ts), every place a brand email is filed for approval, the weekly approval email's
 * previews and the executor's brand lane all go through `withBrandFooter`, so what she approves is what goes out and
 * nothing copies the address. It is idempotent: a body that already ends with the footer is returned unchanged.
 * The one-click unsubscribe line is put on as the email sends (worker/services/outsideFooter.ts, `footerAtSend`), above
 * the address. The HTML part (`brandEmailHtml`) is the same text with both set small and grey, the link as one word.
 */
import { ownUnsubscribeUrl, stripUnsubscribeLines } from "../email/unsubscribe";
import { splitAiLine } from "../email/aiLine";

export const BRAND_MAILING_ADDRESS = "2055 Lombard St #471024, San Francisco, CA 94147";

/**
 * FOOTERS FILED BEFORE A CORRECTION (6 Nov 2026). The 1 Nov ruling was written down as "3055 Lombard St"; her own
 * mail since 2021 says 2055 Lombard St (the Marina post office) #471024, CA 94147. Drafts filed for approval before
 * the fix still end with the old line, so the footer helpers strip it too: an approved draft goes out with exactly
 * one footer, the right one.
 */
export const RETIRED_MAILING_ADDRESSES: readonly string[] = ["3055 Lombard St #471024, San Francisco, CA 94147"];
const ALL_FOOTERS = [BRAND_MAILING_ADDRESS, ...RETIRED_MAILING_ADDRESSES];

function stripFooters(text: string): string {
  let body = text.trimEnd();
  for (let hit = true; hit; ) {
    hit = false;
    for (const f of ALL_FOOTERS) if (body.endsWith(f)) { body = body.slice(0, -f.length).trimEnd(); hit = true; }
  }
  return body;
}

const under = (words: string, line: string | null): string => (line ? `${words}\n\n${line}` : words);

/**
 * The text with exactly one mailing-address footer, a blank line under the last line of the email. An AI disclosure,
 * where the words carry one, goes under the address: it is the last line of the email (owner, 1 Jan 2027).
 */
export function withBrandFooter(text: string): string {
  const { body, line } = splitAiLine(text);
  return under(`${stripFooters(body)}\n\n${BRAND_MAILING_ADDRESS}`, line);
}

/** The words above the footer: what a redraft or a "words only" reader works from. */
export function withoutBrandFooter(text: string): string {
  const { body, line } = splitAiLine(text);
  return under(stripFooters(body), line);
}

const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * The HTML alternative of a brand email: her words exactly as the plain-text part says them (no styling on the body,
 * so it reads like a person's email), then the address small and muted, then the AI disclosure where there is one:
 * one quiet line at the very end, at 12px and dark enough to read (5.3:1 on white).
 */
export function brandEmailHtml(text: string): string {
  const link = ownUnsubscribeUrl(text);
  const { body: words, line } = splitAiLine(text);
  const said = line ? `\n<p style="margin:1em 0 0;font-size:12px;line-height:1.4;color:#6b6b6b">${esc(line)}</p>` : "";
  const body = stripFooters(stripUnsubscribeLines(words))
    .split(/\n{2,}/)
    .map((p) => `<p style="margin:0 0 1em">${esc(p).replace(/\n/g, "<br>")}</p>`)
    .join("\n");
  return `<div>\n${body}\n<p style="margin:1.5em 0 0;font-size:11px;line-height:1.4;color:#9a9a9a">${esc(BRAND_MAILING_ADDRESS)}${link ? `<br><a href="${esc(link)}" style="color:#9a9a9a">Unsubscribe</a>` : ""}</p>${said}\n</div>`;
}
