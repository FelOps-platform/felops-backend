---
name: implementation-planner
description: "Use for feature-sized or risky work that needs a written plan: create docs/work/<slug>/plan.md from the plan template, alongside the brief."
---

# Implementation Planner

Write `docs/work/<issue-id-or-short-slug>/plan.md` from
[`docs/templates/implementation-plan-template.md`](../../../docs/templates/implementation-plan-template.md),
next to a crisp, plain-language `brief.md` ([`feature-template.md`](../../../docs/templates/feature-template.md)).

Apply spec-driven development practices so human reviewers can approve fast and fresh-context agents can implement cleanly without guessing:

1. **Split by audience and trace ACs:** Keep `brief.md` plain-language and product-focused with numbered, verifiable acceptance criteria (`AC-1`, `AC-2`, …) covering every expected flow (omit generic repo process boilerplate). Put technical decisions, contracts, and invariants in `plan.md`, and tag each PR slice with `Satisfies: AC-*` so tests close the loop back to the spec.
2. **Front-load judgment calls:** Put non-obvious technical, trade-off, and UI/ticket/doc alignment choices in a compact `Key decisions` table at the top of `plan.md` so reviewers can sign off quickly and fresh agents do not overturn settled decisions.
3. **Organize slice-first (no `tasks.md` sprawl):** State shared contracts (endpoint table, `operationId`s, OpenAPI, pre-deploy prerequisites) and cross-cutting invariants once near the top, then make each PR slice self-contained (deliverables, `Satisfies`, reused/exported helpers, slice-specific edge cases, areas, and test focus together) so nobody cross-references four sections.
4. **Call out traps and exact exports, not boilerplate:** Spell out non-obvious DB-to-API column mappings, column length caps, route mount boundaries (e.g., outside `/api/v1`), error `details` shapes, duplicate/concurrent guards, compensating cleanup, out-of-order async handling, bounded timeouts, and existing helpers to reuse. Cite living docs (`docs/features/`, `docs/api/`) and golden blueprints (`api/src/modules/workspaces/`, `api/src/modules/auth/`) instead of repeating full DTO schemas, global standards, or `AGENTS.md` check tables.
5. **Prevent drift and enforce coupling:** Keep specs small enough for careful human review (split oversized scope into smaller deliverable slices), tie contracts and ACs to automated checks (`openapi:check`, PGlite tests), and update `brief.md`, `plan.md`, and living docs in the same PR whenever behavior changes during implementation.
6. **Write clean Markdown and verify honestly:** Use bulleted metadata headers, `###` subheadings, compact non-wrapping tables, bold lead-ins, and one idea per bullet—avoid semicolon-packed paragraphs, inline pseudo-JSON in prose, and backtick clutter. Verify installed SDK/library APIs before locking designs, keep each PR independently green with zero premature scaffolding, and skip speculative filename walls or pre-scripted commit titles.
