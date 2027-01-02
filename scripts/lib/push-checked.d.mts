/** Types for the one door a job's branch leaves by, held by tests/privacyBeforePush.test.ts. */
export const PRIVATE_HELD: string;
export const CHECK_NOT_RUN: string;
export interface Outgoing {
  diff: string;
  blobs: Map<string, string>;
}
export interface Verdict {
  ok: boolean;
  reason?: string;
  line?: string | null;
  unknown?: boolean;
}
export type PushResult = { ok: true; head: string; line: string | null } | { ok: false; tag: string; head: string | null; reason: string };
export function asAdded(name: string, text: string): string;
export function pushChecked(input: {
  cwd: string;
  branch: string;
  check: (source: Outgoing) => Verdict | Promise<Verdict>;
  extraText?: string[];
  env?: Record<string, string | undefined>;
  alreadyPublic?: string[];
}): Promise<PushResult>;
export function holdBack(cwd: string, branch: string, head: string | null): Promise<string | null>;
export function noPushEnv(env: Record<string, string | undefined>, dir: string): Record<string, string | undefined>;
export const HELD_STUCK: string;
export function holdLeftOver(cwd: string, branch: string): Promise<string | null>;
