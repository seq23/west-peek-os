export const CONTEXT_BRAINS: readonly string[];
export const CONTEXT_SECTIONS: readonly string[];
export const CONTEXT_MAX_CHARS: number;
export function scrubLine(raw: string): string;
export function briefingContextFrom(bodies: [string, string][]): string | null;
export function readBriefingContext(dir?: string): string | null;
