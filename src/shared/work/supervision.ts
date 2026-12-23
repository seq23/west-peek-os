/**
 * The daily supervision list (23 Dec 2026): one line per cause, one owner, open until a later run proves it. Pure.
 *
 * Wren is the head of every West Peek agent, Walker included. Walker owns Scooter's work and West Peek
 * Productions; what he has not cleared in one working day is Wren's, and only Wren takes it to a partner.
 */
import { addWorkingDays, type OutcomeState } from "./owed";

export type Chief = "aie_wren" | "aie_walker";
export const CHIEF_NAME: Record<Chief, string> = { aie_wren: "Wren", aie_walker: "Walker" };

/** The one owner of each scheduled job. A job not listed here is Wren's. */
export const JOB_OWNERS: Readonly<Record<string, Chief>> = {
  walker_daily_wake: "aie_walker",
  productions_monthly: "aie_walker",
  productions_hire_search: "aie_walker",
  productions_customer_ideas: "aie_walker",
  productions_intro_note: "aie_walker",
  productions_press_pitches: "aie_walker",
};
export const ownerOfJob = (jobKey: string): Chief => JOB_OWNERS[jobKey] ?? "aie_wren";

/**
 * The name a line may carry. Only a seeded job ('system') is named by us: a chief or a partner who makes a job names
 * it from their own words, which can hold an LP name or a deal term, so theirs gets a fixed label.
 */
export function safeJobName(job: { key: string; name: string; createdBy: string; targetId: string | null; targetName: string | null }): string {
  if (job.createdBy === "system") return job.name;
  if (job.createdBy !== "aie_wren" && job.createdBy !== "aie_walker") return "a recurring job a partner added";
  const chief = CHIEF_NAME[job.createdBy];
  return job.targetId === job.createdBy
    ? `${chief}'s own recurring job (${job.key})`
    : `a recurring job ${chief} set for ${job.targetName ?? "an employee"} (${job.key})`;
}

export interface Unit {
  id: string;
  name: string;
  chief: Chief;
  state: OutcomeState;
  code?: string;
  proof: string;
}

export interface Line {
  id: string;
  cause: string;
  /** `joinedAt`: it came onto a line a partner had already been told about, and has not been told itself. */
  units: Array<{ id: string; name: string; joinedAt?: string }>;
  owner: Chief;
  text: string;
  firstSeenAt: string;
  lastSeenAt: string;
  routedAt: string | null;
  escalatedAt: string | null;
}

const PROBLEM: ReadonlySet<OutcomeState> = new Set<OutcomeState>(["stopped", "unread"]);
const CLEARED: ReadonlySet<OutcomeState> = new Set<OutcomeState>(["done", "nothing_owed", "off"]);
/** Codes that describe one job's own result; every other named stop is one shared cause. */
const OWN = new Set(["NO_RUN", "FAILED", "WORK_LEFT", "WAIT_OVERDUE"]);

export function causeOf(unit: Unit): string | null {
  if (!PROBLEM.has(unit.state)) return null;
  // Each job makes its own count, so an unread count is that job's. A reader that fails throws the whole list.
  if (unit.state === "unread") return `${unit.chief}:${unit.id}`;
  return unit.code && !OWN.has(unit.code) ? `${unit.chief}:${unit.code}` : `${unit.chief}:${unit.id}`;
}

export function namesOf(units: ReadonlyArray<{ name: string }>): string {
  return units.slice(0, 3).map((u) => u.name).join(", ") + (units.length > 3 ? ` and ${units.length - 3} more` : "");
}

export interface Reconciled {
  open: Array<Line & { isNew: boolean; waiting: boolean }>;
  closed: Array<{ line: Line; reason: "proven" | "cleared" | "idle" | "moved" | "off" }>;
}

/** Yesterday's open lines against what the work says now. */
export function reconcile(previous: readonly Line[], units: readonly Unit[], now: Date, newId: () => string): Reconciled {
  const at = now.toISOString();
  const byId = new Map(units.map((u) => [u.id, u]));
  const causes = new Map<string, Unit[]>();
  for (const unit of units) {
    const cause = causeOf(unit);
    if (cause) causes.set(cause, [...(causes.get(cause) ?? []), unit]);
  }

  const open: Reconciled["open"] = [];
  const closed: Reconciled["closed"] = [];
  const moved: Line[] = [];
  for (const line of previous) {
    const current = causes.get(line.cause);
    if (current) {
      causes.delete(line.cause);
      // A unit of this line that stopped being a problem without proving it stays on the line.
      const unproven = line.units.filter((u) => {
        const unit = byId.get(u.id);
        return !current.some((c) => c.id === u.id) && !(unit && (CLEARED.has(unit.state) || causeOf(unit)));
      });
      open.push({
        ...line,
        units: [...current.map((u) => entry(u, line, line.units, at)), ...unproven],
        text: problemText(current),
        lastSeenAt: at,
        isNew: false,
        waiting: false,
      });
      continue;
    }
    // An agent with no card unit any more: its open cards were read and there are none. A JOB that is
    // missing proves nothing: it was renamed, removed or never read.
    const left = line.units.filter((u) => {
      const unit = byId.get(u.id);
      if (!unit) return !u.id.startsWith("agent:");
      return !CLEARED.has(unit.state);
    });
    if (left.length === 0) {
      // Switched off is not fixed: it drops without ever being reported as proven.
      const cardsOnly = line.units.every((u) => u.id.startsWith("agent:"));
      // A job that had nothing to do since has not shown that it can do it.
      const idle = line.units.some((u) => !u.id.startsWith("agent:") && byId.get(u.id)?.state === "nothing_owed");
      const off = line.units.some((u) => byId.get(u.id)?.state === "off");
      closed.push({ line, reason: off ? "off" : cardsOnly ? "cleared" : idle ? "idle" : "proven" });
    } else if (left.every((u) => byId.get(u.id) && causeOf(byId.get(u.id)!))) {
      moved.push(line);
    } else {
      const first = byId.get(left[0]!.id);
      open.push({
        ...line,
        units: left,
        text: `NOT PROVEN FIXED: ${namesOf(left)}. ${first ? first.proof : "It is not on the schedule any more, so nothing has proved it."}`,
        lastSeenAt: at,
        isNew: false,
        waiting: left.every((u) => byId.get(u.id)?.state === "waiting"),
      });
    }
  }

  for (const [cause, current] of causes) {
    // A cause that changed keeps the age, routing and escalation of the line it came from.
    const from = moved.find((line) => line.units.some((u) => current.some((c) => c.id === u.id)));
    open.push({
      id: newId(),
      cause,
      units: current.map((u) => (from ? entry(u, from, from.units, at) : { id: u.id, name: u.name })),
      owner: current[0]!.chief,
      text: problemText(current),
      firstSeenAt: from?.firstSeenAt ?? at,
      lastSeenAt: at,
      routedAt: from?.routedAt ?? null,
      escalatedAt: from?.escalatedAt ?? null,
      isNew: !from,
      waiting: false,
    });
  }
  for (const line of moved) closed.push({ line, reason: "moved" });
  return { open, closed };
}

/** A unit's row on a line: what it already had, or, joining a line already told, a clock of its own from now. */
function entry(unit: Unit, line: Line, before: Line["units"], at: string): Line["units"][number] {
  const joinedAt = before.some((u) => u.id === unit.id) ? before.find((u) => u.id === unit.id)!.joinedAt : line.escalatedAt ? at : undefined;
  return { id: unit.id, name: unit.name, ...(joinedAt ? { joinedAt } : {}) };
}

function problemText(units: Unit[]): string {
  const label = units[0]!.state === "unread" ? "COULD NOT CHECK" : "NOT WORKING";
  return `${label}: ${namesOf(units)}. ${units[0]!.proof}`;
}

/** Who has the line today: Walker for one working day on his own, then Wren. A paused Walker holds nothing. */
export function holderOf(line: Pick<Line, "owner" | "firstSeenAt">, walkerAwake: boolean, now: Date): Chief {
  if (line.owner !== "aie_walker" || !walkerAwake) return "aie_wren";
  return now.getTime() < addWorkingDays(Date.parse(line.firstSeenAt), 1) ? "aie_walker" : "aie_wren";
}

/**
 * What a partner is owed now, each only after one working day in Wren's hands: the whole line once, then any unit
 * that joined it afterwards, on that unit's own clock. Empty: nothing to tell.
 */
export function unitsToTell(line: Line & { waiting?: boolean }, walkerAwake: boolean, now: Date): Line["units"] {
  if (line.waiting) return [];
  const days = line.owner === "aie_walker" && walkerAwake ? 2 : 1;
  const due = (from: string): boolean => now.getTime() >= addWorkingDays(Date.parse(from), days);
  if (!line.escalatedAt) return due(line.firstSeenAt) ? line.units : [];
  return line.units.filter((u) => u.joinedAt && due(u.joinedAt));
}

/** What a chief reads in the morning turn. */
export function listText(a: {
  chief: Chief;
  open: Reconciled["open"];
  closed: Reconciled["closed"];
  units: readonly Unit[];
  walkerAwake: boolean;
  now: Date;
}): string {
  const day = (iso: string): string => iso.slice(0, 10);
  const mine = a.open.filter((line) => a.chief === "aie_wren" || holderOf(line, a.walkerAwake, a.now) === a.chief);
  const rows = mine.map((line, i) => {
    const holder = holderOf(line, a.walkerAwake, a.now);
    const whose =
      holder !== a.chief ? "Walker has it; it comes to you after one working day."
      : line.owner !== a.chief ? "Walker's area, yours now."
      : "";
    const act =
      holder !== a.chief ? ""
      : line.routedAt
        ? `Repair already asked for on ${day(line.routedAt)}: chase it, do not file a second one.`
        : "Route the repair once (Porter for a system or site fault, or fix it yourself), then chase it until it is proven.";
    return `${i + 1}. ${line.isNew ? "NEW. " : `Open since ${day(line.firstSeenAt)}. `}${line.text} ${[whose, act].filter(Boolean).join(" ")}`;
  });
  const inScope = (chief: Chief): boolean => a.chief === "aie_wren" || chief === a.chief;
  const fixed = a.closed.filter((c) => c.reason === "proven" && inScope(c.line.owner)).map((c) => namesOf(c.line.units));
  const off = a.closed.filter((c) => c.reason === "off" && inScope(c.line.owner)).map((c) => namesOf(c.line.units));
  const cleared = a.closed.filter((c) => c.reason === "cleared" && inScope(c.line.owner)).map((c) => namesOf(c.line.units));
  const idle = a.closed.filter((c) => c.reason === "idle" && inScope(c.line.owner)).map((c) => namesOf(c.line.units));
  const unproven = a.units.filter((u) => u.state === "unproven" && inScope(u.chief));
  return [
    a.chief === "aie_wren"
      ? "SUPERVISION LIST (you answer for every agent, Walker included). A job line closes only when a later run proves the work was done."
      : "SUPERVISION LIST (your own area). What you have not cleared in one working day goes to Wren, not to a partner.",
    rows.length ? rows.join("\n") : "Nothing owed was missed.",
    "A blocked card already rings you from the stuck tail: never open a second card for one.",
    fixed.length ? `Proven fixed: ${fixed.join("; ")}.` : "",
    idle.length ? `Closed with nothing owed since, which is not proof of a fix: ${idle.join("; ")}.` : "",
    off.length ? `Switched off, so dropped without being fixed: ${off.join("; ")}.` : "",
    cleared.length ? `Card lines closed, which is not proof of a fix (moved, finished, cancelled, held or now with a partner): ${cleared.join("; ")}.` : "",
    unproven.length ? `Not proven either way (no count of work owed): ${unproven.length}. ${unproven.map((u) => u.name).join(", ")}.` : "",
  ].filter(Boolean).join("\n");
}
