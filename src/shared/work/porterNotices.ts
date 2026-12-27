import { ACTION_REQUIRED, SUBJECT_MAX, type ActionAsk } from "../email/execEmail";
import type { Ask } from "./approvalReply";
import { etaDay } from "./blocks";
import type { MissingMaterial } from "./missingMaterials";

/**
 * WHAT PORTER'S EMAILS SAY — ONE SCREEN, THE ANSWER FIRST (owner, 23 Sep 2026).
 *
 * Her words on the 12:42 plan email for the community site: "too long and i have no idea what he
 * wants from me. it says blocked and i have no idea how to unblock", and "this email makes me feel
 * like if i dont have the missing items i cannot continue … i should have the option to continue
 * without them and just get placeholders". Then: the reply options "ARE the TL;DR", and "just … a
 * preview link at every email back at every stopping point".
 *
 * So every notice a web property change sends is composed here, from data, by pure functions:
 *
 *   · THE TL;DR IS THE REPLY OPTIONS, as short bullets, first in the body. Nothing else repeats them.
 *   · NEVER "BLOCKED". A plan is "ready"; a preview is "ready"; a question is a question.
 *   · MISSING ITEMS ARE OPTIONAL. Placeholders stand in; she can add the real thing any time.
 *   · THE PLAN IS ON THE CARD, NOT IN THE EMAIL. One link.
 *   · THE LATEST PREVIEW RIDES ON EVERY EMAIL once one exists (`currentPreviewLine`), labelled with
 *     what it reflects; before the first build, the plan email says the preview comes next.
 *
 * `tests/porterNotices.test.ts` renders each notice and pins the shape, the words and the length.
 */

const CARD_URL = "https://os.joinwestpeek.com/#/work";
export const cardLinkFor = (cardId: string): string => `${CARD_URL} (card ${cardId})`;

/** The Mac's employee name, the prefix every subject carries. */
const EMPLOYEE_PREFIX = "Porter: ";
/** The exec-email subject cap (`SUBJECT_MAX` in shared/email/execEmail.ts). */
const SUBJECT_ROOM = SUBJECT_MAX - EMPLOYEE_PREFIX.length;

/** Cut at a word boundary, never mid-word, with an ellipsis only when something was cut. Pure. */
export function shorten(text: string, max: number): string {
  const t = String(text ?? "").replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, Math.max(1, max - 1));
  const at = cut.lastIndexOf(" ");
  return `${(at > max * 0.5 ? cut.slice(0, at) : cut).replace(/[\s,;:.—-]+$/, "")}…`;
}

/**
 * A LINE IN A PARTNER EMAIL, NEVER CUT MID-SENTENCE (owner review, 23 Sep 2026). The preview email
 * read "…(their prior Airtable invitation is no longer…", "…win date…", and "Orange: Yes, #c45a3c,
 * held in one CSS token so a later change is… (recommended; approved by Sequoia)". So: parenthetical
 * backstory (three words or more, or a list) is dropped, and a long line keeps as many WHOLE clauses as fit — a clause ends at
 * ; , : . — or before "so", "because", "which", "that", "but". If even the first clause is longer
 * than `max`, the whole clause is kept: a long line is better than a broken one. Never adds "…". Pure.
 */
export function clauseLine(text: string, max = 90): string {
  const t = String(text ?? "")
    .replace(/\s+/g, " ")
    // Backstory in brackets goes ("(their prior Airtable invitation is no longer accessible; …)");
    // a short qualifier that is part of the name stays ("(JPG)", "(Meka Egwuekwe)").
    .replace(/\s*\(([^()]*)\)/g, (all, inner: string) => (/[;,]/.test(inner) || inner.trim().split(/\s+/).length >= 3 ? "" : all))
    .replace(/\s*\([^()]*$/, "")
    .replace(/\s+([,.;:])/g, "$1")
    .trim()
    .replace(/[\s,;:—–-]+$/, "")
    .replace(/…$/, "");
  if (t.length <= max) return t.replace(/[.]$/, "");
  const ends: number[] = [];
  for (const m of t.matchAll(/[;,:.!?](?=\s)|\s[—–](?=\s)|\s(?=(?:so|because|which|that|but|while)\s)/g)) ends.push(m.index!);
  const fit = ends.filter((i) => i > 0 && i <= max);
  const at = fit.length ? fit[fit.length - 1]! : ends.find((i) => i > 0);
  return (at === undefined ? t : t.slice(0, at)).trim().replace(/[\s,;:.—–-]+$/, "");
}

/** The chosen answer, short: "Yes, #c45a3c, held in one CSS token so …" → "#c45a3c". Pure. */
export function answerShort(text: string): string {
  const bare = String(text ?? "").replace(/^\s*(?:yes|no)\s*[,:—–-]\s*/i, "");
  const first = clauseLine(bare, 1);
  // A first clause that only sets the scene ("For Ep 2 and 3, use the founder photos …") is not the
  // answer; the answer is the clause after it, so the two are kept together.
  if (/^(?:for|in|on|at|with|if|when|where|after|before)\b/i.test(first)) {
    const rest = clauseLine(bare.slice(first.length).replace(/^[\s,;:—–-]+/, ""), 1);
    return rest ? `${first}, ${rest}` : first;
  }
  return first || clauseLine(text, 60);
}

/** The decision's topic: the question up to its first ":" or "?", as whole words. Pure. */
export function topicOf(question: string): string {
  return clauseLine(question.split(/[:?]/)[0]!.trim() || question, 40);
}

/** "12:40 CT" — the partners read Central time. Pure. */
export function builtAt(iso: string | null | undefined): string | null {
  if (!iso || Number.isNaN(Date.parse(iso))) return null;
  const t = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", hour: "numeric", minute: "2-digit", hour12: false }).format(new Date(iso));
  return `${t} CT`;
}

function listOf(json: string | null | undefined): string[] {
  try {
    const v = JSON.parse(json ?? "[]");
    return Array.isArray(v) ? v.map(String).filter(Boolean) : [];
  } catch {
    return [];
  }
}

/**
 * THE SAME STRICT READING AS THE MAC'S `previewUrlsFrom` (scripts/duties/web-property-change.mjs),
 * applied to what is already on the row — so a preview_url stored before that fix (six URLs, HTML
 * fragments, other sites' previews) reaches her as one clean link. `tests/porterNotices.test.ts`
 * holds the two readers to the same answers on the same inputs. Pure.
 */
export function cleanPreviewUrls(raw: string | null | undefined, pagesHosts: readonly string[] = [], branch = ""): string | null {
  const found: string[] = [];
  for (const m of String(raw ?? "").matchAll(/https?:\/\/[^\s"'<>&|)\]`]+/gi)) {
    let u: URL;
    try {
      u = new URL(m[0].trim());
    } catch {
      continue;
    }
    const host = u.hostname.toLowerCase();
    const isPages = host.endsWith(".pages.dev");
    const isWorkerVersion = /^[a-f0-9]{8}-[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev$/.test(host);
    if (!isPages && !isWorkerVersion) continue;
    if (isPages && !(pagesHosts.length === 0 ? host.split(".").length > 3 : pagesHosts.some((h) => host.endsWith(`.${h.toLowerCase()}`)))) continue;
    found.push(`${u.protocol}//${host}`);
  }
  const unique = [...new Set(found)];
  if (unique.length === 0) return null;
  const alias = branch.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 28).replace(/-+$/, "");
  if (alias && pagesHosts.length > 0) {
    const links = pagesHosts.map((h) => h.toLowerCase()).filter((h) => unique.some((u) => new URL(u).hostname.endsWith(`.${h}`))).map((h) => `https://${alias}.${h}`);
    if (links.length) return links.join(" · ");
  }
  const byProject = new Map<string, string>();
  for (const u of unique) {
    const host = new URL(u).hostname;
    const project = host.split(".").slice(1).join(".");
    if (!byProject.has(project) || (alias.length > 0 && host.split(".")[0] === alias)) byProject.set(project, u);
  }
  return [...byProject.values()].join(" · ");
}

const NO_PREVIEW = "no preview deployment for this site — the change and its screenshots are on the card";

/**
 * THE PUBLIC PAGES A PR CHANGED (9 Oct 2026). Scooter's "New preview ready" email linked only the
 * root of https://work-wpc-739461bd.topbarz-voting.pages.dev when the pages that changed were /entry
 * and /rules. From the PR's changed files: an HTML page under the site's publish folder (public/,
 * dist/, site/, static/, www/, _site/, out/, build/ or the repo root) or a framework page
 * (src/pages/*, pages/*, app/<route>/page.*) becomes its path — public/entry.html → /entry,
 * public/rules/index.html → /rules, public/index.html → /. Anything else (functions/*, CSS, scripts,
 * images, config) is not a page and links nothing. Unique, in the order below, at most `max`. Pure.
 *
 * 13 Nov 2026: in a repo with several sites (join-west-peek-main: sites/productions,
 * sites/community, sites/ventures, each built to dist/<name>/ and served at its own root), a
 * Productions job's PR also rebuilt dist/community/*, and Scooter's preview linked eight
 * /community/* pages that do not exist on the Productions preview. `sites` (the job's site
 * folders, sitesOf(property_host)) keeps only files inside those sites — the source folder or its
 * built copy (dist/<name>/ …) — with that folder stripped, so sites/productions/about.html and
 * dist/productions/about.html are both /about, and another site's files link nothing.
 * Order: "/" first, then the files' own order (this round's files lead them).
 */
export function pagePathsFrom(files: readonly string[] | null | undefined, max = 8, sites: readonly string[] = []): string[] {
  const out = new Set<string>();
  const scoped = sites.map((s) => String(s).trim().replace(/^\.?\/+|\/+$/g, "")).filter((s) => s && s !== ".");
  for (const raw of files ?? []) {
    let f = String(raw).trim().replace(/^\.?\//, "");
    /*
     * A PAGE SERVED BY A PAGES FUNCTION IS A PAGE (13 Nov 2026). A job built its dashboard at
     * functions/dashboard/[[path]].js; the partner asked for the link and the record of pages had none,
     * because every file under functions/ was skipped. The repo's functions deploy with each of its
     * sites, so the route is on the job's own preview: functions/dashboard/[[path]].js and
     * functions/dashboard/index.js are /dashboard. Never /api, a _helper, or a [param] route.
     */
    const fn = /^functions\/(.+)\.(?:m?js|ts)$/i.exec(f);
    if (fn) {
      const segs = fn[1]!.split("/");
      if (/^\[\[.+\]\]$/.test(segs.at(-1)!) || segs.at(-1) === "index") segs.pop();
      if (segs.length && segs[0] !== "api" && !segs.some((x) => x.startsWith("_") || x.includes("["))) out.add(`/${segs.join("/")}`);
      continue;
    }
    if (scoped.length) {
      const inside = scoped
        .map((s) => {
          const leaf = s.split("/").pop()!;
          if (f.startsWith(`${s}/`)) return f.slice(s.length + 1);
          const built = new RegExp(`^(?:public|dist|site|static|www|_site|out|build)/${leaf.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/(.+)$`).exec(f);
          return built ? built[1]! : null;
        })
        .find((x): x is string => x !== null);
      if (inside === undefined) continue;
      f = inside;
    }
    if (!f || /(^|\/)(node_modules|functions|api|tests?|e2e|scripts|\.github)\//.test(f)) continue;
    let route: string | null = null;
    const html = /^(?:(?:public|dist|site|static|www|_site|out|build)\/)?(.+)\.html?$/i.exec(f);
    const framework = /^(?:src\/)?pages\/(.+)\.(?:astro|mdx?|tsx|jsx|vue|svelte)$/i.exec(f);
    const appRouter = /^(?:src\/)?app\/(?:(.+)\/)?page\.(?:tsx|jsx|mdx?)$/i.exec(f);
    if (html && !/(^|\/)(404|500)$/.test(html[1]!) && !/^(src|components|templates|partials|layouts|includes)\//.test(html[1]!)) route = html[1]!;
    else if (framework && !/(^|\/)_|\[/.test(framework[1]!)) route = framework[1]!;
    else if (appRouter && !/\[/.test(appRouter[1] ?? "")) route = (appRouter[1] ?? "").replace(/(^|\/)\([^)]*\)/g, "");
    if (route === null) continue;
    const path = `/${route.replace(/(^|\/)index$/, "").replace(/^\/+|\/+$/g, "")}`;
    out.add(path === "/" ? "/" : path.replace(/\/+$/, ""));
  }
  /*
   * 18 Nov 2026 (wc_c548d043): the files arrive this round's first (`roundFirst`), so the cut at `max` keeps
   * the pages the partner just asked about; "/" leads, the rest keep their order. Sorting them alphabetically
   * dropped /work, the page his photos were on, from the preview email.
   */
  const paths = [...out];
  return [...paths.filter((p) => p === "/"), ...paths.filter((p) => p !== "/")].slice(0, max);
}

/**
 * One clean preview link plus one link per changed page: "<root> — changed pages: <root>/entry ·
 * <root>/rules". The root page ("/") is the root link itself and is not repeated. Only a SINGLE
 * clean link takes pages; several sites in one link ("a · b") stay as they are. Pure.
 */
export function withChangedPages(link: string | null, pagesJson: string | null | undefined): string | null {
  if (!link || link.includes(" · ") || !/^https?:\/\/\S+$/.test(link)) return link;
  const pages = listOf(pagesJson).filter((p) => p.startsWith("/") && p !== "/");
  if (!pages.length) return link;
  const root = link.replace(/\/+$/, "");
  return `${root} — changed pages: ${pages.map((p) => `${root}${p}`).join(" · ")}`;
}

export interface PreviewState {
  preview_url: string | null;
  pr_url: string | null;
  check_state: string | null;
  check_green_at: string | null;
  placeholders_json: string | null;
  /** 0257: the public pages the PR changed, JSON; the preview line links each one. */
  changed_pages_json?: string | null;
}

/**
 * THE LINE EVERY EMAIL CARRIES ONCE A PREVIEW EXISTS: "Current preview (built 12:40 CT, 2
 * placeholders): <link>". Null before the first green build — then the plan email says the preview
 * comes next instead. A repo with no preview deployment names the PR, which stands in for it. Pure.
 */
export function currentPreviewLine(row: PreviewState | null | undefined, parts: ReadonlyArray<{ repo: string; preview_url: string | null; pr_url: string | null; pagesHosts?: readonly string[]; branch?: string | null; changed_pages_json?: string | null }> = [], clean: { pagesHosts?: readonly string[]; branch?: string | null } = {}): string | null {
  if (!row || row.check_state !== "GREEN" || !row.check_green_at) return null;
  const n = listOf(row.placeholders_json).length;
  const label = `Current preview (built ${builtAt(row.check_green_at) ?? "earlier"}, ${n} placeholder${n === 1 ? "" : "s"})`;
  if (parts.length) {
    const links = parts.map((p) => `${p.repo}: ${withChangedPages(cleanPreviewUrls(p.preview_url, p.pagesHosts ?? [], p.branch ?? ""), p.changed_pages_json) ?? NO_PREVIEW}`).join(" · ");
    return `${label}: ${links}`;
  }
  // NO PR LINK IN HER INBOX (owner, 23 Sep 2026): a repo with no preview deployment says so; the
  // PR and its screenshots are on the card.
  const link = withChangedPages(cleanPreviewUrls(row.preview_url, clean.pagesHosts ?? [], clean.branch ?? ""), row.changed_pages_json) ?? (row.pr_url ? NO_PREVIEW : null);
  return link ? `${label}: ${link}` : null;
}

/** The button's words, exactly (owner, 23 Sep 2026), and what pressing it says back. */
export const MATERIALS_ADDED_PHRASE = "I added missing items";

export const FIRST_PREVIEW_NEXT = "The first preview comes right after you approve the plan.";

export interface NoticeEmail {
  what: string;
  tldr: string;
  tldrBullets: string[];
  sections: Array<{ label: string; bullets: string[] }>;
  /** Present exactly when the stage waits on the partner (ACTION_STAGES): what to reply, and what happens without it. */
  ask?: ActionAsk;
}

/** What Porter does when a waiting stage hears nothing: holds it where it is and asks again (blocks.ts, the cadence). */
export const PORTER_IF_SILENT = "nothing goes live, it stays where it is, and I'll ask again in a couple of days";

/**
 * THE PLAN AS AN FYI (owner, 27 Sep 2026): every decision carried Porter's recommendation, so the
 * recommendations were taken, the plan was approved by the request itself and the build has started.
 * Nothing is asked; the reply forms say how to steer it.
 */
export function goingAheadReplyForms(askCount: number): string[] {
  const recs = askCount === 0 ? "the plan as written" : `my ${askCount} recommendation${askCount === 1 ? "" : "s"}`;
  return [
    `nothing needed: I've taken ${recs} and started the build`,
    `**changes: …**: I'll make them as I build`,
    `**stop**: hold it — nothing is built or landed until you say otherwise`,
    `anything else you write is read as instructions`,
  ];
}

/** The four ways to answer a PLAN, first in the email. */
export function planReplyForms(askCount: number): string[] {
  const recs = askCount === 0 ? "the plan as written" : `my ${askCount} recommendation${askCount === 1 ? "" : "s"}`;
  return [
    `**approved**: take ${recs} and build the preview`,
    `**approved to production**: skip the preview and land on green`,
    `**changes: …**: hold it and tell me what to change`,
    `anything else: read as your answers to the decisions below`,
  ];
}

/** The four ways to answer a PREVIEW (owner's words, 23 Sep 2026), first in the email. */
/**
 * THE PREVIEW'S REPLY OPTIONS, FOR WHAT IS ACTUALLY ON IT (21 Nov 2026). With placeholders: publish as is, change it, or
 * send the missing items. With none, the missing-items options and "placeholders included" are noise to a busy partner:
 * only "approved" and "changes: …". Pure.
 */
export function previewReplyForms(placeholders: number): string[] {
  if (placeholders <= 0) return [`**approved**: publish this preview.`, `**changes: …**: I'll make them and send you a new preview.`];
  return [
    `**approved**: publish this preview as is (placeholders included).`,
    `**changes: …**: I'll make them and send you a new preview.`,
    `**Missing items + "publish"**: attach them or add them to Drive, reply "publish", and I'll fill them in and publish without another preview.`,
    `**Missing items + "preview"**: attach them or add them to Drive, reply "preview", and I'll fill them in and send you another preview.`,
  ];
}

/** 17 Nov 2026 (wc_c548d043): he said "please don't ask me to reply 'approved' until I say so" — the forms ask nothing of him. */
export const PREVIEW_NOT_YET_FORMS: readonly string[] = [
  `**Nothing to approve yet**: it stays a preview until you say you are ready, as you asked.`,
  `**changes: …**: I'll make them and send you a new preview.`,
];

const MAX_LINES = 6;

/**
 * THE STAGE, IN PLAIN WORDS, IN THE SUBJECT AND THE FIRST LINE (owner, 23 Sep 2026: "the word
 * 'blocked' should only be used when he is blocked by something … the next email should have said
 * 'preview done'"). One word-set per notice kind; "We're on it" belongs to STUCK alone.
 */
export const STAGE = {
  RECEIVED: "Got it",
  PLAN: "Plan ready",
  /** The PLAN email when nothing needs deciding: every ask carried a recommendation, so it is an FYI (27 Sep 2026). */
  GOING_AHEAD: "Going ahead",
  PREVIEW: "Preview ready",
  REBUILD: "New preview ready",
  QUESTION: "A question for you",
  STUCK: "We're on it",
  /** The Mac that builds is asleep (28 Sep 2026): the work waits, it is not blocked, and the subject never says so. */
  ASLEEP: "Waiting for the Mac",
  DONE: "Live",
  UNCHANGED: "Nothing new found",
} as const;

/**
 * THE STAGES THAT WAIT ON THE PARTNER (owner, 17 Nov 2026): a plan or preview to answer, a question, or "nothing new
 * found" (the card stays blocked on the same preview, so he approves or adds the items). Their subject starts
 * "ACTION REQUIRED: ". Got it, Going ahead, Blocked (a lane fault the reader cannot clear), Waiting for the Mac and Live
 * only inform.
 */
const ACTION_STAGES: ReadonlySet<string> = new Set([STAGE.PLAN, STAGE.PREVIEW, STAGE.REBUILD, STAGE.QUESTION, STAGE.UNCHANGED]);

/** "<plain title>: <stage>" — the title cut at a word if it must be, the stage never; "ACTION REQUIRED: " first when the stage waits on the partner. Pure. */
export function stageSubject(title: string, stage: string): string {
  const room = SUBJECT_ROOM - stage.length - 2;
  return `${ACTION_STAGES.has(stage) ? ACTION_REQUIRED : ""}${shorten(title, Math.max(12, room))}: ${stage}`;
}

/**
 * THE CHANGE, NAMED FOR THE SUBJECT (her yes, 13 Dec 2026): the few words the plan or build report gave it, with the
 * site when both fit whole beside the longest preview stage. Null when the report named nothing: today's title stands.
 * Words are never clipped here; a name too long for a subject was refused when the report was read. Pure.
 */
export function changeTitle(name: string | null | undefined, host: string | null | undefined): string | null {
  const said = String(name ?? "").trim();
  if (!said) return null;
  const site = String(host ?? "").trim();
  if (!site || site === "unresolved" || said.toLowerCase().includes(site.toLowerCase())) return said;
  const withSite = `${said} on ${site}`;
  return withSite.length <= SUBJECT_ROOM - STAGE.REBUILD.length - 2 ? withSite : said;
}

/** An ask for "approved" on a preview, with the reader told his own yes is enough (`yourYesIsEnough`). Pure. */
export function approvalReply(reply: string, yesIsEnough: string | null | undefined): string {
  return yesIsEnough ? `${reply}. ${yesIsEnough}` : reply;
}

/**
 * EVERY ITEM, ONE LINE EACH, NEVER "…AND 5 MORE" (owner, 23 Sep 2026). The exec-email format caps a
 * section at six lines, so a longer list continues in a second section of the same name. Pure.
 */
export function listSections(label: string, items: readonly string[], tail: readonly string[] = [], maxLen = 90): NoticeEmail["sections"] {
  const lines = [...items.map((x) => clauseLine(x, maxLen)), ...tail];
  const out: NoticeEmail["sections"] = [];
  for (let i = 0; i < lines.length; i += MAX_LINES) out.push({ label: i === 0 ? label : `${label}, continued`, bullets: lines.slice(i, i + MAX_LINES) });
  return out;
}

const ON_THE_CARD = (cardId: string) => ({ label: "The card", bullets: [`Everything about this change is on the card: ${cardLinkFor(cardId)}`] });
const STILL_MISSING = "Still missing (optional)";

/** THE PLAN EMAIL. Pure. */
export function planNotice(input: {
  title: string;
  asks: readonly Ask[];
  missing: readonly MissingMaterial[];
  previewLine: string | null;
  cardId: string;
  sites?: readonly string[];
  /**
   * THE PLAN AS AN FYI, NOT A QUESTION (owner, 27 Sep 2026). Every ask carried a recommendation, so
   * the recommendations were taken, the plan is approved by the request and BUILD has started. The
   * email says "going ahead with these"; it asks for nothing. Only an ask WITHOUT a recommendation
   * still sends the asking form.
   */
  fyi?: boolean;
}): NoticeEmail {
  const n = input.asks.length;
  const m = input.missing.length;
  const sections: NoticeEmail["sections"] = [];
  // A job over several sites says so once: one plan, one preview each, landing together (0236).
  if ((input.sites?.length ?? 0) > 1) sections.push({ label: `${input.sites!.length} sites, one job`, bullets: [`${input.sites!.join(", ")}: one plan, a preview of each, and they go live together.`] });
  if (n) {
    sections.push(
      ...listSections(
        input.fyi ? `${n} decision${n === 1 ? "" : "s"}, taken as I recommended (in bold)` : `${n} decision${n === 1 ? "" : "s"} (my recommendation in bold)`,
        input.asks.map((a) => `${clauseLine(a.question, 160)} → **${clauseLine(a.recommended, 70)}**`),
        [],
        240,
      ),
    );
  }
  if (m) sections.push(...listSections("Missing items (optional)", input.missing.map((x) => x.item), ["You don't need these to continue. I'll use placeholders; add them to Drive or attach them to any reply and I'll rebuild."]));
  sections.push({ label: "Preview", bullets: [input.previewLine ?? (input.fyi ? "The preview link comes when the build is green; nothing goes live until you approve it." : FIRST_PREVIEW_NEXT)] });
  sections.push({ label: "The full plan", bullets: [`The full plan is on the card: ${cardLinkFor(input.cardId)}`] });
  if (input.fyi) {
    return {
      what: stageSubject(input.title, STAGE.GOING_AHEAD),
      tldr: `Going ahead with these${n ? ` — every decision had my recommendation, so I've taken ${n === 1 ? "it" : "them"}` : ""} and started the build${m ? `, with placeholders for the ${m} missing item${m === 1 ? "" : "s"}` : ""}. Reply **changes: …** to steer. Nothing goes live until you approve the preview.`,
      tldrBullets: goingAheadReplyForms(n),
      sections,
    };
  }
  return {
    what: stageSubject(input.title, STAGE.PLAN),
    tldr: `Plan ready${m ? `, with placeholders for the ${m} missing item${m === 1 ? "" : "s"}` : ""}. Nothing goes live until you approve the preview.`,
    ask: { reply: `Reply "approved" and I'll build the preview now, or "changes: …" with what to change first`, ifSilent: PORTER_IF_SILENT },
    tldrBullets: planReplyForms(n),
    sections,
  };
}

/**
 * DECIDED SO FAR — every plan decision in one line, what was chosen and how (owner, 23 Sep 2026:
 * "whoever holds the card can see what they signed off"). "Orange: #c45a3c (recommended; approved by
 * Sequoia)" when her "approved" took the recommendation; her own words when she answered. Pure.
 */
export function decidedSoFar(asks: readonly Ask[], answers: readonly string[], approvedBy: string | null): string[] {
  const who = approvedBy ?? "the partner";
  // A REQUEST ANSWERS NOTHING (19 Nov 2026, wc_59ef2d40): a plan approved by the partner's email carries no words of his
  // for its decisions. Free text on such a plan (a correction, a developer's note) was rendered "as the request answered"
  // for every decision — the very claim Scooter had asked to have struck. Those decisions stay "if you approve".
  const fromRequest = /^the request\b/.test(who);
  const approved = new Set<number>();
  const solved = new Map<number, { chosen: string; how: string }>();
  const own: string[] = [];
  for (const a of answers) {
    const m = /^(\d+)\.\s+(.*?)\s+\((approved as recommended|solved: (.*))\)$/.exec(a);
    if (m && m[3] === "approved as recommended") approved.add(Number(m[1]) - 1);
    else if (m) solved.set(Number(m[1]) - 1, { chosen: m[2]!, how: m[4]! });
    else if (a !== "approved as written" && !fromRequest) own.push(a);
  }
  return asks.map((a, i) => {
    // "<topic>: <chosen answer, short>" — "Orange: #c45a3c". Who approved it and how is on the card;
    // the email says what was decided (owner review, 23 Sep 2026).
    const topic = topicOf(a.question);
    const s = solved.get(i);
    if (s) return `${topic}: ${answerShort(s.chosen)}`;
    if (approved.has(i)) return `${topic}: ${answerShort(a.recommended)}`;
    if (own.length) return `${topic}: ${answerShort(own.join(" / "))}, as ${who} answered`;
    return `${topic}: ${answerShort(a.recommended)}, if you approve`;
  });
}

/**
 * "decision 6: Maax self-hosted everywhere — the licence covers web use" — a partner settling ONE
 * decision after the fact (23 Sep 2026: the fonts question, answered once she checked the licence).
 * Read from the requesting partner's reply; recorded as that decision's answer; never a rebuild. Pure.
 */
export function decisionResolutionIn(text: string | null | undefined): { n: number; chosen: string; why: string | null } | null {
  const first = String(text ?? "").replace(/\r/g, "").split("\n").map((l) => l.trim()).find(Boolean) ?? "";
  const m = /^decision\s+(\d+)\s*[:\-—–]\s*(.+)$/i.exec(first);
  if (!m) return null;
  const [chosen, ...rest] = m[2]!.split(/\s+[—–]\s+|\s+--\s+/);
  return { n: Number(m[1]), chosen: chosen!.trim().replace(/[.]+$/, ""), why: rest.join(" — ").trim() || null };
}

/**
 * WHAT WAS FILLED, NOT WHY IT WAS MISSING (19 Nov 2026, wc_59ef2d40). A missing item is stored with its reason ("The quote
 * brief you said was attached (…): nothing arrived with the email"); listed under "Filled in" verbatim, it told Scooter
 * his brief had not arrived in the email that said it was built from it. Pure.
 */
export function filledLabel(item: string): string {
  return item.replace(/\s*[:—–]\s*(?:nothing (?:has )?arrived|(?:it )?(?:did not|didn't|has not|hasn't) (?:arrive|come)|(?:was |were )?not attached|(?:the folder |it )?is (?:still )?empty)\b.*$/i, "").trim() || item;
}

/** THE PREVIEW EMAIL — the first one, or a new one after a rebuild. Pure. */
export function previewNotice(input: { title: string; previewLine: string | null; placeholders: readonly string[]; filled?: readonly string[]; changed?: string | null; asked?: readonly string[]; round?: number; cardId: string; sites?: readonly string[]; decided?: readonly string[]; answers?: string | null; noApprovalAsk?: boolean; yesIsEnough?: string | null }): NoticeEmail {
  const p = input.placeholders.length;
  const again = (input.round ?? 1) > 1;
  const sections: NoticeEmail["sections"] = [{ label: (input.sites?.length ?? 0) > 1 ? `Preview of ${input.sites!.length} sites — they go live together` : "Preview", bullets: [input.previewLine ?? "The preview link did not come back; it is on the card."] }];
  // 0244: a preview rebuilt for the partner's words says so first, in their words — never the same email twice.
  // 15 Nov 2026 (wc_c548d043): every thing he asked since the last email, each marked, whole — never one clipped quote.
  if (input.asked?.length) sections.push({ label: "Each thing you asked since my last email", bullets: [...input.asked] });
  else if (input.changed?.trim()) sections.push({ label: "Changed since the last preview, as you asked", bullets: [clauseLine(input.changed.trim(), 300)] });
  // 17 Nov 2026 (wc_c548d043): what the build answered of his questions ("what's done, what's left, the estimate").
  const answers = String(input.answers ?? "").split("\n").map((l) => l.replace(/^[•·\-*]\s+/, "").trim()).filter(Boolean);
  if (answers.length) sections.push({ label: "What you asked, answered", bullets: answers });
  if (input.filled?.length) sections.push(...listSections(again ? "Filled in since the last preview" : "Filled in since the plan", input.filled.map(filledLabel)));
  if (p) sections.push(...listSections(STILL_MISSING, input.placeholders));
  if (input.decided?.length) sections.push(...listSections("Decided so far", input.decided, [], 140));
  sections.push(ON_THE_CARD(input.cardId));
  const stage = again ? STAGE.REBUILD : STAGE.PREVIEW;
  return {
    what: stageSubject(input.title, stage),
    tldr: `${stage}${p ? `, with ${p} placeholder${p === 1 ? "" : "s"}` : ""}. Reply with one of these:`,
    ask: input.noApprovalAsk
      ? { reply: `Reply "changes: …" with anything to adjust on the preview`, ifSilent: "it stays on the preview until you say it is ready" }
      : { reply: approvalReply(`Reply "approved" to put it live, or "changes: …" with what to adjust`, input.yesIsEnough), ifSilent: PORTER_IF_SILENT },
    tldrBullets: [...(input.noApprovalAsk ? PREVIEW_NOT_YET_FORMS : previewReplyForms(p))],
    sections,
  };
}

/** A QUESTION ONLY SHE CAN ANSWER — never called "blocked". Pure. */
export function questionNotice(input: { title: string; question: readonly string[]; previewLine: string | null; missing: readonly string[]; cardId: string }): NoticeEmail {
  const sections: NoticeEmail["sections"] = [...listSections("The question", input.question.length ? input.question : ["The question is on the card."], [], 400)];
  if (input.previewLine) sections.push({ label: "Current preview", bullets: [input.previewLine] });
  if (input.missing.length) sections.push(...listSections(STILL_MISSING, input.missing));
  sections.push(ON_THE_CARD(input.cardId));
  return { what: stageSubject(input.title, STAGE.QUESTION), tldr: `${STAGE.QUESTION}.`, ask: { reply: "Reply to this email with your answer to the question below, and I carry on", ifSilent: "I keep building everything the question does not touch and ask again in a couple of days" }, tldrBullets: [], sections };
}

/** STUCK — a fault on our side: "we're on it" with the day, and what stopped it in one line. Never "Blocked" to a partner. Pure. */
export function stuckNotice(input: { title: string; blockedBy: string; next: string; previewLine: string | null; cardId: string; now?: Date }): NoticeEmail {
  const sections: NoticeEmail["sections"] = [{ label: "What happens next", bullets: [clauseLine(input.next, 200)] }];
  if (input.previewLine) sections.push({ label: "Current preview", bullets: [input.previewLine] });
  sections.push(ON_THE_CARD(input.cardId));
  return { what: stageSubject(input.title, STAGE.STUCK), tldr: `We're on it, ETA ${etaDay(input.now ?? new Date())}. What stopped it: ${clauseLine(input.blockedBy, 200)}`, tldrBullets: [], sections };
}

/** DONE — it is live; where, and anything still missing. Proof stays on the card. Pure. */
export function doneNotice(input: { title: string; proven?: boolean; liveUrls: readonly string[]; merged?: readonly string[]; forced?: string | null; missing: readonly string[]; previewLine?: string | null; cardId: string }): NoticeEmail {
  // No live check on the record (a developer landed it by hand): the email says merged, never published.
  const unread = input.proven === false || Boolean(input.merged?.length);
  const sections: NoticeEmail["sections"] = [...(unread
      ? listSections("What was merged", input.merged?.length ? input.merged : ["The change is merged."])
      : listSections("Live now", input.liveUrls.length ? input.liveUrls : ["Merged and deployed; the live check is on the card."]))];
  if (input.previewLine) sections.push({ label: "Last preview", bullets: [input.previewLine] });
  if (input.forced) sections.push({ label: "Published with placeholders", bullets: [input.forced] });
  if (input.missing.length) sections.push(...listSections(STILL_MISSING, input.missing, ["Add them to Drive or attach them to a reply any time and I'll fill them in."]));
  sections.push(ON_THE_CARD(input.cardId));
  return {
    what: stageSubject(input.title, unread ? "Merged" : STAGE.DONE),
    tldr: unread ? "Merged: your change is merged. I have not checked it on the live site." : `${STAGE.DONE}: your change is published.`,
    tldrBullets: [], sections,
  };
}

/** The live URLs a LAND's curl proof names, in order, deduped. Pure. */
export function liveUrlsFrom(proof: string | null | undefined): string[] {
  return [...new Set((String(proof ?? "").match(/https?:\/\/[^\s<>"')\]]+/g) ?? []).map((u) => u.replace(/[.,;:]+$/, "")))].slice(0, 6);
}

/** Words in a rendered notice, not counting the decisions list (which she scans, not reads). Pure. */
export function noticeWords(email: NoticeEmail): number {
  const text = [email.tldr, ...email.tldrBullets, ...email.sections.filter((s) => !/decision/.test(s.label)).flatMap((s) => [s.label, ...s.bullets])].join(" ");
  return text.split(/\s+/).filter((w) => /[A-Za-z0-9]/.test(w)).length;
}
