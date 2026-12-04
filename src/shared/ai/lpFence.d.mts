export declare const LP_DATA_MARKERS: readonly RegExp[];
/** Committed LPs' one-word short names that are everyday words or places: they need an entity word or an LP sentence. */
export declare const COMMON_SHORT_NAMES: ReadonlySet<string>;
export declare function nameMatcher(name: string): ((text: string) => boolean) | null;
/** A committed LP contact's surname: counts only after a title, with initials, before "from"/"at"/"of", or in an LP sentence. */
export declare function surnameMatcher(surname: string): ((text: string) => boolean) | null;
export declare function committedLpNamedIn(texts: readonly string[], names: readonly string[], surnames?: readonly string[]): string | null;
/** One number phrase, written or spoken, as a regex source (use with "giu"). */
export declare const FIGURE_PHRASE_SOURCE: string;
/** Does any sentence (or table) put a figure next to fund economics? */
export declare function fundFigureIn(texts: readonly string[]): boolean;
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
  /** Surnames of committed LPs' contacts (`surnameMatcher`). */
  committedLpSurnames?: readonly string[];
  committedLpListReadable?: boolean;
  declaredLpData?: boolean;
  sensitivity?: string | null;
}): LpFenceVerdict;
