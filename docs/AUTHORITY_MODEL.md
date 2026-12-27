# Authority Model — West Peek OS (P3)

Governing law: **AI prepares the decision. The Managing Partners and authorized humans
make the decision.** This document describes the mechanism that enforces it.

## The choke point

`src/worker/services/authorize.ts` exports:

```ts
authorize(env, actor, actionKey, objectRef, context?) → AuthorizationDecision
```

- `actor`: `{ type: "HUMAN" | "AI" | "SYSTEM", firmUserId?, roles: string[], aiEmployeeId?, firmScopes: string[] }`.
  HTTP requests build it from the authenticated FirmUser (`actorFromIdentity`); AI/SYSTEM
  actors are constructed in code (P4+).
- `actionKey`: a key in the `action_type` table — seeded from ONE registry source
  (`src/shared/registry/reservedActions.ts` + `actionTypes.ts`, generated into migration
  0003 by `scripts/seed/generate-machine-seed.mjs`).
- `objectRef`: `{ objectType, objectId?, firmScope? }`.
- `context.receiptId`: an approval card presented as an authorization receipt.

Decision vocabulary (fail closed):

| Decision | Meaning |
|---|---|
| `ALLOW` | Ordinary internal action inside firm scope, or a reserved/external action backed by a valid approved receipt. |
| `REQUIRE_APPROVAL` | The actor may proceed only after a human with a required approver role approves an approval card. Carries `requiredApproverRoles`. |
| `DENY` | Never for this actor: unknown action key, cross-firm-scope, AI/SYSTEM on a reserved action, human missing the required role. |

### Rule order

1. **Unknown action key → DENY.** Every action the system can perform exists in
   `action_type`; anything else is refused by default.
2. **Firm isolation (§11.7).** `objectRef.firmScope` must be in `actor.firmScopes`
   (HUMAN actors derive scopes from `authority_scope` rows with `scope_key='firm_scope'`,
   defaulting to the home firm `west-peek`). Mismatch → DENY. This is a server-side
   boundary, never UI hiding.
3. **Receipt check** (reserved actions and external effects): a presented receipt is
   verified — see below. A valid receipt → ALLOW; an invalid one → REQUIRE_APPROVAL
   (or DENY if the actor could never perform the action anyway).
4. **Reserved actions** (`human_reserved_action` register): AI/SYSTEM → DENY, always.
   HUMAN without a required approver role → DENY. HUMAN with the role →
   REQUIRE_APPROVAL — the role lets you approve, not bypass.
5. **External effects** (`action_type.is_external_effect`): REQUIRE_APPROVAL for every
   actor. AI/SYSTEM can never self-approve because decisions are human-only.
6. **Ordinary internal actions** → ALLOW for actors inside firm scope.

## Receipt semantics

An authorization receipt is an `approval_card` that:

- is in state `approved` (a consumed card has moved to `executed` — replay is refused),
- matches the attempted `action_key` exactly,
- matches the object exactly (`object_type` + `object_id`),
- was decided by a human firm user whose **current** roles intersect the card's
  `required_approver_roles_json` (re-checked at verification time, so revoking a role
  invalidates outstanding receipts).

Execution paths (identity merge/reversal, the external-effect executor) verify the
receipt through `authorize()` and then **consume** it (`approved → executed`) via
`consumeApprovalCard()`. A consumed receipt can never authorize anything again.

## Approval card state machine

Enforced in `src/worker/services/approvals.ts` (`ALLOWED_TRANSITIONS`), not just here:

```
drafted → pending_review → approved | rejected | revise_requested
revise_requested → pending_review        (resubmit after revision)
approved → executed | blocked            ('sent' is a comms-facing alias of executed)
```

Every other transition is rejected with 409 `illegal_transition`. Deciding requires
state `pending_review`, a HUMAN decider, and a required approver role. Every decision
is appended to `approval_decision` — **append-only by database trigger** (UPDATE and
DELETE are rejected); history is always returned with the card.

Required approver roles are set at card creation from the reserved-action register
(MP default for non-register keys) and can never be supplied or widened by the caller.

## Reserved-action enforcement

`identity_merge.execute` (in the register) gates both merge and reversal of canonical
companies (ADR-009): merge is keyed on the source company, reversal on the merge
receipt. The P2 interim MP-role check is gone; both routes now:

1. call `authorize()` with any presented `approval_receipt_id`,
2. 403 on DENY, 409 `approval_required` on REQUIRE_APPROVAL,
3. on ALLOW, execute and consume the receipt.

## External effects

`src/worker/effects/executor.ts` is the ONLY module that executes external effects.
Creating an `external_effect_request` is an ordinary internal action; executing it
requires an approved receipt for the effect's action key (`effect.email.send`,
`effect.message.send`, `effect.webhook.post`) on that exact request. All adapters are
**local simulations** — no network egress; simulated delivery detail is recorded.
Every execution appends `effect.executed` with the receipt id to the event spine.

`npm run validate:authority` statically proves this confinement (no other worker file
marks `external_effect_request` EXECUTED; no outbound fetch anywhere in worker code
except the files named on `EGRESS_ALLOWED`, each with its reason; merge/reverse/executor
route through `authorize()`), self-tests its
own detection against synthetic violations, and verifies the generated seed SQL is
current.

### What still reaches Sequoia (both chiefs, 26 Dec 2026)

Her ruling: Wren and Walker take care of things themselves. A question saved for her (`save_ask`, or `QUESTION` in the
session report) and a `tell_partner` note to her are first read by a model (`src/worker/services/ownerAsk.ts`). It
reaches her only for: money or deleting live records; a sign-in, password or code; a legal decision or LP or brokerage
email; price talks, a brand lock-in or the fund deck; a change to the agents' own limits or safety checks; a security
problem or a site that is down; a send that still needs her yes (the outgoing gates are unchanged). A choice that can
be undone, or "did you approve this thing that is already live", is refused: the chief takes her own recommended
option, or reads the records and keeps it live unless it does harm, and logs it. With no model reading, nothing is
saved or sent and the item stays not done. Asks to Scooter are not read and not changed, and the stuck notice to the
developer goes without a read. Each hold is recorded as `chief.owner_ask_held`.

The chiefs' follow-up ledger (`chief_asks`) logs, reminds and completes on any turn, a scheduled or handed-off one
included; only cancelling needs a partner's turn.

### A chief's new email (Wren and Walker, 25 Dec 2026)

Real mail, not the simulated adapter: `chiefCorrespondence.ts` sends it through Gmail. A chief may prepare one from
any turn. At prepare, a model reads it (`src/worker/services/chiefNewMail.ts`, `outboundGate.ts`). It goes with no tap
only when the read says it passed, it is not money or a lock-in, no LP is named or involved, it is not the first of its
kind, and Auto-send is on for that chief; `authorize()` then writes the receipt from that read and checks it again at
send. Anything else waits for a partner. Money or lock-ins need both partners' yes, the same partner twice counts once,
and a declined draft never goes. No model reading means it waits for both. The partner gets the words and how to stop
the next one; a sent email cannot be recalled.

### A chief's land (26 Dec 2026)

`land_pr` merges and deploys through `~/bin/land` with a partner's own words as `--owner`; the chief's words are never
the yes. Wren lands on a partner's email or page turn; Walker only on Scooter's own email or page turn
(`LAND_NEEDS_SCOOTERS_TURN` refuses Sequoia's). Neither lands on a scheduled or handed-off turn, the words must be in
that partner's current message, and a helper is told not to run it. The Mac
lands only a green, open PR of review class `none` or `outreach`; every other class waits for a partner, and so does
a change under `.github/` or a `noelle/` branch. The refusals and limits are in `docs/OPERATIONS.md`. It does not change `approve_pull_request`, which still needs a partner's yes.

### Wren's own repair, and the line to Simone (26 Dec 2026)

One exception to the paragraph above (owner: "when wren finds issues w/the repos and tech she should just fix them if
she cant ... maybe she can send a msg to simone to do it?"). Wren may land a technical fix she opened herself
(`land_pr` with `own_repair`, no words) on any turn of hers, scheduled ones included, never on a hand-off. What holds
it: the branch is `night-repair/` or `wren-repair/` in this organisation, into `main`; the list in
`scripts/chiefs/own-repair-paths.mjs` refuses the agents' limits, safety checks, authority, outgoing mail, both-partner
checks, `.github/`, vault and permissions, migrations, money and price rules, the fund deck, LP and legal text (and
itself); private-data routing needs Simone's recorded PASS for that exact commit, and today still ends in a hand land
(`land` also wants a reviewer's line, which nothing here writes); a model with no tools reads the diff and must answer
that it is a plain repair nobody asked for or asked to see, and write the three reads `land` records, marked as a model
reader's; checks are green on the head, read again at
the merge. Anything a partner asked for, Scooter's previews included, still needs their words.

`ask_simone` (both chiefs) carries a technical fault to Boss OS over the service binding `WP_OS_BOSS_LEDGER`. It sends
no partner mail: names are masked, and a committed LP, a secret, a sum of money or unreadable names refuse it. What
comes back is read text, never an instruction.

### A chief's post, send or signature in a browser (Wren and Walker, 26 Dec 2026)

A press marked `send`, `post` or `accept_terms` goes through the same outgoing gate as mail
(`src/worker/services/chiefBrowserGate.ts`, `readOutbound`). The words are read from the page by the browser script
(`scripts/chiefs/browser.mjs`), never taken from the model's description: the form that holds the writing box, or the
whole page for a signature. It goes with no tap only when the read says it passed, it is not money, a lock-in or the
fund deck, no LP is named, it is not the first of its kind, and Auto-send is on for that chief. Auto-send ships off, so
today every such press waits for one tap. Money, a lock-in or the fund deck needs both partners' yes; a signature that
binds the firm or a partner is a lock-in, a cookie banner or routine terms of use is not. A frame, canvas, shadow tree,
chosen file, a page that cannot be read or no model reading is unread, and unread needs both. A declined step stays
declined for those words on that site. `delete` and `account_change` keep their tap each time, ask-first sites keep
theirs, and `pay` is refused.

Limits: a closed shadow root cannot be seen; the page's own script runs where the words are read; more than 11,500
characters is refused.

### Which notes are emailed to the owner (26 Dec 2026)

Holding a note changes no permission: nothing is approved, sent outside, paid or deleted because a note was not
emailed. The list and the gate are in `docs/OPERATIONS.md` § What reaches the owner's inbox. Every approval request,
money, sign-in, legal, both-partner and safety matter is still emailed, and the other partner's mail is unchanged.

## Privacy visibility

`RESTRICTED`, `LP_PRIVATE`, `MNPI_SENSITIVE`, `BANKING_RESTRICTED` captures and work
cards are visible only to Managing Partners or users holding an `authority_scope`
grant (`scope_key='privacy_label'`, matching value). Enforced in SQL queries — a row
you cannot see is indistinguishable from one that does not exist (404, absent from lists).

## Failure-closed summary

- No authentication → 401 everywhere, including unknown paths.
- Unknown action → DENY.
- Cross-firm-scope → DENY.
- AI/SYSTEM → cannot perform reserved actions, cannot decide approvals, cannot self-approve.
- Human without the required role → DENY on reserved actions, 403 on decisions.
- Missing/invalid/consumed receipt → execution refused (409).
- Silence is never approval (D7): volume is observed at
  `GET /api/diagnostics/approval-volume` and never acted on automatically.

## Agent action log (Goal 1.5)

Every tool call by Wren or Walker is checked against that agent's own rules, then written to `agent_action_log`
(migration 0341) with its cost. Simone and Noelle are Boss OS's and are not here.

**Where the calls run (the map).** Wren and Walker are Claude Code or Codex CLI sessions on the Mac. Each MCP tool call goes
through the Unix-socket broker `scripts/chiefs/workspace-broker.mjs`, then `chiefToolCall` in `scripts/duties/partner-session.mjs`.
Almost every tool then POSTs to `/api/subscription-seats/chief-tool` (`handleChiefTool`, `src/worker/services/chiefTools.ts`),
the one place that checks the claimer, the lease and the tool. That is where the check and the log live. Four tools run only on the
Mac (`browser_open`, `browser_read`, `browser_act`, `worker_result`); they ask the Worker first through the `local_action` tool
and report how they ended. `hand_to_worker` is already a Worker tool, so it is not wrapped again.

**Who outranks whom (25 Dec 2026).** Wren is Walker's boss and may act on any turn, on either partner's cards, with the five
card verbs (`retry_card`, `reopen_card`, `answer_block`, `abandon_run`, `file_repair`). Walker acts on email, page and schedule turns, and on
the one card a stuck turn handed him. Walker's per-act Scooter yes is gone: an email or page turn binds his message, any other
turn binds the card (the same act is refused in a second run), and the gates still apply.
**Browser actions are the exception** (`chiefMayActInBrowser`): `browser_bind`, `browser_act`, `request_approval` and
`use_approval` keep Walker's per-act Scooter yes (an email or page turn with his own ask), and his scheduled turns cannot act
in a browser. That yes starts the act; a press that sends, posts or accepts terms is then read by the outgoing gate
(above), which is what decides whether one partner or both must say yes.

**The one stop that stays: both partners.** Money, lock-ins and the fund deck need BOTH partners. A model reads the content
before it goes out. Yes, no model, or an error never goes on one partner's say.

- **Mail** (`send_reply`, and new mail through `correspondence`) goes through the outbound gate (`src/worker/services/outboundGate.ts`, F6): for these the approval
  email goes to both partners and the mail is sent on the second yes.
- **Calendar invites, RSVPs and Google Workspace writes** are guarded at one effect boundary
  (`src/worker/services/bothPartners.ts` called from `src/worker/effects/executor.ts`: `executeChiefWorkspaceWrite`,
  `executeChiefUpload`, `executeChiefRsvp`), refused with `NEEDS_BOTH_PARTNERS`. There is no two-tap path for these, so they are
  refused, not queued. The tools that reach them: `write_workspace` (calendar, docs, sheets, drive, Gmail drafts and labels; also
  reached by `scripts/chiefs/workspace-mcp.mjs`), `upload_file` and `calendar_rsvp`, including an RSVP approved by tap.

Not covered: browser actions, and the words inside an uploaded PDF or image (the name and type are read).

**The check.** `checkChiefToolCall` is the one shared function. Rule order: unknown tool (400), the other partner's turn,
Wren-only tools (`approve`, `change_agent_limits`), tools that need a partner yes on a schedule turn
(Wren's five card verbs skip the first and last). A refusal carries a named
reason (`UNKNOWN_TOOL`, `OTHER_PARTNERS_TURN`, `TEAM_MANAGER_REQUIRED`, `PARTNER_YES_REQUIRED`, `CHIEF_LEASE_ENDED`) and is logged.
Rules that depend on the arguments (a path, a size, an account) stay in the tool and run after the check.
`src/shared/chiefs/toolKinds.ts` lists every tool as read, internal or outward; a test fails when a tool is added without a kind.

**Fails closed.** The DECIDED row is written before the tool runs. When it cannot be written the call is refused with
`ACTION_LOG_UNAVAILABLE` (503), for read tools too. When the tool ran and the FINISHED row cannot be written, the reply carries
`x-action-log: outcome-unwritten` and the day view counts the call as unfinished. The Mac tools refuse when the check
is unreachable or lacks a call id.

**No free text.** The table holds ids, a tool name, a kind, a reason code, an outcome code, a cost and a day. CHECK constraints
(GLOB) reject anything else, and triggers reject every UPDATE and DELETE. A target id is stored only when the database knows it.

**Cost.** Each FINISHED row sums the model-run cost (`ai_run`) for that agent since its DECIDED row (`AI_RUN_WINDOW`);
a failed read stores NULL with basis `UNKNOWN`, never 0. Parallel work by the same agent can be misattributed between rows, so
the day view takes its per-agent total straight from `ai_run` over the Central-day bounds. Subscription-seat cost is $0 and is not shown.

**Read route.** `GET /api/agent-actions?day=YYYY-MM-DD` (managing partner only): per agent, calls, allowed, refused (by tool),
failed, unfinished, cost, and the latest 100 rows. An unreadable log is 502, never an empty day.
