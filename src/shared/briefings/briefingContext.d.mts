export const CONTEXT_SECTIONS: readonly string[];
export const CONTEXT_MAX_CHARS: number;
export function withoutPrivateSpans(text: unknown): string;
export function scrubLine(raw: string): string;
export function briefingContextFrom(bodies: [string, string][]): string | null;
