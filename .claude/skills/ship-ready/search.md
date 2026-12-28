> Section of the `ship-ready` skill (was the `search-readiness` skill). When: the owner's SEO / AEO / GEO checklist for every grid site and client site. Use for any search, AI-answer, schema, sitemap, indexing, backlink, authority, social-graph, refresh or new-site/new-repo launch work, and for audits like "why isn't X ranking".

# Search readiness (her checklist)

**Redesigns keep the search shape** (her call 6 Nov 2026, all sites): a rebrand may change the look, never the headings, answer-first copy, FAQ, schema, service/city words or internal links; after any redesign lands, run this audit for the site and compare item by item with the pre-redesign result; any pass→fail is fixed that day.

Rules: follow the repo's `AGENTS.md` and the OS's own rules file and the site's brain — for the grid, the umbrella brain's Voice + Settled decisions (scope / grid repos, growth loop and waves, backlink network, refresh, protected pages); this skill is only the how-to.
- Work from her checklist in code, not generic SEO advice. Source of truth: `checklist.json` (read the file for the count: host/crawl, every page, entity/structured data, answer engines, discovery/measurement, demand program, links/authority, guards, launch order, free posture, lead-gen + hyperlocal) and `sites.json` (grid sites + coverage manifests).
- Page: generated (`npm run sites:page`), never hand-edited. A new lesson goes into checklist.json, then regenerate.
- **Page shape** (what every content page looks like for search and AI answers): below in this file.
- Weekly audit: a launchd job Mon 05:40 → fix briefs in the search-readiness fix queue on the Mac → the program agent's repair run. Order: fixes touching the most buyer prompts (the list in the site brain's Growth roster, kept by growth-director's AI answer loop) run first, then by severity; every fix still lands that week, none is parked. The order is set where the queue is built (the sites audit), with one test.
- New site or repo: the launch steps, their order and their proof are in `launch-anything`; for the search part walk every checklist phase, free posture (Pages Git deploy, free discovery, IndexNow + Bing, Clarity only where visitors fill a form or buy). The checklist is checked CENTRALLY (Monday audit over the live site + the search-loop engine gate); do not copy checklist items into the new repo as validators — CLAUDE.md "New repos start lean".
- Authority work: entity + Wikipedia/Wikidata + social graph + the authority backlink network.
- **AI Recommendation & Buyer-Intent Readiness (GEO/AEO — owner ruling 9 Dec 2026):** Every B2B/service site launch and SEO/GEO/AEO pass MUST verify and ship these 6 items (not just on-site basics):
  1. **Entity alias & privacy hygiene in `Organization` JSON-LD:** Bind every public brand name and secondary brand alias in `alternateName` (e.g., `["a brand name", "a secondary alias"]`) + wire live external profiles into `sameAs`. **Never** expose private holding-company LLC names in `Organization` JSON-LD or public directories unless legally required.
  2. **Dedicated `/faq` emits `FAQPage` JSON-LD:** Every page with visible FAQ `<details>` — especially `/faq` itself — must emit matching `FAQPage` JSON-LD (check the rendered HTML, never assume the template caught `/faq`).
  3. **Market-comparison HTML `<table>` + comparison pages:** Alongside internal tier tables, include a structured HTML `<table>` on `/` and `/pricing` contrasting the business against *category alternatives buyers actually weigh* (e.g., traditional agencies, freelance marketplaces, DIY tools) — plus dedicated fixed-scope/alternative comparison pages. Never name/disparage specific competitors without sourced facts.
  4. **Customer-hub metro pages for national remote-first services:** When a business is national/remote-first (no physical branch offices / no personal-address GBP) but wants local buyer-intent discovery, build a `/locations` hub (linked in footer, not top nav) + 8–10 deeply unique metro pages matched to where its target customer verticals actually concentrate — explicitly stating *national, remote-first serving [City]* (zero fake office claims, zero thin find-and-replace doorway pages).
  5. **Third-party authority kit at launch:** Prepare a copy-paste B2B directory profile kit (**Clutch, G2, GoodFirms, DesignRush, TechBehemoths** — consistent entity name, published pricing, zero holding-company leak; UpCity is shut down) so the owner can claim them and feed the live URLs into `Organization.sameAs`; pair with non-promotional LinkedIn/Reddit operator teardown drafts, roundup/newsletter pitch targets, and `authority-backlink-network` coverage (respecting the 1-in-4 rule unless owner overrides). **Wikipedia/Wikidata order:** never create a Wikipedia page before 3+ independent secondary press citations (`WP:NCORP`/`WP:COI` speedy-delete risk); build directories & press first → Wikidata → Wikipedia only when earned.
  6. **GSC URL Inspection + IndexNow proof:** On every launch or major page batch, resubmit `sitemap.xml` via GSC API, submit new URLs to IndexNow, verify core money pages via **GSC URL Inspection API** (not the lagging sitemap `indexed` counter), and confirm non-indexed GSC reasons are intentional (`noindex`, `robots.txt`, canonical redirects) rather than `5xx`/soft-404 bugs.
- Refresh = real content/fact/link re-checks.
- Growth loop: the shared search-loop engine (find low-competition searches → publish → check at 2/4/8 weeks → strengthen, undo or merge); pace, waves and approvals per the umbrella brain.


---
> Section of the `ship-ready` skill (was the `page-shape` skill, merged in 19 Nov 2026). When: The one canonical page shape that search engines and AI answer tools (ChatGPT, Perplexity, Gemini, Google AI Overviews) quote and cite — answer first, definition, question headings, lists/tables, sourced facts, FAQ, schema, author and dates. Use when writing, generating, templating, rewriting or auditing ANY content page, guide, question page, programmatic page or landing page, in any repo, and when a site gets traffic but no citations or leads.
# Page shape (the one canonical shape)
Rules: follow the repo's `AGENTS.md` and the OS's own rules file (only important checks stay) and the site's brain; site-wide checks are in this file. This skill is only the shape.
- **Source of truth stays her checklist** (`checklist.json`); each line below cites its item id. A new lesson goes into checklist.json first, then here.
- **Build the shape in the generator/template**, never by hand per page, and never as a new blocking per-repo validator: the Monday audit and the search-loop gate check it centrally. Lengths are targets: over never fails, under fails only below 75%.

## The shape, top to bottom
1. **Title** — the query first, the site name once, ~30–65 chars, unique (b1, b10). **Meta description** ~120–160 chars (b2).
2. **One H1** matching the title's intent (b3).
3. **Definition, right under the H1** — 40–60 words, "X is …", self-contained so it can be quoted alone (b4). Speakable markup on it (c4).
4. **The direct answer in the first 100 words**, not after a story (d1). Guides: a "Quick answer" H2 plus a 1–2 sentence citation summary written to be lifted verbatim, then "What this guide is best for" (j3).
5. **H2s phrased as the questions people ask** (b3). Each section opens with its answer in one sentence, then detail; each section makes sense on its own (AI tools quote passages, not pages).
6. **Format by content type** (d2): numbered steps for processes, a table for any comparison (options, prices, timelines), bullet lists for options/criteria. No walls of prose.
7. **Specific facts with units, dates and named sources** — prices, counts, timeframes, named authorities; link the source (d3). Never an invented number (risk brain).
8. **Visible FAQ**, 3–6 real questions, 40–60 word answers, ONE FAQPage block, Speakable on it (b5, c4).
9. **Links**: siblings/hub with descriptive anchor text, within 3 clicks of home, one topic per page, real alt text (b7, b8).
10. **The conversion block** — one clear next step to the site's intake/contact, with page kind and slug params (j3; companion sites route to the canonical intake, j2).
11. **Trust line**: real author and publisher, About page, published and updated dates visible (c6, d4); refreshed when facts change, not on a timer.

## Schema (only what the visible page supports, c5)
- Organization with name, url, logo, sameAs (c1); WebSite on home, WebPage everywhere, BreadcrumbList on inner pages (c2).
- The type that fits, fully filled: Article (author, datePublished, dateModified), LocalBusiness, Product/Offer, SoftwareApplication (c3).
- FAQPage + SpeakableSpecification (b5, c4). Social tags complete, og:image 1200×630 on own host (b6).

## Site-level companions
- `llms.txt` at the root, `llms-full.txt` for a large site (a7); every AI crawler allowed in robots.txt.
- Word count fits intent: 600+ guide, 1,200+ pillar; under 300 → fold into its hub (b9, f4).

## Skeleton
```
<title>{query} — {site}</title>
<h1>{query as a statement}</h1>
<p class="definition">{X} is … (40–60 words)</p>          ← speakable
<h2>Quick answer</h2><p>{1–2 quotable sentences}</p>
<p>What this guide is best for: …</p>
<h2>{question people ask}?</h2><p>{answer sentence}</p><ol|table|ul>…
<h2>{next question}?</h2> …   (facts with sources linked)
<h2>Frequently asked questions</h2> 3–6 Q&A, 40–60 words  ← FAQPage + speakable
<aside>{one next step → intake}</aside>
<footer>By {author} · {publisher} · Published {date} · Updated {date}</footer>
```

## Audit a page in one pass
Score each live page against the ids above, one line per page (pass/fail per id); fix in the generator; prove on 3 live pages after deploy.
