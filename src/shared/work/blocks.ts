import type { ActionAsk } from "../email/execEmail";
/**
 * What a block has to say, and what the owner can do about it (16 Sep 2026).
 *
 * ─── The review that produced this, in the operator's words ─────────────────────────────────
 *
 * "parker is blocked on an assignment i gave him and i dont understand what he is blocked on and
 * how to help him myself … the reasoning sounds too technical."
 *
 * She was right, and the card proves it. Parker's October Workshop read:
 *
 *   "Could not finish after 3 attempts. Last attempt: DISCOVER: the judgement pass failed: the
 *    judgement was routed to the search model. Decide what to do with it: reassign, rewrite the
 *    brief, or cancel."
 *
 * Four things are wrong with that sentence and all four are fixed here rather than reworded:
 *
 *   1. IT NEVER SAYS WHAT HE WAS DOING. "Could not finish" — finish what? The assignment was "a
 *      packet on workshops much like he does for rooms" and the block does not contain the word
 *      workshop.
 *   2. THE CAUSE IS WRITTEN FOR AN ENGINEER. "DISCOVER", "the judgement pass", "routed to the
 *      search model" are three internal names in eleven words.
 *   3. IT ASKS HER FOR SOMETHING SHE CANNOT GIVE. "Reassign, rewrite the brief, or cancel" — none
 *      of those would have helped, because the cause was a wiring fault no brief can reach. The
 *      block asked the wrong person.
 *   4. THERE IS NO BUTTON. Even where the answer IS hers, the card is a dead end: the only way to
 *      act was to reassign it to a human or mark it done, both of which put a lie on the record.
 *
 * ─── So a block is four sentences and at least one door ─────────────────────────────────────
 *
 *   trying  — the assignment in the words it was given in, never an internal job key;
 *   stopped — ONE sentence a non-engineer understands, and the strict half of this file:
 *             `plainLanguageProblems` refuses a stack trace, an error code, a table or column
 *             name, a function name, an internal stage name or a second sentence;
 *   needed  — the specific thing that would clear it;
 *   who     — Sequoia, Scooter, or an engineer. Naming the wrong person is how a block rots.
 *
 * `stopped` IS OURS AND NEVER THE MODEL'S. An employee's own words land in `needed`, where a
 * question phrased for a person belongs; the sentence that explains the situation is written here
 * so it can be held to a standard. A cause that cannot be said in one plain sentence is a badly
 * modelled block, and the catalogue below is short for that reason.
 */

/*
 * THE DOORS.
 *
 * The first four answer a block that is a QUESTION — she knows something the employee does not.
 * The last four answer a block that is a FAULT — nobody is waiting on her judgement, something in
 * the machinery refused the work, and until 17 Sep 2026 she had no way to touch any of it. That
 * night a card failed three times because one lane's account was empty, and the only fix in
 * existence was someone editing a database row. RETRY, ANOTHER_LANE, PAUSE_LANE and HAND_ON are
 * that fix, in her hands, on the card.
 */
import type { LaneFailureKind } from "../ai/laneFailure";
import type { PorterWait } from "./porterWaits";

export const BLOCK_ACTIONS = ["ANSWER", "CHANGE", "DROP", "ESCALATE", "RETRY", "ANOTHER_LANE", "PAUSE_LANE", "HAND_ON"] as const;
export type BlockActionKey = (typeof BLOCK_ACTIONS)[number];

export const BLOCK_PROVIDERS = ["SEQUOIA", "SCOOTER", "ENGINEER"] as const;
export type BlockProvider = (typeof BLOCK_PROVIDERS)[number];

export interface BlockAction {
  key: BlockActionKey;
  /** The button, in the words the owner would use. */
  label: string;
  /** One line under the button saying what pressing it does. */
  hint: string;
  /**
   * For ANSWER: fixed choices, when the answer is a yes or a no rather than a sentence. A choice
   * key the server knows about also DOES something (see `answerBlock`); an unknown one is just
   * the text of the answer.
   */
  choices?: Array<{ key: string; label: string }>;
}

export interface Block {
  reason: BlockReason;
  /** What the employee was trying to do, in the words the work was given in. */
  trying: string;
  /** What stopped them. One plain sentence. */
  stopped: string;
  /** What would clear it, specifically. */
  needed: string;
  /** Who can provide that. */
  who: BlockProvider;
  actions: BlockAction[];
}

/**
 * Every shape of block this system can produce. Nine, and that is the whole list — a tenth means
 * a new way for work to stop, which is a thing worth naming rather than a string a service
 * invented on the way past.
 */
export const BLOCK_REASONS = [
  "a_question_for_you",
  "permission_to_open_a_page",
  "tried_and_could_not_finish",
  "stopped_part_way",
  // 23 Dec 2026: a daily limit cannot change on a retry, so the card stops on the first try, tells him which limit and
  // asks nothing of him (no re-ask, no retry door). He asks again tomorrow.
  "daily_limit_reached",
  "the_request_is_gone",
  "nothing_good_enough_to_send",
  "nothing_new_since_last_time",
  "the_brief_is_missing",
  "the_file_would_not_build",
  "asked_for_something_this_work_cannot_do",
  // 17 Sep 2026 — a lane refused the work, or there was no lane left to try. The two shapes of
  // technical stop. Before these, both wore `tried_and_could_not_finish`, which says "they tried
  // three times" and offers her answers that could not possibly have helped.
  "a_lane_refused_the_work",
  "no_lane_could_take_the_work",
  // 25 Dec 2026: a refused push (#752) is a key the developer gives, not a fault a retry or a deploy clears.
  "the_push_was_refused",
  // 27 Dec 2026: the hourly check on Wren and Walker themselves (quiet, stuck or costly). Ours to fix.
  "found_not_working",
] as const;
export type BlockReason = (typeof BLOCK_REASONS)[number];

/**
 * The reasons that are a FAULT rather than a question for her.
 *
 * They read differently on the Work page, they carry the lane doors, and they nag on a gentler
 * interval — a dead lane may fix itself and she cannot act on one at two in the morning.
 */
export const TECHNICAL_BLOCK_REASONS: ReadonlyArray<BlockReason> = ["a_lane_refused_the_work", "no_lane_could_take_the_work"];

export function isTechnicalBlock(reason: string | null | undefined): boolean {
  return TECHNICAL_BLOCK_REASONS.includes((reason ?? "") as BlockReason);
}

/**
 * WORK THAT FAILED ON OUR SIDE (25 Dec 2026). Scooter was asked to "tell Porter what to do differently" after a
 * `git worktree add` on the Mac failed: there was nothing he could tell it. These stop on an engineer, with
 * Porter repairing: no answer, change or drop door, and no partner email.
 */
export const OUR_SIDE_REASONS: ReadonlyArray<BlockReason> = [
  "tried_and_could_not_finish",
  "stopped_part_way",
  "nothing_good_enough_to_send",
  "the_brief_is_missing",
  "found_not_working",
];

export function isOurSideReason(reason: string | null | undefined): boolean {
  return OUR_SIDE_REASONS.includes((reason ?? "") as BlockReason);
}

export const OUR_SIDE_NEEDED = "This stopped on our side and is ours to fix. Nothing is needed from you.";
export const PUSH_REFUSED_NEEDED = "Give the Mac's GitHub key write access to that repository, then try it again.";

const ANSWER = (label: string, hint: string, choices?: BlockAction["choices"]): BlockAction => ({ key: "ANSWER", label, hint, ...(choices ? { choices } : {}) });
const CHANGE: BlockAction = { key: "CHANGE", label: "Change what you asked for", hint: "Rewrite the job. They start again from your new words." };
const DROP: BlockAction = { key: "DROP", label: "Drop it", hint: "Decide it is not worth doing. Kept on the record with your reason, and they stop asking." };
const ESCALATE: BlockAction = { key: "ESCALATE", label: "Send it to an engineer", hint: "Nobody here can answer this one. It goes to whoever maintains the system, with what they need to fix it." };

/*
 * THE FOUR DOORS A FAULT NEEDS, and what each actually does on the server (services/blocks.ts).
 * Every hint says the real consequence, including how long a parked lane stays parked — a button
 * whose effect she has to guess at is a button she will not press.
 */
const RETRY: BlockAction = {
  key: "RETRY",
  label: "Try it again now",
  hint: "Puts the work straight back in the queue. Worth a press when whatever stopped it has since been fixed — a setting changed, an account topped up, the Mac switched back on.",
};

/**
 * THE REASONS A "TRY AGAIN" BUTTON BELONGS ON (1 Oct 2026).
 *
 * Parker's November Room stopped, the owner opened the card, and the only doors were "type an answer",
 * "rewrite the job", "drop it" and "send it to an engineer" — nothing that said *try it again*, though the
 * cause was a setting she had since fixed. A stopped card must always be retryable by the person who owns it.
 *
 * Every reason EXCEPT the ones that exist to ask her something. A question wants an answer, not a retry; a
 * request that is gone, a daily limit that is used up, or a job these steps cannot do will fail the same way however often
 * it is sent back, so offering a retry there would be a button that wastes an attempt and teaches her to
 * stop pressing buttons.
 */
/** THE ONE "NEVER RETRY" LIST (1 Jan 2027). Every door that puts a stopped card back to work reads this one. */
export const NEVER_RETRY_REASONS: ReadonlyArray<string> = [
  "a_question_for_you",
  "permission_to_open_a_page",
  "the_request_is_gone",
  "daily_limit_reached",
  "asked_for_something_this_work_cannot_do",
] satisfies ReadonlyArray<BlockReason>;

export const RETRYABLE_BLOCK_REASONS: ReadonlyArray<BlockReason> = BLOCK_REASONS.filter((r) => !NEVER_RETRY_REASONS.includes(r));

/**
 * The doors a block offers, with "try it again" added where it belongs and is missing. Applied when a block
 * is DESCRIBED and again when a stored block is READ BACK — the second matters most: a block stores its
 * doors as JSON at the moment the card stops, so a card that stopped before this existed (the one the owner
 * is looking at) would otherwise keep its old list for ever.
 */
export function withRetryDoor(actions: BlockAction[], reason: string | null | undefined): BlockAction[] {
  if (!RETRYABLE_BLOCK_REASONS.includes((reason ?? "") as BlockReason)) return actions;
  if (actions.some((a) => a.key === "RETRY")) return actions;
  return [RETRY, ...actions];
}
const ANOTHER_LANE = (lane: string): BlockAction => ({
  key: "ANOTHER_LANE",
  label: "Send it to a different model",
  hint: `Stands ${lane} down for six hours and puts the work back in the queue, so the next run has to take the next lane instead.`,
});
const PAUSE_LANE = (lane: string): BlockAction => ({
  key: "PAUSE_LANE",
  label: "Stop using this one",
  hint: `Stands ${lane} down for a week, for every card and not just this one, and puts the work back in the queue. It comes back on its own.`,
});
const HAND_ON: BlockAction = {
  key: "HAND_ON",
  label: "Give it to somebody else",
  hint: "Pick a different employee. They start it again from the beginning, with a note saying why it moved.",
};

/** "once", "twice", "3 times": a block states the count it was given, never a fixed one (24 Dec 2026). */
function timesInWords(n: number): string {
  return n === 1 ? "once" : n === 2 ? "twice" : n === 3 ? "three times" : `${n} times`;
}

export interface BlockFacts {
  /** The assignment, in the words it was given in. */
  trying: string;
  /** Who is carrying it. */
  employee: string;
  /** The employee's own question or account, where the reason has one. */
  detail?: string;
  /** How many runs the card actually took. Left out when the caller does not know: no count is stated. */
  attempts?: number;
  /** The page a permission block is about. */
  url?: string;
  /** Overrides the catalogue's default when the work belongs to Scooter's office. */
  who?: BlockProvider;
  /** The route that refused the work, named the way she would name it ("Anthropic", "OpenRouter"). */
  lane?: string;
  /** Which way it refused — see shared/ai/laneFailure.ts. */
  laneKind?: LaneFailureKind;
  /** The vendor's own sentence, used VERBATIM where it is readable and dropped where it is not. */
  vendorWords?: string;
  /** Requests left unfinished when a session used its run allowance. */
  runLimitUnfinished?: readonly string[];
}

/**
 * THE VENDOR'S OWN WORDS, OR NONE OF THEM.
 *
 * "your credit balance is too low to access the Anthropic API" is the single most useful thing
 * anybody could have put in front of her on 17 Sep, and no paraphrase of ours beats it. But an
 * adapter hands back whatever the vendor felt like sending, which is sometimes a stack trace, a
 * column name or a page of HTML — so the quote is offered to the SAME standard as the rest of the
 * sentence, and dropped silently if it fails. What is dropped is never lost: the raw text is kept
 * on the card behind "show me what it said".
 */
export function usableVendorWords(words: string | null | undefined): string {
  const said = (words ?? "").replace(/\s+/g, " ").trim().replace(/[.!?]+$/, "");
  if (said.length < 12 || said.length > 120) return "";
  // Judged inside the sentence it will actually live in, not on its own.
  return plainLanguageProblems(`The lane refused the work — "${said}".`).length === 0 ? said : "";
}

/** What a lane did, in one plain sentence, with the vendor quoted when the quote is readable. */
function laneRefusal(f: BlockFacts): string {
  if (f.laneKind === "LEVER") return "The spend setting is on Free only, and this work needs a paid model, so it was held back.";
  const lane = (f.lane ?? "").trim() || "The lane it tried";
  const named = lane === "The lane it tried" ? lane : `The ${lane} lane`;
  const quote = usableVendorWords(f.vendorWords);
  if (quote) return `${named} refused the work — "${quote}".`;
  if (f.laneKind === "CREDIT") return `${named} turned the work away because the account behind it has run out of credit.`;
  if (f.laneKind === "CREDENTIAL") return `${named} would not let the work in, because the firm is no longer signed in to it.`;
  if (f.laneKind === "RATE_LIMIT") return `${named} is turning work away for now because too much has been sent to it at once.`;
  return `${named} refused the work and gave no reason anybody here can read.`;
}

/**
 * The catalogue. Each entry writes the three sentences from facts and names the doors.
 *
 * WHY A FUNCTION AND NOT A STRING TABLE. The sentences have to carry the specifics — which
 * employee, which page, which month's packet — or they become a generic apology. What the table
 * fixes is the SHAPE: an entry cannot exist without a plain `stopped`, a `needed` and a door.
 */
const CATALOGUE: Record<BlockReason, (f: BlockFacts) => Omit<Block, "reason" | "trying">> = {
  a_question_for_you: (f) => ({
    stopped: `${f.employee} needs something from you before this can go any further.`,
    needed: f.detail?.trim() || "An answer to the question above.",
    who: f.who ?? "SEQUOIA",
    actions: [ANSWER("Answer it", `Type your answer. ${f.employee} reads it on the next run and carries on from where they stopped.`), CHANGE, DROP],
  }),

  permission_to_open_a_page: (f) => ({
    stopped: `${f.employee} wants to open a web page and needs your say-so first.`,
    needed: `Say whether ${f.employee} may open ${f.url ?? "the page it named"}.`,
    who: f.who ?? "SEQUOIA",
    actions: [
      ANSWER("Answer it", "Yes lets them read the page now. No sends them back to finish without it.", [
        { key: "allow_page", label: "Yes — open it" },
        { key: "deny_page", label: "No — carry on without it" },
      ]),
      DROP,
    ],
  }),

  // The OUR_SIDE_REASONS. The caller's `detail` is the diagnosis: it is stored on the card (`block_raw`) for
  // whoever repairs it, and is never put to a partner as a question.
  tried_and_could_not_finish: (f) => ({
    stopped: `${f.employee} ${f.attempts ? `tried ${timesInWords(f.attempts)} and ` : ""}could not get this done.`,
    needed: OUR_SIDE_NEEDED,
    who: "ENGINEER",
    actions: [RETRY],
  }),

  stopped_part_way: (f) => {
    const stopped = f.runLimitUnfinished
      ? `${f.employee} stopped at the run limit before this was finished.`
      : `${f.employee} used every attempt on this and it stopped without reporting.`;
    const left = f.runLimitUnfinished?.join("; ").slice(0, 300);
    const needed = left
      ? blockWaitDetail({ trying: f.trying, stopped: `${stopped} Left undone: ${left}`, needed: OUR_SIDE_NEEDED, who: "ENGINEER", actions: [RETRY] })
      : OUR_SIDE_NEEDED;
    return { stopped, needed, who: "ENGINEER", actions: [RETRY] };
  },

  found_not_working: (f) => ({
    stopped: `${f.employee} was checked and is not working as they should.`,
    needed: OUR_SIDE_NEEDED,
    who: "ENGINEER",
    actions: [RETRY],
  }),

  // `detail` names the limit in his words ("briefings", "outside email"). Nothing is asked of him: the shape is kept whole
  // by `blockWaitDetail`, so the email and the card say "ask again tomorrow", never "reply with your answer".
  the_push_was_refused: (f) => ({
    stopped: `${f.employee} did the work, and the code repository refused the push.`,
    needed: PUSH_REFUSED_NEEDED,
    who: "SEQUOIA",
    actions: [RETRY, DROP],
  }),

  daily_limit_reached: (f) => ({
    stopped: `${f.employee} stopped because today's limit on ${f.detail?.trim() || "this"} is used up.`,
    needed: `Waiting on: tomorrow, when the daily limit starts over. Why: ${f.employee} stopped because today's limit on ${f.detail?.trim() || "this"} is used up (what was asked for: ${f.trying.replace(/\s+/g, " ").trim().slice(0, 120)}). To clear it by email: nothing from you, ask again tomorrow.`,
    who: f.who ?? "SEQUOIA",
    actions: [DROP],
  }),

  the_request_is_gone: (f) => ({
    stopped: `What ${f.employee} was asked to build is no longer on the list, so there is nothing to work on.`,
    needed: "Your word to drop it, or a new email to os@joinwestpeek.com asking for the thing again.",
    who: f.who ?? "SEQUOIA",
    actions: [DROP, ESCALATE],
  }),

  nothing_good_enough_to_send: (f) => ({
    stopped: `${f.employee} looked and found nothing solid enough to put in front of you.`,
    needed: OUR_SIDE_NEEDED,
    who: "ENGINEER",
    actions: [RETRY],
  }),

  nothing_new_since_last_time: (f) => ({
    stopped: `Everything ${f.employee} found this time you have already seen.`,
    needed: f.detail?.trim() || "Say whether to widen the search, or leave it until next time.",
    who: f.who ?? "SEQUOIA",
    actions: [ANSWER("Answer it", `Type what to widen to, and ${f.employee} runs it again.`), DROP],
  }),

  the_brief_is_missing: (f) => ({
    stopped: `${f.employee} cannot tell what was actually being asked for here.`,
    needed: OUR_SIDE_NEEDED,
    who: "ENGINEER",
    actions: [RETRY],
  }),

  /*
   * SHE ASKED FOR SOMETHING THESE STEPS DO NOT DO, AND SAYING SO IS THE CORRECT ANSWER.
   *
   * The tenth reason, and the one the whole instruction-interpretation pass exists to produce.
   * Before it, a chain that could not honour part of what she typed did the default and reported
   * success — the "runs but inert" failure with a completed card on top of it. A stage whose input
   * includes prose it cannot carry now stops and hands it back, with the part it cannot do named.
   *
   * ANSWER and CHANGE are both offered because both are real: she may tell the employee how to
   * handle that part, or rewrite the job without it. DROP is there because deciding it is not
   * worth doing is also an answer.
   */
  asked_for_something_this_work_cannot_do: (f) => ({
    stopped: `${f.employee} can do most of what you asked for here, but not all of it.`,
    needed: f.detail?.trim() || `Say how you want the rest handled, or rewrite the job without it.`,
    who: f.who ?? "SEQUOIA",
    actions: [
      ANSWER("Answer it", `Say how you want that part handled. ${f.employee} starts again with your answer in front of them.`),
      CHANGE,
      DROP,
    ],
  }),

  /*
   * A LANE REFUSED THE WORK — 17 Sep 2026, and the reason this whole file grew four doors.
   *
   * THE BLOCK THAT SHOULD HAVE EXISTED THAT NIGHT. What she got instead was "Open · queued — picked
   * up within 5 min", three times over fourteen minutes, while the direct Anthropic lane answered
   * every attempt with "your credit balance is too low to access the Anthropic API".
   *
   * WHO IS "SEQUOIA", NOT "ENGINEER", AND THAT IS THE WHOLE POINT. Every fix for tonight's failure
   * was hers: send it elsewhere, stand that lane down, top the account up, or hand the card on.
   * Calling it an engineering fault would have been true of the wiring and useless to her.
   *
   * THE STATUS CODE IS NOT THE HEADLINE and does not appear in `stopped` at all — `plainLanguage
   * Problems` would refuse it anyway. It is kept on the card, behind a disclosure, for whoever
   * wants it.
   */
  a_lane_refused_the_work: (f) => ({
    stopped: laneRefusal(f),
    needed:
      f.laneKind === "LEVER"
        ? "Set the spend setting to Moderate on the AI page, then try it again — or drop it for this month."
        : f.laneKind === "CREDIT"
        ? `Send it to a different model, or put more credit on the ${f.lane ?? "account it uses"} account.`
        : f.laneKind === "CREDENTIAL"
          ? `Send it to a different model, or get the firm signed in to ${f.lane ?? "that one"} again.`
          : f.laneKind === "RATE_LIMIT"
            ? "Send it to a different model, or try it again in a little while."
            : "Send it to a different model, stand that one down, or try it again.",
    who: f.who ?? "SEQUOIA",
    // A setting, not a lane: standing a lane down or sending it elsewhere cannot change it, and
    // offering those would be the same wrong doors this block exists to remove.
    actions: f.laneKind === "LEVER" ? [RETRY, HAND_ON, DROP] : [
      ANOTHER_LANE(f.lane ?? "that one"),
      PAUSE_LANE(f.lane ?? "that one"),
      RETRY,
      HAND_ON,
      DROP,
      // Money and sign-in are hers. A lane that is simply broken is not.
      ...(f.laneKind === "CREDIT" || f.laneKind === "CREDENTIAL" ? [] : [ESCALATE]),
    ],
  }),

  /*
   * NOTHING LEFT TO TRY. Distinct from the above because no single lane is at fault and standing
   * one down would make it worse — every one is already off, kill-switched or unaffordable.
   */
  no_lane_could_take_the_work: (f) => ({
    stopped: `${f.employee} had nowhere to send this — every model the firm can use is switched off or unavailable.`,
    needed: "Turn at least one of them back on from Integrations, or send this to an engineer.",
    who: f.who ?? "SEQUOIA",
    actions: [RETRY, HAND_ON, DROP, ESCALATE],
  }),

  the_file_would_not_build: (f) => ({
    stopped: `${f.employee} finished the work but the document would not come out as a file.`,
    needed: "Nobody here can fix this one — the part that makes the file is broken and needs an engineer.",
    who: "ENGINEER",
    actions: [ESCALATE, DROP],
  }),
};

/** Write a block from its reason and the facts of the card. */
export function describeBlock(reason: BlockReason, facts: BlockFacts): Block {
  const rest = CATALOGUE[reason](facts);
  return { reason, trying: facts.trying.trim(), ...rest, actions: withRetryDoor(rest.actions, reason) };
}

/**
 * The one paragraph a person reads on the card. Kept here so the page, the notice, the email and
 * `next_action` all say the same words — a block that reads one way on Home and another in the
 * inbox is two blocks.
 */
export function blockSentence(b: Block): string {
  const who =
    b.who === "ENGINEER"
      ? "This one needs an engineer."
      : b.who === "SCOOTER"
        ? "Scooter can settle this."
        : "You can settle this.";
  // R7 FOR EVERY KIND (6 Oct 2026): the same three parts Porter's waits carry — what is waiting, why,
  // and the reply that clears it — composed in ONE place (shared/work/porterWaits.ts#blockWait).
  // A limit that starts over tomorrow has nobody to "settle" it.
  if (b.reason === "daily_limit_reached") return blockWaitDetail(b);
  return `${blockWaitDetail(b)} ${who}`;
}

// ── The standard, enforced ────────────────────────────────────────────────────────────────────

/*
 * WHAT IS BANNED FROM `stopped`, AND WHY EACH ONE IS ON THE LIST.
 *
 * Every pattern here was in a real block reason this repo produced. The point is not tidiness: a
 * partner who reads "asset_id null on evt_deck" learns nothing and cannot act, so the sentence has
 * failed at the only job it has. Where the underlying cause genuinely is one of these things, the
 * block is an ENGINEER block and says so in plain words — it does not paste the cause in.
 */
const BANNED: ReadonlyArray<{ pattern: RegExp; why: string }> = [
  { pattern: /\b[a-z][a-z0-9]*_(id|json|at|url|key|md|by|count|usd|name|type|scope|stage|text|reason|mode)\b/i, why: "a column name" },
  { pattern: /\b(work_card|evt_\w+|ai_\w+|firm_user|approval_\w+|scheduled_job|provider_\w+|network_\w+)\b/i, why: "a table name" },
  { pattern: /\b[A-Za-z_][A-Za-z0-9_]*\(\)/, why: "a function name" },
  { pattern: /\b(null|undefined|NaN)\b/, why: "a programming value" },
  { pattern: /\b(HTTP|status)\s*[1-5][0-9]{2}\b|\[code:|\bSQLITE_|\bECONN|\bETIMEDOUT\b/i, why: "an error code" },
  { pattern: /\b\w+Error\b|\bstack trace\b|\bat [\w./]+:\d+/i, why: "a stack trace" },
  { pattern: /\b(DISCOVER|CONCEPTS|PACKET|RESEARCH|VENUES|QUEUED|IN_PROGRESS|BLOCKED_DEFERRED|EGRESS_BLOCKED|PREFLIGHT_BLOCKED|BUDGET_BLOCKED|ROOM_PACKET|BLOG_HELP|PRODUCTIONS_\w+|DECK_REWORK|TLC_\w+|CHIEF_HEALTH)\b/, why: "an internal stage or job name" },
  { pattern: /\b[a-z]+[A-Z][A-Za-z0-9]*\b/, why: "an internal identifier" },
  { pattern: /\b(the model|the router|a token|the prompt|the endpoint|the binding|the payload|the schema|the parser|the migration)\b/i, why: "a piece of the machinery" },
];

/**
 * Why this sentence is not fit for a partner to read. Empty means it is.
 *
 * ONE SENTENCE, and that is not a style rule. A cause that needs two sentences is nearly always
 * two causes wearing one block, and the second one is the one nobody acts on.
 */
export function plainLanguageProblems(stopped: string): string[] {
  const problems: string[] = [];
  const s = stopped.trim();
  if (s.length < 15) problems.push("it does not say anything");
  if (s.length > 200) problems.push("it is too long to be one plain sentence");
  // A full stop mid-string means a second sentence. A decimal or an abbreviation would not have a
  // space and a capital after it.
  if (/[.!?]\s+[A-Z]/.test(s)) problems.push("it is more than one sentence");
  if (!/[.!?]$/.test(s)) problems.push("it is not a finished sentence");
  for (const b of BANNED) if (b.pattern.test(s)) problems.push(`it contains ${b.why}`);
  return problems;
}

/** The same check over a whole block: the sentence, and the doors. */
export function blockProblems(b: Pick<Block, "trying" | "stopped" | "needed" | "who" | "actions">): string[] {
  const problems = plainLanguageProblems(b.stopped);
  if (!b.trying.trim()) problems.push("it does not say what the employee was trying to do");
  if (b.needed.trim().length < 5) problems.push("it does not say what would clear it");
  if (!BLOCK_PROVIDERS.includes(b.who)) problems.push("it does not say who can clear it");
  if (b.actions.length === 0) problems.push("it offers no way to act");
  // An ESCALATE-only block is legitimate; an ANSWER door that says nothing is not.
  for (const a of b.actions) {
    if (!BLOCK_ACTIONS.includes(a.key)) problems.push(`"${a.key}" is not a way to act`);
    if (!a.label.trim() || !a.hint.trim()) problems.push(`the "${a.key}" button does not say what it does`);
  }
  return problems;
}

/**
 * Proof that the catalogue itself passes, over every reason. Used by the validator and by the
 * tests; exported so neither has to re-derive the fact set.
 */
export function auditCatalogue(): Array<{ reason: BlockReason; problems: string[] }> {
  const facts: BlockFacts = {
    trying: "Build the October 2026 Workshop packet",
    employee: "Parker",
    url: "https://example.com/a-page",
  };
  return BLOCK_REASONS.map((reason) => ({ reason, problems: blockProblems(describeBlock(reason, facts)) }));
}

/*
 * ── EVERY KIND'S BLOCK, IN THE SAME THREE PARTS (R7 / R8 for every employee, 6 Oct 2026) ─────────
 *
 * Porter's waits are composed from a kind (porterWaits.ts). Every other employee's stop comes through the one
 * block door (`services/blocks.ts#blockCard`) as a catalogue `Block` — trying, stopped, needed, who,
 * doors. `blockWait` turns THAT into the same three parts, so the email a partner gets about Walker's
 * search or Parker's packet reads exactly like Porter's: what is waiting, why, and the reply that
 * clears it — and every clearing action is a reply, because `blockReplyDoor` below makes the words
 * the email offers ("drop it", "try again", "send it to an engineer") do what they say on any kind.
 */

/** The doors a block can offer, as far as an email reply can reach them. */
export type BlockReplyDoor = "ANSWER" | "DROP" | "RETRY" | "ESCALATE";

export interface BlockLike {
  trying: string;
  stopped: string;
  needed: string;
  who: string;
  actions: ReadonlyArray<{ key: string }>;
}

const cleanPart = (s: string) => s.replace(/\s+/g, " ").trim().replace(/[.\s]+$/, "");
/** A part with its own end: a question keeps its "?", anything else gets a full stop. */
const ended = (s: string) => (/[.?!]$/.test(s.trim()) ? s.trim() : `${s.trim()}.`);

/** The three parts of ANY kind's block. A `needed` already composed by `waitDetail` is kept whole. */
export function blockWait(b: BlockLike): PorterWait {
  const q = (s: string) => `"${s}"`;
  const keys = new Set(b.actions.map((a) => a.key));
  const doors = [
    keys.has("RETRY") ? `${q("try again")} to run it once more` : null,
    keys.has("DROP") ? `${q("drop it")} to close it` : null,
    keys.has("ESCALATE") ? `${q("send it to an engineer")} if it is not yours to answer` : null,
  ].filter(Boolean);
  const engineer = b.who === "ENGINEER";
  return {
    waiting: engineer ? "an engineer to fix something on our side" : cleanPart(b.needed) || "your answer",
    why: `${cleanPart(b.stopped)} (what was asked for: ${cleanPart(b.trying)})`,
    clear: engineer
      ? `nothing from you — an engineer has it${doors.length ? `; or reply ${doors.join(", or ")}` : ""}`
      : `reply to this email with your answer and the work picks up from there${doors.length ? `; or reply ${doors.join(", or ")}` : ""}`,
    selfClearing: engineer,
  };
}

/** The three-part shape every kind's block reads in — the validator and the tests hold every reason to it. */
export const BLOCK_WAIT_SHAPE = /^Waiting on: .+[.?!] Why: .+[.?!] To clear it by email: .+[.?!]/s;

/** The one paragraph for any kind's block: three labelled parts, the same shape as `waitDetail`. */
export function blockWaitDetail(b: BlockLike): string {
  if (BLOCK_WAIT_SHAPE.test(b.needed.trim())) return b.needed.trim();
  const w = blockWait(b);
  return `Waiting on: ${ended(w.waiting)} Why: ${ended(w.why)} To clear it by email: ${ended(w.clear)}`;
}

/**
 * WHAT AN EMAIL REPLY TO A BLOCKED CARD DOES, read from its first words. The block email offers
 * "drop it", "try again" and "send it to an engineer"; a reply that leads with one of those (and the
 * block offers that door) takes it. Anything else is the ANSWER — the reply is the answer.
 */
export function blockReplyDoor(text: string, offered: ReadonlyArray<{ key: string }>): BlockReplyDoor {
  const t = text.trim().toLowerCase().replace(/^["'“]+/, "");
  const has = (k: string) => offered.some((a) => a.key === k);
  if (/^drop (it|this)\b/.test(t) && has("DROP")) return "DROP";
  if (/^(try (it )?again|retry)\b/.test(t) && has("RETRY")) return "RETRY";
  if (/^send (it |this )?to an engineer\b/.test(t) && has("ESCALATE")) return "ESCALATE";
  return "ANSWER";
}

/**
 * HOW MUCH OF A PARTNER'S ANSWER IS KEPT. Her reply is the job: a 1,317-character change list
 * (9 Oct 2026, Top Barz /entry) was cut at 1,000 and the rebuild lost its FAQ and "keep it in
 * preview". Every place that stores, reads or hands on her answer uses this one cap.
 */
export const PARTNER_ANSWER_MAX = 8000;

// ── The re-ask, for every employee (her ruling 21 Nov 2026) ──────────────────────────────────────

/** A fault on our side (a lane refused, or one of OUR_SIDE_REASONS): the reader has nothing to answer. */
export function isFaultOnOurSide(reason: string | null | undefined): boolean {
  return isTechnicalBlock(reason) || isOurSideReason(reason);
}

/**
 * THE ONE HONEST LINE (D5, stuck-cards plan 25 Dec 2026). A partner waiting on an emailed ask that stopped on our side
 * is told what broke, who has it and when he hears next, and asked nothing. It promises a time, never an outcome.
 */
const WHAT_BROKE: ReadonlyMap<BlockReason, string> = new Map<BlockReason, string>([
  ["a_lane_refused_the_work", "The tool doing the work turned it down"],
  ["no_lane_could_take_the_work", "None of our tools was free to take it on"],
  ["tried_and_could_not_finish", "The work was tried and did not finish"],
  ["stopped_part_way", "The work stopped part way"],
  ["nothing_good_enough_to_send", "What came out was not good enough to send"],
  ["the_brief_is_missing", "A note the work needs from our side is missing"],
  ["the_push_was_refused", "The finished work could not be saved"],
  ["the_file_would_not_build", "The finished file would not open correctly"],
  ["found_not_working", "A part of our system was checked and is not working"],
]);

export const STATUS_FAULT_REASONS: ReadonlyArray<BlockReason> = [...WHAT_BROKE.keys()];

/** A stop with an honest status line: ours to fix, nothing for the reader to answer. */
export function isStatusFault(reason: string | null | undefined): boolean {
  return WHAT_BROKE.has((reason ?? "") as BlockReason);
}

/** The next-update time a status line promises: past the 24 h follow-up, on the next whole hour, Central. Pure. */
export function nextUpdateBy(now: Date): string {
  const hour = 3_600_000;
  const at = new Date(Math.ceil((now.getTime() + 25 * hour) / hour) * hour);
  const day = at.toLocaleDateString("en-US", { weekday: "long", timeZone: "America/Chicago" });
  return `${day} ${at.toLocaleTimeString("en-US", { hour: "numeric", timeZone: "America/Chicago" })} CT`;
}

/**
 * The status email. The first one names a time the 24 h follow-up keeps; the follow-up is the last scheduled one, so
 * it promises no clock time that nothing would keep.
 */
export function faultStatusEmail(input: { title: string; reason: string; blockWho: string | null; cardId: string; followUp: boolean; quiet?: boolean; now: Date }): ReAskStage {
  const owner = input.blockWho === "SEQUOIA" ? "Sequoia" : "Porter";
  const broke = WHAT_BROKE.get(input.reason as BlockReason) ?? "The work stopped on our side";
  const when = "you will hear as soon as it is fixed or anything changes";
  const promise = input.followUp
    ? `${owner} is still fixing it; ${when}`
    : `${owner} is fixing it; ${input.quiet ? when : `next update by ${nextUpdateBy(input.now)}`}`;
  const tldr = `${broke}. ${promise}. Nothing for you to do.`;
  const asked = input.title.replace(/^From [^:]+@[^:]+:\s*/i, "").trim() || input.title;
  // Two labelled parts: the one sender refuses a partner email with fewer (`lintExecEmail`), and it then sends nothing.
  return {
    what: `${asked}: we're on it`,
    tldr,
    sections: [
      { label: "What you asked", bullets: [asked] },
      { label: "On the card", bullets: [`https://os.joinwestpeek.com/#/work (card ${input.cardId})`] },
    ],
  };
}

/** The day a partner is told to expect it: two working days on, named in Central time. Pure. */
export function etaDay(now: Date): string {
  const day = (d: Date) => d.toLocaleDateString("en-US", { weekday: "long", timeZone: "America/Chicago" });
  let at = now;
  for (let left = 2; left > 0; ) {
    at = new Date(at.getTime() + 86_400_000);
    if (!["Saturday", "Sunday"].includes(day(at))) left--;
  }
  return day(at);
}

/** A stage notice the employee already writes for this wait (Porter's preview or plan), reused for the first re-ask. */
export interface ReAskStage {
  what: string;
  tldr: string;
  tldrBullets?: string[];
  sections: Array<{ label: string; bullets: string[] }>;
  ask?: ActionAsk;
}

/**
 * THE ONE RE-ASK WRITER, whoever's card it is (21 Nov 2026). Each re-ask is shorter and never in the same words: the first
 * (about 2 days on) is the wait in full (the employee's own stage notice when it has one); the second (about 9 days on) is
 * the ask and one line of why; every later one is the ask alone, with its count and day. Every one leads with the ask in
 * bold and the default (`ExecEmailInput.ask`), so its subject reads ACTION REQUIRED. Pure.
 */
export function reAskEmail(input: { nag: number; days: number; title: string; cardId: string; needed: string; nextAskAt: string; now: Date; stage?: ReAskStage | null; onUs?: boolean }): ReAskStage {
  const { nag, days, title, needed, stage } = input;
  // A fault of ours is never asked of anyone: no "waiting on you", no ask, only that we have it and by when.
  if (input.onUs) {
    return { what: `${title}: we're on it`, tldr: `We're on it, ETA ${etaDay(input.now)}. Nothing for you to do.`, sections: [{ label: "The card", bullets: [`The card: https://os.joinwestpeek.com/#/work (card ${input.cardId})`] }] };
  }
  const on = dayOf(input.nextAskAt);
  const ask: ActionAsk = stage?.ask ? { ...stage.ask, ifSilent: `${stage.ask.ifSilent.replace(/,? and I'll ask again in a couple of days$/, "")}, and I'll ask again on ${on}` } : reAskOf(needed, input.nextAskAt);
  const cardLine = `The card: https://os.joinwestpeek.com/#/work (card ${input.cardId})`;
  const daysWord = `${days} day${days === 1 ? "" : "s"}`;
  if (nag <= 1) {
    const lines = needed.split("\n").map((l) => l.replace(/^[•·\-*]\s+/, "").trim()).filter(Boolean);
    const carried = JSON.stringify(stage ?? {});
    const waiting = lines.length && !lines.every((l) => carried.includes(l)) ? [{ label: "What I'm waiting on", bullets: lines.slice(0, 12) }] : [];
    if (stage) return { ...stage, tldr: `A reminder, ${daysWord} on. ${stage.tldr}`, sections: [...waiting, ...stage.sections], ask };
    return { what: `${title}: still waiting on you`, tldr: `A reminder, ${daysWord} on.`, sections: [...waiting, { label: "The card", bullets: [cardLine] }], ask };
  }
  if (nag === 2) {
    return {
      what: `${title}: still waiting on you`,
      tldr: `A second reminder, ${daysWord} since I asked; nothing has moved without you.`,
      sections: [{ label: "Where it stands", bullets: [reAskContext(needed, title)] }, { label: "The card", bullets: [cardLine] }],
      ask,
    };
  }
  return { what: `${title}: still open`, tldr: `Reminder ${nag} (${dayOf(input.now.toISOString())}).`, sections: [{ label: "Waiting", bullets: [daysWord] }, { label: "The card", bullets: [cardLine] }], ask };
}

/** The ask a re-ask leads with when no stage notice says it: what the card waits on, as one reply, and the default. Pure. */
export function reAskOf(needed: string, nextAskAt: string): ActionAsk {
  const flat = needed.replace(/\s+/g, " ").trim();
  const clear = /To clear it by email:\s*(.+?)\.?$/i.exec(flat)?.[1];
  const waiting = /Waiting on:\s*(.+?)\.\s*Why:/i.exec(flat)?.[1];
  const reply = clear
    ? `${waiting ? `I need ${waiting}: ` : ""}${clear.charAt(0).toUpperCase()}${clear.slice(1)}`
    : `Reply to this email with ${flat ? `your answer (${flat.slice(0, 160)})` : "your answer"}`;
  return { reply, ifSilent: `I keep it where it is, carry on with anything that does not need you, and ask again on ${dayOf(nextAskAt)}` };
}

function dayOf(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "America/Chicago" });
}

function reAskContext(needed: string, title: string): string {
  const why = /Why:\s*(.+?)\.\s*To clear it/i.exec(needed.replace(/\s+/g, " "))?.[1];
  return why ? `Why it waits: ${why}.` : `It is the "${title}" job.`;
}
