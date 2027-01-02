export function attachmentUrl(origin: string, cardId: string, routePath: string): URL;
export function chiefClaudeArgs(input: { model: string; cwd: string; job: { employee: { name: string }; alert_turn?: boolean }; socket?: string }): string[];
export function judgeClaudeArgs(model?: string): string[];
export function chiefCodexArgs(output: string, socket?: string): string[];
export function spawnCodex(
  opts: { prompt: string; cwd: string; signal?: AbortSignal; resultPath: string; socket?: string | null },
  exec?: (...args: any[]) => Promise<{ stdout?: string; stderr?: string }> & { child: { stdin: { on: (...args: any[]) => void; end: (...args: any[]) => void } } },
): Promise<{ code?: number; out?: string; err?: string; stopped?: string; toolsMissing?: string; failure?: string }>;
export function codexToolsUnreachable(stdout: string): string;
export function apiOutOfCredit(text: string): boolean;
export function chiefChildEnvironment(env: Record<string, string | undefined>): Record<string, string | undefined>;
export function readChiefRunBudget(options?: { maxTurns?: number; maxTokens?: number; rereadWeight?: number }): (event: Record<string, unknown>) => string | null;
/** The reason the chief tool server cannot start on this Mac, or "" when its packages are installed. */
export function chiefToolServerMissing(installed?: (name: string) => boolean): string;
export function run(
  job: {
    phase: string;
    employee: { name: string };
    card: { id: string };
    request?: string;
    attachments?: { id: string; filename: string; path: string }[];
    /** Her agy and Codex switch as the Worker stamped it at the claim; anything but true is off. */
    backup_lanes_on?: boolean;
    /** Set by the Worker when the card carries alert words: read tools and hand_to_chief only, no web search. */
    alert_turn?: boolean;
    /** Set by the Worker when this session must skip paid API lanes. */
    no_paid_api?: boolean;
  },
  ctx: { jobDir: string; workspace?: (tool: string, args: unknown, signal: AbortSignal) => Promise<unknown>; progress?: (line: string) => void },
  dependencies?: {
    loadAttachment?: (cardId: string, route: string, target: string) => Promise<void>;
    runClaude?: SeatAttempt;
    runCodex?: SeatAttempt;
    codexUsable?: () => { ok: boolean };
    agyUsable?: (group: string) => { ok: boolean; why?: string };
    runAgy?: SeatAttempt;
    toolServerMissing?: () => string;
    probeTools?: (o: { socket: string; tools: readonly string[] }) => Promise<string>;
    scooterWatch?: () => string | null;
    /** Where the partner tail watcher keeps its state on this Mac. */
    scooterWatchDir?: string;
    worker?: Record<string, unknown>;
  },
): Promise<{ phase: string; status: string; reply?: string; model_unavailable?: boolean; routing?: string[]; reason?: string }>;

type SeatAttempt = (opts: { cwd: string; prompt: string; resultPath: string; socket?: string; tools?: readonly string[]; api?: boolean; onStart?: () => void }) => Promise<{ code: number; out: string; err: string; providerError?: string; toolsMissing?: string }>;
export const CHIEF_MCP_TOOLS: readonly string[];
export const CHIEF_ALERT_TOOLS: readonly string[];
export function chiefTools(job: { alert_turn?: boolean } | null): readonly string[];
export function carriesSecret(text: string, env?: Record<string, string | undefined>): boolean;
export function chiefToolCall(
  workspace: (tool: string, args: unknown, signal?: AbortSignal) => Promise<any>,
  job: {
    card: { id: string }; employee?: { name: string }; model?: string; private_model_only?: boolean; backup_lanes_on?: boolean;
    request?: string; attachments?: unknown[]; drive_files?: { title: string; text?: string | null }[]; materials_readable?: boolean;
  },
  env: Record<string, string | undefined> | undefined,
  signal: AbortSignal,
  prepare?: (...args: any[]) => Promise<any>,
  approve?: (...args: any[]) => Promise<any>,
  seat?: { lane: string },
  browserDeps?: Record<string, unknown>,
  workerDeps?: Record<string, unknown>,
): ((tool: string, args: unknown) => Promise<any>) & { close(): Promise<void> };
export function buildSessionPrompt(
  job: Record<string, unknown>,
  promptText: string,
  paths: { workDir: string; resultPath: string },
): string;
export function tailOutage(dir: string): { name: string | null; unknown: boolean; lanes?: string[]; key?: string; told?: string | null; since?: string } | null;
export function scooterWatchNote(dir: string, now?: number): string;
export function watchFor(job: { employee?: { name?: string }; other_partner?: boolean } | null | undefined, read: () => string | null): string | null;

export function chiefSpawnBase(helper: boolean, source: Record<string, string | undefined>): Record<string, string | undefined>;
export const AGY_HELPER_NOTE: string;
export function helperAgy(
  env: Record<string, string | undefined>,
  runIt?: (turn: { prompt: string; model: string; cwd?: string; signal?: AbortSignal }, options: { env: Record<string, string | undefined>; readOnly: (string | null)[] }) => Promise<{ code: number; out: string; err: string; toolsMissing?: string }>,
  checkout?: string | null,
): (turn: { prompt: string; model: string; cwd?: string; signal?: AbortSignal }) => Promise<{ code: number; out: string; err: string; toolsMissing?: string }>;
/** The site build's privacy check on a chief's draft, over the files this turn holds. */
export function chiefDraftPrivacy(
  turn: {
    job: { request?: string; attachments?: unknown[]; drive_files?: { title: string; text?: string | null }[]; materials_readable?: boolean };
    reading: { privacy?: string | null } | null;
    staged: { filename: string; localPath: string }[];
    env: Record<string, string | undefined> | undefined;
    signal: AbortSignal;
  },
  source: import("../lib/push-checked.mjs").Outgoing,
  worktree: string,
): Promise<{ ok: boolean; unknown?: boolean; reason?: string }>;
