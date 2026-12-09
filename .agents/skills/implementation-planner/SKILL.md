---
name: implementation-planner
description: "Use for feature-sized or risky work that needs a written plan: create docs/work/<slug>/plan.md from the plan template, alongside the brief."
---

# Implementation Planner

Write `docs/work/<issue-id-or-short-slug>/plan.md` from
[`docs/templates/implementation-plan-template.md`](../../../docs/templates/implementation-plan-template.md),
next to a crisp, plain-language `brief.md` ([`feature-template.md`](../../../docs/templates/feature-template.md)).
Strip all template HTML comments and omit inapplicable subsections when filling out real docs.

Apply spec-driven development practices so human reviewers can approve fast and fresh-context agents can implement cleanly without guessing:

1. **Split product intent from technical design:** In `brief.md`, link `Plan:` in the header, keep `Non-goals` (don't repeat them in `plan.md`), short happy-path `User flows`, optional product constraints, and numbered observable `Acceptance criteria` (`AC-1`, `AC-2`, …) covering authz, isolation, bounds, and recovery without generic process boilerplate.
2. **Front-load judgment calls:** Put non-obvious technical, trade-off, and UI/ticket/doc alignment choices in a compact `Key decisions` table at the top of `plan.md` so reviewers sign off quickly and fresh agents do not overturn settled choices. Note only external assumptions that cannot be verified locally in code.
3. **Separate durable design from volatile delivery:** Put slice-agnostic architecture and flow invariants under `Technical design & invariants` grouped by subsystem/workflow, and keep `Delivery roadmap` thin and checkable—using `Slice 1`, `Slice 2`, … (preferring vertical slices) with explicit `Depends on`, `Satisfies: AC-*` (supporting `AC-1 (partial)`), plain module areas, key tests, and explicit handoff status (`Pending` | `In Progress` | `Done (#PR)`).
4. **Close contract and trap gaps without boilerplate:** Document only brand-new client fields, bounds, or error codes not yet in `docs/api/openapi.*.yaml`, `api-design-outline.md`, or `docs/ai-service-integration/`—cite existing contract schemas instead of duplicating them, and keep table cells short with zero inline pseudo-JSON. Spell out DB-to-API mappings, mount boundaries, concurrency/cleanup rules, deploy order vs. rollback, and closest code blueprints; never repeat full schemas or `AGENTS.md` check tables.
5. **Prevent drift and enforce coupling:** Keep specs small enough for a ~2-minute human review without skimming (offer to split oversized multi-subsystem tickets into separate work folders), tie contracts and ACs to automated checks (`openapi:check`, PGlite tests), plan a `smoke:<feature>` script in `api/scripts/` whenever a feature integrates live external boundaries mocked in offline tests (Infisical, storage, email, AI Service, OAuth), and update slice status, deviations, and living docs in the same PR whenever behavior changes during implementation.
6. **Optimize for fast human review, not line count:** Follow [`docs/standards/document-conventions.md`](../../../docs/standards/document-conventions.md) (`## Readability & formatting`)—lead with the goal and decisions before references, keep one idea per bullet with no semicolon chains, stacked parentheticals, or 1-child nested bullets, put `**Scope**` and `**Key tests**` above flat bullet lists, use fenced `jsonc`/`diff` blocks for payloads and Mermaid diagrams for flows, and state each rule once. Verify installed SDK/library APIs before locking designs, keep each PR independently green with zero premature scaffolding, and skip speculative filename walls or pre-scripted commit titles.
