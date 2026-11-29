export interface LiveAsk { n: number; words: string; via: "page" | "email"; proof: string; live: string; setup?: string; cleanup?: string; optIn?: boolean }
export type Row = Record<string, unknown>;
export type Reader = (sql: string) => Promise<Row[]>;
export interface LiveRecord { since: string; turns: Row[]; events: Row[]; jobs: Row[] }
export const ASKS: readonly LiveAsk[];
export const CHIEFS: { wren: string; walker: string };
export const WREN_PRINCIPAL: string;
export function mark(tag: string, n: number): string;
export function tagFor(now?: Date): string;
export function tagSince(tag: string): string | null;
export class NamedStop extends Error { code: string; constructor(code: string, detail: string) }
export function readRemote(sql: string): Promise<Row[]>;
export function preflight(env: Record<string, string | undefined>, read: Reader): Promise<void>;
export function readRecord(tag: string, read: Reader): Promise<LiveRecord>;
export function gradeAsk(ask: LiveAsk, record: LiveRecord, tag: string, options?: { withStop?: boolean }): { n: number; words: string; verdict: "PASS" | "FAIL" | "NOT RUN"; why: string };
export function gradeAll(record: LiveRecord, tag: string, options?: { withStop?: boolean }): { results: ReturnType<typeof gradeAsk>[]; exitCode: 0 | 1 };
export function planText(tag: string, options?: { withStop?: boolean }): string;
export const GRADE_LOG: string;
export function main(argv: string[], env: Record<string, string | undefined>, read?: Reader, out?: (line: string) => void, log?: string): Promise<number>;
export function fixtureRecord(tag: string, overrides?: Partial<LiveRecord>): LiveRecord;
