// The rules of the New Year goals email: who gets it, what it says, and what must be true before a
// send. No network and no files here (io.mjs does that), so every rule runs in a test.
import { createHash } from "node:crypto";

export const CAMPAIGN = "nye2027";
export const SEND_DOMAIN = "news.joinwestpeek.com";
export const FROM = `Scooter at West Peek <scooter@${SEND_DOMAIN}>`;
export const SUBJECT = "It's been a while. One question for 2027";
export const PREVIEW = "QuarantineCon was 2020. Here's what I've been building since.";
export const TEST_SUBJECT_PREFIX = "TEST - ACTION REQUIRED: ";
export const TEST_TOP = [
  "(A) NOT LIVE UNTIL YOU REPLY: nothing goes to the network until you reply approved to this email.",
  "(B) YOUR TO-DO: read the email below and reply approved, or reply with your changes.",
];
// The unsubscribe door West Peek OS already runs (src/shared/email/unsubscribe.ts); a test holds the two together.
export const UNSUB_BASE = "https://os.joinwestpeek.com/api/tlc-pitch/leave";
export const TEST_UNSUB_ADDRESS = `nye-test@${SEND_DOMAIN}`;
export const PARTNER_DOMAINS = ["westpeek.ventures", "joinwestpeek.com"];
export const OWN_DOMAINS = [...PARTNER_DOMAINS, "westpeek.co", "westpeek.live", "westpeekventures.com", "westpeekproductions.com", "spry.vc", SEND_DOMAIN];
export const WAVES = [1000, 1000, Infinity];
export const BATCH = 250;
export const CALL = 100;
export const BOUNCE_STOP = 0.02;
export const COMPLAINT_STOP = 0.0008;
export const MOST_ACCEPTED_BOUNCES = 0.12; // A partner's yes can raise the re-checked group's own stop to this, never past it.
export const SETTLED_FLOOR = 0.8;
export const PAUSE_MS = 5 * 60_000;
export const SETTLE_TRIES = 6;
export const WAVE_GAP_MS = 3 * 3600_000; // The owner, 28 Dec 2026: more than one send a day. Time for bounces and complaints to show first.
export const REPLAY_MS = 23 * 3600_000; // Resend keeps an idempotency key for 24 hours.
export const RECHECK_MS = 24 * 3600_000; // A NeverBounce answer older than a day is not a re-check.

export class Stop extends Error {
  constructor(code, message) {
    super(`STOP [${code}] ${message}`);
    this.code = code;
  }
}

export const low = (v) => String(v ?? "").trim().toLowerCase();
export const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const domainOf = (email) => email.slice(email.lastIndexOf("@") + 1);

/* ---------------------------------------------------------------- who gets it */

const ADDRESS = /^[^\s@,;<>()"]+@[^\s@,;<>()"]+\.[^\s@,;<>()"]{2,}$/;
const ROLE = new Set(["abuse", "admin", "billing", "careers", "contact", "events", "hello", "help", "hr", "info", "jobs", "marketing", "media", "noreply", "no-reply", "office", "postmaster", "press", "privacy", "sales", "security", "support", "team", "webmaster"]);
const QC_IMPORT = "bulk_import_quarantinecon";
const TITLES = new Set(["dr", "mr", "mrs", "ms", "miss", "mx", "prof", "rev", "sir"]);
export const COLUMNS = ["status", "full_name", "email", "tags", "created_by", "updated_at"];
const PARTNER_NAMES = new Set(["scooter taylor", "sequoia taylor"]);
// A preview-site submission, or a row a partner or a check marked TEST.
const isTest = (row) => Boolean(formOf(row.created_by)?.host.endsWith(".pages.dev")) || String(row.tags ?? "").split(",").some((t) => low(t) === "test");

/** The sheet as objects. The header row is the key, never a person; a missing column stops. */
export function sheetRows(values) {
  const head = (values?.[0] ?? []).map((h) => low(h));
  for (const name of COLUMNS) if (!head.includes(name)) throw new Stop("SHEET_SHAPE", `the contacts tab has no column ${name}`);
  return values
    .slice(1)
    .filter((r) => r.some((c) => low(c)))
    .map((r) => Object.fromEntries(head.map((h, i) => [h, String(r[i] ?? "")])));
}

/** The first name to greet, or "there" when the name field does not give one. */
export function firstName(fullName) {
  const words = String(fullName ?? "").trim().split(/\s+/).filter(Boolean);
  while (words.length && TITLES.has(low(words[0]).replace(/\.$/, ""))) words.shift();
  const word = (words[0] ?? "").replace(/[,;:]+$/, "");
  if (!/^\p{L}[\p{L}\p{M}'’.-]+$/u.test(word) || /^\p{L}\.$/u.test(word)) return "there";
  const oneCase = word === word.toLowerCase() || (word === word.toUpperCase() && (word.length > 3 || words.join(" ") === words.join(" ").toUpperCase()));
  if (!oneCase) return word;
  return word.toLowerCase().replace(/(^|[-'’])(\p{L})/gu, (_, sep, letter) => sep + letter.toUpperCase());
}

const formOf = (createdBy) => {
  const [kind, host = "", form = ""] = String(createdBy ?? "").split(":");
  return kind === "site_form" ? { host: low(host), form: low(form) } : null;
};

// "LP", "LPs", "lp_prospect", "limited-partners"; "lp" inside a word ("help", "alpha") is not one.
const LP_WORDS = /(?<![a-z])lps?(?![a-z])|limited[\s_-]*partner/i;
/** Whether the sheet row itself says this person is a limited partner or a prospect for it. */
export const namesLp = (row) => LP_WORDS.test(`${row.relationship_type},${row.tags}`);

/**
 * One entry per address: kept with its group, or left out with one reason. Opt-outs and LPs beat
 * everything, and any archived row leaves the address out.
 */
export function buildAudience(rows, { optOut, lp, partners }) {
  const counts = { rows: rows.length, withEmail: 0, leftOut: {}, kept: 0 };
  const out = (why, n = 1) => { counts.leftOut[why] = (counts.leftOut[why] ?? 0) + n; };
  const byEmail = new Map();
  for (const row of rows) {
    const email = low(row.email);
    if (!ADDRESS.test(email)) { out("no usable email"); continue; }
    counts.withEmail++;
    if (byEmail.has(email)) { byEmail.get(email).push(row); out("duplicate"); }
    else byEmail.set(email, [row]);
  }
  const people = [];
  for (const [email, all] of byEmail) {
    const real = all.filter((r) => !isTest(r));
    if (!real.length) { out("test submission"); continue; }
    if (partners.has(email) || OWN_DOMAINS.includes(domainOf(email)) || all.some((r) => PARTNER_NAMES.has(low(r.full_name)))) { out("partner or own domain"); continue; }
    if (ROLE.has(email.split("@")[0])) { out("role address"); continue; }
    if (optOut.has(email)) { out("opted out, asked to stop, bounced or complained"); continue; }
    if (lp.has(email)) { out("LP or LP prospect"); continue; }
    if (all.some((r) => low(r.status) !== "active")) { out("archived"); continue; }
    const imported = real.find((r) => low(r.created_by).startsWith(QC_IMPORT));
    // The email says "you were there" about QuarantineCon, so only those sign-ups get it.
    if (!imported) {
      out(real.some((r) => formOf(r.created_by)) ? "came in through a website form, not QuarantineCon" : "no opt-in on record");
      continue;
    }
    const name = imported.full_name || real.map((r) => r.full_name).find(Boolean) || "";
    const updated = real.map((r) => r.updated_at).sort().at(-1) ?? "";
    counts.kept++;
    people.push({ email, first: firstName(name), group: "qc", updated });
  }
  return { people: sortAudience(people), counts };
}

/** Most recently active first; the address breaks ties so a rerun picks the same order. */
export const sortAudience = (people) =>
  [...people].sort((a, b) => b.updated.localeCompare(a.updated) || a.email.localeCompare(b.email));

/** Only an address NeverBounce itself called valid. No answer is not an answer. */
export function cleanAudience(people, results) {
  const counts = { valid: 0, invalid: 0, disposable: 0, catchall: 0, unknown: 0, notChecked: 0 };
  const valid = people.filter((p) => {
    const result = results[p.email];
    if (!Object.hasOwn(counts, result ?? "")) { counts.notChecked++; return false; }
    counts[result]++;
    return result === "valid";
  });
  return { people: valid, counts };
}

/* ---------------------------------------------------------------- what it says */

export const REASON = "You're getting this because you signed up for QuarantineCon with Scooter Taylor.";

const link = (text, href = `https://${text}`) => ({ text, href });
const NYE = link("joinwestpeek.com/nye");
const PITCH = link("Last year I provided over $10,000 to pre-seed founders.", "https://joinwestpeek.com/pitch");
// The words are Scooter's own, from his replies of 27 and 28 Dec 2026; only "roomates" was spelled right. A string is
// text; a link object shows as its own text, with its address after it in the plain-text copy when the text is not it.
const BODY = [
  { p: ["Hi {first},"] },
  { p: ["It's Scooter. Can you believe it's been almost seven years since QuarantineCon in 2020, when thousands of us showed up virtually during the pandemic?"] },
  { p: ["I never stopped thinking about what happened in those rooms. Strangers helped each other land jobs, launch businesses and get through the year. Some people found roommates and lifelong friends. It proved something I've always said: good people should meet good people."] },
  { p: ["So I kept building it. It's called West Peek now: a community for the world's top creatives, entrepreneurs and professionals to learn, partner and connect. ", PITCH] },
  { p: ["I want you to be one of the first members of the community. To join, tell us:"] },
  { p: ["What's one goal you want help achieving in 2027, and what specific help do you need?"], bold: true },
  { p: ["Click here to tell us: ", NYE] },
  { p: ["The cool part is that throughout the year, I'll host workshops, dinners and even small groups built around the goals people share. I'm even making introductions where someone can help you."] },
  { p: ["You were there at the start. I'd love to have you there for what's next."] },
  { p: ["Scooter\nWest Peek"] },
];
export const LINKS = [PITCH.href, NYE.href];

export const PLACEHOLDERS = { first: "{first name}", unsubscribe: "{unsubscribe}" };

const escape = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function renderText({ first, unsubscribe, address }) {
  const plain = (l) => (l.href === `https://${l.text}` ? l.text : `${l.text} (${l.href.replace("https://", "")})`);
  const flat = (parts) => parts.map((x) => (typeof x === "string" ? x : plain(x))).join("");
  const blocks = BODY.map((b) => flat(b.p).replace("{first}", () => first));
  blocks.push(`${REASON} Unsubscribe here: ${unsubscribe} . West Peek, ${address}`);
  return `${blocks.join("\n\n")}\n`;
}

const STYLE = `body{margin:0;padding:0}a{color:#1a56c4}.fine{color:#666666}
@media (prefers-color-scheme: dark){body{background:#121212;color:#ececec}a{color:#8ab4f8}.fine{color:#a9a9a9}}`;
const WRAP = "max-width:600px;margin:0 auto;padding:20px 16px;font:16px/1.55 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;overflow-wrap:break-word";
const anchor = (l) => `<a href="${escape(l.href)}">${escape(l.text)}</a>`;
const inline = (parts) => parts.map((x) => (typeof x === "string" ? escape(x).replace(/\n/g, "<br>") : anchor(x))).join("");

export function bodyHtml({ first, unsubscribe, address }) {
  const blocks = BODY.map((b) => {
    const html = inline(b.p).replace("{first}", () => escape(first));
    return `<p style="margin:0 0 16px">${b.bold ? `<strong>${html}</strong>` : html}</p>`;
  });
  const stop = `<a href="${escape(unsubscribe)}">Unsubscribe here</a>.`;
  blocks.push(`<p class="fine" style="margin:32px 0 0;font-size:13px;line-height:1.5">${escape(REASON)} ${stop} West Peek, ${escape(address)}</p>`);
  return blocks.join("\n");
}

export const page = (title, preview, inner) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark">
<title>${escape(title)}</title><style>${STYLE}</style></head>
<body>${preview ? `<div style="display:none;max-height:0;overflow:hidden">${escape(preview)}</div>` : ""}
<div style="${WRAP}">
${inner}
</div></body></html>
`;

/** What Scooter approves: subject, preview, sender and both bodies, merge fields unfilled. */
export function copyHash(address) {
  const fill = { ...PLACEHOLDERS, address };
  return sha256(JSON.stringify({ from: FROM, subject: SUBJECT, preview: PREVIEW, text: renderText(fill), html: bodyHtml(fill) }));
}

const unsubHeaders = (url) => ({ "List-Unsubscribe": `<${url}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" });

export function message({ to, first, token, address, replyTo, wave }) {
  if (!/^[0-9a-f]{32}$/.test(token ?? "")) throw new Stop("NO_UNSUBSCRIBE_TOKEN", "an address has no unsubscribe token; nothing is sent without one");
  if (!address?.trim()) throw new Stop("NO_POSTAL_ADDRESS", "private.json has no postal address");
  const unsubscribe = `${UNSUB_BASE}/${token}`;
  const fill = { first, unsubscribe, address };
  return {
    from: FROM,
    to: [to],
    reply_to: replyTo,
    subject: SUBJECT,
    text: renderText(fill),
    html: page(SUBJECT, PREVIEW, bodyHtml(fill)),
    headers: unsubHeaders(unsubscribe),
    tags: [{ name: "campaign", value: CAMPAIGN }, { name: "wave", value: String(wave) }],
  };
}

/** The TEST a partner reads: the ask on top, then the exact email. */
export function testMessage({ to, token, address, replyTo }) {
  const first = firstName(to.split("@")[0]);
  const real = message({ to, first, token, address, replyTo, wave: "test" });
  const fill = { first, unsubscribe: `${UNSUB_BASE}/${token}`, address };
  const bar = "================ THE EMAIL STARTS BELOW ================";
  const end = "================ THE EMAIL ENDS ABOVE ================";
  const text = [...TEST_TOP, "", bar, `Subject: ${SUBJECT}`, `Preview line: ${PREVIEW}`, "", renderText(fill).trimEnd(), end, ""].join("\n");
  const rule = (label) => `<p style="margin:20px 0;padding:8px 0;border-top:3px solid #888888;border-bottom:3px solid #888888;text-align:center;font-size:13px;font-weight:700">${label}</p>`;
  const inner = [
    ...TEST_TOP.map((t) => `<p style="margin:0 0 12px;font-weight:700">${escape(t)}</p>`),
    rule("THE EMAIL STARTS BELOW"),
    `<p class="fine" style="margin:0 0 20px;font-size:14px">Subject: ${escape(SUBJECT)}<br>Preview line: ${escape(PREVIEW)}</p>`,
    bodyHtml(fill),
    rule("THE EMAIL ENDS ABOVE"),
  ].join("\n");
  return {
    ...real,
    subject: TEST_SUBJECT_PREFIX + SUBJECT,
    text,
    html: page(TEST_SUBJECT_PREFIX + SUBJECT, "", inner),
    tags: [{ name: "campaign", value: CAMPAIGN }, { name: "wave", value: "test" }],
  };
}

/** A TEST goes to the two partners and no one else, so a swapped list cannot reach the network. */
export function testRecipients(partners) {
  const list = [...new Set((partners ?? []).map(low))];
  if (list.length !== 2 || partners.length !== 2 || !list.every((e) => PARTNER_DOMAINS.includes(domainOf(e)))) {
    throw new Stop("TEST_LIST", "a TEST goes to exactly the two partners at their West Peek addresses");
  }
  return list;
}

/* ---------------------------------------------------------------- what must be true before a send */

/** Resend is paid and the sending domain is verified. */
export function checkResend({ domains, freePlan }) {
  if (freePlan !== false) throw new Stop("RESEND_PLAN", "Resend answered as a free plan, or did not answer");
  if (!(domains?.length >= 2)) throw new Stop("RESEND_PLAN", "the account does not read as a paid plan (a free plan holds one domain)");
  const domain = domains.find((d) => d.name === SEND_DOMAIN);
  if (domain?.status !== "verified") throw new Stop("DOMAIN_NOT_VERIFIED", `${SEND_DOMAIN} is ${domain?.status ?? "not added"}`);
}

/**
 * The approval record: Scooter's own reply (its Gmail message id, time and words) against the exact
 * copy he was shown. Changed copy means a new TEST and a new approval. Nothing skips this.
 */
export function checkApproval({ approval, test, address, scooter }) {
  const hash = copyHash(address);
  if (!approval) throw new Stop("NOT_APPROVED", "there is no approval record; Scooter has to reply approved to the TEST");
  const { gmailMessageId, repliedAt, quote, from, copyHash: approved } = approval;
  if (!/^[0-9A-Za-z_-]{10,}$/.test(gmailMessageId ?? "")) throw new Stop("NOT_APPROVED", "the approval has no Gmail message id of Scooter's reply");
  if (!Number.isFinite(Date.parse(repliedAt ?? ""))) throw new Stop("NOT_APPROVED", "the approval has no time of Scooter's reply");
  if (!String(quote ?? "").trim()) throw new Stop("NOT_APPROVED", "the approval does not quote what Scooter typed");
  if (low(from) !== low(scooter)) throw new Stop("NOT_APPROVED", "the approval is not Scooter's own reply");
  if (approved !== hash) throw new Stop("COPY_CHANGED", "the email is not the one he approved; send a new TEST and get a new approval");
  if (!test) throw new Stop("NO_TEST", "no TEST has been sent");
  if (test.copyHash !== hash) throw new Stop("NO_TEST", "the last TEST showed different wording; send a new one");
  if (!(Date.parse(repliedAt) > Date.parse(test.sentAt))) throw new Stop("NOT_APPROVED", "the reply is older than the TEST it has to answer");
}

/** Both partners' TEST copies arrived. */
export function checkTestDelivered(test, events) {
  if (test?.ids?.length !== 2) throw new Stop("NO_TEST", "the TEST did not go to both partners");
  const arrived = new Set(["delivered", "opened", "clicked"]);
  if (!test.ids.every((id) => arrived.has(events.get(id)))) throw new Stop("TEST_NOT_DELIVERED", "Resend does not show both TEST copies as delivered");
}

/** Bounce and complaint rates over the sends given; addresses on Resend's lists count as well. */
export function rates(sent, events, suppressions) {
  const listed = (origin) => new Set(suppressions.filter((s) => s.origin === origin).map((s) => low(s.email)));
  const bounceList = listed("bounce");
  const complaintList = listed("complaint");
  const final = new Set(["delivered", "opened", "clicked", "bounced", "complained", "failed", "suppressed"]);
  let bounced = 0;
  let complained = 0;
  let settled = 0;
  for (const { id, email } of sent) {
    const event = events.get(id);
    const isBounce = event === "bounced" || bounceList.has(email);
    const isComplaint = event === "complained" || complaintList.has(email);
    if (isBounce) bounced++;
    if (isComplaint) complained++;
    if (isBounce || isComplaint || final.has(event)) settled++;
  }
  return { n: sent.length, bounced, complained, settled };
}

export function judgeRates(r, label, bounceStop = BOUNCE_STOP) {
  if (!r.n) return "ok";
  if (r.complained / r.n >= COMPLAINT_STOP) throw new Stop("COMPLAINTS", `${label}: ${r.complained} complaint(s) in ${r.n}. Pause and look.`);
  if (r.bounced / r.n >= bounceStop) throw new Stop("BOUNCES", `${label}: ${r.bounced} bounce(s) in ${r.n}.`);
  return r.settled / r.n >= SETTLED_FLOOR ? "ok" : "unsettled";
}

const hostOf = (email) => low(email).split("@")[1];
/** A partner's own yes to one exact bounce stop. It never covers a complaint, or a host that has not proved clean. */
export function checkLook(look, sent, events, listed, partners) {
  const host = low(look.onlyHost);
  const at = Date.parse(look.at);
  if (!look.quote?.trim() || !host || !partners.map(low).includes(low(look.from))) throw new Stop("LOOK", "it needs a partner's own words, the partner who said them and the mail host");
  if (!(at >= Math.max(...sent.map((s) => Date.parse(s.at))))) throw new Stop("LOOK", "the yes has to come after the mail it is about");
  const all = rates(sent, events, listed);
  if (all.complained) throw new Stop("COMPLAINTS", `${all.complained} complaint(s): a look at bounces does not cover that`);
  if (look.sent !== all.n || look.bounced !== all.bounced) throw new Stop("LOOK", `the look was at ${look.bounced} in ${look.sent}; it is now ${all.bounced} in ${all.n}`);
  if (all.settled / all.n < SETTLED_FLOOR) throw new Stop("UNKNOWN_DELIVERY", "Resend has not said what happened to over a fifth of the mail");
  const mine = rates(sent.filter((s) => hostOf(s.email) === host), events, listed);
  if (mine.n < 100 || mine.bounced) throw new Stop("LOOK", `${host}: ${mine.bounced} bounce(s) in ${mine.n}; it needs 100 sent and none bounced`);
}

/**
 * A partner's yes to mail addresses the look holds back, once NeverBounce has checked them again. Only an
 * unsent audience address that came back "valid" is let through: nothing in the file can add a person.
 */
export function checkRecheck(recheck, people, claimed, partners, now) {
  const age = now - Date.parse(recheck.checkedAt);
  if (!recheck.quote?.trim() || !partners.map(low).includes(low(recheck.from))) throw new Stop("RECHECK", "it needs a partner's own words and the partner who said them");
  if (!(age >= 0 && age <= RECHECK_MS)) throw new Stop("RECHECK", "the NeverBounce check has to be from the last 24 hours");
  // In the file's own order, so the addresses least likely to bounce can go first.
  const audience = new Set(people.map((p) => p.email));
  const emails = Object.keys(recheck.results ?? {}).filter((e) => audience.has(e) && !claimed.has(e) && recheck.results[e] === "valid");
  if (!emails.length) throw new Stop("RECHECK", "no unsent address came back valid");
  return emails;
}

/**
 * A partner's yes to a higher bounce stop for the re-checked addresses alone, given after seeing how the first of them
 * went. The whole send keeps its ordinary bounce stop, and no yes covers a complaint.
 */
export function checkBounceYes(yes, sent, now) {
  const at = Date.parse(yes.at);
  if (!yes.quote?.trim()) throw new Stop("BOUNCE_YES", "it needs the partner's own words");
  if (!(yes.limit > BOUNCE_STOP && yes.limit <= MOST_ACCEPTED_BOUNCES)) throw new Stop("BOUNCE_YES", `the limit has to be over ${BOUNCE_STOP} and at most ${MOST_ACCEPTED_BOUNCES}`);
  if (!(at <= now && at >= Math.max(...sent.map((s) => Date.parse(s.at))))) throw new Stop("BOUNCE_YES", "the yes has to come after the mail it is about");
  return { quote: yes.quote, limit: yes.limit, at: yes.at };
}

/** Everyone a re-check ever let through, on this run or an earlier one. */
export const recheckedIn = (records) => new Set(records.filter((r) => r.t === "recheck").flatMap((r) => r.emails));

/* ---------------------------------------------------------------- the sender */

export function ledgerState(records) {
  const calls = new Map();
  const claimed = new Map(); // address -> wave; once claimed, never picked again
  const done = new Set();
  for (const r of records) {
    if (r.t === "intent") {
      calls.set(r.key, { ...r, ids: null, abandoned: false });
      for (const email of r.emails) claimed.set(email, r.wave);
    } else if (r.t === "sent") Object.assign(calls.get(r.key), { ids: r.ids, sentAt: r.at });
    else if (r.t === "abandoned") calls.get(r.key).abandoned = true;
    else if (r.t === "wave-done") done.add(r.wave);
  }
  const sent = [];
  for (const c of calls.values()) if (c.ids) c.emails.forEach((email, i) => sent.push({ email, id: c.ids[i], wave: c.wave, at: c.sentAt }));
  const pending = [...calls.values()].filter((c) => !c.ids && !c.abandoned);
  return { claimed, done, sent, pending };
}

/**
 * Send one wave. `api` is the outside world: resend(), suppressions(), events(), optOuts(),
 * tokens(emails), send(messages, key). Every one of them throws rather than guess.
 */
export async function runWave({ wave, audience, address, replyTo, scooter, approval, test, look = null, recheck = null, partners = [], ledger, api, sleep, now = () => Date.now(), log = () => {} }) {
  if (![1, 2, 3].includes(wave)) throw new Stop("WAVE", "the wave is 1, 2 or 3");
  if (audience?.kind !== "network" || !audience.people?.length) throw new Stop("AUDIENCE", "the list is not the cleaned network list");
  if (audience.people.some((p) => p.group !== "qc")) throw new Stop("AUDIENCE", "the list holds someone who is not a QuarantineCon sign-up");

  checkApproval({ approval, test, address, scooter });
  checkResend(await api.resend());
  checkTestDelivered(test, await api.events(test.ids));

  let state = ledgerState(ledger.records());
  if (state.done.has(wave)) throw new Stop("WAVE_DONE", `wave ${wave} has already gone`);
  if (wave > 1) {
    if (!state.done.has(wave - 1)) throw new Stop("WAVE_ORDER", `wave ${wave - 1} has not finished`);
    const last = Math.max(...state.sent.filter((s) => s.wave === wave - 1).map((s) => Date.parse(s.at)));
    if (!(now() - last >= WAVE_GAP_MS)) throw new Stop("WAVE_TOO_SOON", `wave ${wave - 1} went less than ${WAVE_GAP_MS / 3600_000} hours ago`);
  }

  /** Stops on a bad rate; waits while Resend has not said what happened to the mail. */
  const gate = async () => {
    for (let attempt = 1; ; attempt++) {
      const { sent } = ledgerState(ledger.records());
      if (!sent.length) return;
      const events = await api.events(sent.map((s) => s.id));
      const listed = await api.suppressions();
      const all = judgeRates(rates(sent, events, listed), "all waves so far");
      // Judged on their own as well: thousands of earlier sends would hide a bad rate among a few hundred.
      const held = recheckedIn(ledger.records());
      const limit = ledger.records().findLast((r) => r.t === "recheck")?.bounceYes?.limit;
      const again = judgeRates(rates(sent.filter((s) => held.has(s.email)), events, listed), "the re-checked addresses", limit);
      // Once a partner has accepted that group's bounces, the wave is judged on everyone else in it.
      const mine = judgeRates(rates(sent.filter((s) => s.wave === wave && !(limit && held.has(s.email))), events, listed), `wave ${wave}`);
      if (all === "ok" && mine === "ok" && again === "ok") return;
      if (attempt >= SETTLE_TRIES) throw new Stop("UNKNOWN_DELIVERY", "Resend has not said what happened to over a fifth of the mail");
      await sleep(PAUSE_MS);
    }
  };
  const blocked = async () => {
    const stop = await api.optOuts();
    for (const s of await api.suppressions()) stop.add(low(s.email));
    return stop;
  };
  const deliver = async (messages, key) => {
    const { ids, freePlan } = await api.send(messages, key);
    if (ids?.length !== messages.length || !ids.every(Boolean)) throw new Stop("SEND_UNKNOWN", "Resend did not confirm every message in the call; rerun replays the same call once");
    ledger.append({ t: "sent", key, ids, at: new Date(now()).toISOString() });
    if (freePlan) throw new Stop("RESEND_PLAN", "Resend answered a send as a free plan");
  };

  // Written down before the rates are read, so a later run keeps the same addresses and the same limit on them.
  if (recheck) {
    const emails = checkRecheck(recheck, audience.people, state.claimed, partners, now());
    const bounceYes = recheck.bounceYes ? checkBounceYes(recheck.bounceYes, state.sent, now()) : undefined;
    ledger.append({ t: "recheck", emails, from: recheck.from, quote: recheck.quote, checkedAt: recheck.checkedAt, bounceYes, at: new Date(now()).toISOString() });
  }

  // A partner looked at a bounce stop: only that exact stop is passed, once. The host is written to the ledger, so every
  // later run, asked for with the look or not, mails that host alone, under the ordinary checks and limits.
  if (look) {
    checkLook(look, state.sent, await api.events(state.sent.map((s) => s.id)), await api.suppressions(), partners);
    // `t` goes last: a stray `t` in the look file must never rename this line, or the host hold is lost on the next read.
    ledger.append({ ...look, t: "look", onlyHost: low(look.onlyHost) });
  } else await gate();
  const onlyHost = ledger.records().findLast((r) => r.t === "look")?.onlyHost;
  const rechecked = recheckedIn(ledger.records());
  const latest = ledger.records().findLast((r) => r.t === "recheck");
  const turn = new Map((latest?.bounceYes ? latest.emails : []).map((email, i) => [email, i]));
  const size = latest?.bounceYes ? CALL : BATCH; // small groups once bounces are expected, with a look at the rates after each
  const allowed = (email) => !onlyHost || hostOf(email) === onlyHost || rechecked.has(email);

  // A call that was written down but never confirmed (a crash). Same key and same body, so Resend
  // sends it once; too old, or someone in it has since opted out, and it is never sent again.
  if (state.pending.length) {
    const stop = await blocked();
    for (const call of state.pending) {
      if (now() - Date.parse(call.at) < REPLAY_MS && call.emails.every((e) => allowed(e) && !stop.has(e))) await deliver(ledger.loadCall(call.key), call.key);
      else ledger.append({ t: "abandoned", key: call.key, at: new Date(now()).toISOString() });
    }
    if (!look) await gate();
  }

  for (;;) {
    state = ledgerState(ledger.records());
    const used = [...state.claimed.values()].filter((w) => w === wave).length;
    const room = WAVES[wave - 1] - used;
    const stop = await blocked();
    const batch = audience.people.filter((p) => allowed(p.email) && !state.claimed.has(p.email) && !stop.has(p.email)).sort((a, b) => (turn.get(a.email) ?? -1) - (turn.get(b.email) ?? -1)).slice(0, Math.min(size, room));
    if (!batch.length) break;
    for (let i = 0; i < batch.length; i += CALL) {
      const chunk = batch.slice(i, i + CALL);
      const tokens = await api.tokens(chunk.map((p) => p.email));
      const messages = chunk.map((p) => message({ to: p.email, first: p.first, token: tokens.get(p.email), address, replyTo, wave }));
      const key = `${CAMPAIGN}/w${wave}/${sha256(chunk.map((p) => p.email).join("\n")).slice(0, 32)}`;
      ledger.saveCall(key, messages);
      ledger.append({ t: "intent", key, wave, emails: chunk.map((p) => p.email), at: new Date(now()).toISOString() });
      await deliver(messages, key);
    }
    log(`wave ${wave}: ${used + batch.length} addresses handled; checking before the next batch`);
    await sleep(PAUSE_MS);
    await gate();
  }
  if (onlyHost && audience.people.some((p) => !state.claimed.has(p.email)) && [...state.claimed.values()].filter((w) => w === wave).length < WAVES[wave - 1]) throw new Stop("HOST_DONE", `every ${onlyHost} or re-checked address left has gone; the rest are held, so wave ${wave} stays open`);
  ledger.append({ t: "wave-done", wave, at: new Date(now()).toISOString() });
  return ledgerState(ledger.records()).sent.filter((s) => s.wave === wave).length;
}

/* ---------------------------------------------------------------- the sending domain */

const bare = (v) => String(v ?? "").replace(/^"|"$/g, "").replace(/"\s+"/g, "").replace(/\.$/, "").toLowerCase();

/** The DNS records to create. Nothing outside the sending domain, and no record that exists changes. */
export function planDns(resendRecords, existing, zone = "joinwestpeek.com") {
  const wanted = resendRecords.map((r) => {
    const name = low(r.name).replace(/\.$/, "");
    const full = name === zone || name.endsWith(`.${zone}`) ? name : `${name}.${zone}`;
    return { type: String(r.type).toUpperCase(), name: full, content: String(r.value), ...(r.priority === undefined || r.priority === "" ? {} : { priority: Number(r.priority) }) };
  });
  wanted.push({ type: "TXT", name: `_dmarc.${SEND_DOMAIN}`, content: "v=DMARC1; p=reject; adkim=r; aspf=r;" });
  const create = [];
  const keep = [];
  for (const w of wanted) {
    if (w.name !== SEND_DOMAIN && !w.name.endsWith(`.${SEND_DOMAIN}`)) throw new Stop("DNS_OUTSIDE_SUBDOMAIN", `${w.type} ${w.name} is not under ${SEND_DOMAIN}`);
    const same = existing.filter((e) => low(e.name) === w.name);
    const match = same.find((e) => e.type === w.type && bare(e.content) === bare(w.content));
    if (match) { keep.push(w); continue; }
    if (same.some((e) => e.type === w.type || e.type === "CNAME" || w.type === "CNAME")) throw new Stop("DNS_EXISTS", `${w.type} ${w.name} already holds something else; no existing record is changed`);
    create.push(w);
  }
  return { create, keep };
}
