export const LAND_REPO: string;
export const AGENT_REVIEW_CLASSES: readonly string[];
export function landPaths(home?: string): { base: string; checkout: string; command: string; logs: string; lock: string; log: (pr: number) => string };
export function landEnvironment(env?: Record<string, string | undefined>): Record<string, string | undefined>;
export function allGreen(rollup: unknown): boolean;
export function agentMayLand(body: unknown): boolean;
export interface LandResult { ok: boolean; code?: string; detail?: unknown; pr?: number; state?: "none" | "running" | "landed" | "failed" | "unknown"; note?: string; log?: string[] }
export function createChiefLand(deps?: {
  home?: string;
  exec?: (file: string, args: string[], options?: { cwd?: string; timeout?: number }) => Promise<{ code: number; stdout: string; stderr: string }>;
  spawn?: (file: string, args: string[], options: Record<string, unknown>) => unknown;
  alive?: (pid: number) => boolean;
}): { start(args: { pr: number; words: string }): Promise<LandResult>; status(args: { pr: number }): Promise<LandResult> };
export function runLand(input: { pr: number; words: string; home?: string; cwd?: string; sync?: (file: string, args: string[], options: Record<string, unknown>) => { status: number | null } }): number;
