/**
 * A PICKED ROOM FILLS LOCK (owner, 16 Dec 2026: "parker and his rooms needs to work with the system we built"). Parker's
 * rooms were emailed to her and stored on the club (`tlc_event.booking_pack_json`), and Lock still wanted the venue typed
 * by hand. These are the rooms she can pick on the club's card: the pilot's free rooms, and a sponsored club's donated
 * venue leads and paid venues. Picking one fills the venue name and, when Parker found it, the address; she still
 * checks both, and types the confirmed date and the RSVP link herself, before Lock. PURE: reads the stored JSON only.
 */
export interface RoomChoice {
  name: string;
  /** The street address Parker read off the room's page, when he found one. */
  address: string | null;
  url: string;
  /** What she weighs: what is free and what is not, or the price and the book-by date. */
  note: string;
}

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const https = (v: unknown): string | null => (typeof v === "string" && /^https?:\/\/\S+$/ /* MUTATION 7: plain http rooms offered */.test(v.trim()) ? v.trim() : null);

/** The rooms on a club's stored booking pack, in the order Parker listed them; nothing for a pack with none or bad JSON. */
export function roomChoices(bookingPackJson: string | null | undefined): RoomChoice[] {
  let raw: unknown;
  try {
    raw = JSON.parse(bookingPackJson ?? "null");
  } catch {
    return [];
  }
  if (!raw || typeof raw !== "object") return [];
  const out: RoomChoice[] = [];
  const add = (r: Record<string, unknown>, note: string): void => {
    const name = text(r.name);
    const url = https(r.url);
    if (!name || !url || out.some((o) => o.name === name)) return;
    out.push({ name, address: text(r.address) || null, url, note });
  };
  const rooms = (raw as { rooms?: unknown }).rooms;
  if (Array.isArray(rooms)) {
    for (const r of rooms as Array<Record<string, unknown>>) {
      if (r && typeof r === "object") add(r, `Free: ${text(r.free) || "not stated"}. Not free: ${text(r.not) || "not stated"}.`);
    }
  }
  const pack = (raw as { pack?: { donatedVenueLeads?: unknown; paidVenues?: unknown } }).pack;
  const lists: Array<[unknown, string]> = [[pack?.donatedVenueLeads, "Donated venue lead"], [pack?.paidVenues, "Paid venue"]];
  for (const [list, kind] of lists) {
    if (!Array.isArray(list)) continue;
    for (const r of list as Array<Record<string, unknown>>) {
      if (!r || typeof r !== "object") continue;
      const price = typeof r.priceUsd === "number" && Number.isFinite(r.priceUsd) ? `$${r.priceUsd.toLocaleString("en-US")}` : "price not stated";
      add(r, `${kind}, ${price}${text(r.bookBy) ? `, book by ${text(r.bookBy)}` : ""}.`);
    }
  }
  return out;
}
