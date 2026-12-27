/* eslint-disable @typescript-eslint/no-explicit-any */
export const CAMPAIGN: string;
export const SEND_DOMAIN: string;
export const FROM: string;
export const SUBJECT: string;
export const PREVIEW: string;
export const TEST_SUBJECT_PREFIX: string;
export const TEST_TOP: string[];
export const UNSUB_BASE: string;
export const TEST_UNSUB_ADDRESS: string;
export const WAVE_GAP_MS: number;
export const PAUSE_MS: number;
export const REPLAY_MS: number;
export const LINKS: string[];
export const REASON: string;
export class Stop extends Error {
  constructor(code: string, message: string);
  code: string;
}
export function sheetRows(values: unknown[][]): Record<string, string>[];
export function firstName(fullName: string): string;
export function namesLp(row: Record<string, string>): boolean;
export function buildAudience(rows: Record<string, string>[], lists: { optOut: Set<string>; lp: Set<string>; partners: Set<string> }): { people: any[]; counts: any };
export function cleanAudience(people: any[], results: Record<string, string>): { people: any[]; counts: any };
export function renderText(fill: any): string;
export function bodyHtml(fill: any): string;
export function copyHash(address: string): string;
export function message(input: any): any;
export function testMessage(input: any): any;
export function testRecipients(partners: string[]): string[];
export function checkResend(state: any): void;
export function checkApproval(input: any): void;
export function checkTestDelivered(test: any, events: Map<string, string>): void;
export function rates(sent: any[], events: Map<string, string>, suppressions: any[]): { n: number; bounced: number; complained: number; settled: number };
export function judgeRates(r: any, label: string): "ok" | "unsettled";
export function ledgerState(records: any[]): { claimed: Map<string, number>; done: Set<number>; sent: any[]; pending: any[] };
export function runWave(input: any): Promise<number>;
export function planDns(resendRecords: any[], existing: any[], zone?: string): { create: any[]; keep: any[] };
