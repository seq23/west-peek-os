/**
 * MISSING MATERIALS — ONE LIST, ONE RENDERER, EVERY EMPLOYEE (23 Sep 2026, migration 0237).
 *
 * Her question: "is he going to send me a list of missing materials and ask me to upload them?"
 * Until today, no: Porter's plan named placeholders and never asked for the files, and no other
 * employee had anywhere to say "I need the logo". Now every card carries one list,
 * `work_card.missing_materials_json` (what is needed, and where it goes), written by whichever run
 * found the gap and rendered HERE into every email the requester gets about the card:
 *
 *   ASK    a question or a plan waiting on them: "Missing materials" — each item, where it goes,
 *          and how to send it (the Drive folder, or attached to a reply).
 *   STILL  a preview or a finished piece of work: "Still missing" — what shipped without it.
 *
 * PURE, like the rest of shared/work: the list is stored once and read the same way every time.
 */

export interface MissingMaterial {
  /** The thing: "the Sengo logo (SVG or PNG)", "Q3 fund letter PDF". */
  item: string;
  /** Where it goes: "the portfolio grid on the ventures site", "the LP update's appendix". */
  where: string;
}

/** How to send it. One sentence, the same everywhere, so a partner learns it once. */
export const HOW_TO_SEND_MATERIALS = "Add it to the Drive folder, or attach it to your reply to this email — I pick it up on the next run.";

/** Read a stored or reported list strictly: an entry without an item is dropped; a missing `where` says so. */
export function readMissingMaterials(v: unknown): MissingMaterial[] {
  let raw: unknown = v;
  if (typeof v === "string") {
    try {
      raw = JSON.parse(v);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(raw)) return [];
  const out: MissingMaterial[] = [];
  for (const e of raw) {
    if (typeof e === "string" && e.trim()) out.push({ item: e.trim().slice(0, 300), where: "where the work needs it" });
    else if (e && typeof e === "object") {
      const item = String((e as { item?: unknown }).item ?? "").trim();
      const where = String((e as { where?: unknown }).where ?? "").trim();
      if (item) out.push({ item: item.slice(0, 300), where: (where || "where the work needs it").slice(0, 300) });
    }
  }
  return out.slice(0, 40);
}

/** One wording for comparing: case, curly quotes, the kind of dash and spacing set aside. Every other mark is part of a
 *  name: "hero-mobile.png" and "hero_mobile.png" are two files. */
const plain = (t: string): string =>
  t.toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\u2012-\u2015\u2212]/g, "-").replace(/\s+/g, " ").trim();

/**
 * THE ITEM A BUILDER MEANT (1 Jan 2027). The prompt shows each item as "item — where" (`missingBeforeBlock`, which cuts
 * the two at 200 and 160 characters) and asks for it back word for word, so a builder can return that whole line as the
 * item. It is the same item: read as new, the original counted as dropped, was put back, and the email asked for one
 * file twice. Null when `item` is no known item. Pure.
 */
export function knownMissing(item: string, known: readonly MissingMaterial[]): MissingMaterial | null {
  const said = plain(item);
  // A stored item is cut at 300 (`readMissingMaterials`), so the line it came from is compared cut there too.
  const lines = (k: MissingMaterial) => [`${k.item} — ${k.where}`, `${k.item.slice(0, 200)} — ${k.where.slice(0, 160)}`].map((l) => plain(l.slice(0, 300)));
  // The whole line first: a list that already holds the item twice has the long copy under its own name too.
  return known.find((k) => lines(k).includes(said)) ?? known.find((k) => plain(k.item) === said) ?? null;
}

/** The list with every item as it was first listed, each once. The same item for two places stays two. Pure. */
export function eachMissingOnce(items: readonly MissingMaterial[], known: readonly MissingMaterial[] = []): MissingMaterial[] {
  const all = [...known, ...items];
  const out = new Map<string, MissingMaterial>();
  for (const m of items) {
    const first = knownMissing(m.item, all) ?? m;
    // Its own name: the place it gave stands. The whole line as the name: the place is already in the line.
    const one = plain(first.item) === plain(m.item) ? { item: first.item, where: m.where } : first;
    const key = `${plain(one.item)}|${plain(one.where)}`;
    if (!out.has(key)) out.set(key, one);
  }
  return [...out.values()];
}

/** The email section. Null when nothing is missing, so a card without a gap renders exactly as before. */
export function missingMaterialsSection(items: readonly MissingMaterial[], stage: "ASK" | "STILL"): { label: string; bullets: string[] } | null {
  if (items.length === 0) return null;
  // The first ask too: a plan that lists an item twice asks for it once.
  const visible = eachMissingOnce(items);
  return {
    label: stage === "ASK" ? "Missing materials — please send these" : "Still missing",
    bullets: [
      // Plain bullets: the email renderer bullets them, and strips a leading number anyway.
      ...visible.map((m) => `${m.item} — for ${m.where}`),
      stage === "ASK" ? HOW_TO_SEND_MATERIALS : `These went out as marked placeholders. ${HOW_TO_SEND_MATERIALS}`,
    ],
  };
}

/** The same section as plain lines, for a prompt or a card's text. */
export function missingMaterialsText(items: readonly MissingMaterial[], stage: "ASK" | "STILL"): string {
  const s = missingMaterialsSection(items, stage);
  return s ? [`${s.label.toUpperCase()}:`, ...s.bullets].join("\n") : "";
}
