/** Types for the pure private-document proof (#357), held by tests/privateMaterial.test.ts. */
export const PASSAGE_WORDS: number;
export function privateSentenceOf(job: { reading?: { privacy?: string | null; live?: string } | null } | null | undefined): string | null | undefined;
export function privateDocsIn(paths: readonly string[], sentence: string | null): string[];
export function plainText(raw: string): string;
export function addedText(diff: string): string;
export function namedAsSource(docPath: string, publicTexts: readonly string[]): boolean;
export function passagesIn(docText: string, diff: string, publicTexts?: readonly string[]): Array<{ file: string; line: number; words: number; sensitive: boolean; why: string | null }>;
export function isPicture(p: string): boolean;
export function privateProof(input: { reading: { privacy: string | null; live?: string; carried?: boolean } | null | undefined; paths: readonly string[]; docs: ReadonlyArray<{ path: string; text: string | null; inPr?: string | null }>; diff: string | null; publicTexts?: readonly string[]; cameOver?: readonly string[] }): {
  ok: boolean;
  checked: number;
  line?: string | null;
  reason?: string;
  files?: string[];
  used?: Array<{ file: string; line: number; words: number }>;
  unknown?: boolean;
};
