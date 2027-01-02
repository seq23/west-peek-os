export const WORKER_KIND: string;
export const WORKER_PHASE: string;
export const MAX_WORKER_TASKS: number;
export const MAX_WORKER_FILES: number;
export const INLINE_TEXT_BYTES: number;
export const RESULT_WAIT_MS: number;
export const SHORT_WAIT_MS: number;
export const MAX_ANSWER_CHARS: number;
export function workerPrompt(input: { chief: string; task: string; files: Array<{ filename: string; media_type?: string; localPath: string }>; inlined: Array<{ filename: string; text: string }>; resultPath: string }): string;
export function readWorkerAnswer(text: string | null | undefined, by?: string): { status: "done"; answer: string } | { status: "failed"; reason: string };
export function createChiefWorker(job: Record<string, any>, signal: AbortSignal, deps: Record<string, any>): {
  start(args: unknown): Promise<any>;
  result(args: unknown, waitMs?: number): Promise<any>;
  close(): Promise<void>;
};
