export function probeChiefTools(o: { socket: string; tools: readonly string[]; mcpPath?: string; timeoutMs?: number }): Promise<string>;
export function probeWalls(
  config: { canary: string; gateCommand: string; socket?: string | null; tools?: readonly string[]; mcpPath?: string; worker?: boolean; locked?: readonly string[] },
  probe?: typeof probeChiefTools,
): Promise<string>;
