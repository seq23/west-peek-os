/**
 * WHEN A PARTNER HAS SOMETHING TO DO, THE EMAIL SAYS SO TWICE: IN THE SUBJECT AND IN TWO MARKED SECTIONS (owner ruling
 * 14 Dec 2026: "the subject should have 'ACTION REQUIRED:' when there are things for him to do … and in the body of the
 * email u should clearly denote when there are things a) not live yet until he gives more info and b) he has work to do").
 *
 * The developer's exact-words door (developerDirection.ts) writes free text, so the marks are structure, not guesses:
 *   - a line that is the heading NOT LIVE UNTIL YOU REPLY (what waits on his information), and/or
 *   - a line that is the heading YOUR TO-DO (work only he can do).
 * Either heading → the subject leads with ACTION REQUIRED (added if missing). A subject that says ACTION REQUIRED with
 * neither heading is refused: the ask must be spelled out where he can find it. In the HTML the headings stand out.
 * Pure.
 */
import { ACTION_REQUIRED, withoutActionRequired } from "./execEmail";

export const NOT_LIVE_HEADING = "NOT LIVE UNTIL YOU REPLY";
export const TODO_HEADING = "YOUR TO-DO";

/** Which heading a line is, if it is one: "A) Not live until you reply:", "B. YOUR TO-DO", "Your to do" … */
export function headingOf(line: string): "notLive" | "todo" | null {
  const s = line.trim().replace(/^[*#\s]+|[*\s]+$/g, "").replace(/^[ab][).:]\s*/i, "").replace(/[:\s]+$/, "").toLowerCase().replace(/[—–-]/g, " ").replace(/\s+/g, " ");
  if (/^not live( yet)? until you (reply|answer|tell me|send)\b.{0,60}$/.test(s)) return "notLive";
  if (/^your to ?dos?( list)?$/.test(s)) return "todo";
  return null;
}

export interface PartnerActionResult {
  subject: string;
  html: string;
  sections: { notLive: boolean; todo: boolean };
}

export type PartnerActionCheck = PartnerActionResult | { error: string };

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function partnerActionEmail(subject: string, text: string): PartnerActionCheck {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const kinds = lines.map(headingOf);
  const sections = { notLive: kinds.includes("notLive"), todo: kinds.includes("todo") };
  const asks = sections.notLive || sections.todo;
  const flagged = subject.trimStart().toUpperCase().startsWith(ACTION_REQUIRED.trim());
  if (flagged && !asks) {
    return { error: `the subject says ACTION REQUIRED but the body has no "${NOT_LIVE_HEADING}" or "${TODO_HEADING}" heading saying what he must do` };
  }
  const outSubject = asks ? `${ACTION_REQUIRED}${withoutActionRequired(subject.trim().replace(/^action required:\s*/i, ""))}` : subject;
  // Paragraphs as before; a heading line becomes its own bold, ruled block so the two asks cannot be missed.
  const blocks: string[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) blocks.push(`<p>${para.map(esc).join("<br>")}</p>`);
    para = [];
  };
  lines.forEach((line, i) => {
    const k = kinds[i];
    if (k) {
      flush();
      const label = k === "notLive" ? `⏸ ${NOT_LIVE_HEADING}` : `✅ ${TODO_HEADING}`;
      const color = k === "notLive" ? "#b45309" : "#b91c1c";
      blocks.push(`<p style="margin:20px 0 6px;padding:6px 10px;border-left:4px solid ${color};font-weight:700;color:${color};">${esc(label)}</p>`);
    } else if (!line.trim()) flush();
    else para.push(line);
  });
  flush();
  return { subject: outSubject, html: blocks.join("\n"), sections };
}

/**
 * EVERY EMAIL, NOT ONLY PARTNER ONES (owner ruling 14 Dec 2026: "this should be a rule for all emails to anyone me or
 * scooter that need our action or if we email someone outside of our firm and it needs their action"). Applied at each
 * send transport (Resend, Cloudflare, Gmail), so no composer can forget it: a body with a NOT LIVE UNTIL YOU REPLY or
 * YOUR TO-DO heading line goes out with a subject that leads with ACTION REQUIRED. A subject already led by an
 * ACTION mark (including the external-send approval prefix) is left as it is. Nothing is refused here: the transport
 * never blocks mail over wording; the partner door (partnerActionEmail) is where a bare flag is refused. Pure.
 */
export function markActionSubject(subject: string, text: string): string {
  if (/^\s*(action required\b|\[action:)/i.test(subject)) return subject;
  const asks = text.replace(/\r\n/g, "\n").split("\n").some((l) => headingOf(l) !== null);
  return asks ? `${ACTION_REQUIRED}${subject.trim()}` : subject;
}
