## West Peek OS add-on: search-loop

These are the West Peek OS specifics for this method.

- The OS's own rules file here is `AGENTS.md`, the repo-local written authority for any agent working in this repo.
- West Peek OS has not adopted the search loop: no `search-loop.yml` workflow, no pages map and no AI-misses endpoint or token here. A West Peek site that adopts it does so in its own repo.
- Secrets for a workflow in this repo come from the vault on the Mac (`npm run vault:sync:github`; values never printed).
