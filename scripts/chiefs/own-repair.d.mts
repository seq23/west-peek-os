/** Types for the own-repair rules (the script itself runs on the Mac as plain JavaScript). */
export const OWN_BRANCH: RegExp;
export const OWN_REVIEW_CLASSES: readonly string[];
export const OWN_DIFF_MAX: number;
export const OWN_HOLD_MS: number;
export function ownRepairPrompt(change: { repo?: string; title?: unknown; body?: unknown; files?: string[]; diff?: string }): string;
export const OWN_READ_MAX: number;
export const OWN_READS_SHAPE: RegExp;
export function readOwnRepair(text: unknown): { answer: "yes"; reads: string } | { answer: "no" | "unsure"; reads: null } | null;
export const undoCommand: (pr: number, repo: string) => string;
export function ownRecord(input: { at: string; pr: number; repo: string; head: string; title: unknown; files: string[] }): string;
