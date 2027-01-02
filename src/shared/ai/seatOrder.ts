/**
 * WHICH ROUTE A CALL RUNS ON: ONE CHAIN LIST (owner, 4 Dec 2026, model plan draft 3; earlier orders 26 Oct–13 Nov 2026
 * are superseded).
 *
 * The list is DATA: `modelOrder.json` beside this file, read here for the Worker and by scripts/lib/model-roles.mjs
 * for the Mac's job runner. Work is placed by KIND, never by which system it lives in:
 *
 *   The kind tables live in modelOrder.json and docs/AI_GOVERNANCE.md#the-order-generated-from-modelorderjson is
 *   GENERATED from them (scripts/docs/render-model-order.mjs; a test fails when they differ). Shape, 18 Dec 2026:
 *   Claude seat → West Peek's Claude API while it has credit → Codex and agy (her plans; on until she flips her
 *   switch off) → free lanes for the public-text kinds (READING, BULK_WRITING) only. LP data and partner/chief text
 *   never reach a free lane that is not Cloudflare Workers AI (chiefs) or at all (LP).
 *
 * The Worker reaches the seats (through the Mac's seat claimer) and the free lanes; agy lanes run on the Mac only and
 * are skipped here BY NAME (`workerSkips`). The capped Claude API lane is a named hook: until Boss OS's cap ledger
 * endpoint exists it adds nothing the spend lever did not already allow.
 * Pure, so the order is testable without a router. `runAi` reads this list and nothing else for the order.
 */
import ORDER_TABLE from "./modelOrder.json";

export type WorkClass = "HIGH_STAKES" | "HARD_INTERNAL" | "READING" | "BULK_WRITING" | "FIRST_READ" | "LP";
export const WORK_KINDS: readonly WorkClass[] = Object.freeze(["HIGH_STAKES", "HARD_INTERNAL", "READING", "BULK_WRITING", "FIRST_READ", "LP"]);

export interface LaneStep { lane: string; model?: string; masked_only?: boolean }
interface LaneDef { company: string; where: string; worker?: string; mac?: string; free?: boolean; agy_group?: string; hook?: string }
const { $comment: _lanesComment, ...LANE_DEFS } = ORDER_TABLE.lanes as unknown as Record<string, LaneDef> & { $comment?: string };
void _lanesComment;
export const LANES: Readonly<Record<string, LaneDef>> = Object.freeze(LANE_DEFS as Record<string, LaneDef>);

/** The plan's lanes for a kind, first → last, as written in modelOrder.json (her backup lanes included). */
export function planLanes(kind: WorkClass): readonly LaneStep[] {
  return ((ORDER_TABLE.kinds as unknown as Record<string, { lanes: LaneStep[] }>)[kind]?.lanes ?? []) as readonly LaneStep[];
}

/*
 * HER OWN BACKUP ACCOUNTS (a switch, ON until she flips it off) (her rulings 10 Dec 2026: "replacing seq.tayolor claude with
 * info@westpeek claude and any mention of agy and codex taken out", amended "but i want agy and codex to be available
 * in a switch to flip manually if i want in the settings in the UX"). agy (both groups) and Codex run on HER plans, not
 * West Peek's: no kind uses them, the chiefs included, unless her switch is on (it is on until she flips it off, 18 Dec 2026);
 * then they come right after West Peek's own Claude (seat, then its API key while it has credit), Codex first, then
 * agy. A kind may name its own `backups_after` (repo work: the seat alone, so the API comes last, 1 Jan 2027).
 * Every other lane keeps the plan's kind and order.
 */
const BACKUP = (ORDER_TABLE as unknown as { backup: { lanes: string[]; seats: string[]; after: string[] } }).backup;
export const BACKUP_LANES: readonly string[] = Object.freeze([...BACKUP.lanes]);
/** The Worker seats (provider keys) that are her backup accounts (Codex). */
export const BACKUP_SEATS: readonly string[] = Object.freeze([...BACKUP.seats]);
const backupsAfter = (kind: WorkClass): readonly string[] =>
  (ORDER_TABLE.kinds as unknown as Record<string, { backups_after?: string[] }>)[kind]?.backups_after ?? BACKUP.after;

/** A kind's lanes with her backup switch off or on (on until she flips it, 18 Dec 2026). Pure. */
export function lanesFor(kind: WorkClass, backupOn: boolean): LaneStep[] {
  const steps = planLanes(kind);
  const own = steps.filter((s) => !BACKUP_LANES.includes(s.lane));
  if (!backupOn) return own;
  const backups = steps.filter((s) => BACKUP_LANES.includes(s.lane)).sort((a, b) => BACKUP_LANES.indexOf(a.lane) - BACKUP_LANES.indexOf(b.lane));
  let at = -1;
  const after = backupsAfter(kind);
  own.forEach((s, i) => { if (after.includes(s.lane)) at = i; });
  return [...own.slice(0, at + 1), ...backups, ...own.slice(at + 1)];
}

/** The lanes a kind runs on today: her backup switch is off unless a caller has read it as on. */
export function kindLanes(kind: WorkClass, backupOn = false): readonly LaneStep[] {
  return lanesFor(kind, backupOn);
}
export function hasSecondOpinion(kind: WorkClass): boolean {
  return (ORDER_TABLE.kinds as unknown as Record<string, { second_opinion?: boolean }>)[kind]?.second_opinion === true;
}

export interface ModelOrderRow {
  /** The subscription seats this kind may use on the Worker, in order (provider keys). */
  seats: readonly string[];
  /** Where the free lanes stand: ahead of the seats, behind them, or nowhere (LP: only in runAi's masked pass). */
  free: "FIRST" | "BEHIND_SEATS" | "NEVER";
  /** The free lanes (provider keys) in the order they are tried; any other free lane follows in catalogue order. */
  freeLanes: readonly string[];
}

/** A kind's Worker row, derived from its lanes: what the Worker can reach, in the plan's order. Pure. */
export function workerRowFor(kind: WorkClass, backupOn = false): ModelOrderRow {
  const steps = kindLanes(kind, backupOn).filter((s) => LANES[s.lane]?.worker && LANES[s.lane]?.where !== "mac");
  const seatAt = steps.findIndex((s) => !LANES[s.lane]!.free);
  const freeSteps = steps.filter((s) => LANES[s.lane]!.free && s.masked_only !== true);
  const firstFree = steps.findIndex((s) => LANES[s.lane]!.free && s.masked_only !== true);
  const unique = (xs: string[]) => [...new Set(xs)];
  return {
    seats: unique(steps.filter((s) => !LANES[s.lane]!.free).map((s) => LANES[s.lane]!.worker!)),
    free: freeSteps.length === 0 ? "NEVER" : seatAt < 0 || firstFree < seatAt ? "FIRST" : "BEHIND_SEATS",
    freeLanes: unique(freeSteps.map((s) => LANES[s.lane]!.worker!)),
  };
}

export const MODEL_ORDER: Readonly<Record<WorkClass, ModelOrderRow>> = Object.freeze(
  Object.fromEntries(WORK_KINDS.map((k) => [k, workerRowFor(k)])) as Record<WorkClass, ModelOrderRow>,
);
/** The rows with her backup switch on (Codex and agy after West Peek's own Claude plan, ahead of the API). */
const MODEL_ORDER_BACKUP_ON: Readonly<Record<WorkClass, ModelOrderRow>> = Object.freeze(
  Object.fromEntries(WORK_KINDS.map((k) => [k, workerRowFor(k, true)])) as Record<WorkClass, ModelOrderRow>,
);
/** A kind's Worker row as her backup switch stands for this call (off unless runAi read it as on). */
export function modelRow(kind: WorkClass, backupOn = false): ModelOrderRow {
  return (backupOn ? MODEL_ORDER_BACKUP_ON : MODEL_ORDER)[kind];
}

/** The lanes of a kind that a Worker path skips, each with its reason BY NAME (logged on the run's explanation). */
export function workerSkips(kind: WorkClass): Array<{ lane: string; reason: string }> {
  return kindLanes(kind).flatMap((s) => {
    const def = LANES[s.lane];
    if (!def) return [{ lane: s.lane, reason: "the chain list names a lane it does not define" }];
    if (def.where === "mac") return [{ lane: s.lane, reason: `${s.lane} runs on the Mac only (agy signs in with a file on the Mac), so the Worker skips it` }];
    if (def.where === "boss-os") return [{ lane: s.lane, reason: `${s.lane} is Boss OS's second Workers AI account; West Peek OS has no binding to it` }];
    if (def.hook) return [{ lane: s.lane, reason: `${s.lane} waits on Boss OS's cap ledger (${def.hook}); until it exists only what the spend lever already allows stands behind the chain` }];
    return [];
  });
}

/** Whether a kind's work leads on the seats and never takes an unmasked free lane (kinds 1 and 2, and the LP row). */
export const seatLed = (kind: WorkClass): boolean => MODEL_ORDER[kind].free === "NEVER";

export interface ImportanceMarkers {
  /** classifyContent's verdict, from THE ONE FENCE (lpFence): false for real LP data. */
  publicModelApproved: boolean;
  /** The legacy spelling of "this is LP data"; already folded into the fence, read again here so nothing can widen it. */
  confidential?: boolean;
  important?: boolean;
}

/** LP data: the fence said so, or the caller marked the call confidential. */
export function isPrivateWork(m: ImportanceMarkers): boolean {
  return !m.publicModelApproved || m.confidential === true;
}

/**
 * The kind of a Worker call. LP data is decided FIRST, so no other marker can move it out of the LP row. Then the
 * caller's own `kind`, when it names one; else `important` (a partner or outsider reads it) → HIGH_STAKES,
 * `seatFirst` (her "needs a strong model" writing: the brief, the Room packet, University) → BULK_WRITING, and
 * everything else (first reads, interpretation, sorting) → READING.
 */
export function workClassOf(m: ImportanceMarkers & { seatFirst?: boolean; interpretation?: boolean; kind?: string | null }): WorkClass {
  // A first read is the first_read kind whatever the email says (her ruling 9 Dec 2026, "stupid models shouldnt get the first read").
  if (m.kind === "FIRST_READ") return "FIRST_READ";
  if (isPrivateWork(m)) return "LP";
  // THE PLAN'S RULE: an unknown kind is refused, never read on another kind's order (boss-os models/README.md).
  if (m.kind != null && m.kind !== "" && !(WORK_KINDS as readonly string[]).includes(m.kind)) throw new Error(`${UNKNOWN_KIND}:${String(m.kind).slice(0, 40)} is not a kind in the model plan`);
  if (m.kind && m.kind !== "LP") return m.kind as WorkClass;
  if (m.important === true) return "HIGH_STAKES";
  return m.seatFirst === true ? "BULK_WRITING" : "READING";
}

/** The named stop for a kind the plan does not have. */
export const UNKNOWN_KIND = "UNKNOWN_KIND";

const NO_PAID_API = (ORDER_TABLE as unknown as { no_paid_api: { lanes: string[]; purposes: string[]; employees: string[]; card_kinds: string[] } }).no_paid_api;

/**
 * The same rule for a session job, read from its card at the claim. A card of a Learning Club kind is barred. Another
 * card Wynn owns is barred too, unless a partner asked for it: that is answering their mail.
 */
export function cardPaidApiBarred(card: { kind: string | null; owner_id: string | null; partnerAsked: boolean }): boolean {
  if (NO_PAID_API.card_kinds.some((p) => (card.kind ?? "").startsWith(p))) return true;
  return !card.partnerAsked && NO_PAID_API.employees.includes(card.owner_id ?? "");
}

/**
 * IS WEST PEEK'S PAID API CLOSED TO THIS CALL (owner, 1 Jan 2027)? Learning Club work, Wynn's included, waits for the
 * Claude seat or its free lanes instead. A partner's own mail is never barred, whatever it is about: answering Scooter
 * or her is important work. The list is `no_paid_api` in modelOrder.json.
 */
export function paidApiBarred(call: { purpose?: string | null; employeeId?: string | null; partnerMail?: boolean }): boolean {
  if (call.partnerMail === true) return false;
  return NO_PAID_API.purposes.some((p) => (call.purpose ?? "").startsWith(p)) || NO_PAID_API.employees.includes(call.employeeId ?? "");
}

/** Why a seat took no part in a call whose kind does not list it. */
export const SEAT_NOT_IN_KIND = "this kind of work does not use this seat on the Worker (model plan draft 3), so it took no part in this call";

/**
 * Seat verdicts in her order: the seats this class may use, in order; any other seat is marked as taking no part,
 * with the reason, so the run's explanation still names it.
 */
export function orderSeats<T extends { seat: string; available: boolean; reason: string }>(verdicts: readonly T[], workClass: WorkClass, backupOn = false): T[] {
  const order = modelRow(workClass, backupOn).seats;
  const rank = (s: string) => (order.indexOf(s) < 0 ? order.length : order.indexOf(s));
  return [...verdicts]
    .map((v) => (order.includes(v.seat) ? v : { ...v, available: false, reason: SEAT_NOT_IN_KIND }))
    .sort((a, b) => rank(a.seat) - rank(b.seat));
}

/** Free lanes in this class's order (none for a class that may never use one); unlisted lanes keep their place after. */
export function orderFreeLanes<T>(lanes: readonly T[], workClass: WorkClass, keyOf: (lane: T) => string): T[] {
  const row = MODEL_ORDER[workClass];
  if (row.free === "NEVER") return [];
  const rank = (l: T) => (row.freeLanes.indexOf(keyOf(l)) < 0 ? row.freeLanes.length : row.freeLanes.indexOf(keyOf(l)));
  return [...lanes].sort((a, b) => rank(a) - rank(b));
}

/**
 * THE WHOLE CHAIN FOR ONE CALL, in the order it is tried. `free` and `seats` are the lanes that may serve this call,
 * already in this class's order; `behind` is whatever the spend lever leaves after them. `behindIsFree` says every
 * lane in `behind` costs nothing (the lever is at Free only), so for a free-first class it stands with the free
 * lanes, ahead of the seats. When the chain runs out the run stops with the last lane's named reason.
 */
export function ladderFor<T>(workClass: WorkClass, lanes: { free: readonly T[]; seats: readonly T[]; behind: readonly T[]; behindIsFree: boolean; backup?: readonly T[] }): T[] {
  const row = MODEL_ORDER[workClass];
  const free = row.free === "NEVER" ? [] : lanes.free;
  // HER BACKUP SEATS (Codex), only when her switch is on: right after West Peek's own Claude plan seat and ahead of
  // anything paid in `behind` (owner, 16 Dec 2026: Claude plan first, then Codex and Antigravity, API credit last).
  const backup = lanes.backup ?? [];
  if (row.free !== "FIRST") return [...lanes.seats, ...backup, ...free, ...lanes.behind];
  return lanes.behindIsFree ? [...free, ...lanes.behind, ...lanes.seats, ...backup] : [...free, ...lanes.seats, ...backup, ...lanes.behind];
}

/**
 * IMPORTANT WORK WITH NO SEAT FREE WAITS FOR ONE. The router refuses with this code instead of handing the work to a
 * free lane; the sweep reads it as a technical wait (requeue, retry by itself), never a block on the owner and
 * never a STUCK email.
 */
export const SEAT_WAIT_CODE = "seat_wait_important_work";
export const isSeatWait = (text: string | null | undefined): boolean => (text ?? "").includes(SEAT_WAIT_CODE);
/**
 * LP WORK'S SEAT WAIT (coordinator ruling 9 Dec 2026). Real LP data may never take an unmasked free lane, so its wait
 * has no free fallback: only this wait sleeps until a spent seat's reset. Every other seat wait keeps its short retry,
 * so runAi's free fallback after SEAT_WAIT_DEFAULT_MINUTES still reaches it.
 */
export const LP_SEAT_WAIT = `${SEAT_WAIT_CODE}:this is real LP data`;
export const isLpSeatWait = (text: string | null | undefined): boolean => (text ?? "").includes(LP_SEAT_WAIT);

/**
 * THE ORDER CORRECTS ITSELF FROM THE RUN LOG (owner, 13 Nov 2026). The table gives each class its candidates in
 * today's order; what the log says about one kind of duty then re-ranks them, with no rule naming any model:
 *
 *   · a lane that failed this kind of duty TWICE RUNNING stops getting it for a day, so the work moves to the next
 *     candidate by itself: the next free lane first, and up to the Codex seat only when no free lane is left;
 *   · among the free lanes, the one that LAST COMPLETED this kind is tried first, then the others by how many times
 *     each completed it in the log's window.
 *
 *   · a free lane whose LAST TWO tries at this kind failed, however long ago, never LEADS it again by itself: once
 *     its day out is over it stands behind the seats, where a seat's own failure can still reach it and one
 *     completed run puts it back in front (13 Nov 2026: a partner's weekly search began every week on the lane that
 *     had failed it the week before).
 *
 * A failure is an attempt that ran and did not complete (a refusal, an error, an empty or malformed answer, the
 * duty's own check). A spent quota or an absent seat is a wait, not a failure (`isWaitNotFailure`). A seat keeps its place in the table's order; it can only be left out.
 * If leaving lanes out would leave nothing, the chain is returned as the table ordered it: a stale mark must never
 * be the reason a job cannot run. Pure.
 */
export interface LaneAttempt {
  /** `provider_key/model`, as the chain names its lanes. */
  lane: string;
  ok: boolean;
  /** ISO instant of the run the attempt belongs to. */
  at: string;
  /** The lane answered, and the duty's own floor refused the answer (`markFloorMiss` in worker/ai/laneHealth.ts). */
  missedFloor?: boolean;
}
export const TWICE_FAILED_REST_MS = 24 * 60 * 60 * 1000;

export function rerankFromLog<T>(
  chain: readonly T[],
  keyOf: (lane: T) => string,
  isFree: (lane: T) => boolean,
  /** This duty kind's attempts, NEWEST FIRST. */
  attempts: readonly LaneAttempt[],
  now: Date,
  /** Which lanes are her seats. Without it no lane is moved behind them. */
  isSeat: (lane: T) => boolean = () => false,
  /**
   * WORK A PARTNER ASKED FOR STARTS ON THE ROUTE WITH THE BEST RECORD (owner, 13 Nov 2026). The free lanes and the
   * seats are put in order of how many times each COMPLETED this kind of work with an answer its floor accepted;
   * equal records keep the table's order, so a free lane still leads until something has done better than it.
   */
  bestFirst = false,
): { chain: T[]; rested: string[]; remembered: string | null; behindSeats: string[] } {
  const byLane = new Map<string, LaneAttempt[]>();
  for (const a of attempts) byLane.set(a.lane, [...(byLane.get(a.lane) ?? []), a]);
  const restedSet = new Set<string>();
  const failedLastTwo = new Set<string>();
  for (const [lane, list] of byLane) {
    const [last, before] = list;
    // An answer the duty's own floor refused is judged work, not a blip: one is enough to move on for a day.
    if (last?.missedFloor && now.getTime() - Date.parse(last.at) < TWICE_FAILED_REST_MS) restedSet.add(lane);
    if (!(last && before && !last.ok && !before.ok)) continue;
    if (now.getTime() - Date.parse(last.at) < TWICE_FAILED_REST_MS) restedSet.add(lane);
    else failedLastTwo.add(lane);
  }
  const kept = chain.filter((l) => !restedSet.has(keyOf(l)));
  if (kept.length === 0) return { chain: [...chain], rested: [], remembered: null, behindSeats: [] };
  const inChain = new Set(kept.filter(isFree).map(keyOf));
  const remembered = attempts.find((a) => a.ok && inChain.has(a.lane))?.lane ?? null;
  const completed = (lane: string): number => (byLane.get(lane) ?? []).filter((a) => a.ok).length;
  const free = kept
    .map((l, i) => ({ l, i }))
    .filter((x) => isFree(x.l))
    .sort((a, b) => Number(keyOf(b.l) === remembered) - Number(keyOf(a.l) === remembered) || completed(keyOf(b.l)) - completed(keyOf(a.l)) || a.i - b.i)
    .map((x) => x.l);
  let next = 0;
  const ordered = kept.map((l) => (isFree(l) ? free[next++]! : l));
  // A free lane that failed its last two tries does not lead: it goes to just behind the last seat, when there is one.
  const lastSeat = ordered.reduce((at, l, i) => (isSeat(l) ? i : at), -1);
  const moved = ordered.filter((l, i) => isFree(l) && failedLastTwo.has(keyOf(l)) && i < lastSeat);
  let out = moved.length === 0 ? ordered : [...ordered.slice(0, lastSeat + 1).filter((l) => !moved.includes(l)), ...moved, ...ordered.slice(lastSeat + 1)];
  if (bestFirst) {
    const tier = (l: T): boolean => isFree(l) || isSeat(l);
    const ranked = out
      .map((l, i) => ({ l, i }))
      .filter((x) => tier(x.l))
      .sort((a, b) => completed(keyOf(b.l)) - completed(keyOf(a.l)) || a.i - b.i)
      .map((x) => x.l);
    let at = 0;
    out = out.map((l) => (tier(l) ? ranked[at++]! : l));
  }
  return { chain: out, rested: [...restedSet].filter((k) => chain.some((l) => keyOf(l) === k)), remembered, behindSeats: moved.map(keyOf) };
}

/**
 * A ROUTE THAT WAS NOT THERE HAS NOT FAILED THE JOB. A spent quota or usage limit, a rate limit, a seat whose Mac is
 * asleep, a missing key or an account out of credit say nothing about whether the route can do this kind of work:
 * the call moves to the next candidate and the route is asked again next time. Only an attempt that ran and did not
 * produce a usable answer counts toward "failed it twice running".
 */
export function isWaitNotFailure(detail: string | null | undefined): boolean {
  // The $0 search lane's stop means EVERY route inside it was tried and none produced a sourced answer. Whatever
  // the routes said (a retired model, a spent allowance, an answer citing no page), the lane failed the search
  // (13 Nov 2026: read as a wait, it led a partner's weekly search twelve times running).
  if (/free_search_named_stop/.test(detail ?? "")) return false;
  const text = detail ?? "";
  return /\b429\b|rate.?limit|quota|usage limit|out of usage|queries are used up|SEAT_ASLEEP|subscription_seat_unavailable|NO_CREDENTIAL|credential_missing|is not set|OUT_OF_CREDIT|credit balance/i.test(text);
}

/** The kind of duty a call belongs to, from its purpose: the words before the first quoted title, bracket or id. */
export function dutyKindOf(purpose: string): string {
  return String(purpose ?? "").split(/["“(]/)[0]!.trim().slice(0, 80);
}
