export const MAX_UPLOAD_BYTES: number;
export function readWorkingFile(root: string, file: string): Promise<{ ok: true; bytes: Buffer } | { ok: false; code: string }>;
export function uploadFromWorkingFolder(root: string, args: Record<string, unknown>, worker: (file: Record<string, string>) => Promise<unknown>): Promise<unknown>;
