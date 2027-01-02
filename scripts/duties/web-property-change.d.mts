export function porterPhasePrompt(text: string, phase: string): string;
/** The private-document check over the Drive package, the emailed files and the PR's diff. */
export function privateProofFor(
  job: { reading?: { privacy: string | null; live?: string; carried?: boolean } | null; attachments?: ReadonlyArray<{ filename: string; merged?: boolean }>; request?: string; ask?: string },
  driveDir: string,
  worktree: string,
  ctx: unknown,
  jobDir: string,
  progress: (line: string) => void,
  source?: { diff: string | null; blobs?: Map<string, string> } | null,
): Promise<{ ok: boolean; checked: number; line?: string | null; reason?: string; files?: string[]; unknown?: boolean }>;
/** The commit already on GitHub for the first of these branches that has one; "" when none does. */
export function publishedHeadOf(worktree: string, branches: readonly (string | null | undefined)[]): Promise<string>;
export function shownHeadFor(job: any): string | null;
export function rebuildHead(worktree: string, job: any, branches: readonly (string | null | undefined)[]): Promise<string>;
/**
 * Types for the two pure readers `tests/porterNotices.test.ts` holds to the Worker's own
 * (`cleanPreviewUrls` in src/shared/work/porterNotices.ts) — one rule, two runtimes, the same answers.
 */
export function previewUrlsFrom(deploymentStatuses: ReadonlyArray<{ environment_url?: string | null }>, commentBodies: readonly string[], pagesHosts?: readonly string[], branch?: string, headSha?: string): string | null;
export function undeployedPreviewReason(checkState: string, previewUrl: string | null | undefined, pagesHosts: readonly string[] | null | undefined, prUrl: string): string | null;
export function branchAlias(branch: string | null | undefined): string;
/** Did Claude Code stop because its plan's usage is spent? The notice's own words, or null. Only a failed or unreadable run is inspected. */
export function claudeSpentUsage(run: { out: string; err: string }): string | null;
export function codexSpentUsage(run: { out: string; err: string }): string | null;
/** A spent plan (a Codex limit, a spent brain turn, or both seats): a report that asks the Worker to hold the card until the reset, or null for any other run. */
export function spentReport(phase: string, claude: { bothSpent?: boolean; heldForClaude?: string; servedBy?: string; resetsInSeconds?: number; out?: string; err?: string } | null | undefined, result?: unknown): { phase: string; status: "failed"; reason: string; waits_seconds: number } | null;
export const CLAUDE_CHECK_NOTE: string;
export function runModel(
  opts: { job?: { card_kind?: string; private_model_only?: boolean; backup_lanes_on?: boolean } | null; phase?: string; prompt: string; jobDir?: string | null; materialDirs?: string[]; onLine?: (line: string) => void; [k: string]: unknown },
  deps?: {
    runBrain?: () => Promise<{ code: number | null; out: string; err: string }>;
    runWorker?: () => Promise<{ code: number | null; out: string; err: string }>;
    brainSpent?: (r: { out: string; err: string }) => string | null;
    workerSpent?: (r: { out: string; err: string }) => string | null;
    workerUsable?: () => { ok: boolean; why: string };
  },
): Promise<{ code: number | null; out: string; err: string; servedBy: "claude" | "codex" | "none"; heldForClaude?: string; bothSpent?: boolean; resetsInSeconds?: number }>;
export function runRefusal(
  run: { script?: string; env?: string; args?: readonly string[] },
  gate: { admittedNow: readonly string[]; base: readonly string[]; job: unknown; phase: string },
): string | null;
/** Every allowed delivery variable, set and verified in BOTH Pages environments; returns the proof lines (never a value). */
export function applyPagesEnv(
  pagesEnv: unknown,
  env: Record<string, string | undefined>,
  progress?: ((line: string) => void) | null,
  registry?: unknown,
  opts?: { branch?: string; rebuildWaitMs?: number; putSecret?: (entry: { project: string; name: string }, env: Record<string, string | undefined>, environment: string) => Promise<{ outcome: string; why: string | null }> },
): Promise<string[]>;
/** The v1.0 bar (13 Nov 2026): the fresh-eyes review and the first run on the preview. */
export const REVIEW_PHASE: string;
export const REVIEW_ROUNDS: number;
export const FIRST_RUN_SCRIPT: string;
export const FIRST_RUN_SENTINEL: string;
export type ReviewFinding = { lens: string; finding: string; blocking: boolean };
export type ReviewHold = { item: string; check: string; held: boolean; by?: string; why?: string; on_card?: string; part?: string };
export const HOLD_BY: string[];
export type UnmetCheck = { id: string; item: string; check: string };
export function unmetChecks(result: { items?: ReadonlyArray<{ item?: string; state?: string; done_when?: ReadonlyArray<{ check?: string; met?: boolean }> }> } | null | undefined): UnmetCheck[];
export function unmetBlock(unmet: readonly UnmetCheck[]): string;
export function readReview(text: string | null | undefined, opts?: { otherParts?: string[]; unmet?: readonly UnmetCheck[] }): { findings: ReviewFinding[]; holds: ReviewHold[]; summary: string } | null;
export function notHeldFindings(holds: ReviewHold[] | null | undefined): ReviewFinding[];
export function reviewHoldsOf(result: unknown): ReviewHold[];
export function runReview(opts: Parameters<typeof runModel>[0], deps?: Parameters<typeof runModel>[1] & { resetsIn?: (notices: string[]) => number }): ReturnType<typeof runModel>;
export function reviewAndFix(args: {
  review: (round: number) => Promise<{ verdict?: { findings: ReviewFinding[]; holds?: ReviewHold[]; summary: string } | null; report?: unknown }>;
  rebuild: (blocking: ReviewFinding[], round: number) => Promise<{ report?: unknown }>;
  rounds?: number;
  phase?: string;
}): Promise<{ line?: string; holds?: ReviewHold[]; report?: { phase: string; status: string; reason: string } & Record<string, unknown> }>;
export type FirstRun = { ok: boolean; line: string; waits_seconds?: number };
export function firstRunVerdict(run: { hasScript: boolean; exit?: number; out?: string }): FirstRun;
export function firstRunCapWait(out: string | null | undefined, now?: number): number | null;
export function firstRunKey(job: unknown): string;
export const FIRST_RUN_WAITS: number;
export type KeptBuild = { key: string; head: string | null; preview_url?: string | null; report: Record<string, unknown>; carried?: Record<string, unknown>; waits?: number; done?: boolean };
export function keepForFirstRun(packageDir: string, repo: string, kept: KeptBuild): void;
export function resumeFirstRun(input: { packageDir: string; repo: string; key: string; head: string | null; firstRun: (previewUrl: string) => Promise<FirstRun> }): Promise<Record<string, unknown> | null>;
export function settleFirstRun(input: { packageDir: string; repo: string; kept: KeptBuild; ran: FirstRun }): Record<string, unknown>;
export function firstRunArgs(previewUrl: string | null | undefined): { args: string[]; envUrl: string };
export function accountingOf(result: unknown): Array<{ ask: string; how: string; done_when?: string[] }>;
export function answersOf(result: unknown): Array<{ question: string; answer: string }>;
export function itemsOf(result: unknown): Array<{ item: string; state: string; note?: string; done_when?: Array<{ check: string; met: boolean; note?: string }>; blocked_by?: string }>;
/** Spending from an email is a named stop (13 Nov 2026): what in a result would cost money. */
export const SPEND_STOP: string;
export function spendIn(parsed: unknown): string[];
export function listedSpendIn(parsed: unknown): string[];
export function purchaseRunsIn(parsed: unknown): string[];
export function pagesConfiguredNames(project: string | null, token: string | undefined): Promise<{ names: Set<string> | null; why: string | null }>;
export function readResult(text: string, phase: string): { result: Record<string, unknown> | null; problem: string | null };
export function createNewRepo(
  repoPath: string,
  githubRepo: string | null,
  env: Record<string, string | undefined>,
  progress: (line: string) => void,
  deps?: { sh: (cmd: string, args: string[], opts?: Record<string, unknown>) => Promise<{ stdout: string; stderr?: string }>; fetch: typeof fetch },
): Promise<{ ok: boolean; why?: string; created?: boolean; pagesHost?: string }>;
/** A fix turn after the review that asked for runs goes through the build turn's run loop (14 Nov 2026). */
export function settleFixTurn<R extends { status?: string } | null>(result: R, problem: string | null, settleRuns: ((r: NonNullable<R>, note: string | null) => Promise<{ result: unknown; problem: string | null }>) | null, note: string | null): Promise<{ result: any; problem: string | null }>;
/** One bounded runs loop for every BUILD turn, one repo or several (28 Nov 2026). */
export function makeRunSettler(opts: { apply: (runs: any) => Promise<any[]>; rerun: (done: any[], round: number, note: string | null) => Promise<{ result: any; problem: string | null }>; rounds?: number }): (asked: any, withNote?: string | null) => Promise<{ result: any; problem: string | null }>;
/** Where each file the partner sent sits in the worktree, byte for byte, or NOT FOUND (wc_76e6d7ff, 17 Nov 2026). */
export function hisFilesOnBranch(worktree: string, attachmentsDir: string): string[];
/** The reviewer's block for `hisFilesOnBranch`; empty when he sent no files. */
export function hisFilesBlock(lines: readonly string[]): string;

/** This round's changed files first, then the rest of the PR, unique (18 Nov 2026). */
export function roundFirst(prFiles: readonly string[] | null | undefined, roundFiles: readonly string[] | null | undefined): string[];

/** What the pages this branch adds or edits against main still show as not done (25 Dec 2026). */
export function placeholdersOfChange(worktree: string, prFiles?: readonly string[] | null): Promise<string[]>;

/** Before ~/bin/land: land --check, one builder turn for the lines it lacks, land --check again (28 Nov 2026). */
export function landLinesFirst(
  opts: { job: unknown; names: unknown; jobDir: string; packageDir: string; attachments: unknown; ctx: unknown; progress: (line: string) => void; land: string },
  deps?: {
    check?: () => Promise<{ code: number; out: string }>;
    turn?: (note: string, linesPath: string) => Promise<unknown>;
    write?: (lines: any, codes: any) => { ok: boolean; line?: string; tag?: string; why?: string };
    review?: (reviewer: ReadonlyArray<{ code: string; why: string }>) => Promise<{ ok: boolean; line?: string; reason?: string; waits_seconds?: number }>;
    mayPublish?: (text: string) => Promise<{ ok: boolean; unknown?: boolean; reason?: string }>;
  },
): Promise<{ ok: boolean; line?: string; reason?: string; waits_seconds?: number }>;
export function rebuildBlock(job: any): string[];
export function inertRebuild(job: any, headBefore: string | null | undefined, headAfter: string | null | undefined): boolean;
export function partsToBuild<T extends { pr?: { url?: string | null; check_state?: string | null } | null }>(job: any, parts: readonly T[]): T[];
export function inertSeveralRebuild(job: any, heads: ReadonlyArray<{ before?: string | null; after?: string | null }>): boolean;
export function severalChanged(heads: ReadonlyArray<{ before?: string | null; after?: string | null }>): boolean;
export function isSeveral(job: any): boolean;
export function partOf(job: any): { repo: string; others: string[] } | null;
export function partJobFor(job: any, p: any, parts: readonly any[]): any;
export function joinPartReport(joined: any, repo: string, r: any): any;
export function joinedFields(joined: any): any;
export function cliResult(code: number, out: string, err: string, withheld?: readonly string[]): { code: number; out: string; err: string; withheld: string };
export function splitMaterial(m: unknown): unknown;
export declare const PUSH_REFUSED_STOP: string;
/** D7: the given PR when it is OPEN, else a new one made by `create` and re-read; throws when no open one can be made. */
export function openPrOnly<T extends { number: number; state: string }>(pr: T, create: (old: T) => Promise<unknown>, view: () => Promise<T>): Promise<T>;
export function landReading(said: unknown): { ok: true; reads: string } | { ok: false; why: string };
export type LandingReading = { ok: boolean; reads?: string; reason?: string; waits_seconds?: number };
export function landingReads(
  input: { job: { property_host?: string | null; request?: string | null; model?: string | null }; pr: { number: number; url?: string }; cwd: string; jobDir: string; ctx: { signal?: AbortSignal; progress?: (line: string) => void } },
  deps?: { diff?: () => Promise<string>; turn?: (prompt: string, outPath: string) => Promise<{ said: unknown; spent: { reason: string; waits_seconds?: number } | null }> },
): Promise<LandingReading>;
/** What a stopped `land` said, short: from its last "what happened:" line, else the last lines of stdout and stderr. */
export function stopTail(stdout: unknown, stderr: unknown): string;
export function landOne(input: {
  land: string;
  pr: { number: number; url: string };
  cwd: string;
  jobDir: string;
  ctx: { land?: Record<string, unknown>; progress?: (line: string) => void; signal?: AbortSignal };
  job: { property_host?: string | null; card?: { id?: string | null } | null };
  read?: (input: Parameters<typeof landingReads>[0]) => Promise<LandingReading>;
}): Promise<{ ok: boolean; output?: string; merge_sha?: string; reason?: string; waits_seconds?: number }>;
export function spawnAgyWalled(
  turn: { prompt: string; cwd?: string; addDirs?: readonly string[]; signal?: AbortSignal; phase?: string },
  model: string,
  run?: (turn: { prompt: string; model: string; cwd?: string; addDirs?: readonly string[]; signal?: AbortSignal }, options: { deny: string[] }) => Promise<{ code: number; out: string; err: string; toolsMissing?: string }>,
): Promise<{ code: number; out: string; err: string; toolsMissing?: string }>;
/** The LAND report's proof: the items a private job kept off the PR first, then the live proof. */
export function landProof(result: { live_proof?: unknown }, jobDir: string, more?: readonly string[]): string;
/** After a BUILD turn: commit (Codex, agy), read what would leave, and only then push and open the PR. */
export function shipBuildTurn(
  claude: { servedBy?: string } | null,
  turn: { phase: string; resultPath: string; worktree: string; branch: string; jobDir: string; progress?: (line: string) => void; check: (source: { diff: string; blobs: Map<string, string> }) => Promise<{ ok: boolean; reason?: string | null; unknown?: boolean; line?: string | null }> },
  deps?: { run?: (cmd: string, args: string[], options: { cwd: string }) => { status: number | null; stdout?: string; stderr?: string } },
): Promise<{ ok: boolean; reason?: string; tag?: string; why?: string; pr?: { url: string; number: number } } | null>;
