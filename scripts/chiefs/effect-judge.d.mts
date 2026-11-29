export const JUDGE_ANSWERS: readonly string[];
export function judgePrompt(facts: Record<string, unknown>): string;
export function readJudgement(text: unknown): string | null;
export function createEffectJudge(seats: ((prompt: string) => Promise<string | null>)[]): (facts: Record<string, unknown>) => Promise<string | null>;
