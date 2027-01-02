/**
 * WHEN AN AGENT IS WOKEN (1 Jan 2027, her words: "have agents always be a ble to reespond and answer on demand and
 * be triggered to awake when an event happens", and "why dont u pick what cadence is best"). Every number of the wake
 * cadence lives here. Events and the free one-minute check (services/agentWake.ts) ring the chief through the work
 * sweep; a queued session goes to GitHub when the Mac does not take it (services/runnerKick.ts, laneCondition).
 */
export const WAKE = {
  /** An urgent ask the Mac has not started after this long is rung to GitHub. */
  urgentHandoffSeconds: 2 * 60,
  /** Routine work waits this long for the Mac. */
  routineHandoffSeconds: 10 * 60,
  /** The Mac's claimer beats every 30 seconds while idle; this much silence (two missed check-ins) is away. */
  macSilentSeconds: 2 * 60,
  /** With the handoff switch off, the silence that meant away before 1 Jan 2027. */
  macSilentSecondsOff: 3 * 60,
  /** A claimed run that reported progress this recently means the Mac is busy, not away. */
  macBusySeconds: 3 * 60,
  /** A start GitHub refused is tried again this long after. */
  ringAgainSeconds: 5 * 60,
  /** A start GitHub accepted but no runner followed is sent again this long after. */
  ringUnstartedSeconds: 10 * 60,
  /** And no more than this many times; the silent-lane alarm (githubDoorbell.ts) has emailed by then. */
  ringUnstartedTries: 3,
  /** The check stops pulling the work sweep forward once it has run this often in an hour (12 are its own schedule). */
  sweepRunsPerHour: 30,
  /** A chief who has finished no turn for this long gets one short look. */
  lookAfterSeconds: 4 * 60 * 60,
  looksPerDay: 6,
  /** A look that did not finish is not tried again before this. */
  lookRetrySeconds: 60 * 60,
  /** No finished turn for this long, with looks being filed, is an alarm. */
  noLookAlarmSeconds: 8 * 60 * 60,
  /** The minute check silent this long is an alarm. */
  checkSilentAlarmSeconds: 15 * 60,
} as const;

/** The chiefs this wakes. Noelle's OS is Boss OS; West Peek's full agents are Wren and Walker. */
export const LOOK_CHIEFS = [
  { id: "aie_wren", name: "Wren" },
  { id: "aie_walker", name: "Walker" },
] as const;

export const lookTitle = (name: string) => `${name} look`;
export const isLookTitle = (title: string | null | undefined) => LOOK_CHIEFS.some((c) => lookTitle(c.name) === title);

/** A turn that ran to its end: reported, and not a report saying it failed. Pure SQL on `subscription_seat_run`. */
export const TURN_FINISHED = `status = 'REPORTED' AND CASE WHEN json_valid(output_text) THEN COALESCE(json_extract(output_text, '$.status'), '') ELSE '' END <> 'failed'`;

/** 1 for a run that is a four-hour look: ordered after every other queued run. Pure SQL. */
export const LOOK_RUN_LAST = `EXISTS (SELECT 1 FROM work_card c WHERE c.id = subscription_seat_run.work_card_id
              AND c.title IN (${LOOK_CHIEFS.map((c) => `'${lookTitle(c.name)}'`).join(", ")}))`;

/**
 * URGENT, on `subscription_seat_run`, from what is already stored and never from words: a partner's own email or page
 * ask, a session their reply or Approve restarted, a card a partner asked for, or a card marked high. Pure SQL.
 */
export const URGENT_SESSION = `(EXISTS (SELECT 1 FROM partner_session p WHERE p.work_card_id = subscription_seat_run.work_card_id AND (p.source IN ('EMAIL', 'PAGE') OR p.partner_words = 1))
  OR EXISTS (SELECT 1 FROM work_card c WHERE c.id = subscription_seat_run.work_card_id
              AND (COALESCE(c.requested_by_email, '') <> '' OR c.priority IN ('HIGH', 'CRITICAL', 'URGENT'))))`;

/** The chief of this run has the quick handoff on (the switch `fast_pickup_off` is not set). Pure SQL. */
export const FAST_PICKUP_ON = `NOT EXISTS (SELECT 1 FROM agent_wake_setting s WHERE s.chief_id = subscription_seat_run.ai_employee_id
              AND s.key = 'fast_pickup_off' AND s.value = '1')`;

/** A chief's own session on `subscription_seat_run`: the one turn that needs a model chain (Claude, Codex, Antigravity). */
export const CHIEF_SESSION_RUN = "run_kind = 'LOCAL_JOB' AND COALESCE(json_extract(job_json, '$.card_kind'), '') = 'PARTNER_SESSION'";

/**
 * IMPORTANT enough to run on Codex or Antigravity while West Peek's Claude is out, from what is stored and never from
 * words: a partner's own ask or a high card (URGENT_SESSION), a card holding an alert, or one with a deadline.
 * Everything else (a daily check, a watch with nothing new) waits for Claude. Pure SQL.
 */
export const IMPORTANT_SESSION = `(${URGENT_SESSION}
  OR EXISTS (SELECT 1 FROM work_card c WHERE c.id = subscription_seat_run.work_card_id AND c.due_at IS NOT NULL)
  OR EXISTS (SELECT 1 FROM event_record e WHERE e.object_type = 'work_card' AND e.object_id = subscription_seat_run.work_card_id AND e.event_type = 'alert.raised'))`;

/**
 * A rescue matters as much as what it rescues: a turn filed for a stuck card is HIGH when that card is a partner's ask,
 * is high itself or has a deadline. ?1 is the turn, ?2 the stuck card. Never `requested_by_email` on the turn: that
 * decides who gets its emails.
 */
export const RESCUE_IS_HIGH = `UPDATE work_card SET priority = 'HIGH' WHERE id = ?1 AND priority NOT IN ('HIGH', 'CRITICAL', 'URGENT')
  AND EXISTS (SELECT 1 FROM work_card s WHERE s.id = ?2 AND (COALESCE(s.requested_by_email, '') <> '' OR s.due_at IS NOT NULL
    OR s.priority IN ('HIGH', 'CRITICAL', 'URGENT')
    OR EXISTS (SELECT 1 FROM partner_session p WHERE p.work_card_id = s.id AND (p.source IN ('EMAIL', 'PAGE') OR p.partner_words = 1))))`;

/** The claimer's name on the runner (.github/workflows/local-jobs-runner.yml). */
export const GITHUB_DEVICE = "gh-runner-jobs";
