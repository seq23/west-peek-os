export interface MayMerge { may: boolean; taken?: boolean; wait?: boolean; why: string }
export interface LandRef { run_id?: string; device_id?: string; base_url?: string }
export function askMayMerge(input: { baseUrl?: string; runId?: string; deviceId?: string; headers: Record<string, string> | null; fetchImpl?: typeof fetch }): Promise<MayMerge>;
export function settleMayMerge(ask: () => Promise<MayMerge>, opts?: { waitMs?: number; everyMs?: number; sleep?: (ms: number) => Promise<void>; now?: () => number }): Promise<MayMerge>;
export function askNow(env: NodeJS.ProcessEnv, land: LandRef | undefined): Promise<MayMerge>;
export function landEnv(env: NodeJS.ProcessEnv, jobDir: string, land: LandRef, opts?: { node?: string; script?: string }): { env: NodeJS.ProcessEnv; answer: () => MayMerge | null };
export function landWithTheYes(input: {
  run: () => Promise<{ ok: boolean; output: string; tail?: string }>;
  state: () => Promise<{ state: string | null; sha: string | null } | null>;
  ask: () => Promise<MayMerge>;
  gate: () => MayMerge | null;
}): Promise<{ ok: boolean; output?: string; merge_sha?: string; reason?: string }>;
export function withMergedFacts(report: Record<string, unknown>, states: Array<{ repo: string; state: string | null; sha: string | null }>, several: boolean): Record<string, unknown>;
