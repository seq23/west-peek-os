/** Worker environment bindings. Names must match wrangler.toml. */
export interface Env {
  /** D1 — relational operational truth. */
  WP_OS_DB: D1Database;
  /** Boss OS BrainReader (service binding, same account): the west-peek brain, confidential spans removed. */
  WP_OS_BOSS_BRAINS?: { brain(slug: string): Promise<{ slug: string; body_md: string; updated_at: string | number | null } | null> };
  /** R2 — governed binary documents/artifacts only. Optional at runtime; absence degrades cleanly. */
  WP_OS_DOCUMENTS?: R2Bucket;
  /** KV — ephemeral/config/cache only. Never institutional truth. */
  WP_OS_KV?: KVNamespace;
  /** Static React client assets (SPA). */
  ASSETS: Fetcher;
  /** local | preview | production */
  WP_OS_ENV: string;
  /** Which build is live and when it was uploaded (Cloudflare version metadata binding). Absent locally. */
  WP_OS_VERSION_METADATA?: { id: string; tag: string; timestamp: string };
  /** The deployed code of the Mac runner (scripts/) and of the Worker, set by scripts/deploy/production.mjs. */
  WP_OS_MAC_CODE?: string;
  WP_OS_WORKER_CODE?: string;
  /** Equals WP_OS_WORKER_CODE only when the six-brand recorded-reply test passed on that code; sponsor email is held otherwise. */
  WP_OS_SIX_BRANDS_PASSED?: string;
  /**
   * Provider credentials (P16). Names only — values live in the encrypted vault and are
   * injected as Worker secrets by the operator. Absent in every current environment, which is
   * why every external provider path is UNPROVEN — CREDENTIAL GATE. Never log or echo these.
   */
  OPENROUTER_API_KEY?: string;
  FIREWORKS_API_KEY?: string;
  /**
   * The name every vendor but OpenRouter and Fireworks used to share. KEPT, and still read as a
   * fallback for any provider whose own name is unset — an environment configured before the
   * per-vendor names existed keeps working unchanged. It is no longer what any vendor is REPORTED
   * as using, because one boolean cannot say "Anthropic is configured, OpenAI is not".
   */
  AI_PROVIDER_API_KEY?: string;

  // ── Direct vendor credentials (P16 failover) ──
  // One name per vendor, so "is Anthropic configured?" is answerable independently of every other
  // vendor. Set in Cloudflare production by the operator; never handled, echoed or logged here.
  // The single source of truth for which name belongs to which vendor is
  // src/shared/ai/providerCredentials.ts — these declarations must match it.
  OPENAI_API_KEY?: string;
  /**
   * WP_-PREFIXED DELIBERATELY. DO NOT RENAME TO `ANTHROPIC_API_KEY`.
   *
   * The owner's credential vault treats the bare name as reserved — alongside ANTHROPIC_AUTH_TOKEN,
   * ANTHROPIC_BASE_URL, CLAUDE_CODE_USE_BEDROCK, PATH and LD_PRELOAD — because emitting it into a
   * process environment would hijack her own Claude tooling. The prefix is the reason it can exist
   * at all.
   */
  WP_ANTHROPIC_API_KEY?: string;
  /**
   * THE BACKUP KEY (her words 9 Dec 2026: "the direct claude api lane can be one for seq.taylor's $200 monthly api and
   * info@westpeek's free monthly credits"): seq.taylor's Anthropic key, read ONLY when WP_ANTHROPIC_API_KEY (info@westpeek)
   * answers with a credit or usage-limit error (providers/anthropic.ts). Never read when the West Peek key is missing.
   */
  WP_ANTHROPIC_API_KEY_SEQ?: string;
  /** Google Gemini. Unrelated to GOOGLE_OAUTH_CLIENT_ID/SECRET, which are the calendar client. */
  GEMINI_API_KEY?: string;
  /** West Peek OS's own Gemini key (its own Google Cloud project and free quota). Read before GEMINI_API_KEY. */
  WP_GEMINI_API_KEY?: string;
  /** Brave Search API, the $0 search lane's second route (providers/freeSearch.ts). Free plan; 20 queries a day. */
  BRAVE_SEARCH_API_KEY?: string;
  /** Declared, not configured: no Perplexity key exists in the vault. The lane stays invisible. */
  PERPLEXITY_API_KEY?: string;
  /** Specialist lane (P23). No vendor account exists; these are names only. */
  HARVEY_API_KEY?: string;
  NORM_API_KEY?: string;

  // ── Outbound email (P33) ──
  // Both are required before a single message can leave. A key alone does nothing: arriving in the
  // environment is not a decision to start emailing people.
  /**
   * Cloudflare Workers AI. A platform binding, not a credential — see effects/ for the same
   * pattern with EMAIL. Absent means the cheap tier is unavailable, not that anything is broken.
   */
  AI?: { run(model: string, input: Record<string, unknown>): Promise<unknown> };
  /** Set to "true" only when the Workers AI binding belongs to an account capped by the Workers Free plan. */
  WP_OS_CHIEF_WORKERS_AI_FREE_ONLY?: string;
  /**
   * The Access service token this firm's own browser authenticates with. Present means a request
   * Access has already vouched for can be mapped onto the read-only browser identity; absent means
   * that capability simply does not exist. See auth.ts and migration 0085.
   */
  CF_ACCESS_CLIENT_ID?: string;
  /**
   * The other half of the service token. Used ONLY by the browser client, and only when the host it
   * is opening is this firm's own — see isOwnHost(). The Worker's own auth never reads it: Access
   * has already verified both halves before a request reaches us.
   */
  CF_ACCESS_CLIENT_SECRET?: string;
  /**
   * The Access service token client id the Claude Code claimer on the owner's Mac presents
   * (migration 0187). A NAME, not a secret — the secret half never reaches this Worker, because
   * Access verifies both and forwards only a signed assertion. Absent means the claimer identity
   * simply does not exist and the lane can never be claimed, which is a safe default rather than a
   * broken one: the chain answers every run on the lanes it always used.
   */
  WP_OS_CLAIMER_CLIENT_ID?: string;
  /**
   * 0253: base64 of 32 random bytes; AES-256-GCM key for `secret_handoff` (a value a partner
   * emailed as `SECRET NAME=value`, held until the Mac vaults it). Set once from the vault
   * (`npm run vault:set WP_OS_SECRET_HANDOFF_KEY` then `vault:sync:cloudflare`). Unset = the door
   * fails closed: nothing is stored, the partner is told, the value is still scrubbed.
   */
  WP_OS_SECRET_HANDOFF_KEY?: string;
  /** Who and what Wren's Monday update to the owner leaves out, in plain words. Private, so never written in the repo. Unset = the note is held. */
  WP_OS_WREN_NOTE_LEAVE_OUT?: string;
  RESEND_API_KEY?: string;
  /** Runware image generation. Absent means the capability is simply off, not broken. */
  RUNWARE_API_KEY?: string;
  /** Literal "enabled" switches sending on. Anything else — unset included — keeps it recorded-only. */
  WP_OS_EMAIL_SEND?: string;
  /** Verified sender address. Without it a send is refused rather than guessed. */
  WP_OS_EMAIL_FROM?: string;

  // ── Google OAuth (P51) ──
  // One client for the whole firm; each partner still grants access to their own account. Scopes
  // are read-only, so nothing this system holds can alter anybody's calendar.
  /**
   * Whether an AI employee may email the Managing Partners. Off unless exactly "enabled".
   * Separate from the one below on purpose — see shared/policy/aiOutbound.ts.
   */
  /** Domain the partners' addresses live on. Derived list, not a hard-coded one. */
  WP_OS_PARTNER_EMAIL_DOMAIN?: string;
  WP_OS_AI_EMAIL_PARTNERS?: string;
  /**
   * BREAK GLASS for outside email (23 Oct 2026). Exactly "off-hard" stops every employee email to
   * anybody outside the firm, whatever her Outside email list says. Any other value leaves the list
   * in charge. Read only by `outsideEmailAllowed` (services/outsideEmail.ts). Replaces
   * WP_OS_AI_EMAIL_EXTERNAL, which was all-or-nothing and is retired.
   */
  WP_OS_OUTSIDE_EMAIL_BREAK_GLASS?: string;
  GOOGLE_OAUTH_CLIENT_ID?: string;
  GOOGLE_OAUTH_CLIENT_SECRET?: string;
  WP_OS_CHIEF_GOOGLE_CLIENT_ID?: string;
  WP_OS_CHIEF_GOOGLE_CLIENT_SECRET?: string;

  // ── Google Workspace as the firm (Phase Meet) ──
  // The service account with domain-wide delegation over the ONE partner mailbox
  // `shared/meetings/calendarSources.ts` names. Vault name GSC_SERVICE_ACCOUNT_JSON; aliased to the
  // WP_OS_ spelling by scripts/vault/cloudflare-mapping.json so the Worker keeps its prefix rule.
  WP_OS_GOOGLE_SERVICE_ACCOUNT_JSON?: string;
  /** The firm's info mailbox every employee reads and sends from (services/firmMailbox.ts). The owner sets it; unset, that is off. */
  WP_OS_INFO_MAILBOX?: string;
  /** NeverBounce key for checking a brand address before Wynn's first email (TLC). Vault name NEVERBOUNCE_API_KEY; aliased. */
  WP_OS_NEVERBOUNCE_API_KEY?: string;
  /**
   * The Boss OS Claude API pool (ai/providers/claudePool.ts): a service binding to the boss-os Worker, asked before
   * every direct Claude call and told after every billed one. Absent: every direct Claude call is refused (fail closed).
   */
  WP_OS_BOSS_LEDGER?: Fetcher;
  /** Bearer for that pool: Boss OS's BOSS_LEDGER_TOKEN_WESTPEEK, pinned to scope west-peek. Same name in the vault. */
  WP_OS_BOSS_LEDGER_TOKEN?: string;
  /** May start the local-jobs-runner workflow on west-peek-os (services/runnerKick.ts). Absent: GitHub jobs wait for its schedule. */
  WP_OS_RUNNER_DISPATCH_TOKEN?: string;
  /** The same workflow start, for a partner session while the Mac is away (services/runnerKick.ts). Preferred over the runner token for that. */
  WP_OS_WAKE_DISPATCH_TOKEN?: string;
  /** Boss OS Open Loops intake token (services/openLoops.ts): it can only post named stops. Vault name BOSS_OPEN_LOOPS_TOKEN; aliased. */
  WP_OS_BOSS_OPEN_LOOPS_TOKEN?: string;
  /** Boss OS Open Loops intake URL (seq23/boss-os docs/open-loops.md). Configuration; unset = nothing is reported. */
  WP_OS_BOSS_OPEN_LOOPS_URL?: string;
  /** The firm calendar's private iCal URL — the fallback that survives a password change. Vault name CAL_ICS_WESTPEEK. */
  WP_OS_CAL_ICS_WESTPEEK?: string;
  /** Non-secret: the GCP project that owns the service account, the Meet API enablement and the Pub/Sub topic. */
  WP_OS_GCP_PROJECT_ID?: string;
  /** Non-secret: "projects/{p}/topics/{t}" — where Workspace Events deliver Meet events. */
  WP_OS_MEET_PUBSUB_TOPIC?: string;
  /** Non-secret: "projects/{p}/subscriptions/{s}" — the pull subscription the ingest tick drains. */
  WP_OS_MEET_PUBSUB_SUBSCRIPTION?: string;

  // ── Network OS live pull (P35) ──
  // All three are required. Network OS authenticates a `wpn_session` cookie signed with its own
  // APP_SESSION_SECRET, and only accepts emails on its approved-users list.
  WP_OS_NETWORK_OS_BASE_URL?: string;
  WP_OS_NETWORK_OS_SESSION_SECRET?: string;
  WP_OS_NETWORK_OS_USER_EMAIL?: string;

  // ── Browser Rendering (P44) ──
  // Cloudflare's own headless browser, as a binding rather than an HTTP client — so browser tasks
  // need no egress exemption and no third-party credential.
  BROWSER?: Fetcher;

  // ── Email Sending (P33, Cloudflare transport) ──
  // Like BROWSER: a binding, not an HTTP client, so outbound mail down this path needs no egress
  // exemption and no third-party credential. Typed loosely here because the send_email binding's
  // shape is the platform's own SendEmail type, and cloudflareEmailClient.ts is the only module
  // allowed to call it.
  EMAIL?: SendEmail;
}
