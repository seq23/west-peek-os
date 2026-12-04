export declare const LP_DATA_MARKERS: readonly RegExp[];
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
