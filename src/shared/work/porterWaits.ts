/**
 * EVERY WAIT PORTER MAY PUT IN FRONT OF A PARTNER, IN ONE PLACE (0253; owner, 6 Oct 2026: "we need
 * to reduce fails and blocks as much as possible and if there is a block it needs to come with a
 * plain english explanation of the block and what the partner can do the unbloock it. and it should
 * be able to be handled all over email").
 *
 * A wait has THREE PARTS and this file is the only way to write one, so none can be left out:
 *
 *   waiting  — what Porter is waiting on, in plain words;
 *   why      — why, in one sentence with no machinery in it;
 *   clear    — the exact REPLY or EMAIL that clears it. Never a link into the OS, never "on the
 *              card", never "ask Sequoia": everything is handled over email.
 *
 * THE LIST IS THE ALLOW-LIST. `validate:open-repo-door` reads every `blockCard(` in the Porter
 * runner and every partner-facing stop in the duty script and prompt, and fails the build on one
 * whose text is not composed from a kind here — "not a registered property", "no RUNBOOK", "ask
 * without a recommended default" and their siblings cannot come back. Two of these are the owner's
 * standing waits (the preview before landing, 27 Sep; a key the vault does not hold, 6 Oct); the
 * rest are a partner's own stop, a genuine ambiguity only they can settle, or an infrastructure
 * wait that clears itself and says so. `tests/partnerServiceRulesAllKinds.test.ts` asserts the three parts
 * on every kind.
 */


export type PorterWaitKind =
  | "PREVIEW_APPROVAL"
  | "PLAN_APPROVAL"
  | "LAND_WORD"
  | "WHICH_SITE"
  | "HELD_BY_YOU"
  | "LANDING_UNCLEAR"
  | "QUESTION_NOT_A_JOB"
  | "ANSWER_NOT_SENT"
  | "MISSING_SECRET"
  | "MAC_ASLEEP"
  | "SEAT_RESET"
  | "TRIED_AND_STOPPED"
  | "PRIVATE_HELD"
  | "DNS_RECORD"
  | "DRIVE_EMPTY";

export interface PorterWait {
  waiting: string;
  why: string;
  clear: string;
  /** True when nothing is asked of the partner: it clears itself, and the email says so. */
  selfClearing?: boolean;
}

/**
 * The waits that ask the partner for nothing at all: no reminder email goes to him for them (23 Nov 2026, wc_59ef2d40).
 * DNS_RECORD and DRIVE_EMPTY clear themselves once HE acts, so they are not here: his reminder still goes.
 */
export const ASKS_HIM_NOTHING: ReadonlySet<PorterWaitKind> = new Set<PorterWaitKind>(["MAC_ASLEEP", "SEAT_RESET", "MISSING_SECRET", "ANSWER_NOT_SENT"]);

export interface PorterWaitFill {
  /** The preview URL, the key's name, the partner's own words, what was tried — whatever the kind names. */
  what?: string | null;
  why?: string | null;
  /** HELD_BY_YOU: the first name of the partner who said stop, who may not be the one reading. */
  by?: string | null;
  /** The site list for WHICH_SITE. */
  hosts?: string | null;
  /** Where the vault looked, for MISSING_SECRET. */
  searched?: string | null;
  /** When an infrastructure wait clears, for SEAT_RESET. */
  at?: string | null;
  /** DNS_RECORD: the exact record Cloudflare asked for, read from its API — type, name, target, and any TXT. */
  record?: { host: string; type: string; name: string; target: string; txtName?: string | null; txtValue?: string | null; liveAt: string } | null;
  /** PREVIEW_APPROVAL: the partner said not to ask him for "approved" yet (`asksNoApprovalYet`). */
  noApprovalAsk?: boolean;
}

/*
 * "PLEASE DON'T ASK ME TO REPLY 'APPROVED' UNTIL I SAY SO" (Scooter, 17 Nov 2026, wc_c548d043). The preview email
 * still ended "reply \"approved\" to publish it". When his latest words say so, the preview email asks for nothing:
 * nothing lands until he says so, and more edits still come in as "changes: …".
 */
export function asksNoApprovalYet(words: string | null | undefined): boolean {
  const t = String(words ?? "").replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"');
  return /\b(?:don't|do\s+not|dont)\s+ask\s+(?:me\s+)?(?:to\s+)?(?:reply|say|send|write|answer|for)\s+(?:with\s+)?(?:an?\s+)?["']?approved/i.test(t)
    || /\bno\s+["']?approved["']?\s+(?:yet|until)\b/i.test(t);
}

export const INTAKE_ADDRESS = "os@joinwestpeek.com";

/*
 * THE WAITS THAT NEED NO MAC, AND HOW OFTEN THEY RUN (22 Nov 2026). The DNS re-check and the Drive watch run on the
 * Worker's own cron (`services/jobs.ts#sweepWaitsOnTick`), day and night; the promise in DNS_RECORD and DRIVE_EMPTY is
 * written from these numbers and the sweeps read the same ones, so the email cannot promise what the code does not do.
 */
export const DNS_RECHECK_MINUTES = 15;
export const DNS_WAIT_DAYS = 7;
export const DRIVE_RECHECK_MINUTES = 15;

const q = (s: string) => `"${s}"`;

/** The template per kind. A function, so the specifics ride in; the SHAPE is fixed here. */
export const PORTER_WAITS: Record<PorterWaitKind, (f: PorterWaitFill) => PorterWait> = {
  PREVIEW_APPROVAL: (f) => ({
    waiting: `your word on the preview${f.what ? ` at ${f.what}` : ""}`,
    why: "every site change previews before it goes live — your rule, 23 Sep 2026 — so nothing lands until you have seen it",
    clear: f.noApprovalAsk
      ? `nothing is asked of you yet: it stays a preview until you say you are ready, as you asked; reply ${q("changes: <what to change>")} for more edits, or ${q("stop")} to hold it`
      : `reply ${q("approved")} to publish it, ${q("changes: <what to change>")} to adjust it and get a new preview, or ${q("stop")} to hold it`,
  }),
  PLAN_APPROVAL: (f) => ({
    waiting: "your word on the plan",
    why: f.why?.trim() || "this kind is set to wait for a plan approval (the standing rule is that plans never wait; a partner turned it on)",
    clear: `reply ${q("approved")} to take every recommendation, or ${q("changes: <what to change>")}; one word is enough`,
  }),
  LAND_WORD: (f) => ({
    waiting: `your word to land ${f.what ?? "the PR"}`,
    why: "land-on-green is switched off for this kind, so a green PR waits for you instead of merging by itself",
    clear: `reply ${q("land it")} to merge and deploy, or ${q("changes: <what to change>")}`,
  }),
  WHICH_SITE: (f) => ({
    waiting: "the name of the site or repo this is for",
    why: "the email named no site I know and there was no recent job of yours to infer it from",
    clear: `reply with the site (${f.hosts ?? "one of the registered hosts"}) or the GitHub repo as owner/name — a new repo is registered on the spot and the job starts`,
  }),
  HELD_BY_YOU: (f) => ({
    waiting: "your word to carry on",
    why: `${f.by ?? "you"} said ${q((f.what ?? "stop").slice(0, 200))}, so nothing is built or landed until you say otherwise`,
    clear: `reply ${q("approved")} to carry on, ${q("changes: <what to change>")} to re-plan, or ${q("drop it")} to close it`,
  }),
  /** A stop met a landing (13 Dec 2026): part of it is live, or nobody can say. `what` is the site, `why` the whole truth. */
  LANDING_UNCLEAR: (f) => ({
    waiting: "your word on what is live",
    why: f.why ?? "a stop arrived while this was landing",
    clear: `reply ${q("approved")} to let it go live, or email me ${q(`undo this change on ${f.what ?? "the site"}`)}`,
  }),
  QUESTION_NOT_A_JOB: (f) => ({
    waiting: "what you would like done",
    why: `this reads like a question rather than something to build${f.why ? ` (${f.why.slice(0, 200)})` : ""}, and nobody had a confident answer`,
    clear: "reply with what you would like built, or with the answer, and it starts from there",
  }),
  // 27 Dec 2026: an answer whose email did not go keeps the card open until a later try gets it to them.
  ANSWER_NOT_SENT: (f) =>
    // `what` set: "maybe_sent" may already be in their inbox; anything else is no partner address, so no later try can work.
    f.what === "maybe_sent"
      ? { waiting: "someone to check whether the answer went", why: "the send broke off, and sending it again could give them two copies", clear: "nothing: a chief of staff is checking", selfClearing: false }
      : f.what
      ? { waiting: "someone to pass the answer on", why: "there is an answer, and there is no partner address to email it to", clear: "reply with who should get it", selfClearing: false }
      : { waiting: "the email with the answer to go out", why: "there is an answer, and the email carrying it did not go", clear: "nothing: the email is sent again by itself", selfClearing: true },
  /*
   * NEVER A KEY BY EMAIL FROM A PARTNER (15 Nov 2026, wc_c548d043). The preview email told Scooter to email twelve
   * `SECRET NAME=<value>` lines; his standing hold is no passwords or keys over email, either way, and they were the
   * developer's infrastructure keys. A missing key is the developer's to add: she is told by name (a note on her desk,
   * `webPropertyChange.ts#tellDeveloperKeysMissing`); the partner is told only that it is being handled.
   */
  MISSING_SECRET: (f) => ({
    waiting: `a key the site needs (${f.what ?? "named to the developer"})`,
    why: `the vault has no entry for it yet${f.searched ? ` (looked for: ${f.searched})` : ""}; the developer has been told and adds it herself, and everything that does not need it is going ahead meanwhile`,
    clear: "nothing — never send a key or password by email; the feature that needs it ships once the developer has added it, and you hear when it does",
    selfClearing: true,
  }),
  MAC_ASLEEP: (f) => ({
    waiting: "the Mac",
    why: `builds and sessions run on Sequoia's Mac, day and night whenever it is on, and no machine picked this job up before its queue ceiling — the Mac was asleep, its lid closed, or off power${f.why ? `; this job is ${f.why}` : ""}`,
    clear: `nothing — it resumes by itself the next time the Mac is open; if it stays stuck, reply ${q("try again")}`,
    selfClearing: true,
  }),
  SEAT_RESET: (f) => ({
    waiting: "the subscription plan to reset",
    why: "both Claude Code and Codex reported their plan is out of usage for now",
    clear: `nothing — it resumes by itself${f.at ? ` at ${f.at}` : " when the plan resets"}; no attempt is charged and nothing is lost`,
    selfClearing: true,
  }),
  DNS_RECORD: (f) => {
    const r = f.record;
    const txt = r?.txtName && r?.txtValue ? `, and TXT ${r.txtName} → ${r.txtValue}` : "";
    return {
      waiting: `a DNS record at your registrar for ${r?.host ?? "the host"}`,
      why: `${r ? r.host.split(".").slice(-2).join(".") : "the domain"} is not a Cloudflare zone in the firm's account, so Cloudflare cannot add the record itself; until it exists the site is live at ${r?.liveAt ?? "its pages.dev address"}`,
      clear: `nothing to email — at your DNS provider add ${r?.type ?? "CNAME"} ${r?.name ?? "<name>"} → ${r?.target ?? "<target>"}${txt}; I check every ${DNS_RECHECK_MINUTES} minutes, day and night, for ${DNS_WAIT_DAYS} days and email you the moment it is live`,
      selfClearing: true,
    };
  },
  DRIVE_EMPTY: (f) => ({
    waiting: `the files in the Drive folder you named${f.what ? ` (${f.what})` : ""}`,
    why: "the folder is still empty, or not yet shared with the firm's Drive account; everything that does not need those files is going ahead",
    clear: `nothing to email — put the files in the folder (shared with sequoia@westpeek.ventures) and they are loaded within ${DRIVE_RECHECK_MINUTES} minutes, day or night, no new email needed; if it is the wrong folder, reply with the right link`,
    selfClearing: true,
  }),
  PRIVATE_HELD: (f) => ({
    waiting: "a word from you",
    why: `the privacy check stopped the work before it was published, and nothing was pushed from this round: ${(f.why ?? "a private document was in what would have been published").slice(0, 450)}`,
    clear: `reply ${q("changes:")} and ask for it without that document's words, figures and names, send a copy that can be read, or reply ${q("drop it")}`,
  }),
  TRIED_AND_STOPPED: (f) => ({
    waiting: "a word from you",
    why: `I tried this ${f.what ?? "three times"} and could not finish: ${(f.why ?? "the run stopped on our side").slice(0, 300)}`,
    clear: `reply ${q("try again")} to run it once more, ${q("changes: <what to change>")} to change the ask, or ${q("drop it")} to close it`,
  }),
};

export const PORTER_WAIT_KINDS = Object.keys(PORTER_WAITS) as PorterWaitKind[];

/** The Mac's held-back stop, by its tag (`PRIVATE_HELD` in scripts/lib/push-checked.mjs; tests/privacyBeforePush.test.ts holds them equal). */
export const PRIVATE_HELD_STOP = "NAMED STOP [PRIVATE_HELD]";
/** Held work the Mac could not move off its branch (`HELD_STUCK`, same file): the chief of staff is told. */
export const HELD_STUCK_STOP = "NAMED STOP [HELD_WORK_STUCK]";

/** What the check said, without the Mac's tag and its own advice: the wait says how to clear it. */
export function privateHeldWhy(reason: string): string {
  const said = reason.slice(reason.indexOf(PRIVATE_HELD_STOP) + PRIVATE_HELD_STOP.length).split(". What you can do:")[0] ?? "";
  return said.replace(/^\s*Nothing was pushed[^:]*:/, "").trim();
}

/** The three parts, filled. */
export function porterWait(kind: PorterWaitKind, fill: PorterWaitFill = {}): PorterWait {
  return PORTER_WAITS[kind](fill);
}

/**
 * THE ONE PARAGRAPH a block, a notice and an email all carry for a wait. "Waiting on … Why … To
 * clear it by email: …" — three labelled parts, always in this order, never one missing.
 */
export function waitDetail(kind: PorterWaitKind, fill: PorterWaitFill = {}): string {
  const w = porterWait(kind, fill);
  return `Waiting on: ${w.waiting}. Why: ${w.why}. To clear it by email: ${w.clear}.`;
}

/** The three parts as three bullets, for a labelled section in an email. */
export function waitBullets(kind: PorterWaitKind, fill: PorterWaitFill = {}): string[] {
  const w = porterWait(kind, fill);
  return [`Waiting on: ${w.waiting}`, `Why: ${w.why}`, `To clear it by email: ${w.clear}`];
}

/**
 * The line the DEVELOPER gets for a key the vault lacks: the name, where to get one, how to add it. Never in a partner
 * email (`SECRET_BY_EMAIL` below is what a partner-facing text may never carry).
 */
export function missingSecretLine(name: string, vendorUrl?: string | null, searched?: string | null): string {
  return `${name}${vendorUrl ? ` (create one at ${vendorUrl})` : ""}: not in the vault${searched ? ` (looked for: ${searched})` : ""}; add it with vault:set ${name}`;
}

/** A partner-facing text asking anyone to send a secret or key by email. A safety check: partner mail never matches. */
export const SECRET_BY_EMAIL: readonly RegExp[] = [/\bSECRET\s+[A-Z<][A-Z0-9_<>]*\s*=/, /=<value>/i, /\b(?:email|send|reply with)\b[^.\n]{0,60}\b(?:key|secret|password|token)\b[^.\n]{0,40}\bto\s+\S+@/i];

/**
 * What a wait text must NOT contain — the words that send a partner somewhere other than their
 * inbox. Read by the test and by the validator against every rendered kind.
 */
export const WAIT_TEXT_FORBIDDEN: readonly RegExp[] = [/\bon the card\b/i, /\bopen (the|your) card\b/i, /\bask sequoia\b/i, /\bask scooter\b/i, /https?:\/\/[^\s]*joinwestpeek\.com\/(work|home)/i, /\bon Home\b/, /\b(on|from) the Work page\b/i];
