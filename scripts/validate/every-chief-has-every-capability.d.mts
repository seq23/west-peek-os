export declare const LIST_FILE: string;
export declare const STATES: readonly string[];
export declare function readRepo(path: string): string | null;
export declare function loadList(): unknown;
export declare function centralToday(now?: number): string;
export declare function problems(data: unknown, opts: { today: string; read: (path: string) => string | null; chiefs: readonly string[] }): string[];
export declare function rosterChiefs(read?: (path: string) => string | null): string[];
