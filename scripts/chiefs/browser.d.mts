export const CHROME: string;
export function profileDir(chief: string, home?: string): string;
export function exactOrigin(value: unknown): string | null;
export function openSignInWindow(input: { chief: string; origin: string }, deps?: Record<string, unknown>): { ok: boolean; detail: string };
export const PRIVATE_OK_LANES: readonly string[];
export const EFFECTS: readonly string[];
export const ACTIONS: readonly string[];
export const CAPTCHA_DOM_SELECTORS: readonly string[];
export function siteFor(sites: unknown, url: string): { origin: string; mode: string; private: boolean; publicVenue?: boolean } | null;
export function isPublicVenueUrl(url: string): { origin: string; mode: string; private: boolean; publicVenue: true } | null;
export function detectCaptchaResponse(input?: { status?: number; headers?: Record<string, string>; url?: string }): { detected: boolean; reason: string | null };
export function detectCaptchaPage(input?: { url?: string; title?: string; bodyText?: string; frameUrls?: string[]; selectors?: string[] }): { detected: boolean; reason: string | null };
export function isPaymentFrame(frameUrls?: string[]): boolean;
export function isCardInput(element?: { auto?: string; name?: string; aria?: string; label?: string; title?: string }): boolean;
export function gate(input: { site: { mode: string; private: boolean; publicVenue?: boolean } | null; lane: string; kind: "read" | "act"; effect?: string; mayChange?: boolean }): { ok: boolean; code?: string; approval?: boolean; tell?: boolean };
export function wrapUntrusted(origin: string, text: string): string;
type Result = Promise<{ ok: boolean; code?: string; url?: string; page?: string; approval?: string; detail?: string; reason?: string | null }>;
export function createChiefBrowser(input: { chief: string; worker: (tool: string, args: Record<string, unknown>) => Promise<any>; lane: () => string },
  deps?: { launch?: (dir: string, options: Record<string, unknown>) => Promise<any>; upstream?: (request: any) => Promise<any>; home?: string; now?: () => number; judge?: ((facts: Record<string, unknown>) => Promise<string | null>) | null }): {
  open(input: { url: string; public_venue?: boolean }): Result; read(): Result;
  act(input: { action: string; target: Record<string, unknown>; value?: string; effect?: string; what?: string }): Result; close(): Promise<void>; downloads(): number;
};
export const KEYCHAIN_DEFAULTS: readonly string[];
export function launchSession(dir: string, options: Record<string, unknown>, chromium?: unknown): Promise<any>;
export function signInArgs(dir: string, site: string): string[];
export function profileHolder(dir: string, deps?: { readlink?: (p: string) => string; kill?: (pid: number, signal: number) => unknown }): number | null;
export function judgeFacts(input: { site: { origin: string } | null; url: string; action: string; target?: Record<string, unknown>; value?: string; element?: Record<string, unknown> }): Record<string, unknown>;
