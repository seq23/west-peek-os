/**
 * A CHIEF ON CC IS AN ASSIGNMENT (25 Dec 2026, her words: "maybe the solution is to always cc our repsective chiefs
 * of staff and we give them mail boxes"; "these are types of things we shouldnt have to ask ....tehy should just do").
 * Only the addresses on the envelope and headers, and the two tags, are read here: nothing decides what a person
 * MEANT. Callers act on these only for partner-authenticated mail.
 */
import { employeeSenderAddress } from "../registry/employeeMail";

export type ChiefName = "Wren" | "Walker";
export const CHIEF_ADDRESSES: Readonly<Record<string, ChiefName>> = Object.fromEntries(
  (["Wren", "Walker"] as const).map((name) => [employeeSenderAddress(name), name]),
);

/** The bare addresses in a To or Cc header value. A quoted display name can hold a comma or an address: dropped. */
export function addressesIn(header: string | null | undefined): string[] {
  return String(header ?? "").replace(/"(?:[^"\\]|\\.)*"/g, " ").split(/[,;]/)
    .map((part) => (/<([^<>]*)>/.exec(part)?.[1] ?? part).trim().toLowerCase())
    .filter((address) => address.includes("@") && !/\s/.test(address));
}

export function isChiefAddress(address: string | null | undefined): boolean {
  return Object.hasOwn(CHIEF_ADDRESSES, String(address ?? "").trim().toLowerCase());
}

/** The chiefs a message is addressed to (To, Cc, or the envelope recipient: a Bcc arrives only there) or tags. */
export function chiefsAsked(input: { to?: string | null; cc?: string | null; envelopeTo?: string | null; written?: string }): ChiefName[] {
  const found = new Set<ChiefName>();
  for (const address of [...addressesIn(input.to), ...addressesIn(input.cc), ...addressesIn(input.envelopeTo)]) {
    if (isChiefAddress(address)) found.add(CHIEF_ADDRESSES[address]!);
  }
  for (const [, tag] of String(input.written ?? "").matchAll(/(?<![\w#/])#(wren|walker)\b/gi)) {
    found.add(tag!.toLowerCase() === "wren" ? "Wren" : "Walker");
  }
  return [...found];
}

/** Who owns it: the sender's own chief when both (or neither) are asked; the one asked otherwise. */
export function chiefFor(own: string, asked: readonly ChiefName[]): ChiefName {
  return asked.includes(own as ChiefName) || !asked.length ? (own as ChiefName) : asked[0]!;
}
