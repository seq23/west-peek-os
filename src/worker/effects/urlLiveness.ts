import { guardFeedUrl } from "./feedClient";

/**
 * Does a cited page answer? (15 Sep 2026)
 *
 * WHY THIS EXISTS. Walker's West Peek Productions research returns organisations, writers and
 * pages from a search-grounded model. The model's citations are URLs it read, and that is the whole
 * value of it over a remembered answer — but a URL that has since moved, or that the model
 * transcribed wrongly, would still reach Scooter's inbox as a lead. This asks each cited page for
 * its status before the entry is kept. Nothing else: no body is read, so nothing is parsed (CPU)
 * and nothing on the page can reach a prompt (injection).
 *
 * READ-ONLY BY CONSTRUCTION — a GET with the body discarded, https only, the same host guard as
 * feed acquisition (loopback, RFC1918, link-local and metadata addresses are never fetched), and a
 * short timeout. It carries nothing out: no headers beyond a User-Agent, no body, no firm data.
 */
export const LIVENESS_TIMEOUT_MS = 8_000;

export async function urlIsLive(url: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const guard = guardFeedUrl(url);
  if (!guard.ok) return false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LIVENESS_TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, {
      method: "GET",
      redirect: "follow",
      signal: controller.signal,
      headers: { "user-agent": "WestPeekOS/1.0 (+https://os.joinwestpeek.com)" },
    });
    // The body is never read: a status is enough to know the page exists, and reading it is CPU.
    try { await res.body?.cancel(); } catch { /* a body that will not cancel is still a status */ }
    return res.status < 400;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * DOES A CITED LINK STAND? For the trend story (1 Jan 2027: a link check counted 2 of 9 pages dead although
 * all open from a Mac). A site that turns an automated visitor away (401, 403, 405, 429, a bot challenge) has
 * not said the page is missing, so that is `refused`, not `dead`. Everything else `urlIsLive` fails stays dead.
 */
const REFUSED_STATUSES: ReadonlySet<number> = new Set([401, 403, 405, 429]);

export interface LinkCheck {
  dead: boolean;
  /** The site turned the automated read away; the page was not opened. */
  refused: boolean;
  /** Null when nothing answered, or no status is known. */
  status: number | null;
}

export async function checkLink(url: string, fetchImpl: typeof fetch = fetch): Promise<LinkCheck> {
  const guard = guardFeedUrl(url);
  if (!guard.ok) return { dead: true, refused: false, status: null };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LIVENESS_TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, {
      method: "GET",
      redirect: "follow",
      signal: controller.signal,
      headers: { "user-agent": "WestPeekOS/1.0 (+https://os.joinwestpeek.com)" },
    });
    try { await res.body?.cancel(); } catch { /* a body that will not cancel is still a status */ }
    // A bot challenge can answer 503; Cloudflare says so in this header.
    const refused = REFUSED_STATUSES.has(res.status) || res.headers.get("cf-mitigated") === "challenge";
    return { dead: !refused && res.status >= 400, refused, status: res.status };
  } catch {
    return { dead: true, refused: false, status: null };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * THE STATUS A PAGE ANSWERS WITH, or null when nothing answered (DNS, timeout, refused). Same
 * guard, same GET-with-the-body-discarded as `urlIsLive`; the caller decides what a status means.
 * Parker's sponsor evidence (services/roomPacket.ts) treats 401/403/405/429 as "the page exists
 * and refused an automated read" — kept, marked for a person to verify — where a liveness check
 * would drop a real corporate page behind bot protection alongside an invented one.
 */
export async function urlStatus(url: string, fetchImpl: typeof fetch = fetch): Promise<number | null> {
  const guard = guardFeedUrl(url);
  if (!guard.ok) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LIVENESS_TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, {
      method: "GET",
      redirect: "follow",
      signal: controller.signal,
      headers: { "user-agent": "WestPeekOS/1.0 (+https://os.joinwestpeek.com)" },
    });
    try { await res.body?.cancel(); } catch { /* a body that will not cancel is still a status */ }
    return res.status;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * THE FIRST 600 KB OF A PAGE, AS TEXT — enough to read an address off an author page, a masthead
 * or a contact page (15 Sep 2026: the address hunt in services/productions.ts), and a press release's media
 * contacts at the foot of a long page (25 Dec 2026: 150 KB stopped short of them). Same guard and
 * timeout as the liveness check; the body is read only up to the cap, never parsed here.
 */
export const PAGE_TEXT_BYTES = 600_000;

export async function pageTextOf(url: string, fetchImpl: typeof fetch = fetch): Promise<string | null> {
  const guard = guardFeedUrl(url);
  if (!guard.ok) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LIVENESS_TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, {
      redirect: "follow",
      signal: controller.signal,
      headers: { "user-agent": "WestPeekOS/1.0 (+https://os.joinwestpeek.com)", accept: "text/html,text/plain" },
    });
    if (!res.ok) return null;
    const reader = res.body?.getReader();
    if (!reader) return null;
    const chunks: Uint8Array[] = [];
    let got = 0;
    while (got < PAGE_TEXT_BYTES) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      chunks.push(value);
      got += value.length;
    }
    try { await reader.cancel(); } catch { /* enough was read */ }
    const merged = new Uint8Array(Math.min(got, PAGE_TEXT_BYTES));
    let at = 0;
    for (const c of chunks) {
      const room = merged.length - at;
      if (room <= 0) break;
      merged.set(c.subarray(0, Math.min(c.length, room)), at);
      at += Math.min(c.length, room);
    }
    return new TextDecoder("utf-8", { fatal: false }).decode(merged);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
