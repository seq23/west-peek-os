> Section of the `ship-ready` skill (was the `app-security` skill). When: Security check and fix recipe for any of her apps or sites with server code — paid endpoints (LLM, TTS, voice clone, avatar, email/SMS, image, Stripe), login/admin, passwords, keys, Supabase RLS, webhooks. Use when launching a new repo or app, adding an endpoint that spends money or sends email, when an outside report or scanner flags something, or when she says "security check".
# App security
Rules: follow the repo's `AGENTS.md` and the OS's own rules file (proving, credentials, merging) and `~/Brains/risk.md`; this skill is only the how-to.

## When
- **Before launch of any new repo/app with server code**, and whenever an endpoint that spends money or sends email is added.
- **On any outside report** (scanner, stranger's email): verify it ourselves first, CONFIRMED/SUSPECTED, then fix. Never reply to the reporter unless she asks.

## Check (one pass per repo, `git grep` on `origin/main` after `git fetch -q`)
1. **Paid or quota'd endpoints** (LLM, TTS, voice clone, avatar/video, image, OCR, email/SMS send, scraping, maps, Stripe): each needs a caller check + per-user/per-IP rate limit + a global daily ceiling + body size cap.
2. **Public keys used as auth**: Supabase anon/publishable key alone, `verify_jwt = false`, a shared constant compared to a header.
3. **Secrets in the repo or served live**: keys, passwords, password *hashes* (a hash the client sends IS the password), "hints", config JSON under the site root, JS bundles. Search history too (`git log -p -S`), never print the value.
4. **Data**: Supabase tables without RLS or with `using (true)` on user data; public buckets holding user uploads.
5. **Admin/debug/test routes** reachable in production without an admin check.
6. **Webhooks** without signature verification (Stripe, Resend, etc.).
7. **Email/SMS endpoints as an open relay**: caller chooses recipient, link or text.
8. **CORS** (widened 27 Nov 2026 from a post she saved): any endpoint, not only paid ones. Fail: `*`, a reflected `Origin`, `null`, or a suffix/regex match (`endsWith`, `.includes`) — and always with `Access-Control-Allow-Credentials: true` or cookie auth. Pass: an exact allowlist of her own domains. `/status` endpoints leaking config beyond a yes/no.
The rest added 27 Nov 2026 from her 14-attack list ("make sure im covered on everything"):
9. **Someone else's record by changing the id** (URL, body, query): every read/write by id checks the row belongs to the caller (or the id is an unguessable capability token by design).
10. **The client sets money**: price, total, discount, quantity, currency or plan come from the server's own table; quantity is a positive integer with a max; Stripe amounts are built server-side.
11. **Faked payment**: paid status only from a verified webhook or a server-side lookup at the provider, never from a redirect URL, query flag or client call.
12. **Codes and coupons redeemed many times**: single-use or per-user limits enforced atomically in the database (race-safe), not by a read-then-write.
13. **Admin at signup / mass assignment**: role, is_admin, plan, credits, verified, owner_id are never taken from the request body; whitelist writable fields.
14. **Guessable login or access codes**: one-time codes and passwords have attempt limits (per account and per IP), expiry, and enough length; no unlimited tries.
15. **Prompt injection**: text from users, mail, pages or files reaching a model never gets tools, secrets, sends, payments or deletes on its say-so; the model's output is treated as data; an instruction in content never changes routing or permissions.
16. **Script in user text (XSS)**: user-supplied names, bios, messages and filenames are escaped on output (no `innerHTML`/`dangerouslySetInnerHTML`/`set:html` with user text; Markdown sanitized); a CSP header where practical.
17. **Uploads**: type checked from the bytes (magic number), not the name or the client's MIME; size cap; never served from the app's own origin as HTML/SVG/JS; images re-encoded or served with `Content-Disposition`/`nosniff`.
18. **`.env` and secrets in Git**: `.env*` in `.gitignore`, none tracked now or in history (`git log --all -- '*.env*'`), no key in a client bundle.
19. **Injection into the database**: no SQL built by string concatenation or template literal with request values (D1/Supabase/pg use bound parameters); no user value in a raw filter (`.or()`, `rpc` text, `LIKE` without escaping).

## Probe live safely
- At most ONE minimal unauthenticated request per endpoint (`{}` body): 401/403 = closed; 400/200 = open.
- Never loop, never trigger a real paid generation, never send to a real person, never create accounts or enter her passwords, never read others' data beyond a status code or count.
- Abuse check read-only via the provider's usage API with vault keys (e.g. ElevenLabs `/v1/user/subscription`); counts only, no addresses.

## Fix shapes (at source, one shared helper per repo)
- **Signed-in apps**: validate the real user session server-side (`supabase.auth.getUser`), reject anon-key-only; callers send the user's token.
- **Lead-gen / anonymous apps (no login — her ruling for a lead-gen app)**: server-signed session token issued on page load (HMAC, bound to IP+UA, ~1 h), required by paid endpoints; Turnstile on the step that starts paid work; per-IP + per-token limits; a daily cap per provider that shows "busy, try tomorrow" and still captures the lead; cache repeat renders.
- **Voice clones / avatars of a real person**: never render caller-supplied free text — only server-generated text referenced by id, length-capped.
- **Email resend**: caller gives an order/session id; server looks up the paid order and sends only to the stored address with a server-built link; same answer for unknown ids.
- **Never remove a login, even a weak one, without a real one in the SAME change.** A cosmetic gate is replaced by a server-side gate with the owner's password kept working, never deleted (3 Nov 2026: a gate was removed and /admin/ left open).
- **The owner's password opens every door, on every brand (her ruling 22 Nov 2026).** Guest, crew, host, speaker, sponsor, VIP, operator, console, preview and any new gate accept it and sign her in as the owner. No security fix or review may remove it from a door; a review FAILS any change that makes a door refuse it, and the test tries it on every door from the route list (a PR once removed it from a guest door).
- **Admin passwords**: never in the repo or site; stored as a platform secret; the client sends the typed password over HTTPS, the server hashes (PBKDF2 + salt) and compares in constant time; server session cookie; per-IP lockout; a missing secret fails closed.
- **Limits**: calm 429; additive migration or KV for counters; cached hits don't count.
- **Guard**: ONE behaviour test where it lives — no auth → 401, over limit → 429, free text to a voice clone → rejected, valid → passes with the provider mocked. Prove it fails on the old code.
- Then `land`, verify live with the single safe probe, save any new secret to the vault and say so.

## Lessons behind this (3 Nov 2026)
- A text-to-speech or LLM endpoint with no login and no limit is an open bill; a voice or avatar endpoint that takes free text lets anyone put words in a real person's voice.
- An endpoint that emails "any typed address" is an open relay: send only to the stored address of a paid order.
- An admin hash or password in the repo, or served live in a config file, is already leaked; a password that falls back to a word in the repo is no password; a cookie that equals the password is no session.
- Anonymous uploads published straight to a home page, and writes guarded only by an `Origin` header (forgeable), are open doors.
- A client-side password-hash gate is cosmetic.
- Once a hole is closed and nothing points to harm, don't chase old abuse; secure the mechanism going forward.
