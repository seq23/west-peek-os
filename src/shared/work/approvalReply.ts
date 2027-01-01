/**
 * ONE WORD APPROVES (owner, 21 Sep 2026): "the approval step must have zero friction."
 *
 * The PLAN phase's blocked email carries the whole plan and every ask as a numbered question with
 * Porter's recommended default. The partner replies with ONE WORD and the card resumes into BUILD
 * taking every recommendation. Three readings, and nothing else:
 *
 *   APPROVED  "approved", "approve", "yes", "go", "land it" (alone, or with trailing punctuation
 *             and a signature) → every ask is answered with its recommended default.
 *   REFUSED   an explicit stop — "no", "stop", "hold off", "not approved", "don't build it" → the
 *             card is HELD and the text is recorded; nothing is built.
 *   CHANGES   "changes: …" → instructions to apply; the work continues with them.
 *   ANSWERS   anything else → the whole written half is read for its intent by `replyIntent.ts`
 *             (CONTINUE, with or without changes; QUESTION; or an explicit STOP said in more words).
 *
 * PURE. The words are read the same on Tuesday as on Monday, and the tests can say exactly which
 * word does what. Authority is not decided here: `steerFromReply` only accepts the reply from the
 * partner the question was addressed to, and the runner checks the same before it acts.
 *
 * WHOLE SENTENCES (19 Nov 2026): an approval or force word must be the whole first line or first sentence, so a
 * question, a condition or a quote around it never matches; a stop that starts the line is judged by its sentence.
 */

import { sentencesOf, vetoOf } from "../text/wholeSentence";

export type ApprovalReading =
  | { kind: "APPROVED" }
  /** "preview" (21 Sep 2026): approve the plan, but build to a PREVIEW and ask again before landing. Never a landing approval. */
  | { kind: "PREVIEW" }
  /** "approved to production" (21 Sep 2026): the named bypass — land a not-ready plan, placeholders and all. Separate and explicit; never plain "approved". */
  | { kind: "FORCED" }
  /**
   * "publish" AFTER A PREVIEW (owner, 23 Sep 2026, option 3): "attach them or add them to Drive,
   * reply 'publish', and I'll fill them in and publish without another preview." A landing approval
   * that binds to a rebuild with the new materials — never to the preview she is looking at, and
   * never when nothing new arrived. Before a plan is approved it reads like "approved".
   */
  | { kind: "PUBLISH" }
  /**
   * AN EXPLICIT STOP, AND NOTHING ELSE (owner, 27 Sep 2026: "a partner's reply is permission to
   * continue"). "no", "stop", "hold off", "not approved", "don't build it" — the card is held and
   * nothing is built. A reply that merely STARTS with "no" ("No problem, looks great") is not a
   * refusal; it reads as ANSWERS and the whole written half is read for its intent (replyIntent.ts).
   */
  | { kind: "REFUSED"; text: string }
  /** "changes: …" — instructions to apply. After a preview: make them and send a new preview; at the plan: build with them. Never a hold. */
  | { kind: "CHANGES"; text: string }
  | { kind: "ANSWERS"; text: string };

export const APPROVAL_WORDS = ["approved", "approve", "yes", "go", "land it", "ok", "okay", "lgtm"] as const;
export const PREVIEW_WORDS = ["preview", "preview only", "preview first", "preview it"] as const;
export const FORCE_WORDS = ["approved to production", "approve to production", "force production", "ship it anyway", "land anyway", "land it anyway"] as const;
export const PUBLISH_WORDS = ["publish", "publish it", "publish now", "publish with them", "fill them in and publish"] as const;
export const CHANGE_STARTS = ["changes:", "change:"] as const;
/** The whole first line is one of these → STOP. */
export const STOP_WORDS = ["no", "stop", "hold", "hold off", "hold on", "wait", "pause", "not approved", "not yet", "don't", "do not", "cancel", "hold it", "hold this"] as const;
/** The first line starts with one of these → STOP ("stop the build", "hold off until Monday", "don't land it yet"). */
export const STOP_STARTS = ["stop ", "stop,", "stop.", "hold off", "hold on", "hold it", "hold this", "not approved", "not yet", "don't build", "do not build", "don't land", "do not land", "don't publish", "do not publish", "don't ship", "do not ship", "don't go", "do not go", "don't proceed", "do not proceed", "don't continue", "do not continue", "pause ", "pause,", "wait,", "wait ", "cancel "] as const;

/**
 * A SALUTATION IS NEVER THE REPLY (19 Nov 2026, wc_c548d043). Scooter wrote "Hey Porter!" on a line of
 * its own and "Approved. Please publish …" under it; the greeting was read as his first words, so the
 * approval reached the free-text reader, which read his publish instructions as changes, and the
 * preview he had approved was rebuilt instead of landed. A greeting word followed only by names
 * (capitalised) or "there/all/team/both/everyone" is skipped; "Hey, stop" is not a salutation.
 */
const SALUTATION = /^(?:[Hh]ey|[Hh]i|[Hh]ello|[Dd]ear|[Gg]ood (?:morning|afternoon|evening))(?:[ ,]+(?:there|all|team|both|everyone|and|&|[A-Z][\w'’-]*))*\s*[!,.:]*$/;

/** The lines the person wrote, without quoted text, blank lines or a salutation before them. */
function ownLines(text: string): string[] {
  const lines = text
    .replace(/\r/g, "")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith(">"));
  while (lines.length > 1 && SALUTATION.test(lines[0]!)) lines.shift();
  return lines;
}

/** The first line the person wrote, without a salutation, a signature, quoted text or punctuation noise. */
function firstWords(text: string): string {
  const line = ownLines(text)[0] ?? "";
  return line.replace(/[.!,;:\s]+$/g, "").trim().toLowerCase();
}

/**
 * "APPROVED." AND THEN MORE WORDS (19 Nov 2026, wc_c548d043). True when the reply's first sentence,
 * after any salutation, is an approval word on its own ("Approved. Please publish it and send the live
 * links"), never a force phrase. The rest is still read for changes; this says the partner has given
 * the landing approval for the preview in front of him, so a rebuild for what follows lands on green
 * and never sends him the same preview to approve again. Pure.
 */
export function opensWithApproval(text: string | null | undefined): boolean {
  const line = ownLines((text ?? "").trim())[0] ?? "";
  const sentence = (line.split(/[.!;](?:\s|$)|\s[—–-]\s/)[0] ?? "").replace(/[.!,;:\s]+$/g, "").trim().toLowerCase();
  if ((FORCE_WORDS as readonly string[]).includes(sentence)) return false;
  return (APPROVAL_WORDS as readonly string[]).includes(sentence);
}

export function readApprovalReply(text: string | null | undefined): ApprovalReading {
  const trimmed = (text ?? "").trim();
  const head = firstWords(trimmed);
  // The force phrase is read FIRST: "approved to production" must never collapse into "approved".
  if ((FORCE_WORDS as readonly string[]).includes(head)) return { kind: "FORCED" };
  if ((APPROVAL_WORDS as readonly string[]).includes(head)) return { kind: "APPROVED" };
  if ((PREVIEW_WORDS as readonly string[]).includes(head)) return { kind: "PREVIEW" };
  if ((PUBLISH_WORDS as readonly string[]).includes(head)) return { kind: "PUBLISH" };
  for (const start of CHANGE_STARTS) if (head.startsWith(start)) return { kind: "CHANGES", text: trimmed };
  if ((STOP_WORDS as readonly string[]).includes(head)) return { kind: "REFUSED", text: trimmed };
  /*
   * A STOP THAT STARTS THE LINE STANDS ONLY IF ITS WHOLE SENTENCE DOES (owner ruling, 19 Nov 2026; wholeSentence.ts):
   * "Stop the build?" asks, "Hold off if the client hasn't signed" is a condition, "wait, I don't think that's right" is
   * no stop. Those are read for their intent like any other words (replyIntent.ts). The stop's own words ("don't land")
   * never count against it.
   */
  const sentence = (sentencesOf(ownLines(trimmed)[0] ?? "")[0]?.text ?? "").toLowerCase();
  for (const start of STOP_STARTS) {
    if (head.startsWith(start) && sentence.startsWith(start) && !vetoOf(sentence, { from: 0, to: start.length })) return { kind: "REFUSED", text: trimmed };
  }
  if (trimmed.length === 0) return { kind: "REFUSED", text: "" };
  return { kind: "ANSWERS", text: trimmed };
}

/**
 * ONLY REPLIES THE WORKER CAN CARRY OUT ARE OFFERED (27 Dec 2026). A build's answers told a partner "reply 'publish part A
 * now' and it goes live on its own": no such step exists, so the reply only queued a rebuild of everything. A sentence
 * that offers a quoted reply to put something live is dropped unless the quoted words are, whole, one of the words
 * `readApprovalReply` acts on; one plain line says what is true instead. Pure.
 */
export const LIVE_TOGETHER = "Everything in this job goes live together, when you approve the preview.";
const OFFERS_A_REPLY = /\b(?:reply|respond|answer|say|write|send|text|email)\b[^"“”‘’'.!?]{0,60}(?:"([^"]+)"|“([^”]+)”|‘([^’]+)’|(?<![a-z])'([^'\n]+)'(?![a-z]))/gi;
const PUTS_LIVE = /\b(?:publish\w*|go(?:es)? live|live|land(?:s|ed)?|launch\w*|ship\w*|deploy\w*|release\w*|on its own|by itself)\b/i;
export function onlyRepliesWeKeep(text: string): string {
  let dropped = false;
  const kept = text.split("\n").map((line) => {
    // Split after sentence ends only, so every kept sentence stays exactly as written.
    const sentences = line.split(/(?<=[.!?]["”’']?)\s+(?=[A-Z"“•])/);
    const ok = sentences.filter((s) => {
      return ![...s.matchAll(OFFERS_A_REPLY)].some((m) => {
        const phrase = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? "").trim();
        const after = s.slice(m.index + m[0].length);
        // The reply itself asks to publish, or the sentence promises it: 'X' and it goes live. A question or a request
        // for a fact that only mentions going live ("send the number before it goes live") is never dropped.
        const promises = PUTS_LIVE.test(phrase) || (/^[\s,]*(?:and|to|then)\b/i.test(after) && PUTS_LIVE.test(after));
        return promises && readApprovalReply(phrase).kind === "ANSWERS";
      });
    });
    if (ok.length === sentences.length) return line;
    const said = dropped ? "" : LIVE_TOGETHER;
    dropped = true;
    // A dropped first sentence of an answer keeps the question it belongs to.
    const lead = ok.includes(sentences[0]!) ? "" : (/^• Answered: ".*?" — /.exec(sentences[0]!)?.[0] ?? "");
    return `${lead}${[...ok, said].filter(Boolean).join(" ")}`;
  });
  return kept.join("\n");
}

/** "changes: swap the logo" → "swap the logo". The instructions without their prefix. Pure. */
export function changesTextOf(text: string): string {
  const t = text.trim();
  for (const start of CHANGE_STARTS) if (t.toLowerCase().startsWith(start)) return t.slice(start.length).trim();
  return t;
}

/**
 * A REPLY ON AN EARLIER EMAIL THREAD (27 Sep 2026). When a partner answers the PLAN email after the
 * plan is already approved and the card is waiting on its PREVIEW, the reply is kept as a note
 * carrying this prefix: its instructions are applied, its "approved" never lands a preview it did
 * not answer — the approval binds to the latest preview (#194). One string, read by the email door
 * that writes it and the runner that reads it.
 */
export const LATE_THREAD_NOTE_PREFIX = "(Reply on the earlier email thread; read as instructions, never as an approval of the preview.) ";
export const EARLIER_PREVIEW_NOTE_PREFIX = "(Reply to the preview sent before the latest changes.) ";

/**
 * A NEW EMAIL (NOT A REPLY) THAT JOINED A BLOCKED CARD (9 Oct 2026, rule 1b). Its words are the
 * partner's instructions for the work and are read exactly like a late reply: never an approval of a
 * preview, never a force, never the answer to the block.
 */
export const NEW_EMAIL_NOTE_PREFIX = "(A new email from the partner, not a reply; read as instructions, never as an answer to the block or an approval.) ";

/** A partner's reply to somebody else that only COPIED this system (services/emailThread.ts#joinCopiedReply). */
export const COPIED_REPLY_NOTE_PREFIX = "(A partner's email to someone else, with this system copied; read as instructions for the work, never as an answer to the block or an approval.) ";

export function stripLateThreadPrefix(body: string): { late: boolean; copied?: boolean; text: string } {
  for (const prefix of [LATE_THREAD_NOTE_PREFIX, EARLIER_PREVIEW_NOTE_PREFIX, NEW_EMAIL_NOTE_PREFIX, COPIED_REPLY_NOTE_PREFIX]) {
    if (body.startsWith(prefix)) return { late: true, ...(prefix === COPIED_REPLY_NOTE_PREFIX ? { copied: true } : {}), text: body.slice(prefix.length).trim() };
  }
  return { late: false, text: body };
}

export interface Ask {
  question: string;
  recommended: string;
}

/** What `readAsks` writes when the PLAN offered a question with no recommended answer. */
export const NO_RECOMMENDATION = "(no recommendation given)";

/**
 * A PLAN NEVER WAITS WHEN EVERY ASK CARRIES A RECOMMENDATION (owner, 27 Sep 2026: a partner's
 * instructive email IS the plan approval; the card should not need more approvals). True when
 * there is nothing a partner must decide from scratch — every ask has Porter's recommended answer,
 * or there are no asks at all. The recommendations are then taken, the plan is approved by the
 * request itself, and the PLAN email is an FYI. Only an ask WITHOUT a recommendation still blocks.
 * Pure.
 */
export function everyAskRecommended(asks: readonly Ask[]): boolean {
  return asks.every((a) => a.recommended.trim().length > 0 && a.recommended.trim() !== NO_RECOMMENDATION);
}

/** Read asks as the PLAN reports them: objects, or "question — recommended: default" strings. */
export function readAsks(raw: unknown): Ask[] {
  if (!Array.isArray(raw)) return [];
  const out: Ask[] = [];
  for (const item of raw) {
    if (item && typeof item === "object") {
      const q = String((item as { question?: unknown; q?: unknown }).question ?? (item as { q?: unknown }).q ?? "").trim();
      const r = String((item as { recommended?: unknown; default?: unknown }).recommended ?? (item as { default?: unknown }).default ?? "").trim();
      if (q) out.push({ question: q, recommended: r || NO_RECOMMENDATION });
    } else if (typeof item === "string" && item.trim()) {
      const m = item.match(/^(.*?)\s*(?:—|-|–)\s*(?:recommended|recommend|default)\s*:\s*(.+)$/i);
      out.push(m ? { question: m[1]!.trim(), recommended: m[2]!.trim() } : { question: item.trim(), recommended: NO_RECOMMENDATION });
    }
  }
  return out;
}

/** The numbered lines the email carries. */
export function askLines(asks: readonly Ask[]): string[] {
  return asks.map((a, i) => `${i + 1}. ${a.question} — Porter recommends: ${a.recommended}`);
}

/** What "approved" means: every ask answered with its recommendation. */
export function approvedAnswers(asks: readonly Ask[]): string[] {
  return asks.length === 0 ? ["approved as written"] : asks.map((a, i) => `${i + 1}. ${a.recommended} (approved as recommended)`);
}

/**
 * PRE-APPROVAL IN THE REQUEST (owner, 21 Sep 2026). A partner may say up front that they do not
 * care about the decisions: Porter picks everything, offers no options, the plan is approved at
 * filing and the email is an FYI. Read from the partner's OWN authenticated request text at the
 * door — never from a later message, never from the other partner.
 */
export const PRE_APPROVAL_PHRASES = ["your call", "you decide", "no need to ask", "just do it", "pick everything", "no options"] as const;

function phraseIn(text: string | null | undefined, phrases: readonly string[]): string | null {
  const lower = ` ${(text ?? "").replace(/\s+/g, " ").toLowerCase()} `;
  for (const p of phrases) if (new RegExp(`(^|[^a-z])${p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z]|$)`).test(lower)) return p;
  return null;
}

/** The pre-approval phrase the request carries, or null. */
export function preApprovalIn(requestText: string | null | undefined): string | null {
  return phraseIn(requestText, PRE_APPROVAL_PHRASES);
}

/** The force phrase the request carries ("approved to production", "ship it anyway", …), or null. */
export function forcePhraseIn(requestText: string | null | undefined): string | null {
  return phraseIn(requestText, FORCE_WORDS);
}

/** Every ask becomes a decision: the recommended default IS the decision. */
export function decidedFromAsks(asks: readonly Ask[]): string[] {
  return asks.map((a) => `${a.question} → ${a.recommended} (decided; pre-approved in the request)`);
}
