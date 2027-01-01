import { INTAKE_MAILBOX } from "../intake/emailTriggers";
import { stripUnsubscribeLines } from "./unsubscribe";
import { AI_EMPLOYEE_ROSTER } from "../registry/aiEmployees";

/**
 * The busy-executive email, laid out ONE way (16 Sep 2026).
 *
 * Operator: "strict rules for every email an employee sends a partner … busy-executive format,
 * enforced in code, not by hoping." Before this, each sender wrote its own prose: the reply to a
 * request was three paragraphs, the Productions note was a page of numbered entries, the Room
 * packet was the whole packet as text. A partner reading on a phone had to find the point.
 *
 * THE SHAPE, and it is not negotiable from a caller:
 *
 *   Subject      "<Employee>: <what it is>"                       ≤ 76 characters
 *   Line 1       **TL;DR:** one or two sentences — what was done and what, if anything, they decide
 *   Sections     **What you asked** / **What I did** / **What I found** / **Your call** (or the
 *                natural equivalent): bold label, bullets under it, never a paragraph, no section
 *                over six lines. Numbers are bolded automatically; names by the sender.
 *   — Details —  the full material, for those who want it, below a rule
 *   Footer       "— <Employee>, <role>. Replies go to os@joinwestpeek.com — we don't check
 *                individual inboxes."
 *
 * `renderExecEmail` produces plain text AND a light HTML part with the same content, and it
 * NORMALISES on the way (truncates the subject, caps a section at six lines and says where the
 * rest went, forces the TL;DR prefix, breaks a wall of prose in the details). `lintExecEmail`
 * then checks the result against the rules and returns every violation. The send path in
 * `services/execEmail.ts` refuses to send a message with violations, and the unit test renders
 * every kind of email an employee sends through here and asserts the lint is clean — so a new
 * sender cannot drift back to prose without a red test.
 */

export interface ExecEmailSection {
  /** "What you asked", "What I found", "Your call"… Rendered bold. */
  label: string;
  /** One line each; rendered as bullets. Over six and the rest are pointed at the details. */
  bullets: readonly string[];
}

export interface ExecEmailInput {
  /** Roster name of the employee sending it: "Wren", "Walker", "Parker". */
  employee: string;
  /** What it is, for the subject: "blog outline — AI in legal ops". */
  what: string;
  /** One or two sentences. The prefix is added here; do not write "TL;DR" yourself. */
  tldr: string;
  /**
   * THE REPLY OPTIONS, AS THE TL;DR (owner, 23 Sep 2026: the reply-options sentence "IS the TL;DR").
   * Short bullets rendered directly under the TL;DR line, before any section — so what she can
   * answer is the first thing she reads, never buried at the bottom. Omitted, nothing changes.
   */
  tldrBullets?: readonly string[];
  sections: readonly ExecEmailSection[];
  /** The full material, below the rule. Markdown-ish plain text; may be long. */
  details?: string | null;
  /**
   * WHO ROUTED THE WORK, when somebody else did (her rule, 22 Sep 2026): "Walker routed this to me;
   * the work is mine." A partner reading a finished piece of work should be able to see the whole
   * chain in one line — who handed it on, and who actually did it — without opening the card.
   *
   * IT RIDES ON THE FOOTER, which is already the line that says who did it, and is the only line
   * of an exec email that is prose rather than a label or a bullet. Putting it anywhere above the
   * details would fail `lintExecEmail`'s own rule that nothing up there is loose text — and that
   * rule is worth more than the placement. Omitted, the footer is byte-identical to before.
   */
  routedBy?: string | null;
  /**
   * A DOCUMENT EMAIL, ALREADY LAID OUT (owner, 7 Nov 2026: Wynn's draft emails take the shape she approved on the Pinecone
   * Pricing Reply v2: the subject with its version, the reply word for word, the sheet inline; shared/tlc/wynnDraftEmail.ts).
   * When present it is sent as it is, instead of the TL;DR layout, and checked by `laidOutProblems` instead of
   * `lintExecEmail`. Every other gate of the door (who it may go to, the switch, the sender) is the same.
   */
  laidOut?: RenderedExecEmail | null;
  /**
   * WHAT THE PARTNER MUST DO, WHEN THE CARD WAITS ON HIM (her ruling 21 Nov 2026, "OS employees act like intelligent
   * agents"). One sentence saying exactly what to reply, and the default the employee takes if no answer comes. Present
   * → the subject leads with ACTION REQUIRED and the TL;DR opens with the ask in bold. An email that needs nothing
   * passes none, and never says it. `actionAsk` is the one way to write the sentence.
   */
  ask?: ActionAsk | null;
  /**
   * Plain-English daily spend & activity visibility line for Wren & Walker in the morning executive email
   * (owner ruling 7 Dec 2026: visibility only, NO hard daily dollar budget cap).
   */
  chiefSpendSummary?: string | null;
  /** Wren's weekly learn (0339): Monday's lines, at most six, as their own section. */
  weeklyLearnLines?: string[] | null;
  /** The run and cost log (operating map step 5): the last 24h of runs, AI spend and time saved, its own section. */
  runLogLines?: string[] | null;
}

export interface ChiefDailySpendEntry {
  chief: "Wren" | "Walker";
  runs: number;
  spendUsd: number;
  seatRuns?: number;
}

/**
 * Plain-English 24h spend & activity summary line for Wren and Walker (visibility only — no daily budget cap).
 * Pure.
 */
export function formatChiefSpendSummary(entries: readonly ChiefDailySpendEntry[]): string {
  const byChief = new Map<string, ChiefDailySpendEntry>(entries.map((e) => [e.chief, e]));
  const parts = (["Wren", "Walker"] as const).map((name) => {
    const row = byChief.get(name) ?? { chief: name, runs: 0, spendUsd: 0, seatRuns: 0 };
    const totalRuns = row.runs + (row.seatRuns ?? 0);
    const usdText = `$${Math.max(0, row.spendUsd).toFixed(2)}`;
    const runWord = totalRuns === 0 ? "no runs" : totalRuns === 1 ? "1 run" : `${totalRuns} runs`;
    return `${name}: ${runWord} (${usdText})`;
  });
  return `${parts.join("; ")} in the last 24h — no daily budget cap.`;
}

export interface ActionAsk {
  /** Exactly what to reply: 'Reply "approved" to put it live, or "changes: …" with what to adjust.' */
  reply: string;
  /** What happens with no answer: "it stays on the preview and I ask again on Mon 23 Nov". */
  ifSilent: string;
}

/** The ask as it reads at the top of the email: the reply in bold, then the default. Pure. */
export function actionAskLine(ask: ActionAsk): string {
  const reply = oneLine(ask.reply).replace(/\*\*/g, "").replace(/[.\s]+$/, "");
  const silent = oneLine(ask.ifSilent).replace(/[.\s]+$/, "");
  return `**${reply}.** If I don't hear back, ${silent}.`;
}

export interface RenderedExecEmail {
  subject: string;
  text: string;
  html: string;
}

/** 76 (13 Dec 2026): room for "Porter: <what the change is> on <site>: New preview ready", the subject she approved. */
export const SUBJECT_MAX = 76;
export const SECTION_MAX_LINES = 6;
export const PROSE_RUN_MAX = 8;
export const DETAILS_RULE = "— Details —";

const BULLET = "•";

/** The employee's role, from the roster; a name that is not on it still signs, as an employee. */
function roleOf(name: string): string {
  return AI_EMPLOYEE_ROSTER.find((e) => e.name === name)?.role ?? "West Peek OS";
}

export function execFooter(employee: string, routedBy?: string | null): string {
  const routed = (routedBy ?? "").trim();
  const chain = routed && routed !== employee ? ` ${routed} routed this to me; the work is mine.` : "";
  return `— ${employee}, ${roleOf(employee)}.${chain} Replies go to ${INTAKE_MAILBOX} — we don't check individual inboxes.`;
}

/** One line: no newlines, collapsed whitespace. */
function oneLine(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

/**
 * Bold the numbers — counts, money, percentages, dates — in a bullet the sender did not already
 * bold. A partner scanning for "how many" and "how much" finds them without reading the line.
 */
// A clock time ("12:40 CT") is not a figure: neither side of the colon is bolded (23 Sep 2026).
export function boldNumbers(line: string): string {
  // Only format prose. Existing bold spans and whole URLs are the captured parts.
  return line
    .split(/(\*\*[^*]+\*\*|https?:\/\/[^\s<>"']+)/gi)
    .map((part, index) =>
      index % 2 === 1 ? part : part.replace(/(?<![\w*/.#:-])(?<!(?:January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\s)(\$?\d(?:[\d,]*\d)?(?:\.\d+)?(?:%|[kKmM]\b)?)(?!\d)(?!-\d)(?!:\d)(?![\w*/.-]*[A-Za-z/])/g, "**$1**"),
    )
    .join("")
    // A date's year is not a figure (6 Nov 2026 live read: "changed on November 6, **2026**").
    .replace(/((?:January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec) \d{1,2},\s)\*\*((?:19|20)\d{2})\*\*/g, "$1$2");
}

/**
 * "ACTION REQUIRED: " LEADS EVERY PARTNER EMAIL THAT NEEDS THE PARTNER TO DO SOMETHING (owner, 17 Nov 2026: "in the
 * future when sending emails to scooter and we need him to do something we need to start the email with ACTION
 * REQUIRED:"). A sender marks it by starting `what` with this; `execSubject` lifts it in front of the employee's name,
 * once. An email that only informs never carries it.
 */
export const ACTION_REQUIRED = "ACTION REQUIRED: ";

/**
 * MANDATORY HARD GATE FOR EXTERNAL-EMAIL APPROVALS (TLC Clean Rebuild, PR 1).
 * Any partner approval email that asks to send an external outbound email MUST:
 *   1. Start its subject with `[ACTION: WILL SEND EXTERNAL EMAIL]`
 *   2. Include the exact verbatim From, To, Cc, Subject, and complete word-for-word body (no truncation/summary).
 */
export const EXTERNAL_EMAIL_APPROVAL_PREFIX = "[ACTION: WILL SEND EXTERNAL EMAIL]";

export interface ExternalEmailApprovalSpec {
  from: string;
  to: string | readonly string[];
  cc?: string | readonly string[] | null;
  subject: string;
  body: string;
}

export class ExternalEmailApprovalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ExternalEmailApprovalError";
  }
}

function normalizeAddressList(value: string | readonly string[] | null | undefined): string {
  if (!value) return "";
  if (typeof value === "string") return value.trim();
  return value.map((v) => v.trim()).filter(Boolean).join(", ");
}

/**
 * Formats the mandatory subject + verbatim email block for an external-email approval notice.
 * Throws `ExternalEmailApprovalError` if any required field (`from`, `to`, `subject`, `body`) is missing.
 */
export function formatExternalEmailApproval(spec: ExternalEmailApprovalSpec): { subject: string; block: string } {
  const from = (spec.from ?? "").trim();
  const to = normalizeAddressList(spec.to);
  const cc = normalizeAddressList(spec.cc) || "(none)";
  const rawSubject = (spec.subject ?? "").trim();
  const body = spec.body ?? "";

  if (!from) throw new ExternalEmailApprovalError("External email approval is missing From");
  if (!to) throw new ExternalEmailApprovalError("External email approval is missing To");
  if (!rawSubject) throw new ExternalEmailApprovalError("External email approval is missing Subject");
  if (!body.trim()) throw new ExternalEmailApprovalError("External email approval is missing verbatim body");

  const subject = rawSubject.startsWith(EXTERNAL_EMAIL_APPROVAL_PREFIX)
    ? rawSubject
    : `${EXTERNAL_EMAIL_APPROVAL_PREFIX} ${rawSubject}`;

  const block = [
    "--- EXACT EXTERNAL EMAIL TO BE SENT ---",
    `From: ${from}`,
    `To: ${to}`,
    `Cc: ${cc}`,
    `Subject: ${rawSubject}`,
    "",
    body,
    "--- END EXACT EXTERNAL EMAIL ---",
  ].join("\n");

  return { subject, block };
}

/**
 * Hard gate verifying an external-email approval notice carries:
 *   a) Subject starting with `[ACTION: WILL SEND EXTERNAL EMAIL]`
 *   b) Exact verbatim From, To, Cc, Subject, and complete word-for-word body.
 * Throws `ExternalEmailApprovalError` if any requirement fails.
 */
export function assertExternalEmailApprovalValid(
  subject: string,
  body: string,
  expected?: ExternalEmailApprovalSpec,
): void {
  const trimmedSubject = (subject ?? "").trim();
  if (!trimmedSubject.startsWith(EXTERNAL_EMAIL_APPROVAL_PREFIX)) {
    throw new ExternalEmailApprovalError(
      `External email approval subject must start with "${EXTERNAL_EMAIL_APPROVAL_PREFIX}"`,
    );
  }
  const text = body ?? "";
  if (!text.trim()) {
    throw new ExternalEmailApprovalError("External email approval body is empty");
  }
  for (const header of ["From", "To", "Cc", "Subject"] as const) {
    if (!new RegExp(`^${header}:\\s+\\S`, "m").test(text)) {
      throw new ExternalEmailApprovalError(
        `External email approval body is missing verbatim "${header}:" header line`,
      );
    }
  }

  const subjectLineMatch = /^Subject:\s+.+$/m.exec(text);
  const afterSubject = subjectLineMatch
    ? text
        .slice(subjectLineMatch.index + subjectLineMatch[0].length)
        .replace(/---\s*END EXACT EXTERNAL EMAIL\s*---[\s\S]*$/i, "")
        .trim()
    : "";
  if (!afterSubject) {
    throw new ExternalEmailApprovalError(
      "External email approval body is missing the verbatim outbound email body after Subject:",
    );
  }

  if (expected) {
    const expectedFrom = (expected.from ?? "").trim();
    const expectedTo = normalizeAddressList(expected.to);
    const expectedCc = normalizeAddressList(expected.cc);
    const expectedSubject = (expected.subject ?? "").trim();
    const expectedBody = expected.body ?? "";

    if (!expectedFrom || !text.includes(`From: ${expectedFrom}`)) {
      throw new ExternalEmailApprovalError("External email approval body does not match verbatim From");
    }
    if (!expectedTo || !text.includes(`To: ${expectedTo}`)) {
      throw new ExternalEmailApprovalError("External email approval body does not match verbatim To");
    }
    if (expectedCc && !text.includes(`Cc: ${expectedCc}`)) {
      throw new ExternalEmailApprovalError("External email approval body does not match verbatim Cc");
    }
    if (!expectedSubject || !text.includes(`Subject: ${expectedSubject}`)) {
      throw new ExternalEmailApprovalError("External email approval body does not match verbatim Subject");
    }
    if (!expectedBody.trim() || !text.includes(expectedBody)) {
      throw new ExternalEmailApprovalError(
        "External email approval body does not contain the complete word-for-word outbound email body",
      );
    }
  }
}

/** The subject with a leading ACTION_REQUIRED (any number of them) taken off. Pure. */
export function withoutActionRequired(subject: string): string {
  let s = subject;
  while (s.startsWith(ACTION_REQUIRED) || s.startsWith(EXTERNAL_EMAIL_APPROVAL_PREFIX)) {
    if (s.startsWith(ACTION_REQUIRED)) s = s.slice(ACTION_REQUIRED.length).trimStart();
    else s = s.slice(EXTERNAL_EMAIL_APPROVAL_PREFIX.length).trimStart();
  }
  return s;
}

export function execSubject(employee: string, what: string): string {
  const head = `${employee}: `;
  const room = SUBJECT_MAX - head.length;
  // THE PREFIX ONCE, WHATEVER THE TITLE CARRIES (27 Sep 2026). A card raised from a reply to one of
  // Porter's own emails had "Porter: …" in its subject, and the RECEIVED went out as "Porter: Porter:
  // Got it". A `what` that already starts with this employee's prefix is not prefixed again.
  let tail = oneLine(what);
  const action = tail.startsWith(ACTION_REQUIRED);
  const lead = action ? ACTION_REQUIRED + head : head;
  for (;;) {
    const next = withoutActionRequired(tail);
    const bare = next.startsWith(head) ? next.slice(head.length).trimStart() : next;
    if (bare === tail) break;
    tail = bare;
  }
  if (tail.length <= room) return lead + tail;
  // NEVER MID-WORD (9 Oct 2026): a long title is cut at the last whole word that fits, then "…".
  const limit = Math.max(0, room - 1);
  const space = tail.slice(0, limit + 1).lastIndexOf(" ");
  const cut = space >= Math.floor(limit / 2) ? tail.slice(0, space) : tail.slice(0, limit);
  return `${lead}${cut.replace(/[\s,;:—–-]+$/, "")}…`;
}

/**
 * Keep the details readable in a plain-text client: any run of more than eight non-blank lines
 * with no bullet or label in it gets a blank line after the eighth, so the rule below holds by
 * construction and a hard-wrapped paragraph never arrives as a block.
 */
function breakProseRuns(text: string): string {
  const out: string[] = [];
  let run = 0;
  for (const raw of text.split("\n")) {
    const line = raw.replace(/\s+$/, "");
    if (line.trim() === "") {
      run = 0;
      out.push("");
      continue;
    }
    if (isBulletOrLabel(line)) run = 0;
    else run += 1;
    out.push(line);
    if (run >= PROSE_RUN_MAX) {
      out.push("");
      run = 0;
    }
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

export function isBullet(line: string): boolean {
  return /^\s*(?:[•·\-*]|\d+[.)])\s+/.test(line);
}

export function isLabel(line: string): boolean {
  const t = line.trim();
  return /^\*\*[^*]+\*\*:?$/.test(t) || /^#{1,6}\s+\S/.test(t) || t === DETAILS_RULE || /^\*\*TL;DR:\*\*/.test(t);
}

export function isBulletOrLabel(line: string): boolean {
  return isBullet(line) || isLabel(line);
}

/*
 * A SECTION CUT SHORT IS WRITTEN IN FULL UNDER THE DETAILS (partner tail, 18 Nov 2026, wc_d4b961bc). The cut line says
 * "… and N more, under Details below"; only a caller that wrote those lines itself (partnerUnderstood) had them there.
 * Porter's GA4 preview listed 5 of Scooter's 9 answered asks, promised 4 more under Details, and had no Details at all.
 * The renderer now writes every cut bullet there itself, unless the caller already did ("<label>, continued").
 */
function overflowOf(sections: readonly ExecEmailSection[], callerDetails: string): string {
  return normaliseSections(sections, false)
    .filter((s) => s.bullets.length > SECTION_MAX_LINES && !callerDetails.includes(`${s.label}, continued`))
    .map((s) => [`**${s.label}, continued**`, ...s.bullets.slice(SECTION_MAX_LINES - 1).map((b) => `${BULLET} ${b}`)].join("\n"))
    .join("\n\n");
}

function normaliseSections(sections: readonly ExecEmailSection[], cut = true): ExecEmailSection[] {
  return sections
    .map((s) => ({
      label: oneLine(s.label).replace(/^\*+|\*+$/g, "").replace(/:$/, ""),
      bullets: s.bullets.map(oneLine).filter(Boolean).map((b) => boldNumbers(b.replace(/^(?:[•·\-*]|\d+[.)])\s+/, ""))),
    }))
    .filter((s) => s.label && s.bullets.length > 0)
    .map((s) => {
      if (!cut || s.bullets.length <= SECTION_MAX_LINES) return s;
      const shown = s.bullets.slice(0, SECTION_MAX_LINES - 1);
      return { ...s, bullets: [...shown, `… and **${s.bullets.length - shown.length}** more, under ${DETAILS_RULE.replace(/—/g, "").trim()} below.`] };
    });
}

// ── Text ─────────────────────────────────────────────────────────────────────

/** What makes a laid-out email unfit to send: an empty part, an over-long subject, markdown stars, an /api/ address. */
export function laidOutProblems(e: RenderedExecEmail): string[] {
  const v: string[] = [];
  const maxLen = e.subject.startsWith(EXTERNAL_EMAIL_APPROVAL_PREFIX) ? 140 : 100;
  if (!e.subject.trim() || e.subject.length > maxLen || /[\r\n]/.test(e.subject)) v.push(`the subject is empty, over ${maxLen} characters or on two lines`);
  if (!e.text.trim() || !e.html.trim()) v.push("a part is empty");
  if (/\*\*|TL;DR/.test(e.text)) v.push("markdown stars or a TL;DR in the plain text");
  // Our own unsubscribe line rides in the verbatim copy of an email waiting for a yes; no other /api/ address does.
  if (/\/api\/(?!tlc-pitch\/samples\/)/.test(stripUnsubscribeLines(e.text))) v.push("an /api/ address in the text");
  return v;
}

export function renderExecEmail(input: ExecEmailInput): RenderedExecEmail {
  if (input.laidOut) return input.laidOut;
  const spendLine = (input.chiefSpendSummary ?? "").trim();
  const learnLines = (input.weeklyLearnLines ?? []).map((l) => l.trim()).filter(Boolean).slice(0, SECTION_MAX_LINES);
  const runLog = (input.runLogLines ?? []).map((l) => l.trim()).filter(Boolean).slice(0, SECTION_MAX_LINES);
  const rawSections = [
    ...input.sections,
    ...(runLog.length ? [{ label: "Runs, cost and time saved (24h)", bullets: runLog }] : spendLine ? [{ label: "Chief activity (24h)", bullets: [spendLine] }] : []),
    ...(learnLines.length ? [{ label: "Weekly learn", bullets: learnLines }] : []),
  ];
  const sections = normaliseSections(rawSections);
  const said = boldNumbers(oneLine(input.tldr).replace(/^\**\s*TL;DR:?\**\s*/i, ""));
  const tldr = input.ask ? `${actionAskLine(input.ask)} ${said}` : said;
  const overflow = overflowOf(rawSections, input.details ?? "");
  const joined = [overflow, input.details ?? ""].filter((d) => d.trim()).join("\n\n");
  const details = joined ? breakProseRuns(joined) : "";
  const footer = execFooter(input.employee, input.routedBy);

  const tldrBullets = (input.tldrBullets ?? []).map((b) => oneLine(b)).filter(Boolean);
  const text = [
    `**TL;DR:** ${tldr}`,
    ...tldrBullets.map((b) => `${BULLET} ${b}`),
    "",
    ...sections.flatMap((s) => [`**${s.label}**`, ...s.bullets.map((b) => `${BULLET} ${b}`), ""]),
    ...(details ? [DETAILS_RULE, "", details, ""] : []),
    footer,
  ]
    .join("\n")
    .replace(/\n{3,}/g, "\n\n");

  return {
    subject: execSubject(input.employee, input.ask && !oneLine(input.what).startsWith(ACTION_REQUIRED) ? `${ACTION_REQUIRED}${input.what}` : input.what),
    text,
    html: renderHtml({ tldr, tldrBullets, sections, details, footer }),
  };
}

// ── HTML ─────────────────────────────────────────────────────────────────────

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Escaped text with **bold** and bare URLs turned into markup. Nothing else is interpreted. */
export function inlineHtml(s: string): string {
  return escapeHtml(s)
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(https?:\/\/[^\s<)"']+)/g, (u) => `<a href="${u}" style="color:#1a1a1a">${u}</a>`);
}

/**
 * The details block, lightly structured: headings, bullets, paragraphs. Brand-neutral, dark on
 * light, no images — it is an email, not a page.
 */
function detailsHtml(details: string): string {
  const out: string[] = [];
  let list: string[] = [];
  let para: string[] = [];
  const flushList = () => {
    if (list.length) out.push(`<ul style="margin:0 0 12px 18px;padding:0">${list.map((l) => `<li style="margin:2px 0">${l}</li>`).join("")}</ul>`);
    list = [];
  };
  const flushPara = () => {
    if (para.length) out.push(`<p style="margin:0 0 12px">${para.join("<br>")}</p>`);
    para = [];
  };
  for (const line of details.split("\n")) {
    const t = line.trim();
    if (t === "") {
      flushList();
      flushPara();
      continue;
    }
    const heading = t.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      flushList();
      flushPara();
      const level = Math.min(heading[1]!.length + 2, 5);
      out.push(`<h${level} style="margin:16px 0 6px;font-size:${level === 3 ? 16 : 14}px">${inlineHtml(heading[2]!)}</h${level}>`);
      continue;
    }
    if (isBullet(t)) {
      flushPara();
      list.push(inlineHtml(t.replace(/^(?:[•·\-*]|\d+[.)])\s+/, "")));
      continue;
    }
    if (/^\*\*[^*]+\*\*:?$/.test(t)) {
      flushList();
      flushPara();
      out.push(`<p style="margin:12px 0 4px"><strong>${escapeHtml(t.replace(/^\*\*|\*\*:?$/g, ""))}</strong></p>`);
      continue;
    }
    flushList();
    para.push(inlineHtml(t));
  }
  flushList();
  flushPara();
  return out.join("\n");
}

function renderHtml(parts: { tldr: string; tldrBullets: readonly string[]; sections: ExecEmailSection[]; details: string; footer: string }): string {
  const body = [
    `<p style="margin:0 0 ${parts.tldrBullets.length ? 4 : 16}px"><strong>TL;DR:</strong> ${inlineHtml(parts.tldr)}</p>`,
    ...(parts.tldrBullets.length ? [`<ul style="margin:0 0 16px 18px;padding:0">${parts.tldrBullets.map((b) => `<li style="margin:2px 0">${inlineHtml(b)}</li>`).join("")}</ul>`] : []),
    ...parts.sections.map(
      (s) =>
        `<p style="margin:14px 0 4px"><strong>${escapeHtml(s.label)}</strong></p>` +
        `<ul style="margin:0 0 0 18px;padding:0">${s.bullets.map((b) => `<li style="margin:2px 0">${inlineHtml(b)}</li>`).join("")}</ul>`,
    ),
    ...(parts.details
      ? [`<hr style="border:0;border-top:1px solid #d9d9d9;margin:20px 0">`, `<p style="margin:0 0 12px;color:#555;font-size:13px">${escapeHtml(DETAILS_RULE)}</p>`, detailsHtml(parts.details)]
      : []),
    `<hr style="border:0;border-top:1px solid #d9d9d9;margin:20px 0">`,
    `<p style="margin:0;color:#555;font-size:13px">${inlineHtml(parts.footer)}</p>`,
  ].join("\n");
  return (
    `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;font-size:15px;line-height:1.45;color:#1a1a1a;background:#ffffff;max-width:640px;padding:16px">` +
    body +
    `</div>`
  );
}

// ── The rules, checked ───────────────────────────────────────────────────────

/**
 * Every way a rendered email can break the format, in words. Empty means it conforms. Run on the
 * OUTPUT of `renderExecEmail` — and on anything else that claims to be one, which is how the
 * self-test proves the lint still bites.
 */
export function lintExecEmail(fullSubject: string, text: string, employee?: string): string[] {
  const v: string[] = [];
  // The ACTION REQUIRED flag sits in front of the shape; the shape and its cap are read after it.
  const subject = withoutActionRequired(fullSubject);
  if (subject.length > SUBJECT_MAX) v.push(`subject is ${subject.length} characters; the limit is ${SUBJECT_MAX}`);
  if (!/^[A-Z][A-Za-z]+: \S/.test(subject)) v.push(`subject does not read "<Employee>: <what it is>": "${subject.slice(0, 40)}"`);
  if (employee && !subject.startsWith(`${employee}: `)) v.push(`subject does not start with "${employee}: "`);

  const lines = text.split("\n");
  const first = lines.find((l) => l.trim() !== "") ?? "";
  if (!/^\*{0,2}TL;DR:\*{0,2}\s+\S/.test(first.trim())) v.push("the first line is not a TL;DR");

  const ruleAt = lines.findIndex((l) => l.trim() === DETAILS_RULE);
  const top = ruleAt === -1 ? lines : lines.slice(0, ruleAt);
  const footerLine = lines.slice().reverse().find((l) => l.trim() !== "") ?? "";
  const topWithoutFooter = ruleAt === -1 ? top.filter((l) => l !== footerLine) : top;

  const labels = topWithoutFooter.filter((l) => /^\*\*[^*]+\*\*:?$/.test(l.trim()));
  if (labels.length < 2) v.push(`only ${labels.length} labelled section(s) above the details; the format has at least two (What you asked / What I did / What I found / Your call)`);

  // Above the rule: nothing but the TL;DR, labels, bullets and blank lines.
  for (const l of topWithoutFooter) {
    const t = l.trim();
    if (t === "" || /^\*{0,2}TL;DR:/.test(t) || isBulletOrLabel(t)) continue;
    v.push(`a line above the details is neither a label nor a bullet: "${t.slice(0, 60)}"`);
    break;
  }

  // No section over six lines.
  let section: string | null = null;
  let count = 0;
  for (const l of topWithoutFooter) {
    const t = l.trim();
    if (/^\*\*[^*]+\*\*:?$/.test(t)) {
      section = t;
      count = 0;
    } else if (t !== "" && section) {
      count += 1;
      if (count > SECTION_MAX_LINES) {
        v.push(`section ${section} runs past ${SECTION_MAX_LINES} lines`);
        section = null;
      }
    }
  }

  // No wall of prose anywhere.
  let run = 0;
  for (const l of lines) {
    const t = l.trim();
    if (t === "") { run = 0; continue; }
    run = isBulletOrLabel(t) ? 0 : run + 1;
    if (run > PROSE_RUN_MAX) {
      v.push(`a wall of prose: more than ${PROSE_RUN_MAX} consecutive lines without a bullet or label`);
      break;
    }
  }

  if (!footerLine.includes(INTAKE_MAILBOX) || !/^—\s*\S/.test(footerLine.trim())) v.push("the last line is not the employee's footer naming os@joinwestpeek.com");
  if (employee && !footerLine.includes(employee)) v.push(`the footer does not name ${employee}`);
  return v;
}

/**
 * Free text into bullets: one per sentence or line, for a finding an employee wrote as prose.
 * Used by the senders that carry a model's own words, so the summary is bullets even when the
 * source was a paragraph. The full text still goes under the details.
 */
export function bulletsFrom(text: string, max = 10): string[] {
  const pieces = text
    .split(/\n+/)
    .flatMap((l) => l.replace(/^(?:[•·\-*]|\d+[.)])\s+/, "").split(/(?<=[.!?])\s+(?=[A-Z"“(])/))
    .map(oneLine)
    .filter((p) => p.length > 1);
  return pieces.slice(0, max);
}
