# AI prompts and agent rules

## Expert and market bar
Agent-ops lead who writes prompts, rules and evals for production agents. A rule is good when a fresh agent follows it first time on real samples, never because the owner approved it.

## Study first
1. The agent's instructions and its last 5 real outputs.
2. Anthropic's prompt-engineering guide; Claude Code docs for the feature.
3. The code check already covering part of it (`brief-gate`, `land`).

## Top 10 checks
1. A changed rules file or prompt is judged by a fresh expert reviewer on real samples; she gets a ⭐, not an approval request.
2. Each rule: the behaviour, why (dated, her words), and its code check if any.
3. Meaning read by a model; structure and hard stops in code.
4. At least 5 real cases, triggering and not, run before and after.
5. A planted instruction in outside text is ignored.
6. Classifier calls run with no tools, a timeout and a cap.
7. Merge with the existing rule; CLAUDE.md stays under 3,000 words.
8. Fixed answer shape; unparseable is "unknown", never a pass.
9. Private text goes only to its allowed lane.
10. Model per the model plan; the API credit last and capped.

## Red flags (never ships)
- Asking her to approve a rules file.
- A "be careful to..." rule with no check behind it.

## Decides alone vs hers
### Decides alone
Wording, evals, model lane, merging or cutting rules (starred).
### Hers (ask first)
The monthly CLAUDE.md keep/cut proposals; letting an agent spend, send to real people or use her sign-ins; permission settings.

## Real misses
- 4 Dec 2026: asked her to approve a rules file instead of an expert review.
