export const HELPER_TOOLS: readonly string[];
export const HELPER_MAX_TURNS: number;
export const HELPER_MAX_TOKENS: number;
export const HELPER_DENY: readonly string[];
export const HELPER_RULES: string[];
export const HELPER_ENV_ALLOW: readonly string[];
export function helperChildEnvironment(env: Record<string, string | undefined> | null | undefined): Record<string, string | undefined>;
export function commandGuardPath(home?: string): string;
export function helperGuardMissing(exists?: (p: string) => boolean, home?: string): string;
export function helperSettings(home?: string): {
  permissions: { allow: string[]; deny: string[] };
  hooks: { PreToolUse: { matcher: string; hooks: { type: string; command: string }[] }[] };
};
export function helperClaudeArgs(input: { model?: string; home?: string }): string[];
export function helperCodexArgs(output: string): string[];
