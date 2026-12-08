import { z } from "zod";

/** All Wren & Walker bookings, calendar slots, and reminders use Central time. */
export const CHIEF_TIMEZONE = "America/Chicago";

export type ChiefSlug = "wren" | "walker";

const PARTNER_FOR_CHIEF: Record<ChiefSlug, string> = {
  wren: "Sequoia Taylor",
  walker: "Scooter Taylor",
};

/**
 * Mandatory truthful AI disclosure when any page, form, host, or person asks whether Wren or Walker
 * is a person or an AI. Neither chief may ever claim to be human.
 */
export function aiDisclosureLine(chief: ChiefSlug): string {
  const name = chief === "wren" ? "Wren" : "Walker";
  const partner = PARTNER_FOR_CHIEF[chief];
  return `I am ${name}, an AI assistant acting on behalf of ${partner}.`;
}

export const bookingProofSchema = z.object({
  venue: z.string().trim().min(1).max(300),
  date_central: z.string().trim().min(1).max(120),
  party_size: z.number().int().positive().max(200).optional(),
  confirmation_number: z.string().trim().min(1).max(120),
  cancellation_policy: z.string().trim().min(1).max(500),
  channel: z.enum(["browser", "email"]),
  card_hold_required: z.boolean().default(false),
  notes: z.string().trim().max(500).optional(),
}).strict();

export type BookingProof = z.infer<typeof bookingProofSchema>;

export type BookingValidationResult =
  | { ok: true; proof: BookingProof; summary: string }
  | { ok: false; code: "CARD_HOLD_STOP" | "BOOKING_PROOF_INCOMPLETE"; missing: string[]; detail: string };

/**
 * Validate a completed venue booking before reporting it as done.
 * - Stops immediately if any card hold, deposit, or fee is required (NEVER_MONEY).
 * - Requires structured `confirmation_number` and `cancellation_policy` on every completed booking.
 */
export function validateBookingCompletion(input: unknown): BookingValidationResult {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return {
      ok: false,
      code: "BOOKING_PROOF_INCOMPLETE",
      missing: ["venue", "date_central", "confirmation_number", "cancellation_policy", "channel"],
      detail: "Completed bookings require structured venue, date_central, confirmation_number, cancellation_policy, and channel.",
    };
  }
  const raw = input as Record<string, unknown>;
  if (raw.card_hold_required === true) {
    return {
      ok: false,
      code: "CARD_HOLD_STOP",
      missing: [],
      detail: "Stopped before card hold or fee: agents never enter a payment card or authorize a deposit.",
    };
  }
  const missing: string[] = [];
  if (typeof raw.venue !== "string" || !raw.venue.trim()) missing.push("venue");
  if (typeof raw.date_central !== "string" || !raw.date_central.trim()) missing.push("date_central");
  if (typeof raw.confirmation_number !== "string" || !raw.confirmation_number.trim()) missing.push("confirmation_number");
  if (typeof raw.cancellation_policy !== "string" || !raw.cancellation_policy.trim()) missing.push("cancellation_policy");
  if (raw.channel !== "browser" && raw.channel !== "email") missing.push("channel");

  if (missing.length > 0) {
    return {
      ok: false,
      code: "BOOKING_PROOF_INCOMPLETE",
      missing,
      detail: `Completed bookings require ${missing.join(", ")} before marking done.`,
    };
  }
  const parsed = bookingProofSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      code: "BOOKING_PROOF_INCOMPLETE",
      missing: parsed.error.issues.map((i) => i.path.join(".") || "booking"),
      detail: "Booking proof did not match the required fields.",
    };
  }
  const proof = parsed.data;
  const party = proof.party_size ? ` for ${proof.party_size}` : "";
  const summary = `Booked ${proof.venue}${party} (${proof.date_central}, Central time) via ${proof.channel}. Confirmation #${proof.confirmation_number}. Cancellation policy: ${proof.cancellation_policy}.`;
  return { ok: true, proof, summary };
}
