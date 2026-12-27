export const SANDBOX_EXEC: string;
export function agyBinary(env?: Record<string, string | undefined>): string | null;
export function agyLaneHome(env?: Record<string, string | undefined>): string;
export function agyTokenFile(home: string): string;
export function agyWallsMissing(o: { platform?: string; sandbox?: string; bin: string | null; token: string }): string;
export function agyProfile(o: { read: string[][]; write: string[][]; run?: string[][] | null; lock?: string[][]; secretsIn?: string[]; noRun?: string[]; noMach?: string[] }): string;
export function prepareAgyHome(o: {
  root: string; workDir: string; resultPath: string; socket?: string | null; tools: readonly string[]; token: string; node?: string;
}): { home: string; tmp: string; gateCommand: string };
export function agyArgs(o: { prompt: string; model: string; cwd: string; addDirs?: readonly string[] }): string[];
export function runAgyChief(
  turn: { prompt: string; model: string; cwd: string; signal?: AbortSignal; resultPath: string; socket?: string | null; onStart?: () => void },
  options: { tools: readonly string[]; env?: Record<string, string | undefined>; platform?: string; sandbox?: string; bin?: string; laneHome?: string },
): Promise<{ code: number; out: string; err: string; toolsMissing?: string }>;
export function runAgyWorker(
  turn: { prompt: string; model: string; cwd?: string; addDirs?: readonly string[]; signal?: AbortSignal; onStart?: () => void },
  options?: { env?: Record<string, string | undefined>; platform?: string; sandbox?: string; bin?: string | null; laneHome?: string; home?: string; guard?: string; deny?: readonly string[]; readOnly?: readonly (string | null)[] },
): Promise<{ code: number; out: string; err: string; toolsMissing?: string }>;
