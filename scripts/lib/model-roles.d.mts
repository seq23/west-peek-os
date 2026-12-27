/** Types for scripts/lib/model-roles.mjs — which route does a Mac job's turn (the row of the one rule table). */
export type Role = "worker" | "brain";
export type MacRoute = "claude" | "codex" | `agy:${string}`;
export type JobClass = "HIGH_STAKES" | "HARD_INTERNAL" | "READING" | "BULK_WRITING";
export interface Roles {
  jobs: Record<string, Record<string, JobClass>>;
  markers: RegExp[];
  table: {
    lanes: Record<string, { company: string; where: string; worker?: string; mac?: string; free?: boolean; agy_group?: string; hook?: string }>;
    kinds: Record<string, { kind: number | string; second_opinion?: boolean; lanes: Array<{ lane: string; model?: string; masked_only?: boolean }> }>;
    default_kind: JobClass;
    chief_session: { lanes: { lane: string; model?: string }[] };
    backup?: { lanes: string[]; seats: string[]; after: string[]; default: string };
    seat_invocation?: Record<string, { model?: string }>;
  };
  [k: string]: unknown;
}
export interface RunResult { code: number | null; out: string; err: string }
export interface Route { jobClass: JobClass; private: boolean; workClass: string; order: MacRoute[]; skipped?: Array<{ lane: string; reason: string }>; models?: { claude?: string }; held: boolean; role: Role; why: string }
export declare const ROLES_FILE: string;
export declare const ORDER_FILE: string;
export declare const JOB_CLASSES: readonly JobClass[];
export declare const CODEX_LIMIT_EXIT: number;
export declare const CODEX_LIMIT_TAG: string;
export declare const CLAUDE_CHECK_TAG: string;
export declare function loadRoles(text?: string, orderText?: string): Roles;
export declare function confidentialMarkerIn(text: string): string | null;
export declare function lanesWithBackup(table: Roles["table"], workClass: string, backupOn?: boolean): Array<{ lane: string; model?: string; masked_only?: boolean }>;
export declare function chiefSeats(table: Roles["table"], backupOn?: boolean): string[];
export declare function chiefApiModel(table: Roles["table"]): string;
export declare function macLanes(workClass: string, roles?: Roles, backupOn?: boolean): { order: MacRoute[]; skipped: Array<{ lane: string; reason: string }>; models: { claude?: string } };
export declare function agyGroupOf(model: string): string;
export declare function agyUsable(group: string, read?: () => string): { ok: boolean; why: string };
export declare function spawnAgy(o: { prompt: string; model: string; cwd?: string; addDirs?: readonly string[]; signal?: AbortSignal; env?: Readonly<Record<string, string | undefined>> }): Promise<RunResult>;
export declare function materialsBlock(dirs: readonly string[], roles?: Roles): string | null;
export declare function jobClassFor(kind: string | null | undefined, phase: string | null | undefined, roles?: Roles): JobClass;
export declare function routeFor(input: { kind?: string | null; phase?: string | null; prompt: string; materialDirs?: readonly string[]; privateModelOnly?: boolean; backupOn?: boolean }, roles?: Roles): Route;
export declare function workerLimit(result: RunResult, spent?: (r: RunResult) => string | null): string | null;
export declare function runInOrder(deps: {
  route: Route;
  runBrain: () => Promise<RunResult>;
  runWorker: () => Promise<RunResult>;
  runAgy?: (model: string) => Promise<RunResult>;
  agySpent?: (r: RunResult) => string | null;
  agyReady?: (group: string) => { ok: boolean; why: string };
  brainSpent?: (r: RunResult) => string | null;
  workerSpent?: (r: RunResult) => string | null;
  workerUsable?: () => { ok: boolean; why: string };
  resetsIn?: (notices: string[]) => number;
  onLine?: (line: string) => void;
}): Promise<RunResult & { servedBy: "claude" | "codex" | "agy" | "none"; role: Role; heldForClaude?: string; bothSpent?: boolean; resetsInSeconds?: number }>;
