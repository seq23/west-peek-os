import { chiefSessionFor } from "../../shared/work/chiefOfStaff";
import type { Env } from "../env";
import { actorForFirmUser, authorize } from "./authorize";
import { briefStateFor, requestBrief } from "./dailyIntelligence";

/** What the chief is told. `written` is the only word that means a brief is there to read. */
export type ChiefBriefResult =
  | { ok: true; status: "written" | "started" | "already_running"; line: string; date: string; report_id: string | null }
  | { ok: false; status: "failed"; reason: string };

/**
 * The chief's `daily_brief` tool: the partner who asked gets their own brief through the same path as the
 * Daily Brief page's button (`requestBrief`). It never builds another partner's, and it never runs on a
 * schedule: the caller only reaches it on a partner's email or page turn.
 *
 *  - written: today's brief is already there; nothing is started unless `rebuild` is true.
 *  - started: a run was opened just now; the brief is NOT written yet and the partner is notified when it is.
 *  - already_running: a run is moving or queued; nothing was started a second time.
 *  - failed: the store or the permission check failed; no brief was started and none is claimed.
 */
export async function chiefDailyBrief(env: Env, chief: string, args: { rebuild?: boolean }, now: Date = new Date()): Promise<ChiefBriefResult> {
  const principal = chiefSessionFor(chief)?.principal;
  if (!principal) return { ok: false, status: "failed", reason: "no_partner_for_this_chief" };
  try {
    const actor = await actorForFirmUser(env, principal.firmUserId);
    if (!actor) return { ok: false, status: "failed", reason: "partner_not_active" };
    const authz = await authorize(env, actor, "ai.run", { objectType: "intelligence_report", firmScope: actor.firmScopes[0] });
    if (authz.decision !== "ALLOW") return { ok: false, status: "failed", reason: "not_allowed" };
    const firmScope = actor.firmScopes[0] ?? "west-peek";
    if (args.rebuild !== true) {
      const today = await briefStateFor(env, firmScope, principal.firmUserId, now);
      if (today.state.arrived) {
        return { ok: true, status: "written", line: today.state.line, date: today.date, report_id: (today.row as { id?: string } | null)?.id ?? null };
      }
    }
    const { body } = await requestBrief(env, actor, principal.firmUserId, now);
    const b = body as { already: boolean; line: string; date: string; report_id: string | null; arrived: boolean };
    // Rebuild on a brief that arrived opens a new run, so "already" with an arrived brief cannot happen here.
    return { ok: true, status: b.already ? "already_running" : "started", line: b.line, date: b.date, report_id: b.report_id };
  } catch {
    return { ok: false, status: "failed", reason: "could_not_start" };
  }
}
