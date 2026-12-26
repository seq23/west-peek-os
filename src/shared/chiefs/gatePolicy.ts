/**
 * The name the outgoing gate signs an approval card with when the gate, not a person's tap, decided it.
 * It lives here, with no imports, because the authorize choke point reads it: a static import of the gate
 * service from there closes a loop back to the model readers.
 */
export const CHIEF_GATE_POLICY = "policy:chief_gates";
