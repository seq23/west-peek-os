export function approvalComment(input: { repo: string; number: number; head: string; agent: string; priorMergedPull: number; lookedAt: string }, privateKey: string): string;
export function approveManagedWork(change: unknown, config: { project?: string; pullsToken?: string; privateKey?: string },
  dependencies?: { gh?: (token: string, args: string[], input?: string) => Promise<string>; currentLease?: () => Promise<boolean> }): Promise<{ ok: boolean; code?: string; receipt?: string; head?: string }>;
