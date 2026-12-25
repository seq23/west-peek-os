/**
 * Role and shared inboxes a sponsor email never goes to unless the address was owner-supplied, owner-contacted or a
 * brand's own reply. No imports: the Worker and the plan loader (scripts/ops, run by plain node) read this one list.
 */
export const ROLE_INBOX_LOCAL_PARTS = [
  "info",
  "hello",
  "press",
  "partnerships",
  "marketing",
  "events",
  "team",
  "contact",
  "support",
  "sales",
] as const;

const ROLE_INBOX_SET = new Set<string>(ROLE_INBOX_LOCAL_PARTS);

export function isRoleInbox(email: string): boolean {
  const normalized = (email ?? "").trim().toLowerCase();
  const at = normalized.indexOf("@");
  if (at <= 0) return false;
  return ROLE_INBOX_SET.has(normalized.slice(0, at));
}
