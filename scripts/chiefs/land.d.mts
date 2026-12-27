export const LAND_OWNER: string;
export const OS_LAND_REPO: string;
export const LAND_REPOS: readonly string[];
export const AGENT_REVIEW_CLASSES: readonly string[];
export function landPaths(home?: string, repo?: string): { base: string; checkout: string; command: string; logs: string; lock: string; log: (pr: number) => string; record: string; hold: string };
export function landEnvironment(env?: Record<string, string | undefined>): Record<string, string | undefined>;
export function allGreen(rollup: unknown): boolean;
export function agentMayLand(body: unknown, classes?: readonly string[]): boolean;
export interface LandResult { ok: boolean; code?: string; detail?: unknown; pr?: number; state?: "none" | "running" | "landed" | "failed" | "unknown"; note?: string; log?: string[] }
export function createChiefLand(deps?: {
  home?: string;
  exec?: (file: string, args: string[], options?: { cwd?: string; timeout?: number }) => Promise<{ code: number; stdout: string; stderr: string }>;
  spawn?: (file: string, args: string[], options: Record<string, unknown>) => unknown;
  alive?: (pid: number) => boolean;
  judge?: ((prompt: string, timeoutMs?: number) => Promise<string | null>) | null;
  now?: () => number;
}): { start(args: { pr: number; words?: string; repo?: string; own_repair?: boolean; secondReadHead?: string | null }): Promise<LandResult>; status(args: { pr: number; repo?: string }): Promise<LandResult> };
export function runLand(input: { pr: number; words: string; repo?: string; home?: string; cwd?: string; sync?: (file: string, args: string[], options: Record<string, unknown>) => { status: number | null } }): number;
export function runOwnLand(input: { pr: number; head: string; repo?: string; home?: string; cwd?: string; now?: () => number; env?: Record<string, string | undefined>; sync?: (file: string, args: string[], options: Record<string, unknown>) => { status: number | null; stdout?: string; stderr?: string } }): number;
export function mayMerge(args: string[], env: Record<string, string | undefined>, ask: (args: string[]) => { status: number | null; stdout?: string }): string;
