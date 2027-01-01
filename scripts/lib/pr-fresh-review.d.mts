/** Types for the landing's own fresh review, held by tests/porterPrLandLines.test.ts. */
type Code = { code: string; why: string };
type Seen = { head: string; headAt?: string | null; comments: unknown } | null;
type Posted = { ok: boolean; out?: string };
export const REVIEW_MS: number;
export function onlyNeedsFreshReview(sorted: { builder: readonly Code[]; reviewer: readonly Code[]; other: readonly Code[] }): boolean;
export function readFreshReview(text: unknown): { pass: boolean; lookedAt: string; findings: Array<{ finding: string; blocking: boolean }> } | null;
export function standingFail(comments: unknown, head: string, headAt?: string | null): string | null;
export function reviewClaudeArgs(o: { model: string; outPath: string; readPage: string; addDirs?: readonly string[]; denied?: readonly string[] }): string[];
export function freshReviewPrompt(o: { number: number; url: string; head: string; why: string; request?: string | null; plan?: string | null; outPath: string; diffPath: string; checklist: string; readPage: string }): string;
export function freshReview(
  o: { number: number; runId: string; reviewer: readonly Code[]; privateJob?: boolean },
  deps: {
    view: () => Promise<Seen>;
    turn: (head: string, why: string) => Promise<{ text: string | null; spent?: { reason: string; waits_seconds?: number } | null }>;
    postPass: (line: string) => Promise<Posted>;
    postFail: (body: string) => Promise<Posted>;
  },
): Promise<{ ok: boolean; line?: string; reason?: string; waits_seconds?: number }>;
