export type BriefingStep = (op: string, extra?: Record<string, unknown>) => Promise<Record<string, unknown>>;
export interface BriefingDeps {
  step: BriefingStep;
  newWorker: () => { start: (a: { task: string }) => Promise<any>; result: (id: string, ...rest: any[]) => Promise<any>; close: () => Promise<unknown> };
  write: (prompt: string) => Promise<string | null>;
  grade: (prompt: string) => Promise<string | null>;
  context: () => string | null | Promise<string | null>;
  signal: AbortSignal;
  log?: (line: string) => void;
}
export function runWebTask(worker: unknown, task: string, signal: AbortSignal): Promise<{ ok: boolean; answer?: string; reason?: string }>;
export function runBriefing(id: string, deps: BriefingDeps): Promise<{ outcome: string; [key: string]: unknown }>;
export function drainBriefings(ids: string[], makeDeps: (id: string) => BriefingDeps, log?: (line: string) => void): Promise<Array<{ id: string; outcome: string; reason?: string }>>;
export declare function settleBriefings<T>(result: T, outcomes: readonly { outcome: string; reason?: string; id?: string }[] | null | undefined): T;
