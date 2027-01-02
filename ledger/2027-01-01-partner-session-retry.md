# Partner-session retry timing

When every eligible lane is unavailable, the session runner retries after 30 minutes if an attempted lane exited without a usage-limit notice. Otherwise it uses the earliest known reset, including resets reported by Antigravity lanes skipped at their quota check, with a four-hour maximum.

- PROVEN locally with synthetic lane responses. The runner reports the 30-minute retry, the earliest attempted or skipped reset, and the four-hour ceiling.
- UNPROVEN against live model providers or the production scheduler. The local proof uses synthetic CLI output.
