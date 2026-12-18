import { PARTNERS } from "../../shared/registry/partners";
import type { Env } from "../env";
import { eventStatement } from "../events";
import { json, type RouteContext } from "../router";

/*
 * HER BACKUP SWITCH (her rulings 10 Dec 2026: agy and Codex "taken out", amended "but i want agy and codex to be
 * available in a switch to flip manually if i want in the settings in the UX"). agy and Codex run on HER plans, not
 * West Peek's. The switch is one column on the owner's control row (migration 0327). Off is the default, and a read
 * that fails is OFF: her accounts are never used on a guess. Only she flips it, and every flip is an event.
 * HER RULING OF 18 DEC 2026 ("i dont care if westpeek OS uses my antigravity and codex if its claude is out"): a switch
 * she has never flipped (no change date) reads as ON; once she flips it either way, her flip wins. No stored value is
 * rewritten for this: the column default stays 0, and the date is what says she has chosen.
 */
const OWNER = PARTNERS.find((partner) => partner.firstName === "Sequoia")!;

export interface BackupLanesState { on: boolean; changed_at: string | null }

/** The switch as it stands; a missing row or a failed read is off. */
export async function readBackupLanes(env: Env): Promise<BackupLanesState> {
  try {
    const row = await env.WP_OS_DB.prepare("SELECT backup_lanes, backup_lanes_changed_at FROM owner_operating_control WHERE id = 1")
      .first<{ backup_lanes: number; backup_lanes_changed_at: string | null }>();
    if (!row) return { on: false, changed_at: null };
    const changedAt = row.backup_lanes_changed_at ?? null;
    return { on: changedAt === null ? true : row.backup_lanes === 1, changed_at: changedAt };
  } catch {
    return { on: false, changed_at: null };
  }
}

export async function backupLanesOn(env: Env): Promise<boolean> {
  return (await readBackupLanes(env)).on;
}

/** GET: the switch; POST `{ "on": true|false }`: flip it. Her own account only; anyone else gets a 404. */
export async function handleBackupLanes({ identity, request, env }: RouteContext): Promise<Response> {
  if (identity?.id !== OWNER.firmUserId || !identity.roles.includes("MANAGING_PARTNER")) {
    return json({ error: "not_found" }, { status: 404 });
  }
  const reply = (state: BackupLanesState) => json(state, { headers: { "Cache-Control": "no-store" } });
  if (request.method === "GET") return reply(await readBackupLanes(env));
  if (request.headers.get("content-type")?.split(";")[0] !== "application/json") {
    return json({ error: "unsupported_media_type" }, { status: 415 });
  }
  if (Number(request.headers.get("content-length") ?? 0) > 64) return json({ error: "body_too_large" }, { status: 413 });
  const text = await request.text().catch(() => "");
  if (text.length > 64) return json({ error: "body_too_large" }, { status: 413 });
  let body: unknown;
  try { body = JSON.parse(text); } catch { /* refused below */ }
  const on = (body as { on?: unknown } | null)?.on;
  if (typeof on !== "boolean") return json({ error: "invalid_input", detail: "send { \"on\": true } or { \"on\": false }" }, { status: 400 });
  const now = new Date().toISOString();
  const event = eventStatement(env, {
    eventType: on ? "ai.backup_lanes.on" : "ai.backup_lanes.off",
    actorType: "firm_user", actorId: OWNER.firmUserId,
    objectType: "owner_operating_control", objectId: "1",
    payload: { source: "page" },
  });
  await env.WP_OS_DB.batch([
    env.WP_OS_DB.prepare("UPDATE owner_operating_control SET backup_lanes = ?1, backup_lanes_changed_at = ?2 WHERE id = 1").bind(on ? 1 : 0, now),
    event.statement,
  ]);
  return reply(await readBackupLanes(env));
}
