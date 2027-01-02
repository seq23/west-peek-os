type Draft = { action?: "draft"; base: string; patch: string; title: string } | { action: "resume"; base: string; title: string };
export function prepareChiefDraft(
  call: { chief: "wren" | "walker"; id: string }, change: Draft,
  config: { project: string; fork: string; forkToken: string; pullsToken: string },
  dependencies: {
    reviewedBase: (project: string) => Promise<boolean>;
    currentLease: () => Promise<boolean>;
    publicContent: (title: string, patch: string) => Promise<boolean>;
    /** The build's privacy check (privateProof's answer) over what is about to be published; `worktree` is the scratch repository. */
    privacyCheck: (source: import("../lib/push-checked.mjs").Outgoing, worktree: string) => import("../lib/push-checked.mjs").Verdict | Promise<import("../lib/push-checked.mjs").Verdict>;
    push?: typeof import("../lib/push-checked.mjs").pushChecked;
    run?: (token: string, command: string, args: string[], input?: string, cwd?: string) => Promise<string>;
  },
): Promise<{ ok: false; code: string; head?: string; detail?: string } | { ok: true; receipt: string; head: string }>;
export function guardedPath(path: string, registryOk?: boolean): boolean;
