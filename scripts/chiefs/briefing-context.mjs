/**
 * WHAT THE WRITER KNOWS ABOUT WEST PEEK (on-demand briefings, 21 Dec 2026, panel decision 6).
 * Read on the Mac from the two West Peek brains (the community and the fund), only their Company, Priorities and Voice
 * sections, with every confidential span removed. It goes to the writer's own no-tools seat (Claude or Codex) and to NO
 * other step: the web-research task is built from topic, window and sources only (briefingRules.buildResearchTask), and
 * tests/briefingPipeline.test.ts proves the research task never carries a word of this. Fail closed: a line that could be
 * fund economics, an LP, money or offer language is dropped, and a brain that cannot be read gives null (the briefing is
 * then refused by name, never written without it).
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { withoutPrivateSpans } from "../lib/brain-facts.mjs";
import { OFFER_PATTERNS } from "../../src/shared/briefings/briefingRules.mjs";
import { lpMarkerIn } from "../../src/shared/ai/lpFence.mjs";

export const CONTEXT_BRAINS = Object.freeze(["west-peek.md", "west-peek-ventures.md"]);
export const CONTEXT_SECTIONS = Object.freeze(["Priorities", "Voice", "Company"]);
export const CONTEXT_MAX_CHARS = 6000;
const PER_BRAIN = 3000;
const PER_LINE = 350;
const MIN_CHARS = 300;

// A line that states money, a brokerage or Boss OS matter,, a stake, a terms word, a fund by its number or a limited partner is never handed on.
const DROP = /\$\s?\d|\b\d[\d,.]*\s?(?:m|mm|k|bn|million|billion|thousand)\b|\d\s?%|\bfund\s+i\b|\bLPs?\b|\blimited\s+partners?\b|\bcarry\b|\bcarried\b|\bmanagement\s+fee|\bcommitments?\b|\bfirst\s+close\b|\bvintage\b|\bMOIC\b|\bIRR\b|brokerage|boss\s*os|\bspry\b|secondaries\s+desk/i;
const EMPTY_LABEL = /^[-*]?\s*\*\*[^*]+:\*\*\s*(?:\(.*\))?\s*$/;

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
        const text = line.trim();
        if (!text || text.includes("[MISSING]") || EMPTY_LABEL.test(text)) continue;
        if (DROP.test(text) || OFFER_PATTERNS.some((p) => p.test(text)) || lpMarkerIn([text])) continue;
        kept.push(`${name}: ${text.replace(/^[-*]\s*/, "")}`.slice(0, PER_LINE));
      }
    }
    if (kept.length) parts.push(`${label}\n${kept.join("\n")}`.slice(0, PER_BRAIN));
  }
  const joined = parts.join("\n\n");
  if (joined.length < MIN_CHARS) return null;
  return joined.slice(0, CONTEXT_MAX_CHARS);
}

/** The Mac read. Null when a brain file is not there (the pipeline then fails by name). */
export function readBriefingContext(dir = path.join(homedir(), "Brains")) {
  try {
    return briefingContextFrom(CONTEXT_BRAINS.map((f) => [f === "west-peek.md" ? "THE COMMUNITY" : "THE FUND (internal)", readFileSync(path.join(dir, f), "utf8")]));
  } catch {
    return null;
  }
}
