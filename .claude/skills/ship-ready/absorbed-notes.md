## From accessibility-ui-review
# Accessibility / UI Review

For user-facing UI changes check:
- semantic structure;
- keyboard operation;
- focus behavior;
- labels and form errors;
- contrast and non-color cues;
- reduced-motion behavior where relevant;
- responsive layout;
- touch target usability;
- screen-reader meaningful names;
- loading/error/empty states.

Skip this skill for non-UI work.

## From security-review
# Security Review

When security-sensitive surfaces are present, inspect:
- authentication and authorization;
- session/cookie/token handling;
- secret exposure;
- destructive operations;
- input validation;
- SSRF/path traversal/injection risks;
- dependency/runtime configuration;
- privilege boundaries;
- unsafe defaults;
- production-vs-demo credentials.

Do not expand a narrow task into a speculative security rewrite. Repair concrete gaps within task scope or report them explicitly.

## From verification-e2e
# Verification / E2E

Map users, journeys, actions, state, persistence, auth, failures, fallbacks, runtime, deploy, and integration boundaries relevant to the task.

Prefer integration/E2E proof over surface-only checks when behavior crosses components.

Label each layer:
- PROVEN
- STRUCTURALLY CHECKED
- UNPROVEN
- BLOCKED

Do not invent test success or provider truth.

## From design-router
# Design Router

Use a design-first workflow when the task materially changes user-facing UI/UX, layout, visual hierarchy, responsive behavior, dashboards, onboarding, reusable components/design systems, or branded visual surfaces.

**Brand gate first:** before any visual work for one of her businesses, find its approved Brand note in the brain (Voice) and its `design-<slug>` skill. None → run the `brand` skill before building any surface (her ruling 5 Nov 2026: brand before anything). Load the business's `design-<slug>` skill when it exists.

If Claude Design is connected, use it when it materially improves the work. If it is not connected, do not claim it ran.

For existing visual repos, use the existing code/design system as source material and use `/design-sync` when appropriate.

Do not invoke Design for backend scripts, validators, data pipelines, infrastructure-only work, or narrow nonvisual fixes.

