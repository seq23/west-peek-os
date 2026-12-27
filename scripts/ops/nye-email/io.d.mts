/* eslint-disable @typescript-eslint/no-explicit-any */
export function at(name: string): string;
export function http(url: string, init?: any, options?: { fetchImpl?: any; sleep?: (ms: number) => Promise<unknown> }): Promise<{ body: any; headers: Headers }>;
export function readJson(name: string, fallback?: unknown): any;
export function writeJson(name: string, value: unknown): void;
export function takeLock(name?: string): () => void;
export function fileLedger(): any;
export function resendClient(options?: { key?: string; fetchImpl?: any; sleep?: (ms: number) => Promise<unknown> }): any;
export function neverBounce(options?: { key?: string; fetchImpl?: any; sleep?: (ms: number) => Promise<unknown> }): any;
export function osLpReader(): Promise<() => Promise<Set<string>>>;
export function optOutReader(): Promise<() => Promise<Set<string>>>;
export function d1Client(databaseName: string): Promise<(sql: string, params?: unknown[]) => Promise<any[]>>;
