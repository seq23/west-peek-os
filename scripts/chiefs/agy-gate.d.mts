export function decide(
  call: unknown,
  config: { workDir: string; resultPath: string; schemaDir?: string; tools: readonly string[] },
): { decision: "allow" | "deny"; reason?: string };
export function answer(input: string, configText: string): { decision: "allow" | "deny"; reason?: string };
