export const MAX_CALLS: number;
export const MAX_REQUEST_BYTES: number;
export function listenForChiefWorkspace(call: (tool: string, args: any) => Promise<unknown>, signal: AbortSignal): Promise<{ socket: string; close(): Promise<void> }>;
