/**
 * SHARED MAIL DOMAINS NEVER MAKE SOMEONE PART OF A BRAND (owner, 4 Nov 2026): somebody at one of these belongs to a
 * sponsor record only by their full address, or on a thread we sent. The one list, read by the inbound matcher
 * (tlcBrandReply.ts) and by the door outgoing mail passes (services/sponsorMailGate.ts).
 */
export const FREE_MAIL_DOMAINS: ReadonlySet<string> = new Set([
  "gmail.com", "googlemail.com", "yahoo.com", "ymail.com", "outlook.com", "hotmail.com", "live.com", "msn.com",
  "icloud.com", "me.com", "mac.com", "aol.com", "proton.me", "protonmail.com", "pm.me", "zoho.com", "gmx.com",
  "fastmail.com", "comcast.net", "att.net", "verizon.net", "sbcglobal.net",
]);

export const emailDomain = (email: string): string => email.trim().toLowerCase().split("@")[1] ?? "";
