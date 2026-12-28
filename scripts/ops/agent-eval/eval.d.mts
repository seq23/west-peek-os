import type { Chief, MODEL_CASES } from "./cases.mjs";

export type ModelCase = (typeof MODEL_CASES)[number];
export type Answer = { ok: true; text: string; usage?: { input: number; output: number } } | { ok: false; detail: string; usage?: { input: number; output: number } };
export type EvalResult = {
  ran: number;
  passed: number;
  failed: { name: string; why: string }[];
  unknown: { name: string; why: string }[];
  calls: number;
  usage: { input: number; output: number };
  ok: boolean;
  stop: string | null;
};
export declare function sessionPrompt(chief: Chief, testCase: ModelCase, promptText: string): string;
export declare function judgePrompt(rubric: string, report: unknown): string;
export declare function outerJson(text: string): string | null;
export declare function readVerdict(text: string): { pass: boolean; why: string } | null;
export declare function readStream(stdout: string): Answer;
export declare function runEval(input: {
  ask: (prompt: string) => Promise<Answer>;
  promptText: string;
  cases?: ModelCase[];
  chiefs?: Chief[];
  only?: string[];
}): Promise<EvalResult>;
