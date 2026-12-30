/* eslint-disable @typescript-eslint/no-explicit-any */
export const PRICE: number;
export const MOST: number;
export function recheck(input: any): Promise<{ from: string; quote: string; checkedAt: string; results: Record<string, string> }>;
export function tally(results: Record<string, string>): Record<string, number>;
