export const CHROME: string;
export function profileDir(chief: string, home?: string): string;
export function exactOrigin(value: unknown): string | null;
export function openSignInWindow(input: { chief: string; origin: string }, deps?: Record<string, unknown>): { ok: boolean; detail: string };
