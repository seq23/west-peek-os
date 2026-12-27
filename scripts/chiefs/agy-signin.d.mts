export function signinLink(raw: string): string;
export function signIn(o: {
  bin: string; home: string; env?: Record<string, string | undefined>; show: (link: string) => void; waitMs?: number; linkMs?: number;
}): Promise<string>;
