# Page speed

Use Cloudflare's public `web-perf` skill (github.com/cloudflare/skills) for the full audit with the Chrome DevTools MCP: trace, Core Web Vitals, network, accessibility snapshot, codebase.

Our bar on top of it:
- Read the current thresholds from web.dev and the Lighthouse docs; never quote them from memory.
- Images per SKILL.md §3 Website (compressed at build, near display size, hero never lazy).
- Nothing jumps while loading (CLS), every tap answers fast (design.md §10, Doherty).
- Prove a speed fix with a trace before and after on the live page, at phone size.
