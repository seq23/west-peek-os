/**
 * THE LINE THAT SAYS AN AI WROTE IT (26 Dec 2026). One wording, used where a chief's words are filed and again at the
 * send, so a draft filed before the line existed (PR #872) still leaves carrying it.
 *
 * IT IS THE LAST LINE OF THE EMAIL (owner, 1 Jan 2027: "ai disclosure needs to be a the bottom andnot in the way"):
 * under the message, the signature and the footer. Every place that puts a footer on an email takes the line out first
 * and puts it back after (`splitAiLine`), so it is never left above the footer and never said twice.
 */
import { AUTONOMOUS_SEND_LINE } from "../tlc/handsOff";

export function aiMemberLine(name: string): string {
  return `I am ${name}, an AI member of the West Peek team.`;
}

/**
 * Our own lines and no others: the member line, the line a partner's mail carries when it goes without his yes
 * (outboundGate.unapprovedLine), the booking line, and the hands-off line. Each is matched only at the start of a line,
 * so a quoted one (">") is someone else's and does not count.
 */
const OURS: readonly RegExp[] = [
  /^I am [^\n>.]{1,60}, an AI member of the West Peek team\./,
  /^[^\n>.]{1,60}, an AI assistant, sent this for [^\n.]{1,60}\./,
  /^I am [^\n>.]{1,60}, an AI assistant acting on behalf of [^\n>.]{1,60}\./,
  new RegExp(`^${AUTONOMOUS_SEND_LINE.replaceAll(".", "\\.")}`),
];

const ourLine = (line: string): string | null => {
  const at = line.trimStart();
  for (const re of OURS) {
    const hit = re.exec(at);
    if (hit) return hit[0];
  }
  return null;
};

/** True when the words already say an AI wrote them, on a line of their own or at the start of one. */
export function hasAiLine(text: string): boolean {
  return text.split("\n").some((l) => ourLine(l) !== null);
}

/** The words without the disclosure, and the one disclosure they carried (the last, if there were two). */
export function splitAiLine(text: string): { body: string; line: string | null } {
  let line: string | null = null;
  const kept: string[] = [];
  for (const l of text.split("\n")) {
    const said = ourLine(l);
    if (!said) { kept.push(l); continue; }
    line = said;
    const rest = l.trimStart().slice(said.length).trim();
    if (rest) kept.push(rest);
    // The line stood alone: the blank line that set it apart goes with it.
    else if (kept.at(-1)?.trim() === "") kept.pop();
  }
  return line ? { body: kept.join("\n").trim(), line } : { body: text, line: null };
}

/** The same words with the disclosure moved to the very end. Words that carry none come back unchanged. */
export function aiLineLast(text: string): string {
  const { body, line } = splitAiLine(text);
  return line ? `${body}\n\n${line}` : text;
}
