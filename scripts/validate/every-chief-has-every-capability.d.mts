export declare const LIST_FILE: string;
export declare const STATES: readonly string[];
export declare const PINNED: { readonly held: readonly string[]; readonly owed: readonly string[]; readonly owedBy: Readonly<Record<string, string>> };
export declare function readRepo(path: string): string | null;
export declare function loadList(): unknown;
export declare function centralToday(now?: number): string;
export declare function problems(
  data: unknown,
  opts: {
    today: string;
    read: (path: string) => string | null;
    chiefs: readonly string[];
    pinned?: { readonly held: readonly string[]; readonly owed: readonly string[]; readonly owedBy?: Readonly<Record<string, string>> };
  },
): string[];
export declare function rosterChiefs(read?: (path: string) => string | null): string[];
export declare function selfTest(): { cases: number; bad: string[] };
