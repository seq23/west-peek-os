/**
 * WHO OWNS EACH KIND OF ALERT (30 Dec 2026). The one routing table: every sender names a kind from here
 * (tests/alertRing.test.ts reads the source to hold that). The owner is rung first; the boss, Wren, when the owner
 * has not closed the card in time or is switched off.
 */

export type AlertOwner = "aie_wren" | "aie_walker" | "aie_porter";

/** urgent: closed within an hour. normal: closed by the next 06:30 Central pass. */
export type AlertUrgency = "urgent" | "normal";

export interface AlertRoute {
  owner: AlertOwner;
  urgency: AlertUrgency;
  label: string;
}

export const ALERT_BOSS: AlertOwner = "aie_wren";

export const ALERT_ROUTES = {
  lead_watch: { owner: "aie_porter", urgency: "urgent", label: "A West Peek lead form" },
  form_mailer: { owner: "aie_porter", urgency: "urgent", label: "A West Peek form's mail" },
  site_fault: { owner: "aie_porter", urgency: "normal", label: "A West Peek site" },
  productions: { owner: "aie_walker", urgency: "normal", label: "West Peek Productions" },
  sponsor_stopped: { owner: "aie_wren", urgency: "urgent", label: "Sponsor sending" },
} as const satisfies Record<string, AlertRoute>;

/** A kind the table does not know is never dropped: it goes to the boss, urgent. */
export const UNROUTED: AlertRoute = { owner: ALERT_BOSS, urgency: "urgent", label: "An alert with no route" };

export function routeFor(kind: string): AlertRoute {
  return Object.hasOwn(ALERT_ROUTES, kind) ? ALERT_ROUTES[kind as keyof typeof ALERT_ROUTES] : UNROUTED;
}

export const SEAT_NAME: Record<AlertOwner, string> = { aie_wren: "Wren", aie_walker: "Walker", aie_porter: "Porter" };
