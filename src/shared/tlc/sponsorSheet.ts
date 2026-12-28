/**
 * The one-page sheet: the lock that ties it to the agreement, the checks on what it says, and its page.
 * The words come from the private database (tlc_words, slot SHEET); nothing here writes a sentence.
 */
import { BRAND_MAILING_ADDRESS } from "./brandFooter";
import { sponsorshipAgreement } from "./learningClub";
import { SHEET_LOCK_REASON, SHEET_PINS } from "./sheetPins";

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The clauses the sheet rests on: payment (4), who sees attendees (6) and refunds (7). */
export function agreementClauses(agreement: string): string {
  return agreement.split("\n").filter((l) => /^[467]\. /.test(l)).join("\n");
}

const currentAgreement = (): string =>
  sponsorshipAgreement({ brand: "", topic: "", eventDate: "", cashUsd: 0, inKind: null, deliverables: null });

/** The same clauses of today's agreement, as the only terms an answer may state. */
export const agreementTerms = (): string => agreementClauses(currentAgreement());

/**
 * Null while the agreement and the stored words say the same thing; otherwise why it is held. Pass the
 * sheet, the refund answer, or both: whichever is about to go.
 */
export async function sheetLockRefusal(words: { sheet?: string | null; refundAnswer?: string | null }, agreement: string = currentAgreement()): Promise<string | null> {
  if ((await sha256Hex(agreementClauses(agreement))) !== SHEET_PINS.agreement) return SHEET_LOCK_REASON;
  if (typeof words.sheet === "string") {
    const hashes = await Promise.all(words.sheet.split("\n").map((l) => sha256Hex(l.trim())));
    if (!hashes.includes(SHEET_PINS.protected) || !hashes.includes(SHEET_PINS.pay)) return SHEET_LOCK_REASON;
  }
  if (typeof words.refundAnswer === "string" && (await sha256Hex(words.refundAnswer.trim())) !== SHEET_PINS.refundAnswer) return SHEET_LOCK_REASON;
  return null;
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export const namesIt = (text: string, name: string): boolean => new RegExp(`(^|[^A-Za-z0-9])${escapeRe(name)}($|[^A-Za-z0-9])`).test(text);

/** Every dollar figure on the page, in dollars. */
export function dollarFigures(text: string): number[] {
  return [...text.matchAll(/\$\s?(\d[\d,]*(?:\.\d+)?)([kKmM](?![A-Za-z]))?/g)].map((m) => {
    const unit = (m[2] ?? "").toLowerCase();
    return Number(m[1]!.replace(/,/g, "")) * (unit === "k" ? 1_000 : unit === "m" ? 1_000_000 : 1);
  });
}

export interface SheetFacts {
  brand: string;
  priceUsd: number | null;
  /** Every other brand the plan writes to: none of them may be on this brand's page. */
  otherBrands: readonly string[];
  /** The "Have you done this before?" answer: it is only ever sent when they ask. */
  doneBeforeAnswer: string | null;
}

/**
 * Why this page may not be made. These read a finished page for things that must never be on it; they
 * never decide what a person meant.
 */
export function sheetRefusal(sheet: string, facts: SheetFacts): string | null {
  const lines = sheet.split("\n").map((l) => l.trim());
  const named = `For ${facts.brand}`;
  if (!lines.includes(named)) return `the sheet is not headed "${named}"`;
  const others = facts.otherBrands.filter((b) => b.trim() && b !== facts.brand && !namesIt(facts.brand, b));
  const wrong = others.find((b) => namesIt(sheet, b));
  if (wrong) return `the sheet for ${facts.brand} names ${wrong}`;
  if (lines.some((l) => l !== named && /\binsur/i.test(l))) return "the sheet makes an insurance claim";
  if (sheet.includes(BRAND_MAILING_ADDRESS) || /\b[A-Z]{2} \d{5}\b/.test(sheet)) return "the sheet carries a postal address";
  if (lines.some((l) => /^- have you done this/i.test(l)) || (facts.doneBeforeAnswer?.trim() && sheet.includes(facts.doneBeforeAnswer.trim())))
    return "the sheet answers a question nobody asked (have you done this before)";
  if (facts.priceUsd === null) return "no price is on file to check the sheet against";
  const figures = dollarFigures(sheet);
  if (figures.length === 0) return "the sheet has no price";
  if (figures.some((f) => f !== facts.priceUsd)) return "the sheet shows a price that is not the price on file";
  return null;
}

const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export const sheetFileName = (brand: string): string =>
  `West-Peek-Sponsor-Sheet-${brand.normalize("NFKD").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "brand"}.pdf`;

export const ONE_PAGER_PREFIX = "West-Peek-Sponsor-Sheet-";
export const isOnePager = (name: string): boolean => name.startsWith(ONE_PAGER_PREFIX);

/**
 * The page. The first block is the title and who it is for; after that a block is a heading line with its
 * "- " points, or a paragraph; a label like "The evening." opening a paragraph is set in bold.
 */
export function sheetHtml(sheet: string): string {
  const blocks = sheet.trim().split(/\n\s*\n/).map((b) => b.split("\n").map((l) => l.trim()).filter(Boolean));
  const [head = [], ...rest] = blocks;
  const list = (items: string[]) => `<ul>${items.map((l) => `<li>${esc(l.slice(2)).replace(/^([^?]{3,70}\?)/, "<b>$1</b>")}</li>`).join("")}</ul>`;
  const block = (lines: string[], last: boolean): string => {
    if (last) return `<div class="sign">${lines.map(esc).join("<br>")}</div>`;
    const points = lines.filter((l) => l.startsWith("- "));
    const prose = lines.filter((l) => !l.startsWith("- "));
    if (points.length) return `${prose.map((l) => `<h2>${esc(l)}</h2>`).join("")}${list(points)}`;
    return `<p>${esc(lines.join(" ")).replace(/^((?:The )[^.]{2,30}\.)/, "<b>$1</b>")}</p>`;
  };
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(head[0] ?? "Sponsor sheet")}</title><style>
@page{size:letter;margin:.5in}body{margin:0;font:11.5px/1.42 "Helvetica Neue",Arial,sans-serif;color:#1d2230;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.band{background:#14233a;color:#f4efe4;padding:14px 20px;border-bottom:4px solid #c9a24a}.band h1{margin:0;font:600 19px Georgia,serif;letter-spacing:.02em}.band div{margin-top:4px;color:#c9a24a;font-size:13px}
p{margin:10px 0 0}h2{margin:12px 0 4px;font:600 13.5px Georgia,serif;color:#14233a;border-bottom:1px solid #c9a24a;padding-bottom:2px}
ul{margin:0;padding-left:15px}li{margin:0 0 2.5px}.sign{margin-top:12px}
</style></head><body><div class="band"><h1>${esc(head[0] ?? "")}</h1><div>${head.slice(1).map(esc).join("<br>")}</div></div>${rest.map((b, i) => block(b, i === rest.length - 1)).join("")}</body></html>`;
}
