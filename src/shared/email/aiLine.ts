/**
 * THE LINE THAT SAYS AN AI WROTE IT (26 Dec 2026). One wording, used where a chief's words are filed and again at the
 * send, so a draft filed before the line existed (PR #872) still leaves carrying it.
 */
export function aiMemberLine(name: string): string {
  return `I am ${name}, an AI member of the West Peek team.`;
}

/**
 * True when the words already say so on a line of their own: the member line, or the line a partner's mail carries when
 * it goes without his yes (outboundGate.unapprovedLine). A quoted line (">") is someone else's, and does not count.
 */
export function hasAiLine(text: string): boolean {
  return /^[ \t]*(I am [^\n>]{1,60}, an AI member of the West Peek team\.|[^\n>]{1,60}, an AI assistant, sent this for [^\n]{1,60}\.)/m.test(text);
}
