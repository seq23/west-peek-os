/**
 * OLDER PARTNER ASKS THAT STALLED (26 Dec 2026). Read only: the database is reached through `selectOnlyDb`, which takes
 * one SELECT at a time and has no way to write; GitHub and the sites are only fetched. No model is called and no word of a
 * message is read: what a reply meant comes from the reading production saved (`partner_understood.brief_json`), and a
 * reply with no saved reading is listed as "needs a read", never guessed at.
 *
 * The preview rules are production's own (`previewSendOnRecord`, `previewSentByHand`, `previewCause`, `needsPreview`,
 * `pullState`), so the list cannot disagree with the app about what was sent. Output is ids, hosts, pull request numbers,
 * states and ages: never a title, subject, message word or address.
 *
 * A read that fails is NOT READ (and the command exits 2), never an empty list and never "none".
 */
import { previewCause, previewSendOnRecord } from "../../src/worker/services/previewStamp.ts";
import { needsPreview, previewSentByHand } from "../../src/worker/services/webPropertyChange.ts";
import { pullState } from "../../src/worker/effects/githubPullState.ts";
import { PARTNER_EMAILS, partnerByEmail } from "../../src/shared/registry/partners.ts";

const OPEN_STATES = new Set(["OPEN", "IN_PROGRESS", "BLOCKED"]);

/** A value as a SQL literal. `wrangler d1 execute` takes no bound values, so anything that is not text or a number is refused. */
function literal(value) {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "string") return `'${value.replaceAll("'", "''")}'`;
  throw new Error("NAMED STOP [STALLED_ASKS_BAD_VALUE]: a bound value was neither text nor a number.");
}

/** The statement with its values written in; a `?` inside quoted text is left as it is. */
export function inline(sql, values) {
  let next = 0;
  return sql.replace(/'(?:[^']|'')*'|\?(\d+)?/g, (match, position) => (match.startsWith("'") ? match : literal(values[position ? Number(position) - 1 : next++])));
}

/** The D1 shape the production readers expect, over `query(sql) => rows`. One SELECT, or nothing. */
export function selectOnlyDb(query) {
  return {
    prepare(sql) {
      if (!/^\s*SELECT\b/i.test(sql) || sql.includes(";")) throw new Error("NAMED STOP [STALLED_ASKS_WRITE_REFUSED]: only a single SELECT runs here.");
      const statement = (values) => ({
        bind: (...bound) => statement(bound),
        first: async () => (await query(inline(sql, values)))[0] ?? null,
        all: async () => ({ results: await query(inline(sql, values)) }),
      });
      return statement([]);
    },
  };
}

/** What a page answers: its HTTP status, NO_ADDRESS when the host name does not exist, or null when it could not be asked. */
export async function pageStatus(url, fetcher = fetch) {
  try {
    const res = await fetcher(url, { signal: AbortSignal.timeout(10_000), headers: { "user-agent": "west-peek-os-stalled-asks" } });
    return res.status;
  } catch (e) {
    return e?.cause?.code === "ENOTFOUND" ? "NO_ADDRESS" : null;
  }
}

const dayText = (n) => `${n} ${n === 1 ? "day" : "days"}`;
const addressOf = (from) => (/<([^>]+)>/.exec(from ?? "")?.[1] ?? from ?? "").trim().toLowerCase();
const days = (from, now) => Math.max(0, Math.floor((now.getTime() - Date.parse(from)) / 86_400_000));
const list = (json) => {
  try {
    const value = JSON.parse(json ?? "[]");
    return Array.isArray(value) ? value.filter((v) => typeof v === "string") : [];
  } catch {
    return [];
  }
};
const prName = (url) => /github\.com\/[\w.-]+\/([\w.-]+)\/pull\/(\d+)/.exec(url)?.slice(1).join("#") ?? "pull request with an unreadable link";

/** What the saved reading says a message asked: PUT_LIVE, ASK, NOTHING or NEEDS_READ. */
export function readingOf(briefJson) {
  let brief = null;
  try {
    brief = JSON.parse(briefJson ?? "null");
  } catch {
    return { verdict: "NEEDS_READ", said: "the saved reading is unreadable" };
  }
  const decision = brief?.decision ?? null;
  const goLive = brief?.reading?.live === "go_live";
  if (decision?.kind === "approve" || decision?.landNow || goLive) {
    const said = [decision?.kind === "approve" ? "approved" : "", decision?.landNow ? "land it now" : "", goLive ? "put it live" : ""].filter(Boolean).join(", ");
    return { verdict: "PUT_LIVE", said };
  }
  if (!decision?.kind) return { verdict: "NEEDS_READ", said: "no saved reading of what it asks" };
  return decision.kind === "nothing" ? { verdict: "NOTHING", said: "asked nothing" } : { verdict: "ASK", said: `read as ${decision.kind}` };
}

const MESSAGES_SQL = `SELECT m.id, m.from_address, m.received_at, m.work_card_id, u.work_card_id AS read_card_id, u.state AS ack, u.brief_json
  FROM inbound_message m LEFT JOIN partner_understood u ON u.inbound_message_id = m.id
 WHERE ${PARTNER_EMAILS.map((_, i) => `instr(lower(m.from_address), ?${i + 1}) > 0`).join(" OR ")}
 ORDER BY m.received_at`;
const CARDS_SQL = "SELECT id, kind, state, block_reason, block_who, merged_into_card_id, requested_by_email, created_at, updated_at FROM work_card";
const WEB_SQL = `SELECT work_card_id, pr_url, property_host, changed_pages_json, check_state, check_green_at, head_sha,
  publish_ready, preview_only, land_approved_at, forced_by, merge_sha, landed_at, live_proof FROM web_property_change`;
const PARTS_SQL = "SELECT work_card_id, pr_url, property_host, changed_pages_json, merge_sha, landed_at, live_proof FROM web_property_change_part ORDER BY position";
const NOTICES_SQL = "SELECT work_card_id, kind, min(sent_at) AS sent_at FROM work_card_notice WHERE sent = 1 AND kind IN ('PREVIEW', 'DONE') GROUP BY work_card_id, kind";

/**
 * Read everything. `query(sql)` returns rows or throws; `page(url)` returns the HTTP status or null when it could not ask.
 * The returned `notRead` names every read that failed: while it is not empty the list is not complete.
 */
export async function readStalled({ query, page, token, now = new Date() }) {
  const notRead = [];
  const db = selectOnlyDb(query);
  const env = { WP_OS_DB: db };
  const rows = async (name, sql, ...values) => {
    try {
      return (await db.prepare(sql).bind(...values).all()).results;
    } catch (e) {
      notRead.push(`${name}: ${String(e?.message ?? e).split("\n")[0].slice(0, 160)}`);
      return null;
    }
  };
  const messages = await rows("partner messages", MESSAGES_SQL, ...PARTNER_EMAILS);
  const cards = await rows("work cards", CARDS_SQL);
  const webs = await rows("website changes", WEB_SQL);
  const parts = await rows("website change parts", PARTS_SQL);
  const notices = await rows("sent notices", NOTICES_SQL);
  // Every section needs the cards: with one of these unread there is no honest partial list, so there is none.
  if (!messages || !cards || !webs || !parts || !notices) return { notRead, open: null, previews: null, asks: null, now };

  const cardById = new Map(cards.map((c) => [c.id, c]));
  const webById = new Map(webs.map((w) => [w.work_card_id, w]));
  const partsOf = (id) => parts.filter((p) => p.work_card_id === id);
  const noticeAt = (id, kind) => notices.find((n) => n.work_card_id === id && n.kind === kind)?.sent_at ?? null;
  /** The card an ask ended up on, following merges. */
  const finalCard = (id) => {
    let card = cardById.get(id) ?? null;
    for (let hops = 0; card?.merged_into_card_id && hops < 20; hops++) card = cardById.get(card.merged_into_card_id) ?? card;
    return card;
  };

  const partnerMessages = messages.filter((m) => partnerByEmail(addressOf(m.from_address)));
  const partnerCards = new Map();
  for (const card of cards) {
    const partner = partnerByEmail(card.requested_by_email);
    if (partner) partnerCards.set(card.id, partner.firstName);
  }
  for (const m of partnerMessages) {
    const id = m.work_card_id ?? m.read_card_id;
    // The card the message is on, and the one it was folded into: an open card is never counted and left out.
    for (const card of [cardById.get(id), finalCard(id)]) {
      if (card && !partnerCards.has(card.id)) partnerCards.set(card.id, partnerByEmail(addressOf(m.from_address)).firstName);
    }
  }

  const prCache = new Map();
  const prState = (url) => {
    if (!prCache.has(url)) prCache.set(url, pullState(token, url).catch(() => "UNREAD"));
    return prCache.get(url);
  };
  const prUrls = (id) => {
    const own = partsOf(id).map((p) => p.pr_url).filter(Boolean);
    return own.length ? own : [webById.get(id)?.pr_url].filter(Boolean);
  };
  const prLine = async (id) => {
    const out = [];
    for (const url of prUrls(id)) {
      const state = await prState(url);
      if (state === "UNREAD") notRead.push(`${prName(url)}: GitHub did not answer`);
      out.push({ name: prName(url), state: state === "UNREAD" ? "NOT READ" : state });
    }
    return out;
  };

  const pageCache = new Map();
  const ask = (url) => (pageCache.has(url) ? pageCache.get(url) : pageCache.set(url, page(url)).get(url));

  /** What each site answers now for the changed pages (the front page when none is recorded). 200 is not proof of a change. */
  const sites = async (id) => {
    const rowsFor = partsOf(id).length ? partsOf(id) : [webById.get(id)].filter(Boolean);
    const out = [];
    for (const row of rowsFor) {
      const hosts = (row.property_host ?? "").split(",").map((h) => h.trim()).filter(Boolean);
      for (const host of hosts.slice(0, 1)) {
        const changed = list(row.changed_pages_json);
        const paths = changed.length ? changed.slice(0, 10) : ["/"];
        const statuses = [];
        for (const path of paths) statuses.push(await ask(`https://${host}${path.startsWith("/") ? path : `/${path}`}`));
        if (statuses.some((s) => s === null)) notRead.push(`${host}: the site could not be asked`);
        const tally = new Map();
        for (const s of statuses) tally.set(s ?? "NOT READ", (tally.get(s ?? "NOT READ") ?? 0) + 1);
        const answers = [...tally].map(([status, n]) => (status === "NO_ADDRESS" ? `${n} on a host name that does not exist` : `${n} answer ${status}`)).join(", ");
        out.push(`${host}: ${changed.length ? `${paths.length} of ${changed.length} changed pages` : "front page (no changed page recorded)"}, ${answers}`);
      }
    }
    return out;
  };

  // 1 · previews: every partner website change not DONE and not folded into another card, by what is on the send record.
  const previews = { ON_RECORD: [], SENT_BY_HAND: [], OLDER_BUILD_ONLY: [], NEVER_SENT: [], NO_PREVIEW_YET: [], NOT_NEEDED: [], NOT_READ: [] };
  const previewOf = new Map();
  for (const web of webs) {
    const id = web.work_card_id;
    const card = cardById.get(id);
    if (!card || card.state === "DONE" || card.merged_into_card_id || !partnerCards.has(id)) continue;
    let status;
    try {
      if (!web.pr_url || web.check_state !== "GREEN") status = "NO_PREVIEW_YET";
      else if (!needsPreview(web)) status = "NOT_NEEDED";
      else if (await previewSendOnRecord(env, id, previewCause(web), web.check_green_at)) status = "ON_RECORD";
      else if (previewSentByHand(id, web.check_green_at)) status = "SENT_BY_HAND";
      else status = noticeAt(id, "PREVIEW") ? "OLDER_BUILD_ONLY" : "NEVER_SENT";
    } catch (e) {
      notRead.push(`preview record of ${id}: ${String(e?.message ?? e).split("\n")[0].slice(0, 160)}`);
      status = "NOT_READ";
    }
    previewOf.set(id, status);
    previews[status].push({ id, cardState: card.state, age: days(card.created_at, now) });
  }

  // 2 · what each partner message asked, and whether anything followed it.
  const asks = { messages: partnerMessages.length, nothing: 0, followed: [], waiting: [], openOther: [] };
  for (const m of partnerMessages) {
    const reading = readingOf(m.brief_json);
    if (reading.verdict === "NOTHING") {
      asks.nothing++;
      continue;
    }
    const card = finalCard(m.work_card_id ?? m.read_card_id);
    const web = card ? webById.get(card.id) : null;
    const own = card ? partsOf(card.id) : [];
    const landedAt = own.length ? (own.every((p) => p.landed_at) ? own.map((p) => p.landed_at).sort().at(-1) : null) : (web?.landed_at ?? null);
    const landed = Boolean(landedAt || (own.length ? own.every((p) => p.merge_sha || p.live_proof) : web?.merge_sha || web?.live_proof));
    const closedAt = card?.state === "DONE" ? (landedAt ?? noticeAt(card.id, "DONE") ?? card.updated_at) : null;
    let follow;
    if (!card) follow = "NO_CARD";
    else if (OPEN_STATES.has(card.state)) follow = "CARD_OPEN";
    else if (card.state === "CANCELLED") follow = "CARD_CANCELLED";
    else if (web && reading.verdict === "PUT_LIVE" && !landed) follow = "CLOSED_NOT_LANDED";
    else follow = closedAt >= m.received_at ? "CLOSED_AFTER" : "SENT_AFTER_IT_CLOSED";
    const item = {
      id: m.id,
      partner: partnerByEmail(addressOf(m.from_address)).firstName,
      age: days(m.received_at, now),
      received: m.received_at.slice(0, 10),
      verdict: reading.verdict,
      said: reading.said,
      ack: m.ack ?? "none saved",
      card: card?.id ?? null,
      cardState: card?.state ?? null,
      follow,
    };
    if (follow === "CLOSED_AFTER") asks.followed.push(item);
    else if (follow === "CARD_OPEN" && reading.verdict !== "PUT_LIVE") asks.openOther.push(item);
    else {
      if (web) Object.assign(item, { prs: await prLine(card.id), sites: await sites(card.id) });
      asks.waiting.push(item);
    }
  }

  // 3 · every partner card still open, with what is true now.
  const open = [];
  for (const card of cards) {
    if (!OPEN_STATES.has(card.state) || !partnerCards.has(card.id)) continue;
    const web = webById.get(card.id) ?? null;
    const prs = web ? await prLine(card.id) : [];
    const putLive = asks.waiting.filter((a) => a.card === card.id && a.verdict === "PUT_LIVE").map((a) => a.id);
    const preview = previewOf.get(card.id) ?? null;
    let owes;
    if (prs.some((p) => p.state === "NOT READ")) owes = "unknown: a pull request was not read";
    else if (prs.length && prs.every((p) => p.state === "MERGED")) owes = "the system: merged already, confirm it is live and close with proof";
    else if (prs.some((p) => p.state === "CLOSED")) owes = "the system: a pull request was closed unmerged";
    else if (preview === "NEVER_SENT" || preview === "OLDER_BUILD_ONLY") owes = "the system: send the preview of this build";
    else if (putLive.length) owes = `check first: ${putLive.join(", ")} was read as put it live`;
    else if (card.state === "BLOCKED" && card.block_reason === "a_question_for_you") owes = `${card.block_who ?? partnerCards.get(card.id)}: answer the card's question`;
    else owes = card.state === "BLOCKED" ? `the system: blocked (${card.block_reason ?? "no reason recorded"})` : "the system: still being worked";
    open.push({
      id: card.id,
      kind: card.kind ?? "other",
      partner: partnerCards.get(card.id),
      state: card.state,
      age: days(card.created_at, now),
      preview,
      prs,
      sites: web ? await sites(card.id) : [],
      liveProof: web ? Boolean(web.live_proof) : null,
      owes,
    });
  }
  return { notRead: [...new Set(notRead)], open, previews, asks, now };
}

const prText = (prs) => (prs.length ? prs.map((p) => `${p.name} ${p.state}`).join(", ") : "no pull request");
const FOLLOW = {
  NO_CARD: "no card holds it",
  CARD_OPEN: "its card is still open",
  CARD_CANCELLED: "its card was cancelled",
  CLOSED_NOT_LANDED: "its card closed with nothing landed on record",
  SENT_AFTER_IT_CLOSED: "sent after its card had closed",
};

export function render({ notRead, open, previews, asks, now }) {
  const out = [`# Stalled partner asks, read ${now.toISOString()}`, ""];
  if (notRead.length) out.push("## NOT READ (this list is not complete)", ...notRead.map((n) => `- ${n}`), "");
  if (!open) return [...out, "Open cards: NOT READ", "Previews: NOT READ", "Messages: NOT READ"].join("\n");

  out.push(`## Partner cards still open (${open.length})`);
  for (const c of open) {
    out.push(`- ${c.id} · ${c.kind} · ${c.partner} · ${c.state} · ${dayText(c.age)}`);
    out.push(`  - next: ${c.owes}`);
    if (c.liveProof !== null) out.push(`  - now: ${prText(c.prs)}; live proof on the card: ${c.liveProof ? "yes" : "none"}; preview: ${c.preview ?? "none"}`);
    for (const site of c.sites) out.push(`  - ${site} (answering is not proof of the change)`);
  }

  out.push("", "## Previews on partner website changes not finished");
  for (const [status, items] of Object.entries(previews)) {
    out.push(`- ${status}: ${items.length}${items.length ? ` · ${items.map((i) => `${i.id} (${i.cardState}, ${dayText(i.age)})`).join(", ")}` : ""}`);
  }

  const putLive = asks.waiting.filter((a) => a.verdict === "PUT_LIVE");
  const other = asks.waiting.filter((a) => a.verdict === "ASK");
  const unread = asks.waiting.filter((a) => a.verdict === "NEEDS_READ");
  const line = (a) =>
    `- ${a.id} · ${a.partner} · ${a.received} (${dayText(a.age)}) · ${a.said} · acknowledgement ${a.ack} · ${FOLLOW[a.follow]}${a.card ? ` · ${a.card} ${a.cardState}` : ""}${a.prs?.length ? ` · ${prText(a.prs)}` : ""}${a.sites?.length ? ` · ${a.sites.join("; ")}` : ""} · next: the system ${a.verdict === "NEEDS_READ" ? "reads it" : "acts on it or closes it with proof"}`;
  out.push("", `## Asked to put it live, not shown done (${putLive.length})`, ...putLive.map(line));
  out.push("", `## Other read asks with no open card and nothing closed after them (${other.length})`, ...other.map(line));
  out.push("", `## Needs a read: no saved reading says what it asks (${unread.length})`, ...unread.map(line));

  out.push(
    "",
    "## Every partner message accounted for",
    `- ${asks.messages} messages = ${asks.waiting.length} listed above + ${asks.openOther.length} on an open card listed above + ${asks.followed.length} with a card closed after them + ${asks.nothing} that asked nothing`,
    `- closed after, and never read (check if one looks missed): ${asks.followed.filter((a) => a.verdict === "NEEDS_READ").map((a) => `${a.id} -> ${a.card}`).join(", ") || "none"}`,
  );
  return out.join("\n");
}
