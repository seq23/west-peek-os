/** Types for the list of what Wren may not publish by herself (the script itself runs on the Mac as plain JavaScript). */
export const OS_GATE_FILES: readonly string[];
export type RepairTier = "owner" | "second_read" | null;
export const pathWords: (file: string) => string[];
export function repairTier(repo: string, file: unknown): RepairTier;
export function repairFilesTier(repo: string, files: unknown): { tier: RepairTier; held: string[] };
