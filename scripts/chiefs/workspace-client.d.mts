export function callChiefTool(socket: string, tool: string, args?: unknown): Promise<{ ok: boolean; code?: string; [key: string]: unknown }>;
export declare const CHIEF_TOOL_MS: { default: number; tell_partner: number; worker_result: number; slack: number };
export declare function chiefToolMs(tool: unknown): number;
