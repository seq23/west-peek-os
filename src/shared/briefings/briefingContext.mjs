/**
 * WHAT THE WRITER KNOWS ABOUT WEST PEEK, the pure part (on-demand briefings, 21 Dec 2026, panel decision 6).
 * Only the Company, Priorities and Voice sections of a brain, with every confidential span removed. Used in two places:
 * on the Mac (scripts/chiefs/briefing-context.mjs, both brains) and in the Worker (services/briefings.ts, op "context",
 * the community brain only: Boss OS refuses the fund brain to another system on purpose), because a chief's session
 * runs on a GitHub runner that has no brains. Fail closed: a line that could be fund economics, money or offer language
 * is cut clause by clause, and a brain that cannot be read gives null (the briefing is then refused by name).
 */
import { OFFER_PATTERNS } from "./briefingRules.mjs";
import { lpMarkerIn } from "../ai/lpFence.mjs";

export function withoutPrivateSpans(text) {
  let rest = String(text ?? "");
  let out = "";
  for (;;) {
    const open = /<!--\s*confidential\s*-->/i.exec(rest);
    if (!open) return out + rest;
    out += rest.slice(0, open.index);
    const after = rest.slice(open.index + open[0].length);
    const close = /<!--\s*\/\s*confidential\s*-->/i.exec(after);
    if (!close) return out;
    rest = after.slice(close.index + close[0].length);
  }
}

export const CONTEXT_SECTIONS = Object.freeze(["Company", "Priorities", "Voice"]);
export const CONTEXT_MAX_CHARS = 9000;
const PER_BRAIN = 4500;
const PER_LINE = 420;
const MIN_CHARS = 300;

// The FIELD goes, not the whole fact (expert read, 21 Dec 2026: dropping every line that named the fund left the writer nothing
// true to say about it). A bracket or clause holding any of these is cut: money, a percentage, a size, target, term or return,
// a close date, commitments, how the raise is run, brokerage or the owner's other system, a file path, address or build number.
const CUT = /\[private\]|\$\s?\d|\b\d[\d,.]*\s?(?:m|mm|k|bn|million|billion|thousand)\b|\d\s?%|\bcarry\b|\bcarried\b|\bfees?\b|\bcommitments?\b|\bfirst\s+close\b|\bvintage\b|\bterms?\b|\btarget(?:s|ed|ing)?\b|\bfund\s+(?:size|math|economics)\b|\breturns?\b|\bMOIC\b|\bIRR\b|brokerage|boss\s*os|\bspry\b|secondaries\s+desk|\btwin\b|\bshared\s+with\b|\bonly\s+when\s+s?he\b|~\/|\S@|#\d|\bbrief:|\blive\s+state\b|\bmemory\s+`/i;
// Lines that route work or list accounts and clients: true, but nothing a briefing should build on.
const NOT_A_FACT = /^(?:[-*]\s+)?\*\*(?:which business is it|social handles|lp tracker|related, not part)/i;
const EMPTY_LABEL = /^(?:\d+\.\s*|[-*]\s*)?\*\*[^*]+\*\*:?[\s().,;:]*$/;

const barred = (t) => CUT.test(t) || OFFER_PATTERNS.some((p) => p.test(t)) || Boolean(lpMarkerIn([t]));

/**
 * One brain line up to its first private or money clause, or "" when nothing true is left to say. A bracket that holds one is cut on
 * its own; anything after a cut clause goes too, because the rest of a cut sentence can mean something else.
 */
export function scrubLine(raw) {
  const label = /^(?:\d+\.\s*|[-*]\s+)?\*\*[^*]+:\*\*\s*/.exec(raw)?.[0] ?? "";
  if (CUT.test(label)) return "";
  const text = raw.slice(label.length).replace(/\s*\([^()]*\)/g, (m) => (CUT.test(m) ? "" : m)).replace(/\bFund\s+I\b/g, "the fund");
  let kept = "";
  for (const part of text.split(/(?<=[.;,])(?=\s)|(?=\s—\s)/)) {
    if (barred(part) || barred(kept + part)) break;
    kept += part;
  }
  kept = kept.trim().replace(/[;,]$/, "");
  return /[a-z]{3}/i.test(kept) ? `${label}${kept}`.replace(/\bFund\s+I\b/g, "The fund").replace(/^[-*]\s+/, "").trim() : "";
}

function sectionOf(lines, name) {
  const want = name.toLowerCase();
  const start = lines.findIndex((l) => /^##\s+/.test(l) && !/^###/.test(l) && l.replace(/^##\s+/, "").trim().toLowerCase().startsWith(want));
  if (start < 0) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) if (/^##\s+/.test(lines[i]) && !/^###/.test(lines[i])) { end = i; break; }
  return lines.slice(start + 1, end);
}

/** Pure: the context string from the two brain bodies, or null when a section is missing or too little survives. */
export function briefingContextFrom(bodies) {
  const parts = [];
  for (const [label, body] of bodies) {
    if (typeof body !== "string" || !body.trim()) return null;
    const lines = withoutPrivateSpans(body).replace(/\r/g, "").split("\n");
    const kept = [];
    for (const name of CONTEXT_SECTIONS) {
      const section = sectionOf(lines, name);
      if (!section) return null;
      for (const line of section) {
        if (/^###/.test(line)) break; // the sub-parts are pipelines, client names and how-tos, not what a reader needs
        if (line.includes("[MISSING]") || NOT_A_FACT.test(line.trim())) continue;
        const text = scrubLine(line.trim());
        if (!text || EMPTY_LABEL.test(text)) continue;
        kept.push(`${name}: ${text}`.slice(0, PER_LINE));
      }
    }
    if (kept.length) parts.push(`${label}\n${kept.join("\n")}`.slice(0, PER_BRAIN));
  }
  const joined = parts.join("\n\n");
  if (joined.length < MIN_CHARS) return null;
  return joined.slice(0, CONTEXT_MAX_CHARS);
}
