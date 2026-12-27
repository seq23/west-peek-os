/**
 * THE CHIEFS' TOOL REGISTRY (Goal 1.5, action log). Every tool Wren or Walker can call, named once, with what kind of
 * thing it does and which rules apply before it runs. A tool that is not here is refused (UNKNOWN_TOOL) and logged as
 * 'unknown': adding a tool to the door without adding it here fails closed, never open.
 *
 * Kinds: read = looks at something; internal = writes only the agent's own record (a note, a card, a binding);
 * outward = changes something outside the agent (an email, a document, a calendar, a pull request, a limit).
 * These are the rules that ALREADY existed in chiefTools.ts (docs/AUTHORITY_MODEL.md); this file only names them.
 */
export type ToolKind = "read" | "internal" | "outward";

export const CHIEF_TOOL_KINDS = Object.freeze({
  // reads
  gmail: "read", calendar: "read", drive: "read", docs: "read", sheets: "read", read_team: "read", calendar_freebusy: "read",
  daily_mail: "read", daily_brief: "read", list_accounts: "read", browser_sites: "read", correspondence: "read",
  browser_open: "read", browser_read: "read", worker_result: "read", read_eml: "read", land_status: "read",
  // the agent's own record
  save_ask: "internal", briefing: "internal", briefing_pipeline: "internal", schedule_work: "internal", hand_to_chief: "internal", browser_used: "internal", browser_bind: "internal",
  request_approval: "internal", use_approval: "internal", browser_outward: "internal", reminders: "internal", brand_emails: "internal", remember_fact: "internal", live_data_add: "internal", hand_to_worker: "internal", chief_asks: "internal",
  // her card verbs: undoable writes to the board, each event carrying the old values (chiefCards.ts)
  retry_card: "internal", reopen_card: "internal", answer_block: "internal", abandon_run: "internal", close_card: "internal",
  file_repair: "internal",
  // outward
  write_workspace: "outward", upload_file: "outward", send_reply: "outward", calendar_rsvp: "outward", tell_partner: "outward",
  github: "outward", approve: "outward", change_agent_limits: "outward", browser_act: "outward", land_pr: "outward",
  ask_simone: "outward",
} as const satisfies Record<string, ToolKind>);

export type ChiefToolName = keyof typeof CHIEF_TOOL_KINDS;

/** The tools that run on the Mac and never reach the Worker's dispatcher; they report through `local_action`. */
export const LOCAL_ACTIONS = ["browser_open", "browser_read", "browser_act", "worker_result", "land_status"] as const;

/** Only Wren (the team manager) may call these (TEAM_MANAGER_REQUIRED). Landing is both chiefs', with a narrower turn for
 *  Walker (chiefTools.ts `land_pr`: Scooter's own email or page turn). */
export const WREN_ONLY_TOOLS: readonly string[] = ["approve", "change_agent_limits"];

/** Refused on a hand-off (PARTNER_YES_REQUIRED, chiefMayChange; docs/AUTHORITY_MODEL.md). Wren's card verbs are hers on any turn (audit F5). */
export const PARTNER_YES_TOOLS: readonly string[] = [
  "browser_bind", "browser_act", "browser_outward", "request_approval", "use_approval", "change_agent_limits", "approve", "github", "upload_file",
  "retry_card", "reopen_card", "answer_block", "abandon_run", "file_repair", "close_card", "land_pr",
];

export function toolKindOf(tool: string): ToolKind | null {
  return Object.prototype.hasOwnProperty.call(CHIEF_TOOL_KINDS, tool) ? CHIEF_TOOL_KINDS[tool as ChiefToolName] : null;
}
