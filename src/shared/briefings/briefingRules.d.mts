export type BriefingKind = "weekly" | "topic";
export type Lens = "wren" | "walker";
export interface Window { start: string; end: string; cutoff: string }
export interface Claim { rank: number; claim: string; figure: string | null; figure_kind: string | null; figure_date: string | null; published: string; source_title: string; source_url: string }
export interface Grade { answers: { q: number; pass: boolean; fault: string }[]; barred: { hit: boolean; why: string }; offer: { hit: boolean; why: string } }
export declare const BRIEFING_KINDS: readonly BriefingKind[];
export declare const MAX_REPAIRS: number;
export declare const BRIEFING_DEADLINE_MINUTES: number;
export declare const ROUGH_MINUTES: Record<BriefingKind, number>;
export declare const EMAIL_WORDS_MAX: number;
export declare const NOT_COVERED_LINE: string;
export declare const INTERNAL_FOOTER: string;
export declare const LENSES: Record<Lens, { name: string; reader: string; cares: string; weeklyTopics: readonly string[]; sources: readonly string[] }>;
export declare const BARRED_PATTERNS: readonly RegExp[];
export declare const OFFER_PATTERNS: readonly RegExp[];
export declare const GRADER_QUESTIONS: readonly string[];
export declare function wordFallback(text: string): { barred: string[]; offer: string[] };
export declare function windowFor(kind: BriefingKind, now?: Date): Window;
export declare function safeTopic(raw: unknown): string | null;
export declare function buildResearchTask(input: { kind: BriefingKind; lens: Lens; topic?: string; window: Window }): string | null;
export declare function parseResearch(answer: unknown): { claims: Claim[]; dropped: number; could_not_verify: string[]; searched_to: string } | null;
export declare function buildVerifyTask(claims: readonly Claim[]): string | null;
export declare function parseVerify(answer: unknown, expected?: number): { n: number; verdict: "confirmed" | "different" | "not_found" | "unopenable"; page_says: string }[] | null;
export declare function buildGraderPrompt(input: { kind: BriefingKind; lens: Lens; draft: string; lastIssue?: string | null }): string;
export declare function parseGrade(answer: unknown): Grade | null;
export declare function faultsOf(grade: Grade): { q: number; fault: string }[];
export declare function nextStep(grade: Grade, draft: string, repairs: number): "ship" | "repair" | "ship_with_faults" | "cut";
export declare function faultsHeader(faults: readonly { q: number; fault: string }[]): string;
export declare function wordCount(text: string): number;
export declare function buildEmail(input: { chief: string; kind: BriefingKind; headline: string; oneThing?: string | null; url: string; partnerFirstName?: string | null }): { subject: string; text: string; html: string } | null;
export declare function claimsForWriter(claims: readonly Claim[], verdicts: unknown): { used: string[]; unverified: string[] };
export declare function buildWriterPrompt(input: { kind: BriefingKind; lens: Lens; topic?: string | null; window?: Window; claims: readonly Claim[]; verdicts?: unknown; couldNotVerify?: readonly string[]; context: string; lastIssue?: string | null; repair?: { draft: string; faults: readonly { q: number; fault: string }[]; barredWhy?: string } }): string | null;
export declare function parseDraft(answer: unknown): { headline: string; one_thing: string; body: string } | null;
