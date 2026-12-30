/** Types for scripts/lib/vault-env.mjs (the Mac scripts are plain ESM; tests import them). */
export declare const VAULT_INJECTED_VAR: "WP_OS_VAULT_INJECTED";
export declare function cleanKey<T>(value: T): T;
export declare function vaultRunEnv(base: Record<string, string | undefined>, injected: Record<string, string>): Record<string, string | undefined>;
export declare function vaultNames(manifestPath?: string, mappingPath?: string): Set<string>;
export declare function claudeChildEnv(base: Record<string, string | undefined>, onStripped?: (names: string[]) => void, known?: Set<string>): Record<string, string>;
export declare const SEAT_TOKEN_VAR: "WP_CLAUDE_CODE_OAUTH_TOKEN";
export declare const SEAT_TOKEN_MISSING: "WP_SEAT_TOKEN_MISSING";
export declare const SEAT_TOKEN_MISSING_WHY: string;
export declare class SeatTokenMissing extends Error {
  code: "WP_SEAT_TOKEN_MISSING";
}
export declare function seatTokenPresent(source?: Record<string, string | undefined>): boolean;
export declare function claudeSeatEnv(base: Record<string, string | undefined>, onStripped?: (names: string[]) => void, known?: Set<string>, tokenSource?: Record<string, string | undefined>): Record<string, string>;
export declare function claudeApiEnv(base: Record<string, string | undefined>, onStripped?: (names: string[]) => void, known?: Set<string>, tokenSource?: Record<string, string | undefined>): Record<string, string> | null;
export declare function seatAccountNote(env: Record<string, string | undefined>): string;
export declare function strippedNote(names: readonly string[]): string;
