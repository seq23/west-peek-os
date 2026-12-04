export declare const LP_DATA_MARKERS: readonly RegExp[];
/** Committed LPs' one-word short names that are everyday words or places: they need an entity word or an LP sentence. */
export declare const COMMON_SHORT_NAMES: ReadonlySet<string>;
export declare function nameMatcher(name: string): ((text: string) => boolean) | null;
export declare function committedLpNamedIn(texts: readonly string[], names: readonly string[]): string | null;
export declare function lpMarkerIn(texts: readonly string[]): string | null;
export interface LpFenceVerdict {
  lpData: boolean;
  /** The KIND of marker that put it in the LP row (never an LP's name); null when it is not LP data. */
  revokedBy: string | null;
  reason: string;
}
export declare function lpFence(args?: {
  inputs?: readonly string[];
  committedLpNames?: readonly string[];
  committedLpListReadable?: boolean;
  declaredLpData?: boolean;
  sensitivity?: string | null;
}): LpFenceVerdict;
